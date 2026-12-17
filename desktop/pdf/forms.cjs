// PDF 양식(AcroForm) 칸 읽기·채우기. 저장(buildPdf.cjs)과 AI 연결(mcp/pdfTools.mjs)이 같이 쓴다. Node와 브라우저(웹판 Worker)에서 돈다.
//
// 칸에 넣은 값은 PDF 양식 값(/V)으로 적고, 칸 모양(appearance)도 새로 그려 넣는다. 다른 PDF 프로그램이 모양을 다시 그리지 않아도
// 넣은 값이 보이게. pdf-lib의 기본 글꼴(Helvetica)은 한글을 못 그리므로, 한글 등이 든 값은 앱 글꼴을 그 글자만큼 줄여(fonts.cjs) 넣고 그린다.
// 칸이 그려져 있기만 하고 양식 칸이 아닌 PDF(한글·스캔한 서식 대부분)는 여기서 다루지 않는다 (글 상자를 칸 위에 넣는다).
const { PDFBool, PDFDict, PDFName, PDFRef, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFButton, PDFSignature, StandardFonts } = require("pdf-lib");
const { faceKey, subsetFace, pdfFontName } = require("./fonts.cjs");

const TYPE_LABELS = { text: "글", checkbox: "체크", radio: "하나 고르기", dropdown: "목록", list: "목록", button: "단추", signature: "서명", unknown: "알 수 없음" };

const typeOf = (field) => {
  if (field instanceof PDFTextField) return "text";
  if (field instanceof PDFCheckBox) return "checkbox";
  if (field instanceof PDFRadioGroup) return "radio";
  if (field instanceof PDFDropdown) return "dropdown";
  if (field instanceof PDFOptionList) return "list";
  if (field instanceof PDFButton) return "button";
  if (field instanceof PDFSignature) return "signature";
  return "unknown";
};

/** 양식이 있는지 (doc.getForm()은 없으면 새로 만들어 버리므로 먼저 본다) */
const hasForm = (doc) => {
  const acroForm = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (!acroForm) return false;
  const fields = acroForm.lookup?.(PDFName.of("Fields"));
  return !!fields && typeof fields.size === "function" && fields.size() > 0;
};

// ── 이름 글자 ──
// 켜짐 이름(/On, /F, /남…)은 #xx로 적히는데, pdf-lib의 decodeText()는 대문자 #XX만 풀어 소문자(#e9)로 적힌 이름을 놓친다.
// 바이트(asBytes는 대소문자 모두 푼다)를 UTF-8로, 안 되면 Latin-1로 읽는다. 화면(pdf.js)이 주는 이름도 같은 방법으로 맞춘다.
const utf8 = new TextDecoder("utf-8", { fatal: true });
const nameText = (name) => {
  if (!name) return null;
  // pdf-lib은 읽을 때 소문자 #xx를 풀지 않고 글자 그대로 둔다 ("#e9"). 남은 #xx를 마저 바이트로 푼다
  const raw = String.fromCharCode(...name.asBytes()).replace(/#([0-9a-fA-F]{2})/g, (_match, hex) => String.fromCharCode(parseInt(hex, 16)));
  const bytes = Uint8Array.from(raw, (ch) => ch.charCodeAt(0) & 0xff);
  try {
    return utf8.decode(bytes);
  } catch {
    return String.fromCharCode(...bytes);
  }
};
const canonText = (text) => {
  const value = String(text ?? "");
  if (/[^\u0000-\u00ff]/.test(value)) return value;
  try {
    return utf8.decode(Uint8Array.from(value, (ch) => ch.charCodeAt(0)));
  } catch {
    return value;
  }
};

/** pdf-lib의 getForm()은 XFA를 그 자리에서 지운다. 먼저 꺼내 두고, 필요할 때 되돌린다 */
const takeForm = (doc) => {
  const acroForm = doc.catalog.lookup(PDFName.of("AcroForm"));
  const xfa = acroForm instanceof PDFDict ? acroForm.get(PDFName.of("XFA")) : undefined;
  const form = doc.getForm();
  return { form, xfa, restoreXfa: () => xfa && acroForm.set(PDFName.of("XFA"), xfa) };
};

/** 칸 조각(widget) 사전 → 쪽 번호 (0부터) */
const widgetPages = (doc) => {
  const map = new Map();
  doc.getPages().forEach((page, index) => {
    const annots = page.node.Annots();
    if (!annots) return;
    for (let i = 0; i < annots.size(); i += 1) {
      const ref = annots.get(i);
      const dict = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
      if (dict) map.set(dict, index);
    }
  });
  return map;
};

const safe = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

/**
 * 양식 칸 목록.
 * @returns {Array<{ name, type, value, options?, readOnly, required, multiline?, maxLength?, widgets: Array<{ page, rect: { x, y, width, height } }> }>}
 *   rect는 PDF 좌표(쪽 왼쪽 아래가 0, 위로 y가 커지는 pt). 값: 글·목록은 글(목록 여러 개는 배열), 체크는 true/false, 하나 고르기는 고른 것 또는 null
 */
const readFields = (doc) => {
  if (!hasForm(doc)) return [];
  const taken = safe(() => takeForm(doc), null);
  if (!taken) return [];
  // 읽기만 하므로 XFA는 그대로 둔다
  taken.restoreXfa();
  const { form } = taken;
  const pages = widgetPages(doc);
  const out = [];
  for (const field of safe(() => form.getFields(), [])) {
    const type = typeOf(field);
    const entry = {
      name: safe(() => field.getName(), ""),
      type,
      value: null,
      readOnly: safe(() => field.isReadOnly(), false),
      required: safe(() => field.isRequired(), false),
      widgets: safe(() => field.acroField.getWidgets(), []).map((widget) => ({
        page: pages.has(widget.dict) ? pages.get(widget.dict) : null,
        rect: safe(() => widget.getRectangle(), { x: 0, y: 0, width: 0, height: 0 }),
      })),
    };
    if (type === "text") {
      entry.value = safe(() => field.getText(), "") ?? "";
      entry.multiline = safe(() => field.isMultiline(), false);
      const max = safe(() => field.getMaxLength(), undefined);
      if (max) entry.maxLength = max;
    } else if (type === "checkbox") {
      entry.value = safe(() => field.isChecked(), false);
      // 한 이름에 켜짐 이름이 다른 체크 칸 여럿(예: 성별 남·여)이면 고를 것으로 알린다
      const onValues = [...new Set(checkOnValues(field))];
      if (onValues.length > 1) {
        entry.options = onValues;
        const current = safe(() => nameText(field.acroField.getValue()), "Off");
        entry.value = onValues.includes(current) ? current : false;
      }
    } else if (type === "radio") {
      entry.options = radioOptions(field);
      const current = safe(() => field.acroField.getValue(), null);
      const index = current ? safe(() => field.acroField.getOnValues(), []).findIndex((name) => name === current) : -1;
      entry.value = index >= 0 ? entry.options[index] ?? null : null;
    } else if (type === "dropdown" || type === "list") {
      const selected = safe(() => field.getSelected(), []);
      entry.options = safe(() => field.getOptions(), []);
      entry.multiple = type === "list" ? safe(() => field.isMultiselect(), false) : false;
      entry.editable = type === "dropdown" ? safe(() => field.isEditable(), false) : false;
      entry.value = entry.multiple ? selected : selected[0] ?? "";
    }
    out.push(entry);
  }
  return out;
};

/** 체크 칸 조각마다의 켜짐 이름 */
const checkOnValues = (field) => safe(() => field.acroField.getWidgets().map((widget) => nameText(widget.getOnValue())).filter(Boolean), []);

/** 하나 고르기 칸의 고를 것: /Opt가 있으면 그 글, 없으면 조각마다의 켜짐 이름 (조각 순서와 같다) */
const radioOptions = (field) => {
  const opts = safe(() => field.acroField.getExportValues?.(), null);
  if (opts && opts.length) return opts.map((value) => value.decodeText());
  return safe(() => field.acroField.getOnValues().map(nameText), []);
};

/** 체크 칸을 켜짐 이름으로 켠다 (켜짐 이름이 다른 조각이 여럿인 칸). pdf-lib의 check()는 첫 조각의 이름만 쓴다 */
const checkByOnValue = (field, wanted) => {
  const widgets = field.acroField.getWidgets();
  const match = widgets.find((widget) => nameText(widget.getOnValue()) === canonText(wanted));
  if (!match) return false;
  const on = match.getOnValue();
  field.acroField.dict.set(PDFName.of("V"), on);
  for (const widget of widgets) widget.setAppearanceState(widget.getOnValue() === on ? on : PDFName.of("Off"));
  return true;
};

const truthy = (value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = String(value ?? "").trim().toLowerCase();
  if (["true", "yes", "on", "1", "예", "네", "체크", "v", "o", "✓", "✔"].includes(text)) return true;
  if (["false", "no", "off", "0", "아니요", "아니오", "", "x"].includes(text)) return false;
  return null;
};

/** WinAnsi(Helvetica)로 못 그리는 글자가 있는지 (한글 등) */
const needsAppFont = (text) => /[^ -~ -ÿ\r\n\t]/.test(text);

class FormError extends Error {}

/**
 * 양식 칸에 값을 넣고 모양을 새로 그린다.
 * @param {import("pdf-lib").PDFDocument} doc fontkit을 등록한 문서 (buildPdf가 등록한다)
 * @param {Record<string, string|boolean|string[]>} values 칸 이름 → 값
 * @param {{ font?: string, strict?: boolean }} options font: 한글 등을 그릴 앱 글꼴(기본 noto). strict면 하나라도 못 넣으면 FormError
 * @returns {Promise<{ filled: Array<{ name, type, value }>, problems: string[], xfaRemoved: boolean }>}
 */
const fillFields = async (doc, values, { font = "noto", strict = false } = {}) => {
  const filled = [];
  const problems = [];
  const entries = Object.entries(values || {});
  if (!entries.length) return { filled, problems, xfaRemoved: false };
  if (!hasForm(doc)) {
    const message = "이 PDF에는 양식 칸이 없어요.";
    if (strict) throw new FormError(message);
    return { filled, problems: [message], xfaRemoved: false };
  }
  const { form, restoreXfa, xfa } = takeForm(doc);
  const textFields = [];
  const otherFields = [];
  for (const [name, value] of entries) {
    const field = form.getFieldMaybe(name);
    if (!field) {
      const names = form.getFields().map((item) => item.getName());
      const near = names.filter((item) => item.toLowerCase().includes(String(name).toLowerCase()) || String(name).toLowerCase().includes(item.toLowerCase())).slice(0, 5);
      problems.push(`'${name}' 칸이 없어요.${near.length ? ` 비슷한 칸: ${near.join(", ")}` : ""}`);
      continue;
    }
    const type = typeOf(field);
    if (field.isReadOnly()) {
      problems.push(`'${name}'은(는) 읽기 전용 칸이라 바꾸지 않았어요.`);
      continue;
    }
    try {
      if (type === "text") {
        const text = Array.isArray(value) ? value.join("\n") : String(value ?? "");
        const max = field.getMaxLength();
        if (max && [...text].length > max) throw new FormError(`'${name}'은(는) ${max}글자까지만 들어가요 (${[...text].length}글자).`);
        field.setText(field.isMultiline() ? text.replace(/\r\n?/g, "\n") : text.replace(/\s*[\r\n]+\s*/g, " "));
        textFields.push(field);
        filled.push({ name, type, value: field.getText() ?? "" });
      } else if (type === "checkbox") {
        // 켜짐 이름(화면이 주는 값, 예: "F")이면 그 조각을 켠다
        if (typeof value === "string" && checkOnValues(field).includes(canonText(value)) && checkByOnValue(field, value)) {
          otherFields.push(field);
          filled.push({ name, type, value });
          continue;
        }
        const on = truthy(value);
        const onValues = [...new Set(checkOnValues(field))];
        if (on === null) {
          throw new FormError(
            onValues.length > 1
              ? `'${name}'에는 ${onValues.map((item) => `"${item}"`).join(", ")} 중 하나나 false를 주세요.`
              : `'${name}'은(는) 체크 칸이에요. true(체크) 또는 false를 주세요.`
          );
        }
        if (on) field.check();
        else field.uncheck();
        otherFields.push(field);
        filled.push({ name, type, value: on });
      } else if (type === "radio") {
        // 고를 것(/Opt 글 또는 켜짐 이름)이나 화면(pdf.js)이 주는 켜짐 이름("0", "1", "Oui"…)으로 고른다. 조각의 켜짐 이름을 바로 넣는다
        const options = radioOptions(field);
        const onNames = field.acroField.getOnValues();
        const onTexts = onNames.map(nameText);
        const wanted = value === null || value === false || value === "" ? null : String(value);
        if (wanted === null) field.clear();
        else {
          let index = options.findIndex((item) => item === wanted);
          if (index < 0) index = options.findIndex((item) => item.toLowerCase() === wanted.toLowerCase());
          if (index < 0) index = onTexts.indexOf(canonText(wanted));
          if (index < 0 || !onNames[index]) throw new FormError(`'${name}'에는 ${options.map((item) => `"${item}"`).join(", ")} 중 하나를 주세요.`);
          field.acroField.setValue(onNames[index]);
          filled.push({ name, type, value: options[index] ?? onTexts[index] });
          otherFields.push(field);
          continue;
        }
        otherFields.push(field);
        filled.push({ name, type, value: null });
      } else if (type === "dropdown" || type === "list") {
        const options = field.getOptions();
        const wanted = (Array.isArray(value) ? value : [value]).filter((item) => item !== null && item !== undefined && item !== "").map(String);
        const multiple = type === "list" ? field.isMultiselect() : false;
        if (wanted.length > 1 && !multiple) throw new FormError(`'${name}'에는 하나만 고를 수 있어요.`);
        const editable = type === "dropdown" && field.isEditable();
        const picked = wanted.map((item) => options.find((option) => option === item) || options.find((option) => option.toLowerCase() === item.toLowerCase()) || (editable ? item : null));
        if (picked.some((item) => item === null)) throw new FormError(`'${name}'에는 ${options.map((item) => `"${item}"`).join(", ")} 중에서 주세요.`);
        if (!picked.length) field.clear();
        else field.select(multiple ? picked : picked[0]);
        textFields.push(field);
        filled.push({ name, type, value: multiple ? field.getSelected() : field.getSelected()[0] ?? "" });
      } else {
        throw new FormError(`'${name}'은(는) ${TYPE_LABELS[type]} 칸이라 값을 넣을 수 없어요.`);
      }
    } catch (error) {
      problems.push(error instanceof FormError ? error.message : `'${name}'에 넣지 못했어요: ${error.message}`);
    }
  }
  if (strict && problems.length) throw new FormError(problems.join("\n"));

  // 모양 그리기: 한글 등이 든 값은 앱 글꼴(그 글자만 줄여서), 아니면 Helvetica
  // 목록(PDFOptionList)은 고른 것만이 아니라 모든 고를 것을 칸에 그린다
  const texts = textFields.flatMap((field) =>
    field instanceof PDFTextField ? [field.getText() ?? ""] : field instanceof PDFOptionList ? [...field.getSelected(), ...field.getOptions()] : field.getSelected()
  );
  const all = texts.join("");
  let drawFont = null;
  if (textFields.length) {
    if (needsAppFont(all)) {
      const key = faceKey(font, false);
      // 숫자·기호도 섞여 쓰이므로 값의 글자를 모두 담는다
      const unique = [...new Set(all.replace(/[\r\n\t]/g, ""))].join("");
      drawFont = await doc.embedFont(await subsetFace(key, unique), { subset: false, customName: pdfFontName(key, unique) });
    } else {
      drawFont = await doc.embedFont(StandardFonts.Helvetica);
    }
  }
  let drawn = false;
  for (const field of textFields) {
    try {
      // 여러 줄 칸의 글자 크기가 '자동'(0)이면 pdf-lib은 칸을 꽉 채우는 큰 글자로 그린다. 보통 서식처럼 12pt를 넘지 않게 정한다
      if (field instanceof PDFTextField && field.isMultiline()) {
        const auto = /(^|\s)0(\.0+)?\s+Tf/.test(safe(() => field.acroField.getDefaultAppearance(), "") || "");
        const widget = safe(() => field.acroField.getWidgets()[0], null);
        if (auto && widget) {
          const lines = Math.max(1, (field.getText() || "").split("\n").length);
          const height = widget.getRectangle().height;
          field.setFontSize(Math.round(Math.max(6, Math.min(12, (height - 4) / (lines * 1.2))) * 10) / 10);
        }
      }
      field.updateAppearances(drawFont);
      // 다른 프로그램이 칸을 다시 그릴 때도 같은 글꼴을 쓰게 칸의 글꼴 설정(DA)을 이 글꼴로 바꾸고 /DR에 넣는다
      const da = safe(() => field.acroField.getDefaultAppearance(), "") || "";
      if (/\/[^\s/]+\s+[\d.]+\s+Tf/.test(da)) field.acroField.setDefaultAppearance(da.replace(/\/[^\s/]+(\s+[\d.]+\s+Tf)/, `/${drawFont.name}$1`));
      drawn = true;
    } catch (error) {
      problems.push(`'${field.getName()}' 칸 모양을 그리지 못했어요: ${error.message}`);
    }
  }
  for (const field of otherFields) {
    try {
      if (field.needsAppearancesUpdate()) field.defaultUpdateAppearances();
    } catch {
      // 체크·하나 고르기는 PDF에 든 켜짐·꺼짐 모양을 그대로 쓴다
    }
  }
  const acroForm = form.acroForm.dict;
  if (drawn && drawFont) {
    // 글꼴을 양식 기본 자원(/DR)에 넣는다
    const dr = acroForm.lookup(PDFName.of("DR")) instanceof PDFDict ? acroForm.lookup(PDFName.of("DR")) : doc.context.obj({});
    acroForm.set(PDFName.of("DR"), dr);
    const fonts = dr.lookup(PDFName.of("Font")) instanceof PDFDict ? dr.lookup(PDFName.of("Font")) : doc.context.obj({});
    dr.set(PDFName.of("Font"), fonts);
    fonts.set(PDFName.of(drawFont.name), drawFont.ref);
  }
  // 칸 모양을 새로 그렸으니 보는 프로그램이 다시 그리지 않게 한다 (다시 그리면 한글이 다른 글꼴로 바뀔 수 있다)
  if (filled.length) acroForm.set(PDFName.of("NeedAppearances"), PDFBool.False);
  // XFA(동적 양식)가 함께 든 PDF는 Acrobat이 XFA 값을 먼저 보여 줘서 넣은 값이 안 보인다. 채운 칸이 있을 때만 뺀다
  const xfaRemoved = !!xfa && filled.length > 0;
  if (!xfaRemoved) restoreXfa();
  return { filled, problems, xfaRemoved };
};

module.exports = { FormError, TYPE_LABELS, fillFields, hasForm, readFields };
