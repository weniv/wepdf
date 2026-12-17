// PDF·그림 파일 읽고 쓰기 (메인 프로세스)
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const security = require("../pdf/decrypt.cjs");
const { inspectPdf, isEncrypted, looksLikePdf } = require("../pdf/openPdf.cjs");

const PDF_EXTENSIONS = [".pdf"];
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"];
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

const extOf = (filePath) => path.extname(filePath).toLowerCase();
const isPdfPath = (filePath) => PDF_EXTENSIONS.includes(extOf(filePath));
const isImagePath = (filePath) => IMAGE_EXTENSIONS.includes(extOf(filePath));

/**
 * PDF 파일을 읽는다. wepdf가 저장한 파일이면 덧붙인 것을 되살린다.
 * @returns {Promise<{ bytes: Uint8Array, restored: null | { pages, images }, encrypted: boolean, unlocked: boolean, signed: boolean }>}
 */
const readPdf = async (filePath) => readPdfBytes(await fs.promises.readFile(filePath));

/**
 * 읽어 온 PDF 바이트를 살핀다 (readPdf와 같은 결과). AI 연결(desktop/mcp)도 쓴다. 웹판은 같은 일을 브라우저에서 한다.
 * 암호(보안 설정)가 걸린 PDF는 여는 암호가 없으면(편집 제한만 걸린 PDF) 또는 password가 맞으면 풀어서 돌려준다 (unlocked).
 * 여는 암호가 필요한데 없거나 틀리면 encrypted: true로 원래 바이트를 돌려준다 (화면이 암호를 묻는다).
 * signed: 전자서명이 있다 (고쳐서 저장하면 서명이 무효가 된다)
 * @param {Uint8Array} input
 * @param {{ password?: string }} [options]
 */
const readPdfBytes = async (input, { password = "" } = {}) => {
  // Buffer도 보통 Uint8Array로 (pdf.js는 Buffer를 받지 않는다)
  const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return inspectPdf(bytes, { security, password });
};

const readImage = async (filePath) => {
  const stat = await fs.promises.stat(filePath);
  if (stat.size > MAX_IMAGE_BYTES) throw new Error("50MB보다 큰 그림은 넣을 수 없어요.");
  return { name: path.basename(filePath), bytes: await fs.promises.readFile(filePath) };
};

/**
 * 같은 폴더에 임시 파일로 다 쓴 뒤 바꿔 넣는다. 쓰다가 멈춰도 원래 파일이 망가지지 않는다.
 * 다른 프로그램이 파일을 열어 잠가 두었으면 바꿔 넣기가 안 되므로 그 자리에 바로 쓴다.
 */
const writeFileSafely = async (target, bytes) => {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(4).toString("hex")}.tmp`);
  try {
    try {
      await fs.promises.writeFile(temp, bytes);
    } catch (error) {
      // 파일은 고칠 수 있지만 새 파일은 만들 수 없는 폴더(일부 공유 폴더)면 그 자리에 바로 쓴다
      if (!["EPERM", "EACCES"].includes(error.code)) throw error;
      await fs.promises.writeFile(target, bytes);
      return;
    }
    try {
      await fs.promises.rename(temp, target);
    } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY", "EXDEV"].includes(error.code)) throw error;
      await fs.promises.writeFile(target, bytes);
    }
  } finally {
    await fs.promises.rm(temp, { force: true }).catch(() => {});
  }
};

/** 저장하지 못한 까닭을 쉬운 말로 */
const describeSaveError = (error) => {
  if (error?.name === "EncryptedPDFError" || /encrypt/i.test(error?.message || "")) {
    return "암호(보안 설정)가 걸린 PDF는 저장할 수 없어요. 보안을 푼 PDF로 다시 열어 주세요.";
  }
  if (["EPERM", "EACCES", "EBUSY"].includes(error?.code)) {
    return "다른 프로그램이 이 파일을 쓰고 있거나 쓸 수 없는 곳이에요. PDF를 열어 둔 프로그램을 닫거나 다른 이름으로 저장해 주세요.";
  }
  if (error?.code === "ENOSPC") return "디스크에 남은 자리가 없어요.";
  return error?.message || String(error);
};

module.exports = { IMAGE_EXTENSIONS, PDF_EXTENSIONS, describeSaveError, isEncrypted, isImagePath, isPdfPath, looksLikePdf, readImage, readPdf, readPdfBytes, writeFileSafely };
