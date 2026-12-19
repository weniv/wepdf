// PDF 양식(AcroForm) 칸 읽기·채우기 (desktop/pdf/forms.cjs), 저장(buildPdf forms), AI 연결(list_form_fields, fill_form)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { makeFormPdf } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const fontkit = require("@pdf-lib/fontkit");
const { readFields, fillFields, hasForm } = require("../desktop/pdf/forms.cjs");
const { buildPdf } = require("../desktop/pdf/buildPdf.cjs");
const { loadPdf, SAVE_OPTIONS } = require("../desktop/pdf/pdfLib.cjs");
const { createServer } = require("../desktop/mcp/server.cjs");

const annotationsOf = async (bytes, pageNumber = 2) => {
  const js = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const page = await js.getPage(pageNumber);
  const annotations = await page.getAnnotations();
  // 칸 모양이 실제로 그려지는지 (양식 칸을 그림으로 그리는 방식: 화면·인쇄가 쓰는 AnnotationMode.ENABLE)
  const ops = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.ENABLE });
  await js.loadingTask.destroy();
  return { annotations, ops: ops.fnArray.length };
};

test("양식 칸 읽기: 종류·값·고를 것·쪽·자리, 양식이 없는 PDF는 빈 목록 (양식을 새로 만들지 않는다)", async () => {
  const doc = await loadPdf(await makeFormPdf());
  const fields = readFields(doc);
  const byName = Object.fromEntries(fields.map((field) => [field.name, field]));
  assert.deepEqual(Object.keys(byName).sort(), ["agree", "city", "code", "fixed", "gender", "memo", "성명"].sort());
  assert.equal(byName["성명"].type, "text");
  assert.equal(byName["성명"].required, true);
  assert.equal(byName["성명"].widgets[0].page, 1);
  assert.equal(Math.round(byName["성명"].widgets[0].rect.y), 700);
  assert.equal(byName.memo.multiline, true);
  assert.equal(byName.code.maxLength, 4);
  assert.equal(byName.fixed.readOnly, true);
  assert.equal(byName.agree.value, false);
  assert.deepEqual(byName.gender.options, ["남", "여"]);
  assert.deepEqual(byName.city.options, ["서울", "제주"]);
  const plain = await PDFDocument.create();
  plain.addPage();
  assert.deepEqual(readFields(plain), []);
  assert.equal(hasForm(plain), false, "읽기만 해도 양식을 만들지 않는다");
});

test("양식 칸 채우기: 한글 값은 앱 글꼴로 모양을 그리고, 틀린 값은 까닭을 알린다", async () => {
  const doc = await loadPdf(await makeFormPdf());
  doc.registerFontkit(fontkit);
  const report = await fillFields(doc, { 성명: "홍길동", memo: "첫 줄\n둘째 줄", agree: "예", gender: "여", city: "제주", code: "12345", fixed: "X", 없는칸: "a" });
  assert.deepEqual(report.filled.map((item) => item.name).sort(), ["agree", "city", "gender", "memo", "성명"].sort());
  assert.ok(report.problems.some((problem) => /code.*4글자까지/.test(problem)), report.problems.join(" / "));
  assert.ok(report.problems.some((problem) => /fixed.*읽기 전용/.test(problem)));
  assert.ok(report.problems.some((problem) => /없는칸.*칸이 없어요/.test(problem)));
  const bytes = await doc.save({ ...SAVE_OPTIONS, useObjectStreams: false });
  const values = Object.fromEntries(readFields(await loadPdf(bytes)).map((field) => [field.name, field.value]));
  assert.equal(values["성명"], "홍길동");
  assert.equal(values.memo, "첫 줄\n둘째 줄");
  assert.equal(values.agree, true);
  assert.equal(values.gender, "여");
  assert.equal(values.city, "제주");
  assert.equal(values.fixed, "ABC");
  // 한글 글꼴(줄인 본고딕)이 PDF에 들어가고, 칸 모양이 그려진다
  assert.match(Buffer.from(bytes).toString("latin1"), /\+NotoSansKR-Regular/);
  const { annotations, ops } = await annotationsOf(bytes);
  assert.equal(annotations.find((item) => item.fieldName === "성명").fieldValue, "홍길동");
  assert.ok(ops > 50, `칸 모양 그리기 명령 ${ops}개`);
  // 고를 수 없는 값
  const again = await loadPdf(bytes);
  again.registerFontkit(fontkit);
  const wrong = await fillFields(again, { gender: "기타", agree: "글쎄" });
  assert.equal(wrong.filled.length, 0);
  assert.match(wrong.problems.join("\n"), /"남", "여" 중 하나/);
  assert.match(wrong.problems.join("\n"), /true\(체크\) 또는 false/);
});

test("하나 고르기 칸은 화면(pdf.js)이 주는 켜짐 이름(\"0\", \"1\")으로도 고른다 (/Opt가 있는 양식)", async () => {
  const doc = await loadPdf(await makeFormPdf());
  doc.registerFontkit(fontkit);
  const report = await fillFields(doc, { gender: "1" });
  assert.deepEqual(report.problems, []);
  assert.equal(readFields(await loadPdf(await doc.save(SAVE_OPTIONS))).find((field) => field.name === "gender").value, "여");
});

test("저장(buildPdf)에 양식 값을 넘기면 원본 양식에 채우고, 쪽 정리·글 상자와 함께 저장한다", async () => {
  const source = await makeFormPdf();
  let report = null;
  const bytes = await buildPdf({
    sources: new Map([["a", source]]),
    primary: "a",
    pages: [{ src: "a", index: 1, rotate: 0, view: [0, 0, 595, 842], items: [] }],
    forms: { 성명: "김위니", agree: true },
    onForms: (value) => {
      report = value;
    },
  });
  assert.equal(report.filled.length, 2);
  const saved = await loadPdf(bytes);
  assert.equal(saved.getPageCount(), 1, "첫 쪽을 지워도 둘째 쪽의 칸은 그대로");
  const values = Object.fromEntries(readFields(saved).map((field) => [field.name, field.value]));
  assert.equal(values["성명"], "김위니");
  assert.equal(values.agree, true);
  assert.equal(readFields(saved).find((field) => field.name === "성명").widgets[0].page, 0);
});

test("MCP: list_form_fields·fill_form (양식이 없는 PDF는 글 상자로 채우라고 안내)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-form-"));
  try {
    const userDataDir = path.join(root, "user");
    const pdfs = path.join(root, "pdfs");
    fs.mkdirSync(userDataDir);
    fs.mkdirSync(pdfs);
    fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [pdfs] }));
    fs.writeFileSync(path.join(pdfs, "신청서.pdf"), await makeFormPdf());
    const plain = await PDFDocument.create();
    plain.addPage();
    fs.writeFileSync(path.join(pdfs, "그냥.pdf"), await plain.save());
    const messages = [];
    const server = createServer({ userDataDir, write: (message) => messages.push(message), bridge: { current: async () => null } });
    let id = 0;
    const call = async (name, args) => {
      id += 1;
      await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      const result = messages.find((message) => message.id === id).result;
      return { text: result.content[0].text, error: !!result.isError };
    };
    const list = await call("list_form_fields", { path: "신청서.pdf" });
    assert.equal(list.error, false, list.text);
    assert.match(list.text, /\[글\] 성명 = "" \(2쪽 \[x=99\.5 y=117\.5 w=201 h=25\]\) 꼭 채울 칸/);
    assert.match(list.text, /\[하나 고르기\] gender = \(고르지 않음\).*고를 것: "남", "여"/);
    assert.match(list.text, /\[체크\] agree = 체크 안 됨/);
    assert.match(list.text, /fixed = "ABC".*읽기 전용/);
    assert.match((await call("pdf_info", { path: "신청서.pdf" })).text, /양식 칸: 7개/);
    const none = await call("list_form_fields", { path: "그냥.pdf" });
    assert.match(none.text, /양식 칸\(AcroForm\)이 없어요[\s\S]*add_text/);
    // 칸 이름이 틀리면 저장하지 않는다
    const wrong = await call("fill_form", { path: "신청서.pdf", values: { 이름: "홍길동" } });
    assert.equal(wrong.error, true);
    assert.match(wrong.text, /없는 칸: 이름[\s\S]*있는 칸: .*성명/);
    assert.deepEqual(fs.readdirSync(pdfs).sort(), ["그냥.pdf", "신청서.pdf"]);
    const filled = await call("fill_form", { path: "신청서.pdf", values: { 성명: "홍길동", gender: "남", agree: true, code: "123456" } });
    assert.equal(filled.error, false, filled.text);
    assert.match(filled.text, /채운 칸 3개/);
    assert.match(filled.text, /못 채운 것:[\s\S]*code/);
    const target = /저장했어요[^:]*: (.+\.pdf)/.exec(filled.text)[1];
    assert.match(path.basename(target), /신청서 \(AI 수정\)\.pdf/);
    const after = await call("list_form_fields", { path: target });
    assert.match(after.text, /성명 = "홍길동"/);
    assert.match(after.text, /gender = "남"/);
    assert.match(after.text, /agree = 체크됨/);
    // read_pdf_text에도 양식 값이 나온다 (쪽 글자에는 없다)
    const read = await call("read_pdf_text", { path: target, pages: "2" });
    assert.match(read.text, /\[양식 칸\] 성명 = "홍길동"/);
    assert.match(read.text, /\[양식 칸\] agree = 체크됨/);
    assert.equal(fs.readFileSync(path.join(pdfs, "신청서.pdf")).length > 0, true);
    assert.match((await call("list_form_fields", { path: "신청서.pdf" })).text, /성명 = ""/, "원본은 그대로");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("한 이름에 켜짐 이름이 다른 체크 칸(성별 M·F): 고른 조각을 켜고, 목록 칸은 모든 고를 것을 그릴 글꼴을 넣는다", async () => {
  const { PDFName } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const form = doc.getForm();
  const gender = form.createCheckBox("성별");
  gender.addToPage(page, { x: 50, y: 200, width: 14, height: 14 });
  gender.addToPage(page, { x: 100, y: 200, width: 14, height: 14 });
  // 두 번째 조각의 켜짐 이름을 F로 (한글 서식에 흔한 모양)
  const [m, f] = gender.acroField.getWidgets();
  const renameOn = (widget, name) => {
    const normal = widget.getAppearances().normal;
    const on = widget.getOnValue();
    normal.set(PDFName.of(name), normal.get(on));
    normal.delete(on);
  };
  renameOn(m, "M");
  renameOn(f, "F");
  const region = form.createOptionList("지역");
  // addToPage가 바로 칸 모양을 그리므로 한글 고를 것은 그 뒤에 넣는다
  region.addToPage(page, { x: 50, y: 100, width: 120, height: 60 });
  region.addOptions(["Seoul", "부산"]);
  // 견본을 만들 때는 pdf-lib 기본 글꼴(Helvetica)로 한글 칸 모양을 그리지 못하므로 그리지 않는다
  const bytes = await doc.save({ updateFieldAppearances: false });
  const read = readFields(await loadPdf(bytes));
  assert.deepEqual(read.find((field) => field.name === "성별").options, ["M", "F"]);
  const filled = await loadPdf(bytes);
  filled.registerFontkit(fontkit);
  const report = await fillFields(filled, { 성별: "F", 지역: "Seoul" });
  assert.deepEqual(report.problems, [], report.problems.join(" / "));
  const saved = await loadPdf(await filled.save(SAVE_OPTIONS));
  const box = readFields(saved).find((field) => field.name === "성별");
  assert.equal(box.value, "F", "두 번째 조각(F)이 켜진다");
  const widgets = saved.getForm().getCheckBox("성별").acroField.getWidgets();
  assert.deepEqual(widgets.map((widget) => widget.getAppearanceState()?.decodeText()), ["Off", "F"]);
});

test("독립 검토 뒤: fill_form 글꼴이 쓰이고, 칸 글꼴을 /DR·DA에 넣고 NeedAppearances를 끈다", async () => {
  const source = await makeFormPdf();
  const bytes = await buildPdf({ sources: new Map([["a", source]]), primary: "a", pages: [{ src: "a", index: 1, rotate: 0, view: [0, 0, 595, 842], items: [] }], forms: { 성명: "홍길동" }, formFont: "maru" });
  const doc = await loadPdf(bytes);
  const { PDFName, PDFDict } = await import("pdf-lib");
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  assert.equal(String(acro.get(PDFName.of("NeedAppearances"))), "false");
  const fonts = acro.lookup(PDFName.of("DR")).lookup(PDFName.of("Font"));
  assert.ok(fonts instanceof PDFDict);
  const names = fonts.keys().map((key) => key.decodeText());
  const da = doc.getForm().getTextField("성명").acroField.getDefaultAppearance();
  const daFont = /\/([^\s/]+)\s+[\d.]+\s+Tf/.exec(da)[1];
  assert.ok(names.includes(daFont), `${da} / ${names.join(",")}`);
  const baseFont = doc.context.lookup(fonts.get(PDFName.of(daFont))).lookup(PDFName.of("BaseFont")).decodeText();
  assert.match(baseFont, /MaruBuri/, "고른 글꼴(maru)로 그린다");
});

test("독립 검토 뒤: XFA는 채운 칸이 있을 때만 빼고 그렇게 알린다, 읽기만 하면 그대로 둔다", async () => {
  const { PDFName } = await import("pdf-lib");
  const doc = await loadPdf(await makeFormPdf());
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  acro.set(PDFName.of("XFA"), doc.context.obj([]));
  const withXfa = await doc.save(SAVE_OPTIONS);
  const hasXfa = async (bytes) => !!(await loadPdf(bytes)).catalog.lookup(PDFName.of("AcroForm")).get(PDFName.of("XFA"));
  const reading = await loadPdf(withXfa);
  readFields(reading);
  assert.ok(reading.catalog.lookup(PDFName.of("AcroForm")).get(PDFName.of("XFA")), "읽기만 하면 XFA를 지우지 않는다");
  const none = await loadPdf(withXfa);
  none.registerFontkit(fontkit);
  const failed = await fillFields(none, { 없는칸: "x" });
  assert.equal(failed.xfaRemoved, false);
  assert.ok(await hasXfa(await none.save(SAVE_OPTIONS)), "못 채웠으면 XFA는 그대로");
  const filled = await loadPdf(withXfa);
  filled.registerFontkit(fontkit);
  const report = await fillFields(filled, { code: "12" });
  assert.equal(report.xfaRemoved, true);
  assert.ok(!(await hasXfa(await filled.save(SAVE_OPTIONS))));
});

test("독립 검토 뒤: 켜짐 이름이 소문자 #xx로 적힌 체크·하나 고르기 칸도 고른다", async () => {
  const { PDFName } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const form = doc.getForm();
  const answer = form.createRadioGroup("answer");
  answer.addOptionToPage("Oui", page, { x: 50, y: 200, width: 14, height: 14 });
  answer.addOptionToPage("Non", page, { x: 100, y: 200, width: 14, height: 14 });
  const agree = form.createCheckBox("동의");
  agree.addToPage(page, { x: 50, y: 150, width: 14, height: 14 });
  // 켜짐 이름을 é가 든 이름으로 바꾸고 파일에서는 소문자 #e9로 적는다
  const [w] = agree.acroField.getWidgets();
  const normal = w.getAppearances().normal;
  const on = w.getOnValue();
  normal.set(PDFName.of("Ouié"), normal.get(on));
  normal.delete(on);
  let bytes = Buffer.from(await doc.save({ useObjectStreams: false }));
  bytes = Buffer.from(bytes.toString("latin1").replace(/#E9/g, "#e9"), "latin1");
  assert.ok(bytes.toString("latin1").includes("Oui#e9"));
  const filledDoc = await loadPdf(new Uint8Array(bytes));
  filledDoc.registerFontkit(fontkit);
  const report = await fillFields(filledDoc, { 동의: "Ouié", answer: "Non" });
  assert.deepEqual(report.problems, [], report.problems.join(" / "));
  const values = Object.fromEntries(readFields(await loadPdf(await filledDoc.save(SAVE_OPTIONS))).map((field) => [field.name, field.value]));
  assert.equal(values["동의"], true);
  assert.equal(values.answer, "Non");
});

test("여러 쪽에 걸친 하나 고르기 칸에서 일부 쪽만 남겨도 고른 값을 맞게 읽고 쓴다 (/Opt와 조각 짝 맞춤)", async () => {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([300, 300]), doc.addPage([300, 300]), doc.addPage([300, 300])];
  const group = doc.getForm().createRadioGroup("pick");
  ["yes", "no", "maybe"].forEach((option, index) => group.addOptionToPage(option, pages[index], { x: 50, y: 200, width: 14, height: 14 }));
  group.select("no");
  const source = new Uint8Array(await doc.save());
  const keep = (indexes) => buildPdf({ sources: new Map([["a", source]]), primary: "a", pages: indexes.map((index) => ({ src: "a", index, rotate: 0, view: [0, 0, 300, 300] })) });
  // 쪽 1·3(yes·maybe)을 지우고 no만 남김
  const only = await loadPdf(await keep([1]));
  const field = readFields(only).find((entry) => entry.name === "pick");
  assert.deepEqual(field.options, ["no"]);
  assert.equal(field.value, "no");
  // 고르지 않은 쪽을 지우고 no가 있는 쪽은 남겨도 같다 (쪽 2·3 남김)
  const tail = readFields(await loadPdf(await keep([1, 2]))).find((entry) => entry.name === "pick");
  assert.deepEqual(tail.options, ["no", "maybe"]);
  assert.equal(tail.value, "no");
  // fill_form으로 남은 것을 고를 수 있다
  const target = await loadPdf(await keep([1, 2]));
  const result = fillFields(target, { pick: "maybe" });
  assert.deepEqual(result.problems || [], []);
  assert.equal(readFields(target).find((entry) => entry.name === "pick").value, "maybe");
});

test("3차: 일부 쪽만 남긴 하나 고르기 칸은 켜짐 상태 이름과 /V를 0부터 다시 매겨 /Opt와 맞는다", async () => {
  const { PDFName, PDFArray, PDFDict } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([300, 300]), doc.addPage([300, 300]), doc.addPage([300, 300])];
  const group = doc.getForm().createRadioGroup("pick");
  ["yes", "no", "maybe"].forEach((option, index) => group.addOptionToPage(option, pages[index], { x: 50, y: 200, width: 14, height: 14 }));
  group.select("no");
  const source = new Uint8Array(await doc.save());
  const out = await loadPdf(await buildPdf({ sources: new Map([["a", source]]), primary: "a", pages: [1, 2].map((index) => ({ src: "a", index, rotate: 0, view: [0, 0, 300, 300] })) }));
  const fieldDict = out.getForm().getRadioGroup("pick").acroField.dict;
  const opt = out.context.lookup(fieldDict.get(PDFName.of("Opt")));
  assert.equal(opt.size(), 2);
  const kids = out.context.lookup(fieldDict.get(PDFName.of("Kids"))).asArray().map((ref) => out.context.lookup(ref));
  const states = kids.map((kid) => {
    const normal = out.context.lookup(out.context.lookup(kid.get(PDFName.of("AP"))).get(PDFName.of("N")));
    return normal.keys().map((key) => key.decodeText()).filter((key) => key !== "Off");
  });
  assert.deepEqual(states, [["0"], ["1"]]);
  assert.equal(fieldDict.get(PDFName.of("V")).decodeText(), "0");
  assert.equal(kids[0].get(PDFName.of("AS")).decodeText(), "0");
  assert.equal(kids[1].get(PDFName.of("AS")).decodeText(), "Off");
});
