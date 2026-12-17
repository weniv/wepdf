// 차트 공용 셈: 눈금·값 글·색·표 글 읽기. 화면 차트 창(chartCanvas.js)과 AI 연결 add_chart(mcp/chartItems.mjs)가 함께 쓴다.
export const PALETTE = ["#1c4ed8", "#c92a2a", "#2b8a3e", "#d9480f", "#7048e8", "#4b5563"];

/** 눈금: 보기 좋은 간격(1·2·5 × 10^n)으로 lo~hi를 덮는다 */
export const niceTicks = (lo, hi, count = 5) => {
  if (!(hi > lo)) hi = lo + 1;
  const raw = (hi - lo) / Math.max(1, count - 1);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const frac = raw / pow;
  const step = (frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10) * pow;
  const start = Math.floor(lo / step + 1e-9) * step;
  const end = Math.ceil(hi / step - 1e-9) * step;
  const ticks = [];
  for (let value = start; value <= end + step / 1e6; value += step) ticks.push(Math.round(value / step) * step);
  return ticks;
};

export const formatValue = (value) => Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * 표로 적은 글("항목, 값, 값…" 줄마다, 쉼표나 탭으로 나눔)을 labels·series로 읽는다.
 * 첫 줄의 둘째 칸부터가 숫자가 아니면 계열 이름 줄로 본다. 읽지 못하면 { error }.
 */
export const parseChartTable = (source) => {
  const rows = String(source || "")
    .split(/\r?\n/)
    .map((line) => line.split(/[\t,]/).map((cell) => cell.trim()))
    .filter((cells) => cells.some(Boolean));
  if (!rows.length) return { error: "항목과 값을 적어 주세요. 예: 1월, 10" };
  const isNumber = (cell) => cell !== "" && Number.isFinite(Number(cell.replace(/,/g, "")));
  const header = rows.length > 1 && rows[0].slice(1).some(Boolean) && !rows[0].slice(1).some(isNumber) ? rows.shift() : null;
  const width = Math.max(...rows.map((cells) => cells.length)) - 1;
  if (width < 1) return { error: "줄마다 '항목, 값' 모양으로 적어 주세요." };
  if (width > 6) return { error: "값 열은 6개까지예요." };
  if (rows.length > 24) return { error: "항목은 24개까지예요." };
  const labels = [];
  const series = Array.from({ length: width }, (_, i) => ({ name: header?.[i + 1] || "", values: [] }));
  for (const [r, cells] of rows.entries()) {
    labels.push(cells[0] || String(r + 1));
    for (let i = 0; i < width; i += 1) {
      const cell = cells[i + 1] ?? "";
      if (cell !== "" && !isNumber(cell)) return { error: `${r + 1}번째 줄의 '${cell}'은(는) 숫자가 아니에요.` };
      series[i].values.push(cell === "" ? 0 : Number(cell.replace(/,/g, "")));
    }
  }
  return { labels, series };
};
