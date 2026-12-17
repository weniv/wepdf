import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 웹 화면 빌드 (npm run web:dev, npm run web:build)
// 문서 화면은 데스크톱 화면(desktop/renderer)을 그대로 쓰고, 통로(window.wenotePdf)만 web/client/doc/bridge.js로 바꾼다.
// PDF를 만들고 살피는 일(desktop/pdf)도 브라우저의 Web Worker(web/client/doc/engine)에서 한다. 서버는 정적 파일만 준다.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

// 글 상자 글꼴을 app-fonts/ 주소로 내준다 (빌드한 화면은 web/server가 내준다)
const FONT_DIR = path.join(root, "desktop/fonts");
const TEXT_FILES = { "/LICENSE.txt": path.join(root, "LICENSE"), "/THIRD-PARTY-NOTICES.txt": path.join(root, "THIRD-PARTY-NOTICES.txt") };
const appFonts = {
  name: "wepdf-web-app-fonts",
  configureServer(server) {
    server.middlewares.use("/app-fonts", (req, res, next) => {
      const name = decodeURIComponent((req.url || "").split("?")[0]).replace(/^\/+/, "");
      const file = path.join(FONT_DIR, name);
      if (!name || !file.startsWith(FONT_DIR + path.sep) || !fs.existsSync(file)) return next();
      res.setHeader("Content-Type", "font/ttf");
      fs.createReadStream(file).pipe(res);
    });
    server.middlewares.use((req, res, next) => {
      const file = TEXT_FILES[(req.url || "").split("?")[0]];
      if (!file) return next();
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      fs.createReadStream(file).pipe(res);
    });
  },
};

// PDF 엔진(desktop/pdf/*.cjs, Node와 같이 쓰는 CommonJS)을 브라우저용 ES 모듈로 바꾼다.
// require("x")는 import로, module.exports는 기본 내보내기로. Node 전용 모듈은 아래 alias가 빈 모듈로 바꾼다.
const ENGINE_CJS = /\/desktop\/pdf\/[^/]+\.cjs$/;
const REQUIRE = /\brequire\(\s*(["'])([^"']+)\1\s*\)/g;
const engineCjs = () => ({
  name: "wepdf-engine-cjs",
  enforce: "pre",
  transform(code, id) {
    if (!ENGINE_CJS.test(id.split("?")[0].replace(/\\/g, "/"))) return null;
    const specs = new Map();
    const body = code.replace(REQUIRE, (_match, _quote, spec) => {
      if (!specs.has(spec)) specs.set(spec, `__cjs${specs.size}`);
      return `__cjsValue(${specs.get(spec)})`;
    });
    const imports = [...specs].map(([spec, name]) => `import * as ${name} from ${JSON.stringify(spec)};`);
    return {
      code: [
        ...imports,
        // ES 모듈은 그대로, 기본 내보내기 하나뿐인 것(바꾼 CJS, fontkit)은 그 값
        'const __cjsValue = (ns) => (ns && "default" in ns && Object.keys(ns).length === 1 ? ns.default : ns);',
        "const module = { exports: {} };",
        "const exports = module.exports;",
        'const __dirname = "";',
        body,
        "export default module.exports;",
      ].join("\n"),
      map: null,
    };
  },
});
const NODE_ONLY = path.join(root, "web/client/doc/engine/nodeStub.js");

export default defineConfig({
  root: path.join(root, "web/client"),
  base: "./",
  // pdf.js 자료(cmaps 등)는 데스크톱과 같은 곳에서 (scripts/prepare-pdfjs.mjs)
  publicDir: path.join(root, "desktop/renderer/public"),
  plugins: [appFonts, engineCjs(), react()],
  resolve: {
    alias: [{ find: /^(node:fs|node:path|node:crypto|subset-font)$/, replacement: NODE_ONLY }],
  },
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: {
    port: 5185,
    strictPort: false,
    fs: { allow: [root] },
  },
  build: {
    outDir: path.join(root, "dist-web"),
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 4000,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: path.join(root, "web/client/index.html"),
        doc: path.join(root, "web/client/doc.html"),
        carry: path.join(root, "web/client/carry.html"),
      },
    },
  },
  // PDF 엔진 Worker (web/client/doc/engine/worker.js)
  worker: { format: "es", plugins: () => [engineCjs()] },
});
