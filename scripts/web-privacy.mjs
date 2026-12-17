// 웹판 개인정보 점검 (npm run web:privacy): 실제 브라우저(Chromium·Firefox·WebKit)로 웹판을 쓰면서 모든 요청을 기록해,
// 문서가 어떤 형태로도 우리 서버(또는 다른 곳)로 가지 않는지 확인한다.
//
//   (a) 우리 서버로 가는 요청은 정적 파일 GET·HEAD뿐이다 (화면·글꼴·wasm·pdf.js 자료). 다른 곳으로 가는 요청은
//       애널리틱스 페이지뷰 POST(본문이 {url: origin+pathname}뿐)만 허락한다 (로컬 주소에서는 보내지 않는다)
//   (b) 어떤 요청의 주소·본문에도 PDF 바이트, 문서 글자, 파일 이름, 암호가 없다
//
// 하는 일: 열기 → 원래 글자 고치기 → 글 상자 → 도장 → 쪽 번호 → 이어붙이기 → 쪽 돌리기·지우기 → 저장(내려받기),
// 여는 암호 PDF 열기(암호 넣기) → 저장(같은 암호로 다시 잠김) → 암호 빼고 저장(그 파일만 평문), 편집 제한 PDF·전자서명 PDF 열기 → 저장. 내려받은 PDF도 열어 본다.
// 요청은 두 곳에서 본다: 웹 서버 앞에 둔 기록용 중계(모든 탭·Worker의 요청이 지난다)와 Playwright의 요청 기록.
//
// 먼저 npm run web:build. 브라우저가 없으면: npx playwright-core install chromium firefox webkit
// 환경 변수: WEB_PRIVACY_BROWSERS=chromium,firefox,webkit, WEB_PRIVACY_PORT=5240 (5240·5241을 쓴다)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { makePdf, makeSignedPdf, readPdf } from "../tests/helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.WEB_PRIVACY_PORT) || 5240;
const BROWSERS = (process.env.WEB_PRIVACY_BROWSERS || "chromium,firefox,webkit").split(",").map((name) => name.trim()).filter(Boolean);
const BASE = (process.env.WEB_PRIVACY_BASE || "").replace(/\/+$/, "");
const ORIGIN = BASE || `http://127.0.0.1:${PORT}`;
const ANALYTICS = "https://dev.wenivops.co.kr/api/weniv_analytics/collect/pageview";

if (!fs.existsSync(path.join(ROOT, "dist-web/index.html"))) {
  console.error("dist-web이 없어요. 먼저 npm run web:build를 하세요.");
  process.exit(1);
}
let playwright;
try {
  playwright = await import("playwright-core");
} catch {
  console.error("playwright-core가 없어요. npm install 뒤 npx playwright-core install chromium firefox webkit");
  process.exit(1);
}

// ── 시험 문서 (합성). 파일 이름·글·암호는 요청에서 찾을 표시가 되도록 흔하지 않게 짓는다 ──
const work = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-privacy-"));
const PASSWORD = "Wn7-privacy-Qx9";
const TYPED = "웹 검수 글 Zq8";
const RETYPED = "웹 고친 글 Rm5";
const files = {
  plan: path.join(work, "비밀계획-Qx7.pdf"),
  merge: path.join(work, "이어붙일문서-Kp3.pdf"),
  locked: path.join(work, "잠금문서-Vb2.pdf"),
  restricted: path.join(work, "편집제한-Ty4.pdf"),
  signed: path.join(work, "서명계약-Hs6.pdf"),
};
fs.copyFileSync(path.join(ROOT, "tests/fixtures/plan-ko.pdf"), files.plan);
fs.writeFileSync(files.merge, await makePdf({ sizes: [[400, 300], [400, 300]], label: "MergeDoc" }));
fs.copyFileSync(path.join(ROOT, "tests/fixtures/encrypted/aes-256-user.pdf"), files.locked);
fs.copyFileSync(path.join(ROOT, "tests/fixtures/encrypted/aes-256.pdf"), files.restricted);
fs.writeFileSync(files.signed, await makeSignedPdf());
const planPages = await readPdf(fs.readFileSync(files.plan));
const planTexts = planPages.flatMap((page) => page.texts.map((t) => t.str)).filter((str) => str.trim().length >= 3);
const retypeTarget = planPages[0].texts.find((t) => t.str.includes("파이썬"));
assert.ok(retypeTarget, "견본에 '파이썬'이 있어야 한다");

/** 요청에 나오면 안 되는 것 (글자는 UTF-8·UTF-16으로도 찾는다) */
const FORBIDDEN_TEXT = [
  PASSWORD,
  TYPED,
  RETYPED,
  "파이썬 기초",
  "보안 문서 첫째 쪽",
  "둘째 쪽 신청서",
  "Signed contract",
  "MergeDoc",
  ...Object.values(files).map((file) => path.basename(file, ".pdf")),
  ...planTexts.slice(0, 20),
];
const FORBIDDEN_BYTES = ["%PDF-", "/Encrypt", "/Type /Page", "/Type/Page", "endobj", "/WenotePDF"];
const variants = (text) => [Buffer.from(text, "utf8"), Buffer.from(text, "utf16le"), Buffer.from(encodeURIComponent(text)), Buffer.from(encodeURIComponent(text).replace(/%20/g, "+"))];
const findForbidden = (buffer) => {
  if (!buffer?.length) return null;
  for (const text of FORBIDDEN_TEXT) for (const needle of variants(text)) if (buffer.includes(needle)) return `글/이름/암호 '${text}'`;
  for (const marker of FORBIDDEN_BYTES) if (buffer.includes(Buffer.from(marker, "latin1"))) return `PDF 바이트 '${marker}'`;
  return null;
};

// ── 웹 서버(정적 파일) + 앞에 둔 기록용 중계 ──
const server = spawn(process.execPath, [path.join(ROOT, "web/server/server.mjs")], { env: { ...process.env, PORT: String(PORT + 1), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve, reject) => {
  server.stdout.on("data", (chunk) => /http:\/\//.test(chunk) && resolve());
  server.on("exit", (code) => reject(new Error(`웹 서버가 끝났어요 (${code})`)));
});
/** 우리 서버가 받은 모든 요청 (탭·iframe·Worker 모두) */
const serverLog = [];
const relay = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    serverLog.push({ method: req.method, url: req.url, body, headers: req.headers });
    const forward = http.request({ host: "127.0.0.1", port: PORT + 1, method: req.method, path: req.url, headers: req.headers }, (upstream) => {
      res.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(res);
    });
    forward.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    forward.end(body);
  });
});
await new Promise((resolve) => relay.listen(PORT, "127.0.0.1", resolve));

/** 처음 열 때 예전 주소의 도장을 옮기는 화면 (배포한 새 주소에서만 부른다, web/client/shared/carry.js) */
const CARRY_PATH = /^https:\/\/wenote-pdf\.weniv\.co\.kr\/(?:carry\.html|assets\/[^/?#]+)$/;
const STATIC_PATH = /^\/(?:|index\.html|doc\.html|favicon\.ico|LICENSE\.txt|THIRD-PARTY-NOTICES\.txt|assets\/[^/]+|app-fonts\/[A-Za-z0-9._-]+\.ttf|pdfjs\/[A-Za-z0-9._/-]+)$/;

/** 모은 요청이 (a)·(b)를 지키는지 */
const checkRequests = (label, browserLog) => {
  const problems = [];
  for (const entry of serverLog) {
    const url = new URL(entry.url, ORIGIN);
    if (!["GET", "HEAD"].includes(entry.method)) problems.push(`우리 서버로 ${entry.method} ${entry.url}`);
    if (url.search) problems.push(`쿼리가 붙은 요청 ${entry.url}`);
    if (!STATIC_PATH.test(decodeURIComponent(url.pathname))) problems.push(`정적 파일이 아닌 주소 ${entry.url}`);
    const leak = findForbidden(entry.body) || findForbidden(Buffer.from(decodeURIComponent(entry.url))) || findForbidden(Buffer.from(JSON.stringify(entry.headers)));
    if (leak) problems.push(`${entry.method} ${entry.url}: ${leak}`);
  }
  for (const entry of browserLog) {
    if (entry.url.startsWith("data:") || entry.url.startsWith("blob:")) continue;
    const url = new URL(entry.url);
    if (url.origin === ORIGIN) {
      if (!["GET", "HEAD"].includes(entry.method)) problems.push(`(브라우저 기록) 우리 서버로 ${entry.method} ${entry.url}`);
    } else if (entry.url === ANALYTICS && entry.method === "POST") {
      const body = JSON.parse(entry.body?.toString("utf8") || "{}");
      if (JSON.stringify(Object.keys(body)) !== '["url"]' || body.url !== new URL(body.url).origin + new URL(body.url).pathname) problems.push(`애널리틱스 본문이 주소뿐이 아님: ${entry.body}`);
    } else if (BASE && entry.method === "GET" && CARRY_PATH.test(entry.url)) {
      if (entry.body?.length) problems.push(`도장 옮기기 요청에 본문이 있음 ${entry.url}`);
    } else problems.push(`다른 곳으로 가는 요청 ${entry.method} ${entry.url}`);
    const leak = findForbidden(entry.body) || findForbidden(Buffer.from(decodeURIComponent(entry.url)));
    if (leak) problems.push(`(브라우저 기록) ${entry.method} ${entry.url}: ${leak}`);
  }
  assert.deepEqual(problems, [], `${label}: 문서가 밖으로 나가는 요청`);
};

// 점검기 자체 확인: 새는 요청을 정말 잡는지 (가짜 기록으로)
{
  const fake = [
    { method: "POST", url: "/api/build", body: Buffer.from("%PDF-1.7"), headers: {} },
    { method: "GET", url: `/assets/x.js?name=${encodeURIComponent(path.basename(files.plan))}`, body: Buffer.alloc(0), headers: {} },
  ];
  for (const entry of fake) {
    serverLog.push(entry);
    assert.throws(() => checkRequests("점검기 확인", []), /문서가 밖으로/);
    serverLog.length = 0;
  }
  assert.throws(() => checkRequests("점검기 확인", [{ url: "https://example.com/collect", method: "POST", body: Buffer.from(PASSWORD) }]), /문서가 밖으로/);
  assert.throws(() => checkRequests("점검기 확인", [{ url: ANALYTICS, method: "POST", body: Buffer.from(JSON.stringify({ url: `${ORIGIN}/`, title: TYPED })) }]), /문서가 밖으로/);
  checkRequests("점검기 확인", [{ url: ANALYTICS, method: "POST", body: Buffer.from(JSON.stringify({ url: `${ORIGIN}/` })) }]);
}

const runBrowser = async (name) => {
  let current = "시작";
  const step = (label) => {
    current = label;
  };
  let page = null;
  try {
    return await runSteps(name, step, (value) => (page = value));
  } catch (error) {
    if (page && process.env.WEB_PRIVACY_SHOTS) await page.screenshot({ path: path.join(process.env.WEB_PRIVACY_SHOTS, `${name}-${current}.png`) }).catch(() => {});
    error.message = `[${current}] ${error.message}`;
    throw error;
  }
};

const runSteps = async (name, step, keepPage) => {
  const browser = await playwright[name].launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, acceptDownloads: true });
  const browserLog = [];
  context.on("request", (request) => browserLog.push({ url: request.url(), method: request.method(), body: request.postDataBuffer() }));
  // 다른 곳으로는 실제로 나가지 않게 막는다 (기록은 위에서 한다)
  await context.route((url) => !url.href.startsWith(ORIGIN) && !url.href.startsWith("data:") && !url.href.startsWith("blob:"), (route) => route.fulfill({ status: 204, body: "" }));
  const errors = [];
  const page = await context.newPage();
  keepPage(page);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    // 파일 접근 API가 없는 브라우저처럼 (열기 창 + 내려받기로 저장)
    window.showOpenFilePicker = undefined;
    window.showSaveFilePicker = undefined;
  });
  await page.goto(`${ORIGIN}/`);
  const frame = async () => (await page.locator("iframe.is-active").elementHandle()).contentFrame();
  await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.wenotePdf, null, { timeout: 30000 });
  const menu = async (top, item) => {
    await page.locator(".menubar-item", { hasText: top }).first().click();
    await page.locator(".menu-item", { has: page.locator(".menu-label", { hasText: new RegExp(`^${item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) }).first().click();
  };
  const openFile = async (file) => {
    const chooser = page.waitForEvent("filechooser");
    await menu("파일", "열기…");
    await (await chooser).setFiles(file);
    // 새 탭(또는 빈 탭)이 그 파일을 맡을 때까지 (창 제목이 파일 이름이 된다)
    await page.waitForFunction((name) => document.title.includes(name), path.basename(file), { timeout: 30000 });
  };
  // 새 탭이 앞으로 오기 전에 앞 탭의 iframe을 붙잡지 않게, 볼 때마다 지금 앞에 있는 탭을 다시 찾는다 (운영 주소처럼 늦게 뜰 때)
  const pageCanvases = (count) => page.waitForFunction((n) => document.querySelector("iframe.is-active")?.contentDocument?.querySelectorAll(".page canvas").length >= n, count, { timeout: 60000 });
  const toastText = async () => (await frame()).evaluate(() => [...document.querySelectorAll(".toast")].map((t) => t.innerText).join(" | "));
  const waitToast = async (pattern) => {
    await page.waitForFunction((source) => [...(document.querySelector("iframe.is-active")?.contentDocument?.querySelectorAll(".toast") || [])].some((t) => new RegExp(source).test(t.innerText)), pattern.source, { timeout: 30000 });
  };
  /** 첫 쪽의 pt 자리를 화면 자리로 */
  const pointOnPage = async (x, y, pageWidth) => {
    const f = await frame();
    // Playwright는 iframe 안 요소의 자리도 맨 위 창 기준으로 준다
    const box = await f.locator(".overlay").first().boundingBox();
    const scale = box.width / pageWidth;
    return { x: box.x + x * scale, y: box.y + y * scale };
  };
  const typeText = async (text) => {
    const f = await frame();
    await f.waitForFunction(() => document.activeElement?.classList.contains("item-text-editor"), null, { timeout: 15000 });
    await f.evaluate(() => document.activeElement.select?.());
    await page.keyboard.insertText(text);
    await f.evaluate(() => document.activeElement.blur());
  };
  const save = async (target) => {
    const download = page.waitForEvent("download", { timeout: 120000 });
    await menu("파일", "저장");
    const file = await download;
    await file.saveAs(target);
    return new Uint8Array(fs.readFileSync(target));
  };
  /** 메뉴 항목이 흐린지 (펼쳐 보고 닫는다) */
  const menuDisabled = async (top, item) => {
    await page.locator(".menubar-item", { hasText: top }).first().click();
    const disabled = await page.locator(".menu-item", { has: page.locator(".menu-label", { hasText: item }) }).first().isDisabled();
    // 펼친 메뉴 이름을 한 번 더 누르면 닫힌다 (초점이 문서 화면에 있어 Esc는 틀에 가지 않는다)
    await page.locator(".menubar-item", { hasText: top }).first().click();
    await page.waitForFunction(() => !document.querySelector(".menu-panel"), null, { timeout: 5000 });
    return disabled;
  };
  const isLocked = (bytes) => /\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(Buffer.from(bytes).toString("latin1"));
  const textsOf = async (bytes) => (await readPdf(bytes)).map((p) => p.texts.map((t) => t.str).join(""));

  // 1. 보통 PDF: 원래 글자 고치기 → 글 상자 → 도장 → 쪽 번호 → 이어붙이기 → 돌리기·지우기 → 저장
  step("보통 PDF 열기");
  await openFile(files.plan);
  await pageCanvases(1);
  const view = planPages[0];
  step("원래 글자 고치기");
  await (await frame()).click('.tool-button[title^="글자 고치기"]');
  const at = await pointOnPage(retypeTarget.x + 8, retypeTarget.y - 5, view.width);
  await page.mouse.click(at.x, at.y);
  await typeText(RETYPED);
  await (await frame()).click('.tool-button[title^="글 상자"]');
  step("글 상자");
  const textAt = await pointOnPage(60, 40, view.width);
  await page.mouse.click(textAt.x, textAt.y);
  await typeText(TYPED);
  step("도장");
  await (await frame()).click('.tool-button[title^="그림"]');
  await (await frame()).waitForSelector(".stamp");
  await (await frame()).click(".stamp");
  await (await frame()).waitForSelector(".overlay.has-image");
  const stampAt = await pointOnPage(view.width - 80, view.height - 80, view.width);
  await page.mouse.click(stampAt.x, stampAt.y);
  step("쪽 번호");
  await menu("쪽", "쪽 번호 넣기…");
  await (await frame()).click(".dialog .button.primary");
  step("이어붙이기");
  const mergeChooser = page.waitForEvent("filechooser");
  await menu("파일", "PDF 이어붙이기…");
  await (await mergeChooser).setFiles(files.merge);
  await (await frame()).waitForSelector(".dialog .button.primary");
  await (await frame()).click(".dialog .button.primary");
  const expectedPages = planPages.length + 2;
  await (await frame()).waitForFunction((n) => document.querySelectorAll(".page").length === n, expectedPages, { timeout: 60000 });
  step("돌리기·지우기");
  // 마지막 쪽(이어붙인 쪽)만 골라 돌리고 지운다 (이어붙이면 붙인 쪽들이 모두 골라져 있다)
  await (await frame()).locator(".thumb").last().click();
  await menu("쪽", "오른쪽으로 돌리기");
  await menu("쪽", "쪽 지우기");
  await (await frame()).waitForFunction((n) => document.querySelectorAll(".page").length === n, expectedPages - 1, { timeout: 30000 });
  assert.equal(await menuDisabled("파일", "암호 빼고 저장…"), true, "암호가 없는 탭에서는 '암호 빼고 저장'이 흐리다");
  step("저장 1");
  const saved = await save(path.join(work, `${name}-1.pdf`));
  const savedTexts = (await textsOf(saved)).join("\n");
  assert.equal((await PDFDocument.load(saved)).getPageCount(), expectedPages - 1, "저장한 쪽 수");
  assert.match(savedTexts, new RegExp(TYPED), "글 상자");
  assert.match(savedTexts, new RegExp(RETYPED), "고친 글");
  assert.doesNotMatch(savedTexts, /파이썬 기초/, "고치기 전 글은 지워졌다");
  assert.match(savedTexts, /MergeDoc/, "이어붙인 쪽");

  // 2. 여는 암호 PDF: 암호를 넣어 열고 고쳐 저장 (암호는 이 브라우저 안에서만 쓴다)
  step("여는 암호 PDF");
  await openFile(files.locked);
  await (await frame()).waitForSelector('input[aria-label="암호"]', { timeout: 30000 });
  await (await frame()).fill('input[aria-label="암호"]', PASSWORD);
  await (await frame()).click(".dialog .button.primary");
  await pageCanvases(2);
  await waitToast(/암호를 풀어 열었어요/);
  await (await frame()).click('.tool-button[title^="글 상자"]');
  const lockedAt = await pointOnPage(40, 120, 300);
  await page.mouse.click(lockedAt.x, lockedAt.y);
  await typeText(TYPED);
  const unlocked = await save(path.join(work, `${name}-2.pdf`));
  // 여는 암호로 연 PDF는 저장할 때 같은 암호로 다시 잠근다 (브라우저 안에서. 암호는 어떤 요청에도 없다: 아래 (b) 점검)
  assert.ok(/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(Buffer.from(unlocked).toString("latin1")), "저장한 PDF는 같은 암호로 잠겨 있다");
  const { decryptPdf: unlockSaved } = createRequire(import.meta.url)(path.join(ROOT, "desktop/pdf/decrypt.cjs"));
  assert.match((await textsOf((await unlockSaved(new Uint8Array(unlocked), { password: PASSWORD })).bytes)).join("\n"), /보안 문서 첫째 쪽/);
  // 암호 빼고 저장: 묻는 창(기본 단추 취소) → 그 파일만 암호 없이 ('… (암호 없음).pdf'). 탭은 다음 저장에도 같은 암호로 잠근다
  step("암호 빼고 저장");
  assert.equal(await menuDisabled("파일", "암호 빼고 저장…"), false, "암호가 있는 탭에서는 켜진다");
  await menu("파일", "암호 빼고 저장…");
  await (await frame()).waitForSelector('.dialog[aria-label="암호 빼고 저장"]');
  // 기본 단추는 취소 (창이 뜬 뒤 초점을 옮기므로 기다린다). WebKit은 초점이 틀(메뉴)에 있으면 iframe 안 단추로 옮기지 않아
  // 아무 단추에도 초점이 없다 — 그래도 Enter로 암호가 빠지는 일은 없다
  const plainFocus = await (await frame())
    .waitForFunction(() => document.activeElement?.matches?.(".dialog button") && document.activeElement.innerText === "취소", null, { timeout: 5000 })
    .then(() => "취소")
    .catch(async () => (await frame()).evaluate(() => (document.activeElement?.matches?.(".dialog button") ? document.activeElement.innerText : "")));
  if (name === "webkit") assert.ok(plainFocus === "취소" || plainFocus === "", `기본 단추가 암호 빼기가 아니다 (${plainFocus})`);
  else assert.equal(plainFocus, "취소", "기본 단추는 취소");
  const plainDownload = page.waitForEvent("download", { timeout: 120000 });
  await (await frame()).locator(".dialog .button", { hasText: "암호 빼고 저장할 곳" }).click();
  const plainFile = await plainDownload;
  // Linux WebKit은 다운로드 파일 이름의 공백을 밑줄로 바꾼다.
  assert.match(plainFile.suggestedFilename(), /[ _]\(암호[ _]없음\)\.pdf$/);
  const plainPath = path.join(work, `${name}-plain.pdf`);
  await plainFile.saveAs(plainPath);
  const plainBytes = new Uint8Array(fs.readFileSync(plainPath));
  assert.ok(!isLocked(plainBytes), "암호 빼고 저장한 PDF는 잠기지 않았다");
  const plainTexts = (await textsOf(plainBytes)).join("\n");
  assert.match(plainTexts, /보안 문서 첫째 쪽/);
  assert.match(plainTexts, new RegExp(TYPED), "고친 내용 그대로");
  await waitToast(/암호 없이/);
  const relocked = await save(path.join(work, `${name}-3.pdf`));
  assert.ok(isLocked(relocked), "그 뒤 저장도 같은 암호로 잠근다");
  assert.ok((await unlockSaved(new Uint8Array(relocked), { password: PASSWORD })).bytes.length > 0);

  // 3. 편집 제한 PDF는 묻지 않고 풀고, 전자서명 PDF는 열 때·저장할 때 알린다
  step("편집 제한 PDF");
  await openFile(files.restricted);
  await pageCanvases(2);
  await waitToast(/편집 제한\(보안 설정\)이 걸린 PDF라 풀어서 열었어요/);
  step("전자서명 PDF");
  await openFile(files.signed);
  await pageCanvases(1);
  await waitToast(/전자서명이 있어요/);
  await (await frame()).click('.tool-button[title^="글 상자"]');
  const signedAt = await pointOnPage(40, 100, 400);
  await page.mouse.click(signedAt.x, signedAt.y);
  await typeText(TYPED);
  await save(path.join(work, `${name}-3.pdf`));
  assert.match(await toastText(), /고쳐서 저장하면 서명이 무효가 돼요/);

  assert.deepEqual(errors, [], `${name}: 화면 오류`);
  checkRequests(name, browserLog);
  const summary = { requests: serverLog.length, browserRequests: browserLog.length, methods: [...new Set(serverLog.map((entry) => entry.method))] };
  serverLog.length = 0;
  await browser.close();
  return summary;
};

let failed = false;
try {
  for (const name of BROWSERS) {
    const started = Date.now();
    try {
      const summary = await runBrowser(name);
      console.log(`PASS ${name}: 우리 서버 요청 ${summary.requests}개(${summary.methods.join("·")}, 정적 파일만), 문서·글자·파일 이름·암호 없음 (${Math.round((Date.now() - started) / 1000)}초)`);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${name}: ${error.message}`);
      serverLog.length = 0;
    }
  }
} finally {
  relay.close();
  server.kill();
  fs.rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
