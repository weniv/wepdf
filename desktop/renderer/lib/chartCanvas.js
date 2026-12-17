// 화면 차트 창: 막대·꺾은선·원 차트를 캔버스에 그린다 (그려진 PNG를 그림으로 넣는다). 셈은 chartMath.js를 AI 연결과 함께 쓴다.
import { formatValue, niceTicks, PALETTE } from "./chartMath.js";

const FONT = '"Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';
const INK = "#374151";
const GRID = "#d1d5db";

/** ctx에 w×h(논리 px)로 그린다. 바탕은 흰색 */
export const drawChart = (ctx, w, h, { chart, title, labels, series }) => {
  const font = (size, bold = false) => `${bold ? "700 " : ""}${size}px ${FONT}`;
  const tone = (i) => PALETTE[i % PALETTE.length];
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = "top";
  let top = 12;
  if (title) {
    ctx.font = font(18, true);
    ctx.fillStyle = INK;
    ctx.textAlign = "center";
    ctx.fillText(title, w / 2, top);
    top += 30;
  }
  const legendNames = chart === "pie" ? labels : series.map((row) => row.name);
  if (legendNames.some(Boolean)) {
    ctx.font = font(13);
    ctx.textAlign = "left";
    let x = 16;
    for (const [i, name] of legendNames.entries()) {
      if (!name) continue;
      const width = ctx.measureText(name).width;
      if (x > 16 && x + 16 + width > w - 8) {
        x = 16;
        top += 20;
      }
      ctx.fillStyle = tone(i);
      ctx.fillRect(x, top + 2, 11, 11);
      ctx.fillStyle = INK;
      ctx.fillText(name, x + 16, top);
      x += 16 + width + 16;
    }
    top += 26;
  }
  ctx.textAlign = "center";
  if (chart === "pie") {
    const values = series[0].values.map((v) => Math.max(0, v));
    const total = values.reduce((a, b) => a + b, 0);
    const r = Math.max(10, Math.min(w - 40, h - top - 16) / 2);
    const [cx, cy] = [w / 2, top + (h - top) / 2];
    if (!(total > 0)) return;
    let angle = -Math.PI / 2;
    for (const [i, value] of values.entries()) {
      const sweep = (value / total) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, angle, angle + sweep);
      ctx.closePath();
      ctx.fillStyle = tone(i);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.stroke();
      if (value / total >= 0.04) {
        const mid = angle + sweep / 2;
        ctx.font = font(13, true);
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.fillText(`${Math.round((value / total) * 100)}%`, cx + Math.cos(mid) * r * 0.62, cy + Math.sin(mid) * r * 0.62);
        ctx.textBaseline = "top";
      }
      angle += sweep;
    }
    return;
  }
  const all = series.flatMap((row) => row.values);
  const ticks = niceTicks(chart === "bar" ? Math.min(0, ...all) : Math.min(...all), chart === "bar" ? Math.max(0, ...all) : Math.max(...all));
  const [yMin, yMax] = [ticks[0], ticks.at(-1)];
  ctx.font = font(12);
  const tickWidth = Math.max(...ticks.map((tick) => ctx.measureText(formatValue(tick)).width));
  const plot = { x: 16 + tickWidth + 8, y: top + 8, w: w - 16 - tickWidth - 8 - 16, h: h - top - 8 - 30 };
  const yOf = (value) => plot.y + plot.h - ((value - yMin) / (yMax - yMin)) * plot.h;
  ctx.textBaseline = "middle";
  for (const tick of ticks) {
    const y = yOf(tick);
    ctx.strokeStyle = tick === 0 ? INK : GRID;
    ctx.lineWidth = tick === 0 ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(plot.x, y);
    ctx.lineTo(plot.x + plot.w, y);
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = "right";
    ctx.fillText(formatValue(tick), plot.x - 6, y);
  }
  const slot = plot.w / labels.length;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const every = slot < 24 ? 2 : 1;
  for (const [i, label] of labels.entries()) {
    if (i % every) continue;
    let text = label;
    while (text.length > 1 && ctx.measureText(text).width > slot - 2) text = text.slice(0, -1);
    ctx.fillStyle = INK;
    ctx.fillText(text === label ? text : `${text}…`, plot.x + slot * (i + 0.5), plot.y + plot.h + 8);
  }
  const showValues = labels.length * series.length <= 12;
  ctx.font = font(11);
  if (chart === "bar") {
    const group = slot * 0.7;
    const barWidth = group / series.length;
    for (const [s, row] of series.entries()) {
      for (const [i, value] of row.values.entries()) {
        const x = plot.x + slot * i + (slot - group) / 2 + barWidth * s;
        const [from, to] = [yOf(Math.max(value, 0)), yOf(Math.min(value, 0))];
        ctx.fillStyle = tone(s);
        ctx.fillRect(x, from, Math.max(1, barWidth - (series.length > 1 ? 1.5 : 0)), Math.max(0.5, to - from));
        if (showValues) {
          ctx.fillStyle = INK;
          ctx.textBaseline = value >= 0 ? "bottom" : "top";
          ctx.fillText(formatValue(value), x + barWidth / 2, value >= 0 ? from - 2 : to + 2);
          ctx.textBaseline = "top";
        }
      }
    }
  } else {
    for (const [s, row] of series.entries()) {
      const points = row.values.map((value, i) => [plot.x + slot * (i + 0.5), yOf(value)]);
      ctx.strokeStyle = tone(s);
      ctx.lineWidth = 2.5;
      ctx.lineJoin = "round";
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      for (const [i, [x, y]] of points.entries()) {
        ctx.fillStyle = tone(s);
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
        if (showValues) {
          ctx.fillStyle = INK;
          ctx.textBaseline = "bottom";
          ctx.fillText(formatValue(row.values[i]), x, y - 7);
          ctx.textBaseline = "top";
        }
      }
    }
  }
};
