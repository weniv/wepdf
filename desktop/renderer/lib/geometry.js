// 쪽과 덧붙인 것의 좌표 계산 (단위는 모두 pt)
//
// 기본 틀: 돌리지 않은 쪽. 보이는 영역(view)의 왼쪽 위가 (0, 0)이고 오른쪽·아래로 커진다. 크기는 W × H.
// 화면 틀: 쪽을 시계 방향으로 R(0·90·180·270)만큼 돌려 보이는 모양. R이 90·270이면 크기가 H × W다.
// 덧붙인 것은 기본 틀에서 가운데(cx, cy)와 자기 크기(nw, nh), 만들 때의 각도 rot으로 적는다.
// rot과 같은 각도로 볼 때 똑바로 보이고, 쪽을 더 돌리면 쪽 내용과 함께 돈다 (저장: desktop/pdf/buildPdf.cjs).

export const normalizeAngle = (angle) => ((Math.round(angle / 90) * 90) % 360 + 360) % 360;

/** 쪽이 화면에 보이는 각도: PDF의 /Rotate + 사용자가 돌린 각도 */
export const totalRotation = (page) => normalizeAngle((page.base.pdfRotate || 0) + (page.rotate || 0));

/** 화면 틀의 크기 */
export const displaySize = (page) => {
  const { w, h } = page.base;
  return totalRotation(page) % 180 ? { width: h, height: w } : { width: w, height: h };
};

/** 기본 틀의 점 → 화면 틀의 점 */
export const toDisplay = (R, W, H, bx, by) => {
  switch (R) {
    case 90:
      return [H - by, bx];
    case 180:
      return [W - bx, H - by];
    case 270:
      return [by, W - bx];
    default:
      return [bx, by];
  }
};

/** 화면 틀의 점 → 기본 틀의 점 */
export const toBase = (R, W, H, dx, dy) => {
  switch (R) {
    case 90:
      return [dy, H - dx];
    case 180:
      return [W - dx, H - dy];
    case 270:
      return [W - dy, dx];
    default:
      return [dx, dy];
  }
};

/** 화면 틀 상자 → 기본 틀 상자 */
export const baseBoxOf = (page, box) => {
  const R = totalRotation(page);
  const [ax, ay] = toBase(R, page.base.w, page.base.h, box.x, box.y);
  const [bx, by] = toBase(R, page.base.w, page.base.h, box.x + box.w, box.y + box.h);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by) };
};
/** 기본 틀 상자 → 화면 틀 상자 */
export const displayBoxOf = (page, box) => {
  const R = totalRotation(page);
  const [ax, ay] = toDisplay(R, page.base.w, page.base.h, box.x, box.y);
  const [bx, by] = toDisplay(R, page.base.w, page.base.h, box.x + box.w, box.y + box.h);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by) };
};

/**
 * 덧붙인 것이 화면 틀에서 차지하는 상자. turn은 내용이 화면에서 돌아가 보이는 각도(시계 방향)다.
 * @returns {{ x: number, y: number, w: number, h: number, turn: number }}
 */
export const itemBox = (item, page) => {
  const R = totalRotation(page);
  const [cx, cy] = toDisplay(R, page.base.w, page.base.h, item.cx, item.cy);
  const turn = normalizeAngle(R - (item.rot || 0));
  const [w, h] = turn % 180 ? [item.nh, item.nw] : [item.nw, item.nh];
  return { x: cx - w / 2, y: cy - h / 2, w, h, turn };
};

/** 화면 틀의 상자(x, y, w, h)에 맞게 덧붙인 것의 자리·크기를 고친 값 (내용 각도는 그대로) */
export const placeItem = (item, page, box) => {
  const R = totalRotation(page);
  const turn = normalizeAngle(R - (item.rot || 0));
  const [nw, nh] = turn % 180 ? [box.h, box.w] : [box.w, box.h];
  const [cx, cy] = toBase(R, page.base.w, page.base.h, box.x + box.w / 2, box.y + box.h / 2);
  return { cx, cy, nw, nh };
};

/** 지금 보이는 각도로 화면 상자에 새로 놓는 것의 자리 (똑바로 보인다) */
export const newItemPlace = (page, box) => {
  const R = totalRotation(page);
  const [cx, cy] = toBase(R, page.base.w, page.base.h, box.x + box.w / 2, box.y + box.h / 2);
  return { cx, cy, nw: box.w, nh: box.h, rot: R };
};

/** 화면 틀의 점(내용 기준, turn만큼 돌아간 상자 안) → 덧붙인 것의 자기 좌표 (왼쪽 위 0) */
export const toItemLocal = (box, turn, px, py) => {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const [w, h] = turn % 180 ? [box.h, box.w] : [box.w, box.h];
  const dx = px - cx;
  const dy = py - cy;
  // 화면에서 시계 방향 turn만큼 돌아간 것을 되돌린다
  const rad = (-turn * Math.PI) / 180;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
  return [lx + w / 2, ly + h / 2];
};

/** 두 상자가 겹치는지 */
export const intersects = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 상자를 쪽 안으로 옮긴다 (크기가 쪽보다 크면 왼쪽 위에 맞춘다) */
export const clampBox = (box, size) => ({
  ...box,
  x: Math.min(Math.max(box.x, 0), Math.max(0, size.width - box.w)),
  y: Math.min(Math.max(box.y, 0), Math.max(0, size.height - box.h)),
});

/** 끌어 그린 두 점으로 상자를 만든다 */
export const boxFromPoints = (a, b) => ({
  x: Math.min(a[0], b[0]),
  y: Math.min(a[1], b[1]),
  w: Math.abs(a[0] - b[0]),
  h: Math.abs(a[1] - b[1]),
});
