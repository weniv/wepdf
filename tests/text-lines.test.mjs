import test from "node:test";
import assert from "node:assert/strict";
import { lineBoxAt } from "../desktop/renderer/lib/textLines.js";

// pageText와 같은 모양: y = 기준선 - ascent × 크기, h = 크기
const run = (x, baseline, w, size = 11, ascent = 1.09) => ({ str: "가", x, y: baseline - ascent * size, w, h: size, size, baseline, vertical: false });

test("줄 찾기: ascent가 1보다 큰 한글 글꼴도 글자 아랫부분을 누르면 그 줄이다", () => {
  const runs = [run(50, 100, 200)];
  // 글자 아랫부분(기준선 바로 위)과 기준선 아래 받침 자리. 예전에는 조각 상자가 위로 밀려 놓쳤다
  assert.ok(lineBoxAt(runs, [120, 99.5]));
  assert.ok(lineBoxAt(runs, [120, 101.5]));
  // 줄 끝 바로 옆
  assert.ok(lineBoxAt(runs, [252, 96]));
});

test("줄 찾기: 줄 사이를 누르면 가까운 줄, 멀리 떨어진 곳은 없다", () => {
  const first = run(50, 100, 200);
  const second = run(50, 114, 200);
  const runs = [first, second];
  const near = (line, target) => Math.abs(line.y - target.y) < 0.01;
  assert.ok(near(lineBoxAt(runs, [120, 103]), first));
  assert.ok(near(lineBoxAt(runs, [120, 108]), second));
  assert.equal(lineBoxAt(runs, [120, 140]), null);
  assert.equal(lineBoxAt(runs, [300, 100]), null);
});
