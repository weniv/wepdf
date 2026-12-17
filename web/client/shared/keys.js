// 메뉴 단축키. 데스크톱은 앱 메뉴(desktop/main/menu.cjs)가 받던 것을 웹에서는 화면이 직접 받는다.
// 글자 하나짜리 도구 단축키(T, P 등)와 Delete·방향키는 문서 화면(App.jsx)이 원래 받으므로 여기 없다.
// 브라우저가 내주지 않는 단축키(Ctrl+N 새 창, Ctrl+W 탭 닫기, Ctrl+Tab)는 Alt+N, Alt+W로 바꿨다.

export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || "");
export const MOD = isMac ? "Cmd" : "Ctrl";
export const TAB_KEYS = { newTab: isMac ? "Option+N" : "Alt+N", closeTab: isMac ? "Option+W" : "Alt+W" };

const isTyping = (target) => target instanceof Element && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/**
 * 눌린 글쇠에 맞는 명령. { command } (문서 화면에 보낼 명령) 또는 { action } (탭 틀이 하는 일), 없으면 null.
 * native: 글을 쓰는 중이면 브라우저가 하던 대로 둔다 (글 상자 안에서 실행 취소·모두 선택)
 */
export const shortcutOf = (event) => {
  const mod = event.ctrlKey || event.metaKey;
  const { shiftKey: shift, altKey: alt, code, key } = event;
  if (alt && mod && !shift && isMac && code === "KeyF") return { command: "edit:replace" };
  if (alt && !mod && !shift) {
    if (code === "KeyN") return { action: "newTab" };
    if (code === "KeyW") return { action: "closeTab" };
    return null;
  }
  if (!mod || alt) return null;
  const typing = isTyping(event.target);
  const letter = code.startsWith("Key") ? code.slice(3).toLowerCase() : "";
  if (shift) {
    if (letter === "s") return { command: "saveAs" };
    if (letter === "l") return { command: "page:rotateLeft" };
    if (letter === "r") return { command: "page:rotateRight" };
    if (letter === "e") return { action: "toggleThumbnails" };
    if (letter === "z") return typing ? null : { command: "edit:redo" };
    return null;
  }
  switch (letter) {
    case "o":
      return { action: "open" };
    case "s":
      return { command: "save" };
    case "p":
      return { command: "print" };
    case "z":
      return typing ? null : { command: "edit:undo" };
    case "y":
      return typing ? null : { command: "edit:redo" };
    case "a":
      return typing ? null : { command: "edit:selectAll" };
    case "d":
      return { command: "edit:duplicate" };
    case "f":
      return { command: "edit:find" };
    case "h":
      return isMac ? null : { command: "edit:replace" };
    default:
  }
  if (key === "=" || key === "+" || code === "NumpadAdd") return { command: "zoom:in" };
  if (key === "-" || code === "NumpadSubtract") return { command: "zoom:out" };
  if (code === "Digit0" || code === "Numpad0") return { command: "zoom:actual" };
  if (code === "Digit1" || code === "Numpad1") return { command: "zoom:width" };
  if (code === "Digit2" || code === "Numpad2") return { command: "zoom:page" };
  if (key === "/" || code === "Slash") return { command: "help:shortcuts" };
  return null;
};
