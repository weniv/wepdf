// 웹 버전의 window.wenotePdf. 문서 화면(desktop/renderer)은 데스크톱과 같은 코드를 쓰고, 이 통로만 바꾼다.
//
// 데스크톱(desktop/preload.cjs → main.cjs)이 하던 일을 이렇게 나눈다:
//   - 탭·창 제목·닫을 때 묻기·파일 열기 → 탭 틀(web/client/host, 이 화면을 iframe으로 띄운 맨 위 창)
//   - 원본 PDF 들고 있기·저장·인쇄·도장 목록 → 이 화면 (브라우저 파일 접근 API, IndexedDB)
//   - PDF 만들기·되살리기·암호 풀기·원래 글자 살피기·글자 지운 쪽 만들기 → 이 브라우저의 Web Worker
//     (engine/, desktop/pdf와 같은 코드). 문서·글자·파일 이름·암호는 어떤 형태로도 서버로 보내지 않는다.
//     서버에서 받는 것은 화면·글꼴·wasm 같은 정적 파일뿐이다 (scripts/web-privacy.mjs가 확인한다).
import { call } from "./engine/client.js";
import notices from "../../../desktop/pdf/notices.cjs";
import saveLock from "../../../desktop/pdf/saveLock.cjs";
import { printPages } from "./print.js";
import { auditText, mergeTextAudit } from "../../../desktop/renderer/lib/textAudit.js";
import { openForAudit } from "../../../desktop/renderer/lib/pdfjs.js";
import { getSetting, recentFiles, recoveryLockName, rememberRecent, removeRecovery, saveRecovery, stamps } from "../shared/store.js";
import {
  canSaveHandles,
  describeWriteError,
  download,
  ensureWritable,
  isImageFile,
  isPdfFile,
  looksLikePdf,
  MAX_IMAGE_BYTES,
  pickFiles,
  pickSaveHandle,
  readBytes,
  writeHandle,
} from "../shared/files.js";
import { isMac, shortcutOf, TAB_KEYS } from "../shared/keys.js";

const host = (() => {
  try {
    return window.parent !== window ? window.parent.wenoteHost || null : null;
  } catch {
    return null;
  }
})();
if (!host) {
  // 문서 화면만 따로 열었으면 탭 틀로 간다
  window.location.replace("./");
  throw new Error("wepdf: 탭 틀에서 열어야 해요.");
}

const EVENTS = ["doc:load", "menu:command", "app:close-request", "app:recent", "app:notice", "settings:thumbnails"];
const listeners = new Map(EVENTS.map((channel) => [channel, new Set()]));
const emit = (channel, payload) => {
  for (const listener of listeners.get(channel)) {
    try {
      listener(payload);
    } catch (error) {
      console.error(error);
    }
  }
};

// ── 이 탭의 문서 ────────────────────────────────────────────────────
/** 이 탭의 원본 PDF: 화면이 쓰는 id(src1…) → { name, bytes }. 엔진(Worker)도 같은 id로 따로 들고 있다 */
const sources = (() => {
  const map = new Map();
  let counter = 0;
  return {
    add: ({ name, bytes }) => {
      counter += 1;
      const id = `src${counter}`;
      map.set(id, { name, bytes });
      return id;
    },
    setBytes: (id, bytes) => {
      const source = map.get(id);
      if (source) source.bytes = bytes;
    },
    bytesOf: (id) => map.get(id)?.bytes || null,
    has: (id) => map.has(id),
    clear: () => {
      map.clear();
      call("clear").catch(() => {});
    },
  };
})();
// 자동 보관: 이 문서 화면의 표시. 살아 있는 동안 자물쇠를 쥐어, 꺼진 뒤 남은 보관만 되살릴 것으로 알아본다
const recoveryId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
try {
  navigator.locks?.request(recoveryLockName(recoveryId), () => new Promise(() => {}));
} catch {
  // 자물쇠를 못 쓰는 브라우저는 보관을 되살릴 때 아무것도 되살리지 않는다
}
const RECOVERY_MAX_BYTES = 100 * 1024 * 1024;
const doc = {
  /** 저장할 파일 (파일 접근 API로 열었거나 저장한 파일). 없으면 저장할 때 고른다 */
  handle: null,
  revision: null,
  name: null,
  /** 처음 연 PDF의 원본 id. 그 PDF를 바탕으로 저장한다 (책갈피·양식이 남게) */
  primary: null,
  /** 처음 연 PDF의 편집 제한(보안 설정)을 풀었거나 전자서명이 있으면, 처음 저장할 때 다른 이름으로 저장을 묻는다 */
  saveAsFirst: false,
  /** 여는 암호로 열었거나 '암호 걸어 저장'했으면 그 암호. 저장할 때 다시 건다 (이 화면의 메모리에만 있다) */
  lockPassword: null,
};
const displayName = () => doc.name || "새 탭";

const describeTime = (time) => {
  const date = new Date(time);
  const now = new Date();
  const hm = date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `오늘 ${hm}에 열었어요`;
  return `${date.toLocaleDateString("ko-KR", { month: "long", day: "numeric" })} ${hm}에 열었어요`;
};

/** 시작 화면의 최근 파일 (StartScreen은 { path, name, folder }도 받는다) */
const recentList = async () =>
  (await recentFiles()).map((entry) => ({ path: `recent:${entry.id}`, name: entry.name, folder: describeTime(entry.opened) }));

/**
 * 원본 PDF 하나를 준비한다 (엔진이 살핀다): wepdf가 덧붙인 것을 적어 둔 PDF면 되살리고(덧붙인 것을 걷어 낸 바이트),
 * 편집 제한(보안 설정)만 걸린 PDF면 풀고, 전자서명이 있는지 본다. 여는 암호가 필요하면 encrypted (화면이 암호를 묻는다).
 * @returns {Promise<{ id, name, bytes, restored, encrypted, unlocked, signed, warning? }>} 화면(App.jsx)에 보낼 원본
 */
const prepareSource = async (name, input) => {
  const bytes = new Uint8Array(input);
  const id = sources.add({ name, bytes });
  let result;
  try {
    result = await call("open", { id, bytes });
  } catch (error) {
    // 살피지 못한 PDF(망가진 것 등)도 화면(pdf.js)이 열 수 있으면 연다. 엔진에는 그대로 받아 둔다
    await call("put", { id, bytes }).catch(() => {});
    const warning = `'${name}'을(를) 살피지 못했어요 (${error.message}). wepdf로 넣은 글 상자·그림이 있었다면 저장할 때 한 번 더 들어갈 수 있어요.`;
    return { id, name, bytes, restored: null, encrypted: false, unlocked: false, signed: false, warning };
  }
  if (result.encrypted) {
    doc.noRecovery = true;
    return { id, name, bytes, restored: null, encrypted: true, unlocked: false, signed: false };
  }
  // 여는 암호를 풀어 둔 평문은 보관하지 않는다 (보관본이 남으면 암호가 소용없다)
  if (result.unlocked) doc.noRecovery = true;
  const kept = result.bytes || bytes;
  sources.setBytes(id, kept);
  return { id, name, bytes: kept, restored: result.restored || null, encrypted: false, unlocked: !!result.unlocked, signed: !!result.signed };
};

/** 탭 틀이 준 문서(spec)로 화면에 보낼 내용을 만든다 (desktop main.cjs payloadOf) */
const payloadOf = async (spec = {}) => {
  sources.clear();
  doc.handle = spec.handle || null;
  doc.revision = spec.revision || null;
  doc.saveAsFirst = false;
  doc.lockPassword = null;
  doc.name = spec.name || null;
  doc.primary = null;
  doc.noRecovery = false;
  doc.recoveredFrom = spec.recoveredFrom || null;
  const payload = {
    tabId: 0,
    filePath: null,
    name: displayName(),
    sources: [],
    primary: null,
    images: null,
    notice: null,
    recentFiles: [],
    showThumbnails: getSetting("showThumbnails"),
  };
  if (spec.kind === "pdf") {
    const source = await prepareSource(spec.name, spec.bytes);
    doc.primary = source.id;
    Object.assign(payload, { filePath: spec.name, sources: [source], primary: source.id });
    doc.saveAsFirst = source.unlocked || source.signed;
    if (spec.recovered) payload.recovered = true;
    const notice = notices.openNotice(source);
    if (spec.recovered) payload.notice = "자동 보관한 고친 내용을 다시 열었어요. 저장하면 새 파일로 저장해요.";
    else if (notice) payload.notice = notice;
    else if (source.restored) payload.notice = "wepdf로 넣은 글 상자·그림을 다시 고칠 수 있어요.";
    else if (source.warning) payload.notice = source.warning;
  } else if (spec.kind === "images") {
    payload.images = spec.images.map((image) => ({ name: image.name, bytes: new Uint8Array(image.bytes) }));
  } else {
    payload.recentFiles = await recentList();
  }
  return payload;
};

// ── 끌어다 놓은 파일 ────────────────────────────────────────────────
// 화면은 끌어놓은 파일을 pathForFile로 "경로"로 바꿔 openPaths·readForInsert에 넘긴다. 웹에는 경로가 없어
// 파일을 표에 적어 두고 그 표의 이름을 돌려준다. 끌어놓을 때 파일 접근 핸들도 받아 두면 그 파일에 다시 저장할 수 있다.
const fileTokens = new Map();
let tokenCounter = 0;
let droppedHandles = new Map();
const fileKey = (file) => `${file.name}\u0000${file.size}\u0000${file.lastModified}`;

window.addEventListener(
  "drop",
  (event) => {
    droppedHandles = new Map();
    for (const item of event.dataTransfer?.items || []) {
      if (item.kind !== "file" || typeof item.getAsFileSystemHandle !== "function") continue;
      const file = item.getAsFile();
      if (!file) continue;
      const handle = item.getAsFileSystemHandle().then((value) => (value?.kind === "file" ? value : null), () => null);
      droppedHandles.set(fileKey(file), handle);
    }
  },
  true
);

const tokenFor = (file) => {
  tokenCounter += 1;
  fileTokens.set(String(tokenCounter), { file, handle: droppedHandles.get(fileKey(file)) || null });
  return `webfile:${tokenCounter}/${file.name}`;
};

/** 경로(표 이름)들을 { file, handle } 또는 { recentId }로 */
const resolvePaths = async (paths) => {
  const out = [];
  for (const item of paths || []) {
    if (typeof item !== "string") continue;
    if (item.startsWith("recent:")) {
      out.push({ recentId: item.slice("recent:".length) });
      continue;
    }
    const match = /^webfile:(\d+)\//.exec(item);
    const entry = match && fileTokens.get(match[1]);
    if (!entry) continue;
    fileTokens.delete(match[1]);
    out.push({ file: entry.file, handle: entry.handle ? await entry.handle : null });
  }
  return out;
};

// ── 저장 ────────────────────────────────────────────────────────────
const usedSources = (pages) => {
  const ids = new Set(pages.map((page) => page.src).filter(Boolean));
  if (doc.primary && sources.has(doc.primary)) ids.add(doc.primary);
  return [...ids].filter((id) => sources.has(id));
};

/** 고친 내용을 반영한 PDF 바이트를 엔진(이 브라우저의 Worker)에서 만든다 */
/**
 * 가리기 저장 뒤 검사의 글자 근거: Worker가 만든 PDF를 이 화면의 pdf.js로 다시 읽어 가리기 상자 자리에 글 조각이 남았는지 본다
 * (데스크톱은 메인이 buildPdf의 auditText로 한다). 암호를 걸었으면 그 암호로 연다
 */
const auditSavedText = async (bytes, redaction, redactedText, password) => {
  if (!redaction?.pages?.length || redaction.textChecked) return redaction;
  try {
    return mergeTextAudit(redaction, await auditText((data) => openForAudit(data, password), bytes, redaction.pages, redactedText));
  } catch {
    return mergeTextAudit(redaction, { leftovers: redaction.pages.map((entry) => ({ page: entry.index + 1, text: 0, unread: 1 })), samePages: [] });
  }
};

const buildBytes = async ({ pages, images = {}, forms = null, keepEditable, title, password = null, redactedText = [] }) => {
  const ids = usedSources(pages);
  const primary = doc.primary && ids.includes(doc.primary) ? doc.primary : null;
  const result = await call("build", { primary, pages, images, forms, keepEditable, title, password, redactedText });
  if (!result?.bytes) throw new Error("PDF를 만들지 못했어요.");
  lastFormProblems = result.formProblems || [];
  lastUnsupported = result.unsupported || [];
  lastRedaction = await auditSavedText(result.bytes, result.redaction || null, redactedText, password);
  return result.bytes;
};
let lastRedaction = null;
let lastFormProblems = [];
let lastUnsupported = [];

/** 되살려 연 문서의 옛 자동 보관을 지운다 */
const dropRecoveredFrom = async () => {
  if (!doc.recoveredFrom) return;
  const id = doc.recoveredFrom;
  doc.recoveredFrom = null;
  await removeRecovery(id);
};

const stripPdf = (name) => String(name || "").replace(/\.pdf$/i, "");

/**
 * 저장 (desktop main.cjs doc:save). 저장할 곳을 먼저 정하고(누른 직후여야 고르기 창·허락 창이 뜬다) 엔진에서 PDF를 만든다.
 * 파일 접근 API가 없는 브라우저는 내려받는다.
 * plain이면 '암호 빼고 저장': 새 파일 하나만 암호 없이 쓴다 (원래 파일은 고를 수 없고, 탭의 파일·다시 걸 암호는 그대로)
 */
const save = async ({ pages, images = {}, forms = null, saveAs = false, exportOnly = false, suggestedName = "", password = null, plain = false, redactedText = [] }) => {
  if (plain && !doc.lockPassword) return { error: saveLock.NOT_LOCKED };
  // 암호가 있는 탭(여는 암호로 열었거나 '암호 걸어 저장'한 탭)은 어떻게 저장해도(내려받기 포함) 같은 암호로 잠근다 ('암호 빼고 저장'만 빼고)
  const lock = saveLock.lockFor({ password, lockPassword: doc.lockPassword, plain });
  // 고른 쪽만 따로 저장·암호 빼고 저장은 새 파일만 쓰고 탭은 그대로 둔다
  const copyOnly = exportOnly || plain;
  const baseName = suggestedName || (plain ? saveLock.plainCopyName(displayName()) : stripPdf(displayName()) || "문서");
  // 편집 제한을 풀어 열었거나 전자서명이 있는 PDF는 처음 저장할 때 다른 이름으로 (원본의 보안 설정·서명을 지키게)
  let target = copyOnly || saveAs || doc.saveAsFirst ? null : doc.handle;
  let viaDownload = false;
  try {
    if (target) {
      if (!(await ensureWritable(target))) return { error: "이 파일에 다시 저장하려면 쓰기를 허락해 주세요. 다른 이름으로 저장할 수도 있어요." };
    } else if (canSaveHandles()) {
      try {
        target = await pickSaveHandle(`${baseName}.pdf`);
        if (!target) return null;
        // 암호를 뺀 채로 원래 파일을 덮어쓰지 않는다
        if (plain && doc.handle && (await doc.handle.isSameEntry(target).catch(() => false))) return { error: saveLock.SAME_FILE };
      } catch (error) {
        // 고르기 창을 띄우지 못했으면(누른 직후가 아닐 때 등) 내려받는다
        console.warn("[wepdf] 저장 창을 띄우지 못해 내려받아요.", error);
        viaDownload = true;
      }
    } else viaDownload = true;
  } catch (error) {
    return { error: describeWriteError(error) };
  }

  let fileName = target ? target.name : `${baseName}.pdf`;
  let bytes;
  try {
    bytes = await buildBytes({ pages, images, forms, keepEditable: getSetting("keepEditable") !== false, title: stripPdf(fileName), password: lock, redactedText });
  } catch (error) {
    return { error: notices.friendlyError(error.message, "저장하지 못했어요. 다른 이름으로 저장해 보세요.") };
  }
  try {
    if (target) {
      let revision;
      try {
        revision = await writeHandle(target, bytes, target === doc.handle ? doc.revision : null);
      } catch (error) {
        if (error?.name !== "FileChangedError") throw error;
        // 열어 둔 사이 다른 프로그램이 내용을 바꿨다: 거절하지 않고 묻는다
        const answer = await host.ask(window, {
          message: "다른 프로그램이 이 파일을 바꿨어요.",
          detail: "wepdf에서 연 뒤에 파일이 달라졌어요. 그대로 저장하면 그 바뀐 내용이 사라져요.",
          buttons: [
            { id: "saveas", label: "다른 이름으로 저장", primary: true },
            { id: "overwrite", label: "덮어쓰기" },
            { id: "cancel", label: "취소" },
          ],
          cancelId: "cancel",
        });
        if (answer === "overwrite") revision = await writeHandle(target, bytes, null);
        else if (answer === "saveas") {
          const picked = canSaveHandles() ? await pickSaveHandle(`${baseName}.pdf`) : null;
          if (!picked) return null;
          target = picked;
          fileName = target.name;
          revision = await writeHandle(target, bytes, null);
        } else return null;
      }
      if (!copyOnly) doc.revision = revision;
    }
    else download(bytes, fileName);
  } catch (error) {
    return { error: describeWriteError(error) };
  }
  if (!copyOnly) {
    if (lock) doc.lockPassword = lock;
    doc.saveAsFirst = false;
    doc.handle = target || null;
    if (!doc.handle) doc.revision = null;
    doc.name = fileName;
    host.saved(window, { name: fileName, handle: doc.handle });
    if (target) rememberRecent(target).catch(() => {});
  }
  return { filePath: viaDownload ? `내려받기 폴더/${fileName}` : fileName, name: fileName, size: bytes.length, encrypted: !!lock, plain: !!plain, formProblems: lastFormProblems, unsupported: lastUnsupported, redaction: lastRedaction };
};

// ── 글쇠 (메뉴 단축키) ──────────────────────────────────────────────
window.addEventListener(
  "keydown",
  (event) => {
    if (event.defaultPrevented || event.isComposing || document.querySelector(".print-preview[open]")) return;
    const shortcut = shortcutOf(event);
    if (!shortcut) return;
    event.preventDefault();
    // 화면(App.jsx)이 같은 글쇠를 또 받지 않게 한다
    event.stopImmediatePropagation();
    if (shortcut.command) emit("menu:command", shortcut.command);
    else host.action(window, shortcut.action);
  },
  true
);

// ── 통로 ────────────────────────────────────────────────────────────
let initial = null;

window.wenotePdf = {
  platform: isMac ? "darwin" : "win32",
  web: true,
  shortcuts: TAB_KEYS,
  getInitialDocument: () => {
    if (!initial) initial = payloadOf(host.attach(window, bridgeForHost));
    return initial;
  },
  setDirty: (dirty) => host.setDirty(window, !!dirty),
  /**
   * 자동 보관 (데스크톱 main.cjs doc:autosave와 같은 약속): 고친 내용을 다시 고칠 수 있는 PDF로 이 브라우저의 IndexedDB에 둔다.
   * request가 null이면 지운다. 암호를 푼 문서·너무 큰 문서는 보관하지 않는다
   */
  autosave: async (request) => {
    if (!request) {
      // 저장했거나 되돌려 고친 내용이 없어졌다: 되살려 연 문서의 옛 보관도 함께 지운다 (다음에 또 되살리자고 묻지 않게)
      await removeRecovery(recoveryId);
      await dropRecoveredFrom();
      return { cleared: true };
    }
    if (doc.noRecovery || doc.lockPassword) {
      await removeRecovery(recoveryId);
      await dropRecoveredFrom();
      return { skipped: true };
    }
    const ids = usedSources(request.pages);
    const primary = doc.primary && ids.includes(doc.primary) ? doc.primary : null;
    const result = await call("build", { primary, pages: request.pages, images: request.images || {}, forms: request.forms || null, keepEditable: true, title: stripPdf(displayName()) });
    if (!result?.bytes || result.bytes.length > RECOVERY_MAX_BYTES) {
      await removeRecovery(recoveryId);
      return { skipped: true };
    }
    try {
      await saveRecovery({ id: recoveryId, name: displayName(), time: Date.now(), bytes: result.bytes });
    } catch (error) {
      // 용량 초과 등으로 못 썼다: 쓰기가 실패하면 같은 키의 옛 보관은 그대로 남으니(마지막 성공 보관) 지우지 않고 알리기만 한다
      return { failed: true, error: error?.message || String(error) };
    }
    // 되살려 연 문서면, 새로 보관을 마쳤으니 옛 보관을 지운다
    await dropRecoveredFrom();
    return { saved: true, size: result.bytes.length };
  },
  /** 문서를 불러오지 못했다: 탭을 열기 전의 빈 탭으로 되돌린다 */
  loadFailed: () => host.loadFailed(window),
  openPaths: async (paths) => host.openEntries(window, await resolvePaths(paths)),
  openDialog: () => host.openDialog(window),
  readForInsert: async ({ paths = null, kind = "pdf" } = {}) => {
    let entries;
    if (paths) entries = (await resolvePaths(paths)).filter((entry) => entry.file);
    else {
      entries = await pickFiles({ kind: kind === "image" ? "image" : "pdf", id: kind === "image" ? "wenote-pdf-image" : "wenote-pdf-insert" });
      if (!entries) return null;
    }
    const pdfs = [];
    const images = [];
    const errors = [];
    for (const { file } of entries) {
      try {
        if (isPdfFile(file)) {
          const bytes = await readBytes(file);
          if (!looksLikePdf(bytes)) throw new Error("PDF 파일이 아니에요.");
          const source = await prepareSource(file.name, bytes);
          if (source.warning) errors.push(source.warning);
          pdfs.push(source);
        } else if (isImageFile(file)) {
          if (file.size > MAX_IMAGE_BYTES) throw new Error("50MB보다 큰 그림은 넣을 수 없어요.");
          images.push({ name: file.name, bytes: await readBytes(file) });
        }
      } catch (error) {
        errors.push(`${file.name}: ${error.message}`);
      }
    }
    return { pdfs, images, errors };
  },
  save,
  /** 쪽 나누기 (desktop doc:save-parts): 나눈 부분마다 PDF를 브라우저 안에서 만들어 내려받는다 */
  saveParts: async ({ parts = [], images = {}, forms = null, redactedText = [] } = {}) => {
    if (!parts.length) return { error: "저장할 쪽이 없어요." };
    const names = [];
    const redaction = [];
    try {
      for (const [i, part] of parts.entries()) {
        const fileName = `${String(part.name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "문서"}.pdf`;
        const bytes = await buildBytes({ pages: part.pages, images, forms, keepEditable: getSetting("keepEditable") !== false, title: stripPdf(fileName), password: doc.lockPassword, redactedText });
        if (lastRedaction) redaction.push(lastRedaction);
        download(bytes, fileName);
        names.push(fileName);
        // 한꺼번에 내려받으면 브라우저가 몇 개를 빠뜨릴 수 있어 조금씩 띄운다
        if (i < parts.length - 1) await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } catch (error) {
      return { error: error.message };
    }
    return { folder: "내려받기 폴더", count: names.length, names, redaction };
  },
  /** 쪽 그림(PNG)을 내려받는다 (브라우저 안에서 그린 것, 서버로 가지 않는다). 여러 쪽이면 브라우저가 여러 파일 내려받기를 물을 수 있다 */
  saveImages: async ({ baseName = "문서", pages = [] } = {}) => {
    if (!pages.length) return { error: "저장할 쪽이 없어요." };
    const safeBase = String(baseName).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "문서";
    for (const [i, page] of pages.entries()) {
      download(page.bytes, `${safeBase} ${page.number}쪽.png`, "image/png");
      // 한꺼번에 누르면 브라우저가 몇 개를 빠뜨릴 수 있어 조금씩 띄운다
      if (i < pages.length - 1) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return { folder: "내려받기 폴더", count: pages.length };
  },
  /** 고른 그림 하나를 내려받는다 */
  saveImage: async ({ name = "그림", bytes, type = "image/png" } = {}) => {
    if (!bytes?.length) return { error: "저장할 그림이 없어요." };
    const safeName = String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "그림";
    const fileName = `${safeName}.${type === "image/jpeg" ? "jpg" : "png"}`;
    download(bytes, fileName, type);
    return { path: fileName };
  },
  build: async ({ pages, images = {}, forms = null }) => {
    try {
      return { bytes: await buildBytes({ pages, images, forms, keepEditable: false }) };
    } catch (error) {
      return { error: error.message };
    }
  },
  print: (pages, title) => printPages(pages, title),
  /**
   * 여는 암호를 넣어 연 원본을 그 암호로 푼다 (그래야 저장·인쇄·글자 고치기가 된다).
   * 암호와 원본은 이 브라우저의 엔진(Worker)에만 간다. → { ok, signed } 또는 { error }
   */
  unlockSource: async ({ src, password }) => {
    const bytes = sources.bytesOf(src);
    if (!bytes) return { error: "원본을 찾지 못했어요." };
    try {
      const result = await call("unlock", { id: src, bytes, password: String(password ?? "") });
      sources.setBytes(src, result.bytes);
      doc.noRecovery = true;
      if (src === doc.primary) {
        doc.saveAsFirst = true;
        // 저장할 때 같은 암호로 다시 잠근다
        doc.lockPassword = String(password ?? "");
      }
      return { ok: true, signed: !!result.signed, relock: src === doc.primary };
    } catch (error) {
      return { error: error.message };
    }
  },
  inspectText: async ({ src, index, rect, view }) => {
    try {
      return await call("inspect", { src, index, rect, view });
    } catch (error) {
      return { editable: false, reason: error.message };
    }
  },
  previewPage: async ({ src, index, rects, view }) => {
    try {
      return await call("preview", { src, index, rects, view });
    } catch (error) {
      return { error: error.message };
    }
  },
  setName: (name) => {
    if (typeof name !== "string") return;
    doc.handle = null;
    doc.primary = null;
    doc.lockPassword = null;
    doc.name = name.slice(0, 200);
    host.setName(window, doc.name);
  },
  stamps,
  openLink: (url) => {
    try {
      const parsed = new URL(url);
      if (["http:", "https:"].includes(parsed.protocol)) window.open(parsed.href, "_blank", "noopener,noreferrer");
    } catch {
      // 잘못된 주소는 무시한다
    }
  },
  /** 오른쪽 단추 메뉴의 붙여넣기: 브라우저가 허락하면 클립보드의 글·그림 (서버로 가지 않는다). 막히면 null */
  readClipboard: async () => {
    try {
      const out = { text: "", image: null };
      for (const item of await navigator.clipboard.read()) {
        const imageType = item.types.find((type) => type.startsWith("image/"));
        if (imageType && !out.image) out.image = new Uint8Array(await (await item.getType(imageType)).arrayBuffer());
        if (item.types.includes("text/plain") && !out.text) out.text = await (await item.getType("text/plain")).text();
      }
      return out;
    } catch {
      return null;
    }
  },
  // 웹에서는 파일 위치를 열 수 없다
  showInFolder: () => {},
  answerClose: (confirmed) => host.answerClose(window, !!confirmed),
  pathForFile: (file) => (file ? tokenFor(file) : ""),
  on: (channel, listener) => {
    if (!listeners.has(channel)) throw new Error(`알 수 없는 이벤트: ${channel}`);
    listeners.get(channel).add(listener);
    return () => listeners.get(channel).delete(listener);
  },
};

/** 탭 틀이 이 화면에 알리는 것 (desktop main.cjs가 webContents.send로 보내던 것) */
const bridgeForHost = {
  load: async (spec) => emit("doc:load", await payloadOf(spec)),
  command: (command) => emit("menu:command", String(command)),
  closeRequest: () => emit("app:close-request", "save"),
  recentChanged: async () => emit("app:recent", await recentList()),
  thumbnails: (enabled) => emit("settings:thumbnails", !!enabled),
  /** 탭 틀의 "이미 연 파일인가" 확인 */
  handle: () => doc.handle,
  /** 자동 보관 표시 (탭을 버리거나 저장하고 닫을 때 탭 틀이 그 보관을 지운다) */
  recoveryId,
  /** 되살려 연 문서의 옛 자동 보관 id (탭을 닫을 때 함께 지운다) */
  recoveredFrom: () => doc.recoveredFrom,
  /** 다시 걸 암호가 있는지 (탭 틀이 메뉴 '암호 빼고 저장…'을 켜고 끈다. 암호 자체는 넘기지 않는다) */
  locked: () => !!doc.lockPassword,
  name: () => displayName(),
};
