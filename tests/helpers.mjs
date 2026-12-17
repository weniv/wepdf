// 테스트용 PDF·PNG를 만들고 pdf.js로 읽는 도구
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const require = createRequire(import.meta.url);
export const { buildPdf, pruneUnreachable } = require("../desktop/pdf/buildPdf.cjs");
export const { restoreEdits } = require("../desktop/pdf/restoreEdits.cjs");

/** "Page 1", "Page 2"… 가 적힌 PDF. sizes: [[w, h], …], rotate: 쪽마다 /Rotate */
export const makePdf = async ({ sizes = [[600, 400]], rotate = [], label = "Page", image = null } = {}) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [i, [w, h]] of sizes.entries()) {
    const page = doc.addPage([w, h]);
    page.drawText(`${label} ${i + 1}`, { x: 20, y: h - 40, size: 18, font, color: rgb(0, 0, 0) });
    if (rotate[i]) page.setRotation({ type: "degrees", angle: rotate[i] });
    if (image && image.page === i) {
      const embedded = await doc.embedPng(image.bytes);
      page.drawImage(embedded, { x: 0, y: 0, width: 50, height: 50 });
    }
  }
  return doc.save();
};

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

/** RGBA PNG. pixel(x, y) → [r, g, b, a]. noise면 압축이 안 되는 큰 그림 */
export const makePng = (width, height, pixel = () => [200, 30, 30, 255]) => {
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x += 1) Buffer.from(pixel(x, y)).copy(row, 1 + x * 4);
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
      chunk("IEND", Buffer.alloc(0)),
    ])
  );
};

/** pdf.js로 쪽마다 { rotate, view, texts: [{ str, x, y }] } (x, y는 화면에 보이는 모양의 pt, 왼쪽 위가 0) */
export const readPdf = async (bytes) => {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const texts = content.items
      .filter((item) => item.str)
      .map((item) => {
        const [a, b, , , e, f] = pdfjs.Util.transform(viewport.transform, item.transform);
        return { str: item.str, x: e, y: f, dir: [a, b] };
      });
    pages.push({ rotate: page.rotate, view: page.view, width: viewport.width, height: viewport.height, texts });
  }
  await doc.loadingTask.destroy();
  return pages;
};

/**
 * 전자서명 견본 (서명 자체는 가짜: 서명 칸·값 사전 모양만 갖춘다).
 * signed: 서명 칸에 값(/V, ByteRange·Contents)이 있다. certified: 문서 권한(/Perms /DocMDP)도 단다. 둘 다 거짓이면 빈 서명 칸
 */
export const makeSignedPdf = async ({ signed = true, certified = false } = {}) => {
  const { PDFName, PDFHexString } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  page.drawText("Signed contract", { x: 30, y: 250, size: 18, font });
  const { context } = doc;
  const value = context.register(
    context.obj({
      Type: "Sig",
      Filter: "Adobe.PPKLite",
      SubFilter: "adbe.pkcs7.detached",
      ByteRange: [0, 100, 200, 300],
      Contents: PDFHexString.of("00".repeat(64)),
      M: "D:20261010000000+09'00'",
    })
  );
  const widget = context.register(
    context.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: "Signature1", Rect: [250, 20, 380, 60], F: 4, P: page.ref, ...(signed || certified ? { V: value } : {}) })
  );
  page.node.set(PDFName.of("Annots"), context.obj([widget]));
  doc.catalog.set(PDFName.of("AcroForm"), context.obj({ Fields: [widget], SigFlags: 3 }));
  if (certified) {
    const reference = context.obj({ Type: "SigRef", TransformMethod: "DocMDP", TransformParams: context.obj({ Type: "TransformParams", P: 2, V: "1.2" }) });
    context.lookup(value).set(PDFName.of("Reference"), context.obj([reference]));
    doc.catalog.set(PDFName.of("Perms"), context.obj({ DocMDP: value }));
  }
  return doc.save({ useObjectStreams: false });
};

/** 글·체크·하나 고르기·목록·읽기 전용·글자 수 제한 칸이 든 신청서 (두 쪽, 둘째 쪽에 칸) */
export const makeFormPdf = async () => {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  const page = doc.addPage([595, 842]);
  const form = doc.getForm();
  const name = form.createTextField("성명");
  name.addToPage(page, { x: 100, y: 700, width: 200, height: 24 });
  name.enableRequired();
  const memo = form.createTextField("memo");
  memo.enableMultiline();
  memo.addToPage(page, { x: 100, y: 500, width: 300, height: 80 });
  const code = form.createTextField("code");
  code.setMaxLength(4);
  code.addToPage(page, { x: 100, y: 450, width: 80, height: 20 });
  const fixed = form.createTextField("fixed");
  fixed.setText("ABC");
  fixed.enableReadOnly();
  fixed.addToPage(page, { x: 100, y: 420, width: 80, height: 20 });
  const agree = form.createCheckBox("agree");
  agree.addToPage(page, { x: 100, y: 650, width: 16, height: 16 });
  const gender = form.createRadioGroup("gender");
  gender.addOptionToPage("남", page, { x: 100, y: 600, width: 14, height: 14 });
  gender.addOptionToPage("여", page, { x: 140, y: 600, width: 14, height: 14 });
  const city = form.createDropdown("city");
  city.addOptions(["서울", "제주"]);
  city.addToPage(page, { x: 100, y: 380, width: 120, height: 20 });
  return doc.save();
};
