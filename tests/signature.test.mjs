// 전자서명이 있는 PDF 알리기: 열 때(데스크톱 readPdfBytes), 알림 말, AI 연결 도구 결과
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { makePdf, makeSignedPdf } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { readPdfBytes } = require("../desktop/main/pdfFiles.cjs");
const { signatureOf } = require("../desktop/pdf/decrypt.cjs");
const notices = require("../desktop/pdf/notices.cjs");
const { createServer } = require("../desktop/mcp/server.cjs");

test("전자서명: 값이 든 서명 칸·DocMDP는 서명으로, 빈 서명 칸·보통 PDF는 아니다", async () => {
  const signed = await signatureOf(await makeSignedPdf());
  assert.deepEqual(signed, { signed: true, signatures: 1, certified: false });
  assert.equal((await signatureOf(await makeSignedPdf({ signed: false, certified: true }))).certified, true);
  assert.equal((await signatureOf(await makeSignedPdf({ signed: false }))).signed, false, "빈 서명 칸");
  assert.equal((await signatureOf(await makePdf())).signed, false);
  assert.equal((await readPdfBytes(await makeSignedPdf())).signed, true);
  assert.equal((await readPdfBytes(await makePdf())).signed, false);
});

test("알림 말: 서명이 있으면 다른 이름으로 저장하라고, 편집 제한을 풀었으면 둘 다", () => {
  assert.equal(notices.openNotice({ signed: true }), notices.SIGNED);
  assert.match(notices.SIGNED, /전자서명이 있어요\. 고쳐서 저장하면 서명이 무효가 돼요\. 원본은 그대로 두고 다른 이름으로 저장해요\./);
  assert.equal(notices.openNotice({ unlocked: true, signed: true }), `${notices.UNLOCKED} ${notices.SIGNED}`);
  assert.equal(notices.openNotice({ encrypted: true, signed: true }), notices.LOCKED);
  assert.equal(notices.openNotice({}), null);
  // 화면(App.jsx)도 같은 말을 쓴다
  assert.ok(fs.readFileSync(new URL("../desktop/renderer/App.jsx", import.meta.url), "utf8").includes(notices.SIGNED));
});

test("AI 연결: 서명이 있는 PDF를 고치면 결과에 서명이 무효가 된다고 알리고, pdf_info에도 적는다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-sig-"));
  try {
    const userDataDir = path.join(root, "user");
    const pdfs = path.join(root, "pdfs");
    fs.mkdirSync(userDataDir);
    fs.mkdirSync(pdfs);
    fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [pdfs] }));
    fs.writeFileSync(path.join(pdfs, "계약서.pdf"), await makeSignedPdf());
    const original = fs.readFileSync(path.join(pdfs, "계약서.pdf"));
    const messages = [];
    const server = createServer({ userDataDir, write: (message) => messages.push(message) });
    const call = async (name, args) => {
      const id = messages.length + 1;
      await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      return messages.find((message) => message.id === id).result.content[0].text;
    };
    assert.match(await call("pdf_info", { path: "계약서.pdf" }), /전자서명: 있어요/);
    const result = await call("add_text", { path: "계약서.pdf", page: 1, text: "확인", x: 30, y: 80 });
    assert.match(result, /새 파일로 저장했어요/);
    assert.ok(result.includes(notices.AI_SIGNED));
    assert.deepEqual(fs.readFileSync(path.join(pdfs, "계약서.pdf")), original, "원본(과 그 서명)은 그대로");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
