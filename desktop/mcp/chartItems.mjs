// AI 연결 add_chart: 막대·꺾은선 차트를 PDF 덧붙인 것(사각형·선·펜·글 상자)으로 조립한다.
// Node에는 그림을 그릴 canvas가 없으므로 그림(PNG)이 아니라 벡터 항목으로 만든다. 그래서 글자가 선명하고,
// 앱에서 열어 막대·글자를 하나씩 고칠 수 있다. 좌표는 모두 화면 틀(보이는 쪽 왼쪽 위가 0, pt)이다.
import { newId } from "../renderer/lib/docState.js";
import { newItemPlace } from "../renderer/lib/geometry.js";
import { formatValue, niceTicks, PALETTE } from "../renderer/lib/chartMath.js";
import { linePlace, makeInk } from "../renderer/lib/tools.js";
import { layoutText } from "./textLayout.mjs";

export const CHART_TYPES = ["bar", "line"];
export { formatValue, niceTicks, PALETTE };
const INK = "#374151";
const GRID = "#d1d5db";

export const chartItems = ({ page, box, chart, title, labels, series, colors, size }) => {
  const items = [];
  const palette = colors?.length ? colors : PALETTE;
  const tone = (index) => palette[index % palette.length];
  const text = (value, at, { align = "left", color = INK, bold = false, fontSize = size, anchor = "left" } = {}) => {
    const style = { font: "noto", size: fontSize, bold, color, align };
    const layout = layoutText({ ...style, text: value });
    const x = anchor === "center" ? at.x - layout.nw / 2 : anchor === "right" ? at.x - layout.nw : at.x;
    const y = at.middle ? at.y - layout.nh / 2 : at.y;
    items.push({ id: newId(), type: "text", ...style, text: value, lines: layout.lines, ...newItemPlace(page, { x, y, w: layout.nw, h: layout.nh }) });
    return layout;
  };
  const measure = (value, fontSize = size) => layoutText({ font: "noto", size: fontSize, bold: false, color: INK, align: "left", text: value });
  const rect = (r, fill) => items.push({ id: newId(), type: "rect", ...newItemPlace(page, r), fill, stroke: null, width: 0 });
  const line = (a, b, color, width) => items.push({ id: newId(), type: "line", ...linePlace(page, a, b), color, width, arrow: false });

  let top = box.y;
  if (title) {
    const titled = text(title, { x: box.x + box.w / 2, y: top }, { anchor: "center", bold: true, fontSize: size + 3 });
    top += titled.nh + 6;
  }
  // 범례 (계열이 둘 이상이거나 이름이 있을 때), 줄이 넘치면 다음 줄로
  const named = series.filter((row) => row.name);
  if (series.length > 1 || named.length) {
    let cursor = box.x;
    const swatch = size * 0.8;
    for (const [index, row] of series.entries()) {
      if (!row.name) continue;
      const label = measure(row.name);
      if (cursor > box.x && cursor + swatch + 4 + label.nw > box.x + box.w) {
        cursor = box.x;
        top += label.nh + 3;
      }
      rect({ x: cursor, y: top + (label.nh - swatch) / 2, w: swatch, h: swatch }, tone(index));
      text(row.name, { x: cursor + swatch + 4, y: top });
      cursor += swatch + 4 + label.nw + 12;
    }
    top += measure("가").nh + 8;
  }

  const all = series.flatMap((row) => row.values);
  const lo = chart === "bar" ? Math.min(0, ...all) : Math.min(...all);
  const hi = chart === "bar" ? Math.max(0, ...all) : Math.max(...all);
  const ticks = niceTicks(lo, hi);
  const [yMin, yMax] = [ticks[0], ticks.at(-1)];
  const tickWidth = Math.max(...ticks.map((tick) => measure(formatValue(tick)).nw));
  const labelHeight = measure("가").nh;
  const plot = { x: box.x + tickWidth + 8, y: top + labelHeight / 2, w: box.w - tickWidth - 8, h: box.y + box.h - labelHeight - 6 - (top + labelHeight / 2) };
  if (plot.w < 30 || plot.h < 30) return items;
  const yOf = (value) => plot.y + plot.h - ((value - yMin) / (yMax - yMin)) * plot.h;

  for (const tick of ticks) {
    const y = yOf(tick);
    line([plot.x, y], [plot.x + plot.w, y], tick === 0 ? INK : GRID, tick === 0 ? 0.9 : 0.5);
    text(formatValue(tick), { x: plot.x - 4, y, middle: true }, { anchor: "right" });
  }

  const slot = plot.w / labels.length;
  const fits = (value) => {
    if (measure(value).nw <= slot - 2) return value;
    const chars = [...value];
    while (chars.length > 1 && measure(`${chars.join("")}…`).nw > slot - 2) chars.pop();
    return chars.length > 1 ? `${chars.join("")}…` : chars.join("");
  };
  const everyOther = slot < size * 1.6 ? 2 : 1;
  for (const [i, label] of labels.entries()) {
    if (i % everyOther) continue;
    text(fits(label), { x: plot.x + slot * (i + 0.5), y: plot.y + plot.h + 4 }, { anchor: "center" });
  }

  const showValues = labels.length * series.length <= 12;
  if (chart === "bar") {
    const group = slot * 0.7;
    const barWidth = group / series.length;
    for (const [s, row] of series.entries()) {
      for (const [i, value] of row.values.entries()) {
        const x = plot.x + slot * i + (slot - group) / 2 + barWidth * s;
        const [from, to] = [yOf(Math.max(value, 0)), yOf(Math.min(value, 0))];
        if (to - from > 0.2) rect({ x, y: from, w: Math.max(1, barWidth - (series.length > 1 ? 1.5 : 0)), h: to - from }, tone(s));
        if (showValues) {
          const above = value >= 0;
          text(formatValue(value), { x: x + barWidth / 2, y: above ? from - labelHeight - 1 : to + 1 }, { anchor: "center", fontSize: Math.max(6, size - 1) });
        }
      }
    }
  } else {
    for (const [s, row] of series.entries()) {
      const points = row.values.map((value, i) => [plot.x + slot * (i + 0.5), yOf(value)]);
      if (points.length > 1) items.push({ ...makeInk(page, points, { color: tone(s), width: 2, opacity: 1 }) });
      for (const [i, [px, py]] of points.entries()) {
        const dot = 3;
        items.push({ id: newId(), type: "ellipse", ...newItemPlace(page, { x: px - dot, y: py - dot, w: dot * 2, h: dot * 2 }), fill: tone(s), stroke: null, width: 0 });
        if (showValues) text(formatValue(row.values[i]), { x: px, y: py - dot - labelHeight - 1 }, { anchor: "center", fontSize: Math.max(6, size - 1) });
      }
    }
  }
  return items;
};
