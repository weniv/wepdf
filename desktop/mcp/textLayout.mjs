// 글 상자 글줄 배치를 화면 없이 (AI 연결이 글 상자를 만들 때). 화면의 renderer/lib/textLayout.js와 같은 값을 내야
// 앱에서 다시 열었을 때 같은 자리에 보이고, 고치면 같은 너비로 다시 배치된다.
//
// 화면은 Chrome 캔버스로 잰다: 너비는 HarfBuzz로 모양을 잡은 글자 너비(글자 사이 조정·합자 없이),
// 높이는 Windows에서 OS/2 winAscent·winDescent, Mac에서 hhea 값을 200px에서 반올림한 것이다. 여기서도 같은 방법으로 잰다.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import * as hb from "harfbuzzjs";
import { fontOf, weightOf } from "../renderer/lib/fontList.js";
import { wrapRows } from "../renderer/lib/textWrap.js";

const require = createRequire(import.meta.url);
const fontkit = require("@pdf-lib/fontkit");
const { FONTS, FONT_DIR, faceKey } = require("../pdf/fonts.cjs");

export const LINE_HEIGHT = 1.3;
const REF = 200;
const FEATURES = ["kern", "liga", "clig", "calt"].map((tag) => new hb.Feature(tag, 0));

const faces = new Map();
/** 글꼴 변형 키(noto-bold, noto-w800 …) → { font: hb.Font, upem, ascent, descent } */
const faceFor = (font, bold, weight) => {
  const key = faceKey(font, bold, weight);
  if (!faces.has(key)) {
    const [family, variant] = key.split("-");
    const face = variant.startsWith("w") ? { ...FONTS[family].regular, axes: { wght: Number(variant.slice(1)) } } : FONTS[family][variant];
    const data = fs.readFileSync(path.join(FONT_DIR, face.file));
    const hbFace = new hb.Face(new hb.Blob(data));
    const hbFont = new hb.Font(hbFace);
    if (face.axes) hbFont.setVariations(Object.entries(face.axes).map(([tag, value]) => new hb.Variation(tag, value)));
    const info = fontkit.create(data);
    const upem = info.unitsPerEm;
    const os2 = info["OS/2"];
    const round = (value) => Math.round(value * REF) / REF;
    const [ascent, descent] =
      process.platform === "darwin" || !os2
        ? [info.hhea.ascent / upem, Math.abs(info.hhea.descent) / upem]
        : [os2.winAscent / upem, os2.winDescent / upem];
    faces.set(key, { font: hbFont, upem: hbFace.upem, ascent: round(ascent), descent: round(descent) });
  }
  return faces.get(key);
};

/** 글꼴 크기 1에 대한 위·아래 높이 */
export const fontMetrics = (font, bold, weight) => {
  const face = faceFor(font, bold, weightOf(font, bold, weight));
  return { ascent: face.ascent, descent: face.descent };
};

/** 글꼴 크기 1에 대한 글줄 너비 (자간 포함) */
export const lineWidth = (text, font, bold, weight, tracking = 0) => {
  if (!text) return 0;
  const face = faceFor(font, bold, weightOf(font, bold, weight));
  const buffer = new hb.Buffer();
  buffer.addText(text);
  buffer.guessSegmentProperties();
  hb.shape(face.font, buffer, FEATURES);
  const advance = buffer.getGlyphPositions().reduce((sum, position) => sum + position.xAdvance, 0);
  return advance / face.upem + tracking * [...text].length;
};

/** renderer/lib/textLayout.js layoutText와 같다 */
export const layoutText = ({ text, font, bold = false, weight, tracking = 0, size, align = "left", lineHeight: spacing, width: fixed }) => {
  const measure = (row) => lineWidth(row, font, bold, weight, tracking) * size;
  // 폭을 정한 글 상자(width)는 그 폭 안에서 줄을 바꾼다 (textWrap.js). 아니면 Enter로만 나눈다
  const wrapWidth = Number(fixed) > 0 ? Math.max(size * 0.6, Number(fixed)) : null;
  const rows = wrapWidth ? wrapRows(text, wrapWidth, measure) : String(text ?? "").split("\n");
  const { ascent, descent } = fontMetrics(font, bold, weight);
  // 줄 간격(lineHeight, 글자 크기에 대한 배수)이 없는 옛 글 상자는 1.3배
  const lineHeight = size * (Number(spacing) > 0 ? Number(spacing) : LINE_HEIGHT);
  const baseline = (lineHeight - (ascent + descent) * size) / 2 + ascent * size;
  const widths = rows.map(measure);
  // 빈 글 상자도 누를 수 있는 너비
  const nw = wrapWidth || Math.max(size * 0.6, ...widths);
  const lines = rows.map((row, i) => ({
    text: row,
    x: align === "center" ? (nw - widths[i]) / 2 : align === "right" ? nw - widths[i] : 0,
    y: i * lineHeight + baseline,
  }));
  return { nw, nh: lineHeight * rows.length, lines };
};

export { fontOf };
