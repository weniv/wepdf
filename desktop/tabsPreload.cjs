// 탭 줄 화면(renderer/tabs.html)에 열어 주는 통로. 문서 화면의 preload.cjs와 따로 둔다.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wenotePdfTabs", {
  /** 탭 목록이 바뀌면 { tabs: [{ id, title, dirty, path }], activeId }를 받는다 */
  onUpdate: (listener) => ipcRenderer.on("tabs:update", (_event, payload) => listener(payload)),
  /** 탭 줄이 그릴 준비가 됐다 (지금 목록을 보내 달라) */
  ready: () => ipcRenderer.send("tabs:ready"),
  activate: (id) => ipcRenderer.send("tabs:activate", id),
  close: (id) => ipcRenderer.send("tabs:close", id),
  newTab: () => ipcRenderer.send("tabs:new"),
  move: (id, index) => ipcRenderer.send("tabs:move", id, index),
});
