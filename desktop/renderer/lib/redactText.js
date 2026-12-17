// 가리기 상자(redact)와 이 앱이 만든 글 상자: 가리기 상자에 조금이라도 걸친 글 상자 줄은 저장하지 않는다.
// 글자 고치기·찾아 바꾸기로 고친 줄도 글 상자라, 그 위를 가리면 원래 글이 글 상자로 저장에 남기 때문이다.
// 저장(desktop/pdf/buildPdf.cjs)과 화면(Overlay·쪽 목록)이 이 파일 하나를 함께 써서 화면과 저장한 PDF가 같다.
// 좌표는 기본 틀(geometry.js): 덧붙인 것은 가운데(cx, cy)·자기 크기(nw, nh)·돌림(rot, 90°의 배수)이다.

const quarter = (rot) => ((Math.round((rot || 0) / 90) % 4) + 4) % 4;
// buildPdf.cjs rotationOf와 같은 cos·sin
const TURNS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

export const isRedact = (item) => item?.type === "rect" && item.redact === true;

/** 덧붙인 것의 자기 틀 점(u: 왼쪽에서, v: 위에서) → 기본 틀 점. 저장할 때 그리는 행렬과 같은 셈이다 */
const toBase = (item, u, v) => {
  const [c, s] = TURNS[quarter(item.rot)];
  const lx = u - (item.nw || 0) / 2;
  const ly = (item.nh || 0) / 2 - v;
  return [item.cx + c * lx - s * ly, item.cy - s * lx - c * ly];
};

/** 자기 틀의 상자 → 기본 틀 상자 { x, y, w, h } */
const boxToBase = (item, u0, v0, u1, v1) => {
  const points = [toBase(item, u0, v0), toBase(item, u1, v0), toBase(item, u0, v1), toBase(item, u1, v1)];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

/** 덧붙인 것이 기본 틀에서 차지하는 상자 */
export const itemBaseBox = (item) => boxToBase(item, 0, 0, item.nw || 0, item.nh || 0);

/** 가리기 상자들의 지울 자리 (editText.cjs eraseGlyphs의 redact 상자) */
export const redactRects = (items = []) => items.filter(isRedact).map((item) => ({ ...itemBaseBox(item), redact: true }));

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * 가리기 상자에 걸친 글 상자 줄을 뺀 덧붙인 것 목록. 줄은 글 상자를 줄 수로 나눈 띠(글 상자 폭 전체)로 넉넉하게 본다.
 * 쌓인 순서에서 가리기 상자보다 아래에 깔린 글 상자만 뺀다. 가리기 상자 위에 나중에 올린 글 상자("비공개" 같은 표시)는
 * 사람이 일부러 얹어 화면에 보이는 것이라 남긴다.
 * 줄을 뺀 글 상자는 남은 줄 자리를 그대로 두려고 뺀 줄을 빈 줄로 남기고 폭 고정(width)을 푼다. 줄이 다 빠지면 글 상자를 뺀다.
 * @returns {{ items: object[], lines: number, boxes: number }} lines: 뺀 줄 수, boxes: 통째로 뺀 글 상자 수
 */
export const redactTextItems = (items = []) => {
  const covers = items.flatMap((item, index) => (isRedact(item) ? [{ index, box: itemBaseBox(item) }] : []));
  if (!covers.length) return { items, lines: 0, boxes: 0 };
  let lines = 0;
  let boxes = 0;
  const out = [];
  for (const [index, item] of items.entries()) {
    const above = covers.filter((cover) => cover.index > index).map((cover) => cover.box);
    if (item.type !== "text" || !item.lines?.length || !above.length) {
      out.push(item);
      continue;
    }
    const count = item.lines.length;
    const band = (item.nh || 0) / count;
    const drop = item.lines.map((line, i) => !!line.text && above.some((cover) => overlaps(boxToBase(item, 0, i * band, item.nw || 0, (i + 1) * band), cover)));
    const dropped = drop.filter(Boolean).length;
    if (!dropped) {
      out.push(item);
      continue;
    }
    lines += dropped;
    const kept = item.lines.map((line, i) => (drop[i] ? { ...line, text: "" } : line));
    if (!kept.some((line) => line.text)) {
      boxes += 1;
      continue;
    }
    const { width: _width, ...rest } = item;
    out.push({ ...rest, text: kept.map((line) => line.text).join("\n"), lines: kept });
  }
  return { items: out, lines, boxes };
};

/**
 * 주석(링크·메모 등)을 가리기로 뺄지: 가리기 상자들이 그 주석 자리의 절반 이상을 덮을 때만 뺀다 (기본 틀 상자).
 * 쪽 크기 링크처럼 조금 걸친 큰 주석은 남기고 저장 뒤 검사가 "걸친 주석이 남았어요"로 알린다. 저장(editText.cjs)과 화면(Overlay)이 함께 쓴다
 */
export const mostlyCovered = (box, covers) => {
  const area = box.w * box.h;
  if (!(area > 0)) return covers.some((cover) => box.x >= cover.x && box.x <= cover.x + cover.w && box.y >= cover.y && box.y <= cover.y + cover.h);
  let covered = 0;
  for (const cover of covers) {
    const w = Math.min(box.x + box.w, cover.x + cover.w) - Math.max(box.x, cover.x);
    const h = Math.min(box.y + box.h, cover.y + cover.h) - Math.max(box.y, cover.y);
    if (w > 0 && h > 0) covered += w * h;
  }
  return covered >= area * 0.5;
};

/**
 * 가리기 상자 위에 일부러 얹은 글 상자("비공개" 같은 표시): 저장 뒤 검사가 이 글을 남은 글로 보지 않게 자리와 글을 넘긴다
 * @returns {Array<{ x, y, w, h, text }>} 기본 틀
 */
export const labelsOverCovers = (items = []) =>
  items.flatMap((item, index) => {
    if (item.type !== "text" || !item.text?.trim()) return [];
    const box = itemBaseBox(item);
    const below = items.slice(0, index).filter(isRedact).map(itemBaseBox);
    return below.some((cover) => overlaps(box, cover)) ? [{ ...box, text: item.text }] : [];
  });

/**
 * 가린 줄이 든 글 상자의 글을 바꾼다 (찾아 바꾸기). positions는 보이는 글(redactTextItems가 돌려준 글 상자, 가린 줄은 빈 줄)에서의 자리다.
 * 가린 줄은 원래 글 그대로 둔다. 가린 줄이 없으면 null (그냥 바꾸면 된다)
 * @returns {string | null} 새 글 (줄마다 Enter로 나뉜다. 부른 쪽은 폭 고정을 풀어 줄 자리가 움직이지 않게 한다)
 */
export const replaceVisibleText = (item, shown, needle, replacement, positions) => {
  if (!shown || shown.text === item.text) return null;
  let out = "";
  let last = 0;
  for (const at of positions) {
    out += shown.text.slice(last, at) + replacement;
    last = at + needle.length;
  }
  out += shown.text.slice(last);
  return out
    .split("\n")
    .map((row, i) => (!shown.lines[i]?.text && item.lines[i]?.text ? item.lines[i].text : row))
    .join("\n");
};
