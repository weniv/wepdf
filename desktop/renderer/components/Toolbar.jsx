// 위쪽 도구 막대: 파일, 실행 취소, 도구, 확대·축소
import Icon from "./Icon.jsx";
import { TOOLS } from "../lib/tools.js";

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

const ToolButton = ({ icon, label, title, active, disabled, onClick, buttonRef, className = "" }) => (
  <button
    ref={buttonRef}
    type="button"
    className={`tool-button${active ? " is-active" : ""} ${className}`}
    title={title || label}
    aria-pressed={active === undefined ? undefined : active}
    disabled={disabled}
    onClick={onClick}
  >
    <Icon name={icon} />
    <span className="tool-label">{label}</span>
  </button>
);

const Toolbar = ({
  tool,
  onTool,
  imageButtonRef,
  canUndo,
  canRedo,
  onCommand,
  zoom,
  onZoomChange,
  showThumbnails,
  onToggleThumbnails,
  readOnly,
}) => (
  <header className="toolbar" role="toolbar" aria-label="도구">
    <div className="toolbar-group">
      <ToolButton icon="squares-2x2" label="쪽 목록" title="쪽 목록 보기·숨기기 (Ctrl+Shift+E)" active={showThumbnails} onClick={onToggleThumbnails} />
      <ToolButton icon="folder-open" label="열기" title="열기 (Ctrl+O)" onClick={() => onCommand("open")} />
      <ToolButton icon="arrow-down-tray" label="저장" title={readOnly ? "암호가 걸린 PDF는 저장할 수 없어요" : "저장 (Ctrl+S)"} disabled={readOnly} onClick={() => onCommand("save")} />
      <ToolButton icon="queue-list" label="이어붙이기" title="PDF 이어붙이기" onClick={() => onCommand("merge")} />
      <ToolButton icon="printer" label="인쇄" title="인쇄 (Ctrl+P)" disabled={readOnly} onClick={() => onCommand("print")} />
    </div>
    <div className="toolbar-divider" />
    <div className="toolbar-group">
      <ToolButton icon="arrow-uturn-left" label="되돌리기" title="실행 취소 (Ctrl+Z)" disabled={!canUndo} onClick={() => onCommand("edit:undo")} />
      <ToolButton icon="arrow-uturn-right" label="다시" title="다시 실행 (Ctrl+Y)" disabled={!canRedo} onClick={() => onCommand("edit:redo")} />
    </div>
    <div className="toolbar-divider" />
    <div className="toolbar-group toolbar-tools">
      {TOOLS.map((item) => (
        <ToolButton
          key={item.id}
          icon={item.icon}
          label={item.label}
          title={`${item.label} (${item.key.toUpperCase()})`}
          active={tool === item.id}
          buttonRef={item.id === "image" ? imageButtonRef : undefined}
          onClick={() => onTool(item.id)}
        />
      ))}
    </div>
    <div className="toolbar-spacer" />
    <div className="toolbar-group toolbar-zoom">
      <button type="button" className="icon-button" title="축소 (Ctrl+-)" aria-label="축소" onClick={() => onCommand("zoom:out")}>
        <Icon name="magnifying-glass-minus" />
      </button>
      <select
        className="zoom-select"
        value=""
        aria-label="배율"
        onChange={(event) => {
          const value = event.target.value;
          if (value === "width" || value === "page") onCommand(`zoom:${value}`);
          else if (value) onZoomChange(Number(value));
        }}
      >
        <option value="" hidden>
          {Math.round(zoom * 100)}%
        </option>
        <option value="width">폭에 맞추기</option>
        <option value="page">쪽 전체 보기</option>
        {ZOOM_STEPS.map((step) => (
          <option key={step} value={step}>
            {Math.round(step * 100)}%
          </option>
        ))}
      </select>
      <button type="button" className="icon-button" title="확대 (Ctrl+=)" aria-label="확대" onClick={() => onCommand("zoom:in")}>
        <Icon name="magnifying-glass-plus" />
      </button>
    </div>
  </header>
);

export const nextZoom = (zoom, direction) => {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > zoom + 0.001) || Math.min(8, zoom * 1.25);
  return [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001) || Math.max(0.1, zoom / 1.25);
};

export default Toolbar;
