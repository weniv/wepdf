// 웹판 PDF 엔진 (web/client/doc/engine/core.js): 브라우저 Web Worker가 서버 대신 하는 일을 Node에서 같은 코드로 돌려 본다.
// 글꼴은 브라우저처럼 HarfBuzz wasm(desktop/pdf/hbSubset.mjs)으로 줄인다. 데스크톱(subset-font)과 같은 바이트가 나와야 한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";
import { buildPdf, makePdf, makeSignedPdf, readPdf } from "./helpers.mjs";
import * as security from "../desktop/pdf/pdfSecurity.mjs";
import { createHbSubset } from "../desktop/pdf/hbSubset.mjs";
import { createEngine } from "../web/client/doc/engine/core.js";

const require = createRequire(import.meta.url);
const pdfLib = require("pdf-lib");
const fonts = require("../desktop/pdf/fonts.cjs");
const { inspectPdf } = require("../desktop/pdf/openPdf.cjs");
const { inspectRegion, eraseGlyphs } = require("../desktop/pdf/editText.cjs");
const { loadPdf, SAVE_OPTIONS, OBJECTS_PER_TICK } = require("../desktop/pdf/pdfLib.cjs");
const subsetFont = require("subset-font");

const FONT_DIR = new URL("../desktop/fonts/", import.meta.url);
const wasm = () => fs.promises.readFile(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm"));
const browserSubset = createHbSubset(wasm);
const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

// 브라우저와 같은 글꼴 읽기·줄이기 (worker.js는 fetch로 app-fonts/를 읽는다)
fonts.setFontPlatform({
  readFont: async (file) => new Uint8Array(await fs.promises.readFile(new URL(file, FONT_DIR))),
  subset: (bytes, text, options) => browserSubset(bytes, text, options),
});

const engine = createEngine({
  pdfLib,
  security,
  buildPdf: buildPdf,
  inspectPdf,
  inspectRegion,
  eraseGlyphs,
  loadPdf,
  saveOptions: SAVE_OPTIONS,
  objectsPerTick: OBJECTS_PER_TICK,
});

const textItem = (text, cy = 100) => ({ id: `t${cy}`, type: "text", text, font: "noto", size: 16, color: "#000000", cx: 150, cy, nw: 200, nh: 22, rot: 0, lines: [{ text, x: 0, y: 16 }] });

test("브라우저 글꼴 줄이기(hbSubset)가 데스크톱(subset-font)과 같은 바이트를 낸다", async () => {
  const text = "가나다 웹판 ㈜위니브 똠방각하 뷁 ABC 123";
  for (const key of ["noto-regular", "noto-bold", "noto-w800", "maru-regular", "barun-regular", "squareneo-regular", "squareneo-bold", "myeongjo-bold", "paperlogy-bold", "pen-regular", "d2coding-regular"]) {
    const face = fonts.faceOf(key);
    const data = new Uint8Array(await fs.promises.readFile(new URL(face.file, FONT_DIR)));
    const options = { targetFormat: "truetype", dropTables: fonts.SUBSET_DROP_TABLES, ...(face.axes ? { variationAxes: face.axes } : {}) };
    const desktop = new Uint8Array(await subsetFont(Buffer.from(data), text, options));
    const browser = await browserSubset(data, text, options);
    assert.deepEqual(browser, desktop, key);
  }
});

test("엔진: 열기·저장 — 덧붙인 것 되살리기, 한글 글 상자, 쪽 순서", async () => {
  const plain = await makePdf({ sizes: [[300, 200], [300, 200]] });
  const opened = await engine.open({ id: "src1", bytes: plain });
  assert.equal(opened.encrypted, false);
  assert.equal(opened.restored, null);
  assert.equal(opened.bytes, undefined, "바뀐 것이 없으면 바이트를 돌려주지 않는다");
  const { bytes } = await engine.build({
    primary: "src1",
    pages: [
      { src: "src1", index: 1, rotate: 90, view: [0, 0, 300, 200], items: [] },
      { src: "src1", index: 0, rotate: 0, view: [0, 0, 300, 200], items: [textItem("웹판 글 상자")] },
    ],
    keepEditable: true,
  });
  const pages = await readPdf(bytes);
  assert.equal(pages[0].rotate, 90);
  assert.ok(pages[0].texts.some((t) => t.str === "Page 2"));
  assert.ok(pages[1].texts.some((t) => t.str.includes("웹판 글 상자")));
  // 다시 열면 글 상자를 되살리고 걷어 낸 바이트를 준다
  const again = await engine.open({ id: "src2", bytes });
  assert.ok(again.restored?.pages.some((page) => page.items.some((item) => item.text === "웹판 글 상자")));
  assert.ok(again.bytes instanceof Uint8Array);
});

test("엔진: 원래 글자 살피기·지운 쪽 미리 만들기", async () => {
  const source = fixture("plan-ko.pdf");
  await engine.open({ id: "plan", bytes: source });
  const [page] = await readPdf(source);
  const target = page.texts.find((t) => t.str.includes("파이썬"));
  const rect = { x: target.x - 2, y: target.y - 12, w: 70, h: 16 };
  const info = await engine.inspect({ src: "plan", index: 0, rect, view: page.view });
  assert.equal(info.editable, true);
  const preview = await engine.preview({ src: "plan", index: 0, rects: [rect], view: page.view });
  const [shown] = await readPdf(preview.bytes);
  assert.ok(!shown.texts.some((t) => t.str.includes("파이썬")));
});

test("엔진: 보안 설정 PDF는 브라우저에서 푼다 (편집 제한은 열 때, 여는 암호는 넣은 암호로)", async () => {
  const restricted = await engine.open({ id: "r", bytes: fixture("encrypted/aes-256.pdf") });
  assert.equal(restricted.unlocked, true);
  assert.ok(restricted.bytes);
  const locked = fixture("encrypted/aes-256-user.pdf");
  assert.equal((await engine.open({ id: "l", bytes: locked })).encrypted, true);
  await assert.rejects(engine.unlock({ id: "l", bytes: locked, password: "틀림" }), (error) => error.code === "PDF_PASSWORD");
  const unlocked = await engine.unlock({ id: "l", bytes: locked, password: "Wn7-privacy-Qx9" });
  assert.ok(!/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(Buffer.from(unlocked.bytes).toString("latin1")));
  const { bytes } = await engine.build({ primary: "l", pages: [{ src: "l", index: 0, rotate: 0, view: [0, 0, 300, 200], items: [] }] });
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
});

test("엔진: 전자서명을 알아본다 (값이 든 서명 칸·DocMDP는 있음, 빈 서명 칸은 없음)", async () => {
  assert.equal((await engine.open({ id: "s1", bytes: await makeSignedPdf() })).signed, true);
  assert.equal((await engine.open({ id: "s2", bytes: await makeSignedPdf({ signed: false, certified: true }) })).signed, true);
  assert.equal((await engine.open({ id: "s3", bytes: await makeSignedPdf({ signed: false }) })).signed, false);
  assert.equal((await engine.open({ id: "s4", bytes: await makePdf() })).signed, false);
});

test("웹판 화면 코드는 서버 API를 부르지 않는다 (/api 주소, 문서를 보내는 fetch가 없다)", () => {
  const files = ["web/client/doc/bridge.js", "web/client/doc/print.js", "web/client/doc/engine/client.js", "web/client/doc/engine/worker.js", "web/client/doc/engine/core.js", "web/client/host/main.js", "web/client/shared/files.js", "web/client/shared/store.js"];
  for (const file of files) {
    const source = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(source, /["'`]\/?api\//, file);
    assert.doesNotMatch(source, /XMLHttpRequest|sendBeacon|WebSocket|EventSource/, file);
  }
  // 서버에는 문서를 받는 곳이 없다 (GET·HEAD만)
  const server = fs.readFileSync(new URL("../web/server/server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(server, /\/api\/|readBody|req\.on\("data"/);
  assert.match(server, /req\.method !== "GET" && req\.method !== "HEAD"/);
  assert.match(server, /"connect-src 'self' https:\/\/dev\.wenivops\.co\.kr"/);
});

test("엔진: 암호 걸어 저장도 브라우저 안에서 (AES-256)", async () => {
  const pdf = await makePdf({ sizes: [[300, 200]] });
  await engine.open({ id: "lock", bytes: pdf });
  const result = await engine.build({ primary: "lock", pages: [{ src: "lock", index: 0, rotate: 0, view: [0, 0, 300, 200], items: [] }], password: "1234" });
  assert.equal(result.encrypted, true);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  await assert.rejects(pdfjs.getDocument({ data: result.bytes.slice(), verbosity: 0 }).promise, /password/i);
  const js = await pdfjs.getDocument({ data: result.bytes.slice(), password: "1234", verbosity: 0 }).promise;
  assert.equal(js.numPages, 1);
  await js.loadingTask.destroy();
});
