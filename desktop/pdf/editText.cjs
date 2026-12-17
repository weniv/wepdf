// 원래 글자 직접 고치기: 쪽 내용 스트림에서 글자 하나하나의 자리를 계산해, 고칠 자리의 글자를 실제로 지운다.
//
// 지운 글자는 같은 너비만큼 띄우는 TJ 숫자로 바꿔 넣으므로 같은 줄의 다른 글자는 한 점도 움직이지 않는다.
// 흰 상자로 덮는 것과 달리 바탕(표 선, 색)이 그대로 보이고, 지운 글자는 찾기·복사에도 나오지 않는다.
// 직접 고칠 수 있는 글꼴: Identity-H로 쓴 CID 글꼴(한글 PDF 대부분), /Widths가 있는 단순 글꼴과 Type3 글꼴(한글 HWP), 표준 14 글꼴.
// 쪽 내용과 그 안의 양식 XObject(한 단계)까지 고친다. 그 밖(세로쓰기, 다른 CMap, 보이지 않는 글자)은 고치지 않는다.
const { PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFNumber, StandardFontEmbedder, StandardFonts, decodePDFRawStream } = require("pdf-lib");
const { PdfString, PdfName, parseContent, rewriteContent, multiply, apply, IDENTITY, hexOf, num } = require("./contentStream.cjs");
const { concatBytes, latin1Bytes } = require("./bytes.cjs");
// 주석을 뺄지 정하는 규칙은 화면(Overlay)과 함께 쓴다
const { mostlyCovered } = require("../renderer/lib/redactText.js");

const name = (value) => (value instanceof PDFName ? value.decodeText() : null);

const UTF8 = new TextDecoder("utf-8");
let EUC_KR = null;
try {
  EUC_KR = new TextDecoder("euc-kr");
} catch {
  // ICU 없이 빌드한 Node면 EUC-KR을 풀지 못한다 (이름은 그대로 둔다)
}
/**
 * 글꼴 이름의 바이트를 글자로. PDF 이름은 바이트라 한글 글꼴 이름은 UTF-8(Word·PowerPoint)이나
 * EUC-KR(한글·오래된 Office)로 들어 있다: "#EB#A7#91…" → "맑은 고딕", "#C8#DE#B8#D5…" → "휴먼명조".
 * 그대로 두면 'ë§ì ê³ ë'처럼 깨져 보이고 명조·고딕도 알아보지 못한다.
 */
const decodeFontName = (raw) => {
  if (!raw || !/[\x80-\xff]/.test(raw)) return raw;
  const bytes = latin1Bytes(raw);
  // 이름이 잘려 끝 글자만 깨진 것은 UTF-8로 본다
  const utf8 = UTF8.decode(bytes).replace(/\uFFFD+$/, "");
  if (!utf8.includes("\uFFFD")) return utf8;
  if (EUC_KR) {
    const korean = EUC_KR.decode(bytes);
    if (!korean.includes("\uFFFD")) return korean;
  }
  return raw;
};
const numberOf = (value, fallback = 0) => (value instanceof PDFNumber ? value.asNumber() : fallback);

const streamBytes = (stream) => {
  if (stream instanceof PDFRawStream) return stream.dict.get(PDFName.of("Filter")) ? decodePDFRawStream(stream).decode() : stream.getContents();
  if (typeof stream.getUnencodedContents === "function") return stream.getUnencodedContents();
  return stream.getContents();
};

const NEWLINE = Uint8Array.of(10);

/** 쪽 /Contents의 원래 값과 스트림 참조 목록 */
const pageContents = (page) => {
  const { context } = page.node;
  const raw = page.node.get(PDFName.of("Contents"));
  const value = raw instanceof PDFRef ? context.lookup(raw) : raw;
  const refs = value instanceof PDFArray ? value.asArray() : raw ? [raw] : [];
  return { raw, refs };
};

const STANDARD_ALIASES = {
  Arial: StandardFonts.Helvetica,
  "Arial,Bold": StandardFonts.HelveticaBold,
  ArialMT: StandardFonts.Helvetica,
  "Arial-BoldMT": StandardFonts.HelveticaBold,
  TimesNewRoman: StandardFonts.TimesRoman,
  TimesNewRomanPSMT: StandardFonts.TimesRoman,
  "TimesNewRoman,Bold": StandardFonts.TimesRomanBold,
  CourierNew: StandardFonts.Courier,
  CourierNewPSMT: StandardFonts.Courier,
};
const standardEmbedders = new Map();
const standardWidth = (baseFont) => {
  const key = Object.values(StandardFonts).includes(baseFont) ? baseFont : STANDARD_ALIASES[baseFont];
  if (!key) return null;
  if (!standardEmbedders.has(key)) standardEmbedders.set(key, StandardFontEmbedder.for(key));
  const embedder = standardEmbedders.get(key);
  return (code) => {
    try {
      return embedder.widthOfTextAtSize(String.fromCharCode(code), 1000) / 1000;
    } catch {
      return 0.5;
    }
  };
};

// 한글(HWP)이 넣는 HY 글꼴은 줄인 이름을 쓴다: H2mjrE(HY견명조), H2mjsM·HYSNRL(HY신명조), HYsm(HY신명조) 등
const SERIF = /myeong|myung|batang|mincho|song|ming|gungsuh|serif|times|georgia|garamond|marubu|^(h2|hy)(mj|sn|sm)|명조|바탕|궁서/i;
const BOLD = /bold|black|heavy|extrabold|semibold|-bd|,bd|demi|-b$|eb$/i;
// 글꼴 이름의 굵기 이름 → 굵기 (앞에서부터 맞춰 본다: ExtraBold가 Bold보다 먼저)
const WEIGHT_NAMES = [
  [/thin|hairline/i, 100],
  [/extra-?light|ultra-?light/i, 200],
  [/light/i, 300],
  [/medium/i, 500],
  [/semi-?bold|demi-?bold/i, 600],
  [/extra-?bold|ultra-?bold/i, 800],
  [/black|heavy/i, 900],
  [/bold/i, 700],
  [/regular|book|normal|roman/i, 400],
];
/** 글꼴 이름에서 굵기를 읽는다. "PretendardVariable-ExtraBold" → 800. 모르면 0 */
const weightFromName = (baseFont) => {
  const style = baseFont.split(/[-,]/).slice(1).join("-") || baseFont;
  return WEIGHT_NAMES.find(([pattern]) => pattern.test(style))?.[1] || 0;
};

// 글자 모양을 그리는 연산자 (Type3 글자 그리기에 하나도 없으면 보이지 않는 글자다)
const PAINT_OPS = new Set(["f", "F", "f*", "B", "B*", "b", "b*", "S", "s", "sh", "Do", "BI", "Tj", "TJ", "'", '"']);

/**
 * Type3 글꼴에서 아무것도 그리지 않는 글자 (글자 번호 → true).
 * 디자인 도구(Figma 등)는 글자를 선으로 바꿔 그리고, 찾기·복사용으로 빈 Type3 글자를 그 위에 깔아 둔다.
 * 그 글자는 보이지 않으니 지워도 화면에 그대로 남는다. 스캔한 PDF의 숨은 글자처럼 다뤄야 한다.
 */
const type3Blank = (context, dict) => {
  const procs = dict.lookupMaybe(PDFName.of("CharProcs"), PDFDict);
  const encoding = dict.lookupMaybe(PDFName.of("Encoding"), PDFDict);
  const differences = encoding?.lookupMaybe(PDFName.of("Differences"), PDFArray);
  if (!procs || !differences) return null;
  const glyphNames = new Map();
  let code = 0;
  for (const item of differences.asArray()) {
    const value = context.lookup(item) ?? item;
    if (value instanceof PDFNumber) code = value.asNumber();
    else if (value instanceof PDFName) glyphNames.set(code++, value);
  }
  const cache = new Map();
  return (glyphCode) => {
    if (!cache.has(glyphCode)) {
      let blank = false;
      const glyphName = glyphNames.get(glyphCode);
      const proc = glyphName && context.lookup(procs.get(glyphName));
      if (proc?.dict) {
        try {
          blank = !parseContent(streamBytes(proc)).some((entry) => PAINT_OPS.has(entry.op));
        } catch {
          blank = false;
        }
      }
      cache.set(glyphCode, blank);
    }
    return cache.get(glyphCode);
  };
};

/** 글꼴 사전 → 글자 나누기·너비 */
const fontInfo = (context, ref, cache) => {
  const key = ref instanceof PDFRef ? ref.tag : ref;
  if (cache.has(key)) return cache.get(key);
  const dict = ref instanceof PDFRef ? context.lookup(ref) : ref;
  let info = { editable: false, twoByte: false, width: () => 0.5, ascent: 0.8, descent: -0.2, baseFont: "", bold: false, weight: 0, serif: false };
  if (dict instanceof PDFDict) {
    const subtype = name(dict.get(PDFName.of("Subtype")));
    let descriptor = dict.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
    // Type3 글꼴(브라우저에서 PDF로 저장한 문서 등)은 BaseFont가 없어 FontDescriptor의 FontName으로 이름을 안다
    const baseFont = decodeFontName((name(dict.get(PDFName.of("BaseFont"))) || name(descriptor?.get(PDFName.of("FontName"))) || "").replace(/^[A-Z]{6}\+/, ""));
    info.baseFont = baseFont;
    info.bold = BOLD.test(baseFont);
    info.weight = weightFromName(baseFont);
    info.serif = SERIF.test(baseFont) && !/sans|gothic|고딕|dotum|gulim|돋움|굴림/i.test(baseFont);
    if (subtype === "Type0") {
      const encoding = dict.get(PDFName.of("Encoding"));
      const encodingName = name(encoding);
      const descendants = dict.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray);
      const cidFont = descendants && context.lookup(descendants.get(0));
      info.twoByte = true;
      if (cidFont instanceof PDFDict) {
        descriptor = cidFont.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict) || descriptor;
        const defaultWidth = numberOf(cidFont.get(PDFName.of("DW")), 1000);
        const widths = new Map();
        const w = cidFont.lookupMaybe(PDFName.of("W"), PDFArray);
        if (w) {
          const items = w.asArray().map((item) => context.lookup(item) ?? item);
          for (let i = 0; i < items.length; ) {
            const first = numberOf(items[i]);
            const next = items[i + 1];
            if (next instanceof PDFArray) {
              next.asArray().forEach((value, k) => widths.set(first + k, numberOf(context.lookup(value) ?? value)));
              i += 2;
            } else {
              const last = numberOf(next);
              const value = numberOf(items[i + 2]);
              for (let cid = first; cid <= last && cid - first < 65536; cid += 1) widths.set(cid, value);
              i += 3;
            }
          }
        }
        info.width = (code) => (widths.get(code) ?? defaultWidth) / 1000;
        // Identity-H면 글자 번호가 곧 CID라 너비가 정확하다
        info.editable = encodingName === "Identity-H";
      }
      // 세로쓰기(Identity-V 등 -V CMap, 또는 CMap 스트림의 WMode 1): 글자가 아래로 늘어선다 (가리기는 넉넉한 세로 상자로 판단)
      const cmap = encoding instanceof PDFRef ? context.lookup(encoding) : null;
      if (/-V$/.test(encodingName || "") || (cmap?.dict && numberOf(cmap.dict.get(PDFName.of("WMode"))) === 1)) {
        info.vertical = true;
        info.editable = false;
      }
    } else if (subtype === "Type3") {
      // 한글(HWP)이 만든 PDF는 글꼴 일부를 Type3로 넣는다. 너비 × FontMatrix가 글자 너비다 (기울어진 행렬은 다루지 않는다)
      const widths = dict.lookupMaybe(PDFName.of("Widths"), PDFArray);
      const matrix = dict.lookupMaybe(PDFName.of("FontMatrix"), PDFArray)?.asArray().map((value) => numberOf(value));
      const firstChar = numberOf(dict.get(PDFName.of("FirstChar")));
      if (widths && matrix?.length === 6 && !matrix[1] && !matrix[2] && matrix[0] > 0) {
        const list = widths.asArray().map((item) => numberOf(context.lookup(item) ?? item));
        info.width = (code) => (code >= firstChar && code - firstChar < list.length ? list[code - firstChar] : 0) * matrix[0];
        info.editable = true;
      }
      info.blank = type3Blank(context, dict);
    } else if (subtype === "Type1" || subtype === "TrueType" || subtype === "MMType1") {
      const widths = dict.lookupMaybe(PDFName.of("Widths"), PDFArray);
      const firstChar = numberOf(dict.get(PDFName.of("FirstChar")));
      const missing = descriptor ? numberOf(descriptor.get(PDFName.of("MissingWidth"))) : 0;
      if (widths) {
        const list = widths.asArray().map((item) => numberOf(context.lookup(item) ?? item));
        info.width = (code) => (code >= firstChar && code - firstChar < list.length ? list[code - firstChar] : missing) / 1000;
        info.editable = true;
      } else {
        const standard = standardWidth(baseFont);
        if (standard) {
          info.width = standard;
          info.editable = true;
        }
      }
    }
    if (descriptor) {
      const bbox = descriptor.lookupMaybe(PDFName.of("FontBBox"), PDFArray)?.asArray().map((value) => numberOf(value));
      if (bbox?.length === 4 && bbox[2] > bbox[0]) info.looseAdvance = Math.min(1.6, Math.max(0.6, (bbox[2] - bbox[0]) / 1000));
      const ascent = numberOf(descriptor.get(PDFName.of("Ascent")), 0) / 1000;
      const descent = numberOf(descriptor.get(PDFName.of("Descent")), 0) / 1000;
      if (ascent > 0.3 && ascent < 1.5) info.ascent = ascent;
      if (descent < 0 && descent > -0.8) info.descent = descent;
      const flags = numberOf(descriptor.get(PDFName.of("Flags")), 0);
      if (flags & 2 && !/sans|gothic|고딕/i.test(baseFont)) info.serif = true;
      // 만든 프로그램이 적은 굵기(FontWeight)가 있으면 이름보다 그것을 믿는다.
      // 가변 글꼴을 담을 때 굵기마다 이름이 모두 'Noto-Sans-KR-Thin'처럼 같게 나오는 일이 있다
      const fontWeight = numberOf(descriptor.get(PDFName.of("FontWeight")), 0);
      if (fontWeight >= 100 && fontWeight <= 900) {
        info.weight = fontWeight;
        info.bold = fontWeight >= 600;
      }
    }
  }
  info.split = (bytes) => {
    if (!info.twoByte) return [...bytes].map((b) => ({ code: b, bytes: [b] }));
    const out = [];
    for (let i = 0; i + 1 < bytes.length; i += 2) out.push({ code: (bytes[i] << 8) | bytes[i + 1], bytes: [bytes[i], bytes[i + 1]] });
    return out;
  };
  cache.set(key, info);
  return info;
};

const toHex = (rgb) => `#${rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("")}`;
const fillColor = (values, space) => {
  const n = values.filter((v) => typeof v === "number");
  if (space === "DeviceGray" || n.length === 1) return toHex([n[0], n[0], n[0]]);
  if (space === "DeviceCMYK" || n.length === 4) {
    const [c, m, y, k] = n;
    return toHex([(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)]);
  }
  if (n.length >= 3) return toHex(n.slice(0, 3));
  return "#000000";
};

// 양식 XObject 안으로 따라 들어가는 깊이 한도 (자기 자신을 다시 부르는 양식은 한도와 상관없이 멈춘다)
const MAX_DEPTH = 24;
// 글자 너비를 모르는 글꼴에서 글자 하나가 차지할 수 있는 넉넉한 너비 (글자 크기의 배수). 글꼴 상자(FontBBox)가 있으면 그 폭(0.6~1.6배)
const LOOSE_ADVANCE = 1.1;

/** 자원에 없는 글꼴 (pdf.js는 대체 글꼴로 그리고 뽑는다). 자리를 모르니 고칠 수 없는 글꼴로 다룬다 */
const UNKNOWN_FONT = { editable: false, unknown: true, twoByte: false, width: () => 0.5, ascent: 0.8, descent: -0.2, baseFont: "", bold: false, weight: 0, serif: false, split: (bytes) => [...bytes].map((b) => ({ code: b, bytes: [b] })) };

/** 표시 내용(BDC)의 속성에 읽어 주기·복사용 글(ActualText·Alt·E)이 있는지 */
const SENSITIVE_KEYS = ["ActualText", "Alt", "E"];
const sensitiveProps = (operand, properties) => {
  if (operand && typeof operand === "object" && !(operand instanceof PdfName) && !(operand instanceof PdfString)) return SENSITIVE_KEYS.some((key) => key in operand);
  if (operand instanceof PdfName && properties) {
    const dict = properties.lookupMaybe(PDFName.of(operand.name), PDFDict);
    return !!dict && SENSITIVE_KEYS.some((key) => dict.has(PDFName.of(key)));
  }
  return false;
};

/**
 * 쪽(과 그 안의 양식, 깊이 상관없이) 내용을 따라가며 글자마다 자리를 계산한다.
 * 같은 양식을 여러 번 그리면 그린 자리(instance)마다 따로 본다: 가린 자리의 양식만 사본으로 바꿀 수 있게.
 * - glyphs: 글자마다 자리·글꼴 (inst: 그린 자리, opIndex: 연산자 번호, marks: 둘러싼 표시 내용 BDC 번호)
 * - images: 그림을 그리는 연산자와 그 상자
 * - textOps: 글자 연산자마다 그 연산자가 차지할 수 있는 넉넉한 상자(loose, 글자 자리를 믿을 수 없는 글꼴일 때)와 글이 남았는지
 * - unread: 너무 깊거나 자기를 다시 부르는 양식이라 읽지 않은 자리
 * - instances: 그린 자리 → { parent, doOp, depth, ops, bytes, stream, resources }
 */
const scanPage = (page) => {
  const { context } = page.node;
  const fonts = new Map();
  const instances = new Map();
  const glyphs = [];
  const images = [];
  const textOps = [];
  const unread = [];

  const run = (bytes, resources, ctm0, inst, depth, chain) => {
    const ops = parseContent(bytes);
    Object.assign(instances.get(inst), { ops, bytes, resources });
    let gs = { ctm: ctm0, Tc: 0, Tw: 0, Th: 1, TL: 0, font: null, size: 0, rise: 0, mode: 0, fill: "#000000", space: "DeviceGray" };
    const stack = [];
    const marks = [];
    let Tm = IDENTITY;
    let Tlm = IDENTITY;
    const fontDict = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const xobjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    const properties = resources?.lookupMaybe(PDFName.of("Properties"), PDFDict);
    const nextLine = (tx, ty) => {
      Tlm = multiply([1, 0, 0, 1, tx, ty], Tlm);
      Tm = Tlm;
    };
    const show = (opIndex, items) => {
      const font = gs.font;
      if (!font || !gs.size) return;
      const { size, Th, rise } = gs;
      // 연산자가 차지할 수 있는 넉넉한 상자 (글자 너비·방향을 믿을 수 없는 글꼴이면 이것으로 가리기를 판단한다)
      const start = multiply(Tm, gs.ctm);
      // 글자 수(두 바이트 글꼴은 바이트 ÷ 2) × 넉넉한 글자 너비: 넉넉하되 같은 높이의 다른 단까지 닿지 않게
      let count = 0;
      let shift = 0;
      for (const item of items) {
        if (typeof item === "number") shift += Math.abs(item / 1000) * size * Th;
        else if (item instanceof PdfString) count += font.twoByte ? Math.ceil(item.bytes.length / 2) : item.bytes.length;
      }
      const reach = count * (size * (font.looseAdvance || LOOSE_ADVANCE) + Math.abs(gs.Tc) + Math.abs(gs.Tw)) * Th + shift;
      const corners = font.vertical
        ? [apply(start, -size, size + rise), apply(start, size, size + rise), apply(start, -size, -reach + rise), apply(start, size, -reach + rise)]
        : [apply(start, -shift, -0.6 * size + rise), apply(start, reach, -0.6 * size + rise), apply(start, -shift, 1.3 * size + rise), apply(start, reach, 1.3 * size + rise)];
      textOps.push({
        inst,
        depth,
        opIndex,
        loose: !font.editable || !!font.vertical || !!font.unknown,
        hasText: count > 0,
        box: [Math.min(...corners.map((p) => p[0])), Math.min(...corners.map((p) => p[1])), Math.max(...corners.map((p) => p[0])), Math.max(...corners.map((p) => p[1]))],
      });
      items.forEach((item, itemIndex) => {
        if (typeof item === "number") {
          Tm = multiply([1, 0, 0, 1, (-item / 1000) * size * Th, 0], Tm);
          return;
        }
        if (!(item instanceof PdfString)) return;
        font.split(item.bytes).forEach((glyph, codeIndex) => {
          const w0 = font.width(glyph.code);
          const space = !font.twoByte && glyph.code === 32 ? gs.Tw : 0;
          const m = multiply(Tm, gs.ctm);
          const width = w0 * size * Th;
          const corners = [
            apply(m, 0, rise + font.descent * size),
            apply(m, width, rise + font.descent * size),
            apply(m, 0, rise + font.ascent * size),
            apply(m, width, rise + font.ascent * size),
          ];
          const xs = corners.map((p) => p[0]);
          const ys = corners.map((p) => p[1]);
          glyphs.push({
            inst,
            depth,
            opIndex,
            itemIndex,
            codeIndex,
            marks: marks.filter((mark) => mark && mark.sensitive).map((mark) => mark.opIndex),
            center: apply(m, width / 2, rise + ((font.ascent + font.descent) / 2) * size),
            box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
            w0,
            Tc: gs.Tc,
            Tw: space,
            size,
            Th,
            font,
            fill: gs.fill,
            invisible: gs.mode === 3 || gs.mode === 7 || !!font.blank?.(glyph.code),
            scale: Math.hypot(m[2], m[3]) * size,
          });
          Tm = multiply([1, 0, 0, 1, (w0 * size + gs.Tc + space) * Th, 0], Tm);
        });
      });
    };

    ops.forEach((entry, opIndex) => {
      const o = entry.operands;
      switch (entry.op) {
        case "q":
          stack.push({ ...gs });
          break;
        case "Q":
          if (stack.length) gs = stack.pop();
          break;
        case "cm":
          if (o.length === 6) gs.ctm = multiply(o, gs.ctm);
          break;
        case "BT":
          Tm = IDENTITY;
          Tlm = IDENTITY;
          break;
        case "Td":
          nextLine(o[0] || 0, o[1] || 0);
          break;
        case "TD":
          gs.TL = -(o[1] || 0);
          nextLine(o[0] || 0, o[1] || 0);
          break;
        case "Tm":
          if (o.length === 6) {
            Tlm = o;
            Tm = o;
          }
          break;
        case "T*":
          nextLine(0, -gs.TL);
          break;
        case "Tc":
          gs.Tc = o[0] || 0;
          break;
        case "Tw":
          gs.Tw = o[0] || 0;
          break;
        case "Tz":
          gs.Th = (o[0] ?? 100) / 100;
          break;
        case "TL":
          gs.TL = o[0] || 0;
          break;
        case "Ts":
          gs.rise = o[0] || 0;
          break;
        case "Tr":
          gs.mode = o[0] || 0;
          break;
        case "Tf": {
          const ref = o[0] instanceof PdfName && fontDict?.get(PDFName.of(o[0].name));
          gs.font = ref ? fontInfo(context, ref, fonts) : UNKNOWN_FONT;
          gs.size = o[1] || 0;
          break;
        }
        case "Tj":
          show(opIndex, [o[0]]);
          break;
        case "'":
          nextLine(0, -gs.TL);
          show(opIndex, [o[0]]);
          break;
        case '"':
          gs.Tw = o[0] || 0;
          gs.Tc = o[1] || 0;
          nextLine(0, -gs.TL);
          show(opIndex, [o[2]]);
          break;
        case "TJ":
          if (Array.isArray(o[0])) show(opIndex, o[0]);
          break;
        case "BDC":
          marks.push({ opIndex, sensitive: sensitiveProps(o[1], properties), tag: o[0] instanceof PdfName ? o[0].name : "Span" });
          break;
        case "BMC":
          marks.push(null);
          break;
        case "EMC":
          marks.pop();
          break;
        case "g":
          gs.fill = fillColor(o, "DeviceGray");
          break;
        case "rg":
          gs.fill = fillColor(o, "DeviceRGB");
          break;
        case "k":
          gs.fill = fillColor(o, "DeviceCMYK");
          break;
        case "cs":
          gs.space = o[0] instanceof PdfName ? o[0].name : "";
          break;
        case "sc":
        case "scn":
        case "SCN": {
          if (entry.op !== "SCN") gs.fill = fillColor(o, gs.space);
          // 글자가 든 무늬(tiling pattern)로 칠하면 그 글은 셈하지 못한다: 어디에 칠해질지 모르니 읽지 못한 자리로 적어 둔다 (가리기에 걸치면 알린다)
          const patternName = o.at(-1);
          if (patternName instanceof PdfName) {
            const pattern = resources?.lookupMaybe(PDFName.of("Pattern"), PDFDict)?.lookup(PDFName.of(patternName.name));
            if (pattern?.dict && numberOf(pattern.dict.get(PDFName.of("PatternType"))) === 1) {
              let hasText = false;
              try {
                hasText = parseContent(streamBytes(pattern)).some((item) => ["Tj", "TJ", "'", '"'].includes(item.op));
              } catch {
                hasText = true;
              }
              if (hasText) unread.push({ inst, opIndex, box: null });
            }
          }
          break;
        }
        case "BI":
          images.push({ inst, depth, opIndex, box: unitBox(gs.ctm) });
          break;
        case "Do": {
          if (!(o[0] instanceof PdfName)) break;
          const ref = xobjects?.get(PDFName.of(o[0].name));
          const form = ref instanceof PDFRef ? context.lookup(ref) : ref;
          if (!form?.dict) break;
          const subtype = name(form.dict.get(PDFName.of("Subtype")));
          if (subtype === "Image") {
            images.push({ inst, depth, opIndex, box: unitBox(gs.ctm) });
            break;
          }
          if (subtype !== "Form") break;
          const matrix = form.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray);
          const formMatrix = matrix ? matrix.asArray().map((v) => numberOf(v)) : IDENTITY;
          const ctm = multiply(formMatrix, gs.ctm);
          const tag = ref instanceof PDFRef ? ref.tag : `direct${opIndex}`;
          // 너무 깊거나 자기를 다시 부르는 양식은 읽지 않고, 그 양식이 그릴 수 있는 자리를 적어 둔다 (가리기에 걸치면 알린다)
          if (depth + 1 > MAX_DEPTH || chain.has(tag)) {
            const bbox = form.dict.lookupMaybe(PDFName.of("BBox"), PDFArray)?.asArray().map((v) => numberOf(v));
            const corners = bbox?.length === 4 ? [apply(ctm, bbox[0], bbox[1]), apply(ctm, bbox[2], bbox[1]), apply(ctm, bbox[0], bbox[3]), apply(ctm, bbox[2], bbox[3])] : null;
            unread.push({ inst, opIndex, box: corners ? [Math.min(...corners.map((p) => p[0])), Math.min(...corners.map((p) => p[1])), Math.max(...corners.map((p) => p[0])), Math.max(...corners.map((p) => p[1]))] : null });
            break;
          }
          let formBytes;
          try {
            formBytes = streamBytes(form);
          } catch {
            break;
          }
          const child = `${inst}/${opIndex}`;
          instances.set(child, { parent: inst, doOp: opIndex, depth: depth + 1, stream: form, name: o[0].name });
          const formResources = form.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) || resources;
          run(formBytes, formResources, ctm, child, depth + 1, new Set([...chain, tag]));
          break;
        }
        default:
      }
    });
  };

  const { refs } = pageContents(page);
  const parts = [];
  for (const ref of refs) {
    const stream = context.lookup(ref);
    if (stream) parts.push(streamBytes(stream), NEWLINE);
  }
  instances.set("page", { parent: null, depth: 0 });
  run(concatBytes(parts), page.node.Resources(), IDENTITY, "page", 0, new Set());
  return { glyphs, images, textOps, unread, instances };
};

/** 단위 사각형(그림)을 행렬로 옮긴 상자 [x0, y0, x1, y1] */
const unitBox = (m) => {
  const corners = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)];
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

/** 기본 틀 상자(왼쪽 위 0, y 아래로) → 쪽 사용자 공간 상자 [x0, y0, x1, y1] */
const userRect = (rect, view) => [view[0] + rect.x, view[3] - rect.y - rect.h, view[0] + rect.x + rect.w, view[3] - rect.y];
const inside = ([x, y], [x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
/** 두 상자가 거의 같은 자리인지 (겹친 넓이가 둘을 합친 넓이의 90% 이상) */
const sameBox = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return false;
  const overlap = w * h;
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - overlap;
  return overlap / union >= 0.9;
};
/** 글자 고치기로 지울 수 있는 글자: 쪽 내용과 그 바로 안의 양식에 든, 너비를 아는 글꼴의 보이는 글자 */
const canErase = (glyph) => glyph.depth <= 1 && glyph.size && glyph.font.editable && !glyph.invisible;
/** 상자 [x0, y0, x1, y1] 두 개가 조금이라도 겹치는지 (너비가 0인 글자도 걸치면 겹친 것으로 본다) */
const touches = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

/**
 * 상자 안 글자들을 살핀다: 직접 고칠 수 있는지, 색·글꼴·크기
 * @param {object} page pdf-lib PDFPage
 * @param {{ x, y, w, h }} rect 기본 틀 상자
 * @param {number[]} view 쪽의 보이는 영역 [x0, y0, x1, y1]
 */
const inspectRegion = (page, rect, view) => {
  let scanned;
  try {
    scanned = scanPage(page);
  } catch (error) {
    return { editable: false, reason: error.message };
  }
  const area = userRect(rect, view);
  const found = scanned.glyphs.filter((glyph) => inside(glyph.center, area));
  const visible = found.filter((glyph) => !glyph.invisible);
  if (!visible.length) return { editable: false, glyphs: found.length, reason: found.length ? "invisible" : "none" };
  const count = (list) => {
    const tally = new Map();
    for (const value of list) tally.set(value, (tally.get(value) || 0) + 1);
    return [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  const sizes = visible.map((glyph) => glyph.scale).sort((a, b) => a - b);
  return {
    editable: visible.every(canErase),
    glyphs: visible.length,
    color: count(visible.map((glyph) => glyph.fill)),
    size: sizes[Math.floor(sizes.length / 2)],
    bold: visible.filter((glyph) => glyph.font.bold).length > visible.length / 2,
    serif: visible.filter((glyph) => glyph.font.serif).length > visible.length / 2,
    font: count(visible.map((glyph) => glyph.font.baseFont)),
    // 이름·글꼴 정보로 알 수 있을 때만 (0이면 모른다)
    weight: count(visible.map((glyph) => glyph.font.weight || (glyph.font.bold ? 700 : 400))),
  };
};

/** 지울 글자가 든 연산자를 TJ로 다시 쓴다 (지운 글자는 같은 너비만큼 띄우는 숫자) */
const rewriteOp = (entry, removedSet, sample) => {
  const o = entry.operands;
  let prefix = "";
  let items;
  if (entry.op === "TJ") items = o[0];
  else if (entry.op === "Tj") items = [o[0]];
  else if (entry.op === "'") {
    prefix = "T* ";
    items = [o[0]];
  } else {
    prefix = `${num(o[0] || 0)} Tw ${num(o[1] || 0)} Tc T* `;
    items = [o[2]];
  }
  const tokens = [];
  const pushNumber = (value) => {
    if (typeof tokens.at(-1) === "number") tokens[tokens.length - 1] += value;
    else tokens.push(value);
  };
  items.forEach((item, itemIndex) => {
    if (typeof item === "number") {
      pushNumber(item);
      return;
    }
    if (!(item instanceof PdfString)) return;
    let kept = [];
    sample.font.split(item.bytes).forEach((glyph, codeIndex) => {
      const removed = removedSet.get(`${itemIndex}:${codeIndex}`);
      if (!removed) {
        kept.push(...glyph.bytes);
        return;
      }
      if (kept.length) tokens.push(Uint8Array.from(kept));
      kept = [];
      pushNumber(-(removed.w0 * 1000 + ((removed.Tc + removed.Tw) * 1000) / removed.size));
    });
    if (kept.length) tokens.push(Uint8Array.from(kept));
  });
  const body = tokens.map((token) => (typeof token === "number" ? num(token) : hexOf(token))).join(" ");
  return `${prefix}[${body}] TJ`;
};

/**
 * 상자들 안의 글자를 쪽에서 실제로 지운다. image가 참인 상자는 글자 대신 그 자리에 그려진 그림을 지운다 (그림 떼어 내기).
 * redact가 참인 상자(가리기)는 남에게 보이면 안 되는 글을 지우는 자리라 넉넉하게 지운다:
 * - 상자에 조금이라도 걸친 글자, 보이지 않는 글자(스캔한 PDF의 숨은 글자), 양식 XObject 안의 글자(깊이 상관없이)
 * - 글자 자리를 믿을 수 없는 글(너비를 모르는 글꼴, 자원에 없는 글꼴, 세로쓰기)은 연산자가 차지할 수 있는 넉넉한 상자가
 *   걸치면 그 연산자의 글을 모두 지운다
 * - 지운 글자를 감싼 표시 내용의 읽어 주기·복사용 글(ActualText·Alt·E)은 속성째 뺀다 (BDC → BMC)
 * 화면도 같은 방법으로 그리므로(previews.js) 화면과 저장한 PDF가 같다.
 * 양식은 그린 자리마다 사본을 만들어 고치므로, 같은 양식을 다른 자리·다른 쪽에 그린 것은 그대로 남는다.
 * @param {object} page pdf-lib PDFPage (그 문서에서 고친다)
 * @param {Array<{ x, y, w, h, image?: boolean, redact?: boolean }>} rects 기본 틀 상자
 * @param {number[]} view
 * @returns {null | { removed: number, contents: any, resources: any }} 지운 것이 없으면 null. contents·resources는 원래 값 (되살리기용)
 */
const eraseGlyphs = (page, rects, view) => {
  if (!rects?.length) return null;
  const { context } = page.node;
  const scanned = scanPage(page);
  const areas = rects.filter((rect) => !rect.image && !rect.redact).map((rect) => userRect(rect, view));
  const imageAreas = rects.filter((rect) => rect.image).map((rect) => userRect(rect, view));
  const redactAreas = rects.filter((rect) => rect.redact && !rect.image).map((rect) => userRect(rect, view));
  const hitsRedact = (box, center) => redactAreas.some((area) => touches(box, area) || (center && inside(center, area)));
  const removed = scanned.glyphs.filter((glyph) => (canErase(glyph) && areas.some((area) => inside(glyph.center, area))) || (glyph.size && hitsRedact(glyph.box, glyph.center)));
  // 글자 자리를 믿을 수 없는 연산자: 차지할 수 있는 상자가 가리기에 걸치면 통째로
  const looseOps = scanned.textOps.filter((entry) => entry.loose && entry.hasText && hitsRedact(entry.box));
  const removedImages = scanned.images.filter((image) => imageAreas.some((area) => sameBox(image.box, area)));
  if (!removed.length && !removedImages.length && !looseOps.length) return null;

  const original = { contents: page.node.get(PDFName.of("Contents")), resources: page.node.get(PDFName.of("Resources")) };
  /** 그린 자리마다 고칠 연산자: 연산자 번호 → 새 바이트 문자열 */
  const edits = new Map();
  const editOf = (inst) => {
    if (!edits.has(inst)) edits.set(inst, new Map());
    return edits.get(inst);
  };
  const byOp = new Map();
  for (const glyph of removed) {
    const key = `${glyph.inst}#${glyph.opIndex}`;
    if (!byOp.has(key)) byOp.set(key, { glyph, set: new Map() });
    byOp.get(key).set.set(`${glyph.itemIndex}:${glyph.codeIndex}`, glyph);
  }
  for (const { glyph, set } of byOp.values()) {
    editOf(glyph.inst).set(glyph.opIndex, rewriteOp(scanned.instances.get(glyph.inst).ops[glyph.opIndex], set, glyph));
    // 지운 글자를 감싼 표시 내용의 ActualText 등은 속성째 뺀다
    for (const mark of glyph.marks) editOf(glyph.inst).set(mark, `/${markTag(scanned.instances.get(glyph.inst).ops[mark])} BMC`);
  }
  for (const entry of looseOps) {
    editOf(entry.inst).set(entry.opIndex, blankOp(scanned.instances.get(entry.inst).ops[entry.opIndex]));
    for (const glyph of scanned.glyphs) if (glyph.inst === entry.inst && glyph.opIndex === entry.opIndex) for (const mark of glyph.marks) editOf(glyph.inst).set(mark, `/${markTag(scanned.instances.get(glyph.inst).ops[mark])} BMC`);
  }
  // 그림은 그리는 연산자(Do·BI…EI)를 통째로 뺀다
  for (const image of removedImages) editOf(image.inst).set(image.opIndex, "");

  // 고칠 자원 사전: 그린 자리마다 한 번 복제한다 (다른 쪽·다른 자리와 함께 쓰는 사전을 바꾸지 않게)
  const writable = new Map();
  const resourcesOf = (inst) => {
    if (!writable.has(inst)) {
      const source = inst === "page" ? page.node.Resources() : scanned.instances.get(inst).resources;
      const copy = source ? source.clone(context) : context.obj({});
      const xobjects = copy.lookupMaybe(PDFName.of("XObject"), PDFDict);
      copy.set(PDFName.of("XObject"), xobjects ? xobjects.clone(context) : context.obj({}));
      writable.set(inst, copy);
    }
    return writable.get(inst);
  };
  // 깊은 자리부터: 고친 양식은 사본을 만들고, 부모 자리의 그 Do 하나만 사본을 새 이름으로 부르게 한다
  const order = [...scanned.instances.keys()].filter((inst) => inst !== "page").sort((a, b) => scanned.instances.get(b).depth - scanned.instances.get(a).depth);
  let serial = 0;
  /** 사본으로 바꿔 부른 Do: 그린 자리 → [{ doOp, name }] */
  const renamed = new Map();
  /** 사본으로 바꾼 뒤 이 자리에서 더 쓰지 않는 원래 이름은 자원에서 뺀다 (그리지 않는 원래 양식이 파일에 남지 않게) */
  const pruneNames = (inst) => {
    const list = renamed.get(inst);
    if (!list) return;
    const done = new Set(list.map((entry) => entry.doOp));
    const still = new Set(scanned.instances.get(inst).ops.flatMap((op, index) => (op.op === "Do" && !done.has(index) && op.operands[0] instanceof PdfName ? [op.operands[0].name] : [])));
    const xobjects = resourcesOf(inst).lookup(PDFName.of("XObject"), PDFDict);
    for (const { name: original } of list) if (!still.has(original)) xobjects.delete(PDFName.of(original));
  };
  for (const inst of order) {
    if (!edits.has(inst)) continue;
    pruneNames(inst);
    const source = scanned.instances.get(inst);
    const copy = context.flateStream(rewriteContent(source.bytes, source.ops, edits.get(inst)));
    for (const [key, value] of source.stream.dict.entries()) {
      if (!["Length", "Filter", "DecodeParms"].includes(key.decodeText())) copy.dict.set(key, value);
    }
    if (writable.has(inst)) copy.dict.set(PDFName.of("Resources"), writable.get(inst));
    const copyRef = context.register(copy);
    const parentXObjects = resourcesOf(source.parent).lookup(PDFName.of("XObject"), PDFDict);
    let alias;
    do {
      serial += 1;
      alias = `WnR${serial}`;
    } while (parentXObjects.has(PDFName.of(alias)));
    parentXObjects.set(PDFName.of(alias), copyRef);
    editOf(source.parent).set(source.doOp, `/${alias} Do`);
    if (!renamed.has(source.parent)) renamed.set(source.parent, []);
    renamed.get(source.parent).push({ doOp: source.doOp, name: source.name });
  }
  pruneNames("page");
  if (edits.has("page")) {
    const page0 = scanned.instances.get("page");
    const ref = context.register(context.flateStream(rewriteContent(page0.bytes, page0.ops, edits.get("page"))));
    page.node.set(PDFName.of("Contents"), context.obj([ref]));
  }
  if (writable.has("page")) page.node.set(PDFName.of("Resources"), writable.get("page"));
  return { removed: removed.length + removedImages.length + looseOps.length, loose: looseOps.length, ...original };
};

/** 표시 내용 연산자(BDC)의 꼬리표 이름 */
const markTag = (entry) => (entry?.operands?.[0] instanceof PdfName ? entry.operands[0].name : "Span");

/** 글자 연산자의 글을 모두 뺀다 (줄 바꿈 연산자 '·"의 줄 이동은 남긴다) */
const blankOp = (entry) => {
  const o = entry.operands;
  if (entry.op === "'") return "T* [] TJ";
  if (entry.op === '"') return `${num(o[0] || 0)} Tw ${num(o[1] || 0)} Tc T* [] TJ`;
  return "[] TJ";
};

/** 주석 사전의 쪽 좌표 상자 [x0, y0, x1, y1] */
const annotRect = (annot) => {
  const rect = annot.lookupMaybe(PDFName.of("Rect"), PDFArray)?.asArray().map((value) => numberOf(value));
  return rect?.length === 4 ? [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])] : null;
};

/**
 * 가리기 상자가 자리의 절반 이상을 덮는 주석(링크 주소·메모·자유 글·도장 등, 양식 칸은 빼고)을 쪽에서 뺀다. 그 주석의 말풍선(Popup)도 함께.
 * 조금만 걸친 큰 주석은 남기고 저장 뒤 검사가 알린다 (redactText.js mostlyCovered, 화면도 같은 규칙으로 숨긴다).
 * 양식 칸(Widget)은 문서의 양식과 이어져 있어 빼지 않는다 (값이 있으면 저장 뒤 검사가 알린다).
 * @returns {number} 뺀 주석 수
 */
const removeAnnotations = (page, rects, view) => {
  const covers = rects.filter((rect) => rect.redact);
  const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!covers.length || !annots) return 0;
  const { context } = page.node;
  const list = annots.asArray();
  const dicts = list.map((ref) => context.lookup(ref));
  const drop = new Set();
  dicts.forEach((annot, i) => {
    if (!(annot instanceof PDFDict) || name(annot.get(PDFName.of("Subtype"))) === "Widget") return;
    const rect = annotRect(annot);
    if (rect && mostlyCovered({ x: rect[0] - view[0], y: view[3] - rect[3], w: rect[2] - rect[0], h: rect[3] - rect[1] }, covers)) drop.add(i);
  });
  // 뺀 주석의 말풍선, 뺀 주석을 부모로 둔 말풍선
  dicts.forEach((annot, i) => {
    if (!(annot instanceof PDFDict) || name(annot.get(PDFName.of("Subtype"))) !== "Popup") return;
    const parent = annot.get(PDFName.of("Parent"));
    if ([...drop].some((d) => list[d] === parent)) drop.add(i);
  });
  if (!drop.size) return 0;
  page.node.set(PDFName.of("Annots"), context.obj(list.filter((_, i) => !drop.has(i))));
  return drop.size;
};

/**
 * 저장한 쪽에서 가리기 상자 자리에 글이 남았는지 다시 본다 (지울 때와 따로, 넉넉하게):
 * 걸친 글자(숨은 글자 포함), 글자 자리를 믿을 수 없는 연산자에 남은 글, 읽지 못한 깊은 양식, 겹치는 주석, 값이 든 양식 칸.
 * @returns {{ glyphs: number, loose: number, unread: number, annotations: number, fields: string[] }}
 */
const auditRegion = (page, rects, view) => {
  const areas = rects.filter((rect) => rect.redact).map((rect) => userRect(rect, view));
  const report = { glyphs: 0, loose: 0, unread: 0, annotations: 0, fields: [] };
  if (!areas.length) return report;
  const hits = (box, center) => !!box && areas.some((area) => touches(box, area) || (center && inside(center, area)));
  let scanned;
  try {
    scanned = scanPage(page);
  } catch {
    report.unread += 1;
    return report;
  }
  report.glyphs = scanned.glyphs.filter((glyph) => glyph.size && hits(glyph.box, glyph.center)).length;
  report.loose = scanned.textOps.filter((entry) => entry.loose && entry.hasText && hits(entry.box)).length;
  report.unread = scanned.unread.filter((entry) => !entry.box || hits(entry.box)).length;
  const { context } = page.node;
  for (const ref of page.node.lookupMaybe(PDFName.of("Annots"), PDFArray)?.asArray() || []) {
    const annot = context.lookup(ref);
    if (!(annot instanceof PDFDict) || !hits(annotRect(annot))) continue;
    if (name(annot.get(PDFName.of("Subtype"))) !== "Widget") {
      report.annotations += 1;
      continue;
    }
    // 양식 칸: 값이 들어 있으면 이름을 알린다 (칸 값은 지우지 않는다)
    let field = annot;
    let value = null;
    let title = "";
    for (let depth = 0; field instanceof PDFDict && depth < 10; depth += 1) {
      value ??= field.lookup(PDFName.of("V"));
      const t = field.lookup(PDFName.of("T"));
      if (!title && t?.decodeText) title = t.decodeText();
      field = field.lookup(PDFName.of("Parent"));
    }
    const text = value?.decodeText ? value.decodeText() : value instanceof PDFName ? value.decodeText() : "";
    if (text && text !== "Off") report.fields.push(title || "이름 없는 칸");
  }
  return report;
};

module.exports = { scanPage, inspectRegion, eraseGlyphs, removeAnnotations, auditRegion, userRect };
