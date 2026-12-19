// 편집한 내용을 PDF 파일 바이트로 만든다 (저장, 다른 이름으로 저장, 고른 쪽 따로 저장).
//
// 처음 연 PDF(primary)를 그대로 불러와 그 위에서 고친다. 그래야 책갈피·양식·문서 정보가 남는다.
// 쪽 순서·지우기·돌리기를 반영하고, 다른 PDF에서 끼워 넣은 쪽과 빈 쪽은 복사해 넣는다.
// 덧붙인 것(글 상자·그림·도형·펜)은 쪽마다 내용 스트림 하나로 그려 넣고, 그 스트림과 원래 모양(JSON)을
// 쪽 사전의 /WenotePDF에 적어 둔다. 다시 열면 restoreEdits.cjs가 그 스트림을 걷어 내고 고칠 수 있게 되살린다.
// 다른 PDF 프로그램에는 평범한 쪽 내용으로 보인다.
//
// 좌표: 덧붙인 것의 위치는 "기본 틀"(돌리지 않은 쪽, 보이는 영역 view의 왼쪽 위가 0, 아래로 갈수록 y가 커지는 pt)에서
// 가운데(cx, cy)와 자기 크기(nw, nh)로 적는다. rot은 만들 때 쪽이 돌아가 보이던 각도(시계 방향)로,
// 그 각도로 볼 때 똑바로 보이게 내용을 돌려 그린다 (renderer/lib/geometry.js와 같은 약속).
const {
  PDFDocument,
  PDFPage,
  PDFName,
  PDFDict,
  PDFArray,
  PDFRef,
  PDFStream,
  degrees,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  setGraphicsState,
  setStrokingColor,
  setFillingColor,
  setLineWidth,
  setLineCap,
  setLineJoin,
  LineCapStyle,
  LineJoinStyle,
  moveTo,
  lineTo,
  closePath,
  stroke,
  fill,
  drawText,
  setCharacterSpacing,
  drawImage,
  drawRectangle,
  drawEllipse,
} = require("pdf-lib");
const fontkit = require("@pdf-lib/fontkit");
const { faceKey, subsetFace, pdfFontName } = require("./fonts.cjs");
const { eraseGlyphs, removeAnnotations, auditRegion } = require("./editText.cjs");
// 가리기 상자 자리와 거기 걸친 글 상자 줄 (화면과 함께 쓰는 ES 모듈)
const { labelsOverCovers, redactRects, redactTextItems } = require("../renderer/lib/redactText.js");
const { auditSaved } = require("./redactAudit.cjs");
const { loadPdf, SAVE_OPTIONS } = require("./pdfLib.cjs");
const { utf8Bytes } = require("./bytes.cjs");
const { fillFields, registerCopiedWidgets } = require("./forms.cjs");
const { dropOrphans, dropStrayLinks, snapshotPages } = require("./orphans.cjs");

const MARKER = "WenotePDF";
const MARKER_VERSION = 1;
const ZERO = degrees(0);
const INHERITABLE = ["Resources", "MediaBox", "CropBox", "Rotate"].map((name) => PDFName.of(name));

/** 쪽의 내용 스트림 참조 목록 (하나뿐이면 [그것]) */
const contentRefs = (node) => {
  const raw = node.get(PDFName.of("Contents"));
  const value = raw instanceof PDFRef ? node.context.lookup(raw) : raw;
  if (value instanceof PDFArray) return value.asArray();
  return raw ? [raw] : [];
};

const hexColor = (value, fallback = "#000000") => {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(value || fallback)) || /^#?([0-9a-f]{6})$/i.exec(fallback);
  const n = parseInt(match[1], 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

const clampOpacity = (value) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1);

/** 그림 바이트의 형식 (PNG·JPEG만 PDF에 바로 넣는다. 다른 형식은 화면이 PNG로 바꿔 보낸다) */
const imageType = (bytes) => {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpeg";
  return null;
};

/** 돌림 각(90의 배수)의 cos·sin. 소수 오차 없이 정확히 0·±1이다 */
const rotationOf = (rot) => {
  const quarter = ((Math.round((rot || 0) / 90) % 4) + 4) % 4;
  return [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ][quarter];
};

/**
 * 쪽 트리에 남은 쪽(keep)과 문서 끝(trailer)에서 닿지 않는 객체를 지운다.
 * pdf-lib은 지운 쪽의 내용·그림을 파일에 그대로 남기므로, 쪽을 지우거나 골라 내보내도 파일이 줄지 않는다.
 * 책갈피·양식이 지운 쪽을 가리키더라도 그 쪽의 내용은 따라가지 않는다 (가리키는 곳은 비게 된다).
 */
const pruneUnreachable = (doc, keepPages) => {
  const { context } = doc;
  const keep = new Set(keepPages.map((page) => page.ref.tag));
  const pageType = PDFName.of("Page");
  const typeKey = PDFName.of("Type");
  const seen = new Set();
  const stack = [context.trailerInfo.Root, context.trailerInfo.Info, context.trailerInfo.Encrypt].filter(Boolean);
  while (stack.length) {
    const object = stack.pop();
    if (object instanceof PDFRef) {
      if (seen.has(object.tag)) continue;
      const target = context.lookup(object);
      if (target instanceof PDFDict && target.get(typeKey) === pageType && !keep.has(object.tag)) continue;
      seen.add(object.tag);
      if (target) stack.push(target);
    } else if (object instanceof PDFDict) {
      for (const [, value] of object.entries()) stack.push(value);
    } else if (object instanceof PDFArray) {
      for (const value of object.asArray()) stack.push(value);
    } else if (object instanceof PDFStream) {
      stack.push(object.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!seen.has(ref.tag)) context.delete(ref);
  }
};

/**
 * @typedef {object} PageEntry
 * @property {string|null} src   원본 PDF의 id. 빈 쪽이면 null
 * @property {number} [index]    원본에서 몇 번째 쪽인지 (0부터)
 * @property {number} rotate     저장할 쪽 돌림 (/Rotate, 0·90·180·270)
 * @property {number[]} view     [x0, y0, x1, y1] 쪽의 보이는 영역 (pdf.js page.view). 빈 쪽은 [0, 0, 너비, 높이]
 * @property {object[]} [items]  덧붙인 것
 *
 * @param {object} input
 * @param {Map<string, Uint8Array>} input.sources  원본 PDF id → 바이트
 * @param {string|null} input.primary  처음 연 PDF의 id (그 문서를 바탕으로 고친다). 없으면 새 PDF를 만든다
 * @param {PageEntry[]} input.pages    저장할 쪽 (이 순서대로)
 * @param {Record<string, Uint8Array>} [input.images]  그림 id → 바이트 (PNG·JPEG)
 * @param {boolean} [input.keepEditable=true]  다시 열어 고칠 수 있게 /WenotePDF를 적는다
 * @param {string} [input.title]  새로 만드는 PDF의 제목
 * @param {Record<string, string|boolean|string[]>} [input.forms]  처음 연 PDF의 양식 칸에 넣을 값 (칸 이름 → 값, forms.cjs)
 * @param {(report: object) => void} [input.onForms]  양식 칸을 채운 결과 (넣은 칸, 못 넣은 까닭)
 * @param {(chars: string[]) => void} [input.onUnsupported]  글꼴에 없어 그리지 못하고 뺀 글자 (이모지 등)
 * @param {string} [input.formFont]  양식 칸의 한글 등을 그릴 앱 글꼴 (fonts.cjs FONTS 키, 기본 noto)
 * @returns {Promise<Uint8Array>}
 */
const buildPdf = async ({ sources, primary = null, pages, images = {}, keepEditable = true, title = "", forms = null, onForms = null, formFont = "noto", redactedText = [], onRedaction = null, auditText = null, onUnsupported = null }) => {
  if (!pages.length) throw new Error("저장할 쪽이 없어요.");
  const loaded = new Map();
  const load = async (id) => {
    if (!loaded.has(id)) {
      const bytes = sources.get(id);
      if (!bytes) throw new Error(`원본 PDF를 찾지 못했어요 (${id}).`);
      loaded.set(id, await loadPdf(bytes));
    }
    return loaded.get(id);
  };
  // 처음 연 PDF의 쪽을 하나도 쓰지 않으면 그 문서(제목·저자·양식)를 바탕으로 삼지 않고 새 PDF로 만든다 (웹판과 같은 규칙)
  const base = !!primary && sources.has(primary) && pages.some((entry) => entry.src === primary);
  const doc = base ? await load(primary) : await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);

  // 1. 쪽 모으기: 처음 연 PDF의 쪽은 처음 쓰일 때 그대로, 다시 쓰이면(복제) 복사본, 다른 PDF의 쪽은 복사한다
  const originals = base ? doc.getPages() : [];
  const before = base ? snapshotPages(originals) : null;
  const used = new Set();
  const plan = pages.map((entry) => {
    if (entry.src == null) return { entry, page: null };
    if (base && entry.src === primary && !used.has(entry.index) && originals[entry.index]) {
      used.add(entry.index);
      return { entry, page: originals[entry.index] };
    }
    return { entry, page: null, copy: true };
  });
  const copyGroups = new Map();
  plan.forEach((item) => {
    if (!item.copy) return;
    if (!copyGroups.has(item.entry.src)) copyGroups.set(item.entry.src, []);
    copyGroups.get(item.entry.src).push(item);
  });
  // 같은 원본의 쪽은 한 번에 복사해야 글꼴·그림 같은 공용 자원이 한 번만 들어간다
  for (const [src, group] of copyGroups) {
    const from = src === primary && base ? doc : await load(src);
    const copied = await doc.copyPages(from, group.map((item) => item.entry.index));
    group.forEach((item, i) => (item.page = copied[i]));
  }
  // 복사한 쪽의 양식 칸 조각을 /AcroForm /Fields에 등록한다 (복제한 쪽의 칸이 같은 이름의 한 칸으로 묶이게)
  const copiedPages = plan.filter((item) => item.copy && item.page).map((item) => item.page);
  // 처음 열어 base로 쓴 PDF에서 복제한 쪽만 먼저 있던 칸과 같은 문서로 본다 (다른 PDF의 같은 이름 칸은 묶지 않는다)
  const pageOrigins = new Map(plan.filter((item) => item.copy && item.page).map((item) => [item.page, item.entry.src === primary && base ? "base" : `src:${item.entry.src}`]));
  if (copiedPages.length) registerCopiedWidgets(doc, copiedPages, [...copyGroups.keys()].map((src) => (src === primary && base ? doc : loaded.get(src))).filter(Boolean), pageOrigins);
  for (const item of plan) {
    if (item.page) continue;
    const [x0, y0, x1, y1] = item.entry.view;
    item.page = PDFPage.create(doc);
    item.page.setMediaBox(0, 0, x1 - x0, y1 - y0);
  }

  // 쪽 트리에서 뺐다가 다시 넣으면 중간 /Pages 노드에서 물려받던 값(쪽 크기·자원)을 잃는다. 쪽에 직접 적어 둔다
  for (const page of originals) {
    for (const key of INHERITABLE) {
      if (page.node.get(key)) continue;
      const value = page.node.getInheritableAttribute(key);
      if (value) page.node.set(key, value);
    }
  }
  for (let i = doc.getPageCount() - 1; i >= 0; i -= 1) doc.removePage(i);
  for (const { page } of plan) doc.addPage(page);

  // 2. 글꼴: 글꼴마다 문서 전체에서 쓴 글자를 모아 한 번만 넣는다
  const faceText = new Map();
  for (const { entry } of plan) {
    for (const item of entry.items || []) {
      if (item.type !== "text") continue;
      const key = faceKey(item.font, item.bold, item.weight);
      faceText.set(key, (faceText.get(key) || "") + (item.lines || []).map((line) => line.text).join(""));
    }
  }
  const fonts = new Map();
  for (const [key, text] of faceText) {
    const unique = [...new Set(text)].join("");
    let bytes = await subsetFace(key, unique);
    // 글꼴에 있는 글자가 하나도 없으면(이모지만 든 글 상자 등) 글자 표(cmap)가 없는 글꼴이 되어 저장이 멈춘다. 공백만 든 글꼴로 바꾸고 글자는 아래에서 걸러 낸다
    const usable = (() => {
      try {
        const probe = fontkit.create(bytes);
        return [...unique].some((ch) => probe.hasGlyphForCodePoint(ch.codePointAt(0)));
      } catch {
        return false;
      }
    })();
    if (!usable) bytes = await subsetFace(key, " ");
    const font = await doc.embedFont(bytes, { subset: false, customName: pdfFontName(key, usable ? unique : " ") });
    fonts.set(key, font);
  }
  // 글꼴에 없는 글자(이모지 등)는 그리지 않고 빼 둔다 (빈 칸으로 저장되지 않게). 저장은 막지 않고 부른 쪽이 알린다
  const skipped = new Set();
  const hasGlyph = (font, ch) => {
    const cp = ch.codePointAt(0);
    try {
      return !!font.embedder?.font?.hasGlyphForCodePoint?.(cp);
    } catch {
      // 글자가 하나도 없는 부분 글꼴은 글자 표(cmap)가 없어 읽다가 멈춘다 = 그릴 글자가 없다
      return false;
    }
  };
  const INVISIBLE = /[\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\p{Cc}]/u;
  const drawable = (font, text) =>
    [...text]
      .filter((ch) => {
        if (hasGlyph(font, ch)) return true;
        if (!INVISIBLE.test(ch) && !/\s/.test(ch)) skipped.add(ch);
        return false;
      })
      .join("");

  // 3. 그림: 같은 그림(도장 등)은 여러 쪽에 찍어도 한 번만 넣는다
  const embedded = new Map();
  const embedImage = async (id) => {
    if (!embedded.has(id)) {
      const bytes = images[id];
      const type = bytes && imageType(bytes);
      if (!type) throw new Error("PNG·JPEG가 아닌 그림은 넣을 수 없어요.");
      embedded.set(id, type === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes));
    }
    return embedded.get(id);
  };
  // 다시 열 때 되살릴 그림 원본 (그림마다 한 번)
  const imageData = new Map();
  const imageDataRef = (id) => {
    if (!imageData.has(id)) imageData.set(id, doc.context.register(doc.context.stream(images[id])));
    return imageData.get(id);
  };

  // 가리기: 뺀 글 상자 줄·주석 수와, 저장 뒤 검사할 쪽
  const redaction = { textLines: 0, annotations: 0, looseOps: 0, labels: [] };
  // 가린 글 (화면이 넘긴 것): 상자 위에 얹은 글 상자가 이것을 담았는지 본다
  const needles = [...new Set(redactedText.map((text) => String(text || "").toLocaleLowerCase().replace(/\s+/g, "")).filter((text) => [...text].length >= 3))];
  const carriesRedacted = (text) => {
    const plain = String(text || "").toLocaleLowerCase().replace(/\s+/g, "");
    return needles.some((needle) => plain.includes(needle));
  };
  const redactPages = [];

  // 4. 쪽마다 돌림과 덧붙인 것
  for (const { entry, page } of plan) {
    page.setRotation(degrees(((entry.rotate % 360) + 360) % 360));
    // 가리기 상자에 걸친 글 상자 줄은 쪽 내용에도 /WenotePDF에도 넣지 않는다 (redactText.js)
    const textRedaction = redactTextItems(entry.items);
    const items = textRedaction.items;
    if (textRedaction.lines) redaction.textLines += textRedaction.lines;
    // 원래 글자 직접 고치기: 고친 자리의 원래 글자를 쪽 내용에서 지운다 (새 글은 아래에서 글 상자로 그린다).
    // 떼어 낸 그림(image)은 원래 그림을 지우고 아래에서 그림으로 다시 그린다
    const erase = entry.erase || [];
    if (!items.length && !erase.length) continue;
    const { node, doc: pageDoc } = page;
    const { context } = pageDoc;
    // 가리기: 상자에 걸친 원래 글자를 먼저 지운다. 이 지우기는 되돌릴 원래 내용을 남기지 않는다
    // (아래 OrigContents는 가린 뒤의 내용이라, 다시 열어 가리기 상자를 걷어 내도 가린 글자가 돌아오지 않는다)
    const redact = redactRects(items);
    if (redact.length) {
      redaction.looseOps += eraseGlyphs(page, redact, entry.view)?.loose || 0;
      // 상자와 겹치는 주석(링크 주소·메모·자유 글)도 뺀다
      redaction.annotations += removeAnnotations(page, redact, entry.view);
      // 가리기 상자 위에 얹은 글 상자는 남기되, 가린 글과 같은 글을 담았으면 얹은 표시로 보지 않고 따로 알린다
      const index = plan.findIndex((item) => item.page === page);
      const labels = labelsOverCovers(items);
      const leaking = labels.filter((label) => carriesRedacted(label.text));
      redactPages.push({ index, rects: redact, view: entry.view, labels: labels.filter((label) => !leaking.includes(label)) });
      for (const label of leaking) redaction.labels.push({ page: index + 1, start: [...label.text.replace(/\s+/g, " ").trim()].slice(0, 12).join("") });
    }
    const erased = erase.length ? eraseGlyphs(page, erase.map((part) => (part.image ? { ...part.rect, image: true } : part.rect)), entry.view) : null;
    const [vx0, , , vy1] = entry.view;
    // 원래 내용 스트림. 자원을 더하면 pdf-lib이 쪽을 정리하며(normalize) q/Q 스트림을 덧대므로, 그 전에 적어 두고
    // 저장 끝에 늘어난 것을 모두 표시에 남긴다 (다시 열 때 원래대로 걷어 낸다)
    const originalContents = new Set(contentRefs(node));
    const states = new Map();
    const graphicsState = (opacity, multiply = false) => {
      const value = clampOpacity(opacity);
      if (value === 1 && !multiply) return undefined;
      const key = `${value}:${multiply}`;
      if (!states.has(key)) {
        const dict = context.obj({ Type: "ExtGState", ca: value, CA: value, ...(multiply ? { BM: "Multiply" } : {}) });
        states.set(key, node.newExtGState("GS", dict));
      }
      return states.get(key);
    };
    const fontNames = new Map();
    const fontName = (font) => {
      if (!fontNames.has(font)) fontNames.set(font, node.newFontDictionary(font.name, font.ref));
      return fontNames.get(font);
    };
    const imageNames = new Map();
    const imageName = (id, image) => {
      if (!imageNames.has(id)) imageNames.set(id, node.newXObject("Image", image.ref));
      return imageNames.get(id);
    };
    const usedImages = new Set();

    const ops = [];
    for (const item of items) {
      const nw = Math.max(0, item.nw || 0);
      const nh = Math.max(0, item.nh || 0);
      const [c, s] = rotationOf(item.rot);
      // 가운데로 옮기고 rot만큼(반시계) 돌린 틀에서, 가운데가 0이고 y가 위로 커지는 좌표로 그린다
      ops.push(pushGraphicsState(), concatTransformationMatrix(c, s, -s, c, vx0 + item.cx, vy1 - item.cy));
      const left = -nw / 2;
      const top = nh / 2;
      if (item.type === "text") {
        const font = fonts.get(faceKey(item.font, item.bold, item.weight));
        const name = fontName(font);
        const color = hexColor(item.color);
        const gs = graphicsState(item.opacity);
        // 자간: 화면(CSS letter-spacing)처럼 글자마다 뒤에 더한다. 이 글 상자의 q…Q 안에서만 쓰인다
        if (item.tracking) ops.push(setCharacterSpacing(item.tracking * item.size));
        for (const line of item.lines || []) {
          const lineText = line.text ? drawable(font, line.text) : "";
          if (!lineText) continue;
          ops.push(
            ...drawText(font.encodeText(lineText), {
              font: name,
              size: item.size,
              color,
              x: left + (line.x || 0),
              y: top - line.y,
              rotate: ZERO,
              xSkew: ZERO,
              ySkew: ZERO,
              graphicsState: gs,
            })
          );
        }
      } else if (item.type === "image") {
        const image = await embedImage(item.image);
        usedImages.add(item.image);
        const name = imageName(item.image, image);
        ops.push(
          ...drawImage(name, {
            x: left,
            y: -nh / 2,
            width: nw,
            height: nh,
            rotate: ZERO,
            xSkew: ZERO,
            ySkew: ZERO,
            graphicsState: graphicsState(item.opacity),
          })
        );
      } else if (item.type === "rect" || item.type === "ellipse") {
        const width = item.stroke ? Math.max(0, item.width || 0) : 0;
        const multiply = item.blend === "multiply";
        const options = {
          color: item.fill ? hexColor(item.fill) : undefined,
          borderColor: width ? hexColor(item.stroke) : undefined,
          borderWidth: width,
          graphicsState: graphicsState(item.opacity, multiply),
        };
        // 화면처럼 테두리가 상자 안쪽에 그려지도록 선 두께의 절반만큼 안으로 그린다
        if (item.type === "rect") {
          ops.push(
            ...drawRectangle({
              ...options,
              x: left + width / 2,
              y: -nh / 2 + width / 2,
              width: Math.max(0, nw - width),
              height: Math.max(0, nh - width),
              rotate: ZERO,
              xSkew: ZERO,
              ySkew: ZERO,
            })
          );
        } else {
          ops.push(
            ...drawEllipse({
              ...options,
              x: 0,
              y: 0,
              xScale: Math.max(0, nw / 2 - width / 2),
              yScale: Math.max(0, nh / 2 - width / 2),
              rotate: ZERO,
            })
          );
        }
      } else if (item.type === "ink" || item.type === "line") {
        const gs = graphicsState(item.opacity, item.blend === "multiply");
        const color = hexColor(item.color);
        const width = Math.max(0.1, item.width || 1);
        let strokes = item.type === "ink" ? item.strokes || [] : [item.points || []];
        const arrow = item.type === "line" && item.arrow && strokes[0]?.length === 2 ? strokes[0] : null;
        // 화살표 줄기는 화살촉 밑동 조금 안쪽까지만 (끝점까지 그리면 둥근 선 끝이 화살촉 앞·옆으로 삐져나온다. ItemView.jsx arrowShaftEnd와 같다)
        if (arrow) {
          const [[ax, ay], [bx, by]] = arrow;
          const length = Math.hypot(bx - ax, by - ay);
          const back = length ? Math.min(length, Math.max(6, width * 3.2) * Math.cos(0.45) * 0.8) : 0;
          strokes = [[arrow[0], length ? [bx - ((bx - ax) / length) * back, by - ((by - ay) / length) * back] : arrow[1]]];
        }
        ops.push(pushGraphicsState());
        if (gs) ops.push(setGraphicsState(gs));
        ops.push(setStrokingColor(color), setLineWidth(width), setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round));
        for (const points of strokes) {
          if (!points.length) continue;
          const [first, ...rest] = points;
          ops.push(moveTo(left + first[0], top - first[1]));
          if (!rest.length) ops.push(lineTo(left + first[0], top - first[1]));
          for (const [x, y] of rest) ops.push(lineTo(left + x, top - y));
          ops.push(stroke());
        }
        // 화살표 머리 (끝점 쪽)
        if (arrow) {
          const [[ax, ay], [bx, by]] = arrow;
          const angle = Math.atan2(-(by - ay), bx - ax);
          const size = Math.max(6, width * 3.2);
          const tip = [left + bx, top - by];
          const wing = (sign) => [tip[0] - size * Math.cos(angle + sign * 0.45), tip[1] - size * Math.sin(angle + sign * 0.45)];
          const [l, r] = [wing(1), wing(-1)];
          ops.push(setFillingColor(color), moveTo(...tip), lineTo(...l), lineTo(...r), closePath(), fill());
        }
        ops.push(popGraphicsState());
      }
      ops.push(popGraphicsState());
    }

    // 원래 쪽 내용이 그래픽 상태(좌표 변환 등)를 바꾼 채 끝나도 덧붙인 것이 제자리에 그려지도록 q … Q로 감싼다
    const pre = context.register(context.contentStream([pushGraphicsState()]));
    const post = context.register(context.contentStream([popGraphicsState()]));
    const wrapped = node.wrapContentStreams(pre, post);
    if (!wrapped) {
      context.delete(pre);
      context.delete(post);
    }
    const overlay = context.register(context.contentStream(ops));
    node.addContentStream(overlay);
    // 이번에 늘어난 내용 스트림 (덧붙인 것, 감싸는 q/Q, pdf-lib이 덧댄 q/Q)
    const added = contentRefs(node).filter((ref) => !originalContents.has(ref));

    if (keepEditable) {
      // 스트림 사전은 객체 스트림에 묶이지 않고 그대로 적힌다. 그래서 파일 바이트에 "/WenotePDF"가 늘 보여, 다시 열 때 바로 알아본다
      const data = context.register(context.flateStream(utf8Bytes(JSON.stringify({ version: MARKER_VERSION, items, erase })), { Type: `${MARKER}Data` }));
      const imageRefs = Object.fromEntries([...usedImages].map((id) => [id, imageDataRef(id)]));
      node.set(
        PDFName.of(MARKER),
        context.obj({
          V: MARKER_VERSION,
          Stream: overlay,
          Added: added,
          // 글자를 지웠으면 원래 내용·자원 (다시 열 때 원래 글자로 되돌리고 다시 고칠 수 있게)
          ...(erased?.contents ? { OrigContents: erased.contents } : {}),
          ...(erased ? (erased.resources ? { OrigResources: erased.resources } : { ResInherited: true }) : {}),
          Data: data,
          Images: imageRefs,
          // 덧붙인 것이 쓴 쪽 자원 이름. 다시 열 때 함께 걷어 내야 다시 저장해도 글꼴·그림이 쌓이지 않는다
          Res: {
            Font: [...fontNames.values()],
            XObject: [...imageNames.values()],
            ExtGState: [...states.values()],
          },
        })
      );
    }
  }

  // 5. 양식 칸 값 (처음 연 PDF의 양식에만 있다)
  if (base && forms && Object.keys(forms).length) {
    const report = await fillFields(doc, forms, { font: formFont });
    onForms?.(report);
  }

  // 지운 쪽을 가리키는 양식 칸·책갈피·링크·이름 목적지를 걷어 낸다 (지운 쪽에 적은 값·제목이 파일에 남지 않게)
  if (before) dropOrphans(doc, before);
  // 복제한 쪽의 링크가 쪽 트리 밖의 복사본을 가리키지 않게 한다
  dropStrayLinks(doc);

  // 6. 문서 정보
  doc.setModificationDate(new Date());
  doc.setProducer("wepdf");
  if (!base) {
    doc.setCreationDate(new Date());
    doc.setCreator("wepdf");
    if (title) doc.setTitle(title);
  }

  if (skipped.size) onUnsupported?.([...skipped]);

  await doc.flush();
  pruneUnreachable(doc, doc.getPages());
  // 고친 쪽이 있어도 객체 스트림으로 묶는다 (되살릴 표시는 위의 Data 스트림 사전으로 찾는다). 묶지 않으면 큰 PDF는 1.5배 넘게 커진다
  const saved = await doc.save({ ...SAVE_OPTIONS, useObjectStreams: true });
  // 가리기가 있으면 저장한 바이트를 다시 읽어 가리기 자리에 글이 남았는지 검사한다 (남았으면 부른 쪽이 사람에게 알린다)
  // auditText: pdf.js로 다시 뽑은 글 조각 자리로 보는 검사 (데스크톱 메인은 넘기고, 웹은 문서 화면이 저장 뒤에 따로 한다)
  if (redactPages.length && onRedaction) onRedaction({ ...redaction, pages: redactPages, ...(await auditSaved(saved, redactPages, redactedText, auditText)) });
  return saved;
};

module.exports = { buildPdf, imageType, pruneUnreachable, redactRects, MARKER };
