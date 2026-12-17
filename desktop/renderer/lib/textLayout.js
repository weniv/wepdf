// 글 상자의 글줄 배치. 화면과 저장한 PDF가 같은 자리에 글자를 놓도록 여기서 한 번 재고 그 값을 함께 쓴다.
//
// 글줄은 줄바꿈(Enter)으로 나뉘고, 폭을 정한 글 상자(width)는 그 폭에서도 나뉜다(textWrap.js).
// 상자 너비는 가장 긴 줄(폭을 정했으면 그 폭), 높이는 줄 수 × 줄 높이(글자 크기 × 줄 간격 lineHeight, 기본 1.3)다.
// 기준선은 CSS와 같은 방식(줄 높이에서 글꼴 높이를 뺀 나머지를 위아래 반씩)으로 정한다.
// 글자 사이 조정(kerning)은 PDF에 넣지 않으므로 화면에서도 끈다 (.item-text, ctx.fontKerning).
// 자간(tracking, 글자 크기에 대한 비율)은 글자마다 뒤에 더한다. CSS letter-spacing, PDF Tc와 같은 방식이다.
import { fontOf, weightOf } from "./fontList.js";
import { wrapRows } from "./textWrap.js";

export const LINE_HEIGHT = 1.3;
// 재는 기준 크기 (px). 크게 재서 나누면 반올림 오차가 줄어든다
const REF = 200;

let context = null;
const ctx = () => {
  if (!context) {
    context = document.createElement("canvas").getContext("2d");
  }
  return context;
};

const setFont = (font, weight) => {
  const c = ctx();
  c.font = `${weight} ${REF}px "${fontOf(font).family}"`;
  c.fontKerning = "none";
  return c;
};

const metricsCache = new Map();
/** 글꼴 크기 1에 대한 위·아래 높이 (CSS 줄 배치가 쓰는 값) */
export const fontMetrics = (font, bold, weight) => {
  const resolved = weightOf(font, bold, weight);
  const key = `${font}:${resolved}`;
  if (!metricsCache.has(key)) {
    const m = setFont(font, resolved).measureText("가Hg");
    metricsCache.set(key, { ascent: m.fontBoundingBoxAscent / REF, descent: m.fontBoundingBoxDescent / REF });
  }
  return metricsCache.get(key);
};

/** 글꼴 크기 1에 대한 글줄 너비 (자간 포함) */
export const lineWidth = (text, font, bold, weight, tracking = 0) =>
  text ? setFont(font, weightOf(font, bold, weight)).measureText(text).width / REF + tracking * [...text].length : 0;

/**
 * @param {{ text: string, font: string, bold?: boolean, weight?: number, tracking?: number, size: number, align?: "left"|"center"|"right" }} style
 * @returns {{ nw: number, nh: number, lines: Array<{ text: string, x: number, y: number }> }} pt 단위. y는 글줄 기준선
 */
export const layoutText = ({ text, font, bold = false, weight, tracking = 0, size, align = "left", lineHeight: spacing, width: fixed }) => {
  const measure = (row) => lineWidth(row, font, bold, weight, tracking) * size;
  // 폭을 정한 글 상자(width)는 그 폭 안에서 줄을 바꾼다 (textWrap.js). 아니면 Enter로만 나눈다
  const wrapWidth = Number(fixed) > 0 ? Math.max(size * 0.6, Number(fixed)) : null;
  const rows = wrapWidth ? wrapRows(text, wrapWidth, measure) : String(text ?? "").split("\n");
  const { ascent, descent } = fontMetrics(font, bold, weight);
  // 줄 간격(lineHeight, 글자 크기에 대한 배수)이 없는 옛 글 상자는 1.3배
  const lineHeight = size * (Number(spacing) > 0 ? Number(spacing) : LINE_HEIGHT);
  const baseline = (lineHeight - (ascent + descent) * size) / 2 + ascent * size;
  const widths = rows.map(measure);
  // 빈 글 상자도 누를 수 있는 너비
  const nw = wrapWidth || Math.max(size * 0.6, ...widths);
  const lines = rows.map((row, i) => ({
    text: row,
    x: align === "center" ? (nw - widths[i]) / 2 : align === "right" ? nw - widths[i] : 0,
    y: i * lineHeight + baseline,
  }));
  return { nw, nh: lineHeight * rows.length, lines };
};
