// 쪽 번호 넣기: 쪽마다 글 상자를 만든다. tag가 붙어 있어 다시 넣으면 앞의 번호를 바꾼다.
import { newId } from "./docState.js";
import { displaySize, newItemPlace } from "./geometry.js";

export const PAGE_NUMBER_TAG = "page-number";

export const FORMATS = {
  plain: { label: "1", make: (n) => `${n}` },
  dash: { label: "- 1 -", make: (n) => `- ${n} -` },
  total: { label: "1 / 10", make: (n, total) => `${n} / ${total}` },
  korean: { label: "1쪽", make: (n) => `${n}쪽` },
};

export const POSITIONS = {
  "bottom-center": { label: "아래 가운데", h: "center", v: "bottom" },
  "bottom-right": { label: "아래 오른쪽", h: "right", v: "bottom" },
  "bottom-left": { label: "아래 왼쪽", h: "left", v: "bottom" },
  "top-center": { label: "위 가운데", h: "center", v: "top" },
  "top-right": { label: "위 오른쪽", h: "right", v: "top" },
};

/**
 * @param {object[]} pages
 * @param {{ format, position, start, size, margin, font, color, skipFirst }} options  margin: 쪽 가장자리에서 떨어진 거리(pt)
 * @param {(style) => { nw, nh, lines }} layout  textLayout.layoutText
 * @returns {Record<string, object[]>} 쪽 key → 넣을 글 상자
 */
export const pageNumberItems = (pages, options, layout) => {
  const { format = "plain", position = "bottom-center", start = 1, size = 10, margin = 28, font = "noto", color = "#000000", skipFirst = false } = options;
  const make = (FORMATS[format] || FORMATS.plain).make;
  const place = POSITIONS[position] || POSITIONS["bottom-center"];
  const numbered = skipFirst ? pages.slice(1) : pages;
  const total = numbered.length + start - 1;
  const result = {};
  numbered.forEach((page, i) => {
    const text = make(start + i, total);
    const align = place.h;
    const box = layout({ text, font, bold: false, size, align });
    const { width, height } = displaySize(page);
    const x = place.h === "left" ? margin : place.h === "right" ? width - margin - box.nw : (width - box.nw) / 2;
    const y = place.v === "top" ? margin : height - margin - box.nh;
    result[page.key] = [
      {
        id: newId(),
        type: "text",
        tag: PAGE_NUMBER_TAG,
        text,
        font,
        bold: false,
        size,
        color,
        align,
        lines: box.lines,
        ...newItemPlace(page, { x, y, w: box.nw, h: box.nh }),
      },
    ];
  });
  return result;
};
