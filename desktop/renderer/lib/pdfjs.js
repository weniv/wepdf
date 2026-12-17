// pdf.js로 원본 PDF를 읽고 쪽을 그린다.
// 글자 지도(cmaps)·표준 글꼴·그림 풀기(wasm)는 앱 안(public/pdfjs, scripts/prepare-pdfjs.mjs)에서 읽는다.
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const ASSETS = new URL("./pdfjs/", window.location.href).href;

/** 원본 id → { doc: PDFDocumentProxy, name, pages: Map<index, Promise<PDFPageProxy>> } */
const sources = new Map();

/**
 * PDF 바이트를 연다. 암호가 걸려 있으면 askPassword(다시 묻는지)로 암호를 받는다 (취소하면 null을 돌려준다).
 * @returns {Promise<{ numPages: number, password: string | null } | null>} password: 열 때 맞은 암호 (암호를 묻지 않았으면 null)
 */
export const openSource = async (id, name, bytes, askPassword) => {
  const task = pdfjs.getDocument({
    // pdf.js가 바이트를 작업자로 넘기며 비우므로 사본을 준다
    data: bytes.slice(),
    cMapUrl: `${ASSETS}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    wasmUrl: `${ASSETS}wasm/`,
    iccUrl: `${ASSETS}iccs/`,
    isEvalSupported: false,
    enableXfa: false,
  });
  let cancelled = false;
  let given = null;
  task.onPassword = async (update, reason) => {
    const password = askPassword ? await askPassword(name, reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD) : null;
    if (password == null) {
      cancelled = true;
      task.destroy();
      return;
    }
    given = password;
    update(password);
  };
  try {
    const doc = await task.promise;
    sources.set(id, { doc, name, pages: new Map() });
    return { numPages: doc.numPages, password: given };
  } catch (error) {
    await task.destroy().catch(() => {});
    if (cancelled) return null;
    throw error;
  }
};

export const closeSources = async () => {
  const docs = [...sources.values()];
  sources.clear();
  textCache.clear();
  imageCache.clear();
  await Promise.allSettled(docs.map(({ doc }) => doc.loadingTask.destroy()));
};

export const hasSource = (id) => sources.has(id);

/** 가리기 저장 뒤 검사(textAudit.js)에 쓸 문서: 저장한 바이트를 pdf.js로 따로 연다 (화면에 쓰는 원본과 섞이지 않게) */
export const openForAudit = (bytes, password = null) =>
  pdfjs.getDocument({
    data: bytes.slice(),
    cMapUrl: `${ASSETS}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    wasmUrl: `${ASSETS}wasm/`,
    isEvalSupported: false,
    enableXfa: false,
    ...(password ? { password } : {}),
  }).promise;

export const closeSource = async (id) => {
  const source = sources.get(id);
  sources.delete(id);
  for (const key of textCache.keys()) if (key.startsWith(`${id}:`)) textCache.delete(key);
  for (const key of imageCache.keys()) if (key.startsWith(`${id}:`)) imageCache.delete(key);
  await source?.doc.loadingTask.destroy();
};

/**
 * 인쇄용 쪽 그림: PDF 바이트를 열어 쪽마다 dpi로 그린 JPEG. onProgress(다 그린 쪽 수, 모든 쪽 수)
 * @returns {Promise<Array<{ width: number, height: number, bytes: Uint8Array }>>} width·height는 보이는 모양의 pt
 */
export const renderForPrint = async (bytes, { dpi = 200, onProgress, type = "image/jpeg" } = {}) => {
  const id = `print-${Date.now()}`;
  const opened = await openSource(id, "print", bytes);
  const out = [];
  try {
    for (let index = 0; index < opened.numPages; index += 1) {
      const page = await getPage(id, index);
      const size = page.getViewport({ scale: 1 });
      // 아주 큰 쪽은 그림이 너무 커지지 않게 줄인다
      const scale = Math.min(dpi / 72, Math.sqrt(40_000_000 / (size.width * size.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: context, viewport, annotationMode: pdfjs.AnnotationMode.ENABLE, intent: "print" }).promise;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.92));
      out.push({ width: size.width, height: size.height, bytes: new Uint8Array(await blob.arrayBuffer()) });
      canvas.width = 0;
      canvas.height = 0;
      onProgress?.(index + 1, opened.numPages);
    }
  } finally {
    await closeSource(id);
  }
  return out;
};

const getPage = (id, index) => {
  const source = sources.get(id);
  if (!source) return Promise.reject(new Error(`원본 없음: ${id}`));
  if (!source.pages.has(index)) source.pages.set(index, source.doc.getPage(index + 1));
  return source.pages.get(index);
};

/** 쪽 하나의 기본 정보: 돌리지 않은 크기(pt), 보이는 영역, 원본 /Rotate */
export const pageBase = async (id, index) => {
  const page = await getPage(id, index);
  const [x0, y0, x1, y1] = page.view;
  return { w: x1 - x0, h: y1 - y0, view: [x0, y0, x1, y1], pdfRotate: page.rotate };
};

/** 원본의 모든 쪽 기본 정보 */
export const sourceBases = async (id) => {
  const { doc } = sources.get(id);
  return Promise.all(Array.from({ length: doc.numPages }, (_, index) => pageBase(id, index)));
};

/**
 * 쪽을 canvas에 그린다. rotation은 화면에 보이는 전체 각도, scale은 pt당 canvas 픽셀.
 * @returns {{ promise: Promise<void>, cancel: () => void }}
 */
export const renderPage = (id, index, canvas, { scale, rotation }) => {
  let task = null;
  let cancelled = false;
  const promise = getPage(id, index).then((page) => {
    if (cancelled) return;
    const viewport = page.getViewport({ scale, rotation });
    const width = Math.max(1, Math.floor(viewport.width));
    const height = Math.max(1, Math.floor(viewport.height));
    // 다 그린 뒤에 바꿔 끼우도록 따로 그린다 (그리는 동안 흰 화면이 깜빡이지 않게)
    const scratch = document.createElement("canvas");
    scratch.width = width;
    scratch.height = height;
    // 양식 칸(AcroForm)도 PDF에 든 모양 그대로 그린다. ENABLE_FORMS는 칸을 HTML 입력란으로 따로 그리라는 뜻이라
    // 입력란을 띄우지 않는 이 앱에서는 채워 둔 신청서의 값이 화면·인쇄에서 사라졌다
    task = page.render({ canvas: scratch, canvasContext: scratch.getContext("2d"), viewport, annotationMode: pdfjs.AnnotationMode.ENABLE });
    return task.promise.then(() => {
      if (cancelled) return;
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(scratch, 0, 0);
      scratch.width = 0;
      scratch.height = 0;
    });
  });
  return {
    promise: promise.catch((error) => {
      if (cancelled || error?.name === "RenderingCancelledException") return;
      throw error;
    }),
    cancel: () => {
      cancelled = true;
      task?.cancel();
    },
  };
};

/**
 * 글자 조각의 글. 글자 지도(ToUnicode)가 띄어쓰기 글자를 제어 문자(U+0000 등)로 적은 PDF가 있어 띄어쓰기로 바꾼다.
 * 그대로 두면 원래 글자 고치기에서 보이지 않는 네모 글자가 들어가 줄이 벌어진다. (desktop/mcp/pdfTools.mjs와 같다)
 */
export const plainText = (str) => String(str || "").replace(/[\u0000-\u001f\u007f]/g, " ");

const textCache = new Map();
/**
 * 쪽의 글자 조각들 (기본 틀 pt). 찾기와 글자 고치기에 쓴다.
 * @returns {Promise<Array<{ str: string, x: number, y: number, w: number, h: number, size: number, vertical: boolean }>>}
 */
export const pageText = (id, index) => {
  const key = `${id}:${index}`;
  if (!textCache.has(key)) {
    textCache.set(
      key,
      getPage(id, index).then(async (page) => {
        const viewport = page.getViewport({ scale: 1, rotation: 0 });
        const content = await page.getTextContent();
        return content.items
          .map((item) => ({ ...item, str: plainText(item.str) }))
          .filter((item) => item.str && item.str.trim())
          .map((item) => {
            const [a, b, c, d, e, f] = pdfjs.Util.transform(viewport.transform, item.transform);
            const size = Math.hypot(c, d) || Math.hypot(a, b);
            const style = content.styles[item.fontName] || {};
            const ascent = style.ascent || 0.8;
            const vertical = Math.abs(b) > Math.abs(a);
            const w = vertical ? item.height || size : item.width;
            return {
              str: item.str,
              x: e,
              y: f - ascent * size,
              w,
              h: size,
              size,
              vertical,
              baseline: f,
              fontFamily: style.fontFamily || "",
            };
          });
      })
    );
  }
  return textCache.get(key);
};

const imageCache = new Map();
/** 단위 사각형(그림)을 행렬 m으로 옮긴 상자 */
const unitBox = (m) => {
  const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]];
  const ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]];
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};
/**
 * 쪽에 그려진 그림(사진)들. 그림 하나를 떼어 옮기거나 지울 때 쓴다.
 * matrix는 그림의 단위 사각형을 PDF 사용자 공간으로 옮기는 행렬, box는 기본 틀(왼쪽 위 0, pt) 상자다.
 * 스텐실 그림(ImageMask)은 칠한 색으로 그려지는 모양이라 뺀다.
 * @returns {Promise<Array<{ key: string, objId: string | null, inline: object | null, width: number, height: number, matrix: number[], box: { x, y, w, h } }>>}
 */
export const pageImages = (id, index) => {
  const key = `${id}:${index}`;
  if (!imageCache.has(key)) {
    imageCache.set(
      key,
      getPage(id, index).then(async (page) => {
        const viewport = page.getViewport({ scale: 1, rotation: 0 });
        const { fnArray, argsArray } = await page.getOperatorList();
        const { OPS, Util } = pdfjs;
        const out = [];
        const stack = [];
        let ctm = [1, 0, 0, 1, 0, 0];
        fnArray.forEach((fn, i) => {
          const args = argsArray[i];
          switch (fn) {
            case OPS.save:
              stack.push(ctm);
              break;
            case OPS.restore:
              if (stack.length) ctm = stack.pop();
              break;
            case OPS.transform:
              ctm = Util.transform(ctm, args);
              break;
            case OPS.paintFormXObjectBegin:
              stack.push(ctm);
              if (Array.isArray(args[0]) || ArrayBuffer.isView(args[0])) ctm = Util.transform(ctm, [...args[0]]);
              break;
            case OPS.paintFormXObjectEnd:
              if (stack.length) ctm = stack.pop();
              break;
            case OPS.paintImageXObject:
            case OPS.paintInlineImageXObject: {
              const inline = fn === OPS.paintInlineImageXObject ? args[0] : null;
              const width = inline ? inline.width : args[1];
              const height = inline ? inline.height : args[2];
              const box = unitBox(Util.transform(viewport.transform, ctm));
              if (box.w < 2 || box.h < 2 || !width || !height) break;
              out.push({ key: `${i}`, objId: inline ? null : args[0], inline, width, height, matrix: ctm, box });
              break;
            }
            default:
          }
        });
        return out;
      })
    );
  }
  return imageCache.get(key).catch(() => []);
};

/** 풀어 둔 그림 자료(pdf.js) → canvas에 그릴 수 있는 것 */
const drawableOf = (data) => {
  if (data.bitmap) return data.bitmap;
  const { width, height, kind } = data;
  const src = data.data;
  if (!src) return null;
  const rgba = new Uint8ClampedArray(width * height * 4);
  if (kind === pdfjs.ImageKind.RGBA_32BPP) rgba.set(src.subarray(0, rgba.length));
  else if (kind === pdfjs.ImageKind.RGB_24BPP) {
    for (let p = 0, q = 0; q < rgba.length; p += 3, q += 4) {
      rgba[q] = src[p];
      rgba[q + 1] = src[p + 1];
      rgba[q + 2] = src[p + 2];
      rgba[q + 3] = 255;
    }
  } else if (kind === pdfjs.ImageKind.GRAYSCALE_1BPP) {
    // 한 줄은 바이트 단위로 채워져 있다 (1이 흰색)
    const rowBytes = (width + 7) >> 3;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const on = (src[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        const q = (y * width + x) * 4;
        rgba[q] = rgba[q + 1] = rgba[q + 2] = on ? 255 : 0;
        rgba[q + 3] = 255;
      }
    }
  } else return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
  return canvas;
};

const MAX_IMAGE_PIXELS = 24_000_000;
/**
 * 쪽 그림 하나를 화면에 보이는 모양(돌림·뒤집기·기울기 그대로)의 그림 파일로 만든다.
 * 투명한 곳이 있으면 PNG, 없으면 JPEG.
 * @param {number} rotation 화면에 보이는 쪽 전체 각도
 * @returns {Promise<{ bytes: Uint8Array, box: { x, y, w, h } } | null>} box는 화면 틀(돌린 쪽, pt) 상자
 */
export const pageImageBytes = async (id, index, image, rotation) => {
  const page = await getPage(id, index);
  let data = image.inline;
  if (!data) {
    const store = image.objId.startsWith("g_") ? page.commonObjs : page.objs;
    data = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 5000);
      store.get(image.objId, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }
  const drawable = data && drawableOf(data);
  if (!drawable) return null;
  const viewport = page.getViewport({ scale: 1, rotation });
  const m = pdfjs.Util.transform(viewport.transform, image.matrix);
  const box = unitBox(m);
  // 원래 그림의 화소를 살리는 배율 (pt당 화소)
  let k = Math.max(image.width / (Math.hypot(m[0], m[1]) || 1), image.height / (Math.hypot(m[2], m[3]) || 1), 1);
  if (box.w * box.h * k * k > MAX_IMAGE_PIXELS) k = Math.sqrt(MAX_IMAGE_PIXELS / (box.w * box.h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(box.w * k));
  canvas.height = Math.max(1, Math.round(box.h * k));
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.setTransform(k, 0, 0, k, -box.x * k, -box.y * k);
  context.transform(...m);
  // 그림의 첫 줄이 단위 사각형의 위(y=1)에 온다
  context.transform(1 / image.width, 0, 0, -1 / image.height, 0, 1);
  context.drawImage(drawable, 0, 0, image.width, image.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let opaque = true;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] < 255) {
      opaque = false;
      break;
    }
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, opaque ? "image/jpeg" : "image/png", 0.92));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) return null;
  return { bytes: new Uint8Array(await blob.arrayBuffer()), box };
};

/**
 * 쪽의 양식 칸(AcroForm widget). 앱 화면에서 칸에 바로 써넣을 때 쓴다 (값은 저장할 때 desktop/pdf/forms.cjs가 넣는다).
 * rect는 PDF 좌표 [x1, y1, x2, y2] (왼쪽 아래가 0). 단추·서명 칸과 숨은 칸은 뺀다.
 * @returns {Promise<Array<{ id, name, kind: "text"|"checkbox"|"radio"|"choice", value, rect, readOnly, multiline, maxLength, onValue, options, combo, multiple, fontSize, align }>>}
 */
export const pageFields = async (id, index) => {
  // 양식이 없는 PDF는 쪽마다 주석을 읽지 않는다 (쪽이 많은 PDF를 열 때 느려지지 않게)
  const source = sources.get(id);
  if (!source) return [];
  source.hasFields ??= source.doc.getFieldObjects().then((fields) => !!fields && (fields instanceof Map ? fields.size > 0 : Object.keys(fields).length > 0)).catch(() => false);
  if (!(await source.hasFields)) return [];
  const page = await getPage(id, index);
  const annotations = await page.getAnnotations({ intent: "display" });
  const out = [];
  for (const item of annotations) {
    if (item.annotationType !== pdfjs.AnnotationType.WIDGET || !item.fieldName || item.hidden || item.noView) continue;
    let kind = null;
    if (item.fieldType === "Tx") kind = "text";
    else if (item.fieldType === "Btn" && item.checkBox) kind = "checkbox";
    else if (item.fieldType === "Btn" && item.radioButton) kind = "radio";
    else if (item.fieldType === "Ch") kind = "choice";
    if (!kind) continue;
    const options = (item.options || []).map((option) => (typeof option === "string" ? option : option.displayValue ?? option.exportValue));
    let value = item.fieldValue;
    // 체크 칸 값은 켜진 조각의 이름(예: "Yes", 성별 칸이면 "M"·"F"), 꺼졌으면 false. 한 이름에 켜짐 이름이 다른 조각이 여럿일 수 있다
    if (kind === "checkbox") value = item.fieldValue && item.fieldValue !== "Off" ? item.fieldValue : false;
    else if (kind === "radio") value = item.fieldValue && item.fieldValue !== "Off" ? item.fieldValue : null;
    else if (kind === "choice") {
      const list = Array.isArray(value) ? value : value ? [value] : [];
      // 고른 값은 내보낼 값으로 적힐 수 있어 보이는 이름으로 바꾼다
      const shown = list.map((entry) => {
        const found = (item.options || []).find((option) => typeof option === "object" && option.exportValue === entry);
        return found ? found.displayValue ?? entry : entry;
      });
      value = item.multiSelect ? shown : shown[0] ?? "";
    } else value = typeof value === "string" ? value : "";
    out.push({
      id: item.id,
      name: item.fieldName,
      kind,
      value,
      rect: item.rect,
      readOnly: !!item.readOnly,
      required: !!item.required,
      multiline: !!item.multiLine,
      maxLength: item.maxLen || 0,
      onValue: kind === "radio" ? item.buttonValue : kind === "checkbox" ? item.exportValue || "Yes" : null,
      options,
      combo: !!item.combo,
      multiple: !!item.multiSelect,
      fontSize: item.defaultAppearanceData?.fontSize || 0,
      align: ["left", "center", "right"][item.textAlignment || 0] || "left",
    });
  }
  return out;
};

/**
 * 쪽의 메모(PDF 주석 중 글이 든 것: 노트·형광펜·밑줄·글 상자 주석 등). 화면에서 올려 보면 내용을 보인다.
 * icon: 그림(appearance) 없는 노트라 쪽 그림에 보이지 않는 것 (앱이 작은 표시를 그린다)
 * @returns {Promise<Array<{ id, rect, text, author, icon }>>}
 */
export const pageNotes = async (id, index) => {
  const page = await getPage(id, index);
  const annotations = await page.getAnnotations({ intent: "display" });
  const { AnnotationType } = pdfjs;
  return annotations
    .filter((item) => item.annotationType !== AnnotationType.WIDGET && item.annotationType !== AnnotationType.LINK && item.annotationType !== AnnotationType.POPUP)
    .map((item) => ({
      id: item.id,
      rect: item.rect,
      text: String(item.contentsObj?.str || "").trim(),
      author: String(item.titleObj?.str || "").trim(),
      icon: item.annotationType === AnnotationType.TEXT && !item.hasAppearance,
    }))
    .filter((item) => item.text);
};

/** 문서 안 이동 대상(이름 또는 [쪽 참조, …])이 가리키는 쪽 (0부터). 찾지 못하면 null */
const destinationPage = async (doc, dest) => {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const [target] = explicit;
    if (Number.isInteger(target)) return target;
    return target && typeof target === "object" ? await doc.getPageIndex(target) : null;
  } catch {
    return null;
  }
};

/** 바깥 주소로 열 수 있는 링크인지 (http·https만. javascript:·file: 등은 열지 않는다) */
export const webUrl = (value) => {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

/**
 * 쪽의 링크. url: 바깥 주소(http·https), page: 이 원본 안에서 갈 쪽(0부터). rect는 PDF 좌표 [x1, y1, x2, y2]
 * @returns {Promise<Array<{ id, rect, url: string | null, page: number | null }>>}
 */
export const pageLinks = async (id, index) => {
  const source = sources.get(id);
  if (!source) return [];
  const page = await getPage(id, index);
  const annotations = await page.getAnnotations({ intent: "display" });
  const out = [];
  for (const item of annotations) {
    if (item.annotationType !== pdfjs.AnnotationType.LINK) continue;
    const url = webUrl(item.url || item.unsafeUrl);
    const target = item.dest != null ? await destinationPage(source.doc, item.dest) : null;
    if (url || target != null) out.push({ id: item.id, rect: item.rect, url, page: target });
  }
  return out;
};

/**
 * 책갈피(목차). page: 이 원본 안에서 갈 쪽(0부터), url: 바깥 주소
 * @returns {Promise<Array<{ title, page: number | null, url: string | null, items: Array }>>}
 */
export const outlineOf = async (id) => {
  const source = sources.get(id);
  if (!source) return [];
  const outline = await source.doc.getOutline().catch(() => null);
  const walk = async (list = []) =>
    Promise.all(
      list.map(async (item) => ({
        title: String(item.title || "").trim() || "(이름 없음)",
        page: item.dest != null ? await destinationPage(source.doc, item.dest) : null,
        url: webUrl(item.url || item.unsafeUrl),
        items: await walk(item.items || []),
      }))
    );
  return walk(outline || []);
};
