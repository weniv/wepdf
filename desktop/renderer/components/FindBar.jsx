// 찾기 막대 (Ctrl+F): PDF 글자에서 찾는다. Enter·F3은 다음, Shift+Enter·Shift+F3은 이전.
// 바꾸기(Ctrl+H)를 펼치면 찾은 자리가 든 줄을 원래 글자 고치기와 같은 방법으로 고친다
import { useEffect, useRef } from "react";
import Icon from "./Icon.jsx";

const FindBar = ({ query, onQuery, count, index, searching, onStep, onClose, replaceOpen = false, onToggleReplace, replacement = "", onReplacement, onReplace, onReplaceAll, readOnly = false, replacing = false }) => {
  const inputRef = useRef(null);
  const replaceRef = useRef(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  useEffect(() => {
    if (replaceOpen && query) replaceRef.current?.focus();
    // 바꾸기를 펼칠 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replaceOpen]);
  const keys = (event, onEnter) => {
    event.stopPropagation();
    // 한글 조합 중 Enter는 조합을 끝내는 글쇠다 (Mac은 이때 keydown이 한 번 더 온다)
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" || event.key === "F3") {
      event.preventDefault();
      if (event.key === "Enter" && onEnter) onEnter(event);
      else onStep(event.shiftKey ? -1 : 1);
    }
    if (event.key === "Escape") onClose();
  };
  return (
    <div className={`find-bar${replaceOpen ? " is-replace" : ""}`} role="search">
      <div className="find-row">
        <button type="button" className="icon-button" title="바꾸기 (Ctrl+H)" aria-label="바꾸기 펼치기" aria-expanded={replaceOpen} onClick={onToggleReplace}>
          <Icon name={replaceOpen ? "chevron-down" : "chevron-right"} size="1.1em" />
        </button>
        <Icon name="magnifying-glass" size="1.1em" />
        <input ref={inputRef} value={query} placeholder="PDF에서 찾기" aria-label="찾을 말" onChange={(event) => onQuery(event.target.value)} onKeyDown={(event) => keys(event)} />
        <span className="find-count">{searching ? "찾는 중…" : query ? (count ? `${index + 1} / ${count}` : "없음") : ""}</span>
        <button type="button" className="icon-button" title="이전 (Shift+Enter)" aria-label="이전" disabled={!count} onClick={() => onStep(-1)}>
          <Icon name="chevron-up" size="1.1em" />
        </button>
        <button type="button" className="icon-button" title="다음 (Enter)" aria-label="다음" disabled={!count} onClick={() => onStep(1)}>
          <Icon name="chevron-down" size="1.1em" />
        </button>
        <button type="button" className="icon-button" title="닫기 (Esc)" aria-label="찾기 닫기" onClick={onClose}>
          <Icon name="x-mark" size="1.1em" />
        </button>
      </div>
      {replaceOpen && (
        <div className="find-row">
          <span className="find-indent" />
          <Icon name="arrows-right-left" size="1.1em" />
          <input
            ref={replaceRef}
            value={replacement}
            placeholder="바꿀 말 (비우면 지워요)"
            aria-label="바꿀 말"
            onChange={(event) => onReplacement(event.target.value)}
            onKeyDown={(event) => keys(event, () => !readOnly && !replacing && count && onReplace())}
          />
          <button type="button" className="button" title="지금 찾은 자리를 바꾸고 다음으로 (Enter)" disabled={!count || readOnly || replacing} onClick={onReplace}>
            바꾸기
          </button>
          <button type="button" className="button" title="찾은 자리를 모두 바꿔요 (실행 취소 한 번으로 되돌려요)" disabled={!count || readOnly || replacing} onClick={onReplaceAll}>
            모두 바꾸기
          </button>
        </div>
      )}
    </div>
  );
};

export default FindBar;
