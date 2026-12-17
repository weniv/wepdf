// 글 상자에 쓰는 글꼴. 화면(renderer/fonts.js)과 저장(buildPdf.cjs)이 같은 파일을 쓴다.
//
// PDF에는 쓴 글자만 담는다(부분 포함). pdf-lib의 부분 포함(fontkit)은 한글 글꼴 몇 가지에서 글자가 빠지거나
// OTF(CFF) 글꼴이 깨져서, HarfBuzz(subset-font)로 줄인 TTF를 통째로 넣는다. 그래서 글꼴은 모두 TTF다.
//
// 글꼴 파일 읽기와 부분 포함은 도는 곳마다 다르다 (setFontPlatform): Node는 파일과 subset-font, 웹판(브라우저)은
// 정적 파일(/app-fonts/)과 같은 HarfBuzz wasm(desktop/pdf/hbSubset.mjs). 주지 않으면 Node 방식을 쓴다.
// Node 모듈은 Node에서만 부른다 (웹판 빌드는 빈 모듈로 바꾼다, web/vite.config.js).
const nodePlatform = () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = path.join(__dirname, "../fonts");
  return {
    readFont: async (file) => fs.promises.readFile(path.join(dir, file)),
    subset: (bytes, text, options) => require("subset-font")(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), text, options),
  };
};
let platform = null;
/** 글꼴 읽기·부분 포함 방법: { readFont(file) → Promise<Uint8Array>, subset(bytes, text, options) → Promise<Uint8Array> } */
const setFontPlatform = (value) => {
  platform = value;
  fileCache.clear();
};
const platformOf = () => (platform ??= nodePlatform());

/**
 * 글꼴 이름 → 굵기별 파일. 가변 글꼴은 axes로 굵기를 고정해 담는다.
 * 가변 글꼴의 굵기는 faceKey가 100~900으로 묶어 고르므로, 굵기 축(wght)이 100~900을 다 덮는 글꼴만 가변으로 둔다
 * (Noto Sans KR 100~900, 프리텐다드 45~920, 나눔스퀘어 네오 100~900). 화면도 CSS 굵기를 wght 값 그대로 쓴다.
 */
const FONTS = {
  noto: {
    label: "본고딕 (Noto Sans KR)",
    regular: { file: "NotoSansKR-VF.ttf", axes: { wght: 400 } },
    bold: { file: "NotoSansKR-VF.ttf", axes: { wght: 700 } },
  },
  maru: {
    label: "마루 부리 (명조)",
    regular: { file: "MaruBuri-Regular.ttf" },
    bold: { file: "MaruBuri-Bold.ttf" },
  },
  barun: {
    label: "나눔바른고딕",
    regular: { file: "NanumBarunGothic.ttf" },
  },
  pretendard: {
    label: "프리텐다드",
    regular: { file: "PretendardVariable.ttf", axes: { wght: 400 } },
    bold: { file: "PretendardVariable.ttf", axes: { wght: 700 } },
  },
  // 공식 가변 글꼴(NanumSquareNeo-Variable.ttf)은 Chromium이 읽지 못해(OTS 오류) 보통·굵게 두 파일을 쓴다
  squareneo: {
    label: "나눔스퀘어 네오",
    regular: { file: "NanumSquareNeo-bRg.ttf" },
    bold: { file: "NanumSquareNeo-cBd.ttf" },
  },
  myeongjo: {
    label: "나눔명조",
    regular: { file: "NanumMyeongjo-Regular.ttf" },
    bold: { file: "NanumMyeongjo-Bold.ttf" },
  },
  paperlogy: {
    label: "페이퍼로지",
    regular: { file: "Paperlogy-4Regular.ttf" },
    bold: { file: "Paperlogy-7Bold.ttf" },
  },
  pen: {
    label: "나눔손글씨 펜",
    regular: { file: "NanumPenScript-Regular.ttf" },
  },
  d2coding: {
    label: "D2Coding (코드)",
    regular: { file: "D2Coding-Regular.ttf" },
  },
};
const DEFAULT_FONT = "noto";

/**
 * 글 상자의 글꼴 변형 키 (굵게가 없는 글꼴은 보통으로). 가변 글꼴은 굵기(weight)를 100 단위로 고를 수 있어
 * 400·700이 아니면 "noto-w800"처럼 굵기를 키에 담는다 (화면 renderer/lib/fontList.js weightOf와 같은 규칙).
 */
const faceKey = (font, bold, weight) => {
  const family = FONTS[font] ? font : DEFAULT_FONT;
  if (weight && FONTS[family].regular.axes) {
    const value = Math.min(900, Math.max(100, Math.round(weight / 100) * 100));
    if (value === 400) return `${family}-regular`;
    if (value === 700) return `${family}-bold`;
    return `${family}-w${value}`;
  }
  return `${family}-${bold && FONTS[family].bold ? "bold" : "regular"}`;
};

const faceOf = (key) => {
  const [family, weight] = key.split("-");
  if (weight.startsWith("w")) return { ...FONTS[family].regular, axes: { wght: Number(weight.slice(1)) } };
  return FONTS[family][weight];
};

const fileCache = new Map();
const readFontFile = (file) => {
  if (!fileCache.has(file)) {
    const loading = platformOf().readFont(file);
    loading.catch(() => fileCache.delete(file));
    fileCache.set(file, loading);
  }
  return fileCache.get(file);
};

/** 부분 포함 설정: 데스크톱과 웹판이 같은 값을 쓴다 */
const SUBSET_DROP_TABLES = ["GSUB", "GPOS", "GDEF", "BASE", "JSTF", "STAT", "HVAR", "VVAR", "MVAR", "avar"];

/**
 * pdf-lib(fontkit)은 빈 글자(띄어쓰기 등)도 glyf 표에서 글자 머리(10바이트)를 읽는다. 마지막 글자가 비어 있고
 * glyf 표가 파일 맨 끝이면 파일 밖을 읽다가 멈춘다 (나눔명조·나눔손글씨 펜은 띄어쓰기의 글자 번호가 뒤쪽이라 이렇게 된다).
 * 그래서 glyf 표가 파일 끝에 붙어 있으면 끝에 0을 몇 바이트 덧붙인다. 표 밖의 덧붙인 바이트는 글꼴로 읽히지 않는다.
 */
const GLYF_HEADER = 10;
const padGlyfEnd = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(4);
  for (let i = 0; i < numTables; i += 1) {
    const record = 12 + i * 16;
    if (view.getUint32(record) !== 0x676c7966) continue; // 'glyf'
    const end = view.getUint32(record + 8) + view.getUint32(record + 12);
    if (end + GLYF_HEADER <= bytes.byteLength) return bytes;
    const padded = new Uint8Array(Math.ceil((end + GLYF_HEADER) / 4) * 4);
    padded.set(bytes);
    return padded;
  }
  return bytes;
};

/** 그 글자들만 담은 TTF 바이트 */
const subsetFace = async (key, text) => {
  const face = faceOf(key);
  // 빈 글 상자만 있어도 글꼴은 만들 수 있게 공백 하나는 넣는다.
  // PDF에서는 글자 모양 바꾸기(합자 등)를 하지 않으므로 그 표를 뺀다. 가변 글꼴의 굵기를 고정한 뒤 남는 GDEF 등을
  // pdf-lib(fontkit)이 읽지 못하는 문제도 이것으로 피한다.
  const bytes = await platformOf().subset(await readFontFile(face.file), text || " ", {
    targetFormat: "truetype",
    dropTables: SUBSET_DROP_TABLES,
    ...(face.axes ? { variationAxes: face.axes } : {}),
  });
  return padGlyfEnd(bytes);
};

const POSTSCRIPT_NAMES = {
  noto: "NotoSansKR",
  maru: "MaruBuri",
  barun: "NanumBarunGothic",
  pretendard: "Pretendard",
  squareneo: "NanumSquareNeo",
  myeongjo: "NanumMyeongjo",
  paperlogy: "Paperlogy",
  pen: "NanumPen",
  d2coding: "D2Coding",
};
const WEIGHT_STYLES = { 100: "Thin", 200: "ExtraLight", 300: "Light", 400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold", 800: "ExtraBold", 900: "Black" };

/**
 * PDF에 적을 글꼴 이름(BaseFont): "ABCDEF+NotoSansKR-Bold". 앞 6글자는 부분 포함 표시(쓴 글자에 따라 달라진다).
 * 가변 글꼴을 줄인 TTF는 이름이 기본 굵기('NotoSansKR-Thin')로 남아, 그대로 쓰면 다시 열어 원래 글자 고치기를 할 때
 * 가는 글꼴로 알아본다. 그래서 담은 굵기 이름을 붙인다.
 */
const pdfFontName = (key, text = "") => {
  const [family, variant] = key.split("-");
  const weight = variant === "bold" ? 700 : variant?.startsWith("w") ? Number(variant.slice(1)) : 400;
  // FNV-1a 해시로 대문자 6글자 (같은 글자를 담으면 같은 표시)
  let hash = 0x811c9dc5;
  for (const ch of `${key}\u0000${text}`) hash = Math.imul(hash ^ ch.codePointAt(0), 0x01000193) >>> 0;
  let tag = "";
  for (let i = 0; i < 6; i += 1) {
    tag += String.fromCharCode(65 + (hash % 26));
    hash = Math.imul(hash ^ (i + 1), 0x01000193) >>> 0;
  }
  return `${tag}+${POSTSCRIPT_NAMES[family] || "Font"}-${WEIGHT_STYLES[weight] || "Regular"}`;
};

module.exports = { FONTS, DEFAULT_FONT, faceKey, faceOf, subsetFace, pdfFontName, setFontPlatform, SUBSET_DROP_TABLES };
// 글꼴 폴더 (Node에서만: 데스크톱 화면에 글꼴을 내주고, AI 연결이 글자 너비를 잰다)
Object.defineProperty(module.exports, "FONT_DIR", { enumerable: true, get: () => require("node:path").join(__dirname, "../fonts") });
