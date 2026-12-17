// 원래 글자 고치기에서 원래 글꼴 알아보기: 한글 글꼴 이름(UTF-8·EUC-KR), 굵기, HY 줄임 이름, 보이지 않는 Type3 글자
// 실제 문서에서 찾은 모양을 합성 PDF로 만든다 (한글이 만든 PDF의 '#C8#DE#B8#D5#B8#ED#C1#B6' = 휴먼명조 등)
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PDFDocument, PDFName } from "pdf-lib";
import { buildPdf } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { inspectRegion, eraseGlyphs } = require("../desktop/pdf/editText.cjs");
const { fontForPdf } = await import("../desktop/renderer/lib/fontList.js");

const latin1 = (bytes) => String.fromCharCode(...bytes);
const VIEW = [0, 0, 400, 200];
// 글자 "abc"를 (50, 100)에 20pt로 쓴 쪽. 글자 가운데는 기본 틀로 대략 x 50~85, y 86~100
const AREA = { x: 40, y: 70, w: 80, h: 40 };

/** 단순 TrueType 글꼴(너비 표만) 하나로 "abc"를 쓴 PDF */
const simpleFontPdf = async ({ baseFont, fontWeight }) => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 200]);
  const { context } = doc;
  const descriptor = context.obj({ Type: "FontDescriptor", FontName: PDFName.of(baseFont), Flags: 32, Ascent: 800, Descent: -200, ...(fontWeight ? { FontWeight: fontWeight } : {}) });
  const font = context.register(
    context.obj({ Type: "Font", Subtype: "TrueType", BaseFont: PDFName.of(baseFont), FirstChar: 97, LastChar: 99, Widths: [500, 500, 500], FontDescriptor: context.register(descriptor) })
  );
  page.node.setFontDictionary(PDFName.of("F1"), font);
  page.node.set(PDFName.of("Contents"), context.register(context.stream("BT /F1 20 Tf 50 100 Td (abc) Tj ET")));
  return PDFDocument.load(await doc.save());
};

/** Type3 글꼴로 "abc"를 쓴 PDF. drawn이 거짓이면 글자 그리기가 비어 있다(d1뿐) */
const type3Pdf = async (drawn) => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 200]);
  const { context } = doc;
  const glyph = (body) => context.register(context.stream(body));
  const procs = {};
  for (const name of ["a", "b", "c"]) procs[name] = glyph(drawn ? "500 0 0 0 500 700 d1 0 0 500 700 re f" : "500 0 0 0 500 700 d1");
  const font = context.register(
    context.obj({
      Type: "Font",
      Subtype: "Type3",
      FontBBox: [0, 0, 500, 700],
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      CharProcs: context.obj(procs),
      Encoding: context.obj({ Type: "Encoding", Differences: [97, PDFName.of("a"), PDFName.of("b"), PDFName.of("c")] }),
      FirstChar: 97,
      LastChar: 99,
      Widths: [500, 500, 500],
      Resources: context.obj({}),
    })
  );
  page.node.setFontDictionary(PDFName.of("F1"), font);
  page.node.set(PDFName.of("Contents"), context.register(context.stream("BT /F1 20 Tf 50 100 Td (abc) Tj ET")));
  return PDFDocument.load(await doc.save());
};

test("한글 글꼴 이름: EUC-KR(한글)·UTF-8(Office)로 든 이름을 풀어 명조·고딕·굵기를 알아본다", async () => {
  // 휴먼명조 (EUC-KR, 한글 2018~2022가 만든 PDF)
  const hwp = await simpleFontPdf({ baseFont: `INPILL+${latin1([0xc8, 0xde, 0xb8, 0xd5, 0xb8, 0xed, 0xc1, 0xb6])}` });
  const myeongjo = inspectRegion(hwp.getPage(0), AREA, VIEW);
  assert.equal(myeongjo.font, "휴먼명조");
  assert.equal(myeongjo.serif, true, "명조는 부리 글꼴로 바꿔 쓴다");
  assert.equal(fontForPdf(myeongjo.font, myeongjo.serif).key, "maru");
  // 맑은 고딕 굵게 (UTF-8, Word·PowerPoint)
  const office = await simpleFontPdf({ baseFont: `ABCDEE+${latin1(Buffer.from("맑은 고딕,Bold", "utf8"))}`, fontWeight: 700 });
  const gothic = inspectRegion(office.getPage(0), AREA, VIEW);
  assert.equal(gothic.font, "맑은 고딕,Bold");
  assert.equal(gothic.serif, false);
  assert.equal(gothic.bold, true);
  assert.equal(gothic.weight, 700);
  // HY견명조(H2mjrE)·HY신명조(HYSNRL) 줄임 이름
  for (const name of ["H2mjrE", "HYSNRL", "H2mjsM"]) {
    const info = inspectRegion((await simpleFontPdf({ baseFont: name })).getPage(0), AREA, VIEW);
    assert.equal(info.serif, true, name);
  }
  assert.equal(inspectRegion((await simpleFontPdf({ baseFont: "H2hdrM" })).getPage(0), AREA, VIEW).serif, false, "HY헤드라인M은 고딕");
});

test("굵기: 만든 프로그램이 적은 FontWeight를 글꼴 이름보다 먼저 믿는다", async () => {
  // 가변 글꼴을 담으며 굵기마다 이름이 'Thin'으로 같게 나온 PDF (LibreOffice 등)
  const info = inspectRegion((await simpleFontPdf({ baseFont: "BAAAAA+Noto-Sans-KR-Thin", fontWeight: 700 })).getPage(0), AREA, VIEW);
  assert.equal(info.weight, 700);
  assert.equal(info.bold, true);
  assert.deepEqual(fontForPdf(info.font, info.serif), { key: "noto", exact: true }, "붙임표가 든 이름도 본고딕으로 알아본다");
  assert.deepEqual(fontForPdf("Noto-Sans-CJK-KR-Bold"), { key: "noto", exact: true });
  assert.deepEqual(fontForPdf("Noto Sans KR"), { key: "noto", exact: true });
  // FontWeight가 없으면 이름에서
  assert.equal(inspectRegion((await simpleFontPdf({ baseFont: "PretendardVariable-SemiBold" })).getPage(0), AREA, VIEW).weight, 600);
});

test("wepdf가 넣은 글은 다시 열어도 같은 굵기로 알아본다 (가변 글꼴 이름이 'Thin'으로 남지 않는다)", async () => {
  const make = (weight) => ({ id: `t${weight}`, type: "text", text: "굵기", font: "noto", size: 20, weight, color: "#000000", cx: 80, cy: 90 + (weight === 700 ? 0 : 60), nw: 60, nh: 26, rot: 0, lines: [{ text: "굵기", x: 0, y: 20 }] });
  const bytes = await buildPdf({ sources: new Map(), pages: [{ src: null, rotate: 0, view: VIEW, items: [make(700), make(400)] }], keepEditable: false });
  const page = (await PDFDocument.load(bytes)).getPage(0);
  const bold = inspectRegion(page, { x: 40, y: 70, w: 90, h: 40 }, VIEW);
  const regular = inspectRegion(page, { x: 40, y: 130, w: 90, h: 40 }, VIEW);
  assert.match(bold.font, /^NotoSansKR-Bold$/);
  assert.equal(bold.weight, 700);
  assert.match(regular.font, /^NotoSansKR-Regular$/);
  assert.equal(regular.weight, 400);
});

test("아무것도 그리지 않는 Type3 글자(디자인 도구의 찾기용 글자)는 보이지 않는 글자로 다룬다", async () => {
  const blank = await type3Pdf(false);
  const info = inspectRegion(blank.getPage(0), AREA, VIEW);
  assert.equal(info.editable, false);
  assert.equal(info.reason, "invisible", "지워도 화면에서 그대로라 흰 상자로 가리고 다시 쓰는 쪽으로");
  assert.equal(eraseGlyphs(blank.getPage(0), [AREA], VIEW), null, "보이지 않는 글자는 지우지 않는다");
  // 글자를 그리는 Type3는 그대로 직접 고친다
  const drawn = await type3Pdf(true);
  const visible = inspectRegion(drawn.getPage(0), AREA, VIEW);
  assert.equal(visible.editable, true);
  assert.equal(eraseGlyphs(drawn.getPage(0), [AREA], VIEW).removed, 3);
});

