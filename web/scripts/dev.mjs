// 웹 개발 실행 (npm run web:dev): Vite 개발 서버 하나. 화면 코드(desktop/renderer, web/client)와
// PDF 엔진(desktop/pdf, 브라우저 Web Worker에서 돈다)은 고치면 바로 반영된다. 글꼴·라이선스 글도 이 서버가 준다.
// 포트: WEPDF_WEB_PORT (기본 5185)
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const port = Number(process.env.WEPDF_WEB_PORT) || undefined;

const server = await createServer({ configFile: path.join(root, "web/vite.config.js"), ...(port ? { server: { port, strictPort: true } } : {}) });
await server.listen();
console.log(`[wepdf web] 개발 화면: ${server.resolvedUrls.local[0]}`);

const stop = async () => {
  await server.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
