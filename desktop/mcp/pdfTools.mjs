// AI 연결(MCP)이 PDF를 읽고 고치는 일. 앱이 켜져 있지 않아도 동작한다 (파일을 바로 읽고 새 파일로 쓴다).
//
// 앱과 같은 코드를 쓴다: PDF 만들기·되살리기·원래 글자 지우기는 desktop/pdf, 좌표·쪽 번호·글꼴 고르기는 renderer/lib,
// 글자 읽기는 pdf.js(화면과 같은 라이브러리). 그래서 AI가 만든 PDF를 앱에서 열면 글 상자·도장·고친 글자를 그대로 다시 고칠 수 있다.
//
// 닿을 수 있는 곳: 사용자가 고른 PDF 폴더(settings.json의 aiFolders) 안, 그리고 지금 wepdf에 열려 있는 파일.
// 원본은 절대 덮어쓰지 않는다. 고친 결과는 늘 새 파일(기본: '이름 (AI 수정).pdf', 원본과 같은 폴더)로 저장하고, 이미 있는 파일에도 쓰지 않는다.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { arrangeList, createPage, newId } from "../renderer/lib/docState.js";
import { clampBox, displayBoxOf, displaySize, itemBox, newItemPlace, normalizeAngle, placeItem, totalRotation } from "../renderer/lib/geometry.js";
import { DEFAULT_FONT, FONTS as UI_FONTS, fontForPdf, fontOf } from "../renderer/lib/fontList.js";
import { FORMATS, PAGE_NUMBER_TAG, POSITIONS, pageNumberItems } from "../renderer/lib/pageNumbers.js";
import { layoutText, lineWidth } from "./textLayout.mjs";
import { wrapRows } from "../renderer/lib/textWrap.js";
import { imagePage } from "../renderer/lib/imagePage.js";
import { linePlace, makeBoxItem } from "../renderer/lib/tools.js";
import { chartItems, CHART_TYPES } from "./chartItems.mjs";
import { BridgeError, createBridge } from "./bridge.mjs";

const require = createRequire(import.meta.url);
const { buildPdf } = require("../pdf/buildPdf.cjs");
const { loadPdf } = require("../pdf/pdfLib.cjs");
const { inspectRegion } = require("../pdf/editText.cjs");
const { readPdfBytes } = require("../main/pdfFiles.cjs");
const notices = require("../pdf/notices.cjs");
const { createStampStore } = require("../main/stamps.cjs");
const { readFields, TYPE_LABELS } = require("../pdf/forms.cjs");

const isMac = process.platform === "darwin";
const isWindows = process.platform === "win32";
const MAX_LIST = 500;
const MAX_HITS = 200;
const MAX_DEPTH = 8;
const MAX_SEARCH_FILES = 200;
// 양식 칸 하나에 적는 고를 것 수
const MAX_OPTIONS = 40;
// 도구 결과 한 번의 크기. AI 앱은 긴 결과를 자르거나 받지 않는다(Claude Code는 약 2만 5천 토큰). 쪽 단위로 끊고 이어 읽는 법을 알린다.
// 한글은 글자 하나가 토큰 하나쯤이라 영문보다 훨씬 무겁다: 영문(ASCII) 1, 그 밖의 글자 3으로 세어 MAX_TEXT(한글 1만 자쯤)까지. 영문은 아래 MAX_CHARS가 먼저 찬다
const MAX_TEXT = 30_000;
export const textCost = (text) => {
  let cost = 0;
  for (const ch of String(text)) cost += ch.charCodeAt(0) < 0x80 ? 1 : 3;
  return cost;
};
// 글자 수로도 막는다. Claude Code는 결과가 한도를 넘으면 통째로 버리므로, 결과 전체 24,000자(server.cjs RESULT_LIMIT) 안쪽에서
// 머리말·이어 읽기 안내 몫을 남긴다 (영문은 이 글자 수가, 한글은 무게가 먼저 찬다)
export const MAX_CHARS = 22_000;
/** 결과 몫을 세는 그릇 { cost, chars } */
const newBudget = () => ({ cost: 0, chars: 0 });
/** 지금까지 쓴 몫(used)에 text를 더하면 넘치는지 */
const overBudget = (used, text) => used.cost + textCost(text) > MAX_TEXT || used.chars + text.length > MAX_CHARS;
/** text(와 줄바꿈 하나)를 쓴 몫에 더한다 */
const spend = (used, text) => {
  used.cost += textCost(text) + 1;
  used.chars += text.length + 1;
};
/** 무게·글자 수가 몫을 넘지 않는 앞부분. 줄이 있으면 줄 경계에서 자른다 */
export const cutToBudget = (text) => {
  const whole = String(text);
  let cost = 0;
  let out = "";
  for (const ch of whole) {
    cost += ch.charCodeAt(0) < 0x80 ? 1 : 3;
    if (cost > MAX_TEXT || out.length + ch.length > MAX_CHARS) break;
    out += ch;
  }
  const lineEnd = out.length < whole.length ? out.lastIndexOf("\n") : -1;
  return lineEnd > 0 ? out.slice(0, lineEnd) : out;
};
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "release"]);
const SUFFIX = "AI 수정";
/** 숫자거나 숫자 글("12.5")인가. null·빈 글자·공백은 Number()가 0으로 읽어 쪽 모서리에 놓이므로 값이 없는 것으로 본다 */
const isNumeric = (value) => (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)));
/** AI가 만든 '이름 (AI 수정).pdf'·'이름 (AI 수정 2).pdf' 사본인가 */
const AI_COPY = /\s*\(AI 수정(?: \d+)?\)\.pdf$/i;

export class ToolError extends Error {}

// 폴더 밖 오류에 늘 붙이는 등록 방법 (AI가 앱을 끄고 settings.json을 직접 고치지 않게)
const HOW_TO_ADD =
  "폴더를 더하려면 request_folder_access 도구에 그 폴더(또는 파일) 경로를 주세요. wepdf 창에 사용자에게 허락을 묻는 창이 떠요(앱이 켜져 있어야 해요). " +
  "사용자가 직접 wepdf 메뉴 AI → 'AI가 볼 PDF 폴더…'에서 더할 수도 있어요. settings.json을 직접 고치지 마세요.";

// ── 경로 ──────────────────────────────────────────────────────────────

const comparable = (filePath) => (isWindows || isMac ? filePath.toLowerCase() : filePath);
const samePath = (a, b) => comparable(path.resolve(a)) === comparable(path.resolve(b));
const isInside = (filePath, dir) => {
  const relative = path.relative(comparable(path.resolve(dir)), comparable(path.resolve(filePath)));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** 바로가기(심볼릭 링크)를 풀어 실제 경로로. 아직 없는 파일은 있는 위쪽 폴더까지 풀고 나머지를 붙인다. */
const realPath = (filePath) => {
  let current = path.resolve(filePath);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(filePath);
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
};

const readJson = (filePath) => {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
};

const isAlive = (pid) => {
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

const isPdfPath = (filePath) => /\.pdf$/i.test(filePath);
const isImagePath = (filePath) => /\.(png|jpe?g)$/i.test(filePath);

// ── 쪽 번호 고르기 ("1-3,5", [1, 2], "all") ───────────────────────────

/** 1부터 세는 쪽 번호들 → 0부터 세는 번호 목록 (적은 순서대로, 겹쳐도 그대로) */
export const parsePages = (spec, count, { name = "pages" } = {}) => {
  if (spec === undefined || spec === null || spec === "" || spec === "all") return Array.from({ length: count }, (_, i) => i);
  const parts = Array.isArray(spec) ? spec.map(String) : String(spec).split(",");
  const out = [];
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    const single = /^\d+$/.test(part) ? Number(part) : null;
    const [from, to] = range ? [Number(range[1]), Number(range[2])] : [single, single];
    if (!from || !to) throw new ToolError(`${name}: '${part}'를 쪽 번호로 읽지 못했어요. 예: "1-3,5"`);
    if (from > count || to > count) throw new ToolError(`${name}: ${Math.max(from, to)}쪽이 없어요. 이 PDF는 ${count}쪽이에요.`);
    const step = from <= to ? 1 : -1;
    for (let n = from; n !== to + step; n += step) out.push(n - 1);
  }
  if (!out.length) throw new ToolError(`${name}: 쪽 번호를 주세요. 예: "1-3,5"`);
  return out;
};

const pageLabel = (indexes) => {
  const numbers = indexes.map((i) => i + 1);
  return numbers.length === 1 ? `${numbers[0]}쪽` : `${numbers[0]}-${numbers.at(-1)}쪽`;
};

// ── 그림 크기 (PNG·JPEG) ──────────────────────────────────────────────

export const imageSize = (bytes) => {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes.length > 24) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { type: "png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (view.getUint8(offset) !== 0xff) return null;
      const marker = view.getUint8(offset + 1);
      const length = view.getUint16(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: "jpg", width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
      }
      offset += 2 + length;
    }
  }
  return null;
};

/** 그림 파일 첫 바이트로 PNG·JPEG가 아닌 흔한 형식을 알아본다 (안내 문구용) */
const otherImageKind = (bytes) => {
  const head = (n) => String.fromCharCode(...bytes.slice(0, n));
  if (head(4) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "WEBP";
  if (head(3) === "GIF") return "GIF";
  if (head(2) === "BM") return "BMP";
  if (head(4) === "II*\0" || head(4) === "MM\0*") return "TIFF";
  if (/^\s*(<\?xml|<svg)/i.test(String.fromCharCode(...bytes.slice(0, 64)))) return "SVG";
  return null;
};
const PNG_HINT = "AI 연결은 PNG·JPEG 그림만 받아요. 다른 형식(WEBP·GIF·BMP·SVG 등)은 PNG로 바꿔서 다시 주세요 (그림판·미리 보기에서 PNG로 저장하거나 변환 도구를 쓰세요).";
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_IMAGES_PER_CALL = 60;

/** 그림 바이트가 PNG·JPEG이고 크기를 읽을 수 있는지 본다. 아니면 ToolError */
const checkImage = (bytes, label) => {
  if (bytes.length > MAX_IMAGE_BYTES) throw new ToolError(`${label}: 그림이 너무 커요 (${Math.round(bytes.length / 1024 / 1024)}MB, 한 장 ${MAX_IMAGE_BYTES / 1024 / 1024}MB까지). 줄여서 다시 주세요.`);
  const info = imageSize(bytes);
  if (!info?.width || !info?.height) {
    const other = otherImageKind(bytes);
    throw new ToolError(`${label}: ${other ? `${other} 그림이에요. ` : "PNG·JPEG 그림으로 읽지 못했어요. "}${PNG_HINT}`);
  }
  return info;
};

/** image_base64 (data:image/png;base64,… 머리말이 붙어 있어도 된다) → 바이트 */
const decodeBase64Image = (text, label) => {
  if (typeof text !== "string" || !text.trim()) throw new ToolError(`${label}: base64 글이 비었어요.`);
  const body = text.replace(/^\s*data:[^;,]*;base64,/i, "").replace(/\s+/g, "");
  if (body.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) throw new ToolError(`${label}: 그림이 너무 커요 (한 장 ${MAX_IMAGE_BYTES / 1024 / 1024}MB까지). 줄여서 다시 주세요.`);
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(body)) throw new ToolError(`${label}: base64로 읽지 못했어요. 그림 파일 바이트를 base64로 인코딩한 글만 주세요.`);
  return new Uint8Array(Buffer.from(body, "base64"));
};

// ── pdf.js (글자 읽기) ────────────────────────────────────────────────

let pdfjsLoading = null;
const loadPdfjs = () => {
  if (!pdfjsLoading) {
    const entry = require.resolve("pdfjs-dist/legacy/build/pdf.mjs");
    const root = path.join(path.dirname(entry), "../..");
    // 설치판에는 쪽을 그림으로 그리는 canvas(@napi-rs/canvas)를 넣지 않는다. pdf.js가 읽을 때 만들어 두는
    // DOMMatrix 하나만 있으면 글자 읽기는 된다 (그리기에서만 쓴다)
    globalThis.DOMMatrix ??= class DOMMatrix {
      constructor([a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = []) {
        Object.assign(this, { a, b, c, d, e, f });
      }
    };
    pdfjsLoading = import(pathToFileURL(entry).href).then((pdfjs) => ({
      pdfjs,
      options: {
        // pdf.js는 "/"로 끝나는 주소 모양을 바란다 (Windows 경로도 /로)
        cMapUrl: `${path.join(root, "cmaps").replace(/\\/g, "/")}/`,
        cMapPacked: true,
        standardFontDataUrl: `${path.join(root, "standard_fonts").replace(/\\/g, "/")}/`,
        useSystemFonts: false,
        disableFontFace: true,
        isEvalSupported: false,
        enableXfa: false,
        verbosity: 0,
      },
    }));
    pdfjsLoading.catch(() => {
      pdfjsLoading = null;
    });
  }
  return pdfjsLoading;
};

/** 제어 문자(U+0000 등)로 적힌 띄어쓰기 글자를 띄어쓰기로 (renderer/lib/pdfjs.js plainText와 같다) */
const plainText = (str) => String(str || "").replace(/[\u0000-\u001f\u007f]/g, " ");

/** 쪽의 글자 조각 (기본 틀 pt) — renderer/lib/pdfjs.js pageText와 같다 */
const pageRuns = async (pdfjs, jsPage) => {
  const viewport = jsPage.getViewport({ scale: 1, rotation: 0 });
  const content = await jsPage.getTextContent();
  return content.items
    .map((item) => ({ ...item, str: plainText(item.str) }))
    .filter((item) => item.str && item.str.trim())
    .map((item) => {
      const [a, b, c, d, e, f] = pdfjs.Util.transform(viewport.transform, item.transform);
      const size = Math.hypot(c, d) || Math.hypot(a, b);
      const style = content.styles[item.fontName] || {};
      const ascent = style.ascent || 0.8;
      const vertical = Math.abs(b) > Math.abs(a);
      return { str: item.str, x: e, y: f - ascent * size, w: vertical ? item.height || size : item.width, h: size, size, vertical, baseline: f, fontFamily: style.fontFamily || "" };
    });
};

const centerInside = (run, rect) => {
  const cx = run.x + run.w / 2;
  const cy = run.y + run.h / 2;
  return cx >= rect.x && cx <= rect.x + rect.w && cy >= rect.y && cy <= rect.y + rect.h;
};

/**
 * 글자 조각을 줄 토막으로 묶는다. 기준선이 같고 사이가 글자 크기의 1.2배보다 가까우면 한 토막 (표 칸이 다르면 다른 토막).
 * renderer/lib/textLines.js lineBoxAt과 App.jsx textUnder의 규칙을 쪽 전체에 쓴 것이다.
 * @returns {Array<{ text, box, size, baseline, left, firstWidth, cover, serif, chars }>} 기본 틀
 */
export const segmentsOf = (runs) => {
  const horizontal = runs.filter((run) => !run.vertical && run.w > 0).sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const rows = [];
  for (const run of horizontal) {
    const row = rows.find((item) => Math.abs(item.baseline - run.baseline) < Math.max(item.size, run.size) * 0.35);
    if (row) row.runs.push(run);
    else rows.push({ baseline: run.baseline, size: run.size, runs: [run] });
  }
  const segments = [];
  for (const row of rows) {
    const sorted = row.runs.sort((a, b) => a.x - b.x);
    let current = [];
    const flush = () => {
      if (current.length) segments.push(makeSegment(current));
      current = [];
    };
    for (const run of sorted) {
      const previous = current.at(-1);
      if (previous && run.x - (previous.x + previous.w) >= Math.max(previous.size, run.size) * 1.2) flush();
      current.push(run);
    }
    flush();
  }
  return segments.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
};

const makeSegment = (runs) => {
  const chars = [];
  for (const run of runs) {
    const letters = [...run.str];
    const step = run.w / Math.max(1, letters.length);
    letters.forEach((ch, i) => chars.push({ ch, x: run.x + step * i, w: step, run }));
  }
  let text = "";
  const offsets = [];
  chars.forEach((c, i) => {
    // 띄어쓰기는 한 칸만 (바꿔 넣은 제어 문자와 원래 띄어쓰기가 붙어 있는 일이 많다)
    if (c.ch === " " && text.endsWith(" ")) return;
    const previous = chars[i - 1];
    if (previous && previous.run !== c.run && c.x - (previous.x + previous.w) > c.run.size * 0.2 && !text.endsWith(" ") && c.ch !== " ") {
      text += " ";
      offsets.push(null);
    }
    offsets.push(i);
    text += c.ch;
  });
  const lead = text.length - text.trimStart().length;
  const sizes = runs.map((run) => run.size).sort((a, b) => a - b);
  const size = Math.max(4, Math.round(sizes[Math.floor(sizes.length / 2)] * 2) / 2);
  const x0 = Math.min(...chars.map((c) => c.x));
  const x1 = Math.max(...chars.map((c) => c.x + c.w));
  const y0 = Math.min(...runs.map((run) => run.y));
  const y1 = Math.max(...runs.map((run) => run.y + run.h));
  const pad = Math.max(1, size * 0.12);
  return {
    text: text.trim(),
    // text의 글자 자리(trim 뒤) → chars 번호 (끼워 넣은 띄어쓰기는 null)
    offsets: offsets.slice(lead, lead + text.trim().length),
    chars,
    size,
    baseline: runs[0].baseline,
    left: x0,
    firstWidth: x1 - x0,
    serif: runs.some((run) => /serif/i.test(run.fontFamily) && !/sans/i.test(run.fontFamily)),
    box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
    cover: { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 },
  };
};

/** 토막 안에서 글자 [start, end)가 차지하는 기본 틀 상자 */
const subBox = (segment, start, end) => {
  const chars = segment.offsets.slice(start, end).filter((i) => i !== null).map((i) => segment.chars[i]);
  if (!chars.length) return segment.box;
  const x0 = Math.min(...chars.map((c) => c.x));
  const x1 = Math.max(...chars.map((c) => c.x + c.w));
  return { x: x0, y: segment.box.y, w: x1 - x0, h: segment.box.h };
};

const round = (value) => Math.round(value * 10) / 10;

/** 위에서 아래로, 같은 줄(세로 가운데가 글자 높이의 절반 안)은 왼쪽에서 오른쪽으로 */
const readingOrder = (lines) => {
  const rows = [];
  for (const line of [...lines].sort((a, b) => a.box.y + a.box.h / 2 - (b.box.y + b.box.h / 2))) {
    const middle = line.box.y + line.box.h / 2;
    const row = rows.at(-1);
    if (row && Math.abs(middle - row.middle) < Math.min(row.height, line.box.h) / 2) row.lines.push(line);
    else rows.push({ middle, height: line.box.h, lines: [line] });
  }
  return rows.flatMap((row) => row.lines.sort((a, b) => a.box.x - b.box.x));
};
const describeBox = (box) => `x=${round(box.x)} y=${round(box.y)} w=${round(box.w)} h=${round(box.h)}`;

// ── 글 상자 다시 배치 (App.jsx relayoutText와 같다) ────────────────────

const relayoutText = (page, item, patch) => {
  const next = { ...item, ...patch };
  const layout = layoutText(next);
  const box = itemBox(item, page);
  const [w, h] = box.turn % 180 ? [layout.nh, layout.nw] : [layout.nw, layout.nh];
  const align = item.align || "left";
  const x = box.turn ? box.x : align === "center" ? box.x + box.w / 2 - w / 2 : align === "right" ? box.x + box.w - w : box.x;
  return { ...patch, lines: layout.lines, ...placeItem(item, page, { x, y: box.y, w, h }) };
};

/** 원래 줄 너비에 맞는 자간 (App.jsx fitTracking과 같다) */
const fitTracking = (segment, style) => {
  const count = [...segment.text].length;
  if (count < 2 || !segment.firstWidth) return undefined;
  const natural = lineWidth(segment.text, style.font, style.bold, style.weight) * style.size;
  const tracking = Math.round(((segment.firstWidth - natural) / (style.size * (count - 1))) * 1000) / 1000;
  return Math.abs(tracking) < 0.005 ? undefined : Math.min(0.2, Math.max(-0.2, tracking));
};

/**
 * 글을 너비(pt) 안으로 줄 바꾼다. 띄어쓰기에서 먼저 나누고, 한 낱말이 너비보다 길면 글자 단위로 나눈다.
 * 줄 너비는 글 상자와 같은 방법(HarfBuzz)으로 재고, 나누는 규칙은 화면의 폭 정한 글 상자와 같다(renderer/lib/textWrap.js).
 */
export const wrapText = (text, maxWidth, style) => wrapRows(text, maxWidth, (value) => lineWidth(value, style.font, style.bold, style.weight) * style.size).join("\n");

const FONT_KEYS = Object.keys(UI_FONTS);
const COLOR = /^#[0-9a-f]{6}$/i;

// ── 도구 ──────────────────────────────────────────────────────────────

/**
 * @param {{ userDataDir: string, bridge?: object, askTimeoutMs?: number }} options
 *   userDataDir: 앱의 사용자 데이터 폴더 (settings.json, ai-session.json, stamps/가 있는 곳)
 *   bridge: 켜진 앱으로 가는 통로 (bridge.mjs createBridge, 시험에서는 가짜)
 *   askTimeoutMs: 폴더 허락을 기다리는 시간. AI 앱이 도구 하나를 1분쯤에서 끊는 일이 많아 그보다 짧게 둔다
 */
export const createPdfTools = ({ userDataDir, bridge = createBridge({ userDataDir }), askTimeoutMs = 50_000 }) => {
  const settings = () => readJson(path.join(userDataDir, "settings.json")) || {};
  const folders = () =>
    (Array.isArray(settings().aiFolders) ? settings().aiFolders : []).filter((dir) => typeof dir === "string" && fs.existsSync(dir)).map((dir) => realPath(dir));

  /** 지금 wepdf에 열린 파일. 앱이 꺼져 있으면 빈 목록 */
  const openDocuments = () => {
    const session = readJson(path.join(userDataDir, "ai-session.json"));
    if (!session || !isAlive(session.pid) || !Array.isArray(session.documents)) return [];
    return session.documents.filter((doc) => doc && typeof doc === "object");
  };

  const isAllowed = (filePath) =>
    folders().some((dir) => samePath(dir, filePath) || isInside(filePath, dir)) ||
    openDocuments().some((doc) => doc.path && samePath(realPath(doc.path), filePath));

  const folderHint = () => {
    const list = folders();
    return list.length ? `지금 AI가 볼 수 있는 PDF 폴더: ${list.join(", ")}` : "AI가 볼 PDF 폴더가 아직 없어요.";
  };
  const isInFolders = (target) => folders().some((dir) => samePath(dir, target) || isInside(target, dir));

  const toAbsolute = (input, base) => {
    if (typeof input !== "string" || !input.trim()) throw new ToolError("경로(path)를 주세요.");
    let raw = input.trim();
    if (/^file:/i.test(raw)) {
      try {
        raw = fileURLToPath(raw);
      } catch {
        throw new ToolError("file: 주소를 경로로 풀지 못했어요. 경로를 주세요.");
      }
    }
    if (path.isAbsolute(raw)) return raw;
    const dir = base || folders()[0];
    if (!dir) throw new ToolError(`상대 경로를 풀 폴더가 없어요. 절대 경로를 주세요. ${folderHint()}`);
    return path.join(dir, raw);
  };

  /** 읽을 PDF: 닿을 수 있는 곳의 있는 파일 */
  const resolveInput = (input, { kind = "pdf" } = {}) => {
    const filePath = realPath(toAbsolute(input));
    if (!isAllowed(filePath)) throw new ToolError(`AI가 볼 수 있는 폴더 밖의 파일이에요: ${filePath}\n${folderHint()}\n${HOW_TO_ADD} 이 파일을 wepdf에서 열어 두어도 다룰 수 있어요.`);
    if (kind === "pdf" && !isPdfPath(filePath)) throw new ToolError(`PDF 파일(.pdf)만 다뤄요: ${filePath}`);
    if (kind === "image" && !isImagePath(filePath)) throw new ToolError(`PNG·JPEG 그림 파일만 받아요: ${filePath}
${PNG_HINT}`);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      // 이름이 비슷한 파일을 알려 준다 (확장자·띄어쓰기·대소문자 차이)
      const loose = (name) => name.toLowerCase().replace(/\.pdf$/i, "").replace(/[\s_()-]+/g, "");
      let near = [];
      try {
        const wanted = loose(path.basename(filePath));
        near = fs.readdirSync(path.dirname(filePath)).filter((name) => isPdfPath(name) && wanted && (loose(name).includes(wanted) || wanted.includes(loose(name)))).slice(0, 5);
      } catch {
        // 폴더도 없다
      }
      throw new ToolError(`파일이 없어요: ${filePath}\n${near.length ? `같은 폴더의 비슷한 파일: ${near.join(", ")}` : "list_pdfs로 파일 이름을 확인해 주세요."}`);
    }
    return filePath;
  };

  /**
   * 고친 PDF를 저장할 곳. 주지 않으면 원본 옆 '이름 (AI 수정).pdf' (있으면 번호를 붙인다).
   * 원본이나 이미 있는 파일에는 쓰지 않는다. 닿을 수 있는 곳이거나 원본과 같은 폴더여야 한다.
   */
  const resolveOutput = (output, firstInput, inputs, defaultBase) => {
    const dir = path.dirname(firstInput);
    if (output !== undefined && output !== null && output !== "") {
      let target = realPath(toAbsolute(output, dir));
      if (!isPdfPath(target)) target = `${target}.pdf`;
      if (inputs.some((input) => samePath(input, target))) throw new ToolError("원본 PDF에는 덮어쓰지 않아요. 다른 이름(output)을 주세요.");
      if (!isAllowed(target) && !samePath(path.dirname(target), dir)) throw new ToolError(`'${target}'에는 저장할 수 없어요. 원본과 같은 폴더나 AI가 볼 수 있는 폴더에만 저장해요.\n${folderHint()}\n${HOW_TO_ADD}`);
      if (fs.existsSync(target)) throw new ToolError(`'${target}'이(가) 이미 있어요. 이미 있는 파일에는 쓰지 않으니 다른 이름(output)을 주세요.`);
      if (!fs.existsSync(path.dirname(target))) throw new ToolError(`폴더가 없어요: ${path.dirname(target)}`);
      return target;
    }
    // 앞에서 AI가 만든 파일을 다시 고치면 '이름 (AI 수정 2).pdf'처럼 번호만 올린다
    const base = (defaultBase || path.parse(firstInput).name).replace(/\s*\(AI 수정(?: \d+)?\)$/, "");
    for (let n = 1; n < 1000; n += 1) {
      const target = path.join(dir, `${base} (${SUFFIX}${n > 1 ? ` ${n}` : ""}).pdf`);
      if (!fs.existsSync(target)) return target;
    }
    throw new ToolError("저장할 이름을 정하지 못했어요. output을 주세요.");
  };

  /** 앱에 열려 있고 저장하지 않은 고친 내용이 있으면 알린다 (디스크의 마지막 저장본을 쓴다) */
  const dirtyNotice = (files) => {
    const dirty = openDocuments().filter((doc) => doc.dirty && doc.path && files.some((file) => samePath(realPath(doc.path), file)));
    return dirty.length
      ? `\n참고: ${dirty.map((doc) => `'${path.basename(doc.path)}'`).join(", ")}은(는) wepdf에 저장하지 않은 고친 내용이 있어서, 마지막으로 저장한 파일을 바탕으로 했어요.`
      : "";
  };

  /**
   * PDF를 연다: 원본 바이트(wepdf가 덧붙인 것은 걷어 내고 되살린다), 쪽 목록(화면과 같은 모양), 덧붙인 그림.
   * @returns {Promise<{ file, id, bytes, pages, images, restored, pdfjs, js, close }>}
   */
  const openPdf = async (filePath, id = "a") => {
    let pdf;
    try {
      pdf = await readPdfBytes(await fs.promises.readFile(filePath));
    } catch (error) {
      throw new ToolError(error.code === "NOT_PDF" ? `PDF 파일이 아니에요: ${filePath}` : `읽지 못했어요: ${error.message}`);
    }
    if (pdf.encrypted) throw new ToolError(`'${path.basename(filePath)}'은(는) 여는 암호가 걸린 PDF라 다룰 수 없어요. wepdf 앱에서 암호를 넣어 열어 주세요.`);
    const { pdfjs, options } = await loadPdfjs();
    const task = pdfjs.getDocument({ ...options, data: pdf.bytes.slice() });
    let js;
    try {
      js = await task.promise;
    } catch (error) {
      await task.destroy().catch(() => {});
      throw new ToolError(`PDF를 열지 못했어요 (${path.basename(filePath)}): ${error.message}`);
    }
    const restored = new Map((pdf.restored?.pages || []).map((entry) => [entry.index, entry]));
    const pages = [];
    for (let index = 0; index < js.numPages; index += 1) {
      const jsPage = await js.getPage(index + 1);
      const [x0, y0, x1, y1] = jsPage.view;
      const base = { w: x1 - x0, h: y1 - y0, view: [x0, y0, x1, y1], pdfRotate: jsPage.rotate };
      pages.push(createPage({ src: id, index, base, items: restored.get(index)?.items || [], erase: restored.get(index)?.erase || [] }));
    }
    let libDoc = null;
    const runCache = new Map();
    return {
      file: filePath,
      id,
      bytes: pdf.bytes,
      pages,
      images: { ...(pdf.restored?.images || {}) },
      restored: !!pdf.restored,
      /** 편집 제한(보안 설정)을 풀어 연 PDF (저장하면 보안 설정이 없다) */
      unlocked: !!pdf.unlocked,
      /** 전자서명이 있다 (고친 새 파일에서는 서명이 무효가 된다) */
      signed: !!pdf.signed,
      /** 쪽 글자 조각 (원래 글자를 지운 자리는 뺀다) */
      runs: async (page) => {
        if (page.src !== id) return [];
        if (!runCache.has(page.index)) runCache.set(page.index, js.getPage(page.index + 1).then((jsPage) => pageRuns(pdfjs, jsPage)));
        const runs = await runCache.get(page.index);
        return runs.filter((run) => !(page.erase || []).some((part) => !part.image && centerInside(run, part.rect)));
      },
      jsPage: (index) => js.getPage(index + 1),
      libPage: async (index) => {
        if (!libDoc) libDoc = loadPdf(pdf.bytes);
        return (await libDoc).getPage(index);
      },
      close: () => task.destroy(),
    };
  };

  const withPdfs = async (files, work) => {
    const docs = [];
    try {
      for (const [i, file] of files.entries()) docs.push(await openPdf(file, String.fromCharCode(97 + (i % 26)) + (i >= 26 ? i : "")));
      return await work(docs);
    } finally {
      await Promise.allSettled(docs.map((doc) => doc.close()));
    }
  };

  /** 쪽 목록을 PDF로 만들어 새 파일에 쓴다 */
  const savePdf = async ({ docs, pages, images, primary, target, forms = null, formFont }) => {
    const sources = new Map(docs.map((doc) => [doc.id, doc.bytes]));
    let formReport = null;
    const bytes = await buildPdf({
      forms,
      ...(formFont ? { formFont } : {}),
      onForms: (report) => {
        formReport = report;
      },
      sources,
      primary,
      pages: pages.map((page) => ({ src: page.src, index: page.index, rotate: totalRotation(page), view: page.base.view, items: page.items, erase: page.erase || [] })),
      images,
      keepEditable: settings().keepEditable !== false,
      title: path.parse(target).name,
    });
    // 이미 있는 파일에는 쓰지 않는다 (wx)
    await fs.promises.writeFile(target, bytes, { flag: "wx" });
    return { target, size: bytes.length, unlocked: docs.some((doc) => doc.unlocked), signed: docs.some((doc) => doc.signed), formReport };
  };

  const savedMessage = ({ target, size, unlocked, signed }, pages, extra = "") =>
    `새 파일로 저장했어요 (원본은 그대로예요): ${target}\n${pages.length}쪽, ${size > 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(size / 1024))}KB`}` +
    `${extra ? `\n${extra}` : ""}` +
    `${unlocked ? `\n${notices.AI_UNLOCKED}` : ""}` +
    `${signed ? `\n${notices.AI_SIGNED}` : ""}` +
    `\n앱에서 확인·수정하려면 open_in_wepdf로 열어 주세요.`;

  /** 쪽 하나 (1부터) */
  const pageAt = (doc, number) => {
    const n = Number(number);
    if (!Number.isInteger(n) || n < 1 || n > doc.pages.length) throw new ToolError(`page: 1~${doc.pages.length} 사이의 쪽 번호를 주세요.`);
    return doc.pages[n - 1];
  };

  /** 쪽에서 글을 찾는다: PDF 글자 토막과 글 상자. 화면 틀 상자로 돌려준다 */
  const findOnPage = async (doc, page, query) => {
    const needle = String(query).toLocaleLowerCase();
    const hits = [];
    for (const segment of segmentsOf(await doc.runs(page))) {
      const hay = segment.text.toLocaleLowerCase();
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
        hits.push({ kind: "pdf", segment, start: at, end: at + needle.length, box: displayBoxOf(page, subBox(segment, at, at + needle.length)), text: segment.text });
      }
    }
    for (const item of page.items) {
      if (item.type !== "text") continue;
      const hay = String(item.text).toLocaleLowerCase();
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
        hits.push({ kind: "item", item, start: at, end: at + needle.length, box: itemBox(item, page), text: item.text });
      }
    }
    return hits;
  };

  /** 못 찾았을 때: 띄어쓰기·줄바꿈을 빼고 견주어 비슷한 줄을 찾는다 (AI가 띄어쓰기를 다르게 준 경우가 많다) */
  const nearText = async (doc, pages, query) => {
    const squash = (text) => String(text).replace(/\s+/g, "").toLocaleLowerCase();
    const needle = squash(query);
    if (!needle) return [];
    const out = [];
    for (const page of pages) {
      for (const line of await pageLines(doc, page)) {
        if (squash(line.text).includes(needle)) out.push(`- ${page.index + 1}쪽: ${line.text.replace(/\n/g, " ").slice(0, 120)}`);
        if (out.length >= 5) return out;
      }
    }
    return out;
  };
  const nearHint = (near) => (near.length ? `\n띄어쓰기를 빼면 맞는 줄이 있어요. 아래 글에서 바꿀 부분을 그대로(띄어쓰기 포함) 주세요:\n${near.join("\n")}` : "");

  /** 쪽의 양식 칸 값과 메모(주석). 이 글은 쪽 글자(getTextContent)에 들어 있지 않다 */
  const pageNotes = async (doc, page) => {
    if (page.src !== doc.id) return [];
    let annotations = [];
    try {
      annotations = await (await doc.jsPage(page.index)).getAnnotations();
    } catch {
      return [];
    }
    const [vx0, , , vy1] = page.base.view;
    const boxOf = (rect) => displayBoxOf(page, { x: Math.min(rect[0], rect[2]) - vx0, y: vy1 - Math.max(rect[1], rect[3]), w: Math.abs(rect[2] - rect[0]), h: Math.abs(rect[3] - rect[1]) });
    const out = [];
    const seenRadio = new Set();
    for (const item of annotations) {
      if (item.fieldType && item.fieldName) {
        if (item.pushButton || item.fieldType === "Sig") continue;
        let value = item.fieldValue;
        if (item.checkBox) value = value && value !== "Off" ? "체크됨" : "체크 안 됨";
        else if (item.radioButton) {
          if (seenRadio.has(item.fieldName)) continue;
          seenRadio.add(item.fieldName);
          value = value && value !== "Off" ? `"${value}"` : "(고르지 않음)";
        } else value = Array.isArray(value) ? value.join(", ") : `"${value ?? ""}"`;
        out.push({ text: `[양식 칸] ${item.fieldName} = ${value}`, box: boxOf(item.rect) });
        continue;
      }
      const contents = item.contentsObj?.str || item.contents || "";
      const author = item.titleObj?.str || item.title || "";
      if (!contents.trim() || item.annotationType === 20) continue;
      out.push({ text: `[메모${author ? ` · ${author}` : ""}] ${contents.replace(/\s*\n\s*/g, " ").slice(0, 500)}`, box: boxOf(item.rect) });
    }
    return out;
  };

  /** 쪽에 보이는 글 (PDF 글자 + 글 상자), 위에서 아래로 */
  const pageLines = async (doc, page) => {
    const lines = segmentsOf(await doc.runs(page)).map((segment) => ({ text: segment.text, box: displayBoxOf(page, segment.box) }));
    for (const item of page.items) {
      if (item.type === "text" && item.text.trim()) lines.push({ text: item.text, box: itemBox(item, page), item: true });
    }
    return readingOrder(lines);
  };

  const pageHeader = (page, number) => {
    const { width, height } = displaySize(page);
    return `## ${number}쪽 (${round(width)}×${round(height)}pt, ${width > height ? "가로" : "세로"}${totalRotation(page) ? `, ${totalRotation(page)}° 돌림` : ""})`;
  };

  // ── 목록·읽기 ──

  const walkPdfs = (dirs, limit) => {
    const files = [];
    const visit = (dir, depth) => {
      if (files.length >= limit || depth > MAX_DEPTH) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, "ko"))) {
        if (files.length >= limit) return;
        if (entry.name.startsWith(".")) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) visit(full, depth + 1);
        } else if (entry.isFile() && isPdfPath(entry.name)) {
          // AI가 만든 사본은 원본이 같은 폴더에 있으면 목록·찾기에서 접는다 (같은 결과가 되풀이되지 않게). 이름을 직접 주면 열 수 있다
          if (AI_COPY.test(entry.name) && fs.existsSync(path.join(dir, entry.name.replace(AI_COPY, ".pdf")))) {
            files.omitted += 1;
            continue;
          }
          files.push(full);
        }
      }
    };
    files.omitted = 0;
    for (const dir of dirs) visit(dir, 0);
    return files;
  };

  const foldersFor = (folder) => {
    if (folder) {
      const dir = realPath(toAbsolute(folder));
      if (!isInFolders(dir)) throw new ToolError(`AI가 볼 수 있는 폴더 밖이에요: ${dir}\n${folderHint()}\n${HOW_TO_ADD}`);
      return [dir];
    }
    const list = folders();
    if (!list.length) throw new ToolError(`${folderHint()} ${HOW_TO_ADD}`);
    return list;
  };

  /** 그림 인자(경로 목록·base64 목록)를 바이트로. [{ bytes, info, label, file? }] */
  const loadImages = async ({ paths = [], base64s = [], required = true }) => {
    const out = [];
    if (!Array.isArray(paths)) throw new ToolError("image_paths: 그림 파일 경로의 배열을 주세요.");
    if (!Array.isArray(base64s)) throw new ToolError("images_base64: base64 글의 배열을 주세요.");
    if (paths.length + base64s.length > MAX_IMAGES_PER_CALL) throw new ToolError(`그림은 한 번에 ${MAX_IMAGES_PER_CALL}장까지예요.`);
    for (const item of paths) {
      const imageFile = resolveInput(item, { kind: "image" });
      const bytes = new Uint8Array(await fs.promises.readFile(imageFile));
      out.push({ bytes, info: checkImage(bytes, path.basename(imageFile)), label: path.basename(imageFile), file: imageFile });
    }
    for (const [i, text] of base64s.entries()) {
      const bytes = decodeBase64Image(text, `images_base64[${i}]`);
      out.push({ bytes, info: checkImage(bytes, `images_base64[${i}]`), label: `base64 그림 ${i + 1}` });
    }
    if (required && !out.length) throw new ToolError("그림을 주세요: image_paths(그림 파일 경로 배열) 또는 images_base64(base64 배열).");
    return out;
  };

  /** 그림 한 장당 쪽 하나 (A4) */
  const imagePages = (list, images) =>
    list.map((entry) => {
      const id = newId("img");
      images[id] = entry.bytes;
      return imagePage({ id, width: entry.info.width, height: entry.info.height });
    });

  /** 덧붙인 것 찾기: id로 */
  const findItem = (doc, id) => {
    for (const page of doc.pages) {
      const item = page.items.find((candidate) => candidate.id === id);
      if (item) return { page, item };
    }
    return null;
  };

  const ITEM_LABELS = { text: "글 상자", image: "그림·도장", rect: "사각형", ellipse: "원", line: "선", ink: "펜" };
  const ORDERS = { front: "맨 앞으로", back: "맨 뒤로", forward: "앞으로 한 칸", backward: "뒤로 한 칸" };
  const itemLabel = (item) => {
    if (item.type === "rect" && item.blend === "multiply") return "형광펜";
    if (item.type === "rect" && item.redact === true) return "가리기 상자";
    if (item.type === "line" && item.arrow) return "화살표";
    if (item.type === "ink" && item.blend === "multiply") return "형광펜(펜)";
    return ITEM_LABELS[item.type] || item.type;
  };

  const tools = {
    list_pdfs: async ({ folder, from } = {}) => {
      const open = openDocuments();
      const start = Number.isInteger(from) && from > 1 ? from : 1;
      const lines = [];
      if (open.length) {
        lines.push("wepdf에 열린 파일:");
        for (const doc of open) lines.push(`- ${doc.path || `${doc.title} (저장하지 않은 새 문서)`}${doc.active ? " ← 지금 보는 탭" : ""}${doc.dirty ? " (저장하지 않은 고친 내용 있음)" : ""}`);
        lines.push("");
      }
      let dirs;
      try {
        dirs = foldersFor(folder);
      } catch (error) {
        if (!folder && open.length) return `${lines.join("\n")}${folderHint()} ${HOW_TO_ADD}`;
        throw error;
      }
      // from번째부터 MAX_LIST개까지. 결과 몫이 차면 거기서 끊고 이어 볼 from을 알린다
      const limit = start - 1 + MAX_LIST;
      const files = walkPdfs(dirs, limit);
      lines.push(`PDF 폴더: ${dirs.join(", ")}`);
      if (!files.length) lines.push("(PDF가 없어요)");
      else if (start > files.length) throw new ToolError(`PDF가 ${files.length}개예요. from을 ${files.length} 이하로 주세요.`);
      const used = newBudget();
      spend(used, lines.join("\n"));
      let shown = start - 1;
      for (const file of files.slice(start - 1)) {
        let line = `- ${file}`;
        try {
          const stat = fs.statSync(file);
          line += ` (${Math.max(1, Math.round(stat.size / 1024))}KB, ${stat.mtime.toISOString().slice(0, 16).replace("T", " ")})`;
        } catch {
          // 그 사이 지워졌으면 경로만 적는다
        }
        if (overBudget(used, line)) break;
        lines.push(line);
        spend(used, line);
        shown += 1;
      }
      if (files.omitted) lines.push(`(AI 수정 사본 ${files.omitted}개는 원본이 있어 접었어요. 이름을 직접 주면 열 수 있어요)`);
      if (start > 1 || shown < files.length) lines.push(`(${start}~${shown}번째 PDF${files.length < limit ? ` / 전체 ${files.length}개` : ""})`);
      if (shown < files.length) lines.push(`… 목록이 길어서 ${shown}번째까지만 보였어요. 이어 보려면 from: ${shown + 1}로 다시 부르거나 folder로 좁혀 주세요.`);
      else if (files.length >= limit) lines.push(`… ${limit}번째까지만 찾았어요. folder로 좁혀 주세요.`);
      return lines.join("\n");
    },

    get_open_pdfs: async () => {
      const open = openDocuments();
      if (!open.length) return "wepdf가 꺼져 있거나 열린 파일이 없어요.";
      return open
        .map(
          (doc) =>
            `- ${doc.path || `${doc.title} (저장하지 않은 새 문서, 파일 경로 없음)`}${doc.active ? " ← 지금 보는 탭" : ""}` +
            `${Number.isInteger(doc.page) ? ` (지금 보는 쪽: ${doc.page}${Number.isInteger(doc.pages) ? `/${doc.pages}` : ""}쪽)` : ""}` +
            `${doc.dirty ? " (저장하지 않은 고친 내용 있음: 디스크의 파일은 고치기 전 상태)" : ""}`
        )
        .join("\n");
    },

    pdf_info: async ({ path: input }) => {
      const file = resolveInput(input);
      return withPdfs([file], async ([doc]) => {
        const lib = await loadPdf(doc.bytes);
        const items = doc.pages.reduce((sum, page) => sum + page.items.length, 0);
        const lines = [
          `파일: ${file}`,
          `쪽 수: ${doc.pages.length}`,
          lib.getTitle() ? `제목: ${lib.getTitle()}` : null,
          doc.restored ? `wepdf로 넣은 것: ${items}개 (글 상자·도장 등, 다시 고칠 수 있어요)` : null,
          doc.unlocked ? "보안 설정: 편집 제한이 걸려 있어요 (풀어서 읽고 고쳐요. 고친 새 파일에는 보안 설정이 없어요)" : null,
          doc.signed ? "전자서명: 있어요 (고치면 새 파일에서는 서명이 무효가 돼요. 원본은 그대로예요)" : null,
          (() => {
            const fields = readFields(lib).filter((field) => !["button", "signature"].includes(field.type));
            return fields.length ? `양식 칸: ${fields.length}개 (list_form_fields로 보고 fill_form으로 채워요)` : null;
          })(),
          "쪽 크기 (화면에 보이는 모양, pt. 1pt = 1/72인치, A4 = 595×842):",
        ].filter(Boolean);
        let previous = "";
        const used = newBudget();
        spend(used, lines.join("\n"));
        for (const [i, page] of doc.pages.entries()) {
          const { width, height } = displaySize(page);
          const text = `${round(width)}×${round(height)}${totalRotation(page) ? ` (${totalRotation(page)}° 돌림)` : ""}`;
          if (text !== previous || i === doc.pages.length - 1) {
            const line = `- ${i + 1}쪽: ${text}`;
            // 쪽 크기가 쪽마다 바뀌는 아주 긴 PDF는 목록이 끝없이 길어진다
            if (overBudget(used, line)) {
              lines.push(`… 쪽 크기가 자주 바뀌어 ${i}쪽까지만 적었어요. 다른 쪽의 크기는 read_pdf_text(pages)의 쪽 머리말에 나와요.`);
              break;
            }
            lines.push(line);
            spend(used, line);
          }
          previous = text;
        }
        return lines.join("\n") + dirtyNotice([file]);
      });
    },

    read_pdf_text: async ({ path: input, pages, positions = false }, { progress } = {}) => {
      const file = resolveInput(input);
      return withPdfs([file], async ([doc]) => {
        const indexes = parsePages(pages, doc.pages.length);
        const out = [`파일: ${file} (${doc.pages.length}쪽)`];
        if (positions) out.push("좌표는 쪽 왼쪽 위가 0인 pt (x 오른쪽, y 아래쪽). [글 상자]는 wepdf로 넣은 글, [양식 칸]은 PDF 양식 값, [메모]는 PDF 주석이에요.");
        let empty = 0;
        const used = newBudget();
        spend(used, out.join("\n"));
        let read = 0;
        for (const index of indexes) {
          const page = doc.pages[index];
          const lines = await pageLines(doc, page);
          const block = ["", pageHeader(page, index + 1)];
          const notes = await pageNotes(doc, page);
          if (!lines.length) {
            // 양식 칸·메모만 있는 쪽은 스캔한 PDF로 보지 않는다
            if (!notes.length) empty += 1;
            block.push("(쪽 글자 없음)");
          }
          for (const line of lines) block.push(`${positions ? `[${describeBox(line.box)}] ` : ""}${line.item ? "[글 상자] " : ""}${line.text}`);
          for (const note of notes) block.push(`${positions ? `[${describeBox(note.box)}] ` : ""}${note.text}`);
          let text = block.join("\n");
          // 너무 길면 쪽 단위로 끊는다. 한 쪽만으로도 넘치면 그 쪽을 자른다
          if (read > 0 && overBudget(used, text)) break;
          if (overBudget(newBudget(), text)) text = `${cutToBudget(text)}\n… (이 쪽 글이 길어서 앞부분만 보였어요. 뒷부분의 글은 search_pdfs로 찾아 보세요)`;
          out.push(text);
          spend(used, text);
          read += 1;
          if (read % 20 === 0) progress?.(read, indexes.length, `${read}/${indexes.length}쪽 읽는 중`);
        }
        if (empty === read && read === indexes.length) out.push("", "글자를 찾지 못했어요. 스캔한 PDF(글자가 그림으로 든 것)일 수 있어요.");
        if (read < indexes.length) {
          const rest = indexes.slice(read).map((index) => index + 1);
          const ordered = rest.every((n, i) => i === 0 || n === rest[i - 1] + 1);
          out.push(
            "",
            `… 글이 길어서 ${read}쪽까지만 보였어요 (고른 ${indexes.length}쪽 중). 이어서 읽으려면 pages: "${ordered ? `${rest[0]}-${rest.at(-1)}` : rest.join(",")}"로 다시 부르세요. 찾을 말이 있으면 search_pdfs가 더 빨라요.`
          );
        }
        return out.join("\n") + dirtyNotice([file]);
      });
    },

    search_pdfs: async ({ query, path: input, folder }, { progress } = {}) => {
      if (typeof query !== "string" || !query.trim()) throw new ToolError("찾을 말(query)을 주세요.");
      const files = input ? [resolveInput(input)] : walkPdfs(foldersFor(folder), MAX_SEARCH_FILES);
      const out = [];
      const skipped = [];
      let hits = 0;
      const used = newBudget();
      let full = false;
      for (const [fileIndex, file] of files.entries()) {
        if (full) break;
        progress?.(fileIndex, files.length, `${fileIndex + 1}/${files.length}번째 파일에서 찾는 중: ${path.basename(file)}`);
        try {
          await withPdfs([file], async ([doc]) => {
            let header = false;
            for (const page of doc.pages) {
              for (const hit of await findOnPage(doc, page, query.trim())) {
                // 파일 경로는 파일마다 한 번만 적는다 (결과가 짧아야 AI 앱이 자르지 않는다)
                const line = `- ${page.index + 1}쪽 [${describeBox(hit.box)}]${hit.kind === "item" ? " [글 상자]" : ""}: ${hit.text.replace(/\n/g, " ").slice(0, 300)}`;
                if (hits >= MAX_HITS || overBudget(used, header ? line : `${file}\n\n${line}`)) {
                  full = true;
                  return;
                }
                if (!header) {
                  out.push(`${out.length ? "\n" : ""}${file}`);
                  spend(used, `${file}\n`);
                  header = true;
                }
                hits += 1;
                out.push(line);
                spend(used, line);
              }
            }
          });
        } catch (error) {
          if (input) throw error;
          // 폴더를 찾을 때는 열지 못한 PDF(암호 등)는 건너뛰고 알린다
          skipped.push(`${path.basename(file)} (${error.message.split("\n")[0].slice(0, 80)})`);
        }
      }
      const copiesNote = files.omitted ? `\n(AI 수정 사본 ${files.omitted}개는 원본이 있어 찾지 않았어요. 사본에서 찾으려면 path로 주세요)` : "";
      const skippedNote = copiesNote + (skipped.length ? `\n열지 못해 건너뛴 파일 ${skipped.length}개: ${skipped.slice(0, 10).join(", ")}${skipped.length > 10 ? " …" : ""}` : "");
      if (!hits) return `'${query}'을(를) 찾지 못했어요 (${files.length}개 파일).${skippedNote}`;
      const limitNote = full ? `\n… ${hits}곳까지만 보였어요. path나 folder로 좁혀 주세요.` : "";
      const filesNote = !input && files.length >= MAX_SEARCH_FILES ? `\n(파일이 많아 처음 ${MAX_SEARCH_FILES}개만 찾았어요. folder로 좁혀 주세요.)` : "";
      return `'${query}' ${hits}곳:\n${out.join("\n")}${limitNote}${filesNote}${skippedNote}`;
    },

    // ── 쪽 정리 ──

    merge_pdfs: async ({ paths, output }) => {
      if (!Array.isArray(paths) || paths.length < 2) throw new ToolError("이어붙일 PDF를 두 개 이상(paths) 주세요.");
      const files = paths.map((item) => resolveInput(item));
      return withPdfs(files, async (docs) => {
        const pages = docs.flatMap((doc) => doc.pages);
        const images = Object.assign({}, ...docs.map((doc) => doc.images));
        const first = path.parse(files[0]).name;
        const target = resolveOutput(output, files[0], files, `${first} 외 ${files.length - 1}개`);
        const saved = await savePdf({ docs, pages, images, primary: docs[0].id, target });
        return savedMessage(saved, pages, `순서: ${files.map((file, i) => `${i + 1}. ${path.basename(file)} (${docs[i].pages.length}쪽)`).join(", ")}`) + dirtyNotice(files);
      });
    },

    extract_pages: async ({ path: input, pages: spec, output }) => {
      const file = resolveInput(input);
      return withPdfs([file], async ([doc]) => {
        const indexes = parsePages(spec, doc.pages.length);
        // 같은 쪽을 두 번 고르면 덧붙인 것도 따로인 사본이 되게 id를 새로 준다
        const seen = new Set();
        const pages = indexes.map((index) => {
          const page = doc.pages[index];
          if (!seen.has(index)) {
            seen.add(index);
            return page;
          }
          return { ...page, key: newId("p"), items: page.items.map((item) => ({ ...item, id: newId() })) };
        });
        const target = resolveOutput(output, file, [file], `${path.parse(file).name} (${pageLabel(indexes)})`);
        const saved = await savePdf({ docs: [doc], pages, images: doc.images, primary: doc.id, target });
        return savedMessage(saved, pages, `원본 쪽 순서: ${indexes.map((i) => i + 1).join(", ")}`) + dirtyNotice([file]);
      });
    },

    delete_pages: async ({ path: input, pages: spec, output }) => {
      const file = resolveInput(input);
      return withPdfs([file], async ([doc]) => {
        const remove = new Set(parsePages(spec, doc.pages.length));
        const pages = doc.pages.filter((page) => !remove.has(page.index));
        if (!pages.length) throw new ToolError("쪽을 모두 지울 수는 없어요. 한 쪽은 남겨 주세요.");
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages, images: doc.images, primary: doc.id, target });
        return savedMessage(saved, pages, `지운 쪽: ${[...remove].sort((a, b) => a - b).map((i) => i + 1).join(", ")}`) + dirtyNotice([file]);
      });
    },

    rotate_pages: async ({ path: input, pages: spec, angle, output }) => {
      const file = resolveInput(input);
      const delta = Number(angle);
      if (![90, 180, 270, -90].includes(delta)) throw new ToolError("angle: 90(오른쪽), -90(왼쪽), 180 중 하나를 주세요.");
      return withPdfs([file], async ([doc]) => {
        const turn = new Set(parsePages(spec, doc.pages.length));
        const pages = doc.pages.map((page) => (turn.has(page.index) ? { ...page, rotate: normalizeAngle((page.rotate || 0) + delta) } : page));
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages, images: doc.images, primary: doc.id, target });
        return savedMessage(saved, pages, `돌린 쪽: ${[...turn].sort((a, b) => a - b).map((i) => i + 1).join(", ")} (${delta > 0 ? "오른쪽" : "왼쪽"}으로 ${Math.abs(delta)}°)`) + dirtyNotice([file]);
      });
    },

    // ── 덧붙이기 ──

    add_text: async ({ path: input, page: number, text, x, y, size, font = DEFAULT_FONT, bold = false, color = "#000000", align = "left", width, line_height: lineHeight, after_text: afterText, gap = 6, output }) => {
      const file = resolveInput(input);
      if (typeof text !== "string" || !text.trim()) throw new ToolError("넣을 글(text)을 주세요.");
      if (!FONT_KEYS.includes(font)) throw new ToolError(`font: ${FONT_KEYS.join(", ")} 중 하나를 주세요.`);
      if (!COLOR.test(color)) throw new ToolError('color: "#000000" 모양으로 주세요.');
      if (!["left", "center", "right"].includes(align)) throw new ToolError("align: left, center, right 중 하나를 주세요.");
      if (size !== undefined && !(Number(size) >= 4 && Number(size) <= 200)) throw new ToolError("size: 4~200 사이의 글자 크기(pt)를 주세요.");
      if (width !== undefined && !(Number(width) >= 10 && Number(width) <= 5000)) throw new ToolError("width: 줄 바꿈할 너비 10~5000pt를 주세요 (칸 너비).");
      if (lineHeight !== undefined && !(Number(lineHeight) >= 0.8 && Number(lineHeight) <= 4)) throw new ToolError("line_height: 줄 간격은 글자 크기의 0.8~4배로 주세요 (기본 1.3).");
      if (!afterText && (!isNumeric(x) || !isNumeric(y))) {
        throw new ToolError("x, y: 글 상자 왼쪽 위 자리(pt)를 주세요. read_pdf_text의 positions로 자리를 볼 수 있어요. 칸 이름 글(예: \"성명\") 바로 오른쪽에 넣으려면 after_text를 쓰세요.");
      }
      return withPdfs([file], async ([doc]) => {
        let page;
        let anchor = null;
        if (afterText) {
          // 그 글(예: "성명") 바로 오른쪽, 같은 줄 높이에 넣는다. 쪽을 주지 않으면 처음 나오는 곳
          const candidates = number ? [pageAt(doc, number)] : doc.pages;
          for (const candidate of candidates) {
            const [hit] = await findOnPage(doc, candidate, afterText);
            if (hit) {
              page = candidate;
              anchor = hit;
              break;
            }
          }
          if (!page) throw new ToolError(`'${afterText}'을(를) ${number ? `${number}쪽에서` : "PDF에서"} 찾지 못했어요.${nearHint(await nearText(doc, candidates, afterText))}`);
        } else page = pageAt(doc, number);
        // 글자 크기를 주지 않으면 after_text 글과 같은 크기(없으면 12pt)
        const fontSize = size !== undefined ? Number(size) : anchor?.segment?.size ? Math.min(40, anchor.segment.size) : 12;
        // 폭(width)·줄 간격(lineHeight)은 화면에서 손으로 만든 글 상자와 같은 속성으로 넣는다: 앱에서 고치면 그 폭에 맞춰 다시 흐른다
        const style = { font, size: fontSize, bold: !!bold && fontOf(font).hasBold, color, align, ...(width !== undefined ? { width: Number(width) } : {}), ...(lineHeight !== undefined ? { lineHeight: Number(lineHeight) } : {}) };
        const clean = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").slice(0, 5000);
        const layout = layoutText({ ...style, text: clean });
        const sizeOf = displaySize(page);
        const at = anchor
          ? { x: anchor.box.x + anchor.box.w + Number(gap || 0), y: anchor.box.y + anchor.box.h / 2 - layout.nh / (layout.lines.length > 1 ? 2 * layout.lines.length : 2) }
          : { x: Number(x), y: Number(y) };
        const box = { x: at.x, y: at.y, w: layout.nw, h: layout.nh };
        const placed = clampBox(box, sizeOf);
        const item = { id: newId(), type: "text", ...style, text: clean, lines: layout.lines, ...newItemPlace(page, placed) };
        page.items = [...page.items, item];
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target });
        const moved = placed.x !== box.x || placed.y !== box.y ? " (쪽 밖으로 나가서 안으로 옮겼어요)" : "";
        const lines = layout.lines.length;
        const wrapped = width !== undefined && lines > 1 ? ` ${Number(width)}pt 너비로 ${lines}줄로 나눴어요.` : "";
        return savedMessage(saved, doc.pages, `${page.index + 1}쪽 [${describeBox(placed)}]에 글 상자(${fontSize}pt)를 넣었어요${moved}.${wrapped} 자리가 맞는지 render_page로 볼 수 있어요.`) + dirtyNotice([file]);
      });
    },

    list_stamps: async () => {
      const list = createStampStore(path.join(userDataDir, "stamps")).list();
      if (!list.length) return "도장 목록이 비어 있어요. wepdf에서 그림·도장 → 도장 목록에 넣을 수 있어요.";
      return list
        .map((stamp) => {
          const size = imageSize(stamp.bytes);
          return `- ${stamp.name}${size ? ` (${size.width}×${size.height}px)` : ""}`;
        })
        .join("\n");
    },

    add_stamp: async ({ path: input, page: number, stamp, image_path: imagePath, image_base64: imageBase64, x, y, width = 56, at_text: atText, output }) => {
      const file = resolveInput(input);
      let bytes;
      let label;
      if (imageBase64 !== undefined && imageBase64 !== null && imageBase64 !== "") {
        if (imagePath) throw new ToolError("image_path와 image_base64 중 하나만 주세요.");
        bytes = decodeBase64Image(imageBase64, "image_base64");
        checkImage(bytes, "image_base64");
        label = "base64 그림";
      } else if (imagePath) {
        const [loaded] = await loadImages({ paths: [imagePath] });
        bytes = loaded.bytes;
        label = loaded.label;
      } else {
        const list = createStampStore(path.join(userDataDir, "stamps")).list();
        if (!list.length) throw new ToolError("도장 목록이 비어 있어요. image_path로 그림 파일을 주거나 wepdf에서 도장을 넣어 주세요.");
        const wanted = typeof stamp === "string" ? stamp.trim().toLocaleLowerCase() : "";
        const found = wanted ? list.find((item) => item.name.toLocaleLowerCase() === wanted) || list.find((item) => item.name.toLocaleLowerCase().includes(wanted)) : list[0];
        if (!found) throw new ToolError(`'${stamp}' 도장이 없어요. 도장 목록: ${list.map((item) => item.name).join(", ")}`);
        bytes = new Uint8Array(found.bytes);
        label = found.name;
      }
      const info = checkImage(bytes, label);
      const w = Number(width);
      if (!(w >= 4 && w <= 2000)) throw new ToolError("width: 4~2000 사이의 너비(pt)를 주세요. 도장은 보통 40~70pt예요.");
      const h = (w * info.height) / info.width;
      return withPdfs([file], async ([doc]) => {
        let page;
        let box;
        if (atText) {
          // 그 글(예: "(인)") 한가운데에 찍는다. 쪽을 주지 않으면 처음 나오는 곳
          const candidates = number ? [pageAt(doc, number)] : doc.pages;
          for (const candidate of candidates) {
            const [hit] = await findOnPage(doc, candidate, atText);
            if (hit) {
              page = candidate;
              box = { x: hit.box.x + hit.box.w / 2 - w / 2, y: hit.box.y + hit.box.h / 2 - h / 2, w, h };
              break;
            }
          }
          if (!page) throw new ToolError(`'${atText}'을(를) ${number ? `${number}쪽에서` : "PDF에서"} 찾지 못했어요.${nearHint(await nearText(doc, candidates, atText))}`);
        } else {
          page = pageAt(doc, number);
          if (!isNumeric(x) || !isNumeric(y)) throw new ToolError("x, y(도장 왼쪽 위 자리, pt) 또는 at_text(그 글 위에 찍기)를 주세요.");
          box = { x: Number(x), y: Number(y), w, h };
        }
        const placed = clampBox(box, displaySize(page));
        const imageId = newId("img");
        doc.images[imageId] = bytes;
        page.items = [...page.items, { id: newId(), type: "image", image: imageId, opacity: 1, ...newItemPlace(page, placed) }];
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target });
        return savedMessage(saved, doc.pages, `'${label}'을(를) ${page.index + 1}쪽 [${describeBox(placed)}]에 찍었어요.`) + dirtyNotice([file]);
      });
    },

    images_to_pdf: async ({ image_paths: imagePaths = [], images_base64: base64s = [], output } = {}) => {
      // 그림 한 장이 A4 한 쪽 (그림 방향에 맞춰 가로·세로). 화면의 '그림으로 새 PDF'와 같다
      const list = await loadImages({ paths: imagePaths, base64s });
      const first = list.find((entry) => entry.file)?.file || path.join(folders()[0] || "", "그림");
      if (!list.some((entry) => entry.file) && !folders()[0]) throw new ToolError(`저장할 폴더를 정하지 못했어요. output에 저장할 PDF 경로를 주세요. ${folderHint()}`);
      const images = {};
      const pages = imagePages(list, images);
      const target = resolveOutput(output, first, [], `그림 ${list.length}장`);
      const saved = await savePdf({ docs: [], pages, images, primary: null, target });
      return savedMessage(saved, pages, `그림 ${list.length}장을 한 장당 한 쪽(A4)으로 넣은 새 PDF를 만들었어요.`);
    },

    insert_image_pages: async ({ path: input, after_page: afterPage = 0, image_paths: imagePaths = [], images_base64: base64s = [], output }) => {
      const file = resolveInput(input);
      const list = await loadImages({ paths: imagePaths, base64s });
      return withPdfs([file], async ([doc]) => {
        const after = Number(afterPage);
        if (!Number.isInteger(after) || after < 0 || after > doc.pages.length) throw new ToolError(`after_page: 0~${doc.pages.length} 사이로 주세요 (0이면 맨 앞, ${doc.pages.length}이면 맨 뒤).`);
        const added = imagePages(list, doc.images);
        doc.pages = [...doc.pages.slice(0, after), ...added, ...doc.pages.slice(after)];
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target });
        return savedMessage(saved, doc.pages, `${after}쪽 뒤에 그림 쪽 ${added.length}개를 넣었어요 (새 쪽은 ${after + 1}${added.length > 1 ? `~${after + added.length}` : ""}쪽).`) + dirtyNotice([file]);
      });
    },

    add_shape: async ({ path: input, page: number, shape, x, y, width, height, x2, y2, color = "#c92a2a", line_width: lineWidth = 1.5, fill, opacity = 1, output }) => {
      const file = resolveInput(input);
      if (!["rect", "ellipse", "line", "arrow"].includes(shape)) throw new ToolError("shape: rect(사각형), ellipse(원), line(선), arrow(화살표) 중 하나를 주세요.");
      if (!COLOR.test(color)) throw new ToolError('color: 선 색을 "#c92a2a" 모양으로 주세요.');
      if (fill !== undefined && fill !== null && fill !== "" && !COLOR.test(fill)) throw new ToolError('fill: 채우기 색을 "#ffe066" 모양으로 주세요 (없으면 빼세요).');
      const strokeWidth = Number(lineWidth);
      if (!(strokeWidth >= 0 && strokeWidth <= 40)) throw new ToolError("line_width: 선 굵기 0~40pt를 주세요 (기본 1.5).");
      const alpha = Number(opacity);
      if (!(alpha >= 0.05 && alpha <= 1)) throw new ToolError("opacity: 0.05~1 사이로 주세요 (기본 1).");
      const isLine = shape === "line" || shape === "arrow";
      if (isLine) {
        if (![x, y, x2, y2].every((value) => isNumeric(value))) throw new ToolError("선·화살표는 시작점 x, y와 끝점 x2, y2(pt, 쪽 왼쪽 위가 0)를 주세요.");
        if (!(strokeWidth > 0)) throw new ToolError("line_width: 선·화살표는 0보다 굵게 주세요.");
      } else {
        if (![x, y, width, height].every((value) => isNumeric(value))) throw new ToolError("사각형·원은 왼쪽 위 x, y와 width, height(pt, 쪽 왼쪽 위가 0)를 주세요.");
        if (!(Number(width) > 0 && Number(height) > 0)) throw new ToolError("width, height는 0보다 크게 주세요.");
        if (!fill && !(strokeWidth > 0)) throw new ToolError("선(line_width)도 채우기(fill)도 없으면 아무것도 보이지 않아요.");
      }
      return withPdfs([file], async ([doc]) => {
        const page = pageAt(doc, number);
        const sizeOf = displaySize(page);
        let item;
        let placed;
        if (isLine) {
          const a = [Number(x), Number(y)];
          const b = [Number(x2), Number(y2)];
          const inside = (point) => [Math.min(Math.max(point[0], 0), sizeOf.width), Math.min(Math.max(point[1], 0), sizeOf.height)];
          const [ca, cb] = [inside(a), inside(b)];
          item = { id: newId(), type: "line", ...linePlace(page, ca, cb), color, width: strokeWidth, arrow: shape === "arrow", opacity: alpha };
          placed = { x: Math.min(ca[0], cb[0]), y: Math.min(ca[1], cb[1]), w: Math.abs(ca[0] - cb[0]), h: Math.abs(ca[1] - cb[1]) };
        } else {
          placed = clampBox({ x: Number(x), y: Number(y), w: Number(width), h: Number(height) }, sizeOf);
          item = { ...makeBoxItem(shape, page, placed, { [shape]: { stroke: color, width: strokeWidth, fill: fill || null } }), opacity: alpha };
        }
        page.items = [...page.items, item];
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target });
        const names = { rect: "사각형", ellipse: "원", line: "선", arrow: "화살표" };
        return savedMessage(saved, doc.pages, `${page.index + 1}쪽 [${describeBox(placed)}]에 ${names[shape]}을(를) 넣었어요 (번호 ${item.id}). 자리가 맞는지 render_page로 볼 수 있어요.`) + dirtyNotice([file]);
      });
    },

    add_chart: async ({ path: input, page: number, chart = "bar", title = "", labels, series, x, y, width = 360, height = 240, colors, size = 10, output }) => {
      const file = resolveInput(input);
      if (!CHART_TYPES.includes(chart)) throw new ToolError(`chart: ${CHART_TYPES.join(", ")} 중 하나를 주세요.`);
      if (!Array.isArray(labels) || !labels.length || labels.length > 24) throw new ToolError('labels: 항목 이름 1~24개의 배열을 주세요. 예: ["1월","2월","3월"]');
      const rows = Array.isArray(series) ? series : null;
      if (!rows?.length || rows.length > 6) throw new ToolError('series: 계열 1~6개의 배열을 주세요. 예: [{"name":"매출","values":[10,20,15]}]');
      for (const row of rows) {
        if (!Array.isArray(row?.values) || row.values.length !== labels.length || !row.values.every((value) => isNumeric(value))) {
          throw new ToolError(`series의 values는 labels(${labels.length}개)와 같은 개수의 숫자 배열이어야 해요: ${JSON.stringify(row?.name ?? "")}`);
        }
      }
      if (![x, y].every((value) => isNumeric(value))) throw new ToolError("x, y: 차트 왼쪽 위 자리(pt)를 주세요.");
      if (!(Number(width) >= 120 && Number(width) <= 2000 && Number(height) >= 90 && Number(height) <= 2000)) throw new ToolError("width는 120~2000pt, height는 90~2000pt로 주세요 (기본 360×240).");
      if (!(Number(size) >= 6 && Number(size) <= 24)) throw new ToolError("size: 글자 크기 6~24pt를 주세요 (기본 10).");
      if (colors !== undefined && !(Array.isArray(colors) && colors.every((value) => COLOR.test(value)))) throw new ToolError('colors: "#1c4ed8" 모양의 색 배열을 주세요.');
      return withPdfs([file], async ([doc]) => {
        const page = pageAt(doc, number);
        const box = clampBox({ x: Number(x), y: Number(y), w: Number(width), h: Number(height) }, displaySize(page));
        const items = chartItems({
          page,
          box,
          chart,
          title: String(title || "").slice(0, 120),
          labels: labels.map((label) => String(label).slice(0, 40)),
          series: rows.map((row) => ({ name: String(row.name ?? "").slice(0, 40), values: row.values.map(Number) })),
          colors,
          size: Number(size),
        });
        page.items = [...page.items, ...items];
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target });
        return savedMessage(saved, doc.pages, `${page.index + 1}쪽 [${describeBox(box)}]에 ${chart} 차트를 도형·글 상자 ${items.length}개로 그렸어요 (앱에서 하나씩 고칠 수 있어요). 모양은 render_page로 볼 수 있어요.`) + dirtyNotice([file]);
      });
    },

    list_items: async ({ path: input, page: number }) => {
      const file = resolveInput(input);
      return withPdfs([file], async ([doc]) => {
        const pages = number ? [pageAt(doc, number)] : doc.pages;
        const lines = [];
        for (const page of pages) {
          for (const [position, item] of page.items.entries()) {
            const text = item.type === "text" ? ` "${String(item.text).replace(/\n/g, " ").slice(0, 30)}"` : "";
            lines.push(`- ${page.index + 1}쪽 번호 ${item.id} ${itemLabel(item)}${text} [${describeBox(itemBox(item, page))}] 차례 ${position + 1}/${page.items.length}`);
            if (lines.length >= 300) break;
          }
          if (lines.length >= 300) break;
        }
        if (!lines.length) {
          return `wepdf로 덧붙인 것(글 상자·그림·도장·도형·펜)이 ${number ? `${number}쪽에` : "이 PDF에"} 없어요.${doc.restored ? "" : " (이 PDF는 '다시 고칠 수 있게 저장'으로 만든 파일이 아니라 원래 PDF 안의 그림·글자는 여기 나오지 않아요.)"}`;
        }
        return `${lines.join("\n")}${lines.length >= 300 ? "\n… 300개까지만 보여 줘요. page로 쪽을 좁혀 보세요." : ""}\n차례는 겹쳤을 때 위아래 순서예요(1이 맨 뒤, 큰 수가 맨 앞). 옮기거나 지우거나 차례를 바꾸려면 edit_item에 번호를 주세요.`;
      });
    },

    edit_item: async ({ path: input, item: id, delete: remove = false, x, y, width, height, order, output }) => {
      const file = resolveInput(input);
      if (typeof id !== "string" || !id) throw new ToolError("item: list_items가 알려 준 번호를 주세요.");
      const wantsMove = [x, y, width, height].some((value) => value !== undefined);
      if (order !== undefined && !ORDERS[order]) throw new ToolError(`order: ${Object.keys(ORDERS).join(", ")} 중 하나를 주세요.`);
      if (remove && order !== undefined) throw new ToolError("delete와 order는 함께 줄 수 없어요.");
      if (!remove && !wantsMove && order === undefined) throw new ToolError("delete: true(지우기), x, y(옮기기) · width, height(크기), order(차례)를 주세요.");
      return withPdfs([file], async ([doc]) => {
        const found = findItem(doc, id);
        if (!found) throw new ToolError(`번호 '${id}'인 덧붙인 것이 없어요. list_items로 번호를 확인하세요.`);
        const { page, item } = found;
        let message;
        if (remove) {
          page.items = page.items.filter((candidate) => candidate.id !== id);
          message = `${page.index + 1}쪽의 ${itemLabel(item)}(번호 ${id})을(를) 지웠어요.`;
        } else {
          const messages = [];
          if (wantsMove) {
          const box = itemBox(item, page);
          const next = { x: x === undefined ? box.x : Number(x), y: y === undefined ? box.y : Number(y), w: width === undefined ? box.w : Number(width), h: height === undefined ? box.h : Number(height) };
          if (![next.x, next.y, next.w, next.h].every(Number.isFinite) || !(next.w > 0 && next.h > 0)) throw new ToolError("x, y는 숫자(pt), width, height는 0보다 큰 숫자(pt)로 주세요.");
          if ((width !== undefined || height !== undefined) && !["image", "rect", "ellipse"].includes(item.type)) {
            throw new ToolError(`${itemLabel(item)}은(는) 크기를 바꾸지 못하고 옮기기만 돼요 (글 상자는 지우고 add_text로 다시 넣으세요).`);
          }
          const placed = clampBox(next, displaySize(page));
          page.items = page.items.map((candidate) => (candidate.id === id ? { ...candidate, ...placeItem(candidate, page, placed) } : candidate));
          messages.push(`[${describeBox(placed)}]로 옮겼어요`);
          }
          if (order !== undefined) {
            const before = page.items.findIndex((candidate) => candidate.id === id);
            page.items = arrangeList(page.items, [id], order);
            const after = page.items.findIndex((candidate) => candidate.id === id);
            messages.push(before === after ? `차례는 ${ORDERS[order]}이라 그대로예요 (${after + 1}/${page.items.length})` : `${ORDERS[order]}로 차례를 바꿨어요 (${before + 1}→${after + 1}/${page.items.length})`);
          }
          message = `${page.index + 1}쪽의 ${itemLabel(item)}(번호 ${id}): ${messages.join(", ")}.`;
        }
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target });
        return savedMessage(saved, doc.pages, message) + dirtyNotice([file]);
      });
    },

    add_page_numbers: async ({ path: input, format = "plain", position = "bottom-center", start = 1, size = 10, margin = 28, font = DEFAULT_FONT, skip_first: skipFirst = false, output }) => {
      const file = resolveInput(input);
      if (!FORMATS[format]) throw new ToolError(`format: ${Object.keys(FORMATS).join(", ")} 중 하나를 주세요.`);
      if (!POSITIONS[position]) throw new ToolError(`position: ${Object.keys(POSITIONS).join(", ")} 중 하나를 주세요.`);
      if (!FONT_KEYS.includes(font)) throw new ToolError(`font: ${FONT_KEYS.join(", ")} 중 하나를 주세요.`);
      return withPdfs([file], async ([doc]) => {
        const options = { format, position, start: Math.max(1, Math.round(Number(start) || 1)), size: Math.min(48, Math.max(5, Number(size) || 10)), margin: Math.min(200, Math.max(0, Number(margin) || 28)), font, skipFirst: !!skipFirst };
        const byPage = pageNumberItems(doc.pages, options, layoutText);
        let replaced = 0;
        for (const page of doc.pages) {
          const before = page.items.length;
          page.items = page.items.filter((item) => item.tag !== PAGE_NUMBER_TAG);
          replaced += before - page.items.length;
          page.items = [...page.items, ...(byPage[page.key] || [])];
        }
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target });
        return savedMessage(saved, doc.pages, `쪽 번호(${FORMATS[format].label}, ${POSITIONS[position].label})를 넣었어요${replaced ? ". 전에 넣은 쪽 번호는 바꿨어요" : ""}.`) + dirtyNotice([file]);
      });
    },

    // ── 양식 칸 (AcroForm) ──

    list_form_fields: async ({ path: input, from }) => {
      const file = resolveInput(input);
      const start = Number.isInteger(from) && from > 1 ? from : 1;
      return withPdfs([file], async ([doc]) => {
        const fields = readFields(await loadPdf(doc.bytes));
        if (fields.length && start > fields.length) throw new ToolError(`양식 칸이 ${fields.length}개예요. from을 ${fields.length} 이하로 주세요.`);
        if (!fields.length) {
          return (
            `'${path.basename(file)}'에는 양식 칸(AcroForm)이 없어요. ` +
            "칸이 그려져 있기만 한 서식(한글에서 만든 PDF, 스캔한 서식 등)이면 read_pdf_text의 positions: true로 칸 이름 글(예: \"성명\")의 자리를 보고 add_text로 그 옆이나 칸 안에 글 상자를 넣으세요. (인) 자리에는 add_stamp의 at_text를 쓰세요."
          );
        }
        const quote = (value) => (Array.isArray(value) ? `[${value.map((item) => `"${item}"`).join(", ")}]` : typeof value === "boolean" ? (value ? "체크됨" : "체크 안 됨") : value === null ? "(고르지 않음)" : `"${value}"`);
        const lines = [`파일: ${file}`, `양식 칸 ${fields.length}개. 좌표는 쪽 왼쪽 위가 0인 pt. fill_form의 values에 칸 이름 그대로 주세요.`, ""];
        // 칸이 아주 많은 서식은 결과 몫이 차면 끊고 이어 볼 from을 알린다
        const used = newBudget();
        spend(used, lines.join("\n"));
        let shown = start - 1;
        for (const field of fields.slice(start - 1)) {
          const where = field.widgets
            .filter((widget) => widget.page !== null && doc.pages[widget.page])
            .slice(0, 3)
            .map((widget) => {
              const page = doc.pages[widget.page];
              const [x0, , , y1] = page.base.view;
              const { x, y, width, height } = widget.rect;
              return `${widget.page + 1}쪽 [${describeBox(displayBoxOf(page, { x: x - x0, y: y1 - (y + height), w: width, h: height }))}]`;
            });
          const notes = [
            field.required ? "꼭 채울 칸" : null,
            field.readOnly ? "읽기 전용" : null,
            field.multiline ? "여러 줄" : null,
            field.maxLength ? `${field.maxLength}글자까지` : null,
            field.multiple ? "여러 개 고르기" : null,
            field.editable ? "직접 써넣기 가능" : null,
          ].filter(Boolean);
          // 나라 목록처럼 고를 것이 아주 많은 칸은 앞의 MAX_OPTIONS개만 적는다
          const options = field.options?.length
            ? ` 고를 것: ${field.options.slice(0, MAX_OPTIONS).map((item) => `"${item}"`).join(", ")}${field.options.length > MAX_OPTIONS ? ` … 외 ${field.options.length - MAX_OPTIONS}개` : ""}`
            : "";
          const value = ["button", "signature"].includes(field.type) ? "" : ` = ${quote(field.value)}`;
          const line = `- [${TYPE_LABELS[field.type]}] ${field.name}${value}${where.length ? ` (${where.join(", ")})` : ""}${notes.length ? ` ${notes.join(", ")}` : ""}${options}`;
          if (shown >= start && overBudget(used, line)) break;
          lines.push(overBudget(newBudget(), line) ? cutToBudget(line) : line);
          spend(used, line);
          shown += 1;
        }
        if (start > 1 || shown < fields.length) lines.push("", `(${start}~${shown}번째 칸 / 전체 ${fields.length}개)`);
        if (shown < fields.length) lines.push(`… 칸이 많아서 ${shown}번째까지만 보였어요. 이어 보려면 from: ${shown + 1}로 다시 부르세요.`);
        return lines.join("\n") + dirtyNotice([file]);
      });
    },

    fill_form: async ({ path: input, values, font = DEFAULT_FONT, output }) => {
      const file = resolveInput(input);
      if (!values || typeof values !== "object" || Array.isArray(values) || !Object.keys(values).length) {
        throw new ToolError('values: 칸 이름 → 값을 주세요. 예: { "성명": "홍길동", "동의": true }. 칸 이름은 list_form_fields로 봐요.');
      }
      if (!FONT_KEYS.includes(font)) throw new ToolError(`font: ${FONT_KEYS.join(", ")} 중 하나를 주세요.`);
      return withPdfs([file], async ([doc]) => {
        const fields = readFields(await loadPdf(doc.bytes));
        if (!fields.length) throw new ToolError(`'${path.basename(file)}'에는 양식 칸이 없어요. list_form_fields의 안내처럼 add_text로 칸 위에 글 상자를 넣으세요.`);
        // 칸 이름이 틀리면 저장하기 전에 알린다 (새 파일을 헛되이 만들지 않게)
        const names = new Set(fields.map((field) => field.name));
        const unknown = Object.keys(values).filter((name) => !names.has(name));
        if (unknown.length) throw new ToolError(`없는 칸: ${unknown.join(", ")}\n있는 칸: ${fields.map((field) => field.name).slice(0, 60).join(", ")}${fields.length > 60 ? " …" : ""}`);
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target, forms: values, formFont: font });
        const report = saved.formReport || { filled: [], problems: [] };
        if (!report.filled.length) {
          await fs.promises.rm(target, { force: true });
          throw new ToolError(`칸을 하나도 채우지 못했어요.\n${report.problems.join("\n")}`);
        }
        const lines = report.filled.map((item) => `- ${item.name} = ${typeof item.value === "boolean" ? (item.value ? "체크" : "체크 안 함") : JSON.stringify(item.value)}`);
        const extra = [`채운 칸 ${report.filled.length}개:`, ...lines];
        if (report.problems.length) extra.push(`못 채운 것:`, ...report.problems.map((problem) => `- ${problem}`));
        if (report.xfaRemoved) extra.push("참고: 이 PDF의 XFA(동적 양식) 정보는 뺐어요. 그대로 두면 Acrobat이 넣은 값 대신 XFA 값을 보여 줘서예요.");
        const missing = fields.filter((field) => field.required && !field.readOnly && !(field.name in values) && (field.value === "" || field.value === null || field.value === false));
        if (missing.length) extra.push(`아직 비어 있는 꼭 채울 칸: ${missing.map((field) => field.name).join(", ")}`);
        return savedMessage(saved, doc.pages, extra.join("\n")) + dirtyNotice([file]);
      });
    },

    // ── 원래 글자 고치기 ──

    replace_text: async ({ path: input, find, replace, page: number, all = false, output }) => {
      const file = resolveInput(input);
      if (typeof find !== "string" || !find.trim()) throw new ToolError("바꿀 글(find)을 주세요. read_pdf_text로 읽은 글 그대로 주세요.");
      if (typeof replace !== "string") throw new ToolError("새 글(replace)을 주세요. 지우려면 빈 글(\"\")을 주세요.");
      if (/\n/.test(find) || /\n/.test(replace)) throw new ToolError("한 줄 안의 글만 바꿀 수 있어요. 여러 줄은 줄마다 바꿔 주세요.");
      return withPdfs([file], async ([doc]) => {
        const targets = number ? [pageAt(doc, number)] : doc.pages;
        const found = [];
        for (const page of targets) for (const hit of await findOnPage(doc, page, find)) found.push({ page, hit });
        if (!found.length) {
          const near = await nearText(doc, targets, find);
          throw new ToolError(`'${find}'을(를) ${number ? `${number}쪽에서` : "PDF에서"} 찾지 못했어요.${near.length ? nearHint(near) : " read_pdf_text로 읽은 글 그대로 주세요 (띄어쓰기 포함)."}`);
        }
        if (found.length > 1 && !all) {
          const list = found.slice(0, 20).map(({ page, hit }) => `- ${page.index + 1}쪽 [${describeBox(hit.box)}]: ${hit.text}`);
          throw new ToolError(`'${find}'이(가) ${found.length}곳에 있어요. page로 쪽을 정하거나 모두 바꾸려면 all: true를 주세요.\n${list.join("\n")}`);
        }
        // 같은 토막·글 상자는 한 번에 고친다 (그 안의 모든 곳)
        const groups = new Map();
        for (const entry of found) {
          const key = entry.hit.kind === "pdf" ? entry.hit.segment : entry.hit.item;
          if (!groups.has(key)) groups.set(key, entry);
        }
        const replaceIn = (text) => {
          const needle = find.toLocaleLowerCase();
          let out = "";
          let from = 0;
          const lower = text.toLocaleLowerCase();
          for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
            out += text.slice(from, at) + replace;
            from = at + needle.length;
          }
          return out + text.slice(from);
        };
        const report = [];
        const fontNotes = new Set();
        for (const { page, hit } of groups.values()) {
          if (hit.kind === "item") {
            const item = page.items.find((candidate) => candidate.id === hit.item.id);
            const nextText = replaceIn(item.text);
            page.items = page.items.map((candidate) => (candidate.id === item.id ? { ...candidate, text: nextText, ...relayoutText(page, candidate, { text: nextText }) } : candidate));
            report.push(`- ${page.index + 1}쪽 글 상자: '${item.text}' → '${nextText}'`);
            continue;
          }
          const { segment } = hit;
          const info = await (async () => {
            try {
              return inspectRegion(await doc.libPage(page.index), segment.cover, page.base.view);
            } catch (error) {
              return { editable: false, reason: error.message };
            }
          })();
          const size = info?.size ? Math.round(info.size * 2) / 2 : segment.size;
          const serif = info?.font ? info.serif : segment.serif;
          const match = fontForPdf(info?.font, serif);
          const weight = info?.weight || (info?.bold ? 700 : 400);
          const style = { font: match.key, size, bold: weight >= 600, weight: fontOf(match.key).variable ? weight : undefined, tracking: undefined, color: info?.color || "#000000", align: "left" };
          if (match.exact) style.tracking = fitTracking(segment, style);
          if (!match.exact && info?.reason !== "invisible") fontNotes.add(info?.font ? `원래 글꼴 '${info.font}'은(는) 앱에 없어 '${fontOf(match.key).label}' 글꼴로 썼어요` : `원래 글꼴을 알아내지 못해 '${fontOf(match.key).label}' 글꼴로 썼어요`);
          const nextText = replaceIn(segment.text);
          const layout = layoutText({ ...style, text: nextText || " " });
          const cover = displayBoxOf(page, segment.cover);
          // 읽은 줄(segment)은 돌리지 않은 쪽(기본 틀)에서 가로로 놓인 글이다. 새 글도 기본 틀의 같은 자리에 rot 0으로 놓아야
          // 쪽이 돌려져 있어도 원래 줄과 같은 방향으로 남는다 (화면 틀 기준으로 놓으면 돌린 쪽에서 가로 상자가 된다)
          const text = {
            id: newId(),
            type: "text",
            text: nextText,
            ...style,
            lines: layout.lines,
            cx: segment.left + layout.nw / 2,
            cy: segment.baseline - layout.lines[0].y + layout.nh / 2,
            nw: layout.nw,
            nh: layout.nh,
            rot: 0,
          };
          const how = info?.editable ? "원래 글자를 지우고 같은 자리에 다시 씀" : info?.reason === "invisible" ? "스캔한 글자라 흰 상자로 가리고 다시 씀" : "바로 지울 수 없는 글자라 흰 상자로 가리고 다시 씀";
          if (info?.editable) {
            page.erase = [...(page.erase || []), { id: newId("e"), rect: segment.cover }];
            page.items = [...page.items, ...(nextText ? [text] : [])];
          } else {
            page.items = [...page.items, { id: newId(), type: "rect", fill: "#ffffff", ...newItemPlace(page, cover) }, ...(nextText ? [text] : [])];
          }
          report.push(`- ${page.index + 1}쪽: '${segment.text}' → '${nextText}' (${how})`);
        }
        const target = resolveOutput(output, file, [file]);
        const saved = await savePdf({ docs: [doc], pages: doc.pages, images: doc.images, primary: doc.id, target });
        const notes = fontNotes.size ? `\n참고: ${[...fontNotes].join(". ")}. 글자 모양과 너비가 원래와 조금 다를 수 있어요.` : "";
        return savedMessage(saved, doc.pages, `고친 곳 ${groups.size}곳:\n${report.join("\n")}${notes}\n고친 줄은 앱에서 글 상자로 다시 고칠 수 있어요.`) + dirtyNotice([file]);
      });
    },
  };

  // ── 폴더 허락 (앱이 사용자에게 묻는다) ──

  /** 더할 폴더: 폴더면 그대로, 파일(또는 아직 없는 파일)이면 그 위 폴더 */
  const folderFor = (input) => {
    if (typeof input !== "string" || !input.trim()) throw new ToolError("볼 폴더나 파일의 경로(path)를 주세요.");
    let raw = input.trim();
    if (/^file:/i.test(raw)) raw = toAbsolute(raw);
    if (!path.isAbsolute(raw)) throw new ToolError(`절대 경로를 주세요: ${raw}`);
    let target = realPath(raw);
    if (!(fs.existsSync(target) && fs.statSync(target).isDirectory())) target = path.dirname(target);
    if (!fs.existsSync(target)) throw new ToolError(`폴더가 없어요: ${target}`);
    return target;
  };

  tools.request_folder_access = async ({ path: input, reason } = {}, { progress } = {}) => {
    const folder = folderFor(input);
    if (isInFolders(folder)) return `이미 볼 수 있어요: ${folder}\n${folderHint()}`;
    const session = await bridge.current();
    if (!session) {
      throw new ToolError(
        `wepdf가 꺼져 있어서 사용자에게 허락을 물을 수 없어요. 사용자에게 wepdf를 켜 달라고 한 뒤 request_folder_access를 다시 불러 주세요. ` +
          `또는 사용자가 wepdf 메뉴 AI → 'AI가 볼 PDF 폴더…'에서 '${folder}'를 직접 더할 수 있어요.`
      );
    }
    // 사용자가 답할 때까지 AI 앱이 기다리다 끊지 않게 진행 알림을 보낸다 (지원하는 앱에서)
    const started = Date.now();
    const ticker = setInterval(() => progress?.(Math.round((Date.now() - started) / 1000), undefined, "wepdf 창에서 사용자의 허락을 기다리는 중"), 5000);
    let answer;
    try {
      answer = await bridge.call("requestFolderAccess", { path: folder, reason: typeof reason === "string" ? reason : "" }, { timeout: askTimeoutMs });
    } catch (error) {
      if (error instanceof BridgeError && error.code === "TIMEOUT") {
        throw new ToolError(
          `사용자가 아직 답하지 않았어요. wepdf 창에 '${folder}'를 볼지 묻는 창이 떠 있어요. ` +
            "사용자에게 [허락]을 눌러 달라고 한 뒤 같은 경로로 request_folder_access를 다시 불러 결과를 확인해 주세요 (묻는 창이 또 뜨지는 않아요)."
        );
      }
      if (error instanceof BridgeError) throw new ToolError(`wepdf에 허락을 묻지 못했어요: ${error.message}`);
      throw error;
    } finally {
      clearInterval(ticker);
    }
    if (answer?.already) return `이미 볼 수 있어요: ${answer.folder || folder}`;
    if (!answer?.granted) {
      throw new ToolError(`사용자가 거절했어요: ${folder}\n이 폴더의 파일은 다룰 수 없어요. 사용자에게 다른 방법(파일을 AI가 볼 수 있는 폴더로 옮기기 등)을 물어 보세요.`);
    }
    return `사용자가 허락했어요. 이제 이 폴더 안의 PDF를 다룰 수 있어요: ${answer.folder || folder}\n${folderHint()}`;
  };

  // ── 눈으로 확인 (앱이 쪽을 그린다) ──

  tools.render_page = async ({ path: input, page = 1, crop, size } = {}) => {
    const file = resolveInput(input);
    const number = Number(page);
    if (!Number.isInteger(number) || number < 1) throw new ToolError("page: 1부터 세는 쪽 번호를 주세요.");
    let area = null;
    if (crop !== undefined && crop !== null) {
      area = { x: Number(crop.x), y: Number(crop.y), w: Number(crop.w), h: Number(crop.h) };
      if (!Object.values(area).every(Number.isFinite) || area.w <= 0 || area.h <= 0) throw new ToolError("crop: { x, y, w, h } (pt, 쪽 왼쪽 위가 0)으로 주세요. 자리는 read_pdf_text의 positions나 도구 결과의 [x= y= w= h=]를 써요.");
    }
    const long = size === undefined ? 1400 : Number(size);
    if (!(long >= 200 && long <= 2000)) throw new ToolError("size: 그림의 긴 변 200~2000px 사이로 주세요 (기본 1400).");
    if (!(await bridge.current())) {
      throw new ToolError(
        "쪽 그림은 켜져 있는 wepdf가 그려요. 지금 wepdf가 꺼져 있어요. open_in_wepdf로 이 파일을 열면 앱이 켜지니, 그 뒤 render_page를 다시 불러 주세요. " +
          "글이 맞게 들어갔는지만 볼 때는 read_pdf_text로도 확인할 수 있어요."
      );
    }
    let result;
    try {
      result = await bridge.call("renderPage", { path: file, page: number, crop: area, long }, { timeout: 90_000 });
    } catch (error) {
      if (error instanceof BridgeError) throw new ToolError(`쪽 그림을 만들지 못했어요: ${error.message}`);
      throw error;
    }
    const ptPerPx = 1 / result.scale;
    const where = area ? ` 중 [x=${round(result.area.x)} y=${round(result.area.y)} w=${round(result.area.w)} h=${round(result.area.h)}]` : "";
    return {
      content: [
        { type: "image", data: result.png, mimeType: "image/png" },
        {
          type: "text",
          text:
            `${path.basename(file)} ${number}쪽${where} (쪽 ${round(result.pageWidth)}×${round(result.pageHeight)}pt, 모두 ${result.pageCount}쪽). ` +
            `그림 ${result.width}×${result.height}px, 1px = ${round(ptPerPx * 100) / 100}pt. 그림의 (px_x, px_y) → 쪽 좌표 (${area ? `${round(result.area.x)} + ` : ""}px_x × ${round(ptPerPx * 100) / 100}, ${area ? `${round(result.area.y)} + ` : ""}px_y × ${round(ptPerPx * 100) / 100}) pt.`,
        },
      ],
    };
  };

  return { tools, resolveInput, folders, openDocuments, bridge };
};

