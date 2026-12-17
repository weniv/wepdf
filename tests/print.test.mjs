import assert from "node:assert/strict";
import test from "node:test";
import { pageSlices, parsePageRange, printWindow, withTimeout } from "../desktop/renderer/print/pages.js";

test("출력 범위는 전체·구간·개별 쪽을 지원하고 중복 없이 문서 순서를 지킨다", () => {
  assert.deepEqual(parsePageRange("", 4), [0, 1, 2, 3]);
  assert.deepEqual(parsePageRange("5, 1-3, 2", 5), [0, 1, 2, 4]);
  assert.deepEqual(parsePageRange(" 2 - 2 ", 4), [1]);
  for (const value of ["0", "6", "3-1", "1,", "-2", "1.5", "1-99", "글자"]) assert.throws(() => parsePageRange(value, 5));
  assert.throws(() => parsePageRange("", 0));
});

test("행 경계에서 쪽을 나누며 끝에 빈 쪽을 덧붙이지 않는다", () => {
  assert.deepEqual(pageSlices(250, 100, [80, 160, 240, 250]), [{ top: 0, height: 80 }, { top: 80, height: 80 }, { top: 160, height: 90 }]);
  assert.deepEqual(pageSlices(200, 100, [100, 200]), [{ top: 0, height: 100 }, { top: 100, height: 100 }]);
  assert.deepEqual(pageSlices(0, 100), [{ top: 0, height: 0 }]);
});

test("한 쪽보다 큰 병합 행도 내용 누락 없이 연속해서 나눈다", () => {
  const slices = pageSlices(350, 100, [350]);
  assert.equal(slices.length, 4);
  assert.equal(slices.reduce((sum, slice) => sum + slice.height, 0), 350);
  slices.forEach((slice, i) => {
    assert.ok(slice.height > 0 && slice.height <= 100);
    if (i) assert.equal(slice.top, slices[i - 1].top + slices[i - 1].height);
  });
  assert.throws(() => pageSlices(100, 0));
  assert.throws(() => pageSlices(Infinity, 100));
});

test("준비 실패와 시간 초과를 호출자에게 전달한다", async () => {
  assert.equal(await withTimeout(Promise.resolve("완료"), 100, "초과"), "완료");
  await assert.rejects(withTimeout(Promise.reject(new Error("그림 실패")), 100, "초과"), /그림 실패/);
  await assert.rejects(withTimeout(new Promise(() => {}), 10, "준비 시간 초과"), /준비 시간 초과/);
});

test("인쇄 창이 비동기로 열려도 afterprint까지 제목과 출력 화면을 유지한다", async () => {
  const win = new EventTarget(), media = new EventTarget();
  win.document = { title: "원래 제목" };
  win.matchMedia = () => media;
  win.focus = () => {};
  win.print = () => {};
  let completed = false;
  const printing = printWindow(win, "출력 문서").then((value) => { completed = true; return value; });
  await Promise.resolve();
  assert.equal(completed, false);
  assert.equal(win.document.title, "출력 문서");
  win.dispatchEvent(new Event("afterprint"));
  assert.deepEqual(await printing, { success: true });
  assert.equal(win.document.title, "원래 제목");
});

test("인쇄 API가 실패해도 제목을 복구하고 오류를 알린다", async () => {
  const win = new EventTarget(), media = new EventTarget();
  win.document = { title: "원래 제목" };
  win.matchMedia = () => media;
  win.focus = () => {};
  win.print = () => { throw new Error("프린터 연결 실패"); };
  assert.match((await printWindow(win, "출력 문서")).error, /프린터 연결 실패/);
  assert.equal(win.document.title, "원래 제목");
});
