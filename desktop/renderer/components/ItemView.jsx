// 덧붙인 것 하나를 화면에 그린다 (편집 화면과 쪽 목록 모두). 모양만 그리고 마우스 다루기는 Overlay.jsx가 한다.
// 상자(화면 틀)를 놓고, 그 안에 자기 크기(nw × nh)의 내용을 turn만큼 돌려 그린다 (geometry.js).
import { memo, useEffect, useRef } from "react";
import { itemBox } from "../lib/geometry.js";
import { fontOf, weightOf } from "../lib/fontList.js";
import { LINE_HEIGHT } from "../lib/textLayout.js";
import { imageInfo } from "../lib/images.js";

/** 화살표 머리 (저장의 buildPdf.cjs와 같은 모양) */
export const arrowHead = ([ax, ay], [bx, by], width) => {
  const angle = Math.atan2(by - ay, bx - ax);
  const size = Math.max(6, width * 3.2);
  const wing = (sign) => [bx - size * Math.cos(angle + sign * 0.45), by - size * Math.sin(angle + sign * 0.45)];
  return [[bx, by], wing(1), wing(-1)];
};

/**
 * 화살표 줄기의 끝점: 화살촉 밑동 조금 안쪽까지만 그린다 (저장의 buildPdf.cjs와 같다).
 * 끝점까지 그리면 둥근 선 끝이 화살촉 앞과 옆으로 삐져나온다
 */
export const arrowShaftEnd = ([ax, ay], [bx, by], width) => {
  const length = Math.hypot(bx - ax, by - ay);
  if (!length) return [bx, by];
  const back = Math.min(length, Math.max(6, width * 3.2) * Math.cos(0.45) * 0.8);
  return [bx - ((bx - ax) / length) * back, by - ((by - ay) / length) * back];
};

export const textStyle = (item, scale) => ({
  fontFamily: `"${fontOf(item.font).family}"`,
  fontWeight: weightOf(item.font, item.bold, item.weight),
  letterSpacing: item.tracking ? `${item.tracking * item.size * scale}px` : undefined,
  fontSize: `${item.size * scale}px`,
  lineHeight: `${item.size * (item.lineHeight > 0 ? item.lineHeight : LINE_HEIGHT) * scale}px`,
  color: item.color,
  textAlign: item.align || "left",
});

const TextEditor = ({ item, scale, selectAll, onChange, onDone }) => {
  const ref = useRef(null);
  useEffect(() => {
    const area = ref.current;
    area.focus();
    if (selectAll) area.select();
    else area.setSelectionRange(area.value.length, area.value.length);
    // 처음 한 번만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <textarea
      ref={ref}
      className="item-text item-text-editor"
      style={{ ...textStyle(item, scale), width: item.width ? "100%" : `calc(100% + ${Math.max(4, item.size * scale * 0.6)}px)`, whiteSpace: item.width ? "pre-wrap" : undefined, wordBreak: item.width ? "keep-all" : undefined, overflowWrap: item.width ? "anywhere" : undefined }}
      value={item.text}
      wrap={item.width ? "soft" : "off"}
      spellCheck={false}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onDone}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
      aria-label="글 상자"
    />
  );
};

const Content = ({ item, scale, editing, onTextChange, onTextDone }) => {
  const opacity = item.opacity ?? 1;
  switch (item.type) {
    case "text":
      if (editing) return <TextEditor item={item} scale={scale} selectAll={editing === "all"} onChange={onTextChange} onDone={onTextDone} />;
      return (
        <div className="item-text" style={{ ...textStyle(item, scale), opacity }}>
          {/* 폭을 정한 글 상자는 저장할 때와 같은 줄(lines)로 보인다 */}
          {(item.width ? (item.lines || []).map((line) => line.text).join("\n") : item.text) || " "}
        </div>
      );
    case "image": {
      const info = imageInfo(item.image);
      return info ? <img className="item-image" src={info.url} alt="" draggable={false} style={{ opacity }} /> : <div className="item-missing" />;
    }
    case "rect":
    case "ellipse": {
      const width = item.stroke ? (item.width || 0) * scale : 0;
      return (
        <div
          className="item-shape"
          style={{
            border: width ? `${width}px solid ${item.stroke}` : "none",
            background: item.fill || "transparent",
            borderRadius: item.type === "ellipse" ? "50%" : 0,
            opacity,
            mixBlendMode: item.blend === "multiply" ? "multiply" : "normal",
          }}
        />
      );
    }
    case "ink":
    case "line": {
      const strokes = item.type === "ink" ? item.strokes || [] : [item.points || []];
      const width = (item.width || 1) * scale;
      const head = item.type === "line" && item.arrow && strokes[0]?.length === 2 ? arrowHead(strokes[0][0], strokes[0][1], item.width || 1) : null;
      if (head) strokes[0] = [strokes[0][0], arrowShaftEnd(strokes[0][0], strokes[0][1], item.width || 1)];
      return (
        <svg className="item-ink" style={{ opacity, mixBlendMode: item.blend === "multiply" ? "multiply" : "normal" }} aria-hidden="true">
          {strokes.map((points, i) =>
            points.length === 1 ? (
              <circle key={i} cx={points[0][0] * scale} cy={points[0][1] * scale} r={width / 2} fill={item.color} />
            ) : (
              <polyline
                key={i}
                points={points.map(([x, y]) => `${x * scale},${y * scale}`).join(" ")}
                fill="none"
                stroke={item.color}
                strokeWidth={width}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )
          )}
          {head && <polygon points={head.map(([x, y]) => `${x * scale},${y * scale}`).join(" ")} fill={item.color} />}
        </svg>
      );
    }
    default:
      return null;
  }
};

/**
 * @param {object} props
 * @param {object} props.item
 * @param {object} props.page
 * @param {number} props.scale  pt당 화면 px
 * @param {boolean|"all"} [props.editing]  글 상자를 고치는 중 ("all"이면 글을 모두 고른 채로 시작)
 */
const ItemView = ({ item, page, scale, editing = false, onTextChange, onTextDone }) => {
  const box = itemBox(item, page);
  return (
    <div
      className={`item is-${item.type}${editing ? " is-editing" : ""}`}
      data-item-id={item.id}
      style={{ left: box.x * scale, top: box.y * scale, width: box.w * scale, height: box.h * scale }}
    >
      <div
        className="item-body"
        style={{
          width: item.nw * scale,
          height: item.nh * scale,
          transform: `translate(-50%, -50%) rotate(${box.turn}deg)`,
        }}
      >
        <Content item={item} scale={scale} editing={editing} onTextChange={onTextChange} onTextDone={onTextDone} />
      </div>
    </div>
  );
};

export default memo(ItemView);
