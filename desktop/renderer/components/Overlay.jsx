// 쪽 하나 위의 편집 층: 덧붙인 것을 그리고, 고르기·옮기기·크기 바꾸기·새로 만들기(도구)를 마우스로 받는다.
// 좌표는 화면 틀(pt)로 다루고, 고칠 때만 기본 틀 값으로 바꾼다 (geometry.js).
import { memo, useEffect, useMemo, useRef, useState } from "react";
import ItemView from "./ItemView.jsx";
import FormFields, { fieldBox, fieldValue } from "./FormFields.jsx";
import { useEditor } from "./editorContext.js";
import { boxFromPoints, clampBox, displayBoxOf, displaySize, intersects, itemBox, newItemPlace, normalizeAngle, placeItem, toBase, toDisplay, totalRotation } from "../lib/geometry.js";
import { lineBoxAt } from "../lib/textLines.js";
import { layoutText } from "../lib/textLayout.js";
import { BOX_TOOLS, linePlace, makeBoxItem, makeInk, snapAngle } from "../lib/tools.js";
import { newId } from "../lib/docState.js";
import { eraseKey } from "../lib/previews.js";
import { itemBaseBox, isRedact, mostlyCovered, redactTextItems } from "../lib/redactText.js";

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const CORNERS = ["nw", "ne", "se", "sw"];
// 글 상자: 모서리는 글자 크기, 옆(e·w)은 줄 바꿈 폭
const TEXT_HANDLES = ["nw", "ne", "se", "sw", "e", "w"];
const MIN_SIZE = 4;
const CLICK_SLOP = 3;
const EMPTY = [];

/** 상자의 손잡이를 끈 만큼 크기를 바꾼다. keepAspect면 모서리에서 비율을 지킨다 */
export const resizeBox = (start, handle, dx, dy, keepAspect) => {
  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;
  if (handle.includes("w")) left = Math.min(right - MIN_SIZE, left + dx);
  if (handle.includes("e")) right = Math.max(left + MIN_SIZE, right + dx);
  if (handle.includes("n")) top = Math.min(bottom - MIN_SIZE, top + dy);
  if (handle.includes("s")) bottom = Math.max(top + MIN_SIZE, bottom + dy);
  if (keepAspect && handle.length === 2 && start.w > 0 && start.h > 0) {
    const ratio = start.w / start.h;
    let w = right - left;
    let h = bottom - top;
    if (w / h > ratio) w = h * ratio;
    else h = w / ratio;
    if (handle.includes("w")) left = right - w;
    else right = left + w;
    if (handle.includes("n")) top = bottom - h;
    else bottom = top + h;
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
};

/** 선의 두 끝점 (화면 틀) */
const lineEnds = (item, page) => {
  const box = itemBox(item, page);
  const rad = (box.turn * Math.PI) / 180;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return (item.points || []).map(([x, y]) => {
    const lx = x - item.nw / 2;
    const ly = y - item.nh / 2;
    return [cx + lx * Math.cos(rad) - ly * Math.sin(rad), cy + lx * Math.sin(rad) + ly * Math.cos(rad)];
  });
};

const Overlay = ({ page, scale, visible = true, selectedIds = EMPTY, editingId = null, editingMode = false, hits = EMPTY }) => {
  const editor = useEditor();
  const { tool, styles } = editor;
  const rootRef = useRef(null);
  const gestureRef = useRef(null);
  const [preview, setPreviewState] = useState(null);
  // 놓는 순간(pointerup)에는 마지막 미리보기가 아직 그려지기 전일 수 있어 ref로도 들고 있는다
  const previewRef = useRef(null);
  const setPreview = (value) => {
    previewRef.current = value;
    setPreviewState(value);
  };
  const size = displaySize(page);
  // 가리기 상자가 지운 글자·그림 자리가 바뀌면 쪽 글자·그림을 다시 읽는다
  const coverKey = eraseKey(page);
  // 원래 글자 고치기: 누를 줄을 미리 보인다 (쪽 글자 조각은 도구를 고를 때 한 번 읽는다)
  const [runs, setRuns] = useState(null);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    setHover(null);
    if (tool !== "retype" || !page.src) return undefined;
    let live = true;
    editor.textRuns(page).then((list) => live && setRuns(list));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, page.src, page.index, page.erase, coverKey]);
  const lineAt = (point) => {
    if (!runs) return null;
    const R = totalRotation(page);
    const line = lineBoxAt(runs, toBase(R, page.base.w, page.base.h, point[0], point[1]));
    if (!line) return null;
    const [ax, ay] = toDisplay(R, page.base.w, page.base.h, line.x, line.y);
    const [bx, by] = toDisplay(R, page.base.w, page.base.h, line.x + line.w, line.y + line.h);
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by) };
  };
  // PDF에 그려진 그림: 고르기 도구로 올려 보면 테두리를 보이고, 누르면 떼어 내 옮길 수 있게 한다
  const [pdfImages, setPdfImages] = useState(EMPTY);
  useEffect(() => {
    // 쪽이 적은 문서는 양식 칸처럼 바로 읽는다 (화면 가까이 오기 전에 눌러도 떼어 낼 수 있게)
    if (tool !== "select" || (!visible && !editor.eagerFields) || !page.src) return undefined;
    let live = true;
    editor.pdfImages(page).then((list) => live && setPdfImages(list.length ? list : EMPTY));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, visible, page.src, page.index, page.erase, coverKey, editor.eagerFields]);
  /** 화면 점 아래의 PDF 그림 (겹치면 나중에 그린 것) */
  const pdfImageAt = (point) => {
    if (tool !== "select" || !pdfImages.length) return null;
    const [bx, by] = toBase(totalRotation(page), page.base.w, page.base.h, point[0], point[1]);
    return pdfImages.findLast((image) => bx >= image.box.x && bx <= image.box.x + image.box.w && by >= image.box.y && by <= image.box.y + image.box.h) || null;
  };
  const liftingRef = useRef(false);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  // 양식 칸 (처음 연 PDF의 쪽에만 있다. 화면 가까이 온 쪽만 한 번 읽는다)
  const [fields, setFields] = useState(EMPTY);
  const fieldsFor = useRef(null);
  useEffect(() => {
    const key = `${page.src}:${page.index}`;
    if (!page.src) {
      fieldsFor.current = null;
      setFields(EMPTY);
      return undefined;
    }
    // 쪽이 적은 문서는 바로, 많은 문서는 화면 가까이 온 쪽만
    if ((!visible && !editor.eagerFields) || fieldsFor.current === key) return undefined;
    let live = true;
    editor.fieldsOf(page).then((list) => {
      if (!live) return;
      fieldsFor.current = key;
      setFields(list.length ? list : EMPTY);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.src, page.index, visible, editor.eagerFields]);
  const formEditingId = editor.formEditing?.pageKey === page.key ? editor.formEditing.id : null;
  // 메모(PDF 주석): 올려 보면 내용, 누르면 알림으로 전체 내용
  const [notes, setNotes] = useState(EMPTY);
  const notesFor = useRef(null);
  useEffect(() => {
    const key = `${page.src}:${page.index}`;
    if (!page.src) {
      notesFor.current = null;
      setNotes(EMPTY);
      return undefined;
    }
    if ((!visible && !editor.eagerFields) || notesFor.current === key) return undefined;
    let live = true;
    editor.notesOf(page).then((list) => {
      if (!live) return;
      notesFor.current = key;
      setNotes(list.length ? list : EMPTY);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.src, page.index, visible, editor.eagerFields]);

  // PDF 링크: 고르기 도구로 누르면 따라간다 (쪽마다 한 번 읽는다)
  const [links, setLinks] = useState(EMPTY);
  const linksFor = useRef(null);
  useEffect(() => {
    const key = `${page.src}:${page.index}`;
    if (!page.src) {
      linksFor.current = null;
      setLinks(EMPTY);
      return undefined;
    }
    if ((!visible && !editor.eagerFields) || linksFor.current === key) return undefined;
    let live = true;
    editor.linksOf(page).then((list) => {
      if (!live) return;
      linksFor.current = key;
      setLinks(list.length ? list : EMPTY);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.src, page.index, visible, editor.eagerFields]);

  /** 양식 칸을 눌렀다: 체크·하나 고르기는 바로 바꾸고, 글 칸·목록은 입력란을 띄운다 */
  const pressField = (fieldId) => {
    const field = fields.find((item) => item.id === fieldId);
    if (!field) return false;
    if (field.readOnly) {
      editor.notify(`'${field.name}'은(는) 읽기 전용 칸이에요.`);
      return true;
    }
    const current = fieldValue(editor.forms, field);
    // 체크 칸은 켜짐 이름을 값으로 둔다 (같은 이름의 다른 조각이 함께 켜지지 않게)
    if (field.kind === "checkbox") editor.setField(field, current === field.onValue ? false : field.onValue);
    else if (field.kind === "radio") editor.setField(field, field.onValue);
    else editor.editField(page.key, field.id);
    return true;
  };

  const pointOf = (event) => {
    const rect = rootRef.current.getBoundingClientRect();
    return [(event.clientX - rect.left) / scale, (event.clientY - rect.top) / scale];
  };
  const clampPoint = ([x, y]) => [Math.min(Math.max(x, 0), size.width), Math.min(Math.max(y, 0), size.height)];
  const itemById = (id) => page.items.find((item) => item.id === id);

  /** 크기를 바꾼 상자에 맞춘 덧붙인 것의 새 값 */
  const resized = (start, startBox, handle, box) => {
    if (start.type === "text" && (handle === "e" || handle === "w")) {
      // 옆 손잡이: 글 상자 폭을 정하고 그 폭에서 줄을 바꾼다 (글자 크기는 그대로)
      const width = Math.max(start.size * 1.2, box.w);
      const layout = layoutText({ ...start, width });
      const x = handle === "w" ? startBox.x + startBox.w - layout.nw : startBox.x;
      return { width: Math.round(width * 10) / 10, lines: layout.lines, ...placeItem(start, page, { x, y: startBox.y, w: layout.nw, h: layout.nh }) };
    }
    if (start.type === "text") {
      const fontSize = Math.min(400, Math.max(3, (start.size * box.w) / startBox.w));
      // 폭을 정한 글 상자는 폭도 글자 크기만큼 함께 늘고 준다
      const width = start.width ? (start.width * fontSize) / start.size : undefined;
      const layout = layoutText({ ...start, size: fontSize, width });
      const turn = startBox.turn;
      const [w, h] = turn % 180 ? [layout.nh, layout.nw] : [layout.nw, layout.nh];
      const x = handle.includes("w") ? startBox.x + startBox.w - w : startBox.x;
      const y = handle.includes("n") ? startBox.y + startBox.h - h : startBox.y;
      return { size: Math.round(fontSize * 10) / 10, ...(width ? { width } : {}), lines: layout.lines, ...placeItem(start, page, { x, y, w, h }) };
    }
    const placed = placeItem(start, page, box);
    if (start.type === "ink") {
      const fx = start.nw ? placed.nw / start.nw : 1;
      const fy = start.nh ? placed.nh / start.nh : 1;
      return { ...placed, strokes: start.strokes.map((points) => points.map(([x, y]) => [x * fx, y * fy])) };
    }
    return placed;
  };

  /** 덧붙인 것을 화면에서 시계 방향으로 degrees(90의 배수)만큼 돌린 값. 가운데는 그대로, 쪽 밖으로 나가면 안으로 들인다 */
  const turnItem = (item, degrees) => {
    const turned = { ...item, rot: normalizeAngle((item.rot || 0) - degrees) };
    return { ...turned, ...placeItem(turned, page, clampBox(itemBox(turned, page), size)) };
  };

  const begin = (event, gesture) => {
    gestureRef.current = { ...gesture, origin: pointOf(event), moved: false };
    try {
      rootRef.current.setPointerCapture(event.pointerId);
    } catch {
      // 이미 끝난 포인터(빠른 두 번 누르기 등)면 잡지 않아도 된다
    }
  };

  const onPointerDown = (event) => {
    if (event.button !== 0) return;
    const point = pointOf(event);
    const handle = event.target.closest("[data-handle]")?.dataset.handle;
    const itemId = event.target.closest("[data-item-id]")?.dataset.itemId;
    editor.setCurrentPage(page.key);

    if (tool === "select") {
      // 양식 칸의 입력란 안은 입력란이 받는다 (글자 고르기·커서)
      if (event.target.closest(".form-input")) return;
      if (handle && selectedIds.length === 1) {
        const start = itemById(selectedIds[0]);
        if (!start) return;
        event.preventDefault();
        if (handle === "p0" || handle === "p1") begin(event, { kind: "end", id: start.id, start, end: handle === "p0" ? 0 : 1, ends: lineEnds(start, page) });
        else if (handle === "rotate") begin(event, { kind: "rotate", id: start.id, start, center: (({ x, y, w, h }) => [x + w / 2, y + h / 2])(itemBox(start, page)) });
        else begin(event, { kind: "resize", id: start.id, start, startBox: itemBox(start, page), handle });
        return;
      }
      if (itemId) {
        if (itemId === editingId) return;
        event.preventDefault();
        let ids = selectedIds;
        const copy = event.ctrlKey || event.metaKey;
        // Ctrl+누르기는 고르기에 더하거나 빼고, Ctrl+끌기는 복제해서 옮긴다 (파워포인트·한글처럼).
        // 이미 고른 것을 Ctrl로 누르면 끌지 않고 놓을 때 고르기에서 뺀다
        let toggleOff = null;
        if (copy && selected.has(itemId)) toggleOff = itemId;
        else if (event.shiftKey || copy) {
          ids = selected.has(itemId) ? selectedIds.filter((id) => id !== itemId) : [...selectedIds, itemId];
          editor.select(page.key, ids);
          if (!ids.includes(itemId)) return;
        } else if (!selected.has(itemId)) {
          ids = [itemId];
          editor.select(page.key, ids);
        }
        const starts = ids.map(itemById).filter(Boolean);
        begin(event, { kind: "move", starts, boxes: starts.map((item) => itemBox(item, page)), copy, toggleOff });
        return;
      }
      const noteId = event.target.closest("[data-note-id]")?.dataset.noteId;
      const note = noteId && notes.find((item) => item.id === noteId);
      if (note && !event.shiftKey) {
        event.preventDefault();
        editor.select(page.key, []);
        editor.notify(`메모${note.author ? ` · ${note.author}` : ""}: ${note.text}`);
        return;
      }
      const fieldId = event.target.closest("[data-field-id]")?.dataset.fieldId;
      if (fieldId && !event.shiftKey && pressField(fieldId)) {
        event.preventDefault();
        editor.select(page.key, []);
        return;
      }
      const linkId = !event.shiftKey && event.target.closest("[data-link-id]")?.dataset.linkId;
      const link = linkId && links.find((item) => item.id === linkId);
      if (link) {
        // 누르기만 하면 링크를 따라가고, 끌면 감싸기(글자 고르기)다. 두 번 누르기의 두 번째는 받지 않는다
        event.preventDefault();
        if (event.detail > 1) return;
        editor.select(page.key, []);
        begin(event, { kind: "marquee", additive: [], link });
        return;
      }
      const image = !event.shiftKey && pdfImageAt(point);
      if (image) {
        event.preventDefault();
        setHover(null);
        // 떼어 내는 동안(그림을 잘라 오는 비동기 일) 다시 누르면 같은 그림을 또 떼어 내 두 장이 겹친다.
        // 두 번 누르기의 두 번째 누르기도 여기로 온다
        if (liftingRef.current || event.detail > 1) return;
        liftingRef.current = true;
        editor.liftImage(page, image).finally(() => {
          liftingRef.current = false;
        });
        return;
      }
      event.preventDefault();
      if (!event.shiftKey) editor.select(page.key, []);
      begin(event, { kind: "marquee", additive: event.shiftKey ? selectedIds : [] });
      return;
    }

    event.preventDefault();
    // 글 상자·글자 고치기 도구로 글 상자를 누르면 그 글 상자를 고친다 (이미 고친 줄은 PDF 글자가 지워져 글 상자로 남아 있다)
    const hit = itemId && itemById(itemId);
    if (hit?.type === "text" && (tool === "text" || tool === "retype")) {
      setHover(null);
      // 도구를 먼저 바꾼다 (도구를 바꾸면 고치기가 풀린다)
      editor.setTool("select");
      editor.edit(page.key, hit.id);
      return;
    }
    if (tool === "text") {
      createText(point);
      return;
    }
    if (tool === "image") {
      if (!editor.pendingImage) {
        editor.chooseImage();
        return;
      }
      begin(event, { kind: "place" });
      return;
    }
    if (tool === "pen") {
      begin(event, { kind: "ink", points: [clampPoint(point)] });
      return;
    }
    if (tool === "line" || tool === "arrow") {
      begin(event, { kind: "line" });
      return;
    }
    if (BOX_TOOLS.has(tool)) begin(event, { kind: "box" });
  };

  const createText = (point) => {
    const style = styles.text;
    const layout = layoutText({ ...style, text: "" });
    const box = { x: point[0], y: point[1] - layout.nh / 2, w: layout.nw, h: layout.nh };
    const item = { id: newId(), type: "text", text: "", ...style, lines: layout.lines, ...newItemPlace(page, clampBox(box, size)) };
    editor.addItems(page.key, [item], { edit: true });
  };

  const onPointerMove = (event) => {
    const gesture = gestureRef.current;
    if (!gesture) {
      if (tool === "retype") {
        const hit = itemById(event.target.closest("[data-item-id]")?.dataset.itemId);
        setHover(hit?.type === "text" ? itemBox(hit, page) : lineAt(pointOf(event)));
      } else if (tool === "select" && pdfImages.length) {
        const onTop = event.target.closest("[data-item-id], [data-note-id], [data-field-id], .form-input");
        const image = !onTop && pdfImageAt(pointOf(event));
        setHover(image ? displayBoxOf(page, image.box) : null);
      }
      return;
    }
    let point = pointOf(event);
    const [ox, oy] = gesture.origin;
    if (!gesture.moved && Math.hypot(point[0] - ox, point[1] - oy) * scale < CLICK_SLOP) return;
    gesture.moved = true;
    const dx = point[0] - ox;
    const dy = point[1] - oy;
    switch (gesture.kind) {
      case "move": {
        const items = {};
        gesture.starts.forEach((start, i) => {
          const box = clampBox({ ...gesture.boxes[i], x: gesture.boxes[i].x + dx, y: gesture.boxes[i].y + dy }, size);
          items[start.id] = { ...start, ...placeItem(start, page, box) };
        });
        setPreview({ items });
        break;
      }
      case "resize": {
        const { start, startBox, handle } = gesture;
        // 모서리 손잡이: 글자·그림은 늘 비율을 지키고, 다른 것(도형·펜)은 Shift를 누르면 지킨다 (한글·파워포인트처럼)
        const keepAspect = start.type === "text" || start.type === "image" || event.shiftKey;
        const box = resizeBox(startBox, handle, dx, dy, keepAspect);
        setPreview({ items: { [start.id]: { ...start, ...resized(start, startBox, handle, box) } } });
        break;
      }
      case "rotate": {
        // 손잡이(위 가운데)에서 돌린 각을 90°씩 맞춘다
        const [cx, cy] = gesture.center;
        const angle = (Math.atan2(point[1] - cy, point[0] - cx) * 180) / Math.PI + 90;
        const quarter = Math.round(angle / 90) * 90;
        gesture.quarter = quarter;
        setPreview({ items: { [gesture.id]: turnItem(gesture.start, quarter) } });
        break;
      }
      case "end": {
        const ends = [...gesture.ends];
        const other = ends[1 - gesture.end];
        point = clampPoint(point);
        ends[gesture.end] = event.shiftKey ? snapAngle(other, point) : point;
        setPreview({ items: { [gesture.id]: { ...gesture.start, ...linePlace(page, ends[0], ends[1]) } } });
        break;
      }
      case "marquee":
        setPreview({ marquee: boxFromPoints(gesture.origin, point) });
        break;
      case "ink":
        gesture.points.push(clampPoint(point));
        setPreview({ ghost: makeInk(page, gesture.points, styles.pen) });
        break;
      case "line": {
        const end = event.shiftKey ? snapAngle(gesture.origin, clampPoint(point)) : clampPoint(point);
        gesture.end = end;
        const style = styles[tool];
        setPreview({ ghost: { id: "ghost", type: "line", ...linePlace(page, gesture.origin, end), color: style.color, width: style.width, arrow: tool === "arrow" } });
        break;
      }
      case "box": {
        const box = boxFromPoints(clampPoint(gesture.origin), clampPoint(point));
        gesture.box = box;
        const ghost = tool === "retype" ? { id: "ghost", type: "rect", ...newItemPlace(page, box), stroke: "#2e6ff2", width: 1, fill: "#2e6ff2", opacity: 0.12 } : makeBoxItem(tool, page, box, styles);
        setPreview({ ghost });
        break;
      }
      case "place": {
        const box = boxFromPoints(clampPoint(gesture.origin), clampPoint(point));
        gesture.box = box;
        setPreview({ marquee: box });
        break;
      }
      default:
    }
  };

  const onPointerUp = (event) => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    if (!gesture) return;
    if (rootRef.current.hasPointerCapture(event.pointerId)) rootRef.current.releasePointerCapture(event.pointerId);
    const current = previewRef.current;
    setPreview(null);
    switch (gesture.kind) {
      case "move": {
        if (!gesture.moved) {
          if (gesture.toggleOff) editor.select(page.key, selectedIds.filter((id) => id !== gesture.toggleOff));
          break;
        }
        if (!current?.items) break;
        // 다른 쪽 위에서 놓으면 그 쪽으로 옮긴다 (화면에서 끈 만큼, 그 쪽 틀에 맞춰)
        const [ox, oy] = gesture.origin;
        const [px, py] = pointOf(event);
        const root = rootRef.current.getBoundingClientRect();
        const target = document.elementsFromPoint(event.clientX, event.clientY).find((element) => element.matches?.("[data-page-key]"));
        if (target && target.dataset.pageKey !== page.key) {
          const moved = gesture.starts.map((start, i) => {
            const box = gesture.boxes[i];
            return { item: start, client: { x: root.left + (box.x + px - ox) * scale, y: root.top + (box.y + py - oy) * scale, w: box.w * scale, h: box.h * scale }, turn: box.turn };
          });
          editor.moveToPage(page.key, target.dataset.pageKey, moved, { copy: gesture.copy });
          break;
        }
        if (gesture.copy) editor.duplicateAt(page.key, Object.values(current.items));
        else editor.updateItems(page.key, current.items);
        break;
      }
      case "rotate":
        // 누르기만 하면 오른쪽으로 90°
        if (!gesture.moved) editor.updateItems(page.key, { [gesture.id]: turnItem(gesture.start, 90) });
        else if (current?.items && gesture.quarter % 360) editor.updateItems(page.key, current.items);
        break;
      case "resize":
      case "end":
        if (gesture.moved && current?.items) editor.updateItems(page.key, current.items);
        break;
      case "marquee":
        if (!gesture.moved && gesture.link) {
          editor.followLink(page, gesture.link);
          break;
        }
        if (current?.marquee) {
          const ids = page.items.filter((item) => intersects(itemBox(item, page), current.marquee)).map((item) => item.id);
          editor.select(page.key, [...new Set([...gesture.additive, ...ids])]);
          // 덧붙인 것이 없으면 감싼 PDF 글자를 고른다 (Ctrl+C로 복사)
          if (!ids.length && !gesture.additive.length && page.src && current.marquee.w > 3 && current.marquee.h > 3) editor.pickText(page, current.marquee);
        }
        break;
      case "ink":
        if (gesture.points.length) editor.addItems(page.key, [makeInk(page, gesture.points, styles.pen)], { select: false });
        break;
      case "line":
        if (gesture.moved && gesture.end && Math.hypot(gesture.end[0] - gesture.origin[0], gesture.end[1] - gesture.origin[1]) >= 2) {
          const style = styles[tool];
          const item = { id: newId(), type: "line", ...linePlace(page, gesture.origin, gesture.end), color: style.color, width: style.width, arrow: tool === "arrow" };
          editor.addItems(page.key, [item], { select: false });
        }
        break;
      case "box": {
        const box = gesture.box;
        // 원래 글자 고치기에서 누르기만 하면 그 줄을 고친다. 누르며 손이 조금 움직인 것(가로·세로 모두 8pt 아래)도 누르기로 본다
        // (끌어 감싸기로 보면 글자 가운데를 감싸지 못해, 흰 상자와 빈 글 상자가 생겼다)
        if (tool === "retype" && (!gesture.moved || !box || box.w < 2 || box.h < 2 || (box.w < 8 && box.h < 8))) {
          setHover(null);
          editor.editTextAt(page, gesture.origin).then((found) => {
            if (!found) editor.notify("누른 곳에 PDF 글자가 없어요. 고칠 글자를 누르거나 끌어서 감싸세요.");
          });
          break;
        }
        if (!gesture.moved || !box || box.w < 2 || box.h < 2) break;
        if (tool === "retype") editor.retype(page, box);
        else if (tool === "highlight") editor.highlightBox(page, box);
        else editor.addItems(page.key, [makeBoxItem(tool, page, box, styles)], { select: false });
        if (tool === "cover") editor.coverAdded(page, box);
        break;
      }
      case "place":
        editor.placeImage(page, gesture.moved && gesture.box && gesture.box.w > 4 ? gesture.box : null, gesture.origin);
        break;
      default:
    }
  };

  /** 누른 곳의 덧붙인 것 id. 판이 포인터를 잡고 있으면(setPointerCapture) 두 번 누르기가 판으로 와서, 누른 점 아래를 직접 찾는다 */
  const itemIdAt = (event) => {
    const direct = event.target.closest("[data-item-id]");
    if (direct) return direct.dataset.itemId;
    const under = document.elementsFromPoint(event.clientX, event.clientY).find((el) => rootRef.current.contains(el) && el.closest("[data-item-id]"));
    return under?.closest("[data-item-id]").dataset.itemId;
  };

  const onDoubleClick = (event) => {
    if (tool !== "select") return;
    // 양식 칸을 두 번 누르면 칸에 써넣는다 (그 아래 PDF 글자를 고치지 않는다)
    if (event.target.closest("[data-field-id], .form-input")) return;
    const itemId = itemIdAt(event);
    const item = itemId && itemById(itemId);
    if (item?.type === "text") {
      editor.edit(page.key, item.id);
      return;
    }
    if (itemId) return;
    // 링크 위 두 번 누르기는 링크를 한 번 따라간 것으로 끝낸다 (넘어간 쪽에 글 상자·글자 고치기를 열지 않는다)
    if (editor.followedLinkJustNow() || event.target.closest("[data-link-id]")) return;
    // PDF 그림을 두 번 누르면 첫 누르기가 떼어 낸 그림을 고른 채로 둔다 (그 자리에 글자 고치기·새 글 상자를 열지 않는다)
    const point = pointOf(event);
    if (liftingRef.current || pdfImageAt(point)) return;
    // PDF 글자를 두 번 누르면 그 줄을 바로 고치고, 빈 곳이면 새 글 상자
    editor.editTextAt(page, point).then((found) => {
      if (!found) createText(point);
    });
  };

  const items = preview?.items ? page.items.map((item) => preview.items[item.id] || item) : page.items;
  // 가리기 상자에 걸친 글 상자 줄은 저장하지 않으므로 화면에서도 뺀 모양으로 보인다 (고치는 중인 글 상자는 그대로)
  const shown = useMemo(() => {
    const hidden = new Map(redactTextItems(items).items.map((item) => [item.id, item]));
    return items.flatMap((item) => (item.id === editingId ? [item] : hidden.has(item.id) ? [hidden.get(item.id)] : []));
  }, [items, editingId]);
  // 가리기 상자가 절반 이상 덮는 링크·메모는 저장할 때 빼므로 화면에서도 누르거나 보이지 않게 한다
  const covers = useMemo(() => items.filter(isRedact).map(itemBaseBox), [items]);
  const uncovered = (rect) => {
    if (!covers.length) return true;
    const [vx0, , , vy1] = page.base.view;
    const box = { x: Math.min(rect[0], rect[2]) - vx0, y: vy1 - Math.max(rect[1], rect[3]), w: Math.abs(rect[2] - rect[0]), h: Math.abs(rect[3] - rect[1]) };
    return !mostlyCovered(box, covers);
  };
  const single = selectedIds.length === 1 ? items.find((item) => item.id === selectedIds[0]) : null;

  return (
    <div
      ref={rootRef}
      className={`overlay tool-${tool}${editor.pendingImage && tool === "image" ? " has-image" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => setHover(null)}
      onDoubleClick={onDoubleClick}
    >
      {links.length > 0 && (
        <div className={`link-layer${tool === "select" ? " is-active" : ""}`}>
          {links.filter((link) => uncovered(link.rect)).map((link) => {
            const box = fieldBox(page, link.rect);
            return (
              <div
                key={link.id}
                className="pdf-link"
                data-link-id={link.id}
                title={link.url ? `링크: ${link.url}` : "이 문서의 다른 쪽으로 가는 링크"}
                style={{ left: box.x * scale, top: box.y * scale, width: box.w * scale, height: box.h * scale }}
              />
            );
          })}
        </div>
      )}
      {notes.length > 0 && (
        <div className={`note-layer${tool === "select" ? " is-active" : ""}`}>
          {notes.filter((note) => uncovered(note.rect)).map((note) => {
            const box = fieldBox(page, note.rect);
            return (
              <div
                key={note.id}
                className={`pdf-note${note.icon ? " is-icon" : ""}`}
                data-note-id={note.id}
                title={`메모${note.author ? ` · ${note.author}` : ""}\n${note.text}`}
                style={{ left: box.x * scale, top: box.y * scale, width: Math.max(box.w, note.icon ? 18 : 4) * scale, height: Math.max(box.h, note.icon ? 18 : 4) * scale }}
              />
            );
          })}
        </div>
      )}
      <FormFields
        page={page}
        scale={scale}
        fields={fields}
        forms={editor.forms}
        active={tool === "select"}
        editingId={formEditingId}
        onCommit={(field, value) => editor.setField(field, value)}
        onDone={() => editor.endField(page.key)}
        onEdit={(id) => editor.editField(page.key, id)}
      />
      {shown.map((item) => (
        <ItemView
          key={item.id}
          item={item}
          page={page}
          scale={scale}
          editing={item.id === editingId ? editingMode || true : false}
          onTextChange={item.id === editingId ? (text) => editor.changeText(page, item, text) : undefined}
          onTextDone={item.id === editingId ? () => editor.endEdit(page.key, item.id) : undefined}
        />
      ))}
      {preview?.ghost && <ItemView item={preview.ghost} page={page} scale={scale} />}
      {hover && !preview && (
        <div className="text-hover" style={{ left: (hover.x - 1) * scale, top: (hover.y - 1) * scale, width: (hover.w + 2) * scale, height: (hover.h + 2) * scale }} />
      )}
      {editor.textPick?.pageKey === page.key &&
        editor.textPick.boxes.map((box, i) => (
          <div key={`pick${i}`} className="text-pick" style={{ left: (box.x - 0.5) * scale, top: (box.y - 0.5) * scale, width: (box.w + 1) * scale, height: (box.h + 1) * scale }} />
        ))}
      {hits.map((hit, i) => (
        <div
          key={i}
          className={`find-hit${hit.current ? " is-current" : ""}`}
          style={{ left: hit.x * scale, top: hit.y * scale, width: hit.w * scale, height: hit.h * scale }}
        />
      ))}
      {selectedIds.map((id) => {
        const item = items.find((candidate) => candidate.id === id);
        if (!item || id === editingId) return null;
        const box = itemBox(item, page);
        const showHandles = single && single.id === id && !preview?.items;
        const isLine = item.type === "line";
        return (
          <div
            key={id}
            className={`selection${isLine ? " is-line" : ""}`}
            style={{ left: box.x * scale, top: box.y * scale, width: box.w * scale, height: box.h * scale }}
          >
            {showHandles &&
              !isLine &&
              (item.type === "text" ? (box.turn % 180 ? CORNERS : TEXT_HANDLES) : HANDLES).map((handle) => <span key={handle} className={`handle handle-${handle}`} data-handle={handle} />)}
            {showHandles && !isLine && <span className="handle handle-rotate" data-handle="rotate" title="끌어서 90°씩 돌리기 (누르면 오른쪽으로 90°)" />}
          </div>
        );
      })}
      {single?.type === "line" &&
        !preview?.items &&
        lineEnds(single, page).map(([x, y], i) => (
          <span key={i} className="handle handle-end" data-handle={`p${i}`} style={{ left: x * scale, top: y * scale }} />
        ))}
      {preview?.marquee && (
        <div
          className={`marquee${gestureRef.current?.kind === "place" ? " is-place" : ""}`}
          style={{
            left: preview.marquee.x * scale,
            top: preview.marquee.y * scale,
            width: preview.marquee.w * scale,
            height: preview.marquee.h * scale,
          }}
        />
      )}
    </div>
  );
};

export default memo(Overlay);
