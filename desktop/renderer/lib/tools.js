// 도구 목록과 도구마다 처음 쓰는 모양
import { newId } from "./docState.js";
import { boxFromPoints, newItemPlace } from "./geometry.js";

export const TOOLS = [
  { id: "select", label: "고르기", icon: "cursor-arrow-rays", key: "v", hint: "눌러서 고르고 끌어서 옮겨요. PDF 글자를 끌어 감싸면 골라서 복사하고, 두 번 누르면 바로 고쳐요. PDF에 든 사진·그림은 누르면 떼어 내 옮기거나 크기를 바꾸고 지울 수 있어요. 양식 칸은 눌러서 써넣어요." },
  { id: "text", label: "글 상자", icon: "type", key: "t", hint: "글을 넣을 곳을 누르세요." },
  { id: "retype", label: "글자 고치기", icon: "pencil-square", key: "e", hint: "고칠 줄을 누르거나 고칠 글자를 끌어서 감싸세요. 원래 글자를 PDF에서 지우고 그 자리에서 바로 고쳐요." },
  { id: "image", label: "그림·도장", icon: "photo", key: "i", hint: "그림을 놓을 곳을 누르거나 끌어서 크기를 정하세요." },
  { id: "pen", label: "펜", icon: "pencil", key: "p", hint: "끌어서 그리세요. 서명도 할 수 있어요." },
  { id: "highlight", label: "형광펜", icon: "paint-brush", key: "h", hint: "칠할 곳을 끌어서 감싸세요. PDF 글자를 감싸면 글자 줄에 맞춰 칠해요." },
  { id: "cover", label: "가리기", icon: "eye-slash", key: "w", hint: "가릴 곳을 끌어서 감싸세요. 상자에 걸친 원래 글자는 PDF에서 지우고, 그림·선은 상자로 덮어요." },
  { id: "rect", label: "사각형", icon: "stop", key: "r", hint: "끌어서 사각형을 그리세요." },
  { id: "ellipse", label: "원", icon: "circle", key: "o", hint: "끌어서 원을 그리세요." },
  { id: "line", label: "선", icon: "line", key: "l", hint: "끌어서 선을 그리세요. Shift를 누르면 곧게 그려요." },
  { id: "arrow", label: "화살표", icon: "arrow-long-right", key: "a", hint: "끌어서 화살표를 그리세요. Shift를 누르면 곧게 그려요." },
];
export const toolOf = (id) => TOOLS.find((tool) => tool.id === id) || TOOLS[0];
/** 한 번 쓰면 고르기로 돌아가는 도구 (나머지는 계속 쓴다) */
export const ONE_SHOT_TOOLS = new Set(["text", "retype", "image"]);
/** 끌어서 상자를 만드는 도구 */
export const BOX_TOOLS = new Set(["highlight", "cover", "rect", "ellipse", "retype"]);

export const COLORS = ["#000000", "#4b5563", "#c92a2a", "#1c4ed8", "#2b8a3e", "#d9480f", "#7048e8", "#ffffff"];
export const HIGHLIGHT_COLORS = ["#ffe066", "#b2f2bb", "#ffc9de", "#a5d8ff", "#ffd8a8"];

export const DEFAULT_STYLES = {
  text: { font: "noto", size: 12, bold: false, color: "#000000", align: "left" },
  pen: { color: "#1c4ed8", width: 1.5, opacity: 1 },
  highlight: { fill: "#ffe066", opacity: 0.45 },
  cover: { fill: "#ffffff" },
  rect: { stroke: "#c92a2a", width: 1.5, fill: null },
  ellipse: { stroke: "#c92a2a", width: 1.5, fill: null },
  line: { color: "#c92a2a", width: 1.5 },
  arrow: { color: "#c92a2a", width: 1.5 },
  image: { opacity: 1 },
};

/** 어떤 도구의 모양을 고치는지: 덧붙인 것의 종류 → 도구 모양 칸 */
export const styleKeyOf = (item) => {
  if (item.type === "text") return "text";
  if (item.type === "ink") return item.blend === "multiply" ? "highlight" : "pen";
  if (item.type === "line") return item.arrow ? "arrow" : "line";
  // 가리기는 아래 글자를 지우는 상자(redact)만이다. 선 없는 흰 상자(글자 고치기의 덮개, 0.6.1까지의 가리기)는 사각형으로 다룬다
  if (item.type === "rect") return item.blend === "multiply" ? "highlight" : item.redact === true ? "cover" : "rect";
  return item.type;
};

/** 덮기만 하는 불투명 상자 (선 없음, 가리기 아님) */
export const isPlainCover = (item) => item?.type === "rect" && !!item.fill && !item.stroke && item.redact !== true && item.blend !== "multiply" && (item.opacity ?? 1) >= 1;
/**
 * 옛 가리기 도구(0.6.1까지)나 글자 고치기가 만든 덮개: 선·굵기 속성 없이 채움만 있는 사각형이다.
 * 사각형 도구로 만든 상자는 선을 '없음'으로 해도 stroke·width 속성이 있어 여기에 들지 않는다 (꾸미려고 넣은 색 상자에 경고하지 않게)
 */
export const isOldCover = (item) => isPlainCover(item) && !("stroke" in item) && !("width" in item);

/** 끌어 그린 상자로 덧붙인 것을 만든다 (형광펜·가리기·사각형·원) */
export const makeBoxItem = (tool, page, box, styles) => {
  const place = newItemPlace(page, box);
  const id = newId();
  switch (tool) {
    case "highlight":
      return { id, type: "rect", ...place, fill: styles.highlight.fill, opacity: styles.highlight.opacity, blend: "multiply" };
    case "cover":
      // redact: 저장할 때 상자에 걸친 원래 글자를 PDF에서 지운다 (buildPdf.cjs redactRects)
      return { id, type: "rect", ...place, fill: styles.cover.fill, redact: true };
    case "rect":
    case "ellipse":
      return { id, type: tool, ...place, stroke: styles[tool].stroke, width: styles[tool].width, fill: styles[tool].fill || null };
    default:
      return null;
  }
};

/** 화면 틀의 두 점으로 선(화살표)을 만든다 */
export const linePlace = (page, a, b) => {
  const box = boxFromPoints(a, b);
  return {
    ...newItemPlace(page, box),
    points: [
      [a[0] - box.x, a[1] - box.y],
      [b[0] - box.x, b[1] - box.y],
    ],
  };
};

/** Shift: 45° 단위로 곧게 */
export const snapAngle = (a, b) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return [a[0] + length * Math.cos(angle), a[1] + length * Math.sin(angle)];
};

/** 펜으로 그린 점(화면 틀)을 덧붙인 것으로 만든다. 너무 가까운 점은 뺀다 */
export const makeInk = (page, points, style) => {
  const kept = points.filter((point, i) => i === 0 || Math.hypot(point[0] - points[i - 1][0], point[1] - points[i - 1][1]) >= 0.6);
  const xs = kept.map((p) => p[0]);
  const ys = kept.map((p) => p[1]);
  const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  return {
    id: newId(),
    type: "ink",
    ...newItemPlace(page, box),
    strokes: [kept.map(([x, y]) => [x - box.x, y - box.y])],
    color: style.color,
    width: style.width,
    opacity: style.opacity ?? 1,
  };
};
