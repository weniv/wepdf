import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 화면 빌드 (npm run dev, npm run build)
const root = path.dirname(fileURLToPath(import.meta.url));

// 앱 화면은 앱 안의 파일만 읽는다. pdf.js는 작업자(worker)와 wasm(그림 압축 풀기)을 쓴다.
// 개발 서버(HMR)는 인라인 스크립트를 쓰므로 빌드에만 넣는다.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");
const contentSecurityPolicy = {
  name: "wepdf-csp",
  apply: "build",
  transformIndexHtml: () => [
    { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CONTENT_SECURITY_POLICY }, injectTo: "head-prepend" },
  ],
};

// 글 상자 글꼴(desktop/fonts)은 화면에 따로 넣지 않고 app-fonts/ 주소로 읽는다. 앱은 메인(main.cjs serveApp)이,
// 개발 서버는 여기서 내준다. 저장할 때 쓰는 파일과 같은 파일이라 두 번 들어가지 않는다.
const FONT_DIR = path.join(root, "desktop/fonts");
const appFonts = {
  name: "wepdf-app-fonts",
  configureServer(server) {
    server.middlewares.use("/app-fonts", (req, res, next) => {
      const name = decodeURIComponent((req.url || "").split("?")[0]).replace(/^\/+/, "");
      const file = path.join(FONT_DIR, name);
      if (!name || !file.startsWith(FONT_DIR + path.sep) || !fs.existsSync(file)) return next();
      res.setHeader("Content-Type", "font/ttf");
      fs.createReadStream(file).pipe(res);
    });
  },
};

export default defineConfig({
  root: "desktop/renderer",
  base: "./",
  plugins: [appFonts, contentSecurityPolicy, react()],
  server: { port: 5184, strictPort: false },
  build: {
    outDir: "../../dist-desktop",
    emptyOutDir: true,
    // Electron(Chromium) 한 가지에서만 돈다
    target: "chrome120",
    chunkSizeWarningLimit: 4000,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: path.join(root, "desktop/renderer/index.html"),
        tabs: path.join(root, "desktop/renderer/tabs.html"),
        // AI 연결의 쪽 그림 (보이지 않는 창, main.cjs renderPdfPage)
        render: path.join(root, "desktop/renderer/render.html"),
      },
    },
  },
  worker: { format: "es" },
});
