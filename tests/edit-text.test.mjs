import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";
import { buildPdf, makePdf, readPdf } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { eraseGlyphs, inspectRegion, scanPage } = require("../desktop/pdf/editText.cjs");
const { parseContent } = require("../desktop/pdf/contentStream.cjs");

const near = (actual, expected, label, tolerance = 0.6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);

/** 글자를 지운 뒤 다시 읽는다 */
const eraseAndRead = async (bytes, pageIndex, rects) => {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const { x, y, width, height } = page.getCropBox();
  const result = eraseGlyphs(page, rects, [x, y, x + width, y + height]);
  return { result, pages: await readPdf(await doc.save()) };
};

test("내용 스트림 낱말 나누기: 문자열 이스케이프·16진·배열·인라인 그림", () => {
  const source = Buffer.from("BT /F1 12 Tf (a\\(b\\)\\101) Tj [<0041> -20 (x)] TJ ET\nBI /W 1 /H 1 ID \x00\x45\x49\x01 EI Q");
  const ops = parseContent(source);
  assert.deepEqual(ops.map((op) => op.op), ["BT", "Tf", "Tj", "TJ", "ET", "BI", "Q"]);
  assert.equal(Buffer.from(ops[2].operands[0].bytes).toString("latin1"), "a(b)A");
  assert.deepEqual([...ops[3].operands[0][0].bytes], [0, 0x41]);
  assert.equal(ops[3].operands[0][1], -20);
});

test("표준 글꼴: 앞 낱말을 지워도 뒤 글자는 제자리에 있다", async () => {
  const source = await makePdf({ sizes: [[600, 400]] });
  const centerOfOne = async (bytes) => {
    const glyphs = scanPage((await PDFDocument.load(bytes)).getPage(0)).glyphs;
    return glyphs.at(-1).center;
  };
  const before = await centerOfOne(source);
  // "Page 1"은 (20, 40)에 18pt. "Page"만 감싼다
  const doc = await PDFDocument.load(source);
  const result = eraseGlyphs(doc.getPage(0), [{ x: 18, y: 22, w: 40, h: 22 }], [0, 0, 600, 400]);
  assert.equal(result.removed, 4);
  const saved = await doc.save();
  const texts = (await readPdf(saved))[0].texts;
  assert.ok(!texts.some((t) => t.str.includes("Page")), JSON.stringify(texts));
  assert.ok(texts.some((t) => t.str.includes("1")));
  const after = await centerOfOne(saved);
  near(after[0], before[0], "1의 x", 0.001);
  near(after[1], before[1], "1의 y", 0.001);
});

test("한글(Identity-H) 글자를 지우고 색·크기를 읽는다", async () => {
  const text = "가나다 라마바";
  const item = { id: "t", type: "text", text, font: "noto", size: 20, color: "#112233", cx: 150, cy: 100, nw: 200, nh: 26, rot: 0, lines: [{ text, x: 0, y: 20 }] };
  const source = await buildPdf({ sources: new Map(), pages: [{ src: null, rotate: 0, view: [0, 0, 400, 300], items: [item] }], keepEditable: false });
  const [page] = await readPdf(source);
  const start = page.texts.find((t) => t.str.includes("가")).x;
  const doc = await PDFDocument.load(source);
  // "라마바"는 가운데가 대략 x 119·137·156, 글자 가운데 y는 99
  const rect = { x: start + 62, y: 88, w: 140, h: 24 };
  const info = inspectRegion(doc.getPage(0), rect, [0, 0, 400, 300]);
  assert.equal(info.editable, true);
  assert.equal(info.color, "#112233");
  near(info.size, 20, "크기", 0.01);
  const { result, pages } = await eraseAndRead(source, 0, [rect]);
  assert.equal(result.removed, 3);
  const joined = pages[0].texts.map((t) => t.str).join("");
  assert.ok(joined.includes("가나다") && !/[라마바]/.test(joined), joined);
  near(pages[0].texts.find((t) => t.str.includes("가")).x, start, "가의 자리");
});

test("글자를 고쳐 저장하고 다시 열면 원래 글자와 고친 내용이 되살아난다", async () => {
  const { restoreEdits } = require("../desktop/pdf/restoreEdits.cjs");
  const source = new Uint8Array(fs.readFileSync(new URL("./fixtures/plan-ko.pdf", import.meta.url)));
  const [page] = await readPdf(source);
  const target = page.texts.find((t) => t.str.includes("파이썬"));
  const erase = [{ id: "e1", rect: { x: target.x - 2, y: target.y - 12, w: 70, h: 16 } }];
  const text = { id: "t", type: "text", text: "자바스크립트", font: "noto", size: 10, color: "#000000", cx: target.x + 30, cy: target.y - 4, nw: 60, nh: 13, rot: 0, lines: [{ text: "자바스크립트", x: 0, y: 10 }] };
  const view = [0, 0, page.width, page.height];
  const pages = [{ src: "a", index: 0, rotate: 0, view, items: [text], erase }, { src: "a", index: 1, rotate: 0, view }];
  const saved = await buildPdf({ sources: new Map([["a", source]]), primary: "a", pages });
  const out = (await readPdf(saved))[0].texts.map((t) => t.str).join("|");
  assert.ok(!out.includes("파이썬") && out.includes("자바스크립트"), out);

  const restored = await restoreEdits(saved);
  assert.deepEqual(restored.pages[0].erase, erase);
  const clean = (await readPdf(restored.bytes))[0].texts.map((t) => t.str).join("|");
  assert.ok(clean.includes("파이썬") && !clean.includes("자바스크립트"), clean);

  const again = await buildPdf({ sources: new Map([["a", restored.bytes]]), primary: "a", pages });
  const reread = (await readPdf(again))[0].texts.map((t) => t.str).join("|");
  assert.ok(!reread.includes("파이썬") && reread.split("자바스크립트").length === 2, reread);
  assert.ok(Math.abs(again.length - saved.length) < 3000, `${saved.length} → ${again.length}`);
});

test("Chromium이 만든 한글 PDF: 표 칸의 글자만 지운다", async () => {
  const source = new Uint8Array(fs.readFileSync(new URL("./fixtures/plan-ko.pdf", import.meta.url)));
  const [page] = await readPdf(source);
  const target = page.texts.find((t) => t.str.includes("파이썬"));
  const neighbors = page.texts.filter((t) => ["1단계", "1~2주"].some((s) => t.str.includes(s)));
  assert.ok(target && neighbors.length === 2);
  const { result, pages } = await eraseAndRead(source, 0, [{ x: target.x - 2, y: target.y - 12, w: 70, h: 16 }]);
  assert.ok(result.removed >= 5, `지운 글자 ${result?.removed}`);
  const after = pages[0].texts;
  assert.ok(!after.some((t) => t.str.includes("파이썬")));
  for (const neighbor of neighbors) {
    const same = after.find((t) => t.str === neighbor.str);
    assert.ok(same, neighbor.str);
    near(same.x, neighbor.x, neighbor.str);
    near(same.y, neighbor.y, neighbor.str);
  }
  // 다른 줄의 글은 그대로
  assert.ok(after.some((t) => t.str.includes("데이터 분석")));
});

test("글꼴 이름과 굵기를 읽고, 앱에 없는 글꼴은 비슷한 글꼴로 고른다", async () => {
  const { fontForPdf } = await import("../desktop/renderer/lib/fontList.js");
  const source = new Uint8Array(fs.readFileSync(new URL("./fixtures/plan-ko.pdf", import.meta.url)));
  const [page] = await readPdf(source);
  const target = page.texts.find((t) => t.str.includes("파이썬"));
  const doc = await PDFDocument.load(source);
  const info = inspectRegion(doc.getPage(0), { x: target.x - 2, y: target.y - 12, w: 70, h: 16 }, page.view);
  assert.equal(info.font, "MalgunGothic");
  assert.equal(info.weight, 400);
  assert.deepEqual(fontForPdf(info.font, info.serif), { key: "noto", exact: false });
  assert.deepEqual(fontForPdf("PretendardVariable-ExtraBold"), { key: "pretendard", exact: true });
  assert.deepEqual(fontForPdf("NotoSansKR-Bold"), { key: "noto", exact: true });
  assert.deepEqual(fontForPdf("HYMyeongJo", true), { key: "maru", exact: false });
  assert.deepEqual(fontForPdf("NanumMyeongjoBold", true), { key: "myeongjo", exact: true });
  assert.deepEqual(fontForPdf("NanumSquareNeo-cBd"), { key: "squareneo", exact: true });
  assert.deepEqual(fontForPdf("Paperlogy-7Bold"), { key: "paperlogy", exact: true });
  assert.deepEqual(fontForPdf("Nanum Pen"), { key: "pen", exact: true });
  assert.deepEqual(fontForPdf("D2Coding"), { key: "d2coding", exact: true });
  assert.deepEqual(fontForPdf(""), { key: "noto", exact: false });
});

test("그림 떼어 내기: 고른 자리의 그림만 지우고 글자와 다른 그림은 그대로 둔다", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 400]);
  const image = await doc.embedPng(png);
  page.drawImage(image, { x: 100, y: 100, width: 50, height: 40 });
  page.drawImage(image, { x: 300, y: 200, width: 80, height: 60 });
  page.drawText("Hello", { x: 100, y: 300, size: 18 });
  const source = await doc.save();

  const before = scanPage((await PDFDocument.load(source)).getPage(0));
  assert.equal(before.images.length, 2);
  assert.deepEqual(before.images[0].box, [100, 100, 150, 140]);

  // 기본 틀(왼쪽 위 0)로 첫 그림 자리. 글자 상자가 아니라 그림이라고 적는다
  const { result, pages } = await eraseAndRead(source, 0, [{ x: 100, y: 260, w: 50, h: 40, image: true }]);
  assert.equal(result.removed, 1);
  assert.ok(pages[0].texts.some((t) => t.str.includes("Hello")));

  const edited = await PDFDocument.load(await (async () => {
    const copy = await PDFDocument.load(source);
    eraseGlyphs(copy.getPage(0), [{ x: 100, y: 260, w: 50, h: 40, image: true }], [0, 0, 600, 400]);
    return copy.save();
  })());
  const after = scanPage(edited.getPage(0));
  assert.equal(after.images.length, 1);
  assert.deepEqual(after.images[0].box, [300, 200, 380, 260]);
  assert.equal(after.glyphs.length, 5);
});

test("그림 떼어 내기: 자리가 조금만 겹치는 그림은 지우지 않는다", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 400]);
  page.drawImage(await doc.embedPng(png), { x: 100, y: 100, width: 50, height: 40 });
  const result = eraseGlyphs(page, [{ x: 120, y: 260, w: 50, h: 40, image: true }], [0, 0, 600, 400]);
  assert.equal(result, null);
});
