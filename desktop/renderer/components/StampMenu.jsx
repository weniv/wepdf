// 그림·도장 고르기: 도장 목록(사용자 데이터 폴더 stamps/)에서 고르거나 그림 파일을 연다.
// 파일에서 고른 그림은 도장 목록에도 넣어 다음에 바로 쓸 수 있다.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";

const StampMenu = ({ anchor, onPick, onPickFile, onSignature, onChart, onClose }) => {
  const ref = useRef(null);
  const [stamps, setStamps] = useState(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useEffect(() => {
    let urls = [];
    let live = true;
    window.wenotePdf.stamps
      .list()
      .catch(() => [])
      .then((list) => {
        if (!live) return;
        const items = list.map((stamp) => {
          const url = URL.createObjectURL(new Blob([stamp.bytes]));
          urls.push(url);
          return { ...stamp, url };
        });
        setStamps(items);
      });
    return () => {
      live = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  useLayoutEffect(() => {
    const rect = anchor?.getBoundingClientRect();
    if (!rect) return;
    const width = ref.current.offsetWidth;
    setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: rect.bottom + 6 });
  }, [anchor]);

  useEffect(() => {
    const close = (event) => {
      if (!ref.current?.contains(event.target) && !anchor?.contains(event.target)) onClose();
    };
    const onKey = (event) => event.key === "Escape" && onClose();
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [anchor, onClose]);

  const remove = async (event, id) => {
    event.stopPropagation();
    await window.wenotePdf.stamps.remove(id);
    setStamps((list) => list.filter((stamp) => stamp.id !== id));
  };

  return (
    <div ref={ref} className="stamp-menu" style={position} role="dialog" aria-label="그림·도장 고르기">
      <div className="stamp-menu-head">
        <strong>도장·그림</strong>
        <span>투명 PNG 도장은 글자 위에 찍어도 글자가 보여요.</span>
      </div>
      <div className="stamp-grid">
        {stamps === null && <p className="stamp-empty">불러오는 중…</p>}
        {stamps?.length === 0 && <p className="stamp-empty">아직 넣은 도장이 없어요.</p>}
        {stamps?.map((stamp) => (
          <div key={stamp.id} className="stamp-cell">
            <button type="button" className="stamp" title={stamp.name} onClick={() => onPick(stamp)}>
              <img src={stamp.url} alt={stamp.name} draggable={false} />
              <span>{stamp.name}</span>
            </button>
            <button type="button" className="stamp-remove" title="목록에서 빼기" aria-label={`${stamp.name} 목록에서 빼기`} onClick={(event) => remove(event, stamp.id)}>
              <Icon name="x-mark" size="0.9em" />
            </button>
          </div>
        ))}
      </div>
      <div className="stamp-actions">
        <button type="button" className="button" onClick={onPickFile}>
          <Icon name="folder-open" size="1.1em" />
          그림 파일에서…
        </button>
        <button type="button" className="button" onClick={onSignature}>
          <Icon name="pencil" size="1.1em" />
          서명 그리기…
        </button>
        <button type="button" className="button" onClick={onChart}>
          <Icon name="chart-bar" size="1.1em" />
          차트 만들기…
        </button>
      </div>
    </div>
  );
};

export default StampMenu;
