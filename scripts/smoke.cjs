require("./smoke-errors.cjs");
// Electron 안에서 도는 점검 (scripts/smoke.mjs가 띄운다). 창은 화면에 띄우지 않는다.
const { app, BrowserWindow, Menu, clipboard, dialog, nativeImage, webContents } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = process.env.WEPDF_SMOKE_ROOT;
const appDir = process.env.WEPDF_SMOKE_APP;
if (!root || !appDir) throw new Error("Run npm run smoke.");
const userData = path.join(root, "user-data");
const docs = path.join(root, "docs");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(docs, { recursive: true });
const file = path.join(docs, "점검.pdf");
process.env.WEPDF_USER_DATA = userData;
process.env.WEPDF_SMOKE = "1";
process.env.CODEX_HOME = path.join(root, "codex");
app.setPath("userData", userData);
app.setAppPath(appDir);
BrowserWindow.prototype.show = function () {};

const failures = [];
app.on("web-contents-created", (_event, contents) => {
  contents.on("console-message", (event) => {
    if (event.level === "error") failures.push(event.message);
  });
  contents.on("render-process-gone", (_event, details) => failures.push(JSON.stringify(details)));
});
dialog.showMessageBox = async (_win, options) => {
  const value = options || _win;
  if (value.type === "error") throw new Error(`${value.message} ${value.detail || ""}`);
  return { response: 0 };
};

const { buildPdf } = require(path.join(appDir, "desktop/pdf/buildPdf.cjs"));
const { restoreEdits } = require(path.join(appDir, "desktop/pdf/restoreEdits.cjs"));

const waitFor = async (fn, label) => {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Smoke test timed out: ${label}`);
};
const clickMenu = (...labels) => {
  let items = Menu.getApplicationMenu().items;
  let item;
  for (const label of labels) {
    item = items.find((candidate) => candidate.label === label);
    items = item?.submenu?.items || [];
  }
  item.click(item, null, {});
};

// 앱 주소(wenote-pdf://)는 앱이 준비되기 전에 등록해야 하므로 메인 프로세스를 먼저 불러온다
require(path.join(appDir, "desktop/main/main.cjs"));

(async () => {
  // 시험 PDF: 한글 글 상자가 든 A4 두 쪽 (앱의 저장 엔진으로 만든다)
  const text = (y, value) => ({ id: `t${y}`, type: "text", text: value, font: "noto", size: 14, color: "#000000", cx: 200, cy: y, nw: 300, nh: 20, rot: 0, lines: [{ text: value, x: 0, y: 15 }] });
  const pdf = await buildPdf({
    sources: new Map(),
    primary: null,
    pages: [
      { src: null, rotate: 0, view: [0, 0, 595, 842], items: [text(100, "점검 문서 첫 쪽")] },
      { src: null, rotate: 0, view: [0, 0, 595, 842], items: [text(100, "둘째 쪽")] },
    ],
    keepEditable: false,
  });
  fs.writeFileSync(file, pdf);
  await app.whenReady();

  try {
    // 빈 탭(시작 화면)에서 연다
    const start = await waitFor(async () => {
      const contents = webContents.getAllWebContents().find((item) => /index.html/.test(item.getURL()));
      return contents && (await contents.executeJavaScript("!!document.querySelector('.start')")) ? contents : null;
    }, "시작 화면");
    await start.executeJavaScript(`window.wenotePdf.openPaths([${JSON.stringify(file)}])`);
    const doc = await waitFor(async () => {
      const contents = webContents.getAllWebContents().find((item) => /index\.html/.test(item.getURL()));
      return contents && (await contents.executeJavaScript("document.querySelectorAll('.page canvas').length === 2")) ? contents : null;
    }, "PDF 열기");
    const run = (js) => doc.executeJavaScript(js);
    // 숨긴 창은 쪽을 그리지 않으므로, pdf.js 작업자가 도는지는 찾기(글자 읽기)로 본다
    clickMenu("편집", "찾기…");
    await waitFor(() => run("!!document.querySelector('.find-bar input')"), "찾기 막대");
    await run(`(() => { const input = document.querySelector('.find-bar input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '둘째'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await waitFor(() => run("document.querySelector('.find-count')?.innerText === '1 / 1'"), "찾기 결과");
    await run("document.querySelector('.find-bar input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    const fonts = await run(`[...document.fonts].map((face) => face.family.replace(/"/g, '') + ':' + face.weight + ':' + face.status)`);
    for (const family of ["WPDF Noto Sans KR", "WPDF MaruBuri", "WPDF NanumBarunGothic", "WPDF NanumSquareNeo", "WPDF NanumMyeongjo", "WPDF Paperlogy", "WPDF NanumPen", "WPDF D2Coding", "Pretendard"]) {
      assert.ok(fonts.some((face) => face.startsWith(`${family}:`) && face.endsWith(":loaded")), `${family} ${fonts.join(", ")}`);
    }
    // 글 상자: 글 상자 도구로 쪽을 누르고 글을 친다
    await run(`document.querySelector('.tool-button[title^="글 상자"]').click()`);
    const point = (x, y) => `(() => { const o = document.querySelector('.overlay'); const r = o.getBoundingClientRect(); const init = { bubbles: true, button: 0, pointerId: 7, clientX: r.left + ${x}, clientY: r.top + ${y} }; o.dispatchEvent(new PointerEvent('pointerdown', init)); o.dispatchEvent(new PointerEvent('pointerup', init)); })()`;
    await run(point(120, 300));
    await waitFor(() => run("document.activeElement?.classList.contains('item-text-editor')"), "글 상자 고치기");
    await run(`document.execCommand('insertText', false, ${JSON.stringify("점검으로 넣은 글")})`);
    await run("document.activeElement.blur()");
    // 도장: 도장 목록의 견본 도장을 찍는다
    await run(`document.querySelector('.tool-button[title^="그림"]').click()`);
    await waitFor(() => run("!!document.querySelector('.stamp')"), "도장 목록");
    await run("document.querySelector('.stamp').click()");
    await waitFor(() => run("!!document.querySelector('.overlay.has-image')"), "도장 고름");
    await run(point(300, 400));
    await waitFor(() => run("document.querySelectorAll('.viewer .item').length === 2"), "덧붙인 것 2개");
    // 원래 글자 고치기: "점검 문서 첫 쪽" 줄(x 50pt부터, 가운데 y 100pt)을 누르면 그 글을 지우고 같은 자리에서 고친다
    await run(`document.querySelector('.tool-button[title^="글자 고치기"]').click()`);
    const pt = (x, y) => `(() => { const o = document.querySelector('.overlay'); const r = o.getBoundingClientRect(); const s = r.width / 595; const init = { bubbles: true, button: 0, pointerId: 9, clientX: r.left + ${x} * s, clientY: r.top + ${y} * s }; o.dispatchEvent(new PointerEvent('pointerdown', init)); o.dispatchEvent(new PointerEvent('pointerup', init)); })()`;
    await run(pt(90, 100));
    await waitFor(() => run("document.activeElement?.value === '점검 문서 첫 쪽'"), "원래 글자 고치기");
    await run(`document.execCommand('selectAll'); document.execCommand('insertText', false, ${JSON.stringify("고친 첫 쪽")})`);
    await run("document.activeElement.blur()");
    // 쪽 돌리기와 저장
    clickMenu("쪽", "오른쪽으로 돌리기");
    clickMenu("파일", "저장");
    await waitFor(() => run("document.querySelector('.status-state')?.innerText === '저장됨'"), "저장");
    const restored = await restoreEdits(new Uint8Array(fs.readFileSync(file)));
    assert.ok(restored, "저장한 PDF에서 덧붙인 것을 되살린다");
    const items = restored.pages.flatMap((page) => page.items);
    assert.ok(items.some((item) => item.type === "text" && item.text === "점검으로 넣은 글"));
    assert.ok(items.some((item) => item.type === "image"));
    assert.equal(Object.keys(restored.images).length, 1);
    assert.ok(items.some((item) => item.type === "text" && item.text === "고친 첫 쪽"));
    assert.equal(restored.pages[0].erase.length, 1, "원래 글자를 지운 자리");
    const firstPage = await (await import("pdfjs-dist/legacy/build/pdf.mjs")).getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise;
    const words = (await (await firstPage.getPage(1)).getTextContent()).items.map((entry) => entry.str).join("|");
    assert.ok(!words.includes("점검 문서 첫 쪽") && words.includes("고친 첫 쪽"), words);
    // 암호 걸린 PDF: 새 탭에서 여는 중에 암호를 묻고, 맞는 암호를 넣으면 풀어서 연다 (고치고 저장할 수 있다)
    const locked = path.join(docs, "암호.pdf");
    fs.copyFileSync(path.join(__dirname, "../tests/fixtures/locked-1234.pdf"), locked);
    await run(`window.wenotePdf.openPaths([${JSON.stringify(locked)}])`);
    const lockedDoc = await waitFor(async () => {
      const list = webContents.getAllWebContents().filter((item) => item !== doc && /index\.html/.test(item.getURL()));
      for (const contents of list) if (await contents.executeJavaScript("!!document.querySelector('input[aria-label=\"암호\"]')")) return contents;
      return null;
    }, "암호 묻기");
    await lockedDoc.executeJavaScript(`(() => { const input = document.querySelector('input[aria-label="암호"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '1234'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await lockedDoc.executeJavaScript("document.querySelector('.dialog .button.primary').click()");
    await waitFor(() => lockedDoc.executeJavaScript("document.querySelectorAll('.page canvas').length === 2 && !document.querySelector('.status-flag') && !document.querySelector('.tool-button[title^=\"저장\"]')?.disabled"), "암호 PDF 열기");
    // 여는 암호로 연 PDF: 고쳐도 자동 보관하지 않고(평문이 recovery/에 남지 않게), 저장하면 같은 암호로 다시 잠근다
    clickMenu("쪽", "오른쪽으로 돌리기");
    await new Promise((resolve) => setTimeout(resolve, 7000));
    const recoveryNames = fs.existsSync(path.join(userData, "recovery")) ? fs.readdirSync(path.join(userData, "recovery")) : [];
    assert.ok(!recoveryNames.some((name) => name.endsWith(".json") && JSON.parse(fs.readFileSync(path.join(userData, "recovery", name), "utf8")).name === "암호.pdf"), "암호 PDF는 자동 보관하지 않는다");
    const relocked = path.join(docs, "암호 (고침).pdf");
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: relocked });
    clickMenu("파일", "저장");
    await waitFor(async () => fs.existsSync(relocked), "암호 PDF 저장");
    const { decryptPdf: relockCheck } = require(path.join(appDir, "desktop/pdf/decrypt.cjs"));
    await assert.rejects(relockCheck(new Uint8Array(fs.readFileSync(relocked)), { password: "" }), (error) => error.code === "PDF_PASSWORD", "같은 암호로 다시 잠근다");
    assert.ok((await relockCheck(new Uint8Array(fs.readFileSync(relocked)), { password: "1234" })).bytes.length > 0);
    // 편집 제한(보안 설정)만 걸린 PDF: 암호를 묻지 않고 풀어서 열고, 처음 저장할 때 다른 이름으로 저장을 묻는다
    const restrictedFile = path.join(docs, "편집 제한.pdf");
    const unlockedFile = path.join(docs, "편집 제한 (풀림).pdf");
    fs.copyFileSync(path.join(__dirname, "../tests/fixtures/encrypted/aes-256.pdf"), restrictedFile);
    const originalRestricted = fs.readFileSync(restrictedFile);
    let askedSaveAs = 0;
    dialog.showSaveDialog = async () => {
      askedSaveAs += 1;
      return { canceled: false, filePath: unlockedFile };
    };
    await run(`window.wenotePdf.openPaths([${JSON.stringify(restrictedFile)}])`);
    const restrictedDoc = await waitFor(async () => {
      const list = webContents.getAllWebContents().filter((item) => item !== doc && item !== lockedDoc && /index\.html/.test(item.getURL()));
      for (const contents of list) if (await contents.executeJavaScript("document.querySelectorAll('.page canvas').length === 2 && !document.querySelector('.status-flag')")) return contents;
      return null;
    }, "편집 제한 PDF 열기");
    clickMenu("쪽", "오른쪽으로 돌리기");
    await waitFor(() => restrictedDoc.executeJavaScript("Boolean(document.querySelector('.status-state.is-dirty'))"), "편집 제한 PDF 변경 반영");
    clickMenu("파일", "저장");
    await waitFor(async () => fs.existsSync(unlockedFile), "편집 제한 PDF 새 파일 저장");
    await waitFor(() => restrictedDoc.executeJavaScript("document.querySelector('.status-state')?.innerText === '저장됨'"), "편집 제한 PDF 저장");
    assert.equal(askedSaveAs, 1, "처음 저장은 다른 이름으로");
    assert.deepEqual(fs.readFileSync(restrictedFile), originalRestricted, "원본은 그대로");
    const unlockedBytes = fs.readFileSync(unlockedFile);
    assert.ok(!/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(unlockedBytes.toString("latin1")), "저장한 PDF에는 보안 설정이 없다");
    // 전자서명이 있는 PDF: 열 때 알리고, 저장할 때 한 번 더 알린 뒤 다른 이름으로 저장을 묻는다
    const { makeSignedPdf } = await import(require("node:url").pathToFileURL(path.join(__dirname, "../tests/helpers.mjs")).href);
    const signedFile = path.join(docs, "서명.pdf");
    fs.writeFileSync(signedFile, await makeSignedPdf());
    const signedCopy = path.join(docs, "서명 (고침).pdf");
    dialog.showSaveDialog = async () => {
      askedSaveAs += 1;
      return { canceled: false, filePath: signedCopy };
    };
    await run(`window.wenotePdf.openPaths([${JSON.stringify(signedFile)}])`);
    const signedDoc = await waitFor(async () => {
      const list = webContents.getAllWebContents().filter((item) => ![doc, lockedDoc, restrictedDoc].includes(item) && /index\.html/.test(item.getURL()));
      for (const contents of list) if (await contents.executeJavaScript("document.querySelectorAll('.page canvas').length === 1")) return contents;
      return null;
    }, "전자서명 PDF 열기");
    await waitFor(() => signedDoc.executeJavaScript("[...document.querySelectorAll('.toast')].some((t) => t.innerText.includes('전자서명이 있어요'))"), "전자서명 알림");
    clickMenu("쪽", "오른쪽으로 돌리기");
    await waitFor(() => signedDoc.executeJavaScript("Boolean(document.querySelector('.status-state.is-dirty'))"), "전자서명 PDF 변경 반영");
    clickMenu("파일", "저장");
    await waitFor(async () => fs.existsSync(signedCopy), "전자서명 PDF 새 파일 저장");
    await waitFor(() => signedDoc.executeJavaScript("document.querySelector('.status-state')?.innerText === '저장됨'"), "전자서명 PDF 저장");
    assert.equal(askedSaveAs, 2, "서명 PDF도 처음 저장은 다른 이름으로");
    assert.ok(fs.existsSync(signedCopy));
    // PDF 글자 고르기·복사: 고르기 도구로 둘째 쪽의 "둘째 쪽" 글을 끌어 감싸고 복사한다
    await run(`document.querySelector('.tool-button[title^="고르기"]').click()`);
    const drag = (pageNumber, from, to) =>
      `(() => { const o = document.querySelector('.page[data-page-number="${pageNumber}"] .overlay'); const r = o.getBoundingClientRect(); const s = r.width / 595; const at = ([x, y]) => ({ bubbles: true, button: 0, pointerId: 13, clientX: r.left + x * s, clientY: r.top + y * s });` +
      ` o.dispatchEvent(new PointerEvent('pointerdown', at(${JSON.stringify(from)}))); o.dispatchEvent(new PointerEvent('pointermove', at(${JSON.stringify([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2])}))); o.dispatchEvent(new PointerEvent('pointermove', at(${JSON.stringify(to)}))); o.dispatchEvent(new PointerEvent('pointerup', at(${JSON.stringify(to)}))); })()`;
    await run(drag(2, [30, 80], [400, 125]));
    await waitFor(() => run("document.querySelectorAll('.page[data-page-number=\"2\"] .text-pick').length === 1"), "글자 고르기");
    // 숨긴 창에서는 복사 명령이 오지 않아, 복사 이벤트를 직접 보내 앱이 넣은 글을 본다
    const copied = await run("(() => { const data = new DataTransfer(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true })); return data.getData('text/plain'); })()");
    assert.equal(copied, "둘째 쪽");
    // 메모(PDF 주석): 그림 없는 노트도 작은 표시로 보이고, 누르면 내용을 알린다
    const { PDFDocument: LibDocument, PDFName, PDFHexString } = require("pdf-lib");
    const noted = await LibDocument.load(fs.readFileSync(file));
    const noteRef = noted.context.register(noted.context.obj({ Type: "Annot", Subtype: "Text", Rect: [100, 600, 120, 620], Contents: PDFHexString.fromText("날짜를 확인해 주세요"), T: PDFHexString.fromText("김위니") }));
    noted.getPage(1).node.set(PDFName.of("Annots"), noted.context.obj([noteRef]));
    const notedFile = path.join(docs, "메모.pdf");
    fs.writeFileSync(notedFile, await noted.save());
    const beforeNote = new Set(webContents.getAllWebContents());
    await run(`window.wenotePdf.openPaths([${JSON.stringify(notedFile)}])`);
    const noteTab = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents().filter((item) => !beforeNote.has(item) && /index\.html/.test(item.getURL()))) {
        if (await contents.executeJavaScript("!!document.querySelector('.pdf-note.is-icon')")) return contents;
      }
      return null;
    }, "메모 표시");
    assert.match(await noteTab.executeJavaScript("document.querySelector('.pdf-note').title"), /김위니[\s\S]*날짜를 확인해 주세요/);
    await noteTab.executeJavaScript("(() => { const el = document.querySelector('.pdf-note'); const r = el.getBoundingClientRect(); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 15, clientX: r.left + 2, clientY: r.top + 2 })); })()");
    await waitFor(() => noteTab.executeJavaScript("[...document.querySelectorAll('.toast')].some((t) => t.innerText.includes('날짜를 확인해 주세요'))"), "메모 내용 알림");
    // 암호 걸어 저장: 암호를 두 번 넣고 새 파일로. 같은 탭에서 다시 저장해도 같은 암호로 잠근다
    const lockedCopy = path.join(docs, "잠근 사본.pdf");
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: lockedCopy });
    const plainMenu = () => Menu.getApplicationMenu().getMenuItemById("saveDecrypted");
    assert.equal(plainMenu().label, "암호 빼고 저장…");
    assert.equal(plainMenu().enabled, false, "암호가 없는 탭에서는 '암호 빼고 저장'이 흐리다");
    clickMenu("파일", "암호 걸어 저장…");
    const lockTab = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents().filter((item) => /index\.html/.test(item.getURL()))) {
        if (await contents.executeJavaScript("!!document.querySelector('input[aria-label=\"암호 다시\"]')")) return contents;
      }
      return null;
    }, "암호 걸기 창");
    await lockTab.executeJavaScript(`(() => { const set = (label, value) => { const input = document.querySelector('input[aria-label="' + label + '"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); }; set('암호', '잠금1234'); set('암호 다시', '잠금1234'); [...document.querySelectorAll('.dialog .button.primary')].pop().click(); })()`);
    await waitFor(async () => fs.existsSync(lockedCopy), "암호 걸어 저장");
    const { decryptPdf: unlockPdf, encryptPdf: _unused } = require(path.join(appDir, "desktop/pdf/decrypt.cjs"));
    await assert.rejects(unlockPdf(new Uint8Array(fs.readFileSync(lockedCopy)), { password: "" }), (error) => error.code === "PDF_PASSWORD");
    assert.ok((await unlockPdf(new Uint8Array(fs.readFileSync(lockedCopy)), { password: "잠금1234" })).bytes.length > 0);
    clickMenu("쪽", "오른쪽으로 돌리기");
    const lockedBefore = fs.statSync(lockedCopy).mtimeMs;
    clickMenu("파일", "저장");
    await waitFor(async () => fs.statSync(lockedCopy).mtimeMs !== lockedBefore, "잠근 파일 다시 저장");
    await assert.rejects(unlockPdf(new Uint8Array(fs.readFileSync(lockedCopy)), { password: "" }), (error) => error.code === "PDF_PASSWORD", "다시 저장해도 잠겨 있다");
    // 암호 빼고 저장: 암호가 있는 탭에서만 켜지고, 묻는 창(기본 단추 취소) → 저장 창(기본 이름 '… (암호 없음).pdf') → 그 파일만 암호 없이
    assert.equal(plainMenu().enabled, true, "암호를 건 탭에서는 '암호 빼고 저장'이 켜진다");
    const plainCopy = path.join(docs, "잠근 사본 (암호 없음).pdf");
    const plainAsks = [];
    let plainAnswer = lockedCopy;
    dialog.showSaveDialog = async (_win, options) => {
      plainAsks.push(options);
      return { canceled: false, filePath: plainAnswer };
    };
    const openPlainConfirm = async () => {
      clickMenu("파일", "암호 빼고 저장…");
      await waitFor(() => lockTab.executeJavaScript("document.querySelector('.dialog[aria-label=\"암호 빼고 저장\"]')?.innerText.includes('누구나 열 수 있어요') || null"), "암호 빼고 저장 묻는 창");
    };
    await openPlainConfirm();
    // 기본 단추는 취소 (창이 뜬 뒤 초점을 옮기므로 기다린다)
    await waitFor(() => lockTab.executeJavaScript("(document.activeElement?.matches?.('.dialog button') && document.activeElement.innerText === '취소') || null"), "기본 단추는 취소");
    await lockTab.executeJavaScript("document.activeElement.click()");
    await waitFor(() => lockTab.executeJavaScript("!document.querySelector('.dialog')"), "취소로 닫기");
    assert.equal(plainAsks.length, 0, "취소하면 저장 창을 띄우지 않는다");
    const clickPlainSave = () => lockTab.executeJavaScript("[...document.querySelectorAll('.dialog .button')].find((b) => b.innerText.includes('암호 빼고 저장할 곳')).click()");
    // 원래 파일을 고르면 덮어쓰지 않는다
    await openPlainConfirm();
    await clickPlainSave();
    await waitFor(() => lockTab.executeJavaScript("[...document.querySelectorAll('.toast')].some((t) => t.innerText.includes('원래 파일은 암호를 뺀 채로 덮어쓰지 않아요'))"), "원래 파일 덮어쓰기 막기");
    assert.equal(plainAsks.length, 1);
    assert.equal(path.basename(plainAsks[0].defaultPath), "잠근 사본 (암호 없음).pdf");
    assert.equal(plainAsks[0].title, "암호 빼고 저장");
    await assert.rejects(unlockPdf(new Uint8Array(fs.readFileSync(lockedCopy)), { password: "" }), (error) => error.code === "PDF_PASSWORD", "원래 파일은 그대로 잠겨 있다");
    plainAnswer = plainCopy;
    await openPlainConfirm();
    await clickPlainSave();
    await waitFor(async () => fs.existsSync(plainCopy), "암호 빼고 저장");
    assert.ok((await LibDocument.load(fs.readFileSync(plainCopy))).getPageCount() >= 1, "암호 없이 열린다");
    assert.ok(!fs.readFileSync(plainCopy).includes("/Encrypt"), "암호 사전이 없다");
    // 탭은 그대로: 다시 저장하면 원래 파일(잠근 사본)에 같은 암호로
    assert.equal(plainMenu().enabled, true);
    clickMenu("쪽", "왼쪽으로 돌리기");
    const plainBefore = fs.statSync(plainCopy).mtimeMs;
    const lockedAgain = fs.statSync(lockedCopy).mtimeMs;
    clickMenu("파일", "저장");
    await waitFor(async () => fs.statSync(lockedCopy).mtimeMs !== lockedAgain, "암호 빼고 저장한 뒤 다시 저장");
    assert.equal(fs.statSync(plainCopy).mtimeMs, plainBefore, "뺀 사본은 건드리지 않는다");
    await assert.rejects(unlockPdf(new Uint8Array(fs.readFileSync(lockedCopy)), { password: "" }), (error) => error.code === "PDF_PASSWORD", "탭은 그대로 같은 암호로 잠근다");
    assert.ok((await unlockPdf(new Uint8Array(fs.readFileSync(lockedCopy)), { password: "잠금1234" })).bytes.length > 0);
    // 쪽을 그림으로 저장: 고른 폴더에 '이름 N쪽.png'
    const imageFolder = path.join(root, "그림");
    fs.mkdirSync(imageFolder);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [imageFolder] });
    clickMenu("파일", "쪽을 그림으로 저장…");
    // 메뉴는 지금 보는 탭(마지막에 연 전자서명 PDF 사본, 한 쪽)에 간다
    await waitFor(async () => {
      const files = fs.readdirSync(imageFolder);
      return files.length >= 1 && files.every((name) => {
        const size = nativeImage.createFromPath(path.join(imageFolder, name)).getSize();
        return size.width > 500 && size.height > 500;
      });
    }, "쪽 그림 쓰기·그리기 완료");
    const pngs = fs.readdirSync(imageFolder).sort();
    assert.ok(pngs.every((name) => / \d+쪽\.png$/.test(name)), pngs.join(", "));
    const shotSize = nativeImage.createFromPath(path.join(imageFolder, pngs[0])).getSize();
    assert.ok(shotSize.width > 500 && shotSize.height > 500, JSON.stringify(shotSize));
    // AI 통로: MCP 서버가 쓰는 코드(desktop/mcp/bridge.mjs)로 켜진 앱에 탭 열기·폴더 허락을 부탁한다 (묻는 창은 [허락]으로 답하게 바꿔 두었다)
    const { readSession, callApp } = await import(require("node:url").pathToFileURL(path.join(appDir, "desktop/mcp/bridge.mjs")).href);
    const session = await waitFor(async () => readSession(userData), "AI 통로 (ai-session.json)");
    assert.equal(session.pid, process.pid);
    // 지금 보는 쪽도 적어 둔다 ("이 쪽에 도장 찍어 줘")
    await waitFor(async () => readSession(userData)?.documents?.some((item) => Number.isInteger(item.page) && item.pages >= 1), "지금 보는 쪽");
    const openedByAi = await callApp(session, "open", { path: signedCopy });
    assert.equal(openedByAi.opened, true);
    // 이미 열린 탭은 그 쪽으로 옮긴다 (open_in_wepdf의 page)
    await run("(() => { const input = document.querySelector('.page-input'); input.value = '1'; input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()");
    await waitFor(() => run("document.querySelector('.page-input')?.value === '1'"), "첫 쪽으로");
    const again = await callApp(session, "open", { path: file, page: 2 });
    assert.equal(again.already, true);
    await waitFor(() => run("document.querySelector('.page-input')?.value === '2'"), "AI가 연 쪽으로 옮기기");
    const aiFolder = path.join(root, "AI 폴더");
    fs.mkdirSync(aiFolder);
    const access = await callApp(session, "requestFolderAccess", { path: path.join(aiFolder, "새 문서.pdf"), reason: "점검" });
    assert.equal(access.granted, true);
    const savedFolders = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).aiFolders;
    assert.ok(savedFolders.some((dir) => dir.toLowerCase() === fs.realpathSync.native(aiFolder).toLowerCase()), savedFolders.join(", "));
    assert.equal((await callApp(session, "requestFolderAccess", { path: aiFolder })).already, true);
    await assert.rejects(callApp({ ...session, token: "틀림" }, "ping"), /열쇠/);
    // 양식 칸: 채운 값(한글)이 쪽 그림(화면과 같은 pdf.js 그리기)에 보인다. 예전에는 양식 칸을 그리지 않아 빈칸으로 보였다
    const { makeFormPdf } = await import(require("node:url").pathToFileURL(path.join(__dirname, "../tests/helpers.mjs")).href);
    const { fillFields } = require(path.join(appDir, "desktop/pdf/forms.cjs"));
    const { loadPdf, SAVE_OPTIONS } = require(path.join(appDir, "desktop/pdf/pdfLib.cjs"));
    const blankForm = path.join(docs, "신청서 빈칸.pdf");
    const filledForm = path.join(docs, "신청서.pdf");
    fs.writeFileSync(blankForm, await makeFormPdf());
    const formDoc = await loadPdf(fs.readFileSync(blankForm));
    formDoc.registerFontkit(require("@pdf-lib/fontkit"));
    await fillFields(formDoc, { 성명: "홍길동", agree: true });
    fs.writeFileSync(filledForm, await formDoc.save(SAVE_OPTIONS));
    const darkPixels = (shot) => {
      const image = nativeImage.createFromBuffer(Buffer.from(shot.png, "base64"));
      const bitmap = image.toBitmap();
      let dark = 0;
      for (let i = 0; i < bitmap.length; i += 4) if (bitmap[i] + bitmap[i + 1] + bitmap[i + 2] < 300) dark += 1;
      return dark;
    };
    const nameBox = { x: 102, y: 120, w: 196, h: 20 };
    const blankShot = await callApp(session, "renderPage", { path: blankForm, page: 2, crop: nameBox });
    const filledShot = await callApp(session, "renderPage", { path: filledForm, page: 2, crop: nameBox });
    assert.equal(filledShot.pageCount, 2);
    assert.ok(filledShot.width >= 1000, `잘라 본 그림은 크게 (${filledShot.width}px)`);
    const [blankDark, filledDark] = [darkPixels(blankShot), darkPixels(filledShot)];
    assert.ok(filledDark > blankDark + 500, `채운 칸의 글자가 그려진다 (빈칸 ${blankDark}, 채운 칸 ${filledDark})`);
    // 앱 화면에서 양식 칸에 바로 써넣기: 글 칸은 입력란, 체크·하나 고르기는 누르기. 저장하면 PDF 양식 값으로 들어간다
    const known = new Set(webContents.getAllWebContents());
    await run(`window.wenotePdf.openPaths([${JSON.stringify(blankForm)}])`);
    const formTab = await waitFor(async () => {
      const list = webContents.getAllWebContents().filter((item) => !known.has(item) && /index\.html/.test(item.getURL()));
      for (const contents of list) if (await contents.executeJavaScript("document.querySelectorAll('.form-field').length >= 8")) return contents;
      return null;
    }, "양식 칸 보이기");
    const field = (title) => `document.querySelector('.form-field[title^=${JSON.stringify(title)}]')`;
    const press = (title) => formTab.executeJavaScript(`(() => { const el = ${field(title)}; const r = el.getBoundingClientRect(); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 11, clientX: r.left + 3, clientY: r.top + 3 })); })()`);
    await press("성명");
    await waitFor(() => formTab.executeJavaScript("document.activeElement?.classList.contains('form-input')"), "양식 입력란");
    await formTab.executeJavaScript(`(() => { const input = document.activeElement; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '김위니'); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); })()`);
    // Tab으로 이 쪽의 다음 글 칸(여러 줄 memo)으로 넘어가고, Esc로 마친다
    await waitFor(() => formTab.executeJavaScript("document.activeElement?.tagName === 'TEXTAREA'"), "Tab으로 다음 칸");
    await formTab.executeJavaScript("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor(() => formTab.executeJavaScript("!document.querySelector('.form-input')"), "Esc로 마치기");
    await waitFor(() => formTab.executeJavaScript(`${field("성명")}.textContent === '김위니'`), "써넣은 값 보이기").catch(async (error) => {
      console.error(await formTab.executeJavaScript(`${field("성명")}.outerHTML + ' | active=' + document.activeElement?.outerHTML`));
      throw error;
    });
    await press("agree:");
    await press("gender:");
    await waitFor(() => formTab.executeJavaScript(`${field("agree:")}.innerText === '✓'`), "체크");
    await waitFor(() => formTab.executeJavaScript("Boolean(document.querySelector('.status-state.is-dirty'))"), "양식 변경 반영");
    clickMenu("파일", "저장");
    await waitFor(() => formTab.executeJavaScript("document.querySelector('.status-state')?.innerText === '저장됨'"), "양식 저장");
    const { readFields } = require(path.join(appDir, "desktop/pdf/forms.cjs"));
    const savedValues = Object.fromEntries(readFields(await loadPdf(fs.readFileSync(blankForm))).map((item) => [item.name, item.value]));
    assert.equal(savedValues["성명"], "김위니");
    assert.equal(savedValues.agree, true);
    assert.ok(savedValues.gender, `하나 고르기: ${savedValues.gender}`);
    // 실행 취소로 되돌린다
    clickMenu("편집", "실행 취소");
    await waitFor(() => formTab.executeJavaScript(`!${field("gender:")}.classList.contains('is-changed')`), "실행 취소");
    // 자동 보관: 양식 탭은 저장한 뒤 실행 취소해서 고친 내용이 있다 → recovery/에 다시 고칠 수 있는 PDF로 보관한다
    const recoveryDir = path.join(userData, "recovery");
    const kept = await waitFor(async () => {
      if (!fs.existsSync(recoveryDir)) return null;
      const json = fs.readdirSync(recoveryDir).find((name) => name.endsWith(".json") && JSON.parse(fs.readFileSync(path.join(recoveryDir, name), "utf8")).name === "신청서 빈칸.pdf");
      return json && fs.existsSync(path.join(recoveryDir, json.replace(/\.json$/, ".pdf"))) ? json : null;
    }, "자동 보관");
    const keptValues = Object.fromEntries(readFields(await loadPdf(fs.readFileSync(path.join(recoveryDir, kept.replace(/\.json$/, ".pdf"))))).map((item) => [item.name, item.value]));
    assert.equal(keptValues["성명"], "김위니", "보관본에 고친 양식 값이 들어 있다");
    // 앱이 갑자기 꺼져 남은 보관본(다른 pid)은 다시 열지 묻고 새 탭으로 연다
    for (const ext of [".pdf", ".json"]) fs.copyFileSync(path.join(recoveryDir, kept.replace(/\.json$/, ext)), path.join(recoveryDir, `tab-1-999${ext}`));
    const beforeRecover = new Set(webContents.getAllWebContents());
    app.emit("wepdf:smoke-recover");
    await waitFor(async () => {
      for (const contents of webContents.getAllWebContents().filter((item) => !beforeRecover.has(item) && /index\.html/.test(item.getURL()))) {
        if (await contents.executeJavaScript("(document.querySelector('.status-path')?.innerText || '').includes('신청서 빈칸 (복구).pdf (저장하지 않음)')")) return true;
      }
      return false;
    }, "보관본 다시 열기");
    assert.ok(!fs.existsSync(path.join(recoveryDir, "tab-1-999.pdf")), "다시 연 보관본은 지운다");
    // AI가 새로 여는 파일도 그 쪽부터 보인다
    const beforeOpen = new Set(webContents.getAllWebContents());
    await callApp(session, "open", { path: filledForm, page: 2 });
    await waitFor(async () => {
      for (const contents of webContents.getAllWebContents().filter((item) => !beforeOpen.has(item) && /index\.html/.test(item.getURL()))) {
        if (await contents.executeJavaScript("document.querySelector('.page-input')?.value === '2'")) return true;
      }
      return false;
    }, "AI가 새로 연 파일의 쪽");
    if (process.env.WEPDF_SMOKE_SHOTS) {
      const full = await callApp(session, "renderPage", { path: filledForm, page: 2 });
      fs.writeFileSync(path.join(process.env.WEPDF_SMOKE_SHOTS, "form-page.png"), Buffer.from(full.png, "base64"));
      fs.writeFileSync(path.join(process.env.WEPDF_SMOKE_SHOTS, "form-name.png"), Buffer.from(filledShot.png, "base64"));
      const edited = await callApp(session, "renderPage", { path: file, page: 1 });
      fs.writeFileSync(path.join(process.env.WEPDF_SMOKE_SHOTS, "edited-page.png"), Buffer.from(edited.png, "base64"));
    }
    // PDF 그림을 두 번 누르면 떼어 낸 그림이 한 장만 생기고 고른 채로 남는다
    // (떼어 내는 동안 두 번째 누르기가 같은 그림을 또 떼어 내 두 장이 겹치고, 그 자리에 글자 고치기가 열렸다)
    const { makePdf: makeImagePdf, makePng } = await import(require("node:url").pathToFileURL(path.join(__dirname, "../tests/helpers.mjs")).href);
    const imageFile = path.join(docs, "그림 든 쪽.pdf");
    fs.writeFileSync(imageFile, await makeImagePdf({ sizes: [[600, 400], [600, 400]], image: { page: 0, bytes: makePng(20, 20) } }));
    const beforeImage = new Set(webContents.getAllWebContents());
    await run(`window.wenotePdf.openPaths([${JSON.stringify(imageFile)}])`);
    const imageTab = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents().filter((item) => !beforeImage.has(item) && /index\.html/.test(item.getURL()))) {
        if (await contents.executeJavaScript("(document.querySelector('.status-path')?.innerText || '').includes('그림 든 쪽.pdf') && document.querySelectorAll('.page canvas').length === 2")) return contents;
      }
      return null;
    }, "그림 든 PDF 열기");
    // 그림은 50×50pt, 쪽 왼쪽 아래 (기본 틀 x 0~50, y 350~400)
    const imageEvent = (type, detail = 1) =>
      `(() => { const o = document.querySelector('.overlay'); const r = o.getBoundingClientRect(); const s = r.width / 600; o.dispatchEvent(new ${type === "dblclick" ? "MouseEvent" : "PointerEvent"}('${type}', { bubbles: true, button: 0, pointerId: 11, detail: ${detail}, clientX: r.left + 25 * s, clientY: r.top + 375 * s })); })()`;
    await waitFor(async () => {
      await imageTab.executeJavaScript(imageEvent("pointermove"));
      return imageTab.executeJavaScript("!!document.querySelector('.text-hover')");
    }, "PDF 그림 테두리");
    await imageTab.executeJavaScript(`${imageEvent("pointerdown", 1)}; ${imageEvent("pointerup", 1)}; ${imageEvent("pointerdown", 2)}; ${imageEvent("pointerup", 2)}; ${imageEvent("dblclick", 2)}`);
    await waitFor(() => imageTab.executeJavaScript("document.querySelectorAll('.viewer .item.is-image').length > 0"), "그림 떼어 내기");
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await imageTab.executeJavaScript("document.querySelectorAll('.viewer .item.is-image').length"), 1, "두 번 눌러도 그림은 한 장");
    assert.equal(await imageTab.executeJavaScript("document.querySelectorAll('.viewer .selection').length"), 1, "떼어 낸 그림을 고른 채로 둔다");
    assert.ok(!(await imageTab.executeJavaScript("!!document.querySelector('.item-text-editor')")), "그 자리에 글자 고치기·새 글 상자를 열지 않는다");
    // 쪽 나누기: 한 쪽마다 나눠 고른 폴더에 파일 두 개 (떼어 낸 그림도 함께 들어간다)
    const splitFolder = path.join(root, "나눈 파일");
    fs.mkdirSync(splitFolder);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [splitFolder] });
    clickMenu("쪽", "쪽 나누기…");
    await waitFor(() => imageTab.executeJavaScript("!!document.querySelector('.dialog .button.primary')"), "쪽 나누기 창");
    await imageTab.executeJavaScript("document.querySelector('.dialog .button.primary').click()");
    await waitFor(async () => fs.readdirSync(splitFolder).length === 2, "쪽 나누기 저장");
    assert.deepEqual(fs.readdirSync(splitFolder).sort(), ["그림 든 쪽 (1쪽).pdf", "그림 든 쪽 (2쪽).pdf"]);
    for (const name of fs.readdirSync(splitFolder)) assert.equal((await loadPdf(fs.readFileSync(path.join(splitFolder, name)))).getPageCount(), 1, name);
    // 가리기 뒤 탭을 닫으며 '저장': 저장 뒤 검사에서 알릴 것(값이 든 양식 칸)이 있으면 탭을 닫지 않고 그 창을 먼저 보인다
    const fieldDoc = await LibDocument.create();
    const fieldPage = fieldDoc.addPage([600, 400]);
    const rrn = fieldDoc.getForm().createTextField("주민번호");
    rrn.setText("900101-1234567");
    rrn.addToPage(fieldPage, { x: 100, y: 300, width: 200, height: 24 });
    const coverFile = path.join(docs, "가릴 칸.pdf");
    fs.writeFileSync(coverFile, await fieldDoc.save());
    const beforeCover = new Set(webContents.getAllWebContents());
    await run(`window.wenotePdf.openPaths([${JSON.stringify(coverFile)}])`);
    const coverTab = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents().filter((item) => !beforeCover.has(item) && /index\.html/.test(item.getURL()))) {
        if (await contents.executeJavaScript("(document.querySelector('.status-path')?.innerText || '').includes('가릴 칸.pdf') && document.querySelectorAll('.page canvas').length === 1")) return contents;
      }
      return null;
    }, "양식 칸 PDF 열기");
    await coverTab.executeJavaScript(`document.querySelector('.tool-button[title^="가리기"]').click()`);
    const coverEvent = (type, x, y) => `(() => { const o = document.querySelector('.overlay'); const r = o.getBoundingClientRect(); const s = r.width / 600; o.dispatchEvent(new PointerEvent('${type}', { bubbles: true, button: 0, pointerId: 13, clientX: r.left + ${x} * s, clientY: r.top + ${y} * s })); })()`;
    await coverTab.executeJavaScript(`${coverEvent("pointerdown", 90, 70)}; ${coverEvent("pointermove", 200, 90)}; ${coverEvent("pointermove", 310, 105)}; ${coverEvent("pointerup", 310, 105)}`);
    await waitFor(() => coverTab.executeJavaScript("Boolean(document.querySelector('.status-state.is-dirty'))"), "가리기 상자 그림");
    const syncBox = dialog.showMessageBoxSync;
    dialog.showMessageBoxSync = () => 0;
    try {
      clickMenu("파일", "탭 닫기");
      await waitFor(() => coverTab.executeJavaScript("[...document.querySelectorAll('.dialog')].some((d) => d.innerText.includes('가리기 확인이 필요해요') && d.innerText.includes('주민번호'))"), "닫으며 저장한 뒤 가리기 확인 창");
    } finally {
      dialog.showMessageBoxSync = syncBox;
    }
    assert.ok(!coverTab.isDestroyed(), "알릴 것이 있으면 탭을 닫지 않는다");
    assert.ok(!(await coverTab.executeJavaScript("Boolean(document.querySelector('.status-state.is-dirty'))")), "저장은 끝났다");
    // Claude Code 열기: claude가 없으면 터미널을 띄우지 않고 등록 요청(·설치 안내)으로 간다.
    // 이 컴퓨터의 실제 Claude Code(claude mcp …)를 부르지 않게 잠시 빈 PATH·임시 홈을 준다
    const savedEnv = { PATH: process.env.PATH, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
    const missingCliConfig = require(path.join(appDir, "desktop/main/claudeCodeConfig.cjs"));
    const savedFindClaude = missingCliConfig.findClaude;
    missingCliConfig.findClaude = () => null;
    const writeText = clipboard.writeText;
    const requests = [];
    fs.mkdirSync(path.join(root, "empty-bin"), { recursive: true });
    process.env.PATH = path.join(root, "empty-bin");
    process.env.USERPROFILE = path.join(root, "home");
    process.env.HOME = path.join(root, "home");
    clipboard.writeText = (text) => requests.push(text);
    try {
      clickMenu("AI", "Claude Code 열기");
      await waitFor(async () => requests.length, "Claude Code 열기 → 등록 요청 복사");
      assert.match(requests[0], /claude mcp add-json --scope user wepdf '\{"type":"stdio"/);
    } finally {
      clipboard.writeText = writeText;
      missingCliConfig.findClaude = savedFindClaude;
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    assert.deepEqual(failures, []);
    await require("./ai-smoke.cjs")({ appDir, root });
    console.log("PASS: Electron 시작, PDF 열기, pdf.js 글자 읽기(찾기), 글꼴, 글 상자·도장 넣기, 원래 글자 고치기, 쪽 돌리기, 저장(한글 글꼴 줄이기), 다시 열어 되살리기, 암호 PDF 풀어 열기, 편집 제한 PDF 풀어 다른 이름으로 저장, 전자서명 PDF 알림, AI 통로(탭 열기·폴더 허락·쪽 그림), 양식 칸 값 그리기, 화면에서 양식 칸 써넣기·저장·실행 취소, PDF 글자 골라 복사, 쪽을 그림으로 저장, 자동 보관·되살리기, 메모 보기, PDF 그림 두 번 누르기, 쪽 나누기, 가리기 뒤 닫으며 저장하면 확인 창을 먼저, 암호 걸어 저장, 암호 빼고 저장, Claude Code 열기(claude가 없으면 등록 요청 복사).");
    app.exit(0);
  } catch (error) {
    console.error(error, failures);
    app.exit(1);
  }
})();

setTimeout(() => {
  console.error("Smoke test exceeded 90 seconds");
  app.exit(1);
}, 90000).unref();
