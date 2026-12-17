// wepdf가 저장한 PDF를 다시 열 때, 덧붙인 것(글 상자·그림·도형·펜)을 고칠 수 있게 되살린다.
//
// buildPdf.cjs가 쪽 사전에 적어 둔 /WenotePDF를 읽어 그 내용 스트림을 쪽에서 걷어 내고, 원래 모양(JSON)과 그림 원본을 돌려준다.
// 다른 프로그램이 쪽 내용을 다시 써서 그 스트림이 쪽에 없으면 이미 쪽에 녹아든 것으로 보고 그대로 둔다.
const { PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, decodePDFRawStream } = require("pdf-lib");
const { MARKER, imageType, pruneUnreachable } = require("./buildPdf.cjs");
const { loadPdf, SAVE_OPTIONS } = require("./pdfLib.cjs");
const { indexOfAscii, utf8Text } = require("./bytes.cjs");


const streamBytes = (stream) => {
  if (!(stream instanceof PDFRawStream)) return null;
  return stream.dict.get(PDFName.of("Filter")) ? decodePDFRawStream(stream).decode() : stream.getContents();
};

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<null | { bytes: Uint8Array, pages: Array<{ index: number, items: object[] }>, images: Record<string, Uint8Array> }>}
 *   되살릴 것이 없으면 null. bytes는 덧붙인 것을 걷어 낸 PDF다 (화면에 그리고 다시 저장할 때 바탕으로 쓴다).
 */
const restoreEdits = async (bytes) => {
  if (indexOfAscii(bytes, `/${MARKER}`) < 0) return null;
  let doc;
  try {
    doc = await loadPdf(bytes);
  } catch {
    return null;
  }
  const { context } = doc;
  const markerKey = PDFName.of(MARKER);
  const pages = [];
  const images = {};
  doc.getPages().forEach((page, index) => {
    const marker = page.node.get(markerKey);
    const dict = marker instanceof PDFRef ? context.lookup(marker) : marker;
    if (!(dict instanceof PDFDict)) return;
    page.node.delete(markerKey);
    const overlay = dict.get(PDFName.of("Stream"));
    const contents = page.node.get(PDFName.of("Contents"));
    const list = contents instanceof PDFRef ? context.lookup(contents) : contents;
    if (!(overlay instanceof PDFRef) || !(list instanceof PDFArray)) return;
    const refs = list.asArray();
    if (!refs.some((ref) => ref === overlay)) return;
    let data;
    try {
      const raw = streamBytes(context.lookup(dict.get(PDFName.of("Data"))));
      data = JSON.parse(utf8Text(raw));
    } catch {
      return;
    }
    if (!Array.isArray(data?.items)) return;
    const found = {};
    const imageDict = dict.get(PDFName.of("Images"));
    if (imageDict instanceof PDFDict) {
      for (const [key, ref] of imageDict.entries()) {
        const raw = streamBytes(context.lookup(ref));
        if (raw && imageType(raw)) found[key.decodeText()] = new Uint8Array(raw);
      }
    }
    // 그림 원본이 없으면 되살릴 수 없으니 쪽에 녹은 채로 둔다
    if (data.items.some((item) => item.type === "image" && !found[item.image] && !images[item.image])) return;
    Object.assign(images, found);
    // 저장할 때 늘어난 내용 스트림을 모두 뺀다 (Wrap은 처음 판의 표시)
    const added = [dict.get(PDFName.of("Added")), dict.get(PDFName.of("Wrap"))].flatMap((value) => (value instanceof PDFArray ? value.asArray() : []));
    const remove = new Set([overlay, ...added]);
    const originalContents = dict.get(PDFName.of("OrigContents"));
    // 글자를 지운 쪽은 지우기 전 내용·자원으로 되돌린다
    if (originalContents) page.node.set(PDFName.of("Contents"), originalContents);
    else page.node.set(PDFName.of("Contents"), context.obj(refs.filter((ref) => !remove.has(ref))));
    const originalResources = dict.get(PDFName.of("OrigResources"));
    if (originalResources) page.node.set(PDFName.of("Resources"), originalResources);
    else if (dict.get(PDFName.of("ResInherited"))) page.node.delete(PDFName.of("Resources"));
    // 덧붙인 것이 쓴 글꼴·그림·투명도 이름을 쪽 자원에서 뺀다
    const used = dict.get(PDFName.of("Res"));
    const resources = page.node.Resources();
    if (used instanceof PDFDict && resources) {
      for (const [category, names] of used.entries()) {
        const group = resources.lookupMaybe(category, PDFDict);
        if (!group || !(names instanceof PDFArray)) continue;
        for (const name of names.asArray()) if (name instanceof PDFName) group.delete(name);
      }
    }
    pages.push({ index, items: data.items, erase: Array.isArray(data.erase) ? data.erase : [] });
  });
  if (!pages.length) return null;
  pruneUnreachable(doc, doc.getPages());
  const cleaned = await doc.save({ ...SAVE_OPTIONS, useObjectStreams: true });
  return { bytes: cleaned, pages, images };
};

module.exports = { restoreEdits };
