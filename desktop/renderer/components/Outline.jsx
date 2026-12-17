// 옆 막대의 책갈피(목차): PDF에 든 책갈피를 나무 모양으로 보이고, 누르면 그 쪽으로 간다
import { useState } from "react";
import Icon from "./Icon.jsx";

const Entry = ({ entry, depth, onPick }) => {
  const [open, setOpen] = useState(depth === 0);
  const hasChildren = entry.items.length > 0;
  return (
    <li role="treeitem" aria-expanded={hasChildren ? open : undefined}>
      <div className="outline-row" style={{ paddingLeft: 6 + depth * 12 }}>
        {hasChildren ? (
          <button type="button" className="outline-toggle" aria-label={open ? "접기" : "펼치기"} onClick={() => setOpen((value) => !value)}>
            <Icon name={open ? "chevron-down" : "chevron-right"} size="0.9em" />
          </button>
        ) : (
          <span className="outline-toggle" />
        )}
        <button type="button" className="outline-title" title={entry.url || entry.title} disabled={entry.page == null && !entry.url} onClick={() => onPick(entry)}>
          {entry.title}
        </button>
      </div>
      {hasChildren && open && (
        <ul role="group">
          {entry.items.map((child, i) => (
            <Entry key={i} entry={child} depth={depth + 1} onPick={onPick} />
          ))}
        </ul>
      )}
    </li>
  );
};

/**
 * @param {object} props
 * @param {Array<{ title, page, url, items }>} props.items  pdfjs.js outlineOf
 * @param {(entry) => void} props.onPick
 */
const Outline = ({ items, onPick }) => (
  <div className="outline" role="tree" aria-label="책갈피">
    {items.length ? (
      <ul>
        {items.map((entry, i) => (
          <Entry key={i} entry={entry} depth={0} onPick={onPick} />
        ))}
      </ul>
    ) : (
      <p className="outline-empty">이 PDF에는 책갈피가 없어요.</p>
    )}
  </div>
);

export default Outline;
