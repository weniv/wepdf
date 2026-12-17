// 가리기: 상자에 걸친 원래 글자를 PDF에서 실제로 지우고, 저장한 파일 어디에도(압축을 푼 스트림, 다시 고칠 수 있게 적은 /WenotePDF,
// 덧붙여 쓴 옛 객체) 남기지 않는다. 다시 열어 가리기 상자를 걷어 내도 가린 글자가 돌아오지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import fs from "node:fs";
import { PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, decodePDFRawStream } from "pdf-lib";
import { buildPdf, readPdf, restoreEdits } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { parseContent } = require("../desktop/pdf/contentStream.cjs");

const VIEW = [0, 0, 600, 400];
const cover = (box, extra = {}) => ({ id: `c${box.x}`, type: "rect", cx: box.x + box.w / 2, cy: box.y + box.h / 2, nw: box.w, nh: box.h, rot: 0, fill: "#000000", redact: true, ...extra });
const page = (items = [], erase = []) => ({ src: "a", index: 0, rotate: 0, view: VIEW, items, erase });
const build = (source, pages) => buildPdf({ sources: new Map([["a", source]]), primary: "a", pages });
const textOf = async (bytes) => (await readPdf(bytes)).map((p) => p.texts.map((t) => t.str).join(" ")).join(" | ");

/** 글이 파일 어디에 어떤 모양(글자 그대로, 16진수)으로든 남았는지. 압축을 푼 모든 스트림(쓰이지 않는 객체 포함)과 파일 바이트를 본다 */
const leaks = (bytes, secret) => {
  const needles = [secret, Buffer.from(secret, "latin1").toString("hex"), Buffer.from(secret, "latin1").toString("hex").toUpperCase()];
  const raw = Buffer.from(bytes);
  const chunks = [raw.toString("latin1")];
  // pdf-lib을 거치지 않고 파일의 stream … endstream을 모두 풀어 본다 (어느 표에도 없는 옛 객체까지)
  const text = raw.toString("latin1");
  for (const match of text.matchAll(/stream\r?\n/g)) {
    const start = match.index + match[0].length;
    const end = text.indexOf("endstream", start);
    if (end < 0) continue;
    try {
      chunks.push(zlib.inflateSync(raw.subarray(start, end)).toString("latin1"));
    } catch {
      chunks.push(raw.subarray(start, end).toString("latin1"));
    }
  }
  return needles.some((needle) => chunks.some((chunk) => chunk.includes(needle)));
};

/** pdf-lib으로 읽어 모든 스트림을 풀어 본다 (객체 스트림 안의 것도) */
const leaksInObjects = async (bytes, secret) => {
  const doc = await PDFDocument.load(bytes);
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    let data;
    try {
      data = Buffer.from(object.dict.get(PDFName.of("Filter")) ? decodePDFRawStream(object).decode() : object.getContents());
    } catch {
      continue;
    }
    const s = data.toString("latin1");
    if (s.includes(secret) || s.toLowerCase().includes(Buffer.from(secret, "latin1").toString("hex"))) return true;
  }
  return false;
};

/** 한 줄은 숨길 글, 한 줄은 남길 글이 든 표준 글꼴 PDF */
const samplePdf = async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([600, 400]);
  p.drawText("SECRET-ACCOUNT 1234-5678", { x: 50, y: 300, size: 14, font });
  p.drawText("PUBLICLINE stays", { x: 50, y: 250, size: 14, font });
  return doc.save();
};

test("가리기: 상자에 조금 걸친 글자도 지우고, 압축을 푼 스트림·/WenotePDF 어디에도 남지 않는다", async () => {
  const source = await samplePdf();
  assert.ok(leaks(source, "SECRET-ACCOUNT"), "시험 전제: 원본에는 있다");
  // 글자 아랫부분(기준선 y 300 근처, 기본 틀 y 100)에만 걸치는 상자
  const saved = await build(source, [page([cover({ x: 45, y: 101, w: 300, h: 10 })])]);
  const text = await textOf(saved);
  assert.ok(!/SECRET|1234|5678/.test(text), text);
  assert.ok(text.includes("PUBLICLINE stays"), text);
  assert.ok(!leaks(saved, "SECRET-ACCOUNT"));
  assert.ok(!(await leaksInObjects(saved, "SECRET")));
  assert.ok(Buffer.from(saved).toString("latin1").includes("/WenotePDF"), "다시 고칠 수 있게 저장한다");
  assert.equal(Buffer.from(saved).toString("latin1").match(/%%EOF/g).length, 1, "덧붙여 쓰지 않는다");
});

test("가리기: 다시 열어 가리기 상자를 걷어 내고 저장해도 가린 글자가 돌아오지 않는다", async () => {
  const source = await samplePdf();
  const box = { x: 45, y: 88, w: 260, h: 16 };
  // 다른 줄은 글자 고치기로 고친다 (OrigContents가 생긴다)
  const retyped = { id: "t", type: "text", text: "PUBLICLINE fixed", font: "noto", size: 14, color: "#000000", cx: 110, cy: 145, nw: 140, nh: 20, rot: 0, lines: [{ text: "PUBLICLINE fixed", x: 0, y: 15 }] };
  const saved = await build(source, [page([cover(box), retyped], [{ id: "e1", rect: { x: 48, y: 136, w: 130, h: 18 } }])]);
  assert.ok(!leaks(saved, "SECRET-ACCOUNT"));
  const restored = await restoreEdits(saved);
  assert.ok(restored);
  const [{ items, erase }] = restored.pages;
  assert.ok(items.some((item) => item.redact === true), "가리기 상자는 다시 고칠 수 있게 되살아난다");
  assert.equal(erase.length, 1);
  // 걷어 낸 바탕(OrigContents로 되돌린 쪽)에도 가린 글자가 없다
  assert.ok(!leaks(restored.bytes, "SECRET-ACCOUNT"));
  assert.ok(!(await textOf(restored.bytes)).includes("SECRET"));
  // 가리기 상자를 지우고 다시 저장
  const again = await buildPdf({
    sources: new Map([["a", restored.bytes]]),
    primary: "a",
    pages: [page(items.filter((item) => !item.redact), erase)],
  });
  const text = await textOf(again);
  assert.ok(!text.includes("SECRET"), text);
  assert.ok(text.includes("PUBLICLINE fixed"), text);
  assert.ok(!leaks(again, "SECRET-ACCOUNT"));
});

test("가리기: 보이지 않는 글자(스캔한 PDF의 숨은 글자)와 양식 XObject 안의 글자도 지운다", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([600, 400]);
  const { context } = doc;
  const form = context.register(
    context.stream("BT /F1 14 Tf 50 200 Td (FORMSECRET) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 600, 400], Resources: { Font: { F1: font.ref } } })
  );
  p.node.setFontDictionary(PDFName.of("F1"), font.ref);
  p.node.setXObject(PDFName.of("X1"), form);
  const content = context.register(context.stream("BT /F1 14 Tf 3 Tr 50 300 Td (HIDDENSECRET) Tj ET q /X1 Do Q BT /F1 14 Tf 50 100 Td (VISIBLEKEEP) Tj ET"));
  p.node.set(PDFName.of("Contents"), content);
  const source = await doc.save();
  assert.ok((await textOf(source)).includes("HIDDENSECRET"));

  const saved = await build(source, [page([cover({ x: 40, y: 85, w: 200, h: 25 }), cover({ x: 40, y: 185, w: 200, h: 25 })])]);
  const text = await textOf(saved);
  assert.ok(!text.includes("HIDDENSECRET") && !text.includes("FORMSECRET"), text);
  assert.ok(text.includes("VISIBLEKEEP"), text);
  assert.ok(!leaks(saved, "HIDDENSECRET"));
  assert.ok(!leaks(saved, "FORMSECRET"), "이 쪽에서만 쓰던 원래 양식은 파일에 남지 않는다");
});

test("가리기: 글자 너비를 모르는 글꼴이면 걸친 글자가 든 연산자의 글자를 모두 지운다 (넉넉하게)", async () => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([600, 400]);
  const { context } = doc;
  // /Widths가 없고 표준 14 글꼴도 아니라 글자 자리를 정확히 알 수 없다
  const odd = context.register(context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "OddFont" }));
  p.node.setFontDictionary(PDFName.of("F9"), odd);
  p.node.set(PDFName.of("Contents"), context.register(context.stream("BT /F9 14 Tf 50 200 Td (KEEPAAA SECRETZ KEEPBBB) Tj ET")));
  const source = await doc.save();
  const saved = await build(source, [page([cover({ x: 110, y: 190, w: 40, h: 20 })])]);
  assert.ok(!leaks(saved, "SECRETZ"));
  assert.ok(!(await textOf(saved)).includes("SECRETZ"));
});

test("가리기: 글 상자(고친 줄 포함)는 가리기 상자에 조금이라도 걸친 줄을 저장하지 않는다 (쪽 내용·/WenotePDF 모두)", async () => {
  const source = await samplePdf();
  const typed = (id, text, cx, lines = [{ text, x: 0, y: 12 }]) => ({ id, type: "text", text, font: "noto", size: 12, color: "#000000", cx, cy: 300, nw: 90, nh: 16 * lines.length, rot: 0, lines });
  const two = typed("two", "KEEPTOP\nTYPEDTWO", 450, [{ text: "KEEPTOP", x: 0, y: 12 }, { text: "TYPEDTWO", x: 0, y: 28 }]);
  const items = [typed("in", "TYPEDSECRET", 100), typed("out", "TYPEDOUTSIDE", 300), two, cover({ x: 40, y: 280, w: 160, h: 40 }), cover({ x: 250, y: 300, w: 20, h: 5 }), cover({ x: 400, y: 305, w: 100, h: 20 })];
  const saved = await build(source, [page(items)]);
  for (const secret of ["TYPEDSECRET", "TYPEDOUTSIDE", "TYPEDTWO"]) assert.ok(!leaks(saved, secret), secret);
  const text = await textOf(saved);
  assert.ok(text.includes("KEEPTOP"), text);
  const restored = await restoreEdits(saved);
  assert.deepEqual(restored.pages[0].items.filter((item) => item.type === "text").map((item) => item.text), ["KEEPTOP\n"]);
});

test("redact 표시가 없는 흰 상자(예전 가리기·글자 고치기가 덮은 상자)는 덮기만 한다", async () => {
  const source = await samplePdf();
  const saved = await build(source, [page([cover({ x: 45, y: 88, w: 260, h: 16 }, { redact: undefined, fill: "#ffffff" })])]);
  assert.ok((await textOf(saved)).includes("SECRET-ACCOUNT"));
});

test("화살표: 줄기는 화살촉 밑동 안쪽에서 끝나고 둥근 끝이 화살촉 끝을 넘지 않는다 (화면 ItemView.arrowShaftEnd와 같은 셈)", async () => {
  for (const width of [1.5, 8, 20]) {
    const arrow = { id: "a", type: "line", cx: 300, cy: 200, nw: 200, nh: 0, rot: 0, color: "#000000", width, arrow: true, points: [[0, 0], [200, 0]] };
    const saved = await buildPdf({ sources: new Map(), pages: [{ src: null, rotate: 0, view: VIEW, items: [arrow] }], keepEditable: false });
    const doc = await PDFDocument.load(saved);
    const ops = doc.getPage(0).node.Contents().asArray().flatMap((ref) => {
      const stream = doc.context.lookup(ref);
      return parseContent(stream.dict.get(PDFName.of("Filter")) ? decodePDFRawStream(stream).decode() : stream.getContents());
    });
    const strokeAt = ops.findIndex((op) => op.op === "S");
    const shaftEnd = ops[strokeAt - 1].operands[0];
    const fillAt = ops.findIndex((op) => op.op === "f");
    const tip = ops[fillAt - 4].operands[0];
    const size = Math.max(6, width * 3.2);
    const headBase = tip - size * Math.cos(0.45);
    assert.equal(tip, 100, `화살촉 끝은 가운데에서 nw/2 (굵기 ${width})`);
    assert.ok(shaftEnd > headBase, `줄기가 화살촉 밑동까지 닿는다 (굵기 ${width}: ${shaftEnd} > ${headBase})`);
    assert.ok(shaftEnd + width / 2 < tip, `둥근 선 끝이 화살촉 앞으로 나오지 않는다 (굵기 ${width})`);
    // 화살촉의 그 자리 반폭이 선 반폭보다 넓어 옆으로도 삐져나오지 않는다
    assert.ok((tip - shaftEnd) * Math.tan(0.45) > width / 2, `옆으로 나오지 않는다 (굵기 ${width})`);
  }
});

// ── 독립 검토(2026-11-10)가 뚫은 길마다 하나씩 ─────────────────────────
const VIEW_BOX = { x: 40, y: 85, w: 300, h: 25 };
/** 글자 연산자를 직접 쓴 표본 */
const handMade = async (draw) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([600, 400]);
  p.node.setFontDictionary(PDFName.of("F1"), font.ref);
  await draw({ doc, page: p, font, context: doc.context, content: (text) => p.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(text))) });
  return doc.save();
};
/** 가리고 저장하며 저장 뒤 검사 결과도 받는다 */
const buildChecked = async (source, items, { pages = null, redactedText = [] } = {}) => {
  let report = null;
  const bytes = await buildPdf({
    sources: new Map([["a", source]]),
    primary: "a",
    pages: pages || [page(items)],
    redactedText,
    onRedaction: (value) => {
      report = value;
    },
  });
  return { bytes, report };
};
const clean = (report) => !report.leftovers.length && !report.fields.length && !report.elsewhere.length;

test("검토 1: 글자 고치기로 고친 줄의 일부만 가려도, 줄 높이만 조금 나와도 고친 줄 글이 남지 않는다", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([600, 400]).drawText("NAME HONG RRN 900101-1234567", { x: 50, y: 300, size: 14, font });
  const source = await doc.save();
  const retyped = { id: "t1", type: "text", text: "NAME HONG RRN 900101-1234567", font: "noto", size: 14, color: "#000000", cx: 170, cy: 95.6, nw: 240, nh: 18.2, rot: 0, lines: [{ text: "NAME HONG RRN 900101-1234567", x: 0, y: 13.5 }] };
  const erase = [{ id: "e1", rect: { x: 48, y: 86, w: 250, h: 18 } }];
  for (const box of [{ x: 160, y: 84, w: 140, h: 22 }, { x: 45, y: 88, w: 260, h: 16 }]) {
    const { bytes, report } = await buildChecked(source, null, { pages: [page([retyped, cover(box)], erase)] });
    assert.ok(!leaks(bytes, "1234567") && !(await leaksInObjects(bytes, "1234567")), JSON.stringify(box));
    assert.equal(report.textLines, 1);
    assert.ok(clean(report), JSON.stringify(report));
  }
});

test("검토 2: 두 단계·세 단계 양식 안의 글도 지우고, 여러 쪽이 같이 쓰는 양식은 가린 쪽만 바꾼다", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const { context } = doc;
  const form = (content, resources) => context.register(context.stream(content, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 600, 400], Resources: resources }));
  const x3 = form("BT /F1 14 Tf 50 300 Td (DEEPSECRET) Tj ET", { Font: { F1: font.ref } });
  const x2 = form("BT /F1 14 Tf 50 310 Td (NESTEDSECRET) Tj ET q /X3 Do Q", { Font: { F1: font.ref }, XObject: { X3: x3 } });
  const x1 = form("q /X2 Do Q", { XObject: { X2: x2 } });
  for (let i = 0; i < 2; i += 1) {
    const p = doc.addPage([600, 400]);
    p.node.setXObject(PDFName.of("X1"), x1);
    p.node.setFontDictionary(PDFName.of("F1"), font.ref);
    p.node.set(PDFName.of("Contents"), context.register(context.stream("q /X1 Do Q BT /F1 14 Tf 50 200 Td (KEEPLINE) Tj ET")));
  }
  const source = await doc.save();
  const { bytes, report } = await buildChecked(source, null, {
    pages: [page([cover({ x: 40, y: 75, w: 300, h: 40 })]), { src: "a", index: 1, rotate: 0, view: VIEW, items: [], erase: [] }],
  });
  const [first, second] = await readPdf(bytes);
  const one = first.texts.map((t) => t.str).join(" ");
  const two = second.texts.map((t) => t.str).join(" ");
  assert.ok(!/DEEPSECRET|NESTEDSECRET/.test(one) && one.includes("KEEPLINE"), one);
  assert.ok(two.includes("DEEPSECRET") && two.includes("NESTEDSECRET"), "가리지 않은 둘째 쪽은 그대로");
  assert.ok(clean(report), JSON.stringify(report));
});

test("검토 3: 자원에 없는 글꼴, 너비 없는 글꼴의 끝부분, 세로쓰기 글도 넉넉하게 지운다", async () => {
  const missing = await handMade(({ content }) => content("BT /F9 14 Tf 50 300 Td (MISSINGFONTSECRET) Tj ET BT /F1 14 Tf 50 200 Td (KEEPLINE) Tj ET"));
  let result = await buildChecked(missing, [cover(VIEW_BOX)]);
  assert.ok(!leaks(result.bytes, "MISSINGFONTSECRET") && (await textOf(result.bytes)).includes("KEEPLINE"));
  assert.ok(clean(result.report), JSON.stringify(result.report));

  const noWidths = await handMade(({ page: p, context, content }) => {
    p.node.setFontDictionary(PDFName.of("F9"), context.register(context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "OddFont" })));
    content("BT /F9 14 Tf 20 200 Td (WWWWWWWWWWWWWWWWWWWWWWWWWWMMSECRETTAIL) Tj ET");
  });
  // pdf.js는 이 줄을 450pt쯤 그린다. 끝부분만 가린다
  result = await buildChecked(noWidths, [cover({ x: 360, y: 185, w: 120, h: 25 })]);
  assert.ok(!leaks(result.bytes, "SECRETTAIL") && !(await textOf(result.bytes)).includes("SECRETTAIL"));

  const fontkit = (await import("@pdf-lib/fontkit")).default;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fs.readFileSync("node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf"), { subset: false });
  doc.addPage([600, 400]).drawText("VERTSECRET", { x: 300, y: 350, size: 14, font });
  await doc.flush();
  doc.context.lookup(font.ref).set(PDFName.of("Encoding"), PDFName.of("Identity-V"));
  const vertical = await doc.save();
  assert.ok((await textOf(vertical)).includes("VERTSECRET"), "시험 전제: 세로 글이 뽑힌다");
  // 세로 글의 아랫부분만 가린다
  result = await buildChecked(vertical, [cover({ x: 280, y: 110, w: 40, h: 90 })]);
  assert.ok(!(await textOf(result.bytes)).includes("VERTSECRET"));
  assert.ok(clean(result.report), JSON.stringify(result.report));
});

test("검토 4: 지운 글자를 감싼 표시 내용의 ActualText·Alt를 함께 없앤다", async () => {
  const source = await handMade(({ content }) => content("/Span <</ActualText (ACTUALSECRET) /Alt (ALTSECRET)>> BDC BT /F1 14 Tf 50 300 Td (XXXXXXXXXXXX) Tj ET EMC BT /F1 14 Tf 50 200 Td (KEEPLINE) Tj ET"));
  const { bytes } = await buildChecked(source, [cover(VIEW_BOX)]);
  assert.ok(!leaks(bytes, "ACTUALSECRET") && !leaks(bytes, "ALTSECRET"));
  assert.ok((await textOf(bytes)).includes("KEEPLINE"));
});

test("검토 5: 가리기 상자와 겹치는 링크·메모·자유 글 주석은 빼고, 값이 든 양식 칸은 알린다", async () => {
  const source = await handMade(({ page: p, context, content }) => {
    content("BT /F1 14 Tf 50 300 Td (Account 900101) Tj ET");
    const link = context.register(context.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 295, 200, 315], A: { S: "URI", URI: PDFString.of("https://bank.example/?acct=LINKSECRET") } }));
    const note = context.register(context.obj({ Type: "Annot", Subtype: "Text", Rect: [210, 295, 230, 315], Contents: PDFString.of("NOTESECRET") }));
    const free = context.register(context.obj({ Type: "Annot", Subtype: "FreeText", Rect: [240, 295, 330, 315], Contents: PDFString.of("FREESECRET"), DA: PDFString.of("/Helv 12 Tf 0 g") }));
    const field = context.register(context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of("RRN"), V: PDFString.of("FIELDSECRET"), Rect: [50, 290, 330, 296], P: p.ref }));
    const far = context.register(context.obj({ Type: "Annot", Subtype: "Text", Rect: [400, 50, 420, 70], Contents: PDFString.of("FARNOTE") }));
    p.node.set(PDFName.of("Annots"), context.obj([link, note, free, field, far]));
  });
  const { bytes, report } = await buildChecked(source, [cover(VIEW_BOX)]);
  for (const secret of ["LINKSECRET", "NOTESECRET", "FREESECRET"]) assert.ok(!leaks(bytes, secret), secret);
  assert.ok(leaks(bytes, "FARNOTE"), "상자 밖 주석은 둔다");
  assert.equal(report.annotations, 3);
  assert.deepEqual(report.fields, [{ page: 1, names: ["RRN"] }]);
  assert.deepEqual(report.leftovers, []);
});

test("검토 10: 한 양식을 두 자리에 그린 쪽은 가린 자리만 지운다", async () => {
  const source = await handMade(({ page: p, context, font, content }) => {
    p.node.setXObject(PDFName.of("X1"), context.register(context.stream("BT /F1 14 Tf 0 0 Td (STAMPTEXT) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 300, 30], Resources: { Font: { F1: font.ref } } })));
    content("q 1 0 0 1 50 300 cm /X1 Do Q q 1 0 0 1 50 200 cm /X1 Do Q");
  });
  const { bytes } = await buildChecked(source, [cover(VIEW_BOX)]);
  const texts = (await readPdf(bytes))[0].texts.filter((t) => t.str.includes("STAMPTEXT"));
  assert.equal(texts.length, 1);
  assert.ok(Math.abs(texts[0].y - 200) < 2, "남은 것은 가리지 않은 아래 자리");
});

test("저장 뒤 검사: 지우지 못한 글(자기를 다시 부르는 양식, 글자가 든 무늬)은 쪽 번호와 함께 알리고, 다 지웠으면 알리지 않는다", async () => {
  const cyclic = await handMade(({ page: p, context, font, content }) => {
    const ref = context.nextRef();
    context.assign(ref, context.stream("BT /F1 14 Tf 50 300 Td (CYCLESECRET) Tj ET q 1 0 0 1 0 0 cm /X1 Do Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 600, 400], Resources: { Font: { F1: font.ref }, XObject: { X1: ref } } }));
    p.node.setXObject(PDFName.of("X1"), ref);
    content("q /X1 Do Q");
  });
  let result = await buildChecked(cyclic, [cover(VIEW_BOX)]);
  assert.equal(result.report.leftovers.length, 1, JSON.stringify(result.report));
  assert.equal(result.report.leftovers[0].page, 1);

  const pattern = await handMade(({ page: p, context, font, content }) => {
    const tile = context.register(context.stream("BT /F1 14 Tf 0 0 Td (PATTERNSECRET) Tj ET", { Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 300, 30], XStep: 300, YStep: 30, Resources: { Font: { F1: font.ref } } }));
    p.node.set(PDFName.of("Resources"), context.obj({ Pattern: { P1: tile }, Font: { F1: font.ref } }));
    content("/Pattern cs /P1 scn 50 295 280 25 re f");
  });
  result = await buildChecked(pattern, [cover(VIEW_BOX)]);
  assert.equal(result.report.leftovers.length, 1, "무늬 안의 글은 지우지 못하니 알린다");

  result = await buildChecked(await samplePdf(), [cover({ x: 45, y: 88, w: 260, h: 16 })]);
  assert.ok(clean(result.report), JSON.stringify(result.report));
});

test("저장 뒤 검사: 가린 글과 같은 글이 책갈피 제목·문서 정보·XMP·첨부 파일에 있으면 어디인지 알린다", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([600, 400]);
  p.drawText("PRIVATE-77", { x: 50, y: 300, size: 14, font });
  const { context } = doc;
  doc.setTitle("Report PRIVATE-77");
  doc.catalog.set(PDFName.of("Metadata"), context.register(context.stream("<x:xmpmeta><dc:title>PRIVATE-77</dc:title></x:xmpmeta>", { Type: "Metadata", Subtype: "XML" })));
  const outlines = context.nextRef();
  const entry = context.register(context.obj({ Title: PDFString.of("about PRIVATE-77"), Parent: outlines, Dest: [p.ref, PDFName.of("Fit")] }));
  context.assign(outlines, context.obj({ Type: "Outlines", First: entry, Last: entry, Count: 1 }));
  doc.catalog.set(PDFName.of("Outlines"), outlines);
  await doc.attach(Buffer.from("x"), "PRIVATE-77.txt", { mimeType: "text/plain" });
  const { bytes, report } = await buildChecked(await doc.save(), [cover(VIEW_BOX)], { redactedText: ["PRIVATE-77"] });
  assert.ok(!(await textOf(bytes)).includes("PRIVATE-77"), "쪽 글은 지운다");
  assert.deepEqual([...report.elsewhere].sort(), ["XMP 문서 정보", "문서 정보(제목·만든 이 등)", "책갈피 제목", "첨부 파일 이름", "첨부 파일 내용(확인하지 못했어요)"].sort());
});

// ── 재검토(2026-11-11) R1~R9 ─────────────────────────────────────────
const { nodeTextAudit } = require("../desktop/main/textAuditNode.cjs");
/** 데스크톱 저장처럼 pdf.js 글자 검사까지 하고 저장한다 */
const buildAudited = async (source, pages, redactedText = []) => {
  let report = null;
  const bytes = await buildPdf({ sources: new Map([["a", source]]), primary: "a", pages, redactedText, auditText: nodeTextAudit, onRedaction: (value) => (report = value) });
  return { bytes, report };
};
const onePage = (items) => [page(items)];

test("R1: 지우는 쪽이 놓친 글(가짜 EI가 든 인라인 그림, Ascent가 낮게 적힌 글꼴)도 pdf.js로 다시 뽑아 알린다", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([600, 400]);
  p.node.setFontDictionary(PDFName.of("F1"), font.ref);
  const data = Buffer.concat([Buffer.from("\nEI (", "latin1"), Buffer.alloc(35, 0x90)]);
  const content = Buffer.concat([
    Buffer.from("q 40 0 0 4 400 50 cm BI /W 40 /H 1 /BPC 8 /CS /G ID ", "latin1"),
    data,
    Buffer.from("\nEI Q\nBT /F1 14 Tf 50 300 Td (INLINESECRET) Tj ET\nBT /F1 14 Tf 50 200 Td (KEEPLINE) Tj ET\n", "latin1"),
  ]);
  p.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(content)));
  let result = await buildAudited(await doc.save(), onePage([cover({ x: 40, y: 85, w: 300, h: 25 })]));
  assert.equal(result.report.textChecked, true);
  assert.deepEqual(result.report.leftovers.map((item) => [item.page, item.text > 0]), [[1, true]], JSON.stringify(result.report));

  const fontkit = (await import("@pdf-lib/fontkit")).default;
  const low = await PDFDocument.create();
  low.registerFontkit(fontkit);
  const liberation = await low.embedFont(fs.readFileSync("node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf"), { subset: false });
  const lp = low.addPage([600, 400]);
  lp.drawText("ASCENTSECRET", { x: 50, y: 300, size: 30, font: liberation });
  lp.drawText("KEEPLINE", { x: 50, y: 150, size: 14, font: liberation });
  await low.flush();
  const cid = low.context.lookup(low.context.lookup(liberation.ref).lookup(PDFName.of("DescendantFonts")).get(0));
  const descriptor = cid.lookup(PDFName.of("FontDescriptor"));
  descriptor.set(PDFName.of("Ascent"), low.context.obj(320));
  descriptor.set(PDFName.of("Descent"), low.context.obj(-100));
  result = await buildAudited(await low.save(), onePage([cover({ x: 40, y: 78, w: 300, h: 10.5 })]));
  assert.ok((await textOf(result.bytes)).includes("ASCENTSECRET"), "시험 전제: 지우는 쪽이 놓친다");
  assert.equal(result.report.leftovers[0]?.page, 1, "남았으면 알린다");

  // 다 지운 쪽은 알리지 않는다 (가리기 상자 위에 얹은 표시 글도 남은 글로 보지 않는다)
  const label = { id: "label", type: "text", text: "PRIVATE", font: "noto", size: 10, color: "#ffffff", cx: 100, cy: 97, nw: 60, nh: 13, rot: 0, lines: [{ text: "PRIVATE", x: 0, y: 10 }] };
  result = await buildAudited(await samplePdf(), onePage([cover({ x: 45, y: 88, w: 260, h: 16 }), label]));
  assert.deepEqual(result.report.leftovers, [], JSON.stringify(result.report));
  assert.ok((await textOf(result.bytes)).includes("PRIVATE"), "R9: 가리기 상자 위에 얹은 글 상자는 남긴다");
});

test("R3: 글자 자리를 잴 수 없는 글꼴은 글자 수로 넉넉하게 재되, 같은 높이의 다른 단 글은 지우지 않는다", async () => {
  const source = await handMade(({ page: p, context, content }) => {
    p.node.setFontDictionary(PDFName.of("F9"), context.register(context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "OddFont" })));
    content("BT /F9 12 Tf 40 300 Td (Left column text) Tj ET BT /F9 12 Tf 330 300 Td (RIGHTSECRET 1234) Tj ET");
  });
  const { bytes, report } = await buildAudited(source, onePage([cover({ x: 325, y: 85, w: 150, h: 25 })]));
  const text = await textOf(bytes);
  assert.ok(!text.includes("RIGHTSECRET"), text);
  assert.ok(text.includes("Left column"), text);
  assert.equal(report.looseOps, 1);
  assert.deepEqual(report.leftovers, []);
});

test("R4: 상자가 절반 이상 덮은 주석만 빼고, 조금 걸친 큰 주석은 남기고 알린다 (화면도 같은 규칙)", async () => {
  const { mostlyCovered } = await import("../desktop/renderer/lib/redactText.js");
  const source = await handMade(({ page: p, context, content }) => {
    content("BT /F1 14 Tf 50 300 Td (Account 900101) Tj ET");
    const link = context.register(context.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 600, 400], A: { S: "URI", URI: PDFString.of("https://weniv.example/") } }));
    const square = context.register(context.obj({ Type: "Annot", Subtype: "Square", Rect: [20, 20, 580, 380], Contents: PDFString.of("review comment") }));
    p.node.set(PDFName.of("Annots"), context.obj([link, square]));
  });
  const box = { x: 100, y: 85, w: 80, h: 25 };
  const { bytes, report } = await buildAudited(source, onePage([cover(box)]));
  const saved = await PDFDocument.load(bytes);
  assert.equal(saved.getPage(0).node.lookup(PDFName.of("Annots")).size(), 2, "큰 주석은 남긴다");
  assert.equal(report.annotations, 0);
  assert.ok(report.leftovers.some((item) => item.page === 1 && item.annotations === 2), JSON.stringify(report));
  assert.equal(mostlyCovered({ x: 0, y: 0, w: 600, h: 400 }, [box]), false);
  assert.equal(mostlyCovered({ x: 110, y: 90, w: 40, h: 10 }, [box]), true);
});

test("R5: 쪽 밖 검사가 모든 쪽의 메모·양식 칸 값과 다른 쪽 본문을 보고, 첨부 파일이 있으면 내용은 확인하지 못했다고 알린다", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([600, 400]);
  const p2 = doc.addPage([600, 400]);
  p1.drawText("RRN 900101-1234567", { x: 50, y: 300, size: 14, font });
  p2.drawText("again 900101-1234567 here", { x: 50, y: 300, size: 14, font });
  const note = doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Text", Rect: [10, 10, 30, 30], Contents: PDFString.of("check 900101-1234567") }));
  p2.node.set(PDFName.of("Annots"), doc.context.obj([note]));
  const field = doc.getForm().createTextField("rrn");
  field.setText("900101-1234567");
  field.addToPage(p2, { x: 300, y: 100, width: 200, height: 20 });
  await doc.attach(Buffer.from("rrn=900101-1234567"), "data.txt", { mimeType: "text/plain" });
  const pages = [page([cover({ x: 80, y: 85, w: 150, h: 25 })]), { src: "a", index: 1, rotate: 0, view: VIEW, items: [], erase: [] }];
  const { report } = await buildAudited(await doc.save(), pages, ["900101-1234567"]);
  for (const place of ["메모·주석 글", "양식 칸 값", "첨부 파일 내용(확인하지 못했어요)", "본문 2쪽"]) assert.ok(report.elsewhere.includes(place), `${place}: ${JSON.stringify(report.elsewhere)}`);
});

test("R9: 쌓인 순서에서 가리기 상자 아래 글 상자만 빼고, 위에 얹은 글 상자는 남긴다 (화면과 저장이 같은 함수)", async () => {
  const { redactTextItems } = await import("../desktop/renderer/lib/redactText.js");
  const text = (id) => ({ id, type: "text", text: id, cx: 100, cy: 100, nw: 50, nh: 12, rot: 0, lines: [{ text: id, x: 0, y: 10 }] });
  const box = cover({ x: 60, y: 90, w: 100, h: 20 });
  const result = redactTextItems([text("below"), box, text("above")]);
  assert.deepEqual(result.items.map((item) => item.id), [box.id, "above"]);
  assert.equal(result.boxes, 1);
});

test("R7: 가린 줄이 든 글 상자를 바꾸면 보이는 줄만 바뀌고 가린 줄은 그대로다", async () => {
  const { redactTextItems, replaceVisibleText } = await import("../desktop/renderer/lib/redactText.js");
  const item = { id: "t", type: "text", text: "alpha secret\nalpha shown", cx: 100, cy: 100, nw: 80, nh: 24, rot: 0, lines: [{ text: "alpha secret", x: 0, y: 10 }, { text: "alpha shown", x: 0, y: 22 }] };
  const box = cover({ x: 50, y: 86, w: 120, h: 10 });
  const shown = redactTextItems([item, box]).items.find((candidate) => candidate.id === "t");
  assert.equal(shown.text, "\nalpha shown", "찾기는 가린 줄을 보지 않는다");
  const at = shown.text.toLowerCase().indexOf("alpha");
  assert.equal(replaceVisibleText(item, shown, "alpha", "beta", [at]), "alpha secret\nbeta shown");
  assert.equal(replaceVisibleText(item, item, "alpha", "beta", [0]), null, "가린 줄이 없으면 보통 바꾸기");
});

test("R8: '덮기만 하는 상자' 알림은 옛 가리기 도구·글자 고치기의 덮개에만 (선 없는 사각형 도구 상자는 아니다)", async () => {
  const { isOldCover, makeBoxItem, DEFAULT_STYLES } = await import("../desktop/renderer/lib/tools.js");
  const base = { w: 600, h: 400, view: [0, 0, 600, 400], pdfRotate: 0 };
  const shape = makeBoxItem("rect", { base, rotate: 0 }, { x: 10, y: 10, w: 50, h: 20 }, { ...DEFAULT_STYLES, rect: { stroke: null, width: 1.5, fill: "#2b8a3e" } });
  assert.equal(isOldCover(shape), false);
  assert.equal(isOldCover({ id: "o", type: "rect", cx: 10, cy: 10, nw: 5, nh: 5, rot: 0, fill: "#ffffff" }), true, "0.6.1까지의 가리기·글자 고치기 덮개");
  assert.equal(isOldCover({ ...makeBoxItem("cover", { base, rotate: 0 }, { x: 0, y: 0, w: 5, h: 5 }, DEFAULT_STYLES) }), false, "지금의 가리기는 지우는 상자");
});

test("F1: 확인 창의 열쇠는 찾은 내용이라, 같은 쪽에 남은 글이 늘면 다시 알린다", async () => {
  const { findingKeys } = await import("../desktop/renderer/lib/textAudit.js");
  const first = findingKeys({ leftovers: [{ page: 1, text: 1 }] });
  const more = findingKeys({ leftovers: [{ page: 1, text: 2 }] });
  assert.notDeepEqual(first, more);
  assert.deepEqual(findingKeys({ leftovers: [{ page: 1, text: 1 }] }), first, "같은 내용이면 같은 열쇠");
});

test("F2: 가리기 상자 위에 얹은 글 상자가 가린 글을 담았으면 그 글 상자를 쪽과 함께 알리고 남은 글로도 센다", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([600, 400]).drawText("NAME HONG RRN 900101-1234567", { x: 50, y: 300, size: 14, font });
  const source = await doc.save();
  const retyped = { id: "t1", type: "text", text: "NAME HONG RRN 900101-1234567", font: "noto", size: 14, color: "#000000", cx: 170, cy: 95.6, nw: 240, nh: 18.2, rot: 0, lines: [{ text: "NAME HONG RRN 900101-1234567", x: 0, y: 13.5 }] };
  const { report } = await buildAudited(source, onePage([cover({ x: 45, y: 86, w: 260, h: 20 }), retyped]), ["900101-1234567"]);
  assert.deepEqual(report.labels, [{ page: 1, start: "NAME HONG RR" }]);
  assert.ok(report.leftovers.some((item) => item.page === 1 && item.text > 0), JSON.stringify(report.leftovers));
  // 가린 글이 없는 표시 글은 그대로 얹은 글로 본다
  const label = { ...retyped, id: "label", text: "PRIVATE", lines: [{ text: "PRIVATE", x: 0, y: 13.5 }] };
  const clean = await buildAudited(source, onePage([cover({ x: 45, y: 86, w: 260, h: 20 }), label]), ["900101-1234567"]);
  assert.deepEqual(clean.report.labels, []);
  assert.deepEqual(clean.report.leftovers, []);
});
