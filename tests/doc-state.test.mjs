import test from "node:test";
import assert from "node:assert/strict";
import { applyEdit, createPage, docReducer, initialState, isDirty } from "../desktop/renderer/lib/docState.js";
import { itemBox, newItemPlace, placeItem, toBase, toDisplay, totalRotation, displaySize } from "../desktop/renderer/lib/geometry.js";

const base = { w: 600, h: 400, view: [0, 0, 600, 400], pdfRotate: 0 };
const pages = () => [0, 1, 2].map((index) => createPage({ src: "a", index, base }));
const order = (list) => list.map((page) => page.index);

test("쪽 옮기기", () => {
  const list = pages();
  assert.deepEqual(order(applyEdit(list, { type: "movePages", keys: [list[0].key], to: 3 })), [1, 2, 0]);
  assert.deepEqual(order(applyEdit(list, { type: "movePages", keys: [list[2].key], to: 0 })), [2, 0, 1]);
  assert.deepEqual(order(applyEdit(list, { type: "movePages", keys: [list[0].key, list[2].key], to: 2 })), [1, 0, 2]);
  assert.equal(applyEdit(list, { type: "movePages", keys: [list[1].key], to: 1 }), list);
});

test("쪽을 모두 지울 수는 없다", () => {
  const list = pages();
  assert.equal(applyEdit(list, { type: "removePages", keys: list.map((page) => page.key) }), list);
  assert.deepEqual(order(applyEdit(list, { type: "removePages", keys: [list[1].key] })), [0, 2]);
});

test("복제한 쪽과 덧붙인 것은 새 id를 받는다", () => {
  const list = pages();
  list[0] = { ...list[0], items: [{ id: "x", type: "rect" }] };
  const next = applyEdit(list, { type: "duplicatePages", keys: [list[0].key] });
  assert.equal(next.length, 4);
  assert.notEqual(next[1].key, next[0].key);
  assert.notEqual(next[1].items[0].id, "x");
});

test("실행 취소·다시 실행, 글자 치기는 한 번에 되돌린다", () => {
  const list = pages();
  const key = list[0].key;
  let state = initialState(list);
  state = docReducer(state, { type: "addItems", pageKey: key, items: [{ id: "t", type: "text", text: "" }] });
  state = docReducer(state, { type: "updateItems", pageKey: key, changes: { t: { text: "가" } }, merge: "type:t" });
  state = docReducer(state, { type: "updateItems", pageKey: key, changes: { t: { text: "가나" } }, merge: "type:t" });
  assert.equal(state.past.length, 2);
  assert.ok(isDirty(state));
  state = docReducer(state, { type: "undo" });
  assert.equal(state.pages[0].items[0].text, "");
  state = docReducer(state, { type: "undo" });
  assert.equal(state.pages[0].items.length, 0);
  assert.ok(!isDirty(state), "처음으로 되돌리면 고친 것이 없다");
  state = docReducer(state, { type: "redo" });
  state = docReducer(state, { type: "redo" });
  assert.equal(state.pages[0].items[0].text, "가나");
});

test("화면 틀과 기본 틀을 오간다", () => {
  for (const R of [0, 90, 180, 270]) {
    const [dx, dy] = toDisplay(R, 600, 400, 123, 45);
    assert.deepEqual(toBase(R, 600, 400, dx, dy), [123, 45]);
  }
  assert.deepEqual(toDisplay(90, 600, 400, 0, 0), [400, 0], "왼쪽 위는 돌리면 오른쪽 위");
});

test("돌린 쪽에 놓은 것은 그 각도에서 똑바로, 더 돌리면 함께 돈다", () => {
  const page = { ...createPage({ src: "a", base }), rotate: 90 };
  assert.equal(totalRotation(page), 90);
  assert.deepEqual(displaySize(page), { width: 400, height: 600 });
  const item = { id: "a", ...newItemPlace(page, { x: 10, y: 20, w: 100, h: 30 }) };
  assert.deepEqual(itemBox(item, page), { x: 10, y: 20, w: 100, h: 30, turn: 0 });
  const turned = { ...page, rotate: 180 };
  const box = itemBox(item, turned);
  assert.equal(box.turn, 90);
  assert.equal(box.w, 30);
  assert.equal(box.h, 100);
  // 화면에서 옮기고 크기를 바꾼 것을 되돌려 놓는다
  const placed = { ...item, ...placeItem(item, turned, { ...box, x: box.x + 5, w: 40 }) };
  assert.deepEqual(itemBox(placed, turned), { ...box, x: box.x + 5, w: 40 });
  assert.equal(placed.nh, 40, "화면 가로가 자기 세로");
});

test("양식 칸 값: 쪽과 함께 실행 취소하고, 처음 값으로 돌리면 바꾼 목록에서 빠진다", () => {
  const list = pages();
  let state = initialState(list);
  state = docReducer(state, { type: "setField", name: "성명", value: "홍길동", initial: "" });
  assert.deepEqual(state.forms, { 성명: "홍길동" });
  assert.ok(isDirty(state));
  assert.equal(docReducer(state, { type: "setField", name: "성명", value: "홍길동", initial: "" }), state, "같은 값이면 그대로");
  state = docReducer(state, { type: "addItems", pageKey: list[0].key, items: [{ id: "t", type: "text", text: "" }] });
  state = docReducer(state, { type: "setField", name: "동의", value: true, initial: false });
  state = docReducer(state, { type: "undo" });
  assert.deepEqual(state.forms, { 성명: "홍길동" });
  assert.equal(state.pages[0].items.length, 1);
  state = docReducer(state, { type: "undo" });
  assert.equal(state.pages[0].items.length, 0);
  state = docReducer(state, { type: "undo" });
  assert.deepEqual(state.forms, {});
  assert.ok(!isDirty(state));
  state = docReducer(state, { type: "redo" });
  state = docReducer(state, { type: "markSaved" });
  assert.ok(!isDirty(state));
  state = docReducer(state, { type: "setField", name: "성명", value: "", initial: "" });
  assert.deepEqual(state.forms, {}, "처음 값과 같으면 지운다");
});

test("양식 칸 값: 실행 취소가 아니라 다시 눌러 저장한 값으로 돌려도 고친 것이 없다", () => {
  let state = initialState(pages());
  state = docReducer(state, { type: "setField", name: "동의", value: "Yes", initial: false });
  assert.ok(isDirty(state));
  state = docReducer(state, { type: "setField", name: "동의", value: false, initial: false });
  assert.ok(!isDirty(state));
  state = docReducer(state, { type: "setField", name: "성명", value: "홍길동", initial: "" });
  state = docReducer(state, { type: "markSaved" });
  state = docReducer(state, { type: "setField", name: "성명", value: "김위니", initial: "" });
  state = docReducer(state, { type: "setField", name: "성명", value: "홍길동", initial: "" });
  assert.ok(!isDirty(state), "저장한 값으로 돌아왔다");
});

test("겹친 것의 차례 바꾸기: 맨 앞·맨 뒤·한 칸 앞·한 칸 뒤", () => {
  const list = [createPage({ src: "a", index: 0, base, items: ["a", "b", "c", "d"].map((id) => ({ id, type: "rect" })) })];
  const key = list[0].key;
  const ids = (next) => next[0].items.map((item) => item.id).join("");
  const run = (pagesIn, idsIn, to) => applyEdit(pagesIn, { type: "arrangeItems", pageKey: key, ids: idsIn, to });
  assert.equal(ids(run(list, ["b"], "front")), "acdb");
  assert.equal(ids(run(list, ["c"], "back")), "cabd");
  assert.equal(ids(run(list, ["b"], "forward")), "acbd");
  assert.equal(ids(run(list, ["c"], "backward")), "acbd");
  // 여럿: 고른 것끼리의 차례는 지키며 함께 한 칸
  assert.equal(ids(run(list, ["a", "b"], "forward")), "cabd");
  assert.equal(ids(run(list, ["c", "d"], "backward")), "acdb");
  // 이미 끝이면 그대로(같은 배열이어야 실행 취소 단계가 생기지 않는다)
  assert.equal(run(list, ["d"], "forward"), list);
  assert.equal(run(list, ["a"], "backward"), list);
  assert.equal(run(list, ["d"], "front"), list);
  assert.equal(run(list, ["a"], "back"), list);
});
