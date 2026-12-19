// wepdf — Electron 메인 프로세스
//
// wenote와 같은 짜임이다: 창 하나에 탭 여러 개, 탭 하나가 PDF 하나다. 탭마다 문서 화면(WebContentsView)을 따로 띄우고,
// 창 위쪽에는 탭 줄 화면(renderer/tabs.html)을 둔다. 파일을 읽고 쓰는 일과 PDF 만들기(desktop/pdf)는 여기서 하고,
// 문서 화면은 preload.cjs에 열어 둔 통로로만 부탁한다. 화면·글꼴·pdf.js 모두 앱 안에 들어 있다.
// AI 연결(메뉴 AI): Claude Desktop·ChatGPT Desktop 설정과 Claude Code(claude mcp add-json)에 이 앱의 MCP 서버(desktop/mcp/server.cjs)를 넣는다.
const { app, BrowserWindow, Menu, WebContentsView, clipboard, dialog, ipcMain, nativeTheme, net, protocol, screen, session, shell } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { buildMenu } = require("./menu.cjs");
const { waitForPrintResources } = require("./printReady.cjs");
const { createSettings } = require("./settings.cjs");
const { createStampStore } = require("./stamps.cjs");
const { changedOnDisk, hashOf, describeSaveError, diskStamp, stampChanged, isImagePath, isPdfPath, readImage, readPdf, writeFileSafely, IMAGE_EXTENSIONS } = require("./pdfFiles.cjs");
const { PDFDocument } = require("pdf-lib");
const { buildPdf } = require("../pdf/buildPdf.cjs");
const { loadPdf, SAVE_OPTIONS } = require("../pdf/pdfLib.cjs");
const { eraseGlyphs, inspectRegion, removeAnnotations } = require("../pdf/editText.cjs");
const { decryptPdf, encryptPdf, signatureOf } = require("../pdf/decrypt.cjs");
const notices = require("../pdf/notices.cjs");
const saveLock = require("../pdf/saveLock.cjs");
const claudeConfig = require("./claudeConfig.cjs");
const chatgptConfig = require("./chatgptConfig.cjs");
const claudeCodeConfig = require("./claudeCodeConfig.cjs");
const codexConfig = require("./codexConfig.cjs");
const formerName = require("./formerName.cjs");
const { createCodexConnection } = require("./codexConnection.cjs");
const { startBridge } = require("./aiBridge.cjs");
const { createFolderAccess, isWideFolder } = require("./folderAccess.cjs");

const isMac = process.platform === "darwin";
// 개발·점검용 환경 변수는 설치판에서 듣지 않는다
const DEV = !app.isPackaged;
const DEV_URL = (DEV && process.env.WEPDF_DEV_URL) || "";
const DIST = path.join(__dirname, "../../dist-desktop");
const { FONT_DIR } = require("../pdf/fonts.cjs");
const PRELOAD = path.join(__dirname, "../preload.cjs");
const TABS_PRELOAD = path.join(__dirname, "../tabsPreload.cjs");
const SAMPLE_STAMP = path.join(__dirname, "../samples/견본-도장.png");
// AI 앱이 띄우는 MCP 서버. 설치판에서는 app.asar 밖(app.asar.unpacked)에 있다 (electron-builder.yml asarUnpack)
const MCP_SERVER = path.join(__dirname, "../mcp/server.cjs").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked");
// 탭 줄 높이 (renderer/tabs/tabs.css의 .tabs와 같다)
const TAB_BAR_HEIGHT = 38;
// 화면은 이 주소로 연다. file://은 pdf.js 작업자(worker)와 글자 지도(cmaps) 읽기가 막혀 앱 전용 주소를 쓴다.
// 앱 화면 주소는 예전 이름(wenote PDF) 그대로 둔다: 화면이 남긴 설정(localStorage)이 이 주소에 묶여 있다
const APP_SCHEME = "wenote-pdf";
const APP_ORIGIN = `${APP_SCHEME}://app/`;
const OPEN_FILTERS = [
  { name: "PDF·그림", extensions: ["pdf", ...IMAGE_EXTENSIONS.map((ext) => ext.slice(1))] },
  { name: "PDF", extensions: ["pdf"] },
  { name: "그림", extensions: IMAGE_EXTENSIONS.map((ext) => ext.slice(1)) },
];
const PDF_FILTERS = [{ name: "PDF", extensions: ["pdf"] }];
const IMAGE_FILTERS = [{ name: "그림", extensions: IMAGE_EXTENSIONS.map((ext) => ext.slice(1)) }];
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pfb": "application/octet-stream",
  ".bcmap": "application/octet-stream",
  ".icc": "application/octet-stream",
};

// 자동 검사·개발 중에 실제 설정(최근 파일 등)을 건드리지 않도록 설정 폴더를 바꿀 수 있다
if (DEV && process.env.WEPDF_USER_DATA) app.setPath("userData", process.env.WEPDF_USER_DATA);
// 예전 이름(wenote PDF)의 설정 폴더가 있으면 옮겨 쓴다
if (app.isPackaged) formerName.adoptFormerUserData(app);

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

/** 문서 화면의 webContents.id → 탭 하나의 문서 상태 */
const documents = new Map();
/** BrowserWindow.id → 창 { win, tabs: 문서 상태[], activeId, closing, allowClose } */
const hosts = new Map();
let settings;
let stamps;
let quitting = false;
const pendingOpen = [];
// Claude Code에 연결돼 있는지 (claude mcp get을 켤 때 한 번, 넣고 뺀 뒤에 다시 보고 기억해 둔다)
let claudeCodeConnected = false;

const samePath = (a, b) => !!a && !!b && (isMac ? a === b : a.toLowerCase() === b.toLowerCase());
const stateOf = (event) => documents.get(event.sender.id);
const hostOfSender = (event) => [...hosts.values()].find((host) => host.win.webContents === event.sender);
const focusedHost = () => {
  const win = BrowserWindow.getFocusedWindow();
  return (win && hosts.get(win.id)) || [...hosts.values()].at(-1) || null;
};
const focusedState = () => {
  const host = focusedHost();
  return host ? documents.get(host.activeId) : undefined;
};
const displayName = (state) => (state.filePath ? path.basename(state.filePath) : state.name || "새 탭");
// 화면에서 만든 문서(시작 화면의 그림으로 PDF 만들기)는 메인에 원본이 없지만, 저장했으면 파일 경로가 있다
const isBlank = (state) => state && !state.closed && !state.sources.size && !state.images && !state.dirty && !state.filePath;

// AI 연결(MCP 서버)이 "지금 보는 PDF"를 알 수 있게 열린 탭을 사용자 데이터 폴더의 ai-session.json에 적어 둔다.
// AI 통로(aiBridge.cjs)의 이름과 열쇠도 함께 적는다 (MCP 서버가 켜진 앱에 폴더 허락·탭 열기를 부탁할 때 쓴다)
const aiSessionFile = () => path.join(app.getPath("userData"), "ai-session.json");
let aiSessionTimer = null;
let aiBridge = null;
const writeAiSession = () => {
  clearTimeout(aiSessionTimer);
  aiSessionTimer = setTimeout(() => {
    const focused = focusedHost();
    const documents = [...hosts.values()].flatMap((host) =>
      host.tabs.map((tab) => ({
        path: tab.filePath,
        title: displayName(tab),
        dirty: tab.dirty,
        active: host === focused && host.activeId === tab.id,
        ...(tab.currentPage ? { page: tab.currentPage, pages: tab.pageCount } : {}),
      }))
    );
    // 통로를 실제로 열었을 때만 이름·열쇠를 적는다
    const bridge = aiBridge?.listening ? { pipe: aiBridge.pipe, token: aiBridge.token } : {};
    try {
      const file = aiSessionFile();
      const temp = `${file}.${process.pid}.tmp`;
      // 열쇠가 들어 있어 이 사용자만 읽게 한다
      const text = JSON.stringify({ pid: process.pid, version: app.getVersion(), ...bridge, documents }, null, 2);
      fs.writeFileSync(temp, text, { mode: 0o600 });
      try {
        fs.renameSync(temp, file);
      } catch {
        // Windows에서 MCP 서버가 마침 읽는 중이면 바꿔 넣기가 막힐 수 있다. 그때는 바로 쓴다
        fs.rmSync(temp, { force: true });
        fs.writeFileSync(file, text, { mode: 0o600 });
      }
    } catch {
      // 적지 못해도 AI는 PDF 폴더의 파일은 다룰 수 있다
    }
  }, 150);
};

// ── 자동 보관 (저장하지 않은 고친 내용을 잃지 않게) ──────────────────
// 고친 내용이 있는 탭은 30초쯤마다 사용자 데이터 폴더의 recovery/에 다시 고칠 수 있는 PDF로 보관한다(buildPdf keepEditable).
// 저장하거나 탭을 닫으면 지운다. 앱이 멈추거나 갑자기 꺼져 남은 보관본은 다음에 켤 때 다시 열지 묻는다.
const RECOVERY_MAX_SOURCE_BYTES = 150 * 1024 * 1024;
const recoveryDir = () => path.join(app.getPath("userData"), "recovery");
// 켤 때마다 새로 만드는 이름표. 프로세스 번호(pid)는 Windows가 다시 쓰므로(재부팅 뒤 등) 지난번 보관본을 이번 것으로 오해하지 않게
const LAUNCH_ID = crypto.randomBytes(6).toString("hex");
const recoveryBase = (state) => path.join(recoveryDir(), `tab-${LAUNCH_ID}-${state.id}`);
const clearRecovery = (state) => {
  if (!state) return;
  // 보관하던 중이면 끝난 뒤 쓰지 않게 한다 (저장·지우기 뒤에 낡은 보관본이 남지 않게)
  state.recoveryGeneration = (state.recoveryGeneration || 0) + 1;
  for (const ext of [".pdf", ".json"]) fs.rmSync(`${recoveryBase(state)}${ext}`, { force: true });
};
/** 지난번에 남은 보관본 [{ pdf, name, filePath, time }] (지금 앱의 것은 뺀다) */
const leftoverRecoveries = () => {
  let names = [];
  try {
    names = fs.readdirSync(recoveryDir());
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name.startsWith(`tab-${LAUNCH_ID}-`)) continue;
    const meta = (() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(recoveryDir(), name), "utf8"));
      } catch {
        return null;
      }
    })();
    const pdf = path.join(recoveryDir(), name.replace(/\.json$/, ".pdf"));
    if (!meta || !fs.existsSync(pdf)) {
      fs.rmSync(path.join(recoveryDir(), name), { force: true });
      continue;
    }
    out.push({ ...meta, pdf, meta: path.join(recoveryDir(), name) });
  }
  return out.sort((a, b) => (a.time || 0) - (b.time || 0));
};

/** 보관본을 저장하지 않은 새 문서 탭으로 연다 (저장하면 다른 이름으로 묻는다) */
const openRecovery = async (entry, source = focusedState()) => {
  try {
    const pdf = await readPdf(entry.pdf);
    const base = String(entry.name || "문서").replace(/\.pdf$/i, "");
    openDoc({ name: `${base} (복구).pdf`, pdf, recovered: true, recoveredFrom: entry.filePath || null }, source);
    fs.rmSync(entry.pdf, { force: true });
    fs.rmSync(entry.meta, { force: true });
    return true;
  } catch (error) {
    await showError(source?.win, `'${entry.name}' 보관본을 열지 못했어요.`, error.message);
    return false;
  }
};

/** 켤 때: 지난번에 저장하지 않고 꺼진 문서가 있으면 다시 열지 묻는다 */
const offerRecoveries = async () => {
  const entries = leftoverRecoveries();
  if (!entries.length) return;
  const win = focusedHost()?.win;
  const list = entries
    .slice(0, 8)
    .map((entry) => `- ${entry.name}${entry.time ? ` (${new Date(entry.time).toLocaleString("ko-KR")})` : ""}`)
    .join("\n");
  const { response } = await dialog.showMessageBox(win, {
    type: "question",
    message: `저장하지 않고 꺼진 문서가 ${entries.length}개 있어요. 다시 열까요?`,
    detail: `${list}${entries.length > 8 ? "\n…" : ""}\n\n자동 보관한 고친 내용을 새 탭으로 열어요. 원래 파일은 그대로예요. 저장하면 다른 이름으로 저장해요.`,
    buttons: ["다시 열기", "버리기", "나중에"],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (response === 2) return;
  for (const entry of entries) {
    if (response === 0) await openRecovery(entry);
    else {
      fs.rmSync(entry.pdf, { force: true });
      fs.rmSync(entry.meta, { force: true });
    }
  }
};

/** 탭 줄에 지금 탭 목록을 보낸다 */
const sendTabs = (host) => {
  writeAiSession();
  if (!host || host.win.isDestroyed()) return;
  host.win.webContents.send("tabs:update", {
    tabs: host.tabs.map((tab) => ({ id: tab.id, title: displayName(tab), dirty: tab.dirty, path: tab.filePath })),
    activeId: host.activeId,
  });
};

/** 창 제목은 고른 탭의 문서 이름이다. 탭 줄도 다시 그린다(저장 표시 ●). */
const updateTitle = (state) => {
  const { host } = state;
  sendTabs(host);
  const { win } = host;
  if (win.isDestroyed() || host.activeId !== state.id) return;
  win.setTitle(`${state.dirty && !isMac ? "● " : ""}${displayName(state)} - wepdf`);
  if (isMac) {
    win.setRepresentedFilename(state.filePath || "");
    win.setDocumentEdited(state.dirty);
  }
};

const refreshMenu = () =>
  buildMenu({
    recentFiles: settings.get("recentFiles"),
    keepEditable: settings.get("keepEditable"),
    showThumbnails: settings.get("showThumbnails"),
    claudeConnected: claudeConfig.isConnected(),
    chatgptConnected: chatgptConfig.isConnected(),
    codexConnected: chatgptConfig.isConnected(),
    openaiConfigured: !!chatgptConfig.readServerEntry(),
    claudeCodeConnected,
    locked: !!focusedState()?.lockPassword,
    actions: menuActions,
  });

/** 메뉴 '암호 빼고 저장…'은 지금 보는 탭에 다시 걸 암호가 있을 때만 켠다 (탭을 바꾸거나 창을 옮기거나 암호가 생길 때) */
const updateLockMenu = () => {
  const item = Menu.getApplicationMenu()?.getMenuItemById("saveDecrypted");
  if (item) item.enabled = !!focusedState()?.lockPassword;
};

const rememberRecent = (filePath) => {
  settings.addRecent(filePath);
  app.addRecentDocument(filePath);
  refreshMenu();
  for (const state of documents.values()) if (isBlank(state)) state.contents.send("app:recent", settings.get("recentFiles"));
};

const showError = (win, message, detail) =>
  dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: "error", message, detail, buttons: ["확인"] });

// ── 창 ────────────────────────────────────────────────────────────────

const isVisibleOnSomeDisplay = (bounds) =>
  screen.getAllDisplays().some(({ workArea }) => {
    const x = Math.max(bounds.x, workArea.x);
    const y = Math.max(bounds.y, workArea.y);
    return Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - x > 100 &&
      Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - y > 100;
  });

const nextWindowBounds = () => {
  const saved = settings.get("windowBounds");
  const size = { width: saved?.width || 1280, height: saved?.height || 880 };
  const current = BrowserWindow.getFocusedWindow();
  if (current) {
    const [x, y] = current.getPosition();
    const cascaded = { ...size, x: x + 28, y: y + 28 };
    return isVisibleOnSomeDisplay(cascaded) ? cascaded : size;
  }
  if (saved && Number.isFinite(saved.x) && isVisibleOnSomeDisplay(saved)) return { ...size, x: saved.x, y: saved.y };
  return size;
};

/** 창(BrowserWindow)을 만든다. 창에는 탭 줄 화면만 있고, 문서는 addTab으로 탭마다 띄운다. */
const createHost = () => {
  const win = new BrowserWindow({
    ...nextWindowBounds(),
    minWidth: 640,
    minHeight: 420,
    show: false,
    backgroundColor: "#e9ebf0",
    title: "wepdf",
    ...(isMac ? {} : { icon: path.join(__dirname, "../build/icon.png") }),
    webPreferences: {
      preload: TABS_PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  const host = { win, tabs: [], activeId: null, closing: false, allowClose: false };
  hosts.set(win.id, host);

  win.once("ready-to-show", () => win.show());
  win.on("page-title-updated", (event) => event.preventDefault());
  win.on("resize", () => layoutTabs(host));
  win.on("close", (event) => handleHostClose(event, host));
  win.on("closed", () => {
    for (const tab of [...host.tabs]) destroyTab(tab, { closingHost: true });
    hosts.delete(win.id);
    // 창을 모두 닫았으면 쪽 그림용 보이지 않는 창도 닫는다 (남아 있으면 앱이 꺼지지 않는다)
    if (!hosts.size && renderHost && !renderHost.win.isDestroyed()) renderHost.win.destroy();
    if (quitting) app.quit();
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.loadURL(DEV_URL ? new URL("tabs.html", DEV_URL).href : `${APP_ORIGIN}tabs.html`);
  return host;
};

/** 문서 화면들을 탭 줄 아래에 창 크기대로 놓는다 */
const layoutTabs = (host) => {
  if (host.win.isDestroyed()) return;
  const [width, height] = host.win.getContentSize();
  const bounds = { x: 0, y: TAB_BAR_HEIGHT, width, height: Math.max(0, height - TAB_BAR_HEIGHT) };
  for (const tab of host.tabs) tab.view.setBounds(bounds);
};

const activateTab = (host, id) => {
  const state = documents.get(id);
  if (!state || state.host !== host) return;
  host.activeId = id;
  for (const tab of host.tabs) tab.view.setVisible(tab.id === id);
  layoutTabs(host);
  updateTitle(state);
  updateLockMenu();
  if (!host.win.isDestroyed() && host.win.isFocused()) state.contents.focus();
};

let sourceCounter = 0;
/** 탭에 원본 PDF를 하나 더한다 (처음 연 PDF, 끼워 넣은 PDF). 화면에 보낼 { id, name, bytes, restored, encrypted } */
const addSource = (state, { name, bytes, restored = null, encrypted = false, unlocked = false, signed = false }) => {
  sourceCounter += 1;
  const id = `src${sourceCounter}`;
  state.sources.set(id, { name, bytes, encrypted });
  return { id, name, bytes, restored, encrypted, unlocked, signed };
};

// AI가 연 파일을 그 쪽부터 보이게 (open_in_wepdf의 page). { path, page }
let nextStartPage = null;

/** 문서 화면이 처음(또는 다른 파일을 열어 다시) 받을 내용 */
const payloadOf = (state) => ({
  startPage: state.startPage || null,
  recovered: !!state.recovered,
  tabId: state.id,
  filePath: state.filePath,
  name: displayName(state),
  sources: state.initialSources,
  primary: state.primary,
  images: state.images || null,
  notice: state.notice || null,
  recentFiles: settings.get("recentFiles"),
  showThumbnails: settings.get("showThumbnails"),
});

/**
 * 창에 탭을 연다.
 * @param {object} host
 * @param {object} [doc] { filePath, pdf: readPdf 결과 } 또는 { images: [{ name, bytes }], name } 또는 {} (빈 탭)
 */
const addTab = (host, doc = {}, { activate = true } = {}) => {
  const view = new WebContentsView({
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  view.setBackgroundColor("#e4e6ea");
  view.setVisible(false);
  host.win.contentView.addChildView(view);
  const contents = view.webContents;
  const state = {
    host,
    view,
    contents,
    get win() {
      return this.host.win;
    },
    id: contents.id,
    filePath: null,
    name: null,
    sources: new Map(),
    initialSources: [],
    primary: null,
    images: null,
    notice: null,
    dirty: false,
    crashes: [],
  };
  documents.set(state.id, state);
  loadDocInto(state, doc);
  const activeIndex = host.tabs.findIndex((tab) => tab.id === host.activeId);
  host.tabs.splice(activeIndex >= 0 ? activeIndex + 1 : host.tabs.length, 0, state);

  contents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit" || state.closed) return;
    const now = Date.now();
    state.crashes = [...state.crashes.filter((time) => now - time < 60 * 1000), now];
    // 닫으면서 저장하던 중이었으면 답이 오지 않으니 닫기를 멈춘다 (그대로 두면 창을 닫을 수 없다)
    if (state.host.closing) cancelClosing(state.host);
    const crashedRecovery = state.dirty && fs.existsSync(`${recoveryBase(state)}.pdf`) ? { pdf: `${recoveryBase(state)}.pdf`, meta: `${recoveryBase(state)}.json`, name: displayName(state), filePath: state.filePath } : null;
    if (crashedRecovery) {
      // 자동 보관본을 따로 옮겨 두고 새 탭으로 열지 묻는다 (이 탭은 원래 파일로 다시 연다)
      // 같은 순간에 여러 탭이 멈춰도 이름이 겹치지 않게 실행 이름표·탭 번호를 넣는다
      const keep = path.join(recoveryDir(), `kept-${LAUNCH_ID}-${state.id}-${Date.now()}`);
      try {
        fs.renameSync(crashedRecovery.pdf, `${keep}.pdf`);
        fs.renameSync(crashedRecovery.meta, `${keep}.json`);
        dialog
          .showMessageBox(state.win, {
            type: "warning",
            message: `'${displayName(state)}' 탭이 멈춰서 다시 열었어요.`,
            detail: "멈추기 전에 자동 보관한 고친 내용이 있어요. 새 탭으로 열까요?",
            buttons: ["보관본 열기", "버리기"],
            defaultId: 0,
            cancelId: 1,
            noLink: true,
          })
          .then(({ response }) => {
            const entry = { ...crashedRecovery, pdf: `${keep}.pdf`, meta: `${keep}.json` };
            if (response === 0) openRecovery(entry, state);
            else for (const file of [entry.pdf, entry.meta]) fs.rmSync(file, { force: true });
          });
      } catch {
        showError(state.win, `'${displayName(state)}' 탭이 멈춰서 다시 열었어요.`, "저장하지 않은 고친 내용은 사라졌어요.");
      }
    } else if (state.dirty) showError(state.win, `'${displayName(state)}' 탭이 멈춰서 다시 열었어요.`, "저장하지 않은 고친 내용은 사라졌어요.");
    state.dirty = false;
    updateTitle(state);
    if (state.crashes.length <= 2) {
      // 저장한 적이 있으면 처음 연 내용이 아니라 마지막으로 저장한 파일을 다시 연다 (낡은 내용으로 덮어쓰지 않게)
      reloadFromDisk(state).finally(() => {
        if (!contents.isDestroyed()) contents.reload();
      });
      return;
    }
    showError(null, `'${displayName(state)}' 탭이 계속 멈춰서 닫았어요.`, "PDF가 너무 크거나 망가졌을 수 있어요.").then(() => destroyTab(state));
  });
  guardNavigation(contents);
  contents.loadURL(DEV_URL || `${APP_ORIGIN}index.html`);
  if (activate || !host.activeId) activateTab(host, state.id);
  else sendTabs(host);
  return state;
};

/** 탭 상태에 문서를 담는다 (새 탭, 또는 빈 탭에 파일을 열 때) */
const loadDocInto = (state, doc) => {
  state.sources = new Map();
  state.libDocs = null;
  state.filePath = doc.filePath || null;
  state.name = doc.name || null;
  state.images = doc.images || null;
  state.notice = null;
  state.primary = null;
  state.initialSources = [];
  // 편집 제한을 풀어 열었거나 전자서명이 있는 PDF는 처음 저장할 때 다른 이름으로 저장을 묻는다
  // (원본의 보안 설정·서명을 모르게 없애지 않게)
  state.saveAsFirst = !!(doc.pdf?.unlocked || doc.pdf?.signed);
  state.recovered = !!doc.recovered;
  // 열 때의 파일 모습: 저장할 때 그 사이 다른 프로그램이 파일을 바꿨는지 본다
  state.diskStamp = state.filePath && !doc.recovered ? doc.pdf?.diskStamp || diskStamp(state.filePath) : null;
  state.diskHash = state.filePath && !doc.recovered ? doc.pdf?.diskHash || null : null;
  if (doc.pdf) {
    const source = addSource(state, { name: doc.filePath ? path.basename(doc.filePath) : doc.name || "문서.pdf", ...doc.pdf });
    state.primary = source.id;
    state.initialSources = [source];
    const notice = notices.openNotice(doc.pdf);
    if (doc.recovered) state.notice = `자동 보관한 고친 내용을 다시 열었어요${doc.recoveredFrom ? ` (원래 파일: ${doc.recoveredFrom})` : ""}. 저장하면 새 파일로 저장해요.`;
    else if (notice) state.notice = notice;
    else if (doc.pdf.restored) state.notice = "wepdf로 넣은 글 상자·그림을 다시 고칠 수 있어요.";
  }
  state.startPage = null;
  if (nextStartPage && state.filePath && samePath(nextStartPage.path, state.filePath)) {
    state.startPage = nextStartPage.page;
    nextStartPage = null;
  }
  if (state.filePath) rememberRecent(state.filePath);
};

const reloadFromDisk = async (state) => {
  if (!state.filePath) return;
  try {
    loadDocInto(state, { filePath: state.filePath, pdf: await readPdf(state.filePath) });
  } catch {
    // 파일이 없어졌으면 가진 내용으로 다시 띄운다
  }
};

const createWindow = (doc = {}) => addTab(createHost(), doc).host.win;

const openTab = (doc = {}, host = focusedHost()) => {
  if (!host || host.win.isDestroyed() || host.closing) return addTab(createHost(), doc);
  const state = addTab(host, doc);
  if (host.win.isMinimized()) host.win.restore();
  host.win.focus();
  return state;
};

/** 문서를 연다: 손대지 않은 빈 탭이면 그 탭에, 아니면 새 탭으로 */
const openDoc = (doc, source = focusedState()) => {
  if (isBlank(source)) {
    loadDocInto(source, doc);
    source.contents.send("doc:load", payloadOf(source));
    updateTitle(source);
    activateTab(source.host, source.id);
    source.win.focus();
    return source;
  }
  return openTab(doc, source?.host);
};

const destroyTab = (state, { closingHost = false } = {}) => {
  if (state.closed) return;
  state.closed = true;
  clearRecovery(state);
  const { host, view, contents } = state;
  documents.delete(state.id);
  host.tabs = host.tabs.filter((tab) => tab !== state);
  if (!contents.isDestroyed()) contents.close();
  if (!host.win.isDestroyed()) host.win.contentView.removeChildView(view);
  if (closingHost) return;
  if (!host.tabs.length) {
    // 창 닫기(X)가 아니라 마지막 탭을 닫았으면 다음에 켤 때 다시 열 파일이 없다
    if (!host.closing && hosts.size === 1) settings.set("openFiles", []);
    // 탭의 X는 그 탭만 닫는다: 마지막 탭이면 빈 탭(시작 화면)을 남긴다. 창을 닫거나 앱을 끝낼 때만 창을 닫는다
    if (!host.closing && !quitting && !host.win.isDestroyed()) { addTab(host); return; }
    host.allowClose = true;
    if (!host.win.isDestroyed()) host.win.close();
    return;
  }
  if (host.activeId === state.id) {
    const next = host.tabs[Math.min(host.tabs.length - 1, Math.max(0, host.closedIndex ?? 0))];
    activateTab(host, next.id);
  } else sendTabs(host);
  if (host.closing) requestCloseTab(host.tabs[0]);
};

const cancelClosing = (host) => {
  if (host) host.closing = false;
  quitting = false;
};

/** 탭을 닫는다. 고친 내용이 있으면 저장할지 묻고, 저장하면 화면이 저장을 마친 뒤 window:close로 다시 온다 */
const requestCloseTab = (state) => {
  if (!state || state.closed) return;
  const { host, contents } = state;
  host.closedIndex = host.tabs.indexOf(state);
  if (state.dirty && !contents.isDestroyed() && !contents.isCrashed()) {
    if (state.asking) return;
    state.asking = true;
    activateTab(host, state.id);
    const response = dialog.showMessageBoxSync(host.win, {
      type: "warning",
      message: `'${displayName(state)}'의 변경 내용을 저장할까요?`,
      detail: "저장하지 않으면 고친 내용이 사라져요.",
      buttons: ["저장", "저장 안 함", "취소"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    state.asking = false;
    if (response === 0) contents.send("app:close-request", "save");
    else if (response === 1) destroyTab(state);
    else cancelClosing(host);
    return;
  }
  destroyTab(state);
};

const handleHostClose = (event, host) => {
  if (host.allowClose || !host.tabs.length) {
    if (!host.win.isFullScreen()) settings.set("windowBounds", host.win.getNormalBounds());
    return;
  }
  event.preventDefault();
  if (host.closing) return;
  host.closing = true;
  if (hosts.size === 1) settings.set("openFiles", host.tabs.map((tab) => tab.filePath).filter(Boolean));
  requestCloseTab(host.tabs.find((tab) => tab.id === host.activeId) || host.tabs[0]);
};

const isAppUrl = (url) => (DEV_URL ? url.startsWith(DEV_URL) : url.startsWith(APP_ORIGIN));

/** 앱 화면 밖으로 이동하지 않는다. 바깥 주소(PDF 안의 링크 등)는 기본 브라우저로 연다. */
const guardNavigation = (contents) => {
  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openLink(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // Ctrl+휠은 화면이 PDF 배율로 받는다 (renderer/Viewer.jsx). 터치패드 핀치로 화면 전체가 커지지 않게 막는다.
  contents.on("did-finish-load", () => contents.setVisualZoomLevelLimits(1, 1).catch(() => {}));
};

const openLink = (url) => {
  try {
    const parsed = new URL(url);
    if (["http:", "https:"].includes(parsed.protocol)) shell.openExternal(url);
  } catch {
    // 잘못된 주소는 무시한다
  }
};

// ── 파일 열기 ─────────────────────────────────────────────────────────

const loadPdfDoc = async (filePath, win) => {
  try {
    return { filePath, pdf: await readPdf(filePath) };
  } catch (error) {
    if (error.code === "ENOENT") {
      settings.removeRecent(filePath);
      refreshMenu();
    }
    await showError(
      win,
      `'${path.basename(filePath)}'을(를) 열지 못했어요.`,
      error.code === "ENOENT" ? "파일이 없어요." : error.code === "NOT_PDF" ? "PDF 파일이 아니에요." : error.message
    );
    return null;
  }
};

/** 그림 파일들로 새 PDF 탭을 연다 (그림 한 장이 한 쪽) */
const openImagesAsDoc = async (paths, source) => {
  const images = [];
  for (const filePath of paths) {
    try {
      images.push(await readImage(filePath));
    } catch (error) {
      await showError(source?.win, `'${path.basename(filePath)}'을(를) 열지 못했어요.`, error.message);
    }
  }
  if (!images.length) return;
  const first = path.parse(paths[0]).name;
  openDoc({ images, name: images.length > 1 ? `${first} 외 ${images.length - 1}장.pdf` : `${first}.pdf` }, source);
};

/** 파일을 탭으로 연다. PDF는 하나씩, 그림은 모아서 새 PDF 하나로 */
const openPaths = async (paths, source = focusedState()) => {
  const imagePaths = [];
  let reusable = source;
  for (const item of paths) {
    const filePath = path.resolve(item);
    if (isImagePath(filePath)) {
      imagePaths.push(filePath);
      continue;
    }
    const opened = [...documents.values()].find((state) => samePath(state.filePath, filePath));
    if (opened) {
      activateTab(opened.host, opened.id);
      if (opened.win.isMinimized()) opened.win.restore();
      opened.win.focus();
      continue;
    }
    const doc = await loadPdfDoc(filePath, reusable?.win);
    if (!doc) continue;
    reusable = openDoc(doc, reusable);
  }
  if (imagePaths.length) await openImagesAsDoc(imagePaths, reusable);
};

const filesFromArgv = (argv, cwd) =>
  argv
    .slice(process.defaultApp ? 2 : 1)
    .filter((arg) => arg && !arg.startsWith("-"))
    .map((arg) => path.resolve(cwd, arg))
    .filter((filePath) => {
      try {
        return fs.statSync(filePath).isFile() && (isPdfPath(filePath) || isImagePath(filePath));
      } catch {
        return false;
      }
    });

const openDialog = async () => {
  const state = focusedState();
  const result = await dialog.showOpenDialog(state?.win, {
    title: "열기",
    defaultPath: state?.filePath ? path.dirname(state.filePath) : app.getPath("documents"),
    properties: ["openFile", "multiSelections"],
    filters: OPEN_FILTERS,
  });
  if (!result.canceled) await openPaths(result.filePaths, state);
};

const newFromImages = async () => {
  const state = focusedState();
  const result = await dialog.showOpenDialog(state?.win, {
    title: "그림으로 새 PDF 만들기",
    defaultPath: app.getPath("pictures"),
    properties: ["openFile", "multiSelections"],
    filters: IMAGE_FILTERS,
  });
  if (!result.canceled) await openImagesAsDoc(result.filePaths, state);
};

// ── 메뉴 ──────────────────────────────────────────────────────────────

const sendToFocused = (command) => {
  const state = focusedState();
  if (state && !state.contents.isDestroyed()) state.contents.send("menu:command", command);
};

const readTextAsset = (name) => {
  for (const candidate of [path.join(__dirname, "../..", name), path.join(process.resourcesPath || "", name)]) {
    try {
      return fs.readFileSync(candidate, "utf8");
    } catch {
      // 다음 자리에서 찾는다
    }
  }
  return null;
};

const showTextFile = async (title, name) => {
  const text = readTextAsset(name);
  if (!text) {
    showError(focusedHost()?.win, `${title}을(를) 찾지 못했어요.`);
    return;
  }
  // 확장자가 없으면 Windows가 무엇으로 열지 묻는다
  const file = path.join(app.getPath("temp"), `wepdf-${name}${path.extname(name) ? "" : ".txt"}`);
  fs.writeFileSync(file, text);
  shell.openPath(file);
};

// ── AI 연결 (Claude Desktop · ChatGPT Desktop, MCP) ───────────────────

/** 이 wepdf로 MCP 서버를 띄우는 설정 항목 */
const aiEntry = () =>
  claudeConfig.serverEntry({
    execPath: process.execPath,
    serverPath: MCP_SERVER,
    userDataDir: app.getPath("userData"),
    // 개발 실행(electron .)은 앱 폴더를 함께 줘야 "wepdf에서 열기"가 앱을 띄운다
    appDir: app.isPackaged ? undefined : app.getAppPath(),
  });

const showInfo = (win, message, detail) =>
  dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: "info", message, detail, buttons: ["확인"] });

/** AI가 볼 PDF 폴더를 고른다 (Claude · ChatGPT · Claude Code 공통). 취소하면 null */
const pickAiFolders = async (win) => {
  const current = settings.get("aiFolders") || [];
  const state = focusedState();
  const result = await dialog.showOpenDialog(win, {
    title: "AI가 볼 PDF 폴더 고르기 (Claude · ChatGPT · Claude Code 공통)",
    buttonLabel: "이 폴더 고르기",
    defaultPath: current[0] || (state?.filePath ? path.dirname(state.filePath) : app.getPath("documents")),
    properties: ["openDirectory", "multiSelections", "createDirectory"],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths;
};

/** 포터블판은 켤 때마다 임시 폴더에 풀려 실행 파일 자리가 바뀌어 연결할 수 없다 */
const portableBlocked = async (win, appName) => {
  if (!process.env.PORTABLE_EXECUTABLE_FILE) return false;
  await showError(win, `포터블판은 ${appName}에 연결할 수 없어요.`, "설치판 wepdf를 설치한 뒤 연결해 주세요.");
  return true;
};

const WHAT_AI_CAN_DO =
  "AI는 고른 폴더 안의 PDF와 지금 wepdf에 열린 파일을 읽고, 쪽 정리·글 상자·도장·쪽 번호·원래 글자 고치기를 할 수 있어요. " +
  "원본은 덮어쓰지 않고, 고친 결과는 늘 새 파일('이름 (AI 수정).pdf')로 저장해요.";
const EXAMPLES = '예: "wepdf에서 지금 보는 PDF의 날짜를 10월 15일로 바꿔 줘", "이 폴더 PDF들을 이어붙이고 쪽 번호를 넣어 줘", "신청인 (인) 자리에 도장 찍어 줘"';

const connectClaude = async () => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "Claude Desktop")) return;
  const [configFile] = claudeConfig.configPaths();
  if (!claudeConfig.isClaudeInstalled()) {
    await showError(win, "Claude Desktop을 찾지 못했어요.", `Claude Desktop을 설치하고 한 번 켠 뒤 다시 해 주세요.\n(설정 파일 자리: ${configFile})`);
    return;
  }
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Desktop이 PDF를 읽고 고칠 수 있게 연결할까요?",
    detail: `AI가 볼 PDF 폴더를 고르면 Claude Desktop 설정에 wepdf를 더해요.\n${WHAT_AI_CAN_DO}\n\n설정 파일: ${configFile}`,
    buttons: [settings.get("aiFolders")?.length ? "연결" : "폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return;
  const folders = settings.get("aiFolders")?.length ? settings.get("aiFolders") : await pickAiFolders(win);
  if (!folders) return;
  try {
    claudeConfig.connectServer(aiEntry());
  } catch (error) {
    await showError(win, "Claude Desktop 설정을 고치지 못했어요.", error.message);
    return;
  }
  settings.set("aiFolders", folders);
  refreshMenu();
  await showInfo(
    win,
    "Claude Desktop에 연결했어요.",
    `Claude Desktop을 완전히 끄고(${isMac ? "메뉴 막대의 Claude → 끝내기" : "작업 표시줄 오른쪽 Claude 아이콘 → 끝내기"}) 다시 켜면 wepdf 도구가 보여요.\n${EXAMPLES}\n\nAI가 볼 PDF 폴더:\n${folders.join("\n")}`
  );
};

const connectChatGPT = async () => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "ChatGPT Desktop")) return;
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "ChatGPT Desktop이 PDF를 읽고 고칠 수 있게 연결할까요?",
    detail:
      "로컬 MCP를 지원하는 ChatGPT Desktop의 설정에 wepdf를 더해요. Codex와 같은 설정을 써요. PDF 폴더는 Claude 연결과 같이 써요.\n" +
      `${WHAT_AI_CAN_DO}\n\n설정 파일: ${chatgptConfig.configPath()}`,
    buttons: [settings.get("aiFolders")?.length ? "연결" : "폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return;
  const folders = settings.get("aiFolders")?.length ? settings.get("aiFolders") : await pickAiFolders(win);
  if (!folders) return;
  try {
    chatgptConfig.connectServer(aiEntry());
  } catch (error) {
    await showError(win, "ChatGPT Desktop 설정을 고치지 못했어요.", error.message);
    return;
  }
  settings.set("aiFolders", folders);
  refreshMenu();
  await showInfo(
    win,
    "ChatGPT Desktop 연결 설정을 저장했어요.",
    "ChatGPT Desktop의 설정 → MCP servers에서 wepdf를 확인하고 Restart를 누르거나 앱을 완전히 껐다 켜 주세요. " +
      "새 로컬 대화에서 wepdf 도구를 쓸 수 있어요. MCP servers 메뉴가 없다면 그 기능을 지원하는 Desktop 버전이 필요해요.\n" +
      `${EXAMPLES}\n\nAI가 볼 PDF 폴더:\n${folders.join("\n")}`
  );
};

// ── Claude Code 연결 ──────────────────────────────────────────────────
// Claude Code(터미널)의 명령(claude mcp add-json/remove/get)으로 넣고 뺀다 (claudeCodeConfig.cjs, 가족 앱 공통 claudeCode.cjs).
// 연결 여부는 claude를 불러야 알 수 있어(몇 초 걸린다) 켤 때 한 번, 넣고 뺀 뒤에 다시 보고 메뉴에 기억해 둔다.

/** 등록 요청(Claude Code 대화창에 붙여 넣을 글)을 클립보드에 넣고 알린다 */
const copyClaudeCodeRequest = async (win) => {
  clipboard.writeText(claudeCodeConfig.registrationRequest(aiEntry()));
  await showInfo(
    win,
    "등록 요청을 복사했어요.",
    "Claude Code 대화창에 붙여 넣고 보내면 Claude가 wepdf를 등록해요. 등록이 끝나면 Claude Code를 새로 열거나 /mcp를 눌러 보세요."
  );
};

/** 켤 때: claude mcp get으로 연결 상태를 보고, 설치판을 옮겨 실행 파일 자리가 바뀌었으면 다시 넣는다 (뒤에서, 앱 시작을 늦추지 않게) */
const refreshClaudeCodeState = async () => {
  const claude = claudeCodeConfig.findClaude();
  if (!claude) return;
  try {
    const description = await claudeCodeConfig.getServer(claude);
    claudeCodeConnected = claudeCodeConfig.isHealthy(description);
    // 설치판을 옮겨 실행 파일 자리가 바뀌었으면 다시 넣는다 (Claude Desktop 연결과 같다)
    if (description !== null && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE && !claudeCodeConfig.pointsTo(description, aiEntry())) {
      await claudeCodeConfig.connect(claude, aiEntry());
      claudeCodeConnected = await claudeCodeConfig.isConnected(claude);
    }
  } catch {
    // 빼기는 되고 넣기가 실패했을 수 있어 상태만 다시 본다. 오류는 다음에 연결 메뉴에서 확인할 수 있다
    claudeCodeConnected = await claudeCodeConfig.isConnected(claude).catch(() => claudeCodeConnected);
  }
  refreshMenu();
};

/**
 * claude를 못 찾거나 명령이 실패했을 때: Claude Code 대화창에 붙여 넣을 등록 요청을 복사하게 한다.
 * 못 찾은 경우(notFound)에는 설치 안내도 연다.
 */
const offerClaudeCodeRequest = async (win, message, detail, { notFound = false } = {}) => {
  const buttons = notFound ? ["등록 요청 복사", "설치 안내 열기", "닫기"] : ["등록 요청 복사", "닫기"];
  const { response } = await dialog.showMessageBox(win, {
    type: notFound ? "warning" : "error",
    message,
    detail:
      `${detail}\n\n` +
      (notFound ? "Claude Code를 아직 설치하지 않았다면 [설치 안내 열기]를 눌러 주세요. " : "") +
      "[등록 요청 복사]를 누른 뒤 Claude Code 대화창에 붙여 넣으면 Claude가 직접 등록해요.",
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true,
  });
  if (notFound && response === 1) {
    shell.openExternal(claudeCodeConfig.INSTALL_URL);
    return;
  }
  if (response === 0) await copyClaudeCodeRequest(win);
};

const claudeNotFoundDetail = () =>
  `PATH와 ${path.join("~", ".local", "bin")}에서 ${isMac ? "claude" : "claude.exe"}를 찾지 못했어요` +
  `${isMac ? "" : " (npm으로 설치해 claude.cmd만 있는 경우도 직접 부르지 않아요)"}.`;

/**
 * Claude Code에 wepdf를 넣는다. 넣으면 true.
 * @param {{ opening?: boolean }} [options] opening: "Claude Code 열기"에서 불렀다 (끝난 뒤 안내 창 없이 바로 연다)
 */
const connectClaudeCode = async ({ opening = false } = {}) => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "Claude Code")) return false;
  const current = settings.get("aiFolders") || [];
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Code가 PDF를 읽고 고칠 수 있게 연결할까요?",
    detail:
      "Claude Code(터미널)에 wepdf를 사용자 범위로 등록해요(claude mcp add-json). 어느 폴더에서 Claude Code를 열어도 쓸 수 있어요. PDF 폴더는 Claude Desktop 연결과 같이 써요.\n" +
      `${WHAT_AI_CAN_DO}${current.length ? `\n\n지금 AI가 볼 PDF 폴더:\n${current.join("\n")}` : ""}`,
    buttons: current.length ? ["연결", "폴더 다시 고르고 연결", "취소"] : ["폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: current.length ? 2 : 1,
    noLink: true,
  });
  let folders = current;
  if (current.length ? response === 2 : response !== 0) return false;
  if (!current.length || response === 1) {
    folders = await pickAiFolders(win);
    if (!folders) return false;
  }
  settings.set("aiFolders", folders);
  const claude = claudeCodeConfig.findClaude();
  if (!claude) {
    await offerClaudeCodeRequest(win, "Claude Code(claude 명령)를 찾지 못했어요.", claudeNotFoundDetail(), { notFound: true });
    return false;
  }
  try {
    await claudeCodeConfig.connect(claude, aiEntry());
  } catch (error) {
    await offerClaudeCodeRequest(win, "Claude Code에 등록하지 못했어요.", error.message);
    return false;
  }
  claudeCodeConnected = true;
  refreshMenu();
  if (opening) return true;
  const { response: next } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Code에 연결했어요.",
    detail:
      "[Claude Code 열기]를 누르면 새 터미널 창에 Claude Code가 지금 보는 PDF의 폴더에서 열려요. " +
      `이미 켜 둔 Claude Code는 새로 열거나 대화창에서 /mcp를 누르면 wepdf 도구가 보여요.\n${EXAMPLES}\n\nAI가 볼 PDF 폴더:\n${folders.join("\n")}`,
    buttons: ["Claude Code 열기", "확인"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (next === 0) await openClaudeCode();
  return true;
};

/** 읽기만 하는 wepdf 도구. 앱에서 연 Claude Code 창에서는 묻지 않고 쓴다 (고치는 도구는 Claude Code가 그대로 묻는다) */
const READ_ONLY_TOOLS = require("../mcp/server.cjs")
  .TOOLS.filter((tool) => tool.annotations?.readOnlyHint === true)
  .map((tool) => tool.name);

/** 새로 연 Claude Code의 첫 부탁: wepdf에 붙었는지 바로 보이게 지금 보는 PDF만 확인한다 (글은 읽지 않는다) */
const CLAUDE_CODE_PROMPT = "wepdf 도구(get_open_pdfs)로 지금 wepdf에서 보는 PDF를 확인하고, 그 PDF로 무엇을 도와줄지 짧게 물어봐 줘.";

/**
 * 새 터미널 창에 Claude Code를 연다. 아직 연결하지 않았으면 먼저 연결한다.
 * 지금 보는 PDF의 폴더(없으면 AI가 볼 PDF 폴더)에서 연다.
 */
const openClaudeCode = async () => {
  const state = focusedState();
  const win = state?.win || focusedHost()?.win;
  if (await portableBlocked(win, "Claude Code")) return;
  const claude = claudeCodeConfig.findClaude();
  if (!claude) {
    await offerClaudeCodeRequest(win, "Claude Code(claude 명령)를 찾지 못했어요.", claudeNotFoundDetail(), { notFound: true });
    return;
  }
  // 켤 때 확인이 아직 끝나지 않았을 수 있어 한 번 더 본다
  if (!claudeCodeConnected) claudeCodeConnected = await claudeCodeConfig.isConnected(claude).catch(() => false);
  if (!claudeCodeConnected && !(await connectClaudeCode({ opening: true }))) return;
  const cwd = claudeCodeConfig.startFolder({ activeFile: state?.filePath || null, folders: settings.get("aiFolders") || [] });
  try {
    await claudeCodeConfig.openTerminal({ claude, cwd, prompt: CLAUDE_CODE_PROMPT, readOnlyTools: READ_ONLY_TOOLS });
  } catch (error) {
    await showError(win, "Claude Code를 열지 못했어요.", error.message);
    return;
  }
  refreshMenu();
  await showInfo(win, "Claude Code를 새 창에서 열었어요.", `시작 폴더: ${cwd}\n지금 보는 PDF를 확인하는 도구는 묻지 않고 쓰고, 새 파일을 만드는 도구는 Claude Code가 물어봐요.`);
};

const disconnectClaudeCode = async () => {
  const win = focusedState()?.win;
  const claude = claudeCodeConfig.findClaude();
  if (!claude) {
    await showError(
      win,
      "Claude Code(claude 명령)를 찾지 못했어요.",
      `Claude Code 대화창에서 "wepdf MCP 서버를 빼 줘"라고 하거나 터미널에서 claude mcp remove --scope user ${claudeCodeConfig.SERVER_NAME}를 실행해 주세요.`
    );
    return;
  }
  try {
    await claudeCodeConfig.disconnect(claude);
  } catch (error) {
    await showError(win, "Claude Code 연결을 끊지 못했어요.", error.message);
    return;
  }
  claudeCodeConnected = false;
  refreshMenu();
  await showInfo(win, "Claude Code 연결을 끊었어요.", "Claude Code를 새로 열면 반영돼요.");
};

/** 메뉴 AI → AI가 볼 PDF 폴더…: 지금 폴더를 보여 주고 더하기·다시 고르기·모두 빼기 (예전에는 고르면 있던 폴더가 모두 바뀌었다) */
const chooseAiFolders = async () => {
  const win = focusedState()?.win;
  const current = settings.get("aiFolders") || [];
  let folders;
  if (current.length) {
    const { response } = await dialog.showMessageBox(win, {
      type: "info",
      message: "AI가 볼 PDF 폴더",
      detail: `${current.join("\n")}\n\nAI는 이 폴더 안의 PDF를 읽고, 고친 결과를 새 파일로 저장할 수 있어요.`,
      buttons: ["폴더 더하기…", "다시 고르기…", "모두 빼기", "닫기"],
      defaultId: 0,
      cancelId: 3,
      noLink: true,
    });
    if (response === 3) return;
    if (response === 2) folders = [];
    else {
      const picked = await pickAiFolders(win);
      if (!picked) return;
      folders = response === 0 ? [...current, ...picked.filter((dir) => !current.some((item) => samePath(item, dir)))] : picked;
    }
  } else {
    folders = await pickAiFolders(win);
    if (!folders) return;
  }
  settings.set("aiFolders", folders);
  await showInfo(win, folders.length ? "AI가 볼 PDF 폴더를 바꿨어요." : "AI가 볼 PDF 폴더를 모두 뺐어요.", folders.length ? folders.join("\n") : "AI는 이제 wepdf에 열린 파일만 다룰 수 있어요.");
};

/** AI가 폴더를 보려고 할 때 사용자에게 묻는다 (request_folder_access). 앱 창을 앞으로 가져와 묻는다 */
const askFolderAccess = async (folder, reason) => {
  const host = focusedHost() || createHost();
  const { win } = host;
  if (!host.tabs.length) addTab(host, {});
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.flashFrame(true);
  // 드라이브 전체·사용자 폴더 전체처럼 넓은 곳은 따로 알린다
  const wide = isWideFolder(folder, app.getPath("home"));
  const { response } = await dialog.showMessageBox(win, {
    type: "question",
    message: "AI가 이 폴더를 보려고 해요",
    detail:
      `${folder}\n${reason ? `\nAI가 적은 까닭: ${reason}\n` : ""}` +
      `${wide ? "\n⚠ 드라이브(또는 사용자 폴더) 전체예요. PDF가 있는 폴더만 허락하는 편이 안전해요.\n" : ""}\n` +
      "허락하면 AI(Claude·ChatGPT·Claude Code)가 이 폴더 안의 PDF를 읽고, 고친 결과를 새 파일로 이 폴더에 저장할 수 있어요. 원본은 덮어쓰지 않아요.\n" +
      "나중에 메뉴 AI → AI가 볼 PDF 폴더…에서 뺄 수 있어요.",
    buttons: ["허락", "거절"],
    // 다른 창에서 글을 치다가 Enter로 잘못 허락하지 않게 기본은 거절
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  win.flashFrame(false);
  return response === 0;
};

let folderAccess = null;

// AI가 고친 결과를 눈으로 볼 수 있게 쪽을 PNG로 그린다 (render_page). 화면과 같은 pdf.js로 보이지 않는 창(render.html)에서 그리고,
// 1분 동안 다시 쓰지 않으면 창을 닫는다
let renderHost = null;
let renderIdle = null;
let renderActive = 0;
const RENDER_MAX_BYTES = 200 * 1024 * 1024;
const renderWindow = async () => {
  clearTimeout(renderIdle);
  if (!renderHost || renderHost.win.isDestroyed()) {
    const win = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
    });
    guardNavigation(win.webContents);
    renderHost = { win, ready: win.loadURL(DEV_URL ? new URL("render.html", DEV_URL).href : `${APP_ORIGIN}render.html`) };
    win.on("closed", () => {
      if (renderHost?.win === win) renderHost = null;
    });
  }
  await renderHost.ready;
  const { win } = renderHost;
  for (let i = 0; i < 100 && !(await win.webContents.executeJavaScript("!!window.renderReady")); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  return win;
};
const renderPdfPage = async ({ path: filePath, page = 1, crop = null, long = 1400 }) => {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath) || !isPdfPath(filePath) || !fs.existsSync(filePath)) {
    throw Object.assign(new Error(`그릴 PDF가 없어요: ${filePath}`), { code: "NOT_FOUND" });
  }
  const bytes = await fs.promises.readFile(filePath);
  if (bytes.length > RENDER_MAX_BYTES) throw Object.assign(new Error("200MB가 넘는 PDF는 쪽 그림을 만들지 않아요."), { code: "TOO_BIG" });
  const number = Math.round(Number(page));
  const area = crop && ["x", "y", "w", "h"].every((key) => Number.isFinite(Number(crop[key]))) ? { x: Number(crop.x), y: Number(crop.y), w: Number(crop.w), h: Number(crop.h) } : null;
  renderActive += 1;
  try {
    const win = await renderWindow();
    const request = { data: bytes.toString("base64"), page: Number.isFinite(number) ? number - 1 : 0, crop: area, long: Number(long) || 1400 };
    return await win.webContents.executeJavaScript(`window.renderPdfPage(${JSON.stringify(request)})`);
  } finally {
    renderActive -= 1;
    clearTimeout(renderIdle);
    // 다른 그리기가 아직 돌고 있으면 창을 닫지 않는다
    if (!renderActive) renderIdle = setTimeout(() => {
      if (renderHost && !renderHost.win.isDestroyed()) renderHost.win.destroy();
      renderHost = null;
    }, 60_000);
  }
};

/** MCP 서버가 AI 통로로 부탁하는 일 */
const bridgeHandlers = {
  ping: async () => ({ version: app.getVersion() }),
  requestFolderAccess: (params) => folderAccess.request(params),
  /** 쪽 하나를 PNG로 그린다 (AI가 고친 결과를 눈으로 확인) */
  renderPage: (params) => renderPdfPage(params),
  /** PDF를 탭으로 연다 (이미 열려 있으면 그 탭을 앞으로). 고친 결과를 사용자에게 보여 줄 때 */
  open: async ({ path: filePath, page = null }) => {
    if (typeof filePath !== "string" || !path.isAbsolute(filePath) || !isPdfPath(filePath) || !fs.existsSync(filePath)) {
      throw Object.assign(new Error(`열 PDF가 없어요: ${filePath}`), { code: "NOT_FOUND" });
    }
    const pageNumber = Number.isInteger(page) && page > 0 ? page : null;
    const before = [...documents.values()].find((state) => samePath(state.filePath, filePath));
    nextStartPage = pageNumber && !before ? { path: filePath, page: pageNumber } : null;
    await openPaths([filePath]);
    nextStartPage = null;
    const opened = [...documents.values()].find((state) => samePath(state.filePath, filePath));
    if (!opened) throw Object.assign(new Error(`'${path.basename(filePath)}'을(를) 열지 못했어요.`), { code: "OPEN_FAILED" });
    // 이미 열려 있던 탭은 그 쪽으로 옮긴다
    if (before && pageNumber && !opened.contents.isDestroyed()) opened.contents.send("menu:command", `nav:goto:${pageNumber}`);
    return { opened: true, already: !!before, dirty: !!before?.dirty };
  },
};

const disconnect = async (config, appName, after) => {
  const win = focusedState()?.win;
  try {
    config.uninstallServer();
  } catch (error) {
    await showError(win, `${appName} 설정을 고치지 못했어요.`, error.message);
    return;
  }
  refreshMenu();
  await showInfo(win, `${appName} 연결을 끊었어요.`, after);
};

/** 예전 이름(wenote PDF, 'wenote-pdf')으로 넣은 AI 연결을 'wepdf'로 옮긴다 (설치판만, 한 번) */
const migrateFormerAi = () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE || settings.get("formerAiMigrated")) return;
  formerName.migrateDesktopAi({ entry: aiEntry(), claudeConfig, chatgptConfig });
};
const migrateFormerClaudeCode = async () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE || settings.get("formerAiMigrated")) return;
  try {
    await formerName.migrateClaudeCode({ entry: aiEntry(), claudeCodeConfig });
    settings.set("formerAiMigrated", true);
  } catch {
    // claude가 답하지 않으면 다음에 켤 때 다시 옮긴다
  }
};

/** 설치판을 옮기거나 새로 설치해 실행 파일 자리가 바뀌었으면 연결 설정을 따라 고친다 (연결한 경우에만) */
const refreshAiEntries = () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) return;
  for (const config of [claudeConfig, chatgptConfig]) {
    try {
      config.refreshServerEntry(aiEntry());
    } catch {
      // 다음에 연결 메뉴에서 오류를 확인할 수 있다
    }
  }
  // Claude Code는 켤 때 refreshClaudeCodeState가 claude mcp get으로 보고 다시 넣는다 (claude를 불러야 해서 뒤에서)
};

const codexConnection = createCodexConnection({
  app, dialog, shell, config: chatgptConfig, codex: codexConfig, entry: aiEntry,
  getWindow: () => focusedState()?.win,
  getFolder: () => { const state = focusedState(); return codexConfig.startFolder({ activeFile: state?.filePath, folders: settings.get("aiFolders") || [] }); },
  getFolders: () => settings.get("aiFolders") || [], pickFolders: pickAiFolders,
  saveFolders: (folders) => settings.set("aiFolders", folders),
  changed: refreshMenu,
  notify: (message, kind) => { const state = focusedState(); if (state && !state.contents.isDestroyed()) state.contents.send("app:notice", { message, kind }); },
  showError,
  prompt: CLAUDE_CODE_PROMPT, appName: "wepdf",
});

const menuActions = {
  connectCodex: () => codexConnection.connect(),
  openCodex: () => codexConnection.open(),
  disconnectCodex: () => codexConnection.disconnect(),
  send: sendToFocused,
  connectClaude,
  connectChatGPT,
  connectClaudeCode: () => connectClaudeCode(),
  openClaudeCode,
  disconnectClaudeCode,
  chooseAiFolders,
  disconnectClaude: () => disconnect(claudeConfig, "Claude Desktop", "Claude Desktop을 다시 켜면 반영돼요."),
  disconnectChatGPT: () => codexConnection.disconnect("ChatGPT Desktop"),
  newTab: () => openTab({}),
  newWindow: () => createWindow({}),
  openDialog,
  newFromImages,
  openPaths: (paths) => openPaths(paths),
  clearRecent: () => {
    settings.clearRecent();
    refreshMenu();
  },
  setKeepEditable: (enabled) => {
    settings.set("keepEditable", enabled);
    refreshMenu();
  },
  setShowThumbnails: (enabled) => {
    settings.set("showThumbnails", enabled);
    refreshMenu();
    for (const state of documents.values()) state.contents.send("settings:thumbnails", enabled);
  },
  showInFolder: () => {
    const state = focusedState();
    if (state?.filePath) shell.showItemInFolder(state.filePath);
  },
  closeTab: () => requestCloseTab(focusedState()),
  closeWindow: () => focusedHost()?.win.close(),
  nextTab: (step) => {
    const host = focusedHost();
    if (!host || host.tabs.length < 2) return;
    const index = host.tabs.findIndex((tab) => tab.id === host.activeId);
    activateTab(host, host.tabs[(index + step + host.tabs.length) % host.tabs.length].id);
  },
  toggleDevTools: () => focusedState()?.contents.toggleDevTools(),
  reload: () => focusedState()?.contents.reload(),
  showLicense: () => showTextFile("사용 라이선스", "LICENSE"),
  showNotices: () => showTextFile("제3자 라이선스 고지", "THIRD-PARTY-NOTICES.txt"),
  about: () =>
    dialog.showMessageBox(focusedHost()?.win, {
      type: "info",
      title: "wepdf 정보",
      message: `wepdf ${app.getVersion()}`,
      detail: "PDF 편집기\n쪽 정리, 원래 글자 고치기, 글 상자, 도장, 펜, 가리기, AI 연결(Claude·Claude Code·ChatGPT)\n\n© WENIV",
      buttons: ["확인"],
    }),
};

// ── 화면과 주고받기 ───────────────────────────────────────────────────

ipcMain.handle("doc:initial", (event) => {
  const state = stateOf(event);
  return state ? payloadOf(state) : null;
});

ipcMain.on("doc:dirty", (event, dirty) => {
  const state = stateOf(event);
  if (!state || state.dirty === !!dirty) return;
  state.dirty = !!dirty;
  updateTitle(state);
});

ipcMain.on("doc:current-page", (event, { page, count } = {}) => {
  const state = stateOf(event);
  if (!state || !Number.isInteger(page)) return;
  state.currentPage = page;
  state.pageCount = Number.isInteger(count) ? count : null;
  writeAiSession();
});

ipcMain.handle("doc:open-paths", (event, paths) => openPaths(paths, stateOf(event)));
ipcMain.handle("doc:open-dialog", () => openDialog());

/** 끼워 넣을 PDF·그림을 고르거나(paths가 없으면 열기 창) 끌어놓은 파일을 읽는다 */
ipcMain.handle("doc:read-for-insert", async (event, { paths = null, kind = "pdf" } = {}) => {
  const state = stateOf(event);
  if (!state) return null;
  let files = paths;
  if (!files) {
    const result = await dialog.showOpenDialog(state.win, {
      title: kind === "image" ? "그림 고르기" : "끼워 넣을 PDF 고르기",
      defaultPath: state.filePath ? path.dirname(state.filePath) : app.getPath("documents"),
      properties: ["openFile", "multiSelections"],
      filters: kind === "image" ? IMAGE_FILTERS : [...PDF_FILTERS, ...IMAGE_FILTERS],
    });
    if (result.canceled) return null;
    files = result.filePaths;
  }
  const pdfs = [];
  const images = [];
  const errors = [];
  for (const filePath of files) {
    try {
      if (isPdfPath(filePath)) {
        const pdf = await readPdf(filePath);
        pdfs.push(addSource(state, { name: path.basename(filePath), ...pdf }));
      } else if (isImagePath(filePath)) images.push(await readImage(filePath));
    } catch (error) {
      errors.push(`${path.basename(filePath)}: ${error.message}`);
    }
  }
  return { pdfs, images, errors };
});

/**
 * 저장. saveAs면 저장 창을 띄운다. exportOnly면 고른 쪽만 새 파일로 (지금 문서의 경로는 그대로).
 * plain이면 '암호 빼고 저장': 늘 저장 창을 띄워 그 파일만 암호 없이 쓴다 (원래 파일은 고를 수 없고, 탭의 경로·다시 걸 암호는 그대로)
 */
/** 저장할 PDF 바이트: 화면이 보낸 쪽·덧붙인 것으로 만들고, 탭에 암호가 있으면 잠근다 (저장·고른 쪽만 따로 저장·쪽 나누기가 함께 쓴다) */
const { nodeTextAudit } = require("./textAuditNode.cjs");
const buildForSave = async (state, { pages, images = {}, forms = null, title, password = null, plain = false, redactedText = [] }) => {
  const sources = new Map([...state.sources].map(([id, source]) => [id, source.bytes]));
  let formReport = null;
  let redaction = null;
  let unsupported = [];
  const bytes = await buildPdf({
    sources,
    primary: state.primary,
    onUnsupported: (chars) => {
      unsupported = chars;
    },
    pages,
    images,
    // 앱 화면에서 써넣은 양식 칸 값 (처음 연 PDF의 양식에 넣는다)
    forms,
    onForms: (report) => {
      formReport = report;
    },
    keepEditable: settings.get("keepEditable"),
    title,
    // 가리기 저장 뒤 검사 (가린 글은 쪽 밖 검사에만 쓰고 파일에 적지 않는다)
    redactedText: Array.isArray(redactedText) ? redactedText.filter((text) => typeof text === "string").slice(0, 500) : [],
    onRedaction: (report) => {
      redaction = report;
    },
    // 가리기 저장 뒤 검사의 글자 근거: 저장한 PDF를 pdf.js로 다시 읽는다
    auditText: nodeTextAudit,
  });
  // 암호가 있는 탭(여는 암호로 열었거나 '암호 걸어 저장'한 탭)은 저장·다른 이름으로 저장·고른 쪽만 따로 저장 모두 같은 암호로 잠근다
  // (모르게 풀린 파일이 생기지 않게)
  // ('암호 빼고 저장'만 그 파일을 암호 없이 쓴다)
  const lock = saveLock.lockFor({ password, lockPassword: state.lockPassword, plain });
  const output = lock ? await encryptPdf(bytes, { password: lock }) : bytes;
  return { output, lock, formReport, redaction, unsupported };
};

const safeFileBase = (name, fallback) => String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || fallback;

/** 쪽 나누기: 나눈 부분마다 PDF를 만들어 고른 폴더에 저장한다. parts: [{ name, pages }]. 취소하면 null */
ipcMain.handle("doc:save-parts", async (event, { parts = [], images = {}, forms = null, redactedText = [] } = {}) => {
  const state = stateOf(event);
  if (!state || !parts.length) return { error: "저장할 쪽이 없어요." };
  const result = await dialog.showOpenDialog(state.win, {
    title: "나눈 파일을 저장할 폴더 고르기",
    buttonLabel: "이 폴더에 저장",
    defaultPath: state.filePath ? path.dirname(state.filePath) : app.getPath("documents"),
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const folder = result.filePaths[0];
  try {
    const written = [];
    const redaction = [];
    for (const part of parts) {
      const base = safeFileBase(part.name, "문서");
      let target = path.join(folder, `${base}.pdf`);
      for (let n = 2; fs.existsSync(target); n += 1) target = path.join(folder, `${base} (${n}).pdf`);
      const built = await buildForSave(state, { pages: part.pages, images, forms, title: path.parse(target).name, redactedText });
      const { output } = built;
      if (built.redaction) redaction.push(built.redaction);
      await fs.promises.writeFile(target, output, { flag: "wx" });
      written.push(target);
    }
    if (written.length && !(DEV && process.env.WEPDF_SMOKE)) shell.showItemInFolder(written[0]);
    return { folder, count: written.length, names: written.map((file) => path.basename(file)), redaction };
  } catch (error) {
    return { error: describeSaveError(error) };
  }
});

ipcMain.handle("doc:save", async (event, { pages, images = {}, forms = null, saveAs = false, exportOnly = false, suggestedName = "", password = null, plain = false, redactedText = [] }) => {
  const state = stateOf(event);
  if (!state) return { error: "문서를 찾지 못했어요." };
  if (plain && !state.lockPassword) return { error: saveLock.NOT_LOCKED };
  // 고른 쪽만 따로 저장·암호 빼고 저장은 새 파일만 쓰고 탭은 그대로 둔다
  const copyOnly = exportOnly || plain;
  let target = copyOnly ? null : state.filePath;
  if (!target || saveAs || (state.saveAsFirst && !copyOnly)) {
    const baseName = suggestedName || (plain ? saveLock.plainCopyName(displayName(state)) : displayName(state).replace(/\.pdf$/i, ""));
    const result = await dialog.showSaveDialog(state.win, {
      title: exportOnly ? "고른 쪽만 따로 저장" : plain ? "암호 빼고 저장" : password ? "암호 걸어 저장" : "다른 이름으로 저장",
      defaultPath: path.join(state.filePath ? path.dirname(state.filePath) : app.getPath("documents"), `${baseName}.pdf`),
      filters: PDF_FILTERS,
    });
    if (result.canceled || !result.filePath) return null;
    target = /\.pdf$/i.test(result.filePath) ? result.filePath : `${result.filePath}.pdf`;
  }
  // 열어 둔 사이 다른 프로그램이 이 파일을 바꿨으면 덮어쓰기 전에 묻는다
  if (!copyOnly && target && target === state.filePath && !saveAs && !state.saveAsFirst && (await changedOnDisk(state.diskStamp, state.diskHash, target))) {
    const { response } = await dialog.showMessageBox(state.win, {
      type: "warning",
      message: "다른 프로그램이 이 파일을 바꿨어요.",
      detail: "wepdf에서 연 뒤에 파일이 달라졌어요. 그대로 저장하면 그 바뀐 내용이 사라져요.",
      buttons: ["다른 이름으로 저장", "덮어쓰기", "취소"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (response === 2) return null;
    if (response === 0) {
      const baseName = suggestedName || displayName(state).replace(/\.pdf$/i, "");
      const result = await dialog.showSaveDialog(state.win, {
        title: "다른 이름으로 저장",
        defaultPath: path.join(path.dirname(target), `${baseName}.pdf`),
        filters: PDF_FILTERS,
      });
      if (result.canceled || !result.filePath) return null;
      target = /\.pdf$/i.test(result.filePath) ? result.filePath : `${result.filePath}.pdf`;
    }
  }
  // 암호를 뺀 채로 원래 파일을 덮어쓰지 않는다 (잠긴 원본이 모르게 풀리지 않게)
  if (plain && samePath(target, state.filePath)) return { error: saveLock.SAME_FILE };
  try {
    const { output, lock, formReport, redaction, unsupported } = await buildForSave(state, { pages, images, forms, title: path.parse(target).name, password, plain, redactedText });
    await writeFileSafely(target, output);
    if (!copyOnly) {
      if (lock && lock !== state.lockPassword) {
        state.lockPassword = lock;
        updateLockMenu();
      }
      clearRecovery(state);
      state.recovered = false;
      state.saveAsFirst = false;
      state.filePath = target;
      state.diskStamp = diskStamp(target);
      state.diskHash = hashOf(output);
      state.name = null;
      rememberRecent(target);
      updateTitle(state);
    }
    return { filePath: target, name: path.basename(target), size: output.length, encrypted: !!lock, plain: !!plain, formProblems: formReport?.problems || [], unsupported, redaction };
  } catch (error) {
    console.error("[wepdf] 저장 실패", error);
    return { error: describeSaveError(error) };
  }
});

/** 원본 PDF를 pdf-lib으로 읽어 둔다 (글자 살펴보기·미리 그리기에 쓴다. 탭마다 한 번) */
const libDocOf = (state, src) => {
  if (!state.libDocs) state.libDocs = new Map();
  if (!state.libDocs.has(src)) {
    const source = state.sources.get(src);
    if (!source) return Promise.reject(new Error("원본을 찾지 못했어요."));
    const loading = loadPdf(source.bytes);
    loading.catch(() => state.libDocs.delete(src));
    state.libDocs.set(src, loading);
  }
  return state.libDocs.get(src);
};

/**
 * 여는 암호가 걸린 원본을 화면이 받은 암호로 푼다 (그 뒤로는 저장·인쇄·글자 고치기가 된다).
 * { src, password } → { ok: true } | { error }
 */
ipcMain.handle("doc:unlock", async (event, { src, password }) => {
  const state = stateOf(event);
  const source = state?.sources.get(src);
  if (!source) return { error: "원본을 찾지 못했어요." };
  if (!source.encrypted) return { ok: true };
  try {
    const result = await decryptPdf(source.bytes, { password: String(password ?? "") });
    source.bytes = result.bytes;
    const { signed } = await signatureOf(result.bytes, result.doc);
    source.encrypted = false;
    // 여는 암호로 푼 원본: 자동 보관하지 않고(평문으로 남지 않게), 저장할 때 같은 암호로 다시 잠근다
    source.wasEncrypted = true;
    state.libDocs?.delete(src);
    if (src === state.primary) {
      state.saveAsFirst = true;
      state.lockPassword = String(password ?? "");
      updateLockMenu();
    }
    return { ok: true, signed, relock: src === state.primary };
  } catch (error) {
    return { error: error.code === "PDF_PASSWORD" ? error.message : `암호를 풀지 못했어요. ${error.message}` };
  }
});

/** 원래 글자 고치기 전에: 그 자리 글자를 직접 고칠 수 있는지, 색·크기·글꼴 */
ipcMain.handle("doc:inspect-text", async (event, { src, index, rect, view }) => {
  const state = stateOf(event);
  if (!state) return { editable: false };
  try {
    const doc = await libDocOf(state, src);
    return inspectRegion(doc.getPage(index), rect, view);
  } catch (error) {
    return { editable: false, reason: error.message };
  }
});

/** 원래 글자를 지운 쪽을 화면에 그리도록, 그 쪽 하나만 든 PDF를 만든다 */
ipcMain.handle("doc:preview-page", async (event, { src, index, rects, view }) => {
  const state = stateOf(event);
  if (!state) return { error: "문서를 찾지 못했어요." };
  try {
    const from = await libDocOf(state, src);
    const out = await PDFDocument.create({ updateMetadata: false });
    const [copy] = await out.copyPages(from, [index]);
    out.addPage(copy);
    eraseGlyphs(copy, rects, view);
    // 저장할 때처럼 가리기 상자가 절반 이상 덮은 주석도 빼고 그린다 (화면과 저장이 같게)
    removeAnnotations(copy, rects, view);
    return { bytes: await out.save(SAVE_OPTIONS) };
  } catch (error) {
    return { error: error.message };
  }
});

/** 화면에서 새로 만든 문서(이어붙이기·그림으로 만들기)의 이름. 열지 못한 파일이 있던 탭이면 그 파일과의 연결을 끊는다 (덮어쓰지 않게) */
ipcMain.on("doc:set-name", (event, name) => {
  const state = stateOf(event);
  if (!state || typeof name !== "string") return;
  state.filePath = null;
  state.primary = null;
  state.name = name.slice(0, 200);
  updateTitle(state);
});

/** 자동 보관: 고친 내용을 다시 고칠 수 있는 PDF로 recovery/에 둔다. request가 null이면 지운다 (고친 것이 없어졌을 때) */
ipcMain.handle("doc:autosave", async (event, request) => {
  const state = stateOf(event);
  if (!state || state.closed) return { skipped: true };
  if (!request) {
    clearRecovery(state);
    return { cleared: true };
  }
  if (state.autosaving) return { skipped: true };
  const total = [...state.sources.values()].reduce((sum, source) => sum + source.bytes.length, 0);
  // 여는 암호가 걸렸던(또는 걸 PDF는) 보관하지 않는다. 풀어 둔 평문이 recovery/에 남으면 암호가 소용없다
  if (total > RECOVERY_MAX_SOURCE_BYTES || state.lockPassword || [...state.sources.values()].some((source) => source.encrypted || source.wasEncrypted)) {
    clearRecovery(state);
    return { skipped: true };
  }
  state.autosaving = true;
  const generation = state.recoveryGeneration || 0;
  try {
    const sources = new Map([...state.sources].map(([id, source]) => [id, source.bytes]));
    const bytes = await buildPdf({ sources, primary: state.primary, pages: request.pages, images: request.images || {}, forms: request.forms || null, keepEditable: true, title: displayName(state).replace(/\.pdf$/i, "") });
    // 만드는 동안 저장했거나 고친 것이 없어졌으면(지우기) 쓰지 않는다
    if (state.closed || (state.recoveryGeneration || 0) !== generation) return { skipped: true };
    fs.mkdirSync(recoveryDir(), { recursive: true });
    const base = recoveryBase(state);
    fs.writeFileSync(`${base}.pdf.tmp`, bytes);
    fs.renameSync(`${base}.pdf.tmp`, `${base}.pdf`);
    fs.writeFileSync(`${base}.json`, JSON.stringify({ name: displayName(state), filePath: state.filePath, time: Date.now(), size: bytes.length }));
    return { saved: true, size: bytes.length };
  } catch (error) {
    return { error: error.message };
  } finally {
    state.autosaving = false;
  }
});

/** 인쇄용: 고친 내용을 반영한 PDF 바이트 (파일로 쓰지 않는다) */
ipcMain.handle("doc:build", async (event, { pages, images = {}, forms = null }) => {
  const state = stateOf(event);
  if (!state) return { error: "문서를 찾지 못했어요." };
  try {
    const sources = new Map([...state.sources].map(([id, source]) => [id, source.bytes]));
    return { bytes: await buildPdf({ sources, primary: state.primary, pages, images, forms, keepEditable: false }) };
  } catch (error) {
    return { error: describeSaveError(error) };
  }
});

/** 쪽 그림(PNG)을 고른 폴더에 '이름 3쪽.png'로 저장한다. 있는 파일은 덮어쓰지 않고 번호를 붙인다 */
ipcMain.handle("doc:save-images", async (event, { baseName = "문서", pages = [] } = {}) => {
  const state = stateOf(event);
  if (!state || !pages.length) return { error: "저장할 쪽이 없어요." };
  const result = await dialog.showOpenDialog(state.win, {
    title: "쪽 그림을 저장할 폴더 고르기",
    buttonLabel: "이 폴더에 저장",
    defaultPath: state.filePath ? path.dirname(state.filePath) : app.getPath("pictures"),
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const folder = result.filePaths[0];
  const safeBase = String(baseName).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "문서";
  try {
    let first = null;
    for (const page of pages) {
      let target = path.join(folder, `${safeBase} ${page.number}쪽.png`);
      for (let n = 2; fs.existsSync(target); n += 1) target = path.join(folder, `${safeBase} ${page.number}쪽 (${n}).png`);
      await fs.promises.writeFile(target, page.bytes, { flag: "wx" });
      first ??= target;
    }
    // 점검(스모크) 중에는 탐색기 창을 띄우지 않는다
    if (first && !(DEV && process.env.WEPDF_SMOKE)) shell.showItemInFolder(first);
    return { folder, count: pages.length };
  } catch (error) {
    return { error: describeSaveError(error) };
  }
});

/** 고른 그림 하나를 그림 파일(PNG·JPEG)로 저장한다. 취소하면 null */
ipcMain.handle("doc:save-image", async (event, { name = "그림", bytes, type = "image/png" } = {}) => {
  const state = stateOf(event);
  if (!state || !bytes?.length) return { error: "저장할 그림이 없어요." };
  const ext = type === "image/jpeg" ? "jpg" : "png";
  const safeName = String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "그림";
  const result = await dialog.showSaveDialog(state.win, {
    title: "그림 내보내기",
    defaultPath: path.join(state.filePath ? path.dirname(state.filePath) : app.getPath("pictures"), `${safeName}.${ext}`),
    filters: [{ name: ext === "jpg" ? "JPEG 그림" : "PNG 그림", extensions: ext === "jpg" ? ["jpg", "jpeg"] : ["png"] }],
  });
  if (result.canceled || !result.filePath) return null;
  try {
    await fs.promises.writeFile(result.filePath, bytes);
    return { path: result.filePath };
  } catch (error) {
    return { error: describeSaveError(error) };
  }
});

const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

/**
 * 쪽 그림(화면이 pdf.js로 그린 JPEG)으로 인쇄한다. 쪽마다 용지 크기가 달라도 그 크기로 찍히게 이름 붙인 @page를 쓴다.
 * WEPDF_PRINT_TO_PDF가 있으면(점검용) 인쇄 창 대신 그 경로에 PDF로 찍는다.
 */
ipcMain.handle("doc:print", async (event, { pages, title = "wepdf" }) => {
  const state = stateOf(event);
  if (!state || !pages?.length) return { error: "인쇄할 쪽이 없어요." };
  const dir = fs.mkdtempSync(path.join(app.getPath("temp"), "wepdf-print-"));
  let win = null;
  const cleanup = () => {
    if (win && !win.isDestroyed()) win.destroy();
    fs.rm(dir, { recursive: true, force: true }, () => {});
  };
  try {
    pages.forEach((page, i) => fs.writeFileSync(path.join(dir, `${i}.jpg`), page.bytes));
    const css = pages
      .map((page, i) => `@page s${i}{size:${page.width}pt ${page.height}pt;margin:0}.p${i}{page:s${i};width:${page.width}pt;height:${page.height}pt}`)
      .join("\n");
    const body = pages.map((_page, i) => `<img class="p${i}" src="${i}.jpg" alt="">`).join("");
    fs.writeFileSync(
      path.join(dir, "print.html"),
      `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>html,body{margin:0;padding:0}img{display:block}img:not(:last-child){break-after:page}${css}</style></head><body>${body}</body></html>`
    );
    win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
    await win.loadFile(path.join(dir, "print.html"));
    await waitForPrintResources(win.webContents);
    if (DEV && process.env.WEPDF_PRINT_TO_PDF) {
      const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
      fs.writeFileSync(process.env.WEPDF_PRINT_TO_PDF, pdf);
      return { success: true };
    }
    return await new Promise((resolve) => {
      win.webContents.print({ printBackground: true, margins: { marginType: "none" } }, (success, reason) =>
        resolve(success ? { success } : /cancel/i.test(reason || "") ? { success: false, canceled: true } : { error: `인쇄하지 못했어요 (${reason}).` })
      );
    });
  } catch (error) {
    return { error: error.message };
  } finally {
    cleanup();
  }
});

ipcMain.handle("stamps:list", () => stamps.list());
ipcMain.handle("stamps:add", (_event, stamp) => {
  try {
    return stamps.add(stamp);
  } catch (error) {
    return { error: error.message };
  }
});
ipcMain.handle("stamps:remove", (_event, id) => stamps.remove(id));

ipcMain.on("shell:open-link", (_event, url) => openLink(url));
// 화면은 클립보드 읽기 권한이 없다 (권한 요청을 모두 거절한다). 오른쪽 단추 메뉴의 붙여넣기만 이것으로 읽는다.
// 문서 탭에서, 그 창에 초점이 있을 때만, 그리고 짧은 사이에 거듭 읽지 못하게 한다 (화면이 뚫려도 클립보드를 몰래 계속 읽지 못하게)
let lastClipboardRead = 0;
ipcMain.handle("clipboard:read", (event) => {
  const state = stateOf(event);
  if (!state || !state.win.isFocused() || Date.now() - lastClipboardRead < 1000) return null;
  lastClipboardRead = Date.now();
  const image = clipboard.readImage();
  return { text: clipboard.readText(), image: image.isEmpty() ? null : image.toPNG() };
});
ipcMain.on("shell:show-in-folder", (_event, filePath) => {
  if (typeof filePath === "string" && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
});

/** 닫기 요청("저장"을 고름)에 답한다: 저장했으면 confirmed=true */
ipcMain.on("window:close", (event, confirmed) => {
  const state = stateOf(event);
  if (!state) return;
  if (confirmed) {
    state.dirty = false;
    destroyTab(state);
  } else cancelClosing(state.host);
});

ipcMain.on("tabs:ready", (event) => sendTabs(hostOfSender(event)));
ipcMain.on("tabs:activate", (event, id) => {
  const host = hostOfSender(event);
  if (host) activateTab(host, id);
});
ipcMain.on("tabs:close", (_event, id) => requestCloseTab(documents.get(id)));
ipcMain.on("tabs:new", (event) => {
  const host = hostOfSender(event);
  if (host) addTab(host, {});
});
ipcMain.on("tabs:move", (event, id, index) => {
  const host = hostOfSender(event);
  if (!host) return;
  const from = host.tabs.findIndex((tab) => tab.id === id);
  if (from < 0) return;
  const [tab] = host.tabs.splice(from, 1);
  host.tabs.splice(Math.max(0, Math.min(host.tabs.length, index)), 0, tab);
  sendTabs(host);
});

// ── 앱 ────────────────────────────────────────────────────────────────

/**
 * 앱 화면 파일을 wenote-pdf://app/ 주소로 내준다 (dist-desktop 밖은 내주지 않는다).
 * app-fonts/는 글 상자 글꼴(desktop/fonts)이다. 저장할 때 쓰는 파일을 화면도 그대로 읽는다.
 */
const serveApp = async (request) => {
  const url = new URL(request.url);
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const fonts = relative.startsWith("app-fonts/");
  const base = fonts ? FONT_DIR : DIST;
  const file = path.normalize(path.join(base, fonts ? relative.slice("app-fonts/".length) : relative));
  if (url.host !== "app" || !file.startsWith(base + path.sep)) return new Response("Not found", { status: 404 });
  const response = await net.fetch(pathToFileURL(file).href).catch(() => null);
  if (!response || !response.ok) return new Response("Not found", { status: 404 });
  const type = MIME_TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  return new Response(response.body, { status: 200, headers: { "Content-Type": type } });
};

/** 처음 켤 때 견본 도장을 도장 목록에 넣어 둔다 (한 번만) */
const seedStamps = () => {
  if (settings.get("stampsSeeded")) return;
  try {
    stamps.add({ name: "견본 도장", bytes: fs.readFileSync(SAMPLE_STAMP) });
  } catch (error) {
    console.error("[wepdf] 견본 도장을 넣지 못했어요.", error);
  }
  settings.set("stampsSeeded", true);
};

const gotLock = DEV && process.env.WEPDF_SMOKE ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv, cwd) => {
    const files = filesFromArgv(argv, cwd);
    if (files.length) openPaths(files);
    else if (!hosts.size) createWindow({});
    const host = focusedHost();
    if (host) {
      if (host.win.isMinimized()) host.win.restore();
      host.win.focus();
    }
  });

  // Mac: Finder에서 PDF를 끌어다 놓거나 "다음으로 열기"
  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    if (app.isReady()) openPaths([filePath]);
    else pendingOpen.push(filePath);
  });

  app.whenReady().then(async () => {
    settings = createSettings(app.getPath("userData"));
    stamps = createStampStore(path.join(app.getPath("userData"), "stamps"));
    seedStamps();
    migrateFormerAi();
    refreshAiEntries();
    if (!DEV || !process.env.WEPDF_SMOKE) setTimeout(() => migrateFormerClaudeCode().finally(refreshClaudeCodeState), 3000);
    folderAccess = createFolderAccess({
      getFolders: () => settings.get("aiFolders") || [],
      setFolders: (folders) => settings.set("aiFolders", folders),
      ask: askFolderAccess,
    });
    aiBridge = startBridge({ userDataDir: app.getPath("userData"), handlers: bridgeHandlers, onReady: writeAiSession });
    // 화면은 밝은 색뿐이다. 운영체제가 어두운 모드여도 제목 줄·메뉴 줄을 wenote처럼 밝게 둔다.
    nativeTheme.themeSource = "light";
    protocol.handle(APP_SCHEME, serveApp);
    // 카메라·알림 같은 권한은 쓰지 않는다
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    refreshMenu();
    // 다른 창으로 옮기면 그 창의 탭에 맞춰 '암호 빼고 저장…'을 켜고 끈다
    app.on("browser-window-focus", updateLockMenu);

    const files = [...pendingOpen, ...filesFromArgv(process.argv, process.cwd())];
    if (files.length) {
      createWindow({});
      await openPaths(files, focusedState());
    } else {
      const reopen = (settings.get("openFiles") || []).filter((file) => fs.existsSync(file));
      createWindow({});
      if (reopen.length) await openPaths(reopen, focusedState());
    }
    // 지난번에 저장하지 않고 꺼진 문서 (자동 보관본)
    setTimeout(() => offerRecoveries().catch(() => {}), 800);
    // 점검(스모크)이 남은 보관본 묻기를 부를 수 있게
    if (DEV && process.env.WEPDF_SMOKE) app.on("wepdf:smoke-recover", () => offerRecoveries().catch(() => {}));

    app.on("activate", () => {
      if (!hosts.size) createWindow({});
    });
  });

  app.on("before-quit", () => {
    quitting = true;
  });

  // 앱이 꺼지면 AI 연결에 열린 파일이 없다고 알린다 (꺼진 채 남은 파일은 pid로도 걸러진다)
  app.on("will-quit", () => {
    clearTimeout(aiSessionTimer);
    aiBridge?.stop();
    fs.rmSync(aiSessionFile(), { force: true });
  });

  app.on("window-all-closed", () => {
    if (!isMac || quitting) app.quit();
  });
}
