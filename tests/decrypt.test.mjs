// 암호(보안 설정)가 걸린 PDF 풀기 (desktop/pdf/pdfSecurity.mjs·pdfCrypto.mjs, decrypt.cjs, pdfFiles.readPdfBytes)
// fixtures/encrypted/*.pdf: 한글 글 두 쪽짜리 견본을 보안 방식마다 걸어 둔 것 (편집 암호 'owner-secret',
// 여는 암호: aes-128-user '1234', aes-256-user 'Wn7-privacy-Qx9')
// pdfSecurity.mjs·pdfCrypto.mjs는 웹판이 브라우저(Web Worker)에서 그대로 돌리는 코드다. 여기서는 node:crypto와 맞춰 보고,
// Node 전용 기능(node: 모듈, Buffer)을 쓰지 않는지도 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";
import { buildPdf, readPdf } from "./helpers.mjs";
import crypto from "node:crypto";
import * as pdfCrypto from "../desktop/pdf/pdfCrypto.mjs";
import * as security from "../desktop/pdf/pdfSecurity.mjs";

const require = createRequire(import.meta.url);
const { decryptPdf } = require("../desktop/pdf/decrypt.cjs");
const { readPdfBytes, isEncrypted } = require("../desktop/main/pdfFiles.cjs");

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/encrypted/${name}.pdf`, import.meta.url)));
const OWNER_ONLY = ["rc4-40", "rc4-128", "aes-128-objstm", "aes-256", "aes-256-r5"];
const pdfLib = require("pdf-lib");
const pageTexts = async (bytes) => (await readPdf(bytes)).map((page) => page.texts.map((t) => t.str).join(""));

for (const name of OWNER_ONLY) {
  test(`편집 제한만 걸린 PDF(${name})를 풀면 pdf-lib으로 열고 저장할 수 있다`, async () => {
    const bytes = fixture(name);
    assert.ok(isEncrypted(bytes));
    await assert.rejects(PDFDocument.load(bytes), /encrypted/i, "pdf-lib은 그대로는 못 연다");
    const { bytes: plain, restricted } = await decryptPdf(bytes);
    assert.equal(restricted, true);
    assert.ok(!isEncrypted(plain), "/Encrypt가 빠진다");
    const doc = await PDFDocument.load(plain);
    assert.equal(doc.getPageCount(), 2);
    // 글자열(문서 정보)도 풀린다
    assert.equal(doc.getTitle(), "보안 견본 문서");
    assert.deepEqual(await pageTexts(plain), ["보안 문서 첫째 쪽", "둘째 쪽 신청서 (인)"]);
  });
}

test("여는 암호가 걸린 PDF는 암호가 맞아야 풀린다 (사용자 암호·편집 암호 모두)", async () => {
  const bytes = fixture("aes-128-user");
  await assert.rejects(decryptPdf(bytes), (error) => error.code === "PDF_PASSWORD");
  await assert.rejects(decryptPdf(bytes, { password: "틀림" }), (error) => error.code === "PDF_PASSWORD");
  for (const password of ["1234", "owner-secret"]) {
    const { bytes: plain, restricted } = await decryptPdf(bytes, { password });
    assert.equal(restricted, false);
    assert.deepEqual(await pageTexts(plain), ["보안 문서 첫째 쪽", "둘째 쪽 신청서 (인)"]);
  }
  // 예전부터 있던 견본 (RC4, 여는 암호 1234)
  const locked = new Uint8Array(fs.readFileSync(new URL("./fixtures/locked-1234.pdf", import.meta.url)));
  assert.equal((await PDFDocument.load((await decryptPdf(locked, { password: "1234" })).bytes)).getPageCount(), 2);
});

test("PDF 읽기: 편집 제한 PDF는 풀어서(unlocked) 주고, 여는 암호가 필요하면 encrypted로 원래 바이트를 준다", async () => {
  const opened = await readPdfBytes(fixture("aes-256"));
  assert.equal(opened.encrypted, false);
  assert.equal(opened.unlocked, true);
  assert.ok(!isEncrypted(opened.bytes));
  const locked = fixture("aes-128-user");
  const asked = await readPdfBytes(locked);
  assert.equal(asked.encrypted, true);
  assert.equal(asked.unlocked, false);
  assert.equal(asked.bytes.length, locked.length);
  const withPassword = await readPdfBytes(locked, { password: "1234" });
  assert.equal(withPassword.encrypted, false);
  assert.equal(withPassword.unlocked, true);
});

test("푼 PDF에 글 상자를 넣어 저장하면 보통 PDF로 열린다", async () => {
  const { bytes } = await readPdfBytes(fixture("aes-128-objstm"));
  const text = "도장 자리";
  const item = { id: "t", type: "text", text, font: "noto", size: 12, color: "#000000", cx: 100, cy: 150, nw: 60, nh: 16, rot: 0, lines: [{ text, x: 0, y: 12 }] };
  const saved = await buildPdf({
    sources: new Map([["a", bytes]]),
    primary: "a",
    pages: [0, 1].map((index) => ({ src: "a", index, rotate: 0, view: [0, 0, 300, 200], items: index === 1 ? [item] : [] })),
  });
  const doc = await PDFDocument.load(saved);
  assert.equal(doc.getTitle(), "보안 견본 문서", "문서 정보가 남는다");
  const texts = await pageTexts(saved);
  assert.equal(texts[0], "보안 문서 첫째 쪽");
  assert.match(texts[1], /둘째 쪽 신청서 \(인\).*도장 자리|도장 자리.*둘째 쪽/);
});

test("브라우저 쪽 암호 함수(순수 JS)가 node:crypto와 같다: MD5·SHA-256·384·512·AES-128·256 CBC", () => {
  for (const length of [0, 1, 55, 56, 64, 111, 112, 128, 1000]) {
    const data = crypto.randomBytes(length);
    assert.deepEqual(Buffer.from(pdfCrypto.md5(data)), crypto.createHash("md5").update(data).digest(), `md5 ${length}`);
    for (const bits of [256, 384, 512]) assert.deepEqual(Buffer.from(pdfCrypto.sha(bits, data)), crypto.createHash(`sha${bits}`).update(data).digest(), `sha${bits} ${length}`);
  }
  for (const keyLength of [16, 32]) {
    const key = crypto.randomBytes(keyLength);
    const iv = crypto.randomBytes(16);
    const data = crypto.randomBytes(160);
    const cipher = crypto.createCipheriv(`aes-${keyLength * 8}-cbc`, key, iv);
    cipher.setAutoPadding(false);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    assert.deepEqual(Buffer.from(pdfCrypto.aesCbcEncrypt(key, iv, data)), encrypted);
    assert.deepEqual(Buffer.from(pdfCrypto.aesCbcDecrypt(key, iv, encrypted, { padding: false })), data);
    const padded = crypto.createCipheriv(`aes-${keyLength * 8}-cbc`, key, iv);
    const withPadding = Buffer.concat([padded.update(data.subarray(0, 77)), padded.final()]);
    assert.deepEqual(Buffer.from(pdfCrypto.aesCbcDecrypt(key, iv, withPadding)), data.subarray(0, 77));
  }
  // 브라우저에서 도는 파일은 Node 전용 기능을 쓰지 않는다
  for (const file of ["pdfCrypto.mjs", "pdfSecurity.mjs", "hbSubset.mjs"]) {
    // 주석은 빼고 본다
    const source = fs.readFileSync(new URL(`../desktop/pdf/${file}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(source, /from "node:|require\(|\bBuffer\b|process\./, file);
  }
});

for (const name of [...OWNER_ONLY, "aes-128-user", "aes-256-user"]) {
  test(`브라우저 쪽 풀기(pdfSecurity.mjs, pdf-lib 넘김): ${name}`, async () => {
    const password = { "aes-128-user": "1234", "aes-256-user": "Wn7-privacy-Qx9" }[name] || "";
    if (password) await assert.rejects(security.decryptPdf(fixture(name), { pdfLib }), (error) => error.code === "PDF_PASSWORD");
    const { bytes, restricted, doc } = await security.decryptPdf(fixture(name), { pdfLib, password });
    assert.equal(restricted, !password);
    assert.ok(!isEncrypted(bytes));
    assert.equal(doc.getPageCount(), 2);
    assert.deepEqual(await pageTexts(bytes), ["보안 문서 첫째 쪽", "둘째 쪽 신청서 (인)"]);
  });
}

test("암호 걸어 저장(AES-256 R6): 암호 없이는 안 열리고, 맞는 암호로 pdf.js·우리 풀기 모두 열린다 (한글 암호, 양식·글 상자 포함)", async () => {
  const { encryptPdf } = require("../desktop/pdf/decrypt.cjs");
  const { makeFormPdf } = await import("./helpers.mjs");
  const plain = await buildPdf({
    sources: new Map([["a", await makeFormPdf()]]),
    primary: "a",
    pages: [{ src: "a", index: 1, rotate: 0, view: [0, 0, 595, 842], items: [{ id: "t", type: "text", text: "잠근 글", font: "noto", size: 14, color: "#000000", cx: 200, cy: 100, nw: 80, nh: 20, rot: 0, lines: [{ text: "잠근 글", x: 0, y: 15 }] }] }],
    forms: { 성명: "홍길동" },
  });
  const locked = await encryptPdf(plain, { password: "비밀 1234" });
  assert.ok(isEncrypted(locked));
  // pdf.js: 암호 없이는 PasswordException, 맞는 암호면 글이 읽힌다
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  await assert.rejects(pdfjs.getDocument({ data: locked.slice(), verbosity: 0 }).promise, /password/i);
  const js = await pdfjs.getDocument({ data: locked.slice(), password: "비밀 1234", verbosity: 0 }).promise;
  const text = (await (await js.getPage(1)).getTextContent()).items.map((item) => item.str).join("");
  assert.match(text, /잠근 글/);
  const annotations = await (await js.getPage(1)).getAnnotations();
  assert.equal(annotations.find((item) => item.fieldName === "성명").fieldValue, "홍길동");
  await js.loadingTask.destroy();
  // 우리 풀기: 틀린 암호는 거절, 맞는 암호는 풀린다
  await assert.rejects(decryptPdf(locked, { password: "틀림" }), (error) => error.code === "PDF_PASSWORD");
  const opened = await decryptPdf(locked, { password: "비밀 1234" });
  assert.equal(opened.restricted, false, "여는 암호가 걸려 있다");
  assert.deepEqual((await pageTexts(opened.bytes))[0].includes("잠근 글"), true);
  // 이미 잠긴 PDF는 다시 잠그지 않는다
  await assert.rejects(encryptPdf(locked, { password: "x" }), /이미 암호/);
});
