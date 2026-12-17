// 화면(bridge.js) 쪽에서 PDF 엔진(Web Worker, engine/worker.js)에 부탁한다.
// 예전에는 서버(/api)가 하던 일이다. 이제 문서는 이 브라우저 밖으로 나가지 않는다.

export class EngineError extends Error {
  constructor(message, code = null) {
    super(message);
    this.code = code;
  }
}

let worker = null;
let counter = 0;
const pending = new Map();

const failAll = (message) => {
  for (const { reject } of pending.values()) reject(new EngineError(message));
  pending.clear();
};

const start = () => {
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module", name: "wepdf-engine" });
  worker.onmessage = (event) => {
    const { id, result, error } = event.data || {};
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (error) entry.reject(new EngineError(error.message, error.code));
    else entry.resolve(result);
  };
  worker.onerror = (event) => {
    event.preventDefault?.();
    failAll(`PDF 엔진이 멈췄어요. ${event.message || ""}`.trim());
    worker = null;
  };
  // 글꼴은 이 사이트의 정적 파일 (app-fonts/)
  send("init", { fontBase: new URL("app-fonts/", document.baseURI).href });
};

const send = (name, payload, transfer = []) =>
  new Promise((resolve, reject) => {
    counter += 1;
    pending.set(counter, { resolve, reject });
    worker.postMessage({ id: counter, name, payload }, transfer);
  });

/**
 * 엔진에 부탁한다. 바이트는 엔진이 따로 들고 있어야 해서 복사해 보낸다 (화면의 pdf.js도 원본을 쓴다).
 * @returns {Promise<object>} 실패하면 EngineError
 */
export const call = (name, payload = {}) => {
  if (!worker) start();
  return send(name, payload);
};
