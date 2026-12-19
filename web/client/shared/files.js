// 브라우저에서 파일 고르기·읽기·내려받기. 탭 틀(host)과 문서 화면(doc)이 함께 쓴다.
//
// Chrome·Edge는 파일 접근 API(showOpenFilePicker)로 고른 파일을 그 자리에 다시 저장할 수 있다.
// 그 밖의 브라우저는 <input type=file>로 열고, 저장하면 내려받기 폴더에 내려받는다.
// 고르기 창은 탭 틀(맨 위 창)에서 띄운다. 사용자가 누른 것(활성화)은 문서 화면(iframe)에서 맨 위 창으로 올라가지만 거꾸로는 가지 않아서다.

import { assertFileUnchanged, fileRevision, hashBytes } from "./fileSafety.js";

export const PDF_EXTENSIONS = [".pdf"];
export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"];
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

const extOf = (name) => (/\.[^.]+$/.exec(name || "")?.[0] || "").toLowerCase();
export const isPdfName = (name) => PDF_EXTENSIONS.includes(extOf(name));
export const isImageName = (name) => IMAGE_EXTENSIONS.includes(extOf(name));
export const isPdfFile = (file) => isPdfName(file.name) || file.type === "application/pdf";
export const isImageFile = (file) => isImageName(file.name) || (/^image\//.test(file.type) && !/svg/.test(file.type));

const latin1 = new TextDecoder("latin1");

/** 앞쪽 1KB 안에 %PDF- 가 있으면 PDF로 본다 (desktop/main/pdfFiles.cjs와 같다) */
export const looksLikePdf = (bytes) => latin1.decode(bytes.subarray(0, 1024)).includes("%PDF-");

/**
 * 암호(보안 설정)가 걸렸는지(desktop/main/pdfFiles.cjs isEncrypted와 같다), wepdf가 덧붙인 것을 적어 둔 PDF인지
 * (desktop/pdf/buildPdf.cjs MARKER. 그런 PDF만 서버에서 되살린다). 큰 PDF도 글자로 한 번만 바꿔 본다.
 */
export const scanPdf = (bytes) => {
  const text = latin1.decode(bytes);
  return { encrypted: /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(text), marked: text.includes("/WenotePDF") };
};

export const readBytes = async (file) => new Uint8Array(await file.arrayBuffer());

/** 맨 위 창 (탭 틀). 문서 화면을 따로 열었으면 그 창 */
export const topWindow = () => {
  try {
    return window.top.wenoteHost ? window.top : window;
  } catch {
    return window;
  }
};

export const canPickHandles = () => typeof topWindow().showOpenFilePicker === "function";
export const canSaveHandles = () => typeof topWindow().showSaveFilePicker === "function";

const PICKER_TYPES = {
  all: [{ description: "PDF·그림", accept: { "application/pdf": [".pdf"], "image/*": IMAGE_EXTENSIONS } }],
  pdf: [
    { description: "PDF", accept: { "application/pdf": [".pdf"] } },
    { description: "그림", accept: { "image/*": IMAGE_EXTENSIONS } },
  ],
  image: [{ description: "그림", accept: { "image/*": IMAGE_EXTENSIONS } }],
};
const ACCEPT = { all: [".pdf", ...IMAGE_EXTENSIONS].join(","), pdf: [".pdf", ...IMAGE_EXTENSIONS].join(","), image: IMAGE_EXTENSIONS.join(",") };

const isAbort = (error) => error?.name === "AbortError";

/**
 * 파일을 고른다. kind: "all"(열기) | "pdf"(끼워 넣기: PDF와 그림) | "image"
 * @returns {Promise<null | Array<{ file: File, handle: FileSystemFileHandle | null }>>} 취소하면 null
 */
export const pickFiles = async ({ kind = "all", multiple = true, id = "wenote-pdf-open" } = {}) => {
  const win = topWindow();
  if (typeof win.showOpenFilePicker === "function") {
    try {
      const handles = await win.showOpenFilePicker({ id, multiple, types: PICKER_TYPES[kind], excludeAcceptAllOption: false });
      return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
    } catch (error) {
      if (isAbort(error)) return null;
      // 막혀 있으면(정책·iframe 등) 평범한 고르기 창으로
      console.warn("[wepdf] 파일 접근 API를 쓰지 못해 기본 고르기 창을 띄워요.", error);
    }
  }
  return pickWithInput(win.document, { accept: ACCEPT[kind], multiple });
};

const pickWithInput = (doc, { accept, multiple }) =>
  new Promise((resolve) => {
    const input = doc.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = "none";
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener("change", () => finish(input.files?.length ? [...input.files].map((file) => ({ file, handle: null })) : null));
    input.addEventListener("cancel", () => finish(null));
    doc.body.appendChild(input);
    input.click();
  });

/** 저장할 파일을 고른다 (파일 접근 API가 있을 때만). 취소하면 null */
export const pickSaveHandle = async (suggestedName) => {
  const win = topWindow();
  try {
    return await win.showSaveFilePicker({
      id: "wenote-pdf-save",
      suggestedName,
      types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }],
    });
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
};

/** 그 파일에 쓸 수 있게 허락을 받는다 (처음 한 번 묻는다). 사용자가 누른 직후에 불러야 한다 */
export const ensureWritable = async (handle) => {
  const options = { mode: "readwrite" };
  if ((await handle.queryPermission?.(options)) === "granted") return true;
  return (await handle.requestPermission?.(options)) === "granted";
};

export const writeHandle = async (handle, bytes, expected = null) => {
  await assertFileUnchanged(handle, expected);
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
    return fileRevision(await handle.getFile(), await hashBytes(bytes));
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
};

/** 파일 접근 API가 없으면 내려받기로 저장한다 */
export const download = (bytes, name, type = "application/pdf") => {
  const win = topWindow();
  // 문서 화면(iframe)을 닫아도 내려받기가 끊기지 않게 맨 위 창의 주소로 만든다
  const url = win.URL.createObjectURL(new win.Blob([bytes], { type }));
  const link = win.document.createElement("a");
  link.href = url;
  link.download = name;
  link.style.display = "none";
  win.document.body.appendChild(link);
  link.click();
  link.remove();
  win.setTimeout(() => win.URL.revokeObjectURL(url), 60 * 1000);
};

export const describeWriteError = (error) => {
  if (error?.name === "NotAllowedError") return "이 파일에 쓸 수 있게 허락하지 않았어요. 다른 이름으로 저장해 주세요.";
  if (error?.name === "NoModificationAllowedError" || error?.name === "InvalidStateError") {
    return "다른 프로그램이 이 파일을 쓰고 있거나 쓸 수 없는 곳이에요. PDF를 열어 둔 프로그램을 닫거나 다른 이름으로 저장해 주세요.";
  }
  if (error?.name === "QuotaExceededError") return "디스크에 남은 자리가 없어요.";
  return error?.message || String(error);
};
