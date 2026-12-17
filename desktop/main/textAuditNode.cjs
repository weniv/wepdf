// 가리기 저장 뒤 검사의 글자 근거를 메인 프로세스(Node)에서: pdf.js(legacy)로 저장한 PDF를 다시 읽는다 (renderer/lib/textAudit.js).
// 글자 뽑기만 하므로 그리기용 canvas는 필요 없다 (mcp/pdfTools.mjs와 같은 설정).
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loading = null;
const load = () => {
  if (!loading) {
    loading = (async () => {
      const entry = require.resolve("pdfjs-dist/legacy/build/pdf.mjs");
      const root = path.join(path.dirname(entry), "../..");
      globalThis.DOMMatrix ??= class DOMMatrix {
        constructor([a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = []) {
          Object.assign(this, { a, b, c, d, e, f });
        }
      };
      const pdfjs = await import(pathToFileURL(entry).href);
      const { auditText } = await import(pathToFileURL(path.join(__dirname, "../renderer/lib/textAudit.js")).href);
      const options = {
        // 옛 한글 PDF의 글자 지도(CMap)가 있어야 글을 바르게 뽑는다
        cMapUrl: `${path.join(root, "cmaps").replace(/\\/g, "/")}/`,
        cMapPacked: true,
        standardFontDataUrl: `${path.join(root, "standard_fonts").replace(/\\/g, "/")}/`,
        useSystemFonts: false,
        disableFontFace: true,
        isEvalSupported: false,
        enableXfa: false,
        verbosity: 0,
      };
      return { pdfjs, auditText, options };
    })();
    loading.catch(() => {
      loading = null;
    });
  }
  return loading;
};

/** buildPdf의 auditText: (bytes, pages, needles) → { leftovers, samePages } */
const nodeTextAudit = async (bytes, pages, needles) => {
  const { pdfjs, auditText, options } = await load();
  return auditText((data) => pdfjs.getDocument({ ...options, data: new Uint8Array(data) }).promise, bytes, pages, needles);
};

module.exports = { nodeTextAudit };
