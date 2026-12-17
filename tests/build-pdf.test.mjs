import test from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { buildPdf, restoreEdits, makePdf, makePng, readPdf } from "./helpers.mjs";

const view = (w, h) => [0, 0, w, h];
const textItem = (overrides = {}) => ({
  id: "t1",
  type: "text",
  cx: 100,
  cy: 100,
  nw: 80,
  nh: 24,
  rot: 0,
  font: "noto",
  bold: false,
  size: 20,
  color: "#112233",
  text: "도장 (인)",
  lines: [{ text: "도장 (인)", x: 0, y: 18 }],
  ...overrides,
});
const near = (actual, expected, label, tolerance = 0.6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);

test("쪽 순서 바꾸기·지우기·복제·돌리기", async () => {
  const source = await makePdf({ sizes: [[600, 400], [600, 400], [600, 400]] });
  const sources = new Map([["a", source]]);
  const pages = [
    { src: "a", index: 2, rotate: 90, view: view(600, 400) },
    { src: "a", index: 0, rotate: 0, view: view(600, 400) },
    { src: "a", index: 0, rotate: 180, view: view(600, 400) },
  ];
  const out = await readPdf(await buildPdf({ sources, primary: "a", pages }));
  assert.deepEqual(out.map((page) => page.texts.map((t) => t.str).join("")), ["Page 3", "Page 1", "Page 1"]);
  assert.deepEqual(out.map((page) => page.rotate), [90, 0, 180]);
});

test("다른 PDF의 쪽과 빈 쪽을 끼워 넣는다", async () => {
  const sources = new Map([
    ["a", await makePdf({ sizes: [[600, 400]] })],
    ["b", await makePdf({ sizes: [[300, 500], [300, 500]], label: "Other" })],
  ]);
  const pages = [
    { src: "a", index: 0, rotate: 0, view: view(600, 400) },
    { src: "b", index: 1, rotate: 0, view: view(300, 500) },
    { src: null, rotate: 0, view: view(595, 842) },
  ];
  const out = await readPdf(await buildPdf({ sources, primary: "a", pages }));
  assert.deepEqual(out.map((page) => page.texts.map((t) => t.str).join("")), ["Page 1", "Other 2", ""]);
  assert.deepEqual(out[2].view, [0, 0, 595, 842]);
  assert.deepEqual(out[1].view, [0, 0, 300, 500]);
});

test("원본 없이 새 PDF를 만든다 (그림으로 만든 PDF)", async () => {
  const png = makePng(20, 10);
  const pages = [
    {
      src: null,
      rotate: 0,
      view: view(200, 100),
      items: [{ id: "i", type: "image", image: "img1", cx: 100, cy: 50, nw: 200, nh: 100, rot: 0 }],
    },
  ];
  const bytes = await buildPdf({ sources: new Map(), primary: null, pages, images: { img1: png }, title: "그림" });
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 1);
  assert.equal(doc.getTitle(), "그림");
});

test("글 상자는 한글로 들어가고 돌린 쪽에서도 똑바로 보인다", async () => {
  const sources = new Map([["a", await makePdf({ sizes: [[600, 400]] })]]);
  // 쪽을 시계 방향 90° 돌려 본 화면(너비 400, 높이 600)의 (100, 50)에 가운데를 둔 글 상자
  // 기본 틀: bx = dy = 50, by = H - dx = 400 - 100 = 300
  const item = textItem({ cx: 50, cy: 300, rot: 90 });
  const pages = [{ src: "a", index: 0, rotate: 90, view: view(600, 400), items: [item] }];
  const [page] = await readPdf(await buildPdf({ sources, primary: "a", pages }));
  const stamp = page.texts.find((t) => t.str.includes("도장"));
  assert.ok(stamp, "글 상자 글자를 읽을 수 있다");
  assert.equal(stamp.str, "도장 (인)");
  // 화면에서 글줄 시작(왼쪽 아래 기준선) = (100 - 40, 50 - 12 + 18)
  near(stamp.x, 60, "x");
  near(stamp.y, 56, "y");
  assert.ok(stamp.dir[0] > 0 && Math.abs(stamp.dir[1]) < 0.01, "가로로 똑바로");
});

test("보이는 영역(view)이 0에서 시작하지 않는 쪽", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 400]);
  page.setCropBox(100, 50, 400, 300);
  const sources = new Map([["a", await doc.save()]]);
  const item = textItem({ cx: 40 + 40, cy: 30 + 12 });
  const pages = [{ src: "a", index: 0, rotate: 0, view: [100, 50, 500, 350], items: [item] }];
  const [out] = await readPdf(await buildPdf({ sources, primary: "a", pages }));
  const text = out.texts.find((t) => t.str.includes("도장"));
  near(text.x, 40, "x");
  near(text.y, 30 + 18, "y");
});

test("저장한 PDF를 다시 열면 덧붙인 것을 되살리고 쪽에서는 걷어 낸다", async () => {
  const sources = new Map([["a", await makePdf({ sizes: [[600, 400], [600, 400]] })]]);
  const png = makePng(8, 8);
  const items = [
    textItem(),
    { id: "s", type: "image", image: "stamp1", cx: 300, cy: 200, nw: 60, nh: 60, rot: 0, opacity: 0.9 },
    { id: "r", type: "rect", cx: 50, cy: 50, nw: 40, nh: 20, rot: 0, fill: "#ffff00", opacity: 0.4, blend: "multiply" },
    { id: "c", type: "rect", cx: 80, cy: 80, nw: 40, nh: 20, rot: 0, fill: "#ffffff" },
    { id: "e", type: "ellipse", cx: 80, cy: 80, nw: 40, nh: 20, rot: 0, stroke: "#ff0000", width: 2 },
    { id: "k", type: "ink", cx: 200, cy: 300, nw: 40, nh: 40, rot: 0, color: "#0000ff", width: 2, strokes: [[[0, 0], [20, 30], [40, 40]]] },
    { id: "l", type: "line", cx: 200, cy: 100, nw: 40, nh: 10, rot: 0, color: "#000000", width: 1.5, arrow: true, points: [[0, 0], [40, 10]] },
  ];
  const pages = [
    { src: "a", index: 0, rotate: 0, view: view(600, 400), items },
    { src: "a", index: 1, rotate: 0, view: view(600, 400) },
  ];
  const saved = await buildPdf({ sources, primary: "a", pages, images: { stamp1: png } });
  const restored = await restoreEdits(saved);
  assert.ok(restored);
  assert.equal(restored.pages.length, 1);
  assert.equal(restored.pages[0].index, 0);
  assert.deepEqual(restored.pages[0].items, items);
  assert.deepEqual([...restored.images.stamp1], [...png]);
  const clean = await readPdf(restored.bytes);
  assert.deepEqual(clean[0].texts.map((t) => t.str).join(""), "Page 1");

  // 되살린 것으로 다시 저장해도 글이 두 번 들어가지 않는다
  const again = await buildPdf({ sources: new Map([["a", restored.bytes]]), primary: "a", pages, images: restored.images });
  const reread = await readPdf(again);
  assert.equal(reread[0].texts.filter((t) => t.str.includes("도장")).length, 1);
  // 여러 번 열고 저장해도 앞서 넣은 글꼴·그림이 쌓이지 않는다
  let bytes = again;
  for (let i = 0; i < 3; i += 1) {
    const round = await restoreEdits(bytes);
    bytes = await buildPdf({ sources: new Map([["a", round.bytes]]), primary: "a", pages, images: round.images });
  }
  assert.ok(Math.abs(bytes.length - again.length) < 2000, `${again.length} → ${bytes.length}`);
});

test("다시 열고 저장하기를 되풀이해도 쪽 내용 스트림이 늘지 않는다", async () => {
  const { PDFName, PDFArray } = await import("pdf-lib");
  const pages = [{ src: "a", index: 0, rotate: 0, view: view(600, 400), items: [textItem()] }];
  let bytes = await buildPdf({ sources: new Map([["a", await makePdf()]]), primary: "a", pages });
  const count = async (data) => (await PDFDocument.load(data)).getPage(0).node.lookup(PDFName.of("Contents"), PDFArray).size();
  const first = await count(bytes);
  for (let i = 0; i < 3; i += 1) {
    const round = await restoreEdits(bytes);
    bytes = await buildPdf({ sources: new Map([["a", round.bytes]]), primary: "a", pages, images: round.images });
  }
  assert.equal(await count(bytes), first);
});

test("쪽 크기·자원을 위 노드에서 물려받는 PDF도 순서를 바꾸면 그대로 남는다", async () => {
  const { PDFName, PDFPageTree } = await import("pdf-lib");
  const doc = await PDFDocument.load(await makePdf({ sizes: [[600, 400], [600, 400]] }));
  const { context } = doc;
  const rootRef = doc.catalog.get(PDFName.of("Pages"));
  const root = doc.catalog.Pages();
  // 쪽들을 중간 /Pages 노드 아래로 옮기고, MediaBox·Resources를 그 중간 노드로 올린다
  const middle = PDFPageTree.withContext(context, rootRef);
  const middleRef = context.register(middle);
  middle.set(PDFName.of("Kids"), root.Kids());
  middle.set(PDFName.of("Count"), root.get(PDFName.of("Count")));
  const [first] = doc.getPages();
  for (const key of ["MediaBox", "Resources"]) middle.set(PDFName.of(key), first.node.get(PDFName.of(key)));
  for (const page of doc.getPages()) {
    page.node.set(PDFName.of("Parent"), middleRef);
    page.node.delete(PDFName.of("MediaBox"));
    page.node.delete(PDFName.of("Resources"));
  }
  root.set(PDFName.of("Kids"), context.obj([middleRef]));
  const source = await doc.save({ useObjectStreams: false });
  assert.deepEqual((await readPdf(source)).map((page) => page.texts.length), [1, 1], "만든 시험 PDF는 제대로 읽힌다");
  const out = await readPdf(
    await buildPdf({
      sources: new Map([["a", source]]),
      primary: "a",
      pages: [
        { src: "a", index: 1, rotate: 0, view: view(600, 400) },
        { src: "a", index: 0, rotate: 0, view: view(600, 400) },
      ],
    })
  );
  assert.deepEqual(out.map((page) => page.view), [view(600, 400), view(600, 400)]);
  assert.deepEqual(out.map((page) => page.texts.map((t) => t.str).join("")), ["Page 2", "Page 1"]);
});

test("고칠 수 없게(keepEditable=false) 저장하면 되살릴 것이 없다", async () => {
  const sources = new Map([["a", await makePdf()]]);
  const pages = [{ src: "a", index: 0, rotate: 0, view: view(600, 400), items: [textItem()] }];
  const saved = await buildPdf({ sources, primary: "a", pages, keepEditable: false });
  assert.equal(await restoreEdits(saved), null);
  const [page] = await readPdf(saved);
  assert.ok(page.texts.some((t) => t.str.includes("도장")));
});

test("다른 프로그램이 쪽 내용을 다시 썼으면 되살리지 않는다", async () => {
  const sources = new Map([["a", await makePdf()]]);
  const pages = [{ src: "a", index: 0, rotate: 0, view: view(600, 400), items: [textItem()] }];
  const saved = await buildPdf({ sources, primary: "a", pages });
  const doc = await PDFDocument.load(saved);
  const page = doc.getPage(0);
  // 쪽 내용을 한 스트림으로 합친 것처럼: 내용 목록에서 덧붙인 스트림을 뺀다
  const { PDFName, PDFArray } = await import("pdf-lib");
  const contents = page.node.lookup(PDFName.of("Contents"), PDFArray);
  contents.remove(contents.size() - 1);
  const edited = await doc.save({ useObjectStreams: false });
  assert.equal(await restoreEdits(edited), null);
});

test("쪽을 지우면 그 쪽의 그림도 파일에서 빠진다", async () => {
  // 압축되지 않는 큰 그림 (약 250KB)
  const noise = makePng(256, 256, (x, y) => [(x * 7919 + y * 104729) % 251, (x * 31 + y * 17) % 253, (x ^ y) % 255, 255]);
  const source = await makePdf({ sizes: [[600, 400], [600, 400]], image: { page: 1, bytes: noise } });
  assert.ok(source.length > 150000);
  const pages = [{ src: "a", index: 0, rotate: 0, view: view(600, 400) }];
  const out = await buildPdf({ sources: new Map([["a", source]]), primary: "a", pages });
  assert.ok(out.length < 20000, `파일 크기 ${out.length}`);
});

test("글꼴 네 가지와 굵게가 모두 들어간다", async () => {
  const sources = new Map([["a", await makePdf()]]);
  const items = [
    textItem({ id: "1", font: "noto", bold: true, text: "본고딕", lines: [{ text: "본고딕 굵게", x: 0, y: 18 }] }),
    textItem({ id: "2", font: "maru", cy: 150, lines: [{ text: "마루 부리", x: 0, y: 18 }] }),
    textItem({ id: "3", font: "maru", bold: true, cy: 200, lines: [{ text: "마루 굵게", x: 0, y: 18 }] }),
    textItem({ id: "4", font: "barun", bold: true, cy: 250, lines: [{ text: "나눔바른고딕", x: 0, y: 18 }] }),
    textItem({ id: "5", font: "pretendard", cy: 300, lines: [{ text: "프리텐다드", x: 0, y: 18 }] }),
    textItem({ id: "6", font: "pretendard", bold: true, cy: 350, lines: [{ text: "프리텐다드 굵게", x: 0, y: 18 }] }),
  ];
  const pages = [{ src: "a", index: 0, rotate: 0, view: view(600, 400), items }];
  const [page] = await readPdf(await buildPdf({ sources, primary: "a", pages }));
  const strings = page.texts.map((t) => t.str);
  for (const expected of ["본고딕 굵게", "마루 부리", "마루 굵게", "나눔바른고딕", "프리텐다드", "프리텐다드 굵게"]) assert.ok(strings.includes(expected), expected);
});

test("더한 글꼴(나눔명조·나눔스퀘어 네오·페이퍼로지·나눔손글씨 펜·D2Coding)이 들어가고 다시 열면 같은 글꼴로 되살아난다", async () => {
  const sources = new Map([["a", await makePdf()]]);
  const cases = [
    { id: "myeongjo", font: "myeongjo", text: "나눔명조 보통" },
    { id: "myeongjo-bold", font: "myeongjo", bold: true, text: "나눔명조 굵게" },
    { id: "squareneo", font: "squareneo", text: "나눔스퀘어 네오" },
    { id: "squareneo-bold", font: "squareneo", bold: true, text: "네오 굵게" },
    { id: "paperlogy", font: "paperlogy", text: "페이퍼로지 보통" },
    { id: "paperlogy-bold", font: "paperlogy", bold: true, text: "페이퍼로지 굵게" },
    { id: "pen", font: "pen", text: "나눔손글씨 펜" },
    { id: "d2coding", font: "d2coding", text: "const 코드 = 1;" },
  ];
  const items = cases.map(({ text, ...rest }, i) => textItem({ ...rest, cy: 40 + i * 40, text, lines: [{ text, x: 0, y: 18 }] }));
  const pages = [{ src: "a", index: 0, rotate: 0, view: view(600, 400), items }];
  const bytes = await buildPdf({ sources, primary: "a", pages, keepEditable: true });
  const [page] = await readPdf(bytes);
  const strings = page.texts.map((t) => t.str);
  for (const { text } of cases) assert.ok(strings.includes(text), text);
  // 글꼴 이름(BaseFont)은 객체 스트림 안에 있어 pdf-lib으로 읽는다
  const doc = await PDFDocument.load(bytes);
  const baseFonts = doc.context
    .enumerateIndirectObjects()
    .map(([, object]) => (object instanceof PDFDict ? object.get(PDFName.of("BaseFont")) : null))
    .filter((name) => name instanceof PDFName)
    .map((name) => name.decodeText().replace(/^[A-Z]{6}\+/, ""));
  for (const name of ["NanumMyeongjo-Regular", "NanumMyeongjo-Bold", "NanumSquareNeo-Regular", "NanumSquareNeo-Bold", "Paperlogy-Regular", "Paperlogy-Bold", "NanumPen-Regular", "D2Coding-Regular"]) {
    assert.ok(baseFonts.includes(name), `${name}: ${baseFonts.join(", ")}`);
  }
  const restored = await restoreEdits(bytes);
  for (const { id, font, weight } of cases) {
    const item = restored.pages[0].items.find((entry) => entry.id === id);
    assert.equal(item.font, font, id);
    if (weight) assert.equal(item.weight, weight, id);
  }
});

test("가변 글꼴의 굵기와 자간이 저장되고 다시 열면 되살아난다", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const sources = new Map([["a", await makePdf()]]);
  const line = [{ text: "자간 시험", x: 0, y: 18 }];
  const items = [
    textItem({ id: "plain", font: "pretendard", weight: 800, bold: true, cy: 100, text: "자간 시험", lines: line }),
    textItem({ id: "tight", font: "pretendard", weight: 800, bold: true, tracking: -0.1, cy: 200, text: "자간 시험", lines: line }),
  ];
  const pages = [{ src: "a", index: 0, rotate: 0, view: view(600, 400), items }];
  const bytes = await buildPdf({ sources, primary: "a", pages, keepEditable: true });
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 }).promise;
  const content = await (await doc.getPage(1)).getTextContent();
  // 좁힌 줄은 pdf.js가 띄어쓰기를 빼고 읽는다
  const widths = content.items.filter((item) => item.str.replace(/\s/g, "") === "자간시험").map((item) => item.width);
  await doc.loadingTask.destroy();
  assert.equal(widths.length, 2);
  // 첫 글자부터 끝 글자까지 글자 사이 네 곳 × 자간 -0.1 × 20pt = 8pt 좁아진다 (끝 글자 뒤 자간은 너비에 들지 않는다)
  near(widths[0] - widths[1], 8, "자간으로 줄어든 너비", 0.5);
  const restored = await restoreEdits(bytes);
  const tight = restored.pages[0].items.find((item) => item.id === "tight");
  assert.equal(tight.weight, 800);
  assert.equal(tight.tracking, -0.1);
});

test("고친 쪽이 있어도 객체 스트림으로 묶어 저장하고, 다시 열면 되살린다", async () => {
  // 쪽이 많은 PDF에 글 상자 하나만 넣어도 파일이 1.5배 넘게 커지던 문제 (실제 1844쪽 PDF: 6.6MB → 10.9MB)
  const source = await makePdf({ sizes: Array.from({ length: 60 }, () => [300, 300]) });
  const pages = Array.from({ length: 60 }, (_, index) => ({ src: "a", index, rotate: 0, view: view(300, 300), items: index === 3 ? [textItem()] : [] }));
  const saved = await buildPdf({ sources: new Map([["a", source]]), primary: "a", pages });
  const raw = Buffer.from(saved).toString("latin1");
  assert.ok(raw.includes("/ObjStm"), "객체 스트림");
  assert.ok(raw.includes("/WenotePDF"), "되살릴 표시는 압축하지 않은 곳에서 보인다 (웹판 scanPdf도 이것으로 안다)");
  const restored = await restoreEdits(saved);
  assert.deepEqual(restored.pages.map((page) => page.index), [3]);
  assert.equal(restored.pages[0].items[0].text, "도장 (인)");
  const plain = await buildPdf({ sources: new Map([["a", source]]), primary: "a", pages: pages.map((page) => ({ ...page, items: [] })) });
  assert.ok(saved.length < plain.length + 30000, `${saved.length} vs ${plain.length}`);
});
