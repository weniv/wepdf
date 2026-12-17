// 작은 조각들: 색 고르기, 숫자 칸, 떠 있는 메뉴, 대화 상자
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";

/** 색 고르기: 정해 둔 색 + 다른 색(색 창). allowNone이면 "없음"도 고를 수 있다 */
export const ColorPicker = ({ value, colors, onChange, allowNone = false, label }) => (
  <div className="color-picker" role="group" aria-label={label}>
    {allowNone && (
      <button type="button" className={`swatch swatch-none${!value ? " is-active" : ""}`} title="없음" aria-label="없음" onClick={() => onChange(null)} />
    )}
    {colors.map((color) => (
      <button
        key={color}
        type="button"
        className={`swatch${value?.toLowerCase() === color ? " is-active" : ""}`}
        style={{ background: color }}
        title={color}
        aria-label={color}
        onClick={() => onChange(color)}
      />
    ))}
    <label className="swatch swatch-custom" title="다른 색">
      <input type="color" value={value || "#000000"} onChange={(event) => onChange(event.target.value)} aria-label="다른 색" />
    </label>
  </div>
);

/** 숫자 칸 (− 값 +). 칸에 직접 써도 된다 */
export const NumberField = ({ value, onChange, min, max, step = 1, unit = "", label, width = 44 }) => {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = (next) => {
    const number = Math.min(max, Math.max(min, Number(next)));
    if (Number.isFinite(number)) onChange(Math.round(number * 10) / 10);
    else setDraft(String(value));
  };
  return (
    <div className="number-field" aria-label={label}>
      <button type="button" className="number-step" onClick={() => commit(value - step)} aria-label={`${label} 줄이기`}>
        <Icon name="minus" size="1em" />
      </button>
      <input
        style={{ width }}
        value={draft}
        inputMode="decimal"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") commit(draft);
          if (event.key === "ArrowUp") commit(value + step);
          if (event.key === "ArrowDown") commit(value - step);
        }}
        aria-label={label}
      />
      {unit && <span className="number-unit">{unit}</span>}
      <button type="button" className="number-step" onClick={() => commit(value + step)} aria-label={`${label} 늘리기`}>
        <Icon name="plus" size="1em" />
      </button>
    </div>
  );
};

/** 떠 있는 메뉴 (오른쪽 단추 메뉴 등). items: [{ label, icon, onClick, disabled } | { separator: true }] */
export const ContextMenu = ({ x, y, items, onClose }) => {
  const ref = useRef(null);
  const [position, setPosition] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const rect = ref.current.getBoundingClientRect();
    setPosition({ left: Math.min(x, window.innerWidth - rect.width - 8), top: Math.min(y, window.innerHeight - rect.height - 8) });
  }, [x, y]);
  useEffect(() => {
    const close = (event) => {
      if (!ref.current?.contains(event.target)) onClose();
    };
    const onKey = (event) => event.key === "Escape" && onClose();
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="context-menu" role="menu" style={position}>
      {items.map((item, i) =>
        item.separator ? (
          <div key={i} className="context-separator" role="separator" />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            className="context-item"
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onClick();
            }}
          >
            {item.icon ? <Icon name={item.icon} size="1.1em" /> : <span className="context-icon-space" />}
            <span>{item.label}</span>
            {item.hint && <span className="context-hint">{item.hint}</span>}
          </button>
        )
      )}
    </div>
  );
};

/** 창 가운데 대화 상자. Esc나 바깥을 누르면 onClose */
export const Dialog = ({ title, children, onClose, actions, width = 420 }) => {
  const ref = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    const first = ref.current.querySelector("input, select, button.primary, button");
    first?.focus();
    return () => previous?.focus?.();
  }, []);
  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ width: `min(${width}px, calc(100vw - 32px))` }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") onClose();
        }}
      >
        <h2 className="dialog-title">{title}</h2>
        <div className="dialog-body">{children}</div>
        {actions && <div className="dialog-actions">{actions}</div>}
      </div>
    </div>
  );
};
