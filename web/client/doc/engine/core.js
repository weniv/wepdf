// 웹판 PDF 엔진: 데스크톱 메인(desktop/main/main.cjs)이 하던 PDF 일을 브라우저에서 한다.
// 원본 받아 두기(되살리기·암호 풀기·전자서명 살피기), 저장할 PDF 만들기, 원래 글자 살피기, 글자 지운 쪽 미리 만들기.
//
// 문서는 어떤 형태로도 서버로 보내지 않는다. 이 파일은 Web Worker(worker.js) 안에서 돌고, 쓰는 코드는 데스크톱과 같은
// desktop/pdf다 (Node와 브라우저 양쪽에서 돌게 만들어 두었다). 도는 곳의 것(pdf-lib 모듈 등)은 deps로 받는다:
// 브라우저는 worker.js가, 시험은 Node에서 tests/web-engine.test.mjs가 넘긴다.

/**
 * @param {object} deps
 * @param {object} deps.pdfLib pdf-lib 모듈
 * @param {object} deps.security desktop/pdf/pdfSecurity.mjs
 * @param {Function} deps.buildPdf desktop/pdf/buildPdf.cjs
 * @param {Function} deps.inspectPdf desktop/pdf/openPdf.cjs
 * @param {Function} deps.inspectRegion desktop/pdf/editText.cjs
 * @param {Function} deps.eraseGlyphs desktop/pdf/editText.cjs
 * @param {Function} deps.loadPdf desktop/pdf/pdfLib.cjs
 * @param {object} deps.saveOptions desktop/pdf/pdfLib.cjs SAVE_OPTIONS
 * @param {number} deps.objectsPerTick
 */
export const createEngine = ({ pdfLib, security, buildPdf, inspectPdf, inspectRegion, eraseGlyphs, removeAnnotations, loadPdf, saveOptions, objectsPerTick }) => {
  /** 원본 id(화면이 쓰는 src1…) → { bytes, doc: Promise<PDFDocument> | null } */
  const sources = new Map();

  const unlocker = {
    decryptPdf: (bytes, { password = "" } = {}) => security.decryptPdf(bytes, { pdfLib, password, objectsPerTick }),
    signatureOf: async (bytes, doc = null) => {
      if (!security.mayHaveSignature(bytes)) return { signed: false, signatures: 0, certified: false };
      return security.signatureInfo(doc || (await loadPdf(bytes, { ignoreEncryption: true })), pdfLib);
    },
  };

  const put = (id, bytes) => {
    sources.set(id, { bytes, doc: null });
  };
  const sourceOf = (id) => {
    const entry = sources.get(id);
    if (!entry) throw new Error("원본을 찾지 못했어요.");
    return entry;
  };
  const docOf = (id) => {
    const entry = sourceOf(id);
    if (!entry.doc) {
      entry.doc = loadPdf(entry.bytes);
      entry.doc.catch(() => {
        entry.doc = null;
      });
    }
    return entry.doc;
  };

  /** 원본을 살펴 받아 둔다. 여는 암호가 필요하면(encrypted) 받아 두지 않는다 */
  const open = async ({ id, bytes, password = "" }) => {
    const pdf = await inspectPdf(bytes, { security: unlocker, password });
    if (pdf.encrypted) return { encrypted: true, unlocked: false, signed: false, restored: null };
    put(id, pdf.bytes);
    const changed = pdf.bytes !== bytes;
    return { encrypted: false, unlocked: pdf.unlocked, signed: pdf.signed, restored: pdf.restored, ...(changed ? { bytes: pdf.bytes } : {}) };
  };

  return {
    open,
    /** 원본을 그대로 받아 둔다 */
    put: ({ id, bytes }) => {
      put(id, bytes);
      return { ok: true };
    },
    drop: ({ id }) => {
      sources.delete(id);
      return { ok: true };
    },
    clear: () => {
      sources.clear();
      return { ok: true };
    },
    /** 저장·인쇄할 PDF. { primary, pages, images, forms, keepEditable, title, redactedText } → { bytes, formProblems, redaction } */
    build: async ({ primary = null, pages, images = {}, forms = null, keepEditable = false, title = "", password = null, redactedText = [] }) => {
      if (!Array.isArray(pages)) throw new Error("쪽 목록이 없어요.");
      const used = new Set(pages.map((page) => page.src).filter(Boolean));
      if (primary) used.add(primary);
      const map = new Map([...used].filter((id) => sources.has(id)).map((id) => [id, sources.get(id).bytes]));
      const missing = [...used].filter((id) => !map.has(id) && pages.some((page) => page.src === id));
      if (missing.length) throw new Error("원본을 찾지 못했어요. 파일을 다시 열어 주세요.");
      let formReport = null;
      let redaction = null;
      let unsupported = [];
      const bytes = await buildPdf({
        onUnsupported: (chars) => {
          unsupported = chars;
        },
        sources: map,
        primary: primary && map.has(primary) ? primary : null,
        pages,
        images,
        // 화면에서 써넣은 양식 칸 값 (desktop/pdf/forms.cjs)
        forms,
        onForms: (report) => {
          formReport = report;
        },
        keepEditable: !!keepEditable,
        title,
        // 가리기 저장 뒤 검사 (desktop/pdf/redactAudit.cjs). 가린 글은 쪽 밖 검사에만 쓴다
        redactedText: Array.isArray(redactedText) ? redactedText : [],
        onRedaction: (report) => {
          redaction = report;
        },
      });
      // 암호 걸어 저장 (AES-256, 브라우저 안에서. 암호는 밖으로 나가지 않는다)
      const out = typeof password === "string" && password ? await security.encryptPdf(bytes, { pdfLib, password, objectsPerTick }) : bytes;
      return { bytes: out, formProblems: formReport?.problems || [], unsupported, encrypted: out !== bytes, redaction };
    },
    /** 원래 글자 고치기 전에: 그 자리 글자를 직접 고칠 수 있는지, 색·크기·글꼴 */
    inspect: async ({ src, index, rect, view }) => {
      try {
        return inspectRegion((await docOf(src)).getPage(index), rect, view);
      } catch (error) {
        return { editable: false, reason: error.message };
      }
    },
    /** 원래 글자를 지운 쪽 하나만 든 PDF (화면에 그 쪽 대신 그린다) */
    preview: async ({ src, index, rects, view }) => {
      const from = await docOf(src);
      const out = await pdfLib.PDFDocument.create({ updateMetadata: false });
      const [copy] = await out.copyPages(from, [index]);
      out.addPage(copy);
      eraseGlyphs(copy, rects, view);
      // 저장할 때처럼 가리기 상자가 절반 이상 덮은 주석도 빼고 그린다 (화면과 저장이 같게)
      removeAnnotations?.(copy, rects, view);
      return { bytes: await out.save(saveOptions) };
    },
    /** 여는 암호를 넣어 연 원본을 그 암호로 푼다. { id, bytes, password } → { bytes, signed } */
    unlock: async ({ id, bytes, password }) => {
      const result = await open({ id, bytes, password: String(password ?? "") });
      if (result.encrypted) {
        const error = new Error("PDF 암호가 맞지 않아요.");
        error.code = "PDF_PASSWORD";
        throw error;
      }
      return { bytes: result.bytes || sources.get(id).bytes, signed: result.signed, restored: result.restored };
    },
  };
};
