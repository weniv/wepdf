// PDF 양식 칸(AcroForm) 층: 고르기 도구일 때 칸을 옅게 보이고, 누르면 바로 써넣는다 (글 칸·목록은 입력란, 체크·하나 고르기는 누르면 바뀐다).
// 바꾼 값은 문서 상태(docState forms)에 담고, 화면에는 원래 칸 모양 위에 흰 바탕으로 새 값을 보인다.
// 저장하면 desktop/pdf/forms.cjs가 PDF 양식 값과 칸 모양을 새로 넣으므로, 다시 열면 PDF에 든 모양 그대로 보인다.
import { memo, useEffect, useRef, useState } from "react";
import { displayBoxOf } from "../lib/geometry.js";

const EMPTY = [];

/** 칸 사각형(PDF 좌표) → 화면 틀 상자(pt) */
export const fieldBox = (page, rect) => {
  const [vx0, , , vy1] = page.base.view;
  const [x1, y1, x2, y2] = rect;
  return displayBoxOf(page, { x: Math.min(x1, x2) - vx0, y: vy1 - Math.max(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) });
};

/** 칸의 지금 값 (바꾼 값이 있으면 그것) */
export const fieldValue = (forms, field) => (Object.hasOwn(forms, field.name) ? forms[field.name] : field.value);

/** 칸에 보일 글자 크기(pt). PDF가 자동(0)이거나 칸보다 크면 칸 높이에 맞춘다 (저장할 때 forms.cjs와 같은 규칙) */
export const fontSizeOf = (field, box) => {
  if (field.fontSize > 0 && field.fontSize <= box.h * (field.multiline ? 0.5 : 0.85)) return field.fontSize;
  return field.multiline ? Math.min(12, Math.max(6, box.h * 0.25)) : Math.min(12, Math.max(5, box.h * 0.62));
};

const FieldInput = ({ field, value, size, onCommit, onDone, onNext }) => {
  const ref = useRef(null);
  const [draft, setDraft] = useState(Array.isArray(value) ? value.join("\n") : value ?? "");
  // 마치기는 한 번만 (Enter로 마친 뒤 입력란이 사라지며 blur가 또 온다)
  const finished = useRef(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.focus();
    if (element.select && field.kind === "text") element.select();
  }, [field.kind]);
  const finish = (commit = true) => {
    if (finished.current) return;
    finished.current = true;
    if (commit) onCommit(draft);
    onDone();
  };
  const style = { fontSize: size, textAlign: field.align };
  if (field.kind === "choice" && field.multiple) {
    // 여러 개 고르기 목록: Ctrl(⌘)을 누르고 골라요
    const picked = Array.isArray(value) ? value : value ? [value] : [];
    return (
      <select
        ref={ref}
        multiple
        className="form-input"
        style={style}
        value={picked}
        onChange={(event) => onCommit([...event.target.selectedOptions].map((option) => option.value))}
        onBlur={onDone}
        onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "Enter") onDone();
        }}
      >
        {field.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }
  if (field.kind === "choice") {
    const options = field.options.includes(draft) || !draft ? field.options : [draft, ...field.options];
    return (
      <select
        ref={ref}
        className="form-input"
        style={style}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          onCommit(event.target.value);
        }}
        onBlur={onDone}
        onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "Enter") onDone();
        }}
      >
        {!field.options.includes("") && <option value="">(고르지 않음)</option>}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }
  const Tag = field.multiline ? "textarea" : "input";
  return (
    <Tag
      ref={ref}
      className="form-input"
      style={style}
      value={draft}
      maxLength={field.maxLength || undefined}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finish()}
      onKeyDown={(event) => {
        if (event.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        } else if ((event.key === "Enter" && !field.multiline) || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
          event.preventDefault();
          finish();
        } else if (event.key === "Tab") {
          // 이 쪽의 다음(Shift면 앞) 글 칸으로 넘어간다 (위에서 아래, 왼쪽에서 오른쪽 순서)
          event.preventDefault();
          if (finished.current) return;
          finished.current = true;
          onCommit(draft);
          onNext(event.shiftKey ? -1 : 1);
        }
      }}
    />
  );
};

/**
 * @param {{ page, scale, fields, forms, active: boolean, editingId: string|null, onCommit: (field, value) => void, onDone: () => void }} props
 */
const FormFields = ({ page, scale, fields = EMPTY, forms, active, editingId, onCommit, onDone, onEdit }) => {
  if (!fields.length) return null;
  /** Tab: 써넣을 수 있는 글 칸·목록을 읽는 순서로 */
  const moveFrom = (field, step) => {
    const order = fields
      .filter((item) => (item.kind === "text" || item.kind === "choice") && !item.readOnly)
      .map((item) => ({ item, box: fieldBox(page, item.rect) }))
      .sort((a, b) => (Math.abs(a.box.y - b.box.y) > 3 ? a.box.y - b.box.y : a.box.x - b.box.x))
      .map((entry) => entry.item);
    const next = order[order.findIndex((item) => item.id === field.id) + step];
    if (next) onEdit(next.id);
    else onDone();
  };
  return (
    <div className={`form-layer${active ? " is-active" : ""}`}>
      {fields.map((field) => {
        const box = fieldBox(page, field.rect);
        const value = fieldValue(forms, field);
        const changed = Object.hasOwn(forms, field.name);
        const size = fontSizeOf(field, box);
        const style = { left: box.x * scale, top: box.y * scale, width: box.w * scale, height: box.h * scale };
        const editing = editingId === field.id;
        let shown = null;
        if (editing && (field.kind === "text" || field.kind === "choice")) {
          shown = <FieldInput key={field.id} field={field} value={value} size={size * scale} onCommit={(next) => onCommit(field, next)} onDone={onDone} onNext={(step) => moveFrom(field, step)} />;
        } else if (changed) {
          // 원래 칸 모양 위에 새 값을 보인다 (저장하면 PDF에 칸 모양을 새로 그린다)
          // 체크·하나 고르기는 원래 칸 모양(테두리)을 살리고, 원래 켜져 있던 표시만 가린다
          const on = value === field.onValue;
          const wasOn = field.value === field.onValue;
          if (field.kind === "checkbox" || field.kind === "radio") {
            shown = (
              <>
                {wasOn && !on && <span className={`form-hide${field.kind === "radio" ? " is-round" : ""}`} />}
                {on && <span className="form-mark">{field.kind === "checkbox" ? "✓" : "●"}</span>}
              </>
            );
          } else shown = <span className={`form-value${field.multiline ? " is-multiline" : ""}`} style={{ fontSize: size * scale, textAlign: field.align }}>{Array.isArray(value) ? value.join(", ") : value}</span>;
        }
        const title = field.readOnly
          ? `${field.name} (읽기 전용)`
          : field.required && (value === "" || value === null || value === false)
            ? `${field.name} (꼭 채울 칸): 눌러서 써넣어요`
          : field.kind === "checkbox"
            ? `${field.name}: 누르면 체크를 바꿔요`
            : field.kind === "radio"
              ? `${field.name}: 누르면 이것을 골라요`
              : `${field.name}: 눌러서 써넣어요`;
        return (
          <div
            key={field.id}
            className={`form-field kind-${field.kind}${field.readOnly ? " is-readonly" : ""}${field.required && !field.readOnly && (value === "" || value === null || value === false || (Array.isArray(value) && !value.length)) ? " is-required" : ""}${changed ? " is-changed" : ""}${editing ? " is-editing" : ""}${field.kind === "checkbox" || field.kind === "radio" ? " is-toggle" : ""}`}
            data-field-id={field.id}
            title={active ? title : undefined}
            style={field.kind === "checkbox" || field.kind === "radio" ? { ...style, fontSize: Math.min(box.w, box.h) * scale * 0.8 } : style}
          >
            {shown}
          </div>
        );
      })}
    </div>
  );
};

export default memo(FormFields);
