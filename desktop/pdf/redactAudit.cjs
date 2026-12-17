// 가리기 저장 뒤 검사: 만든 PDF를 다시 읽어 가리기 상자 자리에 글이 남았는지 본다.
// 글자의 근거는 pdf.js가 저장한 PDF에서 뽑은 글 조각 자리다(renderer/lib/textAudit.js, 부른 쪽이 auditText로 넘긴다).
// 지우는 코드와 셈을 나눠 쓰지 않으므로, 지우는 쪽이 글자 자리를 잘못 셈해 남긴 글도 잡는다.
// 그 밖에 지우는 쪽이 일부러 남긴 것(읽지 못한 양식·무늬, 걸친 주석, 양식 칸 값)은 엔진으로 다시 읽어 본다(editText.cjs auditRegion).
// 쪽 밖(책갈피 제목·문서 정보·XMP·구조 트리·모든 쪽의 메모와 양식 칸 값·첨부 파일)에 가린 글과 같은 글이 있는지도 본다.
// 남은 것은 지우지 못한 것이다. 저장은 끝내되 사람에게 어디에 남았는지와 확실한 길(쪽을 그림으로)을 알린다.
const { PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } = require("pdf-lib");
const { loadPdf } = require("./pdfLib.cjs");
const { auditRegion } = require("./editText.cjs");
const { mergeTextAudit } = require("../renderer/lib/textAudit.js");

const textOf = (value) => (value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : "");
const normalize = (text) => String(text || "").toLocaleLowerCase().replace(/\s+/g, "");

/**
 * 문서 곳곳에 가린 글(texts)이 들어 있는지
 * @returns {string[]} 들어 있는 곳의 이름
 */
const auditDocument = (doc, texts) => {
  const needles = [...new Set(texts.map(normalize).filter((text) => [...text].length >= 3))];
  if (!needles.length) return [];
  const has = (value) => {
    const text = normalize(value);
    return !!text && needles.some((needle) => text.includes(needle));
  };
  const { context, catalog } = doc;
  const places = new Set();
  // 문서 정보
  const info = context.lookup(context.trailerInfo.Info);
  if (info instanceof PDFDict) for (const [, value] of info.entries()) if (has(textOf(context.lookup(value) ?? value))) places.add("문서 정보(제목·만든 이 등)");
  // XMP
  const metadata = catalog.lookup(PDFName.of("Metadata"));
  if (metadata instanceof PDFRawStream) {
    try {
      const bytes = metadata.dict.get(PDFName.of("Filter")) ? decodePDFRawStream(metadata).decode() : metadata.getContents();
      if (has(new TextDecoder().decode(bytes))) places.add("XMP 문서 정보");
    } catch {
      // 읽지 못한 XMP는 넘어간다
    }
  }
  // 책갈피 제목
  const seen = new Set();
  const walkOutline = (ref, depth) => {
    for (let node = ref, n = 0; node && n < 10000; n += 1) {
      const key = node instanceof PDFRef ? node.tag : null;
      if (key && seen.has(key)) break;
      if (key) seen.add(key);
      const dict = context.lookup(node);
      if (!(dict instanceof PDFDict)) break;
      if (has(textOf(dict.lookup(PDFName.of("Title"))))) places.add("책갈피 제목");
      if (depth < 50) walkOutline(dict.get(PDFName.of("First")), depth + 1);
      node = dict.get(PDFName.of("Next"));
    }
  };
  const outlines = catalog.lookup(PDFName.of("Outlines"));
  if (outlines instanceof PDFDict) walkOutline(outlines.get(PDFName.of("First")), 0);
  // 구조 트리의 읽어 주기·복사용 글
  const walkStruct = (node, depth) => {
    if (depth > 200 || !node) return;
    const key = node instanceof PDFRef ? node.tag : null;
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    const value = context.lookup(node);
    if (value instanceof PDFArray) value.asArray().forEach((child) => walkStruct(child, depth + 1));
    else if (value instanceof PDFDict) {
      for (const field of ["ActualText", "Alt", "E", "T"]) if (has(textOf(value.lookup(PDFName.of(field))))) places.add("태그(구조 트리)의 읽어 주기 글");
      walkStruct(value.get(PDFName.of("K")), depth + 1);
    }
  };
  walkStruct(catalog.get(PDFName.of("StructTreeRoot")), 0);
  // 모든 쪽의 메모·주석 글과 양식 칸 값
  doc.getPages().forEach((page) => {
    for (const ref of page.node.lookupMaybe(PDFName.of("Annots"), PDFArray)?.asArray() || []) {
      const annot = context.lookup(ref);
      if (!(annot instanceof PDFDict)) continue;
      if (["Contents", "RC"].some((field) => has(textOf(annot.lookup(PDFName.of(field)))))) places.add("메모·주석 글");
    }
  });
  const walkFields = (node, depth) => {
    const dict = context.lookup(node);
    if (!(dict instanceof PDFDict) || depth > 50) return;
    const key = node instanceof PDFRef ? node.tag : null;
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    if (has(textOf(dict.lookup(PDFName.of("V"))))) places.add("양식 칸 값");
    dict.lookup(PDFName.of("Kids"))?.asArray?.().forEach((kid) => walkFields(kid, depth + 1));
  };
  catalog.lookup(PDFName.of("AcroForm"))?.lookup?.(PDFName.of("Fields"))?.asArray?.().forEach((field) => walkFields(field, 0));
  // 첨부 파일 이름·설명
  const walkNames = (node, depth) => {
    const dict = context.lookup(node);
    if (!(dict instanceof PDFDict) || depth > 50) return;
    const names = dict.lookup(PDFName.of("Names"));
    if (names instanceof PDFArray) {
      names.asArray().forEach((entry) => {
        const value = context.lookup(entry) ?? entry;
        if (has(textOf(value))) places.add("첨부 파일 이름");
        if (value instanceof PDFDict) for (const field of ["F", "UF", "Desc"]) if (has(textOf(value.lookup(PDFName.of(field))))) places.add("첨부 파일 이름");
      });
    }
    dict.lookup(PDFName.of("Kids"))?.asArray?.().forEach((kid) => walkNames(kid, depth + 1));
  };
  const nameTree = catalog.lookup(PDFName.of("Names"));
  if (nameTree instanceof PDFDict) walkNames(nameTree.get(PDFName.of("EmbeddedFiles")), 0);
  return [...places];
};

/** 첨부 파일이 있는지 (내용은 들여다볼 수 없으니 있다고만 알린다) */
const hasAttachments = (doc) => {
  const { context, catalog } = doc;
  const names = catalog.lookup(PDFName.of("Names"));
  if (names instanceof PDFDict && names.lookup(PDFName.of("EmbeddedFiles"))) return true;
  return doc.getPages().some((page) => (page.node.lookupMaybe(PDFName.of("Annots"), PDFArray)?.asArray() || []).some((ref) => {
    const annot = context.lookup(ref);
    return annot instanceof PDFDict && annot.get(PDFName.of("Subtype"))?.decodeText?.() === "FileAttachment";
  }));
};

/**
 * 저장한 PDF 바이트를 다시 읽어 가리기 자리를 검사한다.
 * @param {Uint8Array} bytes 저장한 PDF (암호를 걸기 전)
 * @param {Array<{ index: number, rects: object[], view: number[] }>} pages 가리기 상자가 있는 쪽 (저장한 PDF에서 0부터)
 * @param {string[]} texts 가린 글 (화면이 원래 쪽에서 읽은 것. 쪽 밖 검사에만 쓰고 파일에는 적지 않는다)
 * @returns {Promise<{ leftovers: Array<{ page, glyphs, loose, unread, annotations }>, fields: Array<{ page, names }>, elsewhere: string[] }>}
 */
const auditSaved = async (bytes, pages, texts = [], auditText = null) => {
  const report = { leftovers: [], fields: [], elsewhere: [], textChecked: false };
  let doc;
  try {
    doc = await loadPdf(bytes);
  } catch {
    report.leftovers.push({ page: 0, glyphs: 0, loose: 0, unread: 1, annotations: 0 });
    return report;
  }
  const list = doc.getPages();
  for (const entry of pages) {
    const page = list[entry.index];
    if (!page) continue;
    const found = auditRegion(page, entry.rects, entry.view);
    // 글자가 남았는지는 pdf.js 검사(auditText)가 따로 본다. 엔진으로는 지우는 쪽이 일부러 남긴 것(셈할 수 없는 연산자, 읽지 못한 양식·무늬, 걸친 주석)만 센다
    if (found.loose || found.unread || found.annotations) report.leftovers.push({ page: entry.index + 1, glyphs: 0, loose: found.loose, unread: found.unread, annotations: found.annotations });
    if (found.fields.length) report.fields.push({ page: entry.index + 1, names: found.fields });
  }
  report.elsewhere = auditDocument(doc, texts);
  if (hasAttachments(doc)) report.elsewhere.push("첨부 파일 내용(확인하지 못했어요)");
  // 글자의 근거: pdf.js로 다시 뽑은 글 조각 자리 (지우는 코드와 따로)
  if (auditText) {
    let found;
    try {
      found = await auditText(bytes, pages, texts);
    } catch {
      found = { leftovers: pages.map((entry) => ({ page: entry.index + 1, text: 0, unread: 1 })), samePages: [] };
    }
    mergeTextAudit(report, found);
  }
  return report;
};

module.exports = { auditSaved, auditDocument };
