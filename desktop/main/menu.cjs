// 앱 메뉴. 단축키는 Windows에서 Ctrl, Mac에서 Cmd다 (CmdOrCtrl).
// 글자 하나로 된 도구 단축키(T, P 등)는 글 상자에 글을 칠 때 가로채지 않도록 메뉴에 보이기만 하고(registerAccelerator: false)
// 화면이 직접 받는다 (renderer/App.jsx).
const { Menu, app } = require("electron");
const path = require("node:path");

const isMac = process.platform === "darwin";

/** 보이기만 하는 단축키 */
const hint = (accelerator) => ({ accelerator, registerAccelerator: false });

/**
 * @param {object} options
 * @param {string[]} options.recentFiles
 * @param {boolean} options.keepEditable
 * @param {boolean} options.showThumbnails
 * @param {boolean} [options.claudeConnected] Claude Desktop 설정에 wepdf가 들어 있는지
 * @param {boolean} [options.chatgptConnected] ChatGPT Desktop 설정에 wepdf가 들어 있는지
 * @param {boolean} [options.claudeCodeConnected] Claude Code(사용자 범위)에 wepdf가 들어 있는지 (claude mcp get)
 * @param {boolean} [options.locked] 지금 보는 탭에 다시 걸 암호가 있는지 ('암호 빼고 저장…'을 켠다. 탭을 바꾸면 main.cjs가 바꾼다)
 * @param {object} options.actions 메뉴에서 부르는 함수 (main.cjs)
 */
const buildMenu = ({ recentFiles, keepEditable, showThumbnails, claudeConnected = false, chatgptConnected = false, codexConnected = false, openaiConfigured = false, claudeCodeConnected = false, locked = false, actions }) => {
  const send = (command) => () => actions.send(command);
  const recentItems = recentFiles.length
    ? [
        ...recentFiles.map((filePath) => ({
          label: `${path.basename(filePath)}  —  ${path.dirname(filePath)}`,
          click: () => actions.openPaths([filePath]),
        })),
        { type: "separator" },
        { label: "목록 지우기", click: actions.clearRecent },
      ]
    : [{ label: "최근 파일 없음", enabled: false }];

  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { label: "wepdf 정보", click: actions.about },
              { type: "separator" },
              { role: "services", label: "서비스" },
              { type: "separator" },
              { role: "hide", label: "wepdf 가리기" },
              { role: "hideOthers", label: "기타 가리기" },
              { role: "unhide", label: "모두 보기" },
              { type: "separator" },
              { role: "quit", label: "wepdf 종료" },
            ],
          },
        ]
      : []),
    {
      label: "파일",
      submenu: [
        { label: "새 탭", accelerator: "CmdOrCtrl+N", click: actions.newTab },
        { label: "새 창", accelerator: "CmdOrCtrl+Shift+N", click: actions.newWindow },
        { label: "열기…", accelerator: "CmdOrCtrl+O", click: actions.openDialog },
        { label: "최근 파일", submenu: recentItems },
        { type: "separator" },
        { label: "저장", accelerator: "CmdOrCtrl+S", click: send("save") },
        { label: "다른 이름으로 저장…", accelerator: "CmdOrCtrl+Shift+S", click: send("saveAs") },
        { label: "암호 걸어 저장…", click: send("saveEncrypted") },
        { id: "saveDecrypted", label: "암호 빼고 저장…", enabled: locked, click: send("saveDecrypted") },
        { label: "고른 쪽만 따로 저장…", click: send("export:pages") },
        { label: "쪽을 그림으로 저장…", click: send("export:images") },
        {
          label: "다시 고칠 수 있게 저장",
          type: "checkbox",
          checked: keepEditable,
          click: (item) => actions.setKeepEditable(item.checked),
        },
        { type: "separator" },
        { label: "인쇄…", accelerator: "CmdOrCtrl+P", click: send("print") },
        { type: "separator" },
        { label: "PDF 이어붙이기…", click: send("merge") },
        { label: "그림으로 새 PDF 만들기…", click: actions.newFromImages },
        { type: "separator" },
        { label: isMac ? "Finder에서 보기" : "파일 위치 열기", click: actions.showInFolder },
        { type: "separator" },
        { label: "탭 닫기", accelerator: "CmdOrCtrl+W", click: actions.closeTab },
        { label: "창 닫기", accelerator: "CmdOrCtrl+Shift+W", click: actions.closeWindow },
        ...(isMac ? [] : [{ role: "quit", label: "끝내기" }]),
      ],
    },
    {
      label: "편집",
      submenu: [
        // 화면이 자기 실행 취소 이력을 쓴다 (글 상자에 글을 치는 중이면 그 글자를 되돌린다)
        { label: "실행 취소", accelerator: "CmdOrCtrl+Z", click: send("edit:undo") },
        { label: "다시 실행", accelerator: isMac ? "Shift+CmdOrCtrl+Z" : "CmdOrCtrl+Y", click: send("edit:redo") },
        { type: "separator" },
        { role: "cut", label: "잘라내기" },
        { role: "copy", label: "복사" },
        { role: "paste", label: "붙여넣기" },
        { label: "복제", accelerator: "CmdOrCtrl+D", click: send("edit:duplicate") },
        { label: "지우기", ...hint("Delete"), click: send("edit:delete") },
        { label: "모두 선택", accelerator: "CmdOrCtrl+A", click: send("edit:selectAll") },
        { type: "separator" },
        { label: "맨 앞으로", ...hint("CmdOrCtrl+Shift+]"), click: send("edit:front") },
        { label: "앞으로 한 칸", ...hint("CmdOrCtrl+]"), click: send("edit:forward") },
        { label: "뒤로 한 칸", ...hint("CmdOrCtrl+["), click: send("edit:backward") },
        { label: "맨 뒤로", ...hint("CmdOrCtrl+Shift+["), click: send("edit:back") },
        { type: "separator" },
        { label: "찾기…", accelerator: "CmdOrCtrl+F", click: send("edit:find") },
        { label: "찾아 바꾸기…", accelerator: isMac ? "Alt+CmdOrCtrl+F" : "Ctrl+H", click: send("edit:replace") },
        { label: "다음 찾기", ...hint("F3"), click: send("edit:findNext") },
        { label: "이전 찾기", ...hint("Shift+F3"), click: send("edit:findPrevious") },
      ],
    },
    {
      label: "도구",
      submenu: [
        { label: "고르기", ...hint("V"), click: send("tool:select") },
        { label: "글 상자", ...hint("T"), click: send("tool:text") },
        { label: "원래 글자 고치기", ...hint("E"), click: send("tool:retype") },
        { label: "그림·도장…", ...hint("I"), click: send("tool:image") },
        { label: "차트 만들기…", click: send("chart:new") },
        { type: "separator" },
        { label: "펜", ...hint("P"), click: send("tool:pen") },
        { label: "형광펜", ...hint("H"), click: send("tool:highlight") },
        { label: "가리기 (흰 상자)", ...hint("W"), click: send("tool:cover") },
        { type: "separator" },
        { label: "사각형", ...hint("R"), click: send("tool:rect") },
        { label: "원", ...hint("O"), click: send("tool:ellipse") },
        { label: "선", ...hint("L"), click: send("tool:line") },
        { label: "화살표", ...hint("A"), click: send("tool:arrow") },
      ],
    },
    {
      label: "쪽",
      submenu: [
        { label: "왼쪽으로 돌리기", accelerator: "CmdOrCtrl+Shift+L", click: send("page:rotateLeft") },
        { label: "오른쪽으로 돌리기", accelerator: "CmdOrCtrl+Shift+R", click: send("page:rotateRight") },
        { type: "separator" },
        { label: "빈 쪽 넣기", click: send("page:blank") },
        { label: "쪽 복제", click: send("page:duplicate") },
        { label: "쪽 지우기", click: send("page:delete") },
        { type: "separator" },
        { label: "다른 PDF 끼워 넣기…", click: send("page:insertPdf") },
        { label: "그림을 쪽으로 넣기…", click: send("page:insertImages") },
        { type: "separator" },
        { label: "쪽 번호 넣기…", click: send("page:numbers") },
        { label: "쪽 나누기…", click: send("page:split") },
        { type: "separator" },
        { label: "이전 쪽", ...hint("PageUp"), click: send("nav:prev") },
        { label: "다음 쪽", ...hint("PageDown"), click: send("nav:next") },
        { label: "처음 쪽", ...hint("Home"), click: send("nav:first") },
        { label: "마지막 쪽", ...hint("End"), click: send("nav:last") },
      ],
    },
    {
      label: "보기",
      submenu: [
        {
          label: "쪽 목록",
          type: "checkbox",
          checked: showThumbnails,
          accelerator: "CmdOrCtrl+Shift+E",
          click: (item) => actions.setShowThumbnails(item.checked),
        },
        { type: "separator" },
        { label: "책갈피", click: send("view:outline") },
        { type: "separator" },
        { label: "확대", accelerator: "CmdOrCtrl+=", click: send("zoom:in") },
        { label: "축소", accelerator: "CmdOrCtrl+-", click: send("zoom:out") },
        { label: "실제 크기", accelerator: "CmdOrCtrl+0", click: send("zoom:actual") },
        { label: "폭에 맞추기", accelerator: "CmdOrCtrl+1", click: send("zoom:width") },
        { label: "쪽 전체 보기", accelerator: "CmdOrCtrl+2", click: send("zoom:page") },
        { type: "separator" },
        { label: "다음 탭", accelerator: "Ctrl+Tab", click: () => actions.nextTab(1) },
        { label: "이전 탭", accelerator: "Ctrl+Shift+Tab", click: () => actions.nextTab(-1) },
        { type: "separator" },
        { role: "togglefullscreen", label: "전체 화면" },
        ...(app.isPackaged ? [] : [{ label: "개발자 도구", accelerator: isMac ? "Alt+Cmd+I" : "Ctrl+Shift+I", click: actions.toggleDevTools }]),
        ...(process.env.WEPDF_DEV_URL ? [{ label: "화면 다시 불러오기", accelerator: "CmdOrCtrl+R", click: actions.reload }] : []),
      ],
    },
    ...(isMac
      ? [
          {
            label: "윈도우",
            role: "window",
            submenu: [
              { role: "minimize", label: "최소화" },
              { role: "zoom", label: "확대/축소" },
              { type: "separator" },
              { role: "front", label: "모두 앞으로 가져오기" },
            ],
          },
        ]
      : []),
    {
      label: "AI",
      submenu: [
        { label: claudeConnected ? "Claude Desktop에 연결됨 (다시 연결…)" : "Claude Desktop에 연결…", click: actions.connectClaude },
        { label: claudeCodeConnected ? "Claude Code에 연결됨 (다시 연결…)" : "Claude Code에 연결…", click: actions.connectClaudeCode },
        { label: "Claude Code 열기", click: actions.openClaudeCode },
        { label: chatgptConnected ? "ChatGPT Desktop 연결 설정됨 (다시 연결…)" : openaiConfigured ? "ChatGPT Desktop 연결 꺼짐 (다시 연결…)" : "ChatGPT Desktop에 연결…", click: actions.connectChatGPT },
        { label: codexConnected ? "Codex 연결 설정됨 (다시 연결…)" : openaiConfigured ? "Codex 연결 꺼짐 (다시 연결…)" : "Codex에 연결…", click: actions.connectCodex },
        { label: "Codex 열기", click: actions.openCodex },
        { label: "AI가 볼 PDF 폴더…", click: actions.chooseAiFolders },
        { type: "separator" },
        { label: "Claude Desktop 연결 끊기", enabled: claudeConnected, click: actions.disconnectClaude },
        { label: "Claude Code 연결 끊기", enabled: claudeCodeConnected, click: actions.disconnectClaudeCode },
        { label: "ChatGPT Desktop 연결 끊기", enabled: openaiConfigured, click: actions.disconnectChatGPT },
        { label: "Codex 연결 끊기", enabled: openaiConfigured, click: actions.disconnectCodex },
      ],
    },
    {
      label: "도움말",
      role: "help",
      submenu: [
        { label: "단축키", accelerator: "CmdOrCtrl+/", click: send("help:shortcuts") },
        { label: "사용 라이선스", click: actions.showLicense },
        { label: "제3자 라이선스 고지", click: actions.showNotices },
        ...(isMac ? [] : [{ type: "separator" }, { label: "wepdf 정보", click: actions.about }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

module.exports = { buildMenu };
