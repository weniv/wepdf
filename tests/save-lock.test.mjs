import test from "node:test";
import assert from "node:assert/strict";
import saveLock from "../desktop/pdf/saveLock.cjs";
import { decryptPdf, encryptPdf } from "../desktop/pdf/decrypt.cjs";
import { PDFDocument } from "pdf-lib";

const { lockFor, plainCopyName, NOT_LOCKED, SAME_FILE } = saveLock;

test("저장할 때 걸 암호: 새로 넣은 암호 > 탭이 다시 걸 암호 > 없음", () => {
  assert.equal(lockFor({}), null);
  assert.equal(lockFor({ lockPassword: "탭암호" }), "탭암호");
  assert.equal(lockFor({ password: "새암호", lockPassword: "탭암호" }), "새암호");
  assert.equal(lockFor({ password: "", lockPassword: "탭암호" }), "탭암호");
  assert.equal(lockFor({ password: null, lockPassword: "" }), null);
});

test("암호 빼고 저장(plain)은 탭에 암호가 있어도, 새 암호를 줘도 걸지 않는다", () => {
  assert.equal(lockFor({ lockPassword: "탭암호", plain: true }), null);
  assert.equal(lockFor({ password: "새암호", lockPassword: "탭암호", plain: true }), null);
});

test("암호 빼고 저장 기본 이름: '원래이름 (암호 없음)'", () => {
  assert.equal(plainCopyName("신청서.pdf"), "신청서 (암호 없음)");
  assert.equal(plainCopyName("Report.PDF"), "Report (암호 없음)");
  assert.equal(plainCopyName("잠근 사본"), "잠근 사본 (암호 없음)");
  assert.equal(plainCopyName(""), "문서 (암호 없음)");
  assert.equal(plainCopyName(null), "문서 (암호 없음)");
  assert.match(NOT_LOCKED, /암호/);
  assert.match(SAME_FILE, /다른 이름/);
});

test("다시 걸기 → 빼기: 같은 바이트를 lockFor대로 저장하면 잠근 파일은 암호가 있어야, 뺀 파일은 그냥 열린다", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const bytes = await doc.save();
  const relocked = lockFor({ lockPassword: "잠금1234" });
  const locked = await encryptPdf(bytes, { password: relocked });
  await assert.rejects(decryptPdf(locked, { password: "" }), (error) => error.code === "PDF_PASSWORD");
  assert.ok((await decryptPdf(locked, { password: "잠금1234" })).bytes.length > 0);
  const plain = lockFor({ lockPassword: "잠금1234", plain: true });
  assert.equal(plain, null);
  const reopened = await PDFDocument.load(bytes);
  assert.equal(reopened.getPageCount(), 1);
  assert.equal(reopened.context.trailerInfo.Encrypt, undefined);
});
