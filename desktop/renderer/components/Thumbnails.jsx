// 왼쪽 쪽 목록: 작은 쪽 그림. 눌러서 옮겨 가고, Ctrl·Shift로 여럿 고르고, 끌어서 순서를 바꾼다.
// 순서를 바꿀 때와 파일을 끌어다 넣을 때는 넣을 자리에 파란 막대를 보인다 (그라데이션 없음).
import { memo, useEffect, useRef, useState } from "react";
import ItemView from "./ItemView.jsx";
import { redactTextItems } from "../lib/redactText.js";
import { displaySize, totalRotation } from "../lib/geometry.js";
import { renderPage } from "../lib/pdfjs.js";
import { useDisplaySource } from "../lib/previews.js";

const THUMB_WIDTH = 132;
const THUMB_MAX_HEIGHT = 176;
const DRAG_START = 5;
const EMPTY = new Set();

// 쪽 목록 그림은 편집 화면보다 늦게, 하나씩 그린다
const queue = [];
let running = false;
const pump = async () => {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    if (job.cancelled) continue;
    job.task = job.start();
    await job.task.promise.catch(() => {});
  }
  running = false;
};
const schedule = (start) => {
  const job = { start, cancelled: false, task: null };
  queue.push(job);
  setTimeout(pump, 30);
  return () => {
    job.cancelled = true;
    job.task?.cancel();
  };
};

export const thumbScale = (page) => {
  const { width, height } = displaySize(page);
  return Math.min(THUMB_WIDTH / width, THUMB_MAX_HEIGHT / height);
};

const Thumb = memo(({ page, number, active, selected, visible }) => {
  const canvasRef = useRef(null);
  const scale = thumbScale(page);
  const { width, height } = displaySize(page);
  const rotation = totalRotation(page);
  const shown = useDisplaySource(page);
  useEffect(() => {
    if (!visible || !page.src) return undefined;
    const ratio = window.devicePixelRatio || 1;
    return schedule(() => renderPage(shown.src, shown.index, canvasRef.current, { scale: scale * ratio, rotation }));
  }, [visible, page.src, shown.src, shown.index, scale, rotation]);
  return (
    <div className={`thumb${active ? " is-current" : ""}${selected ? " is-selected" : ""}`} data-thumb-key={page.key}>
      <div className="thumb-paper" style={{ width: width * scale, height: height * scale }}>
        {page.src && <canvas ref={canvasRef} className="page-canvas" />}
        <div className="thumb-items">
          {redactTextItems(page.items).items.map((item) => (
            <ItemView key={item.id} item={item} page={page} scale={scale} />
          ))}
        </div>
      </div>
      <span className="thumb-number">{number}</span>
    </div>
  );
});
Thumb.displayName = "Thumb";

/**
 * @param {object} props
 * @param {object[]} props.pages
 * @param {string} props.currentKey  편집 화면에 보이는 쪽
 * @param {Set<string>} props.selected  고른 쪽
 * @param {(keys: string[], anchor?: string) => void} props.onSelect
 * @param {(key: string) => void} props.onOpen  눌러서 그 쪽으로
 * @param {(keys: string[], to: number) => void} props.onMove
 * @param {(paths: string[], at: number) => void} props.onDropFiles
 * @param {(event, key) => void} props.onContextMenu
 */
const Thumbnails = ({ pages, currentKey, selected = EMPTY, onSelect, onOpen, onMove, onDropFiles, onContextMenu, onKeyDown, onFocusChange }) => {
  const listRef = useRef(null);
  const dragRef = useRef(null);
  const anchorRef = useRef(null);
  const [visible, setVisible] = useState(() => new Set());
  const [drop, setDrop] = useState(null);
  const [ghost, setGhost] = useState(null);

  useEffect(() => {
    const list = listRef.current;
    const observer = new IntersectionObserver(
      (entries) =>
        setVisible((previous) => {
          const next = new Set(previous);
          for (const entry of entries) {
            if (entry.isIntersecting) next.add(entry.target.dataset.thumbKey);
            else next.delete(entry.target.dataset.thumbKey);
          }
          return next;
        }),
      { root: list, rootMargin: "300px 0px" }
    );
    list.querySelectorAll("[data-thumb-key]").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [pages]);

  // 편집 화면에서 쪽이 바뀌면 목록에서도 보이게
  useEffect(() => {
    const element = listRef.current?.querySelector(`[data-thumb-key="${currentKey}"]`);
    element?.scrollIntoView({ block: "nearest" });
  }, [currentKey]);

  /** 끌고 있는 자리 → 넣을 자리(0…쪽 수)와 파란 막대의 y */
  const dropAt = (clientY) => {
    const list = listRef.current;
    const thumbs = [...list.querySelectorAll("[data-thumb-key]")];
    const listRect = list.getBoundingClientRect();
    let index = thumbs.length;
    for (let i = 0; i < thumbs.length; i += 1) {
      const rect = thumbs[i].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        index = i;
        break;
      }
    }
    const reference = thumbs[Math.min(index, thumbs.length - 1)]?.getBoundingClientRect();
    const y = !reference ? 8 : index < thumbs.length ? reference.top - 5 : reference.bottom + 5;
    return { index, y: y - listRect.top + list.scrollTop };
  };

  const autoScroll = (clientY) => {
    const list = listRef.current;
    const rect = list.getBoundingClientRect();
    if (clientY < rect.top + 40) list.scrollTop -= 12;
    else if (clientY > rect.bottom - 40) list.scrollTop += 12;
  };

  const onPointerDown = (event) => {
    const key = event.target.closest("[data-thumb-key]")?.dataset.thumbKey;
    if (!key || event.button !== 0) return;
    listRef.current.focus({ preventScroll: true });
    const keys = pages.map((page) => page.key);
    if (event.shiftKey && anchorRef.current) {
      const [a, b] = [keys.indexOf(anchorRef.current), keys.indexOf(key)].sort((x, y) => x - y);
      onSelect(keys.slice(a, b + 1));
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      anchorRef.current = key;
      onSelect(keys.filter((item) => next.has(item)));
      return;
    }
    dragRef.current = { key, x: event.clientX, y: event.clientY, dragging: false, pointerId: event.pointerId };
  };

  const onPointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (!drag.dragging) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_START) return;
      drag.dragging = true;
      drag.keys = selected.has(drag.key) ? pages.filter((page) => selected.has(page.key)).map((page) => page.key) : [drag.key];
      try {
        listRef.current.setPointerCapture(drag.pointerId);
      } catch {
        // 포인터가 이미 끝났으면 잡지 않는다
      }
    }
    autoScroll(event.clientY);
    setDrop(dropAt(event.clientY));
    setGhost({ x: event.clientX, y: event.clientY, count: drag.keys.length });
  };

  const onPointerUp = (event) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (!drag.dragging) {
      anchorRef.current = drag.key;
      onSelect([drag.key]);
      onOpen(drag.key);
      return;
    }
    if (listRef.current.hasPointerCapture(event.pointerId)) listRef.current.releasePointerCapture(event.pointerId);
    const target = dropAt(event.clientY);
    setDrop(null);
    setGhost(null);
    onMove(drag.keys, target.index);
  };

  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");

  return (
    <aside className="thumbs-panel" aria-label="쪽 목록">
      <div
        ref={listRef}
        className="thumbs"
        tabIndex={0}
        onFocus={() => onFocusChange?.(true)}
        onBlur={() => onFocusChange?.(false)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
          setDrop(null);
          setGhost(null);
        }}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => {
          const key = event.target.closest("[data-thumb-key]")?.dataset.thumbKey;
          if (!key) return;
          event.preventDefault();
          if (!selected.has(key)) {
            anchorRef.current = key;
            onSelect([key]);
          }
          onContextMenu(event, key);
        }}
        onDragOver={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
          autoScroll(event.clientY);
          setDrop(dropAt(event.clientY));
        }}
        onDragLeave={(event) => {
          if (!listRef.current.contains(event.relatedTarget)) setDrop(null);
        }}
        onDrop={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.stopPropagation();
          const target = dropAt(event.clientY);
          setDrop(null);
          const paths = [...event.dataTransfer.files].map((file) => window.wenotePdf.pathForFile(file)).filter(Boolean);
          if (paths.length) onDropFiles(paths, target.index);
        }}
      >
        {pages.map((page, i) => (
          <Thumb key={page.key} page={page} number={i + 1} active={page.key === currentKey} selected={selected.has(page.key)} visible={visible.has(page.key)} />
        ))}
        {drop && <div className="drop-bar" style={{ top: drop.y }} />}
      </div>
      {ghost && (
        <div className="thumb-ghost" style={{ left: ghost.x + 12, top: ghost.y + 8 }}>
          {ghost.count > 1 ? `${ghost.count}쪽 옮기기` : "쪽 옮기기"}
        </div>
      )}
    </aside>
  );
};

export default Thumbnails;
