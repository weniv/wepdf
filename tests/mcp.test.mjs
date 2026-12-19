// AI 연결(MCP 서버, desktop/mcp): 읽기·찾기, 쪽 정리, 글 상자·도장·쪽 번호, 원래 글자 고치기. 원본은 늘 그대로이고 새 파일로만 쓴다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { makePdf, makePng, restoreEdits } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { createServer, TOOLS } = require("../desktop/mcp/server.cjs");
const { startBridge } = require("../desktop/main/aiBridge.cjs");
const { createFolderAccess } = require("../desktop/main/folderAccess.cjs");
const { createStampStore } = require("../desktop/main/stamps.cjs");
const FIXTURE = fileURLToPath(new URL("./fixtures/plan-ko.pdf", import.meta.url));

/** 임시 사용자 데이터 폴더와 PDF 폴더로 서버를 띄운다 */
const setup = async ({ bridge, askTimeoutMs } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-mcp-"));
  const userDataDir = path.join(root, "user");
  const pdfs = path.join(root, "pdfs");
  fs.mkdirSync(userDataDir);
  fs.mkdirSync(pdfs);
  fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [pdfs], keepEditable: true }));
  fs.copyFileSync(FIXTURE, path.join(pdfs, "계획서.pdf"));
  fs.writeFileSync(path.join(pdfs, "영문.pdf"), await makePdf({ sizes: [[600, 400], [600, 400], [400, 600]] }));
  const messages = [];
  const server = createServer({ userDataDir, write: (message) => messages.push(message), bridge, askTimeoutMs });
  let id = 0;
  const call = async (name, args = {}) => {
    id += 1;
    await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const result = messages.find((message) => message.id === id).result;
    return { text: result.content[0].text, error: !!result.isError };
  };
  const ok = async (name, args) => {
    const result = await call(name, args);
    assert.equal(result.error, false, result.text);
    return result.text;
  };
  const savedPath = (text) => /저장했어요[^:]*: (.+\.pdf)/.exec(text)?.[1];
  return { root, userDataDir, pdfs, server, messages, call, ok, savedPath, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
};

const pdfText = async (bytes) => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i += 1) pages.push((await (await doc.getPage(i)).getTextContent()).items.map((item) => item.str).join(""));
  await doc.loadingTask.destroy();
  return pages;
};

test("MCP: 시작·도구 목록", async () => {
  const env = await setup();
  try {
    await env.server.handle({ jsonrpc: "2.0", id: 100, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    const init = env.messages.find((message) => message.id === 100).result;
    assert.equal(init.serverInfo.name, "wepdf");
    assert.match(init.instructions, /덮어쓰지 않는다/);
    await env.server.handle({ jsonrpc: "2.0", id: 101, method: "tools/list" });
    const names = env.messages.find((message) => message.id === 101).result.tools.map((tool) => tool.name);
    assert.deepEqual(names, TOOLS.map((tool) => tool.name));
    for (const name of ["read_pdf_text", "merge_pdfs", "add_text", "add_stamp", "add_page_numbers", "replace_text", "open_in_wepdf", "request_folder_access"]) assert.ok(names.includes(name), name);
    assert.match(init.instructions, /request_folder_access/);
    // 글꼴 키는 화면(fontList.js)·저장(fonts.cjs)과 같아야 한다 (server.cjs는 따로 적어 둔다)
    const { FONTS: UI_FONTS } = await import("../desktop/renderer/lib/fontList.js");
    const { FONTS: PDF_FONTS } = require("../desktop/pdf/fonts.cjs");
    assert.deepEqual(Object.keys(PDF_FONTS).sort(), Object.keys(UI_FONTS).sort());
    for (const tool of TOOLS.filter((item) => item.inputSchema.properties?.font)) assert.deepEqual(tool.inputSchema.properties.font.enum, Object.keys(UI_FONTS), tool.name);
  } finally {
    env.cleanup();
  }
});

test("MCP: 목록·정보·읽기·찾기, 닿을 수 없는 곳은 막는다", async () => {
  const env = await setup();
  try {
    const list = await env.ok("list_pdfs");
    assert.match(list, /계획서\.pdf/);
    assert.match(list, /영문\.pdf/);
    assert.match(await env.ok("pdf_info", { path: "영문.pdf" }), /쪽 수: 3/);
    const text = await env.ok("read_pdf_text", { path: "계획서.pdf", positions: true });
    assert.match(text, /2026년 교육 운영 계획서/);
    assert.match(text, /\[x=\d/);
    assert.match(await env.ok("read_pdf_text", { path: "영문.pdf", pages: "2" }), /Page 2/);
    // 찾은 곳은 파일마다 묶어 경로를 한 번만 적는다
    assert.match(await env.ok("search_pdfs", { query: "page 3" }), /'page 3' 1곳:\n.*영문\.pdf\n- 3쪽 \[x=/);
    const outside = await env.call("read_pdf_text", { path: FIXTURE });
    assert.equal(outside.error, true);
    assert.match(outside.text, /AI가 볼 수 있는 폴더 밖의 파일이에요/);
    // 등록 방법(메뉴 경로)과 새 도구 이름을 함께 알린다
    assert.match(outside.text, /request_folder_access/);
    assert.match(outside.text, /AI → 'AI가 볼 PDF 폴더…'/);
    assert.equal((await env.call("read_pdf_text", { path: "영문.pdf", pages: "9" })).error, true);
    // 앱에 열린 파일은 PDF 폴더 밖이어도 읽을 수 있고, 저장하지 않은 고친 내용이 있으면 알린다
    fs.writeFileSync(path.join(env.userDataDir, "ai-session.json"), JSON.stringify({ pid: process.pid, documents: [{ path: FIXTURE, title: "plan-ko.pdf", dirty: true, active: true, page: 2, pages: 2 }] }));
    assert.match(await env.ok("get_open_pdfs"), /plan-ko\.pdf ← 지금 보는 탭 \(지금 보는 쪽: 2\/2쪽\) \(저장하지 않은 고친 내용 있음/);
    assert.match(await env.ok("read_pdf_text", { path: FIXTURE, pages: "1" }), /마지막으로 저장한 파일/);
  } finally {
    env.cleanup();
  }
});

test("MCP: 쪽 정리는 새 파일로 쓰고 원본·이미 있는 파일은 건드리지 않는다", async () => {
  const env = await setup();
  try {
    const original = fs.readFileSync(path.join(env.pdfs, "영문.pdf"));
    const merged = env.savedPath(await env.ok("merge_pdfs", { paths: ["영문.pdf", "계획서.pdf"] }));
    assert.equal((await PDFDocument.load(fs.readFileSync(merged))).getPageCount(), 3 + (await PDFDocument.load(fs.readFileSync(FIXTURE))).getPageCount());
    const extracted = env.savedPath(await env.ok("extract_pages", { path: "영문.pdf", pages: "3,1" }));
    assert.deepEqual(await pdfText(fs.readFileSync(extracted)), ["Page 3", "Page 1"]);
    const deleted = env.savedPath(await env.ok("delete_pages", { path: "영문.pdf", pages: [2] }));
    assert.deepEqual(await pdfText(fs.readFileSync(deleted)), ["Page 1", "Page 3"]);
    const rotated = env.savedPath(await env.ok("rotate_pages", { path: "영문.pdf", pages: "1", angle: 90 }));
    assert.equal((await PDFDocument.load(fs.readFileSync(rotated))).getPage(0).getRotation().angle, 90);
    // 이름이 겹치면 번호를 붙인다
    assert.notEqual(deleted, rotated);
    assert.match(rotated, /\(AI 수정 \d\)\.pdf$/);
    assert.deepEqual(fs.readFileSync(path.join(env.pdfs, "영문.pdf")), original, "원본은 그대로");
    const overwrite = await env.call("delete_pages", { path: "영문.pdf", pages: "1", output: "영문.pdf" });
    assert.equal(overwrite.error, true);
    assert.match(overwrite.text, /덮어쓰지 않아요/);
    const existing = await env.call("delete_pages", { path: "영문.pdf", pages: "1", output: path.basename(deleted) });
    assert.match(existing.text, /이미 있어요/);
    assert.match((await env.call("delete_pages", { path: "영문.pdf", pages: "1-3" })).text, /모두 지울 수는 없어요/);
  } finally {
    env.cleanup();
  }
});

test("MCP: 글 상자·도장·쪽 번호를 넣고, 앱에서 다시 고칠 수 있게 저장한다", async () => {
  const env = await setup();
  try {
    createStampStore(path.join(env.userDataDir, "stamps")).add({ name: "회사 도장", bytes: makePng(40, 40) });
    assert.match(await env.ok("list_stamps"), /회사 도장 \(40×40px\)/);
    const withText = env.savedPath(await env.ok("add_text", { path: "계획서.pdf", page: 1, text: "AI가 넣은 글", x: 72, y: 60, size: 14, bold: true, color: "#c92a2a" }));
    const stamped = env.savedPath(await env.ok("add_stamp", { path: withText, at_text: "(인)", stamp: "회사" }));
    const numbered = env.savedPath(await env.ok("add_page_numbers", { path: stamped, format: "total" }));
    // 앞에서 만든 파일을 다시 고치면 번호만 올린다
    assert.equal(path.basename(numbered), "계획서 (AI 수정 3).pdf");
    const bytes = fs.readFileSync(numbered);
    assert.match((await pdfText(bytes))[0], /AI가 넣은 글/);
    const restored = await restoreEdits(new Uint8Array(bytes));
    const items = restored.pages.find((entry) => entry.index === 0).items;
    assert.ok(items.some((item) => item.type === "text" && item.text === "AI가 넣은 글" && item.bold && item.lines.length === 1), "글 상자가 되살아난다");
    assert.ok(items.some((item) => item.type === "image"), "도장이 되살아난다");
    assert.ok(items.some((item) => item.tag === "page-number" && /^1 \/ \d+$/.test(item.text)), "쪽 번호");
    // 쪽 번호를 다시 넣으면 앞의 것을 바꾼다
    const again = env.savedPath(await env.ok("add_page_numbers", { path: numbered, format: "korean" }));
    const reItems = (await restoreEdits(new Uint8Array(fs.readFileSync(again)))).pages.find((entry) => entry.index === 0).items;
    assert.deepEqual(reItems.filter((item) => item.tag === "page-number").map((item) => item.text), ["1쪽"]);
    assert.equal((await env.call("add_stamp", { path: "계획서.pdf", at_text: "없는 글자" })).error, true);
    assert.equal((await env.call("add_text", { path: "계획서.pdf", page: 1, text: "x", x: 1, y: 1, font: "comic" })).error, true);
  } finally {
    env.cleanup();
  }
});

test("MCP: 원래 글자 고치기 — PDF에서 지우고 같은 자리에 다시 쓴다", async () => {
  const env = await setup();
  try {
    const before = await env.ok("read_pdf_text", { path: "계획서.pdf" });
    assert.match(before, /파이썬 기초/);
    const result = await env.ok("replace_text", { path: "계획서.pdf", find: "파이썬 기초", replace: "웹 프로그래밍" });
    assert.match(result, /원래 글자를 지우고 같은 자리에 다시 씀/);
    const fixed = env.savedPath(result);
    const text = (await pdfText(fs.readFileSync(fixed))).join("\n");
    assert.match(text, /웹 프로그래밍/);
    assert.doesNotMatch(text, /파이썬 기초/, "원래 글자는 PDF에서 지워졌다");
    // 고친 줄은 글 상자로 되살아나고, 다시 고치면 그 글 상자를 바꾼다
    const again = await env.ok("replace_text", { path: fixed, find: "웹 프로그래밍", replace: "데이터 시각화" });
    assert.match(again, /글 상자/);
    const restored = await restoreEdits(new Uint8Array(fs.readFileSync(env.savedPath(again))));
    const texts = restored.pages.flatMap((entry) => entry.items.filter((item) => item.type === "text").map((item) => item.text));
    assert.ok(texts.includes("데이터 시각화"));
    assert.ok(!texts.includes("웹 프로그래밍"));
    // 여러 곳에 있으면 정하게 한다
    const many = await env.call("replace_text", { path: "영문.pdf", find: "Page", replace: "Side" });
    assert.equal(many.error, true);
    assert.match(many.text, /3곳/);
    const all = env.savedPath(await env.ok("replace_text", { path: "영문.pdf", find: "Page", replace: "Side", all: true }));
    assert.deepEqual(await pdfText(fs.readFileSync(all)), ["Side 1", "Side 2", "Side 3"]);
  } finally {
    env.cleanup();
  }
});

test("MCP: 편집 제한(보안 설정)만 걸린 PDF도 풀어서 고치고, 여는 암호가 걸린 PDF는 알린다", async () => {
  const env = await setup();
  try {
    fs.copyFileSync(fileURLToPath(new URL("./fixtures/encrypted/aes-256.pdf", import.meta.url)), path.join(env.pdfs, "보안.pdf"));
    fs.copyFileSync(fileURLToPath(new URL("./fixtures/encrypted/aes-128-user.pdf", import.meta.url)), path.join(env.pdfs, "잠금.pdf"));
    assert.match(await env.ok("read_pdf_text", { path: "보안.pdf" }), /둘째 쪽 신청서/);
    const result = await env.ok("replace_text", { path: "보안.pdf", find: "신청서", replace: "확인서" });
    assert.match(result, /보안 설정/);
    const fixed = fs.readFileSync(env.savedPath(result));
    assert.ok(!/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(fixed.toString("latin1")));
    assert.match((await pdfText(fixed))[1], /확인서/);
    // 글 상자 넣기 같은 다른 도구도 결과에 보안 설정이 풀렸다고 알린다
    const added = await env.ok("add_text", { path: "보안.pdf", page: 1, text: "AI가 넣은 글", x: 72, y: 60 });
    assert.match(added, /보안 설정/);
    for (const name of ["aes-128-objstm", "aes-256-r5", "rc4-128", "rc4-40"]) {
      fs.copyFileSync(fileURLToPath(new URL(`./fixtures/encrypted/${name}.pdf`, import.meta.url)), path.join(env.pdfs, `${name}.pdf`));
      assert.match(await env.ok("add_text", { path: `${name}.pdf`, page: 1, text: "AI", x: 72, y: 60 }), /보안 설정/, name);
    }
    const locked = await env.call("read_pdf_text", { path: "잠금.pdf" });
    assert.equal(locked.error, true);
    assert.match(locked.text, /여는 암호/);
  } finally {
    env.cleanup();
  }
});

test("MCP: 글 토막의 겹친 띄어쓰기는 한 칸으로 (제어 문자로 적힌 띄어쓰기 글자를 바꾼 자리)", async () => {
  const { segmentsOf } = await import("../desktop/mcp/pdfTools.mjs");
  const run = (str, x) => ({ str, x, y: 90, w: str.length * 10, h: 10, size: 10, vertical: false, baseline: 100, fontFamily: "" });
  const [segment] = segmentsOf([run("아이디어  기획서", 50)]);
  assert.equal(segment.text, "아이디어 기획서");
  // 지울 자리(글자 번호)는 그대로 원래 글자를 가리킨다
  assert.equal(segment.chars[segment.offsets[5]].ch, "기");
});

// ── 폴더 허락 (request_folder_access → 앱이 사용자에게 묻는다) ──

/** 가짜 앱 통로: 켜져 있는지와 답을 정한다 */
const fakeBridge = ({ running = true, answer } = {}) => {
  const calls = [];
  return {
    calls,
    current: async () => (running ? { pipe: "가짜", token: "가짜" } : null),
    call: async (method, params, options) => {
      calls.push({ method, params, options });
      return answer(params);
    },
  };
};

test("MCP: request_folder_access — 이미 볼 수 있으면 바로, 앱이 꺼져 있으면 켜 달라고, 허락·거절", async () => {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-outside-"));
  const outsideFile = path.join(outsideDir, "신청서.pdf");
  fs.copyFileSync(FIXTURE, outsideFile);
  try {
    // 이미 등록된 폴더(그 안의 파일)는 앱에 묻지 않는다
    const already = fakeBridge({ answer: () => assert.fail("묻지 않아야 한다") });
    let env = await setup({ bridge: already });
    assert.match(await env.ok("request_folder_access", { path: path.join(env.pdfs, "계획서.pdf") }), /이미 볼 수 있어요/);
    env.cleanup();

    // 앱이 꺼져 있으면 켜 달라고 하고, 아무것도 더하지 않는다
    env = await setup({ bridge: fakeBridge({ running: false, answer: () => assert.fail() }) });
    const off = await env.call("request_folder_access", { path: outsideFile });
    assert.equal(off.error, true);
    assert.match(off.text, /wepdf가 꺼져 있어서/);
    assert.match(off.text, /AI가 볼 PDF 폴더…/);
    assert.equal((await env.call("read_pdf_text", { path: outsideFile })).error, true);
    env.cleanup();

    // 허락: 파일을 주면 그 폴더를 묻고, 앱이 설정에 더한 뒤로는 그 폴더의 파일을 다룬다
    let userDataDir;
    const granting = fakeBridge({
      answer: (params) => {
        const settingsFile = path.join(userDataDir, "settings.json");
        const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
        fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, aiFolders: [...settings.aiFolders, params.path] }));
        return { folder: params.path, granted: true };
      },
    });
    env = await setup({ bridge: granting });
    userDataDir = env.userDataDir;
    const granted = await env.ok("request_folder_access", { path: outsideFile, reason: "도장을 찍으려고" });
    assert.match(granted, /사용자가 허락했어요/);
    assert.equal(granting.calls[0].method, "requestFolderAccess");
    assert.equal(granting.calls[0].params.path, fs.realpathSync.native(outsideDir), "파일이 아니라 그 파일이 든 폴더를 묻는다");
    assert.equal(granting.calls[0].params.reason, "도장을 찍으려고");
    assert.match(await env.ok("read_pdf_text", { path: outsideFile, pages: "1" }), /교육 운영 계획서/);
    env.cleanup();

    // 거절: 오류로 알리고 폴더는 그대로 막혀 있다
    env = await setup({ bridge: fakeBridge({ answer: (params) => ({ folder: params.path, granted: false }) }) });
    const denied = await env.call("request_folder_access", { path: outsideDir });
    assert.equal(denied.error, true);
    assert.match(denied.text, /사용자가 거절했어요/);
    assert.equal((await env.call("read_pdf_text", { path: outsideFile })).error, true);
    env.cleanup();

    // 답이 늦으면: 묻는 창은 그대로 두고 다시 불러 확인하라고 한다
    const { BridgeError } = await import("../desktop/mcp/bridge.mjs");
    env = await setup({ bridge: fakeBridge({ answer: () => Promise.reject(new BridgeError("늦음", "TIMEOUT")) }) });
    const late = await env.call("request_folder_access", { path: outsideDir });
    assert.equal(late.error, true);
    assert.match(late.text, /아직 답하지 않았어요[\s\S]*다시 불러/);
    env.cleanup();
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("앱 쪽 폴더 허락: 허락할 때만 더하고, 같은 폴더를 다시 부탁하면 묻는 창을 또 띄우지 않는다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-access-"));
  try {
    const a = path.join(root, "가");
    const b = path.join(root, "나");
    fs.mkdirSync(a);
    fs.mkdirSync(path.join(a, "속"));
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(b, "문서.pdf"), "x");
    let folders = [a];
    const asked = [];
    let answer = false;
    let release;
    const access = createFolderAccess({
      getFolders: () => folders,
      setFolders: (next) => {
        folders = next;
      },
      ask: (folder, reason) => {
        asked.push({ folder, reason });
        return new Promise((resolve) => {
          release = () => resolve(answer);
        });
      },
    });
    // 이미 등록된 폴더 안은 묻지 않는다
    assert.deepEqual(await access.request({ path: path.join(a, "속") }), { folder: fs.realpathSync.native(path.join(a, "속")), granted: true, already: true });
    // 상대 경로는 받지 않는다
    await assert.rejects(access.request({ path: "나" }), /절대 경로/);
    // 거절하면 더하지 않는다. 까닭의 줄바꿈·보이지 않는 글자는 걷어 낸다
    const first = access.request({ path: path.join(b, "문서.pdf"), reason: "도장\n찍기‮" });
    const again = access.request({ path: b });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(asked.length, 1, "같은 폴더는 한 번만 묻는다");
    assert.equal(asked[0].folder, fs.realpathSync.native(b));
    assert.equal(asked[0].reason, "도장 찍기");
    release();
    assert.equal((await first).granted, false);
    assert.equal((await again).granted, false);
    assert.deepEqual(folders, [a]);
    // 허락하면 더한다
    answer = true;
    const granted = access.request({ path: b });
    await new Promise((resolve) => setImmediate(resolve));
    release();
    assert.equal((await granted).granted, true);
    assert.deepEqual(folders, [a, fs.realpathSync.native(b)]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("MCP ↔ 앱 통로(aiBridge): 열쇠가 맞아야 하고, request_folder_access가 앱의 묻는 창까지 간다", async () => {
  const env = await setup({ askTimeoutMs: 5000 });
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-outside-"));
  let bridge;
  try {
    const settingsFile = path.join(env.userDataDir, "settings.json");
    const readFolders = () => JSON.parse(fs.readFileSync(settingsFile, "utf8")).aiFolders;
    const asked = [];
    const access = createFolderAccess({
      getFolders: readFolders,
      setFolders: (folders) => fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, "utf8")), aiFolders: folders })),
      ask: async (folder) => {
        asked.push(folder);
        return true;
      },
    });
    bridge = startBridge({ userDataDir: env.userDataDir, handlers: { ping: async () => ({}), requestFolderAccess: (params) => access.request(params) } });
    await bridge.ready;
    fs.writeFileSync(path.join(env.userDataDir, "ai-session.json"), JSON.stringify({ pid: process.pid, pipe: bridge.pipe, token: bridge.token, documents: [] }));
    // 열쇠가 틀리면 받지 않는다
    const { callApp } = await import("../desktop/mcp/bridge.mjs");
    await assert.rejects(callApp({ pipe: bridge.pipe, token: "틀림" }, "ping"), /열쇠가 맞지 않아요/);
    assert.match(await env.ok("request_folder_access", { path: outsideDir }), /사용자가 허락했어요/);
    assert.deepEqual(asked, [fs.realpathSync.native(outsideDir)]);
    assert.ok(readFolders().includes(fs.realpathSync.native(outsideDir)));
  } finally {
    bridge?.stop();
    fs.rmSync(outsideDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test("MCP: render_page — 앱이 그린 쪽 그림을 image로 돌려주고, 앱이 꺼져 있으면 여는 방법을 알린다", async () => {
  const calls = [];
  const bridge = {
    running: true,
    current: async () => (bridge.running ? { pipe: "가짜", token: "가짜" } : null),
    call: async (method, params) => {
      calls.push({ method, params });
      return { png: "iVBORw0KGgo=", width: 1400, height: 990, pageCount: 3, pageWidth: 600, pageHeight: 424, scale: 1400 / 600, area: params.crop || { x: 0, y: 0, w: 600, h: 424 } };
    },
  };
  const env = await setup({ bridge });
  try {
    await env.server.handle({ jsonrpc: "2.0", id: 900, method: "tools/call", params: { name: "render_page", arguments: { path: "영문.pdf", page: 2, crop: { x: 10, y: 20, w: 100, h: 50 } } } });
    const result = env.messages.find((message) => message.id === 900).result;
    assert.equal(result.isError, undefined);
    assert.deepEqual(result.content[0], { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" });
    assert.match(result.content[1].text, /영문\.pdf 2쪽 중 \[x=10 y=20 w=100 h=50\]/);
    assert.match(result.content[1].text, /1px = 0\.429pt/);
    assert.equal(calls[0].method, "renderPage");
    assert.equal(calls[0].params.page, 2);
    assert.ok(path.isAbsolute(calls[0].params.path));
    assert.match((await env.call("render_page", { path: "영문.pdf", crop: { x: 1 } })).text, /crop: \{ x, y, w, h \}/);
    assert.match((await env.call("render_page", { path: FIXTURE })).text, /AI가 볼 수 있는 폴더 밖/);
    bridge.running = false;
    const off = await env.call("render_page", { path: "영문.pdf" });
    assert.equal(off.error, true);
    assert.match(off.text, /open_in_wepdf로 이 파일을 열면/);
  } finally {
    env.cleanup();
  }
});

test("MCP: 긴 PDF는 쪽 단위로 끊어 읽고 이어 읽을 쪽을 알려 주며, 진행 알림을 보낸다", async () => {
  const env = await setup();
  try {
    // 쪽마다 긴 글이 든 60쪽 PDF (글 30,000자를 넘는다)
    const doc = await PDFDocument.create();
    const { StandardFonts } = await import("pdf-lib");
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 60; i += 1) {
      const page = doc.addPage([600, 800]);
      for (let line = 0; line < 20; line += 1) page.drawText(`Page ${i + 1} line ${line + 1} lorem ipsum dolor sit amet`, { x: 20, y: 760 - line * 30, size: 10, font });
    }
    fs.writeFileSync(path.join(env.pdfs, "긴 문서.pdf"), await doc.save());
    await env.server.handle({ jsonrpc: "2.0", id: 700, method: "tools/call", params: { name: "read_pdf_text", arguments: { path: "긴 문서.pdf" }, _meta: { progressToken: "읽기" } } });
    const text = env.messages.find((message) => message.id === 700).result.content[0].text;
    assert.ok(text.length <= 24_000, `${text.length}자`);
    const shown = /글이 길어서 (\d+)쪽까지만 보였어요 \(고른 60쪽 중\)\. 이어서 읽으려면 pages: "(\d+)-60"/.exec(text);
    assert.ok(shown, text.slice(-300));
    assert.equal(Number(shown[2]), Number(shown[1]) + 1);
    assert.ok(text.includes(`## ${shown[1]}쪽`) && !text.includes(`## ${shown[2]}쪽`));
    const progress = env.messages.filter((message) => message.method === "notifications/progress");
    assert.ok(progress.length >= 1);
    assert.equal(progress[0].params.progressToken, "읽기");
    assert.equal(progress[0].params.total, 60);
    // 이어 읽기: 알려 준 pages로 계속 부르면 마지막 쪽까지 읽는다 (매번 24,000자 안)
    let pages = `${shown[2]}-60`;
    let last = "";
    for (let round = 0; round < 5 && pages; round += 1) {
      last = await env.ok("read_pdf_text", { path: "긴 문서.pdf", pages });
      assert.ok(last.length <= 24_000, `${last.length}자`);
      pages = /이어서 읽으려면 pages: "([^"]+)"/.exec(last)?.[1];
    }
    assert.match(last, /## 60쪽/);
  } finally {
    env.cleanup();
  }
});

test("MCP: 못 찾으면 다음에 할 일을 알린다 (비슷한 파일 이름, 띄어쓰기만 다른 글)", async () => {
  const env = await setup();
  try {
    const missing = await env.call("pdf_info", { path: "계획.pdf" });
    assert.equal(missing.error, true);
    assert.match(missing.text, /같은 폴더의 비슷한 파일: 계획서\.pdf/);
    assert.match((await env.call("pdf_info", { path: "없는파일.pdf" })).text, /list_pdfs로 파일 이름을 확인/);
    const spacing = await env.call("replace_text", { path: "계획서.pdf", find: "2026년교육 운영계획서", replace: "바꿈" });
    assert.equal(spacing.error, true);
    assert.match(spacing.text, /띄어쓰기를 빼면 맞는 줄이 있어요[\s\S]*1쪽: 2026년 교육 운영 계획서/);
    const stamp = await env.call("add_stamp", { path: "계획서.pdf", at_text: "( 인 )", image_path: "없음.png" });
    assert.equal(stamp.error, true);
  } finally {
    env.cleanup();
  }
});

test("MCP: add_text — after_text로 칸 이름 바로 오른쪽에, width로 칸 너비에 맞춰 줄 바꾸기", async () => {
  const env = await setup();
  try {
    const text = await env.ok("add_text", { path: "계획서.pdf", after_text: "1단계", text: "홍길동" });
    const box = /1쪽 \[x=([\d.]+) y=([\d.]+) w=([\d.]+) h=([\d.]+)\]에 글 상자\(([\d.]+)pt\)/.exec(text);
    assert.ok(box, text);
    // "1단계" [x=87 y=260.1 w=26.8 h=10.5] 오른쪽 6pt, 같은 줄 높이, 같은 글자 크기
    assert.ok(Math.abs(Number(box[1]) - (87 + 26.8 + 6)) < 1.5, box[1]);
    const middle = Number(box[2]) + Number(box[4]) / 2;
    assert.ok(Math.abs(middle - (260.1 + 10.5 / 2)) < 3, `가운데 ${middle}`);
    assert.ok(Number(box[5]) >= 9 && Number(box[5]) <= 12, `글자 크기 ${box[5]}`);
    const wrapped = await env.ok("add_text", { path: "계획서.pdf", page: 1, x: 80, y: 420, width: 120, size: 10, text: "제주에서 진행하는 인공지능 교육 프로그램의 운영 계획을 담은 문서입니다" });
    const lines = Number(/(\d+)줄로 나눴어요/.exec(wrapped)?.[1]);
    assert.ok(lines >= 3, wrapped);
    const width = Number(/\[x=[\d.]+ y=[\d.]+ w=([\d.]+)/.exec(wrapped)[1]);
    assert.ok(width <= 121, `너비 ${width}`);
    const missing = await env.call("add_text", { path: "계획서.pdf", after_text: "없는 칸", text: "x" });
    assert.equal(missing.error, true);
    assert.match(missing.text, /찾지 못했어요/);
    assert.match((await env.call("add_text", { path: "계획서.pdf", page: 1, text: "x" })).text, /after_text를 쓰세요/);
  } finally {
    env.cleanup();
  }
});

test("MCP: read_pdf_text에 PDF 주석(메모)도 나온다", async () => {
  const env = await setup();
  try {
    const { PDFName, PDFHexString } = await import("pdf-lib");
    const doc = await PDFDocument.load(fs.readFileSync(path.join(env.pdfs, "영문.pdf")));
    const page = doc.getPage(0);
    const note = doc.context.register(
      doc.context.obj({ Type: "Annot", Subtype: "Text", Rect: [100, 300, 120, 320], Contents: PDFHexString.fromText("날짜를 확인해 주세요"), T: PDFHexString.fromText("김위니") })
    );
    page.node.set(PDFName.of("Annots"), doc.context.obj([note]));
    fs.writeFileSync(path.join(env.pdfs, "메모.pdf"), await doc.save());
    const text = await env.ok("read_pdf_text", { path: "메모.pdf", pages: "1", positions: true });
    assert.match(text, /\[x=100 y=80 w=\d+ h=\d+\] \[메모 · 김위니\] 날짜를 확인해 주세요/);
  } finally {
    env.cleanup();
  }
});

test("글 상자 줄 바꿈(wrapText): 띄어쓰기에서 먼저, 긴 낱말은 글자 단위로, 빈 줄과 \n은 그대로", async () => {
  const { wrapText } = await import("../desktop/mcp/pdfTools.mjs");
  const { lineWidth } = await import("../desktop/mcp/textLayout.mjs");
  const style = { font: "noto", size: 10, bold: false };
  const width = (text) => lineWidth(text, style.font, style.bold) * style.size;
  const wrapped = wrapText("제주에서 진행하는 인공지능 교육 프로그램의 운영 계획\n\n둘째 문단", 80, style);
  const lines = wrapped.split("\n");
  assert.ok(lines.length >= 4, wrapped);
  assert.ok(lines.every((line) => width(line) <= 80 + 0.01), wrapped);
  assert.ok(lines.includes(""), "빈 줄은 그대로");
  assert.equal(lines.at(-1), "둘째 문단");
  // 띄어쓰기가 없는 긴 낱말은 글자 단위로 끊는다
  const long = wrapText("가나다라마바사아자차카타파하가나다라마바사", 40, style).split("\n");
  assert.ok(long.length >= 3 && long.every((line) => width(line) <= 40 + 0.01), long.join("|"));
  assert.equal(long.join(""), "가나다라마바사아자차카타파하가나다라마바사");
  // 앞 낱말 뒤에 오는 긴 낱말(주소 등)도 끊는다
  const url = wrapText("가 https://example.com/very/long/path/that/does/not/fit 끝", 80, style).split("\n");
  assert.ok(url.every((line) => width(line) <= 80 + 0.01), url.join("|"));
});

test("AI 통로 이름은 켤 때마다 바뀌고(짐작할 수 없게), 실제로 연 뒤에만 listening이다", async () => {
  const { pipePath } = require("../desktop/main/aiBridge.cjs");
  const a = pipePath("C:\사용자\데이터", "win32");
  const b = pipePath("C:\사용자\데이터", "win32");
  assert.notEqual(a, b);
  assert.ok(a.startsWith(String.raw`\\.\pipe\wepdf-`), a);
  assert.match(a, /wepdf-[0-9a-f]{12}-[0-9a-f]{24}$/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-pipe-"));
  const bridge = startBridge({ userDataDir: root, handlers: { ping: async () => ({}) } });
  assert.equal(bridge.listening, false, "열기 전에는 아니다");
  await bridge.ready;
  assert.equal(bridge.listening, true);
  bridge.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test("넓은 폴더 경고: 드라이브 전체, 사용자 폴더, 그 윗 폴더(C:\Users)는 넓다 (대소문자 무시)", () => {
  const { isWideFolder } = require("../desktop/main/folderAccess.cjs");
  const home = path.join(os.homedir());
  assert.equal(isWideFolder(path.parse(home).root, home), true);
  assert.equal(isWideFolder(home, home), true);
  assert.equal(isWideFolder(path.dirname(home), home), true, "사용자 폴더의 윗 폴더");
  if (process.platform === "win32") assert.equal(isWideFolder(path.dirname(home).toUpperCase(), home), true);
  assert.equal(isWideFolder(path.join(home, "Documents", "PDF"), home), false);
});

test("결과 크기는 한글을 무겁게 센다 (한글 1만 자쯤에서 끊는다)", async () => {
  const { textCost } = await import("../desktop/mcp/pdfTools.mjs");
  assert.equal(textCost("abc"), 3);
  assert.equal(textCost("가나"), 6);
  const env = await setup();
  try {
    // 쪽마다 한글 글이 많은 40쪽 PDF (한글 글꼴로 글 상자를 넣어 만든다)
    const { buildPdf } = await import("./helpers.mjs");
    const line = "가나다라마바사아자차카타파하".repeat(3);
    const pages = Array.from({ length: 40 }, (_, i) => ({
      src: null,
      rotate: 0,
      view: [0, 0, 595, 842],
      items: Array.from({ length: 12 }, (__, k) => ({ id: `t${i}-${k}`, type: "text", text: line, font: "noto", size: 9, color: "#000000", cx: 300, cy: 40 + k * 60, nw: 560, nh: 14, rot: 0, lines: [{ text: line, x: 0, y: 11 }] })),
    }));
    fs.writeFileSync(path.join(env.pdfs, "한글.pdf"), await buildPdf({ sources: new Map(), primary: null, pages, keepEditable: false }));
    const text = await env.ok("read_pdf_text", { path: "한글.pdf" });
    assert.ok(textCost(text) < 32_000, `무게 ${textCost(text)}`);
    assert.match(text, /글이 길어서 \d+쪽까지만 보였어요/);
  } finally {
    env.cleanup();
  }
});

// 결과 글 상한 (Claude Code는 결과가 기본 25,000토큰을 넘으면 통째로 버린다): 어느 도구든 24,000자를 넘지 않고, 이어 볼 법을 알린다
test("결과 상한: 긴 PDF 목록은 24,000자 안에서 끊고 from으로 이어 보면 모든 파일이 나온다", async () => {
  const env = await setup();
  try {
    // 경로가 긴 PDF 300개 (목록이 4만 자를 넘는다)
    const deep = path.join(env.pdfs, "아주 긴 폴더 이름 ".repeat(4).trim());
    fs.mkdirSync(deep);
    const bytes = await makePdf({ sizes: [[200, 200]] });
    const names = Array.from({ length: 300 }, (_, i) => `보고서-${String(i + 1).padStart(3, "0")}-${"x".repeat(60)}.pdf`);
    for (const name of names) fs.writeFileSync(path.join(deep, name), bytes);
    const seen = new Set();
    let from;
    for (let round = 0; round < 10; round += 1) {
      const text = await env.ok("list_pdfs", from ? { from } : {});
      assert.ok(text.length <= 24_000, `${text.length}자`);
      for (const name of names) if (text.includes(name)) seen.add(name);
      const next = /이어 보려면 from: (\d+)/.exec(text);
      if (!next) break;
      assert.ok(!from || Number(next[1]) > from);
      from = Number(next[1]);
    }
    assert.ok(from, "한 번에 다 보이지 않아야 한다");
    assert.equal(seen.size, names.length);
    assert.match((await env.call("list_pdfs", { from: 9999 })).text, /from을 \d+ 이하로/);
  } finally {
    env.cleanup();
  }
});

test("결과 상한: 칸이 아주 많은 양식은 24,000자 안에서 끊고 from으로 이어 본다. 고를 것이 많은 칸은 앞부분만", async () => {
  const env = await setup();
  try {
    const doc = await PDFDocument.create();
    const form = doc.getForm();
    const page = doc.addPage([595, 842]);
    const count = 400;
    for (let i = 0; i < count; i += 1) {
      const field = form.createTextField(`applicant.section${Math.floor(i / 20)}.field-${String(i + 1).padStart(3, "0")}-${"n".repeat(40)}`);
      field.addToPage(page, { x: 20 + (i % 20) * 28, y: 20 + Math.floor(i / 20) * 40, width: 24, height: 14 });
    }
    const countries = form.createDropdown("country");
    countries.addOptions(Array.from({ length: 300 }, (_, i) => `Country ${i + 1}`));
    countries.addToPage(page, { x: 20, y: 820, width: 200, height: 16 });
    fs.writeFileSync(path.join(env.pdfs, "칸 많은 서식.pdf"), await doc.save());
    const first = await env.ok("list_form_fields", { path: "칸 많은 서식.pdf" });
    assert.ok(first.length <= 24_000, `${first.length}자`);
    const next = /이어 보려면 from: (\d+)/.exec(first);
    assert.ok(next, first.slice(-300));
    const seen = new Set([...first.matchAll(/field-(\d{3})/g)].map((match) => match[1]));
    let from = Number(next[1]);
    let sawCountry = /] country/.test(first);
    for (let round = 0; round < 10 && from; round += 1) {
      const text = await env.ok("list_form_fields", { path: "칸 많은 서식.pdf", from });
      assert.ok(text.length <= 24_000, `${text.length}자`);
      for (const match of text.matchAll(/field-(\d{3})/g)) seen.add(match[1]);
      if (/] country/.test(text)) assert.match(text, /"Country 40" … 외 260개/), (sawCountry = true);
      from = Number(/이어 보려면 from: (\d+)/.exec(text)?.[1] || 0);
    }
    assert.equal(seen.size, count);
    assert.ok(sawCountry, "고를 것이 많은 칸도 나온다");
  } finally {
    env.cleanup();
  }
});

test("결과 상한: 그래도 넘친 결과 글은 서버가 줄 경계에서 24,000자 안으로 자르고 좁히는 법을 알린다", () => {
  const { limitText, RESULT_LIMIT } = require("../desktop/mcp/server.cjs");
  assert.equal(RESULT_LIMIT, 24_000);
  assert.equal(limitText("짧은 글"), "짧은 글");
  const line = `${"가".repeat(99)}\n`;
  const long = line.repeat(400);
  const cut = limitText(long);
  assert.ok(cut.length <= RESULT_LIMIT, `${cut.length}자`);
  const [body, note] = cut.split("\n…");
  assert.ok(body.split("\n").every((part) => part === "가".repeat(99)), "줄 가운데서 자르지 않는다");
  assert.match(note, /40,000자 중 앞 [\d,]+자만 보였어요\. path·folder·pages·from으로 좁혀/);
  // 줄바꿈이 없는 아주 긴 한 줄도 자른다
  assert.ok(limitText("a".repeat(50_000)).length <= RESULT_LIMIT);
});

test("결과 상한: 영문으로만 된 긴 쪽 하나도 24,000자를 넘지 않고, 줄 경계에서 자른다", async () => {
  const { cutToBudget, MAX_CHARS } = await import("../desktop/mcp/pdfTools.mjs");
  const text = Array.from({ length: 2000 }, (_, i) => `line ${i} lorem ipsum dolor sit amet`).join("\n");
  const cut = cutToBudget(text);
  assert.ok(cut.length <= MAX_CHARS && MAX_CHARS < 24_000);
  assert.ok(text.startsWith(`${cut}\n`), "줄 경계");
  assert.equal(cutToBudget("짧다"), "짧다");
});

// ── 그림·도형·차트·덧붙인 것 고치기 ──

const itemsOf = async (file, index = 0) => (await restoreEdits(new Uint8Array(fs.readFileSync(file)))).pages.find((entry) => entry.index === index).items;
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

test("MCP: add_stamp image_base64 — 그림을 넣고, PNG·JPEG가 아니거나 큰 것은 PNG 안내와 함께 거절한다", async () => {
  const env = await setup();
  try {
    const out = env.savedPath(await env.ok("add_stamp", { path: "영문.pdf", page: 1, x: 40, y: 60, width: 80, image_base64: `data:image/png;base64,${b64(makePng(30, 15))}` }));
    const items = await itemsOf(out);
    const image = items.find((item) => item.type === "image");
    assert.ok(image && Math.abs(image.nw - 80) < 0.01 && Math.abs(image.nh - 40) < 0.01);
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(40)]);
    assert.match((await env.call("add_stamp", { path: "영문.pdf", page: 1, x: 1, y: 1, image_base64: b64(webp) })).text, /WEBP.*PNG로 바꿔/);
    fs.writeFileSync(path.join(env.pdfs, "그림.gif"), "GIF89a");
    assert.match((await env.call("add_stamp", { path: "영문.pdf", page: 1, x: 1, y: 1, image_path: "그림.gif" })).text, /PNG로 바꿔/);
    assert.equal((await env.call("add_stamp", { path: "영문.pdf", page: 1, x: 1, y: 1, image_base64: "!!!" })).error, true);
    const big = Buffer.alloc(13 * 1024 * 1024, 65).toString("base64");
    assert.match((await env.call("add_stamp", { path: "영문.pdf", page: 1, x: 1, y: 1, image_base64: big })).text, /너무 커요/);
  } finally {
    env.cleanup();
  }
});

test("MCP: images_to_pdf·insert_image_pages — 그림이 A4 쪽이 되고 가로 그림은 가로 쪽이 된다", async () => {
  const env = await setup();
  try {
    fs.writeFileSync(path.join(env.pdfs, "가로.png"), makePng(40, 20));
    const created = env.savedPath(await env.ok("images_to_pdf", { image_paths: ["가로.png"], images_base64: [b64(makePng(20, 40))] }));
    const doc = await PDFDocument.load(fs.readFileSync(created));
    const [a, b] = doc.getPages().map((page) => page.getSize());
    assert.ok(a.width > a.height && b.width < b.height, "가로·세로 방향");
    assert.ok(Math.abs(Math.max(a.width, a.height) - 841.89) < 0.1);
    assert.ok((await itemsOf(created, 1)).some((item) => item.type === "image"));
    const inserted = env.savedPath(await env.ok("insert_image_pages", { path: "영문.pdf", after_page: 1, images_base64: [b64(makePng(10, 10))] }));
    const sizes = (await PDFDocument.load(fs.readFileSync(inserted))).getPages().map((page) => page.getSize());
    assert.equal(sizes.length, 4);
    assert.ok(Math.abs(sizes[1].width - 595.28) < 0.1, "2쪽이 그림 쪽");
    assert.ok((await itemsOf(inserted, 1)).some((item) => item.type === "image"));
    assert.equal((await env.call("insert_image_pages", { path: "영문.pdf", after_page: 9, images_base64: [b64(makePng(2, 2))] })).error, true);
    assert.equal((await env.call("images_to_pdf", {})).error, true);
  } finally {
    env.cleanup();
  }
});

test("MCP: add_shape — 사각형·원·선·화살표를 넣고 다시 읽으면 같은 모양이다", async () => {
  const env = await setup();
  try {
    let file = "영문.pdf";
    file = env.savedPath(await env.ok("add_shape", { path: file, page: 1, shape: "rect", x: 50, y: 100, width: 120, height: 60, fill: "#ffe066", color: "#1c4ed8", line_width: 2 }));
    file = env.savedPath(await env.ok("add_shape", { path: file, page: 1, shape: "ellipse", x: 200, y: 100, width: 80, height: 80 }));
    file = env.savedPath(await env.ok("add_shape", { path: file, page: 1, shape: "arrow", x: 50, y: 250, x2: 250, y2: 300, line_width: 3 }));
    file = env.savedPath(await env.ok("add_shape", { path: file, page: 1, shape: "line", x: 50, y: 320, x2: 250, y2: 320 }));
    const items = await itemsOf(file);
    const rect = items.find((item) => item.type === "rect");
    assert.deepEqual([rect.fill, rect.stroke, rect.width, Math.round(rect.nw), Math.round(rect.nh)], ["#ffe066", "#1c4ed8", 2, 120, 60]);
    assert.ok(items.some((item) => item.type === "ellipse"));
    assert.ok(items.some((item) => item.type === "line" && item.arrow && item.width === 3));
    assert.ok(items.some((item) => item.type === "line" && !item.arrow));
    for (const bad of [{ shape: "star" }, { shape: "rect", x: 1, y: 1 }, { shape: "rect", x: 1, y: 1, width: 5, height: 5, line_width: 0 }, { shape: "line", x: 1, y: 1 }, { shape: "rect", x: 1, y: 1, width: 5, height: 5, color: "red" }]) {
      assert.equal((await env.call("add_shape", { path: "영문.pdf", page: 1, ...bad })).error, true, JSON.stringify(bad));
    }
  } finally {
    env.cleanup();
  }
});

test("MCP: list_items·edit_item — 넣은 것을 옮기고 지운다", async () => {
  const env = await setup();
  try {
    const first = env.savedPath(await env.ok("add_shape", { path: "영문.pdf", page: 1, shape: "rect", x: 50, y: 100, width: 120, height: 60 }));
    const withImage = env.savedPath(await env.ok("add_stamp", { path: first, page: 1, x: 10, y: 10, width: 40, image_base64: b64(makePng(10, 10)) }));
    const listing = await env.ok("list_items", { path: withImage });
    const ids = [...listing.matchAll(/번호 (\S+) (사각형|그림·도장)/g)].map((m) => [m[1], m[2]]);
    assert.equal(ids.length, 2, listing);
    const rectId = ids.find(([, kind]) => kind === "사각형")[0];
    const imageId = ids.find(([, kind]) => kind === "그림·도장")[0];
    const moved = env.savedPath(await env.ok("edit_item", { path: withImage, item: rectId, x: 300, y: 200, width: 50, height: 25 }));
    const rect = (await itemsOf(moved)).find((item) => item.id === rectId);
    assert.deepEqual([Math.round(rect.nw), Math.round(rect.nh)], [50, 25]);
    assert.match(await env.ok("list_items", { path: moved, page: 1 }), /x=300 y=200 w=50 h=25/);
    const removed = env.savedPath(await env.ok("edit_item", { path: moved, item: imageId, delete: true }));
    assert.deepEqual((await itemsOf(removed)).map((item) => item.type), ["rect"]);
    assert.equal((await env.call("edit_item", { path: moved, item: "없음", delete: true })).error, true);
    assert.equal((await env.call("edit_item", { path: moved, item: rectId })).error, true);
    assert.match(await env.ok("list_items", { path: "영문.pdf" }), /덧붙인 것.*없어요/);
  } finally {
    env.cleanup();
  }
});

test("MCP: list_items가 차례를 보이고 edit_item의 order가 겹친 차례를 바꾼다", async () => {
  const env = await setup();
  try {
    let file = "영문.pdf";
    for (const x of [50, 70, 90]) file = env.savedPath(await env.ok("add_shape", { path: file, page: 1, shape: "rect", x, y: 100, width: 80, height: 60 }));
    const idsOf = async (path) => (await itemsOf(path)).map((item) => item.id);
    const [a, b, c] = await idsOf(file);
    assert.match(await env.ok("list_items", { path: file }), new RegExp(`번호 ${a} .*차례 1/3`));
    const front = env.savedPath(await env.ok("edit_item", { path: file, item: a, order: "front" }));
    assert.deepEqual(await idsOf(front), [b, c, a]);
    assert.match(await env.ok("list_items", { path: front }), new RegExp(`번호 ${a} .*차례 3/3`));
    const back = env.savedPath(await env.ok("edit_item", { path: front, item: a, order: "back" }));
    assert.deepEqual(await idsOf(back), [a, b, c]);
    const forward = env.savedPath(await env.ok("edit_item", { path: back, item: a, order: "forward" }));
    assert.deepEqual(await idsOf(forward), [b, a, c]);
    const backward = env.savedPath(await env.ok("edit_item", { path: forward, item: c, order: "backward", x: 200, y: 200 }));
    assert.deepEqual(await idsOf(backward), [b, c, a]);
    assert.match(await env.ok("edit_item", { path: backward, item: a, order: "front" }), /그대로/);
    assert.equal((await env.call("edit_item", { path: file, item: a, order: "위" })).error, true);
    assert.equal((await env.call("edit_item", { path: file, item: a, order: "front", delete: true })).error, true);
  } finally {
    env.cleanup();
  }
});

test("MCP: add_chart — 막대·꺾은선 차트가 도형과 글 상자로 들어가고 글자를 읽을 수 있다", async () => {
  const env = await setup();
  try {
    const bar = env.savedPath(await env.ok("add_chart", { path: "영문.pdf", page: 1, chart: "bar", title: "월별 매출", labels: ["1월", "2월", "3월"], series: [{ name: "매출", values: [10, 25, 18] }], x: 40, y: 60, width: 320, height: 220 }));
    const items = await itemsOf(bar);
    assert.equal(items.filter((item) => item.type === "rect" && item.fill === "#1c4ed8").length, 3 + 1, "막대 3개 + 범례 1개");
    const texts = items.filter((item) => item.type === "text").map((item) => item.text);
    for (const want of ["월별 매출", "1월", "3월", "25", "0"]) assert.ok(texts.includes(want), want);
    assert.match((await pdfText(fs.readFileSync(bar)))[0], /월별 매출/);
    const line = env.savedPath(await env.ok("add_chart", { path: bar, page: 1, chart: "line", labels: ["a", "b", "c"], series: [{ name: "A", values: [1, -2, 3] }, { name: "B", values: [2, 2, 2] }], x: 40, y: 320, width: 320, height: 200 }));
    assert.equal((await itemsOf(line)).filter((item) => item.type === "ink").length, 2);
    assert.equal((await env.call("add_chart", { path: "영문.pdf", page: 1, labels: ["a"], series: [{ values: [1, 2] }], x: 1, y: 1 })).error, true);
    assert.equal((await env.call("add_chart", { path: "영문.pdf", page: 1, chart: "pie", labels: ["a"], series: [{ values: [1] }], x: 1, y: 1 })).error, true);
  } finally {
    env.cleanup();
  }
});

test("차트 표 읽기(parseChartTable)·눈금(niceTicks)", async () => {
  const { parseChartTable, niceTicks } = await import("../desktop/renderer/lib/chartMath.js");
  const table = parseChartTable("항목, 서울, 부산\n1월, 1,2\n2월\t3\t4");
  assert.deepEqual(table.labels, ["1월", "2월"]);
  assert.deepEqual(table.series.map((row) => [row.name, row.values.join()]), [["서울", "1,3"], ["부산", "2,4"]]);
  assert.match(parseChartTable("1월, 가").error, /숫자가 아니에요/);
  assert.ok(parseChartTable("").error);
  assert.deepEqual(niceTicks(0, 300), [0, 100, 200, 300]);
  assert.deepEqual(niceTicks(-2, 8), [-5, 0, 5, 10]);
});

test("MCP: 좌표에 null·빈 글자를 주면 0으로 읽지 않고 값이 없다는 오류를 낸다", async () => {
  const env = await setup();
  try {
    for (const bad of [{ x: null, y: null }, { x: "", y: "" }, { x: "  ", y: 10 }]) {
      const result = await env.call("add_text", { path: "계획서.pdf", page: 1, text: "x", ...bad });
      assert.equal(result.error, true, JSON.stringify(bad));
    }
    // 숫자 글은 그대로 받는다
    assert.equal((await env.call("add_text", { path: "계획서.pdf", page: 1, text: "x", x: "72", y: "60" })).error, false);
  } finally {
    env.cleanup();
  }
});

test("MCP: 원본이 있는 'AI 수정' 사본은 목록·찾기에서 접는다", async () => {
  const env = await setup();
  try {
    fs.copyFileSync(path.join(env.pdfs, "영문.pdf"), path.join(env.pdfs, "영문 (AI 수정).pdf"));
    fs.copyFileSync(path.join(env.pdfs, "영문.pdf"), path.join(env.pdfs, "영문 (AI 수정 2).pdf"));
    // 원본이 없는 사본은 그대로 보인다
    fs.copyFileSync(path.join(env.pdfs, "영문.pdf"), path.join(env.pdfs, "고아 (AI 수정).pdf"));
    const list = await env.ok("list_pdfs");
    assert.ok(!list.includes("영문 (AI 수정"));
    assert.ok(list.includes("고아 (AI 수정).pdf"));
    assert.match(list, /AI 수정 사본 2개는 원본이 있어 접었어요/);
    const found = await env.ok("search_pdfs", { query: "page 3" });
    assert.ok(!found.includes("영문 (AI 수정"));
    assert.match(found, /AI 수정 사본 2개는 원본이 있어 찾지 않았어요/);
  } finally {
    env.cleanup();
  }
});

test("MCP: 돌린 쪽에서 글자를 바꿔도 새 글은 원래 줄과 같은 방향(기본 틀 rot 0)으로 남는다", async () => {
  const env = await setup();
  try {
    const rotated = env.savedPath(await env.ok("rotate_pages", { path: "영문.pdf", angle: 90 }));
    const result = await env.ok("replace_text", { path: rotated, find: "Page 1", replace: "Seite 1" });
    const restored = await restoreEdits(new Uint8Array(fs.readFileSync(env.savedPath(result))));
    const page = restored.pages[0];
    const item = page.items.find((candidate) => candidate.type === "text" && candidate.text.includes("Seite"));
    assert.ok(item, "새 글 상자가 있어야 한다");
    assert.equal(item.rot, 0);
    // 원래 줄은 기본 틀에서 가로였으니 새 글 상자도 가로(너비 > 높이)
    assert.ok(item.nw > item.nh, `${item.nw} x ${item.nh}`);
  } finally {
    env.cleanup();
  }
});
