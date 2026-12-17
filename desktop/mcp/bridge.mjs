// MCP 서버 → 켜져 있는 wepdf 앱으로 가는 통로 (wecut(옛 이름 wenote video)의 같은 파일에서 가져왔다).
//
// 앱은 켜질 때 사용자 데이터 폴더의 ai-session.json에 통로 이름(pipe)과 열쇠(token)를 적는다 (main/aiBridge.cjs, main.cjs writeAiSession).
// 여기서는 그 통로로 한 줄에 JSON 하나씩 주고받는다: { id, token, method, params } → { id, result } 또는 { id, error }.
// PDF 일 자체는 앱 없이 한다(pdfTools.mjs). 통로는 사용자에게 물어야 하는 일(폴더 허락)과 앱 화면에 보여 주는 일(탭 열기)에만 쓴다.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export const sessionFile = (userDataDir) => path.join(userDataDir, "ai-session.json");

/** 켜져 있는 앱의 세션 (통로가 없거나 앱이 꺼졌으면 null) */
export const readSession = (userDataDir) => {
  try {
    const session = JSON.parse(fs.readFileSync(sessionFile(userDataDir), "utf8"));
    if (!session?.pipe || !session?.token) return null;
    // 앱이 갑자기 꺼져 파일만 남은 경우
    try {
      process.kill(session.pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") return null;
    }
    return session;
  } catch {
    return null;
  }
};

export class BridgeError extends Error {
  constructor(message, code = "BRIDGE") {
    super(message);
    this.code = code;
  }
}

/**
 * 앱에 부탁 하나를 보내고 답을 기다린다.
 * @param {{ pipe: string, token: string }} session
 */
export const callApp = (session, method, params = {}, { timeout = 30_000 } = {}) =>
  new Promise((resolve, reject) => {
    const socket = net.connect(session.pipe);
    const id = Math.random().toString(36).slice(2);
    let buffer = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new BridgeError("wepdf가 아직 답하지 않았어요.", "TIMEOUT")), timeout);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify({ id, token: session.token, method, params })}\n`));
    socket.on("data", (chunk) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id !== id) continue;
        if (message.error) finish(new BridgeError(message.error.message || "앱에서 처리하지 못했어요.", message.error.code || "APP"));
        else finish(null, message.result);
      }
    });
    socket.on("error", (error) => finish(new BridgeError(`wepdf에 닿지 못했어요 (${error.code || error.message}).`, "UNREACHABLE")));
    socket.on("close", () => finish(new BridgeError("wepdf와의 연결이 끊겼어요.", "CLOSED")));
  });

/**
 * 앱에 닿는 통로.
 * @param {{ userDataDir: string }} options
 */
export const createBridge = ({ userDataDir }) => {
  /** 켜져 있고 답하는 앱의 세션 (없으면 null) */
  const current = async () => {
    const session = readSession(userDataDir);
    if (!session) return null;
    try {
      await callApp(session, "ping", {}, { timeout: 3000 });
      return session;
    } catch {
      return null;
    }
  };
  return {
    current,
    /** 켜져 있는 앱에 부탁한다. 앱이 꺼져 있으면 BridgeError(UNREACHABLE) */
    call: async (method, params, options) => {
      const session = await current();
      if (!session) throw new BridgeError("wepdf가 꺼져 있어요.", "UNREACHABLE");
      return callApp(session, method, params, options);
    },
  };
};
