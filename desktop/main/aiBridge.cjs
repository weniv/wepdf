// AI 통로(앱 쪽): MCP 서버(desktop/mcp)가 켜져 있는 앱에 부탁을 보내는 곳 (wecut(옛 이름 wenote video)의 같은 파일에서 가져왔다).
//
// 앱이 켜지면 이름 있는 통로(Windows: \\.\pipe\…, Mac·리눅스: 사용자 데이터 폴더의 소켓)를 열고, 통로 이름과 매번 새로 만든
// 열쇠(token)를 사용자 데이터 폴더의 ai-session.json에 적는다(main.cjs writeAiSession). MCP 서버는 그 파일을 읽어 연결한다.
// 한 줄에 JSON 하나: { id, token, method, params } → { id, result } 또는 { id, error: { message, code } }
//
// 지금 하는 부탁: ping, requestFolderAccess(AI가 볼 폴더 더하기 — 사용자에게 묻는다), open(PDF를 탭으로 열기)
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

/**
 * 통로 이름. Windows 파이프는 누구나 같은 이름으로 먼저 만들 수 있으므로(같은 PC의 다른 사용자 등) 켤 때마다 바뀌는
 * 무작위 값을 붙여 짐작할 수 없게 한다. 이름과 열쇠는 이 사용자만 읽는 ai-session.json으로만 알린다.
 * Mac·리눅스는 사용자 데이터 폴더(이 사용자만 쓰는 곳) 안의 소켓이다.
 */
const pipePath = (userDataDir, platform = process.platform, nonce = crypto.randomBytes(12).toString("hex")) => {
  if (platform === "win32") {
    const hash = crypto.createHash("sha1").update(`${os.userInfo().username}|${userDataDir}`).digest("hex").slice(0, 12);
    return `\\\\.\\pipe\\wepdf-${hash}-${nonce}`;
  }
  return path.join(userDataDir, "ai.sock");
};

/**
 * @param {{ userDataDir: string, handlers: Record<string, (params) => Promise<any>>, onReady?: () => void }} options
 * @returns {{ pipe: string, token: string, ready: Promise<void>, stop: () => void }}
 */
const startBridge = ({ userDataDir, handlers, onReady }) => {
  const token = crypto.randomBytes(24).toString("hex");
  const pipe = pipePath(userDataDir);
  if (process.platform !== "win32") fs.rmSync(pipe, { force: true });

  const reply = (socket, message) => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
  };

  const handleLine = async (socket, line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params } = message || {};
    if (message?.token !== token) {
      reply(socket, { id, error: { message: "열쇠가 맞지 않아요.", code: "AUTH" } });
      return;
    }
    const handler = Object.hasOwn(handlers, method) ? handlers[method] : null;
    if (!handler) {
      reply(socket, { id, error: { message: `알 수 없는 부탁: ${method}`, code: "METHOD" } });
      return;
    }
    try {
      reply(socket, { id, result: await handler(params && typeof params === "object" ? params : {}) });
    } catch (error) {
      reply(socket, { id, error: { message: error.message || String(error), code: error.code || "APP" } });
    }
  };

  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      // 부탁은 작다 (경로·까닭). 너무 길면 끊는다
      if (buffer.length > 1024 * 1024) {
        socket.destroy();
        return;
      }
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        handleLine(socket, line);
      }
    });
    socket.on("error", () => {});
  });

  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });
  const bridge = {
    pipe,
    token,
    ready,
    /** 통로를 실제로 열었는지. 열지 못했으면 ai-session.json에 이름·열쇠를 적지 않는다 (남이 만든 같은 이름 통로로 열쇠가 가지 않게) */
    listening: false,
    stop() {
      server.close();
      if (process.platform !== "win32") fs.rmSync(pipe, { force: true });
    },
  };
  server.on("error", (error) => {
    console.error("[wepdf] AI 통로를 열지 못했어요.", error.message);
    bridge.listening = false;
    resolveReady();
  });
  server.listen(pipe, () => {
    if (process.platform !== "win32") fs.chmodSync(pipe, 0o600);
    bridge.listening = true;
    onReady?.();
    resolveReady();
  });
  return bridge;
};

module.exports = { startBridge, pipePath };
