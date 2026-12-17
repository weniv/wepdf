// pdf.js 글자 조각(pageText)으로 "한 줄"을 찾는다. 원래 글자 고치기에서 누른 곳의 줄을 고를 때 쓴다.
// 기준선이 같고(글자 크기의 0.35배 안) 사이가 글자 크기의 1.2배보다 가까운 조각을 한 줄로 본다 (표 칸이 다르면 다른 줄).

const sameLine = (a, b) => Math.abs(a.baseline - b.baseline) < Math.max(a.size, b.size) * 0.35;

/**
 * 누를 수 있는 띠: 기준선에서 글자 크기만큼 위(0.95배)와 아래(0.25배)에 여유(0.25배)를 둔다.
 * pdf.js가 주는 조각 상자(y = 기준선 - ascent × 크기)는 ascent가 1보다 큰 글꼴(한글 글꼴 대부분)에서 위로 밀려,
 * 글자 아랫부분이나 줄 바로 옆을 누르면 줄을 놓치고 빈 곳으로 여겼다.
 */
const hitBand = (run) => {
  const pad = run.size * 0.25;
  const baseline = run.baseline ?? run.y + run.h * 0.8;
  return { x0: run.x - pad, x1: run.x + run.w + pad, y0: baseline - run.size * 0.95 - pad, y1: baseline + run.size * 0.25 + pad, cy: baseline - run.size * 0.35, baseline };
};

/** 점이 든 띠의 조각. 띠가 겹치면(줄 사이) 글자 가운데에 가까운 것 */
const runAt = (runs, px, py) => {
  let best = null;
  let bestDistance = Infinity;
  for (const run of runs) {
    const band = hitBand(run);
    if (px < band.x0 || px > band.x1 || py < band.y0 || py > band.y1) continue;
    const dx = px < run.x ? run.x - px : px > run.x + run.w ? px - run.x - run.w : 0;
    const distance = Math.hypot(dx, py - band.cy);
    if (distance < bestDistance) {
      best = run;
      bestDistance = distance;
    }
  }
  return best;
};

/**
 * @param {Array<{ x, y, w, h, size, baseline, vertical }>} runs 기본 틀 pt
 * @param {[number, number]} point 기본 틀 pt
 * @returns {{ x, y, w, h } | null} 줄을 감싸는 상자
 */
export const lineBoxAt = (runs, [px, py]) => {
  const horizontal = runs.filter((run) => !run.vertical && run.w > 0);
  const hit = runAt(horizontal, px, py);
  if (!hit) return null;
  const line = horizontal.filter((run) => sameLine(run, hit)).sort((a, b) => a.x - b.x);
  let start = line.indexOf(hit);
  let end = start;
  const gap = hit.size * 1.2;
  while (start > 0 && line[start].x - (line[start - 1].x + line[start - 1].w) < gap) start -= 1;
  while (end < line.length - 1 && line[end + 1].x - (line[end].x + line[end].w) < gap) end += 1;
  const parts = line.slice(start, end + 1);
  const x0 = Math.min(...parts.map((run) => run.x));
  const x1 = Math.max(...parts.map((run) => run.x + run.w));
  const y0 = Math.min(...parts.map((run) => run.y));
  const y1 = Math.max(...parts.map((run) => run.y + run.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};
