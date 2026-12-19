// wepdf 웹 — 탭 틀 (데스크톱 desktop/main/main.cjs의 창·탭 관리를 브라우저 한 화면에서)
//
// 메뉴 줄, 탭 줄(desktop/renderer/tabs/tabs.js 그대로), 탭마다 문서 화면 하나(doc.html을 띄운 iframe).
// 문서 화면은 window.wenoteHost로 부탁하고(web/client/doc/bridge.js), 틀은 문서 화면이 넘겨준 통로(bridge)로 알린다.
import { createMenuBar } from "./menu.js";
import { fileRevision, hashBytes } from "../shared/fileSafety.js";
import { downloadItems } from "./family.js";
import { alertDialog, askDialog, toast } from "./dialogs.js";
import { carryFromFormer } from "../shared/carry.js";
import { clearRecent, getRecent, getSetting, liveRecoveryIds, putCarriedStamps, recentFiles, recoveries, rememberRecent, removeRecent, removeRecovery, setSetting } from "../shared/store.js";
import { canPickHandles, isImageFile, isPdfFile, looksLikePdf, MAX_IMAGE_BYTES, pickFiles, readBytes } from "../shared/files.js";
import { isMac, MOD, shortcutOf, TAB_KEYS } from "../shared/keys.js";
import "./host.css";
import { trackPageview } from "./analytics.js";

trackPageview();

const frames = document.querySelector(".frames");
/** PC 설치형 wepdf를 내려받는 곳 */
const DOWNLOAD_URL = "https://weniversity.co.kr/store/wepdf/";
const VERSION = __APP_VERSION__;

/** 탭: { id, frame, bridge, spec, name, handle, dirty, hasDoc, attached } */
let tabs = [];
let activeId = null;
let tabCounter = 0;
let closedIndex = 0;
let tabListener = null;

const tabOf = (win) => tabs.find((tab) => tab.frame.contentWindow === win);
const activeTab = () => tabs.find((tab) => tab.id === activeId);
const displayName = (tab) => tab.name || "새 탭";
// 손대지 않은 빈 탭 (파일을 열면 새 탭 대신 이 탭에 연다)
const isBlank = (tab) => tab && tab.attached && !tab.hasDoc && !tab.dirty && !tab.name;

// ── 탭 줄 (tabs.js가 쓰는 통로: desktop/tabsPreload.cjs와 같은 모양) ──
const sendTabs = () => {
  tabListener?.({
    tabs: tabs.map((tab) => ({ id: tab.id, title: displayName(tab), dirty: tab.dirty, path: tab.handle ? tab.name : "" })),
    activeId,
  });
  const tab = activeTab();
  document.title = tab ? `${tab.dirty ? "● " : ""}${displayName(tab)} - wepdf` : "wepdf";
};

window.wenotePdfTabs = {
  shortcuts: TAB_KEYS,
  onUpdate: (listener) => {
    tabListener = listener;
  },
  ready: () => sendTabs(),
  activate: (id) => activate(id),
  close: (id) => requestClose(tabs.find((tab) => tab.id === id)),
  newTab: () => createTab(),
  move: (id, index) => {
    const from = tabs.findIndex((tab) => tab.id === id);
    if (from < 0) return;
    const [tab] = tabs.splice(from, 1);
    tabs.splice(Math.max(0, Math.min(tabs.length, index)), 0, tab);
    sendTabs();
  },
};

const focusActive = () => {
  if (document.querySelector(".host-backdrop")) return;
  const tab = activeTab();
  if (tab) tab.frame.contentWindow?.focus();
};

const activate = (id) => {
  const tab = tabs.find((item) => item.id === id);
  if (!tab) return;
  activeId = id;
  // 숨긴 탭도 크기는 그대로 둔다 (쪽 폭 맞추기가 0으로 재지 않게 display:none을 쓰지 않는다)
  for (const item of tabs) item.frame.classList.toggle("is-active", item.id === id);
  sendTabs();
  focusActive();
};

/** 탭을 연다. spec: { kind: "pdf", name, bytes, handle } | { kind: "images", name, images } | 없음(빈 탭) */
const createTab = (spec = null) => {
  tabCounter += 1;
  const frame = document.createElement("iframe");
  frame.className = "doc-frame";
  frame.title = "PDF 문서";
  frame.src = "doc.html";
  const tab = { id: tabCounter, frame, bridge: null, spec, name: spec?.name || null, handle: spec?.handle || null, dirty: !!spec && (spec.kind === "images" || !!spec.recovered), hasDoc: !!spec, attached: false };
  const at = tabs.findIndex((item) => item.id === activeId);
  tabs.splice(at >= 0 ? at + 1 : tabs.length, 0, tab);
  frames.appendChild(frame);
  activate(tab.id);
  return tab;
};

const destroyTab = (tab) => {
  if (!tabs.includes(tab)) return;
  closedIndex = tabs.indexOf(tab);
  // 저장했거나 버리고 닫은 문서의 자동 보관은 지운다 (다음에 되살리자고 묻지 않게)
  if (tab.bridge?.recoveryId) removeRecovery(tab.bridge.recoveryId);
  const recoveredFrom = tab.bridge?.recoveredFrom?.();
  if (recoveredFrom) removeRecovery(recoveredFrom);
  tabs = tabs.filter((item) => item !== tab);
  tab.frame.remove();
  // 브라우저에서는 창을 닫을 수 없으니 마지막 탭을 닫으면 빈 탭을 하나 둔다
  if (!tabs.length) {
    createTab();
    return;
  }
  if (activeId === tab.id) activate(tabs[Math.min(tabs.length - 1, Math.max(0, closedIndex))].id);
  else sendTabs();
};

/** 탭을 닫는다. 고친 내용이 있으면 저장할지 묻고, 저장하면 화면이 저장을 마친 뒤 answerClose로 다시 온다 */
const requestClose = async (tab) => {
  if (!tab || tab.asking) return;
  if (tab.dirty && tab.bridge) {
    tab.asking = true;
    activate(tab.id);
    const answer = await askDialog({
      message: `'${displayName(tab)}'의 변경 내용을 저장할까요?`,
      detail: "저장하지 않으면 고친 내용이 사라져요.",
      buttons: [
        { id: "save", label: "저장", primary: true },
        { id: "discard", label: "저장 안 함" },
        { id: "cancel", label: "취소" },
      ],
      cancelId: "cancel",
    });
    tab.asking = false;
    if (answer === "save") tab.bridge.closeRequest();
    else if (answer === "discard") destroyTab(tab);
    else focusActive();
    return;
  }
  destroyTab(tab);
};

const nextTab = (step) => {
  if (tabs.length < 2) return;
  const index = tabs.findIndex((tab) => tab.id === activeId);
  activate(tabs[(index + step + tabs.length) % tabs.length].id);
};

// ── 파일 열기 ─────────────────────────────────────────────────────────

const broadcastRecent = () => {
  for (const tab of tabs) if (isBlank(tab)) tab.bridge?.recentChanged();
};

const remember = (handle) => {
  if (!handle) return;
  rememberRecent(handle)
    .then(broadcastRecent)
    .catch(() => {});
};

/** 최근 파일을 다시 연다 (읽기를 다시 허락받아야 할 수 있다) */
const resolveRecent = async (id) => {
  const entry = await getRecent(id).catch(() => null);
  if (!entry) {
    broadcastRecent();
    return null;
  }
  try {
    const options = { mode: "read" };
    if ((await entry.handle.queryPermission(options)) !== "granted" && (await entry.handle.requestPermission(options)) !== "granted") {
      await alertDialog({ message: `'${entry.name}'을(를) 열지 못했어요.`, detail: "파일을 읽을 수 있게 허락해 주세요." });
      return null;
    }
    return { file: await entry.handle.getFile(), handle: entry.handle };
  } catch (error) {
    if (error?.name === "NotFoundError") {
      await removeRecent(id);
      broadcastRecent();
    }
    await alertDialog({ message: `'${entry.name}'을(를) 열지 못했어요.`, detail: error?.name === "NotFoundError" ? "파일이 없어요. 옮겼거나 지웠을 수 있어요." : error.message });
    return null;
  }
};

/** 이미 연 파일이면 그 탭 */
const findOpen = async (handle) => {
  for (const tab of tabs) {
    if (tab.handle && (await tab.handle.isSameEntry(handle).catch(() => false))) return tab;
  }
  return null;
};

/** 문서를 연다: 손대지 않은 빈 탭이면 그 탭에, 아니면 새 탭으로 */
const openDoc = (spec, source) => {
  if (isBlank(source)) {
    Object.assign(source, { name: spec.name, handle: spec.handle || null, hasDoc: true, dirty: spec.kind === "images" || !!spec.recovered });
    source.bridge.load(spec);
    activate(source.id);
    return source;
  }
  return createTab(spec);
};

/** 그림 파일들로 새 PDF 탭을 연다 (그림 한 장이 한 쪽) */
const openImages = async (files, source) => {
  const images = [];
  for (const file of files) {
    try {
      if (file.size > MAX_IMAGE_BYTES) throw new Error("50MB보다 큰 그림은 넣을 수 없어요.");
      images.push({ name: file.name, bytes: await readBytes(file) });
    } catch (error) {
      await alertDialog({ message: `'${file.name}'을(를) 열지 못했어요.`, detail: error.message });
    }
  }
  if (!images.length) return;
  const first = files[0].name.replace(/\.[^.]+$/, "");
  openDoc({ kind: "images", images, name: images.length > 1 ? `${first} 외 ${images.length - 1}장.pdf` : `${first}.pdf` }, source);
};

/**
 * 파일을 탭으로 연다. PDF는 하나씩, 그림은 모아서 새 PDF 하나로 (desktop main.cjs openPaths)
 * @param {Array<{ file?: File, handle?: FileSystemFileHandle, recentId?: string }>} entries
 */
const openEntries = async (entries, source = activeTab()) => {
  const images = [];
  let reusable = source;
  for (const entry of entries || []) {
    let { file, handle = null } = entry;
    if (entry.recentId) {
      const found = await resolveRecent(entry.recentId);
      if (!found) continue;
      ({ file, handle } = found);
    }
    if (!file) continue;
    if (isImageFile(file) && !isPdfFile(file)) {
      images.push(file);
      continue;
    }
    if (handle) {
      const opened = await findOpen(handle);
      if (opened) {
        activate(opened.id);
        continue;
      }
    }
    let bytes;
    try {
      bytes = await readBytes(file);
    } catch (error) {
      await alertDialog({ message: `'${file.name}'을(를) 열지 못했어요.`, detail: error.message });
      continue;
    }
    if (!looksLikePdf(bytes)) {
      await alertDialog({ message: `'${file.name}'을(를) 열지 못했어요.`, detail: "PDF 파일이 아니에요." });
      continue;
    }
    reusable = openDoc({ kind: "pdf", name: file.name, bytes, handle, revision: fileRevision(file, await hashBytes(bytes)) }, reusable);
    remember(handle);
  }
  if (images.length) await openImages(images, reusable);
};

const openDialog = async (source = activeTab()) => {
  const entries = await pickFiles({ kind: "all" });
  if (entries) await openEntries(entries, source);
};

const newFromImages = async () => {
  const entries = await pickFiles({ kind: "image", id: "wenote-pdf-image" });
  if (entries) await openImages(entries.map((entry) => entry.file), activeTab());
};

// ── 문서 화면이 부탁하는 것 (desktop/preload.cjs → main.cjs ipcMain) ──

window.wenoteHost = {
  // 문서 화면이 묻는 창을 띄운다 (덮어쓰기 확인 등)
  ask: (_win, options) => askDialog(options),
  /** 문서 화면이 준비됐다. 열 문서(spec)를 돌려준다 */
  attach: (win, bridge) => {
    const tab = tabOf(win);
    if (!tab) return {};
    tab.bridge = bridge;
    tab.attached = true;
    const spec = tab.spec || {};
    // 바이트는 문서 화면이 가져가므로 틀에서는 놓는다
    tab.spec = null;
    return spec;
  },
  setDirty: (win, dirty) => {
    const tab = tabOf(win);
    if (!tab || tab.dirty === dirty) return;
    tab.dirty = dirty;
    sendTabs();
  },
  /** 문서 화면이 문서를 불러오지 못했다: 열기 전에 미리 정해 둔 이름·고친 내용 표시를 지우고 빈 탭으로 되돌린다 */
  loadFailed: (win) => {
    const tab = tabOf(win);
    if (!tab) return;
    Object.assign(tab, { name: null, handle: null, hasDoc: false, dirty: false });
    sendTabs();
  },
  /** 화면에서 새로 만든 문서(이어붙이기·그림으로 만들기)의 이름. 열었던 파일과의 연결은 끊는다 (덮어쓰지 않게) */
  setName: (win, name) => {
    const tab = tabOf(win);
    if (!tab) return;
    Object.assign(tab, { name, handle: null, hasDoc: true });
    sendTabs();
  },
  saved: (win, { name, handle }) => {
    const tab = tabOf(win);
    if (!tab) return;
    Object.assign(tab, { name, handle: handle || null, hasDoc: true });
    sendTabs();
    remember(handle);
  },
  openEntries: (win, entries) => openEntries(entries, tabOf(win)),
  openDialog: (win) => openDialog(tabOf(win)),
  /** 닫기 요청("저장")에 답한다: 저장했으면 닫는다 */
  answerClose: (win, confirmed) => {
    const tab = tabOf(win);
    if (!tab) return;
    if (confirmed) {
      tab.dirty = false;
      destroyTab(tab);
    } else focusActive();
  },
  action: (_win, name) => actions[name]?.(),
};

// ── 메뉴 ──────────────────────────────────────────────────────────────

const send = (command) => () => {
  activeTab()?.bridge?.command(command);
};

const setShowThumbnails = (enabled) => {
  setSetting("showThumbnails", enabled);
  for (const tab of tabs) tab.bridge?.thumbnails(enabled);
};

const showAbout = () =>
  alertDialog({
    message: `wepdf ${VERSION} (웹)`,
    detail: "브라우저에서 쓰는 PDF 편집기\n쪽 정리, 글 상자, 도장, 펜, 가리기\n\nPDF는 이 브라우저 안에서만 다루고, 서버로 보내지 않아요.\n도장 목록과 최근 파일은 이 브라우저에만 남아요.\nAI 연결(Claude Desktop·Claude Code·ChatGPT)은 PC 설치형에서 쓸 수 있어요.\n\n© WENIV",
  });

const actions = {
  newTab: () => createTab(),
  closeTab: () => requestClose(activeTab()),
  open: () => openDialog(),
  toggleThumbnails: () => setShowThumbnails(!getSetting("showThumbnails")),
};

// 받침이 있으면 "은", 없으면 "는" (Claude Code 연결은 / Claude Code 열기는)
const topic = (word) => {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code < 11172 && code % 28 === 0 ? "는" : "은";
};

/** PC 설치형에서만 되는 기능: 내려받는 곳을 알린다 (wenote 웹판과 같다) */
const desktopOnly = async (feature) => {
  const answer = await askDialog({
    message: `${feature}${topic(feature)} PC 설치형 wepdf에서만 제공합니다.`,
    detail: "Windows·Mac용 wepdf를 위니버시티에서 내려받을 수 있어요. 설치한 뒤 메뉴 AI에서 Claude Desktop·Claude Code·ChatGPT Desktop·Codex에 연결하면, AI가 PDF를 읽고 쪽 정리·글 상자·도장·원래 글자 고치기를 해 줘요. Claude Code 열기를 누르면 새 터미널 창에 Claude Code가 열려요.",
    buttons: [
      { id: "download", label: "다운로드 페이지 열기", primary: true },
      { id: "close", label: "닫기" },
    ],
    cancelId: "close",
  });
  if (answer === "download") window.open(DOWNLOAD_URL, "_blank", "noopener");
};


const recentSubmenu = async () => {
  const list = await recentFiles();
  return list.length
    ? [
        ...list.map((entry) => ({ label: entry.name, onClick: () => openEntries([{ recentId: entry.id }]) })),
        { separator: true },
        {
          label: "목록 지우기",
          onClick: async () => {
            await clearRecent();
            broadcastRecent();
          },
        },
      ]
    : [{ label: "최근 파일 없음", disabled: true }];
};
// 최근 파일 하위 메뉴는 메뉴를 열기 전에 미리 읽어 둔다
let recentItems = [{ label: "최근 파일 없음", disabled: true }];
const refreshRecentMenu = () =>
  recentSubmenu()
    .then((items) => {
      recentItems = items;
    })
    .catch(() => {});

const template = () => {
  const thumbs = getSetting("showThumbnails");
  return [
    {
      label: "파일",
      items: () => [
        { label: "새 탭", hint: TAB_KEYS.newTab, onClick: actions.newTab },
        { label: "새 창", onClick: () => window.open(window.location.href, "_blank") },
        { label: "열기…", hint: `${MOD}+O`, onClick: actions.open },
        ...(canPickHandles() ? [{ label: "최근 파일", submenu: recentItems }] : []),
        { separator: true },
        { label: "저장", hint: `${MOD}+S`, onClick: send("save") },
        { label: "다른 이름으로 저장…", hint: `${MOD}+Shift+S`, onClick: send("saveAs") },
        { label: "암호 걸어 저장…", onClick: send("saveEncrypted") },
        // 지금 탭에 다시 걸 암호가 있을 때만 (여는 암호로 열었거나 암호 걸어 저장한 탭)
        { label: "암호 빼고 저장…", disabled: !activeTab()?.bridge?.locked?.(), onClick: send("saveDecrypted") },
        { label: "고른 쪽만 따로 저장…", onClick: send("export:pages") },
        { label: "쪽을 그림으로 저장…", onClick: send("export:images") },
        {
          label: "다시 고칠 수 있게 저장",
          checked: getSetting("keepEditable") !== false,
          title: "저장한 PDF를 wepdf로 다시 열면 글 상자·도장을 고칠 수 있게 저장해요.",
          onClick: () => setSetting("keepEditable", getSetting("keepEditable") === false),
        },
        { separator: true },
        { label: "인쇄…", hint: `${MOD}+P`, onClick: send("print") },
        { separator: true },
        { label: "PDF 이어붙이기…", onClick: send("merge") },
        { label: "그림으로 새 PDF 만들기…", onClick: newFromImages },
        { separator: true },
        { label: "탭 닫기", hint: TAB_KEYS.closeTab, onClick: actions.closeTab },
      ],
    },
    {
      label: "편집",
      items: () => [
        { label: "실행 취소", hint: `${MOD}+Z`, onClick: send("edit:undo") },
        { label: "다시 실행", hint: isMac ? `Shift+${MOD}+Z` : `${MOD}+Y`, onClick: send("edit:redo") },
        { separator: true },
        { label: "잘라내기", hint: `${MOD}+X`, onClick: send("edit:cut") },
        { label: "복사", hint: `${MOD}+C`, onClick: send("edit:copy") },
        { label: "붙여넣기", hint: `${MOD}+V`, onClick: send("edit:paste") },
        { label: "복제", hint: `${MOD}+D`, onClick: send("edit:duplicate") },
        { label: "지우기", hint: "Delete", onClick: send("edit:delete") },
        { label: "모두 선택", hint: `${MOD}+A`, onClick: send("edit:selectAll") },
        { separator: true },
        { label: "맨 앞으로", hint: `${MOD}+Shift+]`, onClick: send("edit:front") },
        { label: "앞으로 한 칸", hint: `${MOD}+]`, onClick: send("edit:forward") },
        { label: "뒤로 한 칸", hint: `${MOD}+[`, onClick: send("edit:backward") },
        { label: "맨 뒤로", hint: `${MOD}+Shift+[`, onClick: send("edit:back") },
        { separator: true },
        { label: "찾기…", hint: `${MOD}+F`, onClick: send("edit:find") },
        { label: "찾아 바꾸기…", hint: isMac ? `Option+${MOD}+F` : `${MOD}+H`, onClick: send("edit:replace") },
        { label: "다음 찾기", hint: "F3", onClick: send("edit:findNext") },
        { label: "이전 찾기", hint: "Shift+F3", onClick: send("edit:findPrevious") },
      ],
    },
    {
      label: "도구",
      items: () => [
        { label: "고르기", hint: "V", onClick: send("tool:select") },
        { label: "글 상자", hint: "T", onClick: send("tool:text") },
        { label: "원래 글자 고치기", hint: "E", onClick: send("tool:retype") },
        { label: "그림·도장…", hint: "I", onClick: send("tool:image") },
        { label: "차트 만들기…", onClick: send("chart:new") },
        { separator: true },
        { label: "펜", hint: "P", onClick: send("tool:pen") },
        { label: "형광펜", hint: "H", onClick: send("tool:highlight") },
        { label: "가리기", hint: "W", onClick: send("tool:cover") },
        { separator: true },
        { label: "사각형", hint: "R", onClick: send("tool:rect") },
        { label: "원", hint: "O", onClick: send("tool:ellipse") },
        { label: "선", hint: "L", onClick: send("tool:line") },
        { label: "화살표", hint: "A", onClick: send("tool:arrow") },
      ],
    },
    {
      label: "쪽",
      items: () => [
        { label: "왼쪽으로 돌리기", hint: `${MOD}+Shift+L`, onClick: send("page:rotateLeft") },
        { label: "오른쪽으로 돌리기", hint: `${MOD}+Shift+R`, onClick: send("page:rotateRight") },
        { separator: true },
        { label: "빈 쪽 넣기", onClick: send("page:blank") },
        { label: "쪽 복제", onClick: send("page:duplicate") },
        { label: "쪽 지우기", onClick: send("page:delete") },
        { separator: true },
        { label: "다른 PDF 끼워 넣기…", onClick: send("page:insertPdf") },
        { label: "그림을 쪽으로 넣기…", onClick: send("page:insertImages") },
        { separator: true },
        { label: "쪽 번호 넣기…", onClick: send("page:numbers") },
        { label: "쪽 나누기…", onClick: send("page:split") },
        { separator: true },
        { label: "이전 쪽", hint: "PageUp", onClick: send("nav:prev") },
        { label: "다음 쪽", hint: "PageDown", onClick: send("nav:next") },
        { label: "처음 쪽", hint: "Home", onClick: send("nav:first") },
        { label: "마지막 쪽", hint: "End", onClick: send("nav:last") },
      ],
    },
    {
      label: "보기",
      items: () => [
        { label: "쪽 목록", checked: thumbs !== false, hint: `${MOD}+Shift+E`, onClick: actions.toggleThumbnails },
        { separator: true },
        { label: "책갈피", onClick: send("view:outline") },
        { separator: true },
        { label: "확대", hint: `${MOD}+=`, onClick: send("zoom:in") },
        { label: "축소", hint: `${MOD}+-`, onClick: send("zoom:out") },
        { label: "실제 크기", hint: `${MOD}+0`, onClick: send("zoom:actual") },
        { label: "폭에 맞추기", hint: `${MOD}+1`, onClick: send("zoom:width") },
        { label: "쪽 전체 보기", hint: `${MOD}+2`, onClick: send("zoom:page") },
        { separator: true },
        { label: "다음 탭", disabled: tabs.length < 2, onClick: () => nextTab(1) },
        { label: "이전 탭", disabled: tabs.length < 2, onClick: () => nextTab(-1) },
        { separator: true },
        {
          label: "전체 화면",
          checked: !!document.fullscreenElement,
          hint: "F11",
          onClick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
        },
      ],
    },
    {
      // AI 연결(MCP)은 PC 설치형에만 있다. 메뉴는 데스크톱과 같게 두고 누르면 내려받는 곳을 알린다
      label: "AI",
      items: () => [
        { label: "Claude Desktop에 연결…", hint: "PC 설치형", onClick: () => desktopOnly("Claude Desktop 연결") },
        { label: "Claude Code에 연결…", hint: "PC 설치형", onClick: () => desktopOnly("Claude Code 연결") },
        { label: "Claude Code 열기", hint: "PC 설치형", onClick: () => desktopOnly("Claude Code 열기") },
        { label: "ChatGPT Desktop에 연결…", hint: "PC 설치형", onClick: () => desktopOnly("ChatGPT Desktop 연결") },
        { label: "Codex에 연결…", hint: "PC 설치형", onClick: () => desktopOnly("Codex 연결") },
        { label: "Codex 열기", hint: "PC 설치형", onClick: () => desktopOnly("Codex 열기") },
        { label: "AI가 볼 PDF 폴더…", hint: "PC 설치형", onClick: () => desktopOnly("AI 연결") },
      ],
    },
    {
      label: "도움말",
      items: () => [
        { label: "단축키", hint: `${MOD}+/`, onClick: send("help:shortcuts") },
        { label: "사용 라이선스", onClick: () => window.open("LICENSE.txt", "_blank", "noopener") },
        { label: "제3자 라이선스 고지", onClick: () => window.open("THIRD-PARTY-NOTICES.txt", "_blank", "noopener") },
        { separator: true },
        { label: "wepdf 정보", onClick: showAbout },
      ],
    },
    // wenote 가족 5개의 PC 설치형 내려받는 곳 (family.js)
    { label: "다운로드", items: () => downloadItems("wepdf") },
  ];
};

const menu = createMenuBar(document.querySelector(".menubar-menus"), template, { onClose: focusActive });
document.querySelector(".menubar-menus").addEventListener("mousedown", refreshRecentMenu, true);
refreshRecentMenu();

// ── 틀에서 받는 글쇠 (메뉴 줄·탭 줄에 초점이 있을 때) ────────────────
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || menu.isOpen()) return;
  const shortcut = shortcutOf(event);
  if (!shortcut) return;
  event.preventDefault();
  if (shortcut.command) send(shortcut.command)();
  else actions[shortcut.action]?.();
});

// ── 탭 줄·메뉴 줄에 끌어다 놓은 파일 ──────────────────────────────────
const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
document.addEventListener("dragover", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
});
document.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  const items = [...event.dataTransfer.items].filter((item) => item.kind === "file");
  const pending = items.map((item) => ({
    file: item.getAsFile(),
    handle: typeof item.getAsFileSystemHandle === "function" ? item.getAsFileSystemHandle().then((value) => (value?.kind === "file" ? value : null), () => null) : null,
  }));
  Promise.all(pending.map(async (entry) => ({ file: entry.file, handle: await entry.handle }))).then((entries) => openEntries(entries.filter((entry) => entry.file)));
});

// 저장하지 않은 탭이 있으면 창을 닫거나 새로 고칠 때 묻는다 (브라우저가 정한 문구로 묻는다)
window.addEventListener("beforeunload", (event) => {
  if (!tabs.some((tab) => tab.dirty)) return;
  event.preventDefault();
  event.returnValue = "";
});

/**
 * 예전 이름(wenote PDF)의 주소는 새 주소로 넘어온다 (web/docker-compose.yml). 새 주소를 처음 열 때 예전 주소에 남은 도장·설정을 옮겨 온다.
 * 첫 탭이 옮긴 설정으로 뜨게 잠깐만 기다리고, 늦으면 먼저 연 뒤 옮긴다.
 */
const carrying = carryFromFormer(putCarriedStamps).catch((error) => {
  console.warn("[wepdf] 예전 주소에서 옮기지 못했어요.", error);
  return null;
});
await Promise.race([carrying, new Promise((resolve) => setTimeout(resolve, 2500))]);
createTab();

/**
 * 켤 때: 탭이 버려졌거나 브라우저가 멈춰서 저장하지 못한 문서가 이 브라우저에 자동 보관돼 있으면 다시 열지 묻는다.
 * 다른 wepdf 창이 지금 고치는 문서(자물쇠가 살아 있는 것)는 건드리지 않는다. 문서는 이 브라우저 안에만 있고 서버로 가지 않는다.
 */
const RECOVERY_KEEP_DAYS = 14;
const offerRecoveries = async () => {
  // 창이 거의 같이 켜져도 한 창만 묻는다 (같은 문서가 두 탭으로 열리지 않게). 자물쇠를 못 쓰면 그대로 한다
  if (navigator.locks?.request) return navigator.locks.request("wepdf-recover", { ifAvailable: true }, (lock) => (lock ? offerRecoveriesOnce() : undefined));
  return offerRecoveriesOnce();
};
const offerRecoveriesOnce = async () => {
  const live = await liveRecoveryIds();
  if (!live) return;
  const own = new Set(tabs.map((tab) => tab.bridge?.recoveryId).filter(Boolean));
  const all = (await recoveries()).filter((entry) => !live.has(entry.id) && !own.has(entry.id));
  // 오래 남은 보관(공용 PC에 남은 것 등)은 묻지 않고 지운다
  for (const entry of all.filter((item) => Date.now() - item.time > RECOVERY_KEEP_DAYS * 86400000)) await removeRecovery(entry.id);
  const left = all.filter((entry) => Date.now() - entry.time <= RECOVERY_KEEP_DAYS * 86400000 && entry.bytes?.length);
  if (!left.length) return;
  const list = left
    .slice(0, 6)
    .map((entry) => `- ${entry.name} (${new Date(entry.time).toLocaleString("ko-KR")})`)
    .join("\n");
  const answer = await askDialog({
    message: `저장하지 않고 닫힌 문서가 ${left.length}개 있어요. 다시 열까요?`,
    detail: `${list}${left.length > 6 ? "\n…" : ""}\n\n자동으로 보관해 둔 고친 내용을 새 탭으로 열어요. 이 브라우저 안에만 있어요. 저장하면 새 파일로 저장해요.`,
    buttons: [
      { id: "open", label: "다시 열기", primary: true },
      { id: "discard", label: "버리기" },
      { id: "later", label: "나중에" },
    ],
    cancelId: "later",
  });
  if (answer === "later") return;
  for (const entry of left) {
    if (answer === "open") openDoc({ kind: "pdf", name: /\.pdf$/i.test(entry.name) ? entry.name : `${entry.name}.pdf`, bytes: entry.bytes, handle: null, recovered: true, recoveredFrom: entry.id }, activeTab());
    // 열기는 새 탭이 처음 자동 보관을 마친 뒤에야 옛 보관을 지운다 (그 사이에 멈춰도 잃지 않게)
    else await removeRecovery(entry.id);
  }
  focusActive();
};
offerRecoveries().catch(() => {});
carrying.then((carried) => {
  if (!carried || (!carried.stamps && !carried.recent)) return null;
  const details = [];
  if (carried.stamps) details.push("예전 주소에 넣어 둔 도장은 옮겨 왔어요.");
  if (carried.recent) details.push("최근 파일 목록은 브라우저가 주소끼리 옮겨 주지 않아서 비어 있어요. 파일은 그대로 있으니 다시 열면 목록에 남아요.");
  return alertDialog({ message: "wenote PDF가 wepdf로 이름을 바꿨어요.", detail: details.join("\n\n") }).then(focusActive);
}).catch(() => {});

// 탭 줄은 데스크톱과 같은 코드다. window.wenotePdfTabs를 둔 뒤에 읽는다 (import는 이 파일보다 먼저 돌기 때문)
import("../../../desktop/renderer/tabs/tabs.js");
