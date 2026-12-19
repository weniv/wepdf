// 화면에 보이는 오류 글: 영어 오류를 그대로 보여 주지 않는다 (desktop/renderer/lib/errorText.js)
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ACTION_BROKEN, OPEN_BROKEN, errorDetail, isBrokenPdfError } from "../desktop/renderer/lib/errorText.js";

const require = createRequire(import.meta.url);
const notices = require("../desktop/pdf/notices.cjs");

test("끝이 잘린 PDF를 열 때 pdf.js가 내는 영어 오류는 해요체 문구로 바뀐다", () => {
  for (const error of [Object.assign(new Error("Invalid PDF structure."), { name: "InvalidPDFException" }), new Error("Missing PDF \"x\"."), new Error("Invalid PDF structure.")]) {
    assert.ok(isBrokenPdfError(error));
    assert.equal(errorDetail(error, OPEN_BROKEN), OPEN_BROKEN);
  }
  assert.match(OPEN_BROKEN, /요\.$/);
});

test("저장·인쇄 오류: 깨진 PDF는 안내 문구, 한글 오류는 그대로, 영어뿐인 오류는 빈 글", () => {
  assert.equal(errorDetail(new Error("Failed to parse PDF")), ACTION_BROKEN);
  assert.equal(errorDetail(new Error("디스크에 남은 자리가 없어요.")), "디스크에 남은 자리가 없어요.");
  assert.equal(errorDetail(new Error("something English only")), "");
  assert.equal(errorDetail(null), "");
});

test("메인(notices.cjs)이 깨진 PDF로 보는 오류는 화면도 같게 본다", () => {
  for (const text of ["Failed to parse PDF", "Invalid object ref: 3 0 R", "Unexpected end of stream", "No PDF header found", "Expected instance of PDFDict"]) {
    assert.equal(notices.isParseError(text), true);
    assert.equal(isBrokenPdfError(new Error(text)), true, text);
  }
});
