// wepdf 웹 서버
//
// 정적 파일만 내준다: 빌드한 화면(dist-web), 글 상자 글꼴(desktop/fonts → /app-fonts/), 라이선스 글.
// PDF를 열고 만드는 일은 모두 브라우저(Web Worker, web/client/doc/engine)에서 한다. 이 서버는 문서를 받지 않는다:
// GET·HEAD만 받고 요청 본문을 읽지 않으며, 어떤 요청도 기록하지 않는다.
//
// 환경 변수: PORT(8080), HOST(0.0.0.0), STATIC_DIR(dist-web)
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const STATIC_DIR = path.resolve(ROOT, process.env.STATIC_DIR || "dist-web");
const FONT_DIR = path.join(ROOT, "desktop/fonts");
const TEXT_FILES = { "LICENSE.txt": path.join(ROOT, "LICENSE"), "THIRD-PARTY-NOTICES.txt": path.join(ROOT, "THIRD-PARTY-NOTICES.txt") };
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "0.0.0.0";
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

// 화면은 이 서버의 파일만 읽는다 (vite.config.js의 데스크톱 CSP와 같고, 탭 화면(iframe)·인쇄 틀과 위니브 애널리틱스 수집 서버만 더했다).
// connect-src: 이 서버의 정적 파일(글꼴·wasm·pdf.js 자료)과 애널리틱스 페이지뷰(주소만 보낸다)뿐이다
const FORMER_ORIGIN = "https://wenote-pdf.weniv.co.kr";
const NEW_ORIGIN = "https://wepdf.weniv.co.kr";
const contentSecurityPolicy = ({ carry = false } = {}) => [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self' https://dev.wenivops.co.kr",
  // 예전 주소에 남은 도장·설정을 옮기는 화면(carry.html)만 새 주소의 틀 안에 띄운다 (web/client/shared/carry.js)
  `frame-src 'self' blob: ${FORMER_ORIGIN}`,
  carry ? `frame-ancestors ${NEW_ORIGIN}` : "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pfb": "application/octet-stream",
  ".bcmap": "application/octet-stream",
  ".icc": "application/octet-stream",
};
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".txt", ".svg", ".ttf", ".otf", ".bcmap", ".pfb", ".icc", ".wasm"]);

const baseHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/** 내줄 파일: 빌드 결과·글꼴은 바뀌지 않으므로 압축본을 메모리에 둔다 */
const fileCache = new Map();
const loadFile = async (file) => {
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat?.isFile()) return null;
  const cached = fileCache.get(file);
  if (cached && cached.mtime === stat.mtimeMs) return cached;
  const data = await fs.promises.readFile(file);
  const ext = path.extname(file).toLowerCase();
  const entry = {
    mtime: stat.mtimeMs,
    data,
    gzip: COMPRESSIBLE.has(ext) && data.length > 1024 ? zlib.gzipSync(data, { level: 6 }) : null,
    type: MIME_TYPES[ext] || "application/octet-stream",
    etag: `"${stat.size.toString(36)}-${Math.round(stat.mtimeMs).toString(36)}"`,
  };
  fileCache.set(file, entry);
  return entry;
};

const sendFile = async (req, res, file, { immutable = false } = {}) => {
  const entry = await loadFile(file);
  if (!entry) return false;
  const headers = {
    ...baseHeaders,
    "Content-Type": entry.type,
    ETag: entry.etag,
    // 이름에 해시가 붙은 빌드 파일과 글꼴은 오래 두고, HTML은 늘 새로 묻는다
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    Vary: "Accept-Encoding",
  };
  if (entry.type.startsWith("text/html")) headers["Content-Security-Policy"] = contentSecurityPolicy({ carry: path.basename(file) === "carry.html" });
  if (req.headers["if-none-match"] === entry.etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  const gzip = entry.gzip && /\bgzip\b/.test(req.headers["accept-encoding"] || "");
  const body = gzip ? entry.gzip : entry.data;
  res.writeHead(200, { ...headers, ...(gzip ? { "Content-Encoding": "gzip" } : {}), "Content-Length": body.length });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
};

/** base 안의 파일만 (../로 밖에 나가지 않게) */
const inside = (base, relative) => {
  const file = path.normalize(path.join(base, relative));
  return file.startsWith(base + path.sep) ? file : null;
};

const sendText = (res, status, text) => {
  res.writeHead(status, { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(text);
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      // 깨진 퍼센트 주소(%E0%A4%A 등)는 서버 오류가 아니라 잘못된 요청이다
      sendText(res, 400, "Bad request");
      return;
    }
    // 문서를 받는 곳은 없다. GET·HEAD만 (요청 본문은 읽지 않고 버린다)
    if (req.method !== "GET" && req.method !== "HEAD") {
      req.resume();
      res.setHeader("Allow", "GET, HEAD");
      sendText(res, 405, "Method not allowed");
      return;
    }
    if (pathname === "/healthz") {
      sendText(res, 200, `ok ${VERSION}`);
      return;
    }
    if (pathname.startsWith("/app-fonts/")) {
      const file = inside(FONT_DIR, pathname.slice("/app-fonts/".length));
      if (file && (await sendFile(req, res, file, { immutable: true }))) return;
    } else if (Object.hasOwn(TEXT_FILES, pathname.slice(1))) {
      if (await sendFile(req, res, TEXT_FILES[pathname.slice(1)])) return;
    } else {
      const relative = pathname === "/" ? "index.html" : pathname.slice(1);
      const file = inside(STATIC_DIR, relative);
      if (file && (await sendFile(req, res, file, { immutable: relative.startsWith("assets/") }))) return;
    }
    sendText(res, 404, "Not found");
  } catch (error) {
    console.error("[wepdf web]", error);
    if (!res.headersSent) sendText(res, 500, "Server error");
    else res.destroy();
  }
});

server.requestTimeout = 60 * 1000;
server.headersTimeout = 30 * 1000;

if (!fs.existsSync(path.join(STATIC_DIR, "index.html"))) {
  console.warn(`[wepdf web] ${path.relative(ROOT, STATIC_DIR)}/index.html이 없어요. 화면을 먼저 빌드하세요 (npm run web:build).`);
}

server.listen(PORT, HOST, () => console.log(`[wepdf web] ${VERSION} http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`));

const shutdown = () => server.close(() => process.exit(0));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
