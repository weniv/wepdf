// 문서 화면(renderer)에 열어 주는 통로. 화면은 Node·파일 시스템에 직접 닿지 않고 window.wenotePdf만 쓴다.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const EVENTS = ["doc:load", "menu:command", "app:close-request", "app:recent", "app:notice", "settings:thumbnails"];

contextBridge.exposeInMainWorld("wenotePdf", {
  platform: process.platform,
  /** 이 탭이 열 문서: { tabId, filePath, name, sources: [{ id, name, bytes, restored, encrypted }], primary, images, notice, recentFiles } */
  getInitialDocument: () => ipcRenderer.invoke("doc:initial"),
  setDirty: (dirty) => ipcRenderer.send("doc:dirty", !!dirty),
  /** 지금 보는 쪽 (1부터, 쪽 수). AI 연결이 "이 쪽"을 알 수 있게 */
  setCurrentPage: (page, count) => ipcRenderer.send("doc:current-page", { page, count }),
  /** 파일을 연다 (PDF는 탭으로, 그림은 모아서 새 PDF로) */
  openPaths: (paths) => ipcRenderer.invoke("doc:open-paths", paths),
  openDialog: () => ipcRenderer.invoke("doc:open-dialog"),
  /**
   * 끼워 넣을 파일을 읽는다. paths가 없으면 열기 창을 띄운다. kind: "pdf"(PDF와 그림) | "image"(그림만)
   * @returns {Promise<null | { pdfs: Array<{ id, name, bytes, restored, encrypted }>, images: Array<{ name, bytes }>, errors: string[] }>}
   */
  readForInsert: (options) => ipcRenderer.invoke("doc:read-for-insert", options || {}),
  /**
   * 저장. { pages, images, saveAs, exportOnly, suggestedName }
   * 취소하면 null, 실패하면 { error }, 저장하면 { filePath, name, size }
   */
  save: (request) => ipcRenderer.invoke("doc:save", request),
  /** 고친 내용을 반영한 PDF 바이트 (인쇄용, 파일로 쓰지 않는다). { bytes } 또는 { error } */
  build: (request) => ipcRenderer.invoke("doc:build", request),
  /** 자동 보관 (고친 내용을 잃지 않게). { pages, images, forms } 또는 null(지우기) */
  autosave: (request) => ipcRenderer.invoke("doc:autosave", request),
  /** 쪽 그림(PNG)을 고른 폴더에 저장한다. { baseName, pages: [{ number, bytes }] } → { folder, count } | { error } | null(취소) */
  saveImages: (request) => ipcRenderer.invoke("doc:save-images", request),
  /** 쪽 나누기: { parts: [{ name, pages }], images, forms } → 고른 폴더에 파일마다 저장. { folder, count, names } | { error } | null(취소) */
  saveParts: (request) => ipcRenderer.invoke("doc:save-parts", request),
  saveImage: (request) => ipcRenderer.invoke("doc:save-image", request),
  /** 쪽 그림으로 인쇄 창을 띄운다. pages: [{ width, height (pt), bytes (JPEG) }]. { success } 또는 { error } */
  print: (pages, title) => ipcRenderer.invoke("doc:print", { pages, title }),
  /** 여는 암호가 걸린 원본을 화면에서 받은 암호로 푼다 (저장할 수 있게). { ok } 또는 { error } */
  unlockSource: (request) => ipcRenderer.invoke("doc:unlock", request),
  /** 원래 글자 고치기 전에 그 자리를 살핀다: { editable, color, size, bold, serif, font } */
  inspectText: (request) => ipcRenderer.invoke("doc:inspect-text", request),
  /** 원래 글자를 지운 쪽 하나만 든 PDF: { bytes } 또는 { error } */
  previewPage: (request) => ipcRenderer.invoke("doc:preview-page", request),
  /** 화면에서 만든 문서의 이름 (탭 제목, 저장할 때 이름) */
  setName: (name) => ipcRenderer.send("doc:set-name", name),
  stamps: {
    list: () => ipcRenderer.invoke("stamps:list"),
    add: (stamp) => ipcRenderer.invoke("stamps:add", stamp),
    remove: (id) => ipcRenderer.invoke("stamps:remove", id),
  },
  openLink: (url) => ipcRenderer.send("shell:open-link", url),
  /** 오른쪽 단추 메뉴의 붙여넣기: 클립보드의 글과 그림(PNG). { text, image } */
  readClipboard: () => ipcRenderer.invoke("clipboard:read"),
  showInFolder: (filePath) => ipcRenderer.send("shell:show-in-folder", filePath),
  /** 닫기 전 저장 요청에 답한다. confirmed=false면 닫지 않는다(저장 취소·실패) */
  answerClose: (confirmed) => ipcRenderer.send("window:close", !!confirmed),
  /** 끌어놓은 파일의 경로 */
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  /** 메인에서 오는 알림을 듣는다. 듣기를 멈추는 함수를 돌려준다. */
  on: (channel, listener) => {
    if (!EVENTS.includes(channel)) throw new Error(`알 수 없는 이벤트: ${channel}`);
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
});
