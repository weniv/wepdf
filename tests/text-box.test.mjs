// 글 상자의 줄 간격·폭 고정 줄 바꿈과 여러 동작 한 번에 되돌리기 (손 편집 묶음)
import test from "node:test";
import assert from "node:assert/strict";
import { applyEdit, createPage, docReducer, initialState } from "../desktop/renderer/lib/docState.js";
import { wrapRows } from "../desktop/renderer/lib/textWrap.js";
import { buildPdf, readPdf, restoreEdits } from "./helpers.mjs";

const { layoutText, lineWidth } = await import("../desktop/mcp/textLayout.mjs");
const { wrapText } = await import("../desktop/mcp/pdfTools.mjs");

const style = { font: "noto", size: 10, bold: false };
const text = "제주에서 진행하는 인공지능 교육 프로그램의 운영 계획\n둘째 문단";

test("폭을 정한 글 상자는 그 폭에서 줄을 바꾸고, 상자 너비는 그 폭이다 (AI 연결의 wrapText와 같은 규칙)", () => {
  const layout = layoutText({ ...style, text, width: 90 });
  assert.equal(layout.nw, 90);
  assert.ok(layout.lines.length >= 4, JSON.stringify(layout.lines));
  assert.ok(layout.lines.every((line) => lineWidth(line.text, "noto", false) * 10 <= 90 + 0.01));
  // 화면·AI가 같은 규칙: 줄 나누기 결과가 wrapText와 같다
  assert.deepEqual(
    layout.lines.map((line) => line.text),
    wrapText(text, 90, style).split("\n")
  );
  assert.deepEqual(wrapRows("a b", 1000, (value) => value.length), ["a b"]);
});

test("줄 간격(lineHeight)은 글자 크기의 배수이고, 없으면 예전처럼 1.3배다", () => {
  const plain = layoutText({ ...style, text: "가\n나" });
  const wide = layoutText({ ...style, text: "가\n나", lineHeight: 2 });
  assert.ok(Math.abs(plain.lines[1].y - plain.lines[0].y - 13) < 1e-9);
  assert.equal(wide.lines[1].y - wide.lines[0].y, 20);
  assert.equal(wide.nh, 40);
  // 폭·줄 간격이 없는 옛 글 상자는 가장 긴 줄 너비, Enter로만 나눈다
  const old = layoutText({ ...style, text });
  assert.equal(old.lines.length, 2);
  assert.ok(old.nw > 90);
});

test("줄 간격·폭·돌림을 바꾼 글 상자는 저장한 뒤 다시 열어도 그대로이고, 저장한 PDF의 줄 자리도 같다", async () => {
  const layout = layoutText({ ...style, text, width: 90, lineHeight: 1.8 });
  const item = { id: "t", type: "text", text, ...style, color: "#000000", width: 90, lineHeight: 1.8, lines: layout.lines, cx: 200, cy: 150, nw: layout.nw, nh: layout.nh, rot: 0 };
  const turned = { id: "r", type: "rect", cx: 400, cy: 100, nw: 60, nh: 20, rot: 270, stroke: "#c92a2a", width: 1.5, fill: null };
  const saved = await buildPdf({ sources: new Map(), pages: [{ src: null, rotate: 0, view: [0, 0, 600, 400], items: [item, turned] }] });
  const restored = await restoreEdits(saved);
  assert.deepEqual(restored.pages[0].items, [item, turned]);
  const [page] = await readPdf(saved);
  const ys = page.texts.filter((t) => t.str.trim()).map((t) => t.y);
  assert.equal(ys.length, layout.lines.length);
  for (let i = 1; i < ys.length; i += 1) assert.ok(Math.abs(ys[i] - ys[i - 1] - 18) < 0.01, `줄 간격 ${ys[i] - ys[i - 1]}`);
});

test("batch: 여러 쪽을 고친 동작(찾아 모두 바꾸기)은 실행 취소 한 번으로 모두 되돌린다", () => {
  const base = { w: 600, h: 400, view: [0, 0, 600, 400], pdfRotate: 0 };
  const pages = [createPage({ src: "a", index: 0, base }), createPage({ src: "a", index: 1, base })];
  let state = initialState(pages);
  const item = (id) => ({ id, type: "text", text: id, cx: 10, cy: 10, nw: 5, nh: 5, rot: 0, lines: [] });
  state = docReducer(state, {
    type: "batch",
    actions: [
      { type: "editText", pageKey: pages[0].key, erase: [{ id: "e1", rect: { x: 0, y: 0, w: 5, h: 5 } }], items: [item("a")] },
      { type: "editText", pageKey: pages[1].key, erase: [{ id: "e2", rect: { x: 0, y: 0, w: 5, h: 5 } }], items: [item("b")] },
    ],
  });
  assert.deepEqual(state.pages.map((page) => page.items.length), [1, 1]);
  assert.equal(state.past.length, 1);
  state = docReducer(state, { type: "undo" });
  assert.deepEqual(state.pages.map((page) => page.items.length + page.erase.length), [0, 0]);
  assert.equal(applyEdit(pages, { type: "batch", actions: [] }), pages, "바뀐 것이 없으면 같은 배열");
});

test("moveItems: 다른 쪽으로 옮기면 원래 쪽에서 빠지고 새 쪽에 들어간다 (한 번에)", () => {
  const base = { w: 600, h: 400, view: [0, 0, 600, 400], pdfRotate: 0 };
  const moved = { id: "m", type: "rect", cx: 10, cy: 10, nw: 5, nh: 5, rot: 0 };
  const pages = [createPage({ src: null, base, items: [moved] }), createPage({ src: null, base })];
  let state = initialState(pages);
  state = docReducer(state, { type: "moveItems", from: pages[0].key, to: pages[1].key, items: [{ ...moved, cx: 50 }] });
  assert.deepEqual(state.pages.map((page) => page.items.map((item) => item.cx)), [[], [50]]);
  state = docReducer(state, { type: "undo" });
  assert.deepEqual(state.pages.map((page) => page.items.length), [1, 0]);
});
