// 차트 만들기: 종류·제목·표를 적으면 미리 보고, 그림(PNG)으로 만들어 그림 넣기 길에 태운다 (onSave(bytes))
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "./Controls.jsx";
import { drawChart } from "../lib/chartCanvas.js";
import { parseChartTable } from "../lib/chartMath.js";

const WIDTH = 560;
const HEIGHT = 340;
const SCALE = 2;
const SAMPLE = ["항목, 서울, 부산", "1월, 120, 80", "2월, 250, 130", "3월, 180, 160", "4월, 300, 90"].join("\n");

const ChartDialog = ({ onSave, onClose }) => {
  const canvasRef = useRef(null);
  const [chart, setChart] = useState("bar");
  const [title, setTitle] = useState("");
  const [table, setTable] = useState(SAMPLE);
  const parsed = useMemo(() => parseChartTable(table), [table]);
  const problem =
    parsed.error ||
    (chart === "pie" && parsed.series.length > 1 ? "원 차트는 값 열 하나만 써요." : chart === "pie" && parsed.series[0].values.some((v) => v < 0) ? "원 차트는 0 이상의 값만 써요." : "");

  useEffect(() => {
    const canvas = canvasRef.current;
    canvas.width = WIDTH * SCALE;
    canvas.height = HEIGHT * SCALE;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    if (problem) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      return;
    }
    drawChart(ctx, WIDTH, HEIGHT, { chart, title: title.trim(), labels: parsed.labels, series: parsed.series });
  }, [chart, title, parsed, problem]);

  const save = () => {
    if (problem) return;
    canvasRef.current.toBlob(async (blob) => blob && onSave(new Uint8Array(await blob.arrayBuffer())), "image/png");
  };

  return (
    <Dialog
      title="차트 만들기"
      width={620}
      onClose={onClose}
      actions={
        <>
          <span className="dialog-actions-spacer" />
          <button type="button" className="button" onClick={onClose}>
            취소
          </button>
          <button type="button" className="button primary" onClick={save} disabled={!!problem}>
            그림으로 넣기
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label htmlFor="chart-type">종류</label>
        <select id="chart-type" value={chart} onChange={(event) => setChart(event.target.value)}>
          <option value="bar">막대</option>
          <option value="line">꺾은선</option>
          <option value="pie">원</option>
        </select>
        <label htmlFor="chart-title">제목</label>
        <input id="chart-title" type="text" value={title} maxLength={80} placeholder="(없어도 돼요)" onChange={(event) => setTitle(event.target.value)} />
        <label htmlFor="chart-table">표</label>
        <textarea id="chart-table" rows={6} value={table} spellCheck={false} onChange={(event) => setTable(event.target.value)} aria-label="차트 표: 줄마다 항목, 값, 값" />
      </div>
      <p className={`dialog-note${problem ? " is-error" : ""}`}>
        {problem || "줄마다 항목과 값을 쉼표로 적어요 (엑셀에서 복사해 붙여 넣어도 돼요). 첫 줄이 이름이면 범례가 돼요. 값 열을 여러 개 쓰면 막대·꺾은선은 여러 계열이 돼요."}
      </p>
      <canvas ref={canvasRef} style={{ width: "100%", maxWidth: WIDTH, aspectRatio: `${WIDTH} / ${HEIGHT}`, border: "1px solid #d1d5db", background: "#fff" }} aria-label="차트 미리 보기" />
    </Dialog>
  );
};

export default ChartDialog;
