// 가운데 편집 화면: 쪽을 위에서 아래로 이어 보이고, 화면에 들어온 쪽만 pdf.js로 그린다.
// 확대·축소는 마우스 아래(메뉴로 하면 화면 가운데)의 자리가 그대로 있게 한다.
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import Overlay from "./Overlay.jsx";
import { displayBoxOf, displaySize, totalRotation } from "../lib/geometry.js";
import { renderPage } from "../lib/pdfjs.js";
import { useDisplaySource } from "../lib/previews.js";

/** 1pt를 화면 몇 px로 보이는지 (배율 100%일 때) */
export const PX_PER_PT = 96 / 72;
const PAGE_GAP = 20;
const PADDING = 28;
// 그리는 canvas의 최대 픽셀 수 (아주 크게 확대해도 메모리가 넘치지 않게)
const MAX_CANVAS_PIXELS = 24_000_000;
const EMPTY = [];

/** 상자(화면 px) 바로 바깥의 쪽 그림에서 가장 많이 보이는 색. 지운 자리를 잠깐 덮을 때 바탕색으로 쓴다 */
const backgroundAround = (canvas, box) => {
  try {
    const ratio = canvas.width / (canvas.clientWidth || 1);
    const context = canvas.getContext("2d");
    const gap = 3;
    const points = [];
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      points.push([box.x + box.w * t, box.y - gap], [box.x + box.w * t, box.y + box.h + gap]);
    }
    points.push([box.x - gap, box.y + box.h / 2], [box.x + box.w + gap, box.y + box.h / 2]);
    const counts = new Map();
    for (const [x, y] of points) {
      const px = Math.min(canvas.width - 1, Math.max(0, Math.round(x * ratio)));
      const py = Math.min(canvas.height - 1, Math.max(0, Math.round(y * ratio)));
      const [r, g, b] = context.getImageData(px, py, 1, 1).data;
      const key = `${r},${g},${b}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const [best] = [...counts].sort((a, b) => b[1] - a[1])[0];
    return `rgb(${best})`;
  } catch {
    return "#fff";
  }
};

const PageView = memo(({ page, number, scale, visible, selectedIds, editingId, editingMode, hits, onError }) => {
  const canvasRef = useRef(null);
  const [drawn, setDrawn] = useState(false);
  const { width, height } = displaySize(page);
  const rotation = totalRotation(page);
  // 원래 글자를 지운 쪽은 지운 모양으로 그린다 (previews.js)
  const shown = useDisplaySource(page);
  // 그려 둔 쪽 그림에 이미 지워져 있는 자리
  const [drawnErase, setDrawnErase] = useState(EMPTY);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !page.src) return undefined;
    if (!visible) {
      // 멀리 간 쪽은 그림을 버려 메모리를 아낀다
      canvas.width = 0;
      canvas.height = 0;
      setDrawn(false);
      return undefined;
    }
    let renderScale = scale * (window.devicePixelRatio || 1);
    const pixels = page.base.w * page.base.h * renderScale * renderScale;
    if (pixels > MAX_CANVAS_PIXELS) renderScale *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
    const task = renderPage(shown.src, shown.index, canvas, { scale: renderScale, rotation });
    task.promise
      .then(() => {
        setDrawn(true);
        setDrawnErase(shown.erase);
      })
      .catch((error) => onError?.(error));
    return () => task.cancel();
  }, [visible, page.src, shown.src, shown.index, shown.erase, page.base, scale, rotation, onError]);

  // 글자 고치기로 지운 자리는 지운 쪽 그림이 준비될 때까지 바탕색으로 덮어 둔다 (원래 글자와 새 글이 겹쳐 보이지 않게)
  const patches = useMemo(() => {
    const canvas = canvasRef.current;
    if (!drawn || !canvas || !page.erase?.length) return EMPTY;
    const done = new Set(drawnErase.map((part) => part.id));
    return page.erase
      .filter((part) => !done.has(part.id))
      .map((part) => {
        const box = displayBoxOf(page, part.rect);
        const px = { x: (box.x - 1) * scale, y: (box.y - 1) * scale, w: (box.w + 2) * scale, h: (box.h + 2) * scale };
        return { id: part.id, ...px, color: backgroundAround(canvas, px) };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, drawnErase, page.erase, scale, rotation]);

  return (
    <div
      className={`page${page.src && !drawn ? " is-loading" : ""}`}
      data-page-key={page.key}
      data-page-number={number}
      style={{ width: width * scale, height: height * scale }}
    >
      {page.src && <canvas ref={canvasRef} className="page-canvas" />}
      {patches.map((patch) => (
        <div key={patch.id} className="erase-patch" style={{ left: patch.x, top: patch.y, width: patch.w, height: patch.h, background: patch.color }} />
      ))}
      <Overlay page={page} scale={scale} visible={visible} selectedIds={selectedIds} editingId={editingId} editingMode={editingMode} hits={hits} />
    </div>
  );
});
PageView.displayName = "PageView";

/**
 * @param {object} props
 * @param {object[]} props.pages
 * @param {number} props.zoom  배율 (1 = 100%)
 * @param {(zoom: number) => void} props.onZoom
 * @param {{ pageKey, ids }} props.selection
 * @param {{ pageKey, id, mode } | null} props.editing
 * @param {Record<string, object[]>} props.hits  쪽 key → 찾은 자리
 * @param {(key: string) => void} props.onCurrentChange  화면 가운데에 있는 쪽이 바뀌었다
 */
const Viewer = forwardRef(({ pages, zoom, onZoom, selection, editing, hits, onCurrentChange, onError, children }, ref) => {
  const scrollRef = useRef(null);
  const anchorRef = useRef(null);
  const [visible, setVisible] = useState(() => new Set());
  const scale = zoom * PX_PER_PT;
  const currentRef = useRef(null);

  const pageElement = (key) => scrollRef.current?.querySelector(`[data-page-key="${key}"]`);

  /** 이 화면 점(client)이 가리키는 쪽 자리 (pt) */
  const anchorAt = useCallback(
    (clientX, clientY) => {
      const elements = [...scrollRef.current.querySelectorAll("[data-page-key]")];
      if (!elements.length) return null;
      let best = elements[0];
      for (const element of elements) {
        const rect = element.getBoundingClientRect();
        if (rect.top <= clientY) best = element;
        if (rect.bottom >= clientY) break;
      }
      const rect = best.getBoundingClientRect();
      return { key: best.dataset.pageKey, x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale, clientX, clientY };
    },
    [scale]
  );

  const zoomTo = useCallback(
    (next, clientPoint) => {
      const container = scrollRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const [cx, cy] = clientPoint || [rect.left + rect.width / 2, rect.top + rect.height / 2];
      anchorRef.current = anchorAt(cx, cy);
      onZoom(Math.min(8, Math.max(0.1, next)));
    },
    [anchorAt, onZoom]
  );

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (!anchor) return;
    const element = pageElement(anchor.key);
    if (!element) return;
    const rect = element.getBoundingClientRect();
    scrollRef.current.scrollLeft += rect.left + anchor.x * scale - anchor.clientX;
    scrollRef.current.scrollTop += rect.top + anchor.y * scale - anchor.clientY;
  }, [scale]);

  useImperativeHandle(
    ref,
    () => ({
      zoomTo,
      /** 쪽으로 옮긴다. y(pt)를 주면 그 자리가 보이게 */
      scrollToPage: (key, { y = null, smooth = false } = {}) => {
        const element = pageElement(key);
        const container = scrollRef.current;
        if (!element || !container) return;
        const top = element.offsetTop - PAGE_GAP / 2;
        const target = y == null ? top : element.offsetTop + y * scale - container.clientHeight / 3;
        container.scrollTo({ top: Math.max(0, target), behavior: smooth ? "smooth" : "auto" });
      },
      /** 그 쪽(없으면 첫 쪽)의 폭에 맞춘 배율, 쪽 전체가 보이는 배율 */
      fitZoom: (mode, key) => {
        const container = scrollRef.current;
        if (!container || !pages.length) return zoom;
        const page = pages.find((item) => item.key === key) || pages[0];
        const { width, height } = displaySize(page);
        if (mode === "width") return (container.clientWidth - PADDING * 2 - 16) / (width * PX_PER_PT);
        return Math.min((container.clientWidth - PADDING * 2) / (width * PX_PER_PT), (container.clientHeight - PADDING * 2) / (height * PX_PER_PT));
      },
      /** 화면 가운데에 보이는 쪽 자리 (붙여넣기·그림 넣기 자리) */
      visibleCenter: () => {
        const rect = scrollRef.current.getBoundingClientRect();
        return anchorAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
      },
      element: () => scrollRef.current,
    }),
    [zoomTo, anchorAt, pages, scale, zoom]
  );

  // 화면 가까이 온 쪽만 그린다
  useEffect(() => {
    const container = scrollRef.current;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible((previous) => {
          const next = new Set(previous);
          for (const entry of entries) {
            const key = entry.target.dataset.pageKey;
            if (entry.isIntersecting) next.add(key);
            else next.delete(key);
          }
          return next;
        });
      },
      { root: container, rootMargin: "120% 60%" }
    );
    container.querySelectorAll("[data-page-key]").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [pages]);

  // 화면 가운데 쪽 알리기
  const reportCurrent = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const anchor = anchorAt(rect.left + rect.width / 2, rect.top + rect.height * 0.4);
    if (anchor && anchor.key !== currentRef.current) {
      currentRef.current = anchor.key;
      onCurrentChange(anchor.key);
    }
  }, [anchorAt, onCurrentChange]);

  useEffect(() => {
    reportCurrent();
  }, [pages, scale, reportCurrent]);

  useEffect(() => {
    const container = scrollRef.current;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(reportCurrent);
    };
    // Ctrl+휠: 마우스 아래를 기준으로 확대·축소 (터치패드의 작은 신호는 조금씩)
    const onWheel = (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY;
      const factor = Math.exp(-delta * (Math.abs(delta) >= 50 ? 0.0018 : 0.006));
      zoomTo(zoom * Math.min(1.25, Math.max(0.8, factor)), [event.clientX, event.clientY]);
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      container.removeEventListener("scroll", onScroll);
      container.removeEventListener("wheel", onWheel);
      cancelAnimationFrame(frame);
    };
  }, [reportCurrent, zoomTo, zoom]);

  // 손으로 끌어 넘기기: Space를 누른 채 끌거나 가운데 단추로 끈다. 도구는 그대로 둔다
  const [spaceDown, setSpaceDown] = useState(false);
  const panRef = useRef(null);
  useEffect(() => {
    const typing = (target) => target instanceof Element && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
    const onKeyDown = (event) => {
      if (event.code !== "Space" || event.ctrlKey || event.metaKey || event.altKey || typing(event.target) || document.querySelector(".dialog")) return;
      // 단추·쪽 목록 등에 초점이 있으면 Space는 그 단추를 누르는 글쇠다 (손 도구는 보기 영역에서만)
      const target = event.target instanceof Element ? event.target : null;
      if (target && target !== document.body && !target.closest(".viewer")) return;
      // 스페이스로 화면이 한 쪽씩 내려가지 않게 한다
      event.preventDefault();
      if (!event.repeat) setSpaceDown(true);
    };
    const onKeyUp = (event) => {
      if (event.code === "Space") setSpaceDown(false);
    };
    const onBlur = () => setSpaceDown(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
  const onPanStart = (event) => {
    if (!(event.button === 1 || (event.button === 0 && spaceDown))) return;
    // 쪽 위의 도구(고르기·그리기)로 가지 않게 여기서 받는다
    event.preventDefault();
    event.stopPropagation();
    const container = scrollRef.current;
    panRef.current = { x: event.clientX, y: event.clientY, left: container.scrollLeft, top: container.scrollTop };
    try {
      container.setPointerCapture(event.pointerId);
    } catch {
      // 이미 끝난 포인터
    }
  };
  const onPanMove = (event) => {
    const pan = panRef.current;
    if (!pan) return;
    event.stopPropagation();
    scrollRef.current.scrollLeft = pan.left - (event.clientX - pan.x);
    scrollRef.current.scrollTop = pan.top - (event.clientY - pan.y);
  };
  const onPanEnd = (event) => {
    if (!panRef.current) return;
    panRef.current = null;
    event.stopPropagation();
    if (scrollRef.current.hasPointerCapture(event.pointerId)) scrollRef.current.releasePointerCapture(event.pointerId);
  };

  return (
    <div
      ref={scrollRef}
      className={`viewer${spaceDown ? " can-pan" : ""}`}
      tabIndex={-1}
      onPointerDownCapture={onPanStart}
      onPointerMoveCapture={onPanMove}
      onPointerUpCapture={onPanEnd}
      onPointerCancelCapture={onPanEnd}
      onMouseDownCapture={(event) => event.button === 1 && event.preventDefault()}
      onAuxClick={(event) => event.button === 1 && event.preventDefault()}
    >
      {children}
      <div className="viewer-pages" style={{ gap: PAGE_GAP, padding: PADDING }}>
        {pages.map((page, i) => (
          <PageView
            key={page.key}
            page={page}
            number={i + 1}
            scale={scale}
            visible={visible.has(page.key)}
            selectedIds={selection.pageKey === page.key ? selection.ids : EMPTY}
            editingId={editing?.pageKey === page.key ? editing.id : null}
            editingMode={editing?.pageKey === page.key ? editing.mode : false}
            hits={hits[page.key] || EMPTY}
            onError={onError}
          />
        ))}
      </div>
    </div>
  );
});
Viewer.displayName = "Viewer";

export default Viewer;
