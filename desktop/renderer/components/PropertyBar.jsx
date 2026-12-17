// 도구 막대 아래 줄: 고른 것(없으면 지금 도구)의 모양을 고친다. 아무것도 고르지 않았으면 쪽 다루기 단추를 보인다.
import Icon from "./Icon.jsx";
import { ColorPicker, NumberField } from "./Controls.jsx";
import { FONTS, WEIGHTS, isBold, weightOf } from "../lib/fontList.js";
import { COLORS, HIGHLIGHT_COLORS, toolOf } from "../lib/tools.js";

const OPACITY = [1, 0.75, 0.5, 0.25];
// 글 상자 줄 간격 (글자 크기에 대한 배수). 기본은 textLayout.js LINE_HEIGHT
const LINE_SPACING_DEFAULT = 1.3;
const LINE_SPACINGS = [1, 1.15, 1.3, 1.5, 1.8, 2];

const Field = ({ label, children }) => (
  <div className="prop-field">
    <span className="prop-label">{label}</span>
    {children}
  </div>
);

const Toggle = ({ icon, label, active, onClick, text }) => (
  <button type="button" className={`prop-toggle${active ? " is-active" : ""}`} title={label} aria-label={label} aria-pressed={active} onClick={onClick}>
    {icon ? <Icon name={icon} size="1.1em" /> : text}
  </button>
);

const ActionButton = ({ icon, label, onClick, disabled, danger }) => (
  <button type="button" className={`prop-action${danger ? " is-danger" : ""}`} title={label} disabled={disabled} onClick={onClick}>
    <Icon name={icon} size="1.1em" />
    <span>{label}</span>
  </button>
);

const OpacityField = ({ value = 1, onChange }) => (
  <Field label="불투명도">
    <select className="prop-select" value={value} onChange={(event) => onChange(Number(event.target.value))} aria-label="불투명도">
      {[...new Set([...OPACITY, value])].sort((a, b) => b - a).map((item) => (
        <option key={item} value={item}>
          {Math.round(item * 100)}%
        </option>
      ))}
    </select>
  </Field>
);

const StyleFields = ({ styleKey, value, onChange }) => {
  const set = (key) => (next) => onChange({ [key]: next });
  switch (styleKey) {
    case "text":
      return (
        <>
          <Field label="글꼴">
            <select className="prop-select" value={value.font} onChange={(event) => onChange({ font: event.target.value })} aria-label="글꼴">
              {Object.entries(FONTS).map(([key, font]) => (
                <option key={key} value={key}>
                  {font.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="크기">
            <NumberField value={value.size} onChange={set("size")} min={4} max={300} step={1} unit="pt" label="글자 크기" />
          </Field>
          <Toggle
            text={<b>가</b>}
            label={FONTS[value.font]?.hasBold ? "굵게" : "이 글꼴은 굵게가 없어요"}
            active={isBold(value)}
            onClick={() => onChange({ bold: !isBold(value), weight: undefined })}
          />
          {FONTS[value.font]?.variable && (
            <Field label="굵기">
              <select
                className="prop-select"
                value={weightOf(value.font, value.bold, value.weight)}
                onChange={(event) => {
                  const weight = Number(event.target.value);
                  onChange({ weight, bold: weight >= 600 });
                }}
                aria-label="글자 굵기"
              >
                {WEIGHTS.map(([weight, label]) => (
                  <option key={weight} value={weight}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="자간">
            <NumberField
              value={Math.round((value.tracking || 0) * 100)}
              onChange={(next) => onChange({ tracking: Math.round(next) / 100 || undefined })}
              min={-20}
              max={50}
              step={1}
              unit="%"
              label="자간 (글자 크기에 대한 비율)"
              width={36}
            />
          </Field>
          <Field label="줄 간격">
            <select
              className="prop-select"
              value={value.lineHeight || LINE_SPACING_DEFAULT}
              onChange={(event) => {
                const next = Number(event.target.value);
                onChange({ lineHeight: next === LINE_SPACING_DEFAULT ? undefined : next });
              }}
              aria-label="줄 간격 (글자 크기에 대한 배수)"
            >
              {[...new Set([...LINE_SPACINGS, value.lineHeight || LINE_SPACING_DEFAULT])].sort((a, b) => a - b).map((item) => (
                <option key={item} value={item}>
                  {item === LINE_SPACING_DEFAULT ? `${item} (기본)` : item}
                </option>
              ))}
            </select>
          </Field>
          {value.id && (
            <Toggle
              icon="arrows-right-left"
              label={value.width ? "폭 고정 끄기 (줄은 Enter로만 바꿔요)" : "지금 폭에 맞춰 줄 바꾸기 (옆 손잡이로 폭을 바꿔요)"}
              active={!!value.width}
              onClick={() => onChange({ width: value.width ? undefined : Math.round(value.nw * 10) / 10 })}
            />
          )}
          <div className="prop-segment" role="group" aria-label="정렬">
            <Toggle icon="bars-3-bottom-left" label="왼쪽 맞춤" active={(value.align || "left") === "left"} onClick={() => onChange({ align: "left" })} />
            <Toggle icon="bars-3" label="가운데 맞춤" active={value.align === "center"} onClick={() => onChange({ align: "center" })} />
            <Toggle icon="bars-3-bottom-right" label="오른쪽 맞춤" active={value.align === "right"} onClick={() => onChange({ align: "right" })} />
          </div>
          <Field label="색">
            <ColorPicker value={value.color} colors={COLORS} onChange={set("color")} label="글자 색" />
          </Field>
        </>
      );
    case "pen":
      return (
        <>
          <Field label="색">
            <ColorPicker value={value.color} colors={COLORS} onChange={set("color")} label="펜 색" />
          </Field>
          <Field label="굵기">
            <NumberField value={value.width} onChange={set("width")} min={0.25} max={30} step={0.5} unit="pt" label="펜 굵기" />
          </Field>
          <OpacityField value={value.opacity} onChange={set("opacity")} />
        </>
      );
    case "highlight":
      return (
        <>
          <Field label="색">
            <ColorPicker value={value.fill} colors={HIGHLIGHT_COLORS} onChange={set("fill")} label="형광펜 색" />
          </Field>
          <OpacityField value={value.opacity} onChange={set("opacity")} />
        </>
      );
    case "cover":
      return (
        <Field label="색">
          <ColorPicker value={value.fill} colors={["#ffffff", ...COLORS.filter((color) => color !== "#ffffff")]} onChange={set("fill")} label="가리기 색" />
        </Field>
      );
    case "rect":
    case "ellipse":
      return (
        <>
          <Field label="선">
            <ColorPicker value={value.stroke} colors={COLORS} allowNone={!!value.fill} onChange={set("stroke")} label="선 색" />
          </Field>
          <Field label="굵기">
            <NumberField value={value.width} onChange={set("width")} min={0.25} max={30} step={0.5} unit="pt" label="선 굵기" />
          </Field>
          <Field label="채우기">
            <ColorPicker value={value.fill} colors={COLORS} allowNone={!!value.stroke} onChange={set("fill")} label="채우기 색" />
          </Field>
        </>
      );
    case "line":
    case "arrow":
      return (
        <>
          <Field label="색">
            <ColorPicker value={value.color} colors={COLORS} onChange={set("color")} label="선 색" />
          </Field>
          <Field label="굵기">
            <NumberField value={value.width} onChange={set("width")} min={0.25} max={30} step={0.5} unit="pt" label="선 굵기" />
          </Field>
        </>
      );
    case "image":
      return <OpacityField value={value.opacity} onChange={set("opacity")} />;
    default:
      return null;
  }
};

/**
 * @param {object} props
 * @param {string} props.tool
 * @param {null | { styleKey, value, count, single }} props.selection  고른 것의 모양 (없으면 도구 모양을 고친다)
 * @param {object} props.styles  도구마다의 모양
 */
const PropertyBar = ({ tool, selection, styles, onStyle, onCommand, pendingImage }) => {
  const toolInfo = toolOf(tool);
  if (selection) {
    return (
      <div className="property-bar" role="toolbar" aria-label="고른 것의 모양">
        <span className="prop-title">{selection.count > 1 ? `${selection.count}개 고름` : selection.title}</span>
        {selection.styleKey && <StyleFields styleKey={selection.styleKey} value={selection.value} onChange={onStyle} />}
        {selection.styleKey === "image" && selection.count === 1 && (
          <>
            <ActionButton icon="sparkles" label="흰 바탕 빼기" onClick={() => onCommand("image:clearWhite")} />
            <ActionButton icon="rectangle-stack" label="도장 목록에 넣기" onClick={() => onCommand("image:saveStamp")} />
          </>
        )}
        <div className="prop-spacer" />
        <ActionButton icon="document-duplicate" label="복제" onClick={() => onCommand("edit:duplicate")} />
        <ActionButton icon="bars-arrow-up" label="맨 앞으로 (Ctrl+Shift+])" onClick={() => onCommand("edit:front")} />
        <ActionButton icon="bars-arrow-up" label="앞으로 한 칸 (Ctrl+])" onClick={() => onCommand("edit:forward")} />
        <ActionButton icon="bars-arrow-down" label="뒤로 한 칸 (Ctrl+[)" onClick={() => onCommand("edit:backward")} />
        <ActionButton icon="bars-arrow-down" label="맨 뒤로 (Ctrl+Shift+[)" onClick={() => onCommand("edit:back")} />
        <ActionButton icon="trash" label="지우기" danger onClick={() => onCommand("edit:delete")} />
      </div>
    );
  }
  const styleKey = tool === "retype" ? "text" : tool;
  return (
    <div className="property-bar" role="toolbar" aria-label={`${toolInfo.label} 모양`}>
      {tool === "select" ? (
        <>
          <span className="prop-title">이 쪽</span>
          <ActionButton icon="rotate-left" label="왼쪽으로" onClick={() => onCommand("page:rotateLeft")} />
          <ActionButton icon="rotate-right" label="오른쪽으로" onClick={() => onCommand("page:rotateRight")} />
          <ActionButton icon="document-plus" label="빈 쪽" onClick={() => onCommand("page:blank")} />
          <ActionButton icon="document-duplicate" label="복제" onClick={() => onCommand("page:duplicate")} />
          <ActionButton icon="document-arrow-up" label="PDF 끼워 넣기" onClick={() => onCommand("page:insertPdf")} />
          <ActionButton icon="hashtag" label="쪽 번호" onClick={() => onCommand("page:numbers")} />
          <ActionButton icon="trash" label="쪽 지우기" danger onClick={() => onCommand("page:delete")} />
        </>
      ) : (
        <>
          <span className="prop-title">{toolInfo.label}</span>
          {tool === "image" && (
            <button type="button" className="prop-action" onClick={() => onCommand("tool:image")}>
              <Icon name="photo" size="1.1em" />
              <span>{pendingImage ? "다른 그림 고르기" : "그림 고르기"}</span>
            </button>
          )}
          {styles[styleKey] && <StyleFields styleKey={styleKey} value={styles[styleKey]} onChange={onStyle} />}
        </>
      )}
      <div className="prop-spacer" />
      <span className="prop-hint">{toolInfo.hint}</span>
    </div>
  );
};

export default PropertyBar;
