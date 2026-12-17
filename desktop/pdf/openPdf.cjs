// PDF를 열 때 원본 바이트를 살핀다: PDF인지, 보안 설정(암호), wepdf가 덧붙인 것 되살리기, 전자서명.
// 데스크톱 메인·AI 연결(desktop/main/pdfFiles.cjs)과 웹판(브라우저 Web Worker, web/client/doc/engine)이 같이 쓴다.
// 암호 풀기·서명 살피기(security)는 도는 곳마다 넘겨준다 (Node는 desktop/pdf/decrypt.cjs, 브라우저는 pdfSecurity.mjs).
const { restoreEdits } = require("./restoreEdits.cjs");
const { indexOfAscii, latin1Text } = require("./bytes.cjs");

/** 앞쪽 1KB 안에 %PDF- 가 있으면 PDF로 본다 (앞에 쓰레기 바이트가 붙은 PDF도 연다) */
const looksLikePdf = (bytes) => indexOfAscii(bytes.subarray(0, 1024), "%PDF-") >= 0;

/**
 * 암호(보안 설정)가 걸린 PDF: 트레일러(또는 xref 스트림 사전)의 /Encrypt 항목은 참조(12 0 R)나 사전(<<)이다.
 * 글 속에 "/Encrypt"라는 낱말만 있는 PDF는 걸리지 않게 한다. 큰 파일도 통째로 글자로 바꾸지 않고 그 자리만 본다.
 */
const isEncrypted = (bytes) => {
  for (let at = indexOfAscii(bytes, "/Encrypt"); at >= 0; at = indexOfAscii(bytes, "/Encrypt", at + 8)) {
    if (/^\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(latin1Text(bytes.subarray(at, at + 40)))) return true;
  }
  return false;
};

/**
 * @param {Uint8Array} bytes
 * @param {{ security: { decryptPdf, signatureOf }, password?: string, unlock?: boolean }} options
 *   password: 여는 암호(또는 편집 암호). unlock이 거짓이면 암호를 풀지 않는다
 * @returns {Promise<{ bytes: Uint8Array, restored: null | { pages, images }, encrypted: boolean, unlocked: boolean, signed: boolean }>}
 *   encrypted: 여는 암호가 필요해 풀지 못했다(원래 바이트). unlocked: 보안 설정을 풀었다(bytes는 푼 것).
 *   signed: 전자서명(값이 든 서명 칸, 문서 권한 DocMDP·UR3)이 있다
 */
const inspectPdf = async (bytes, { security, password = "", unlock = true }) => {
  if (!looksLikePdf(bytes)) {
    const error = new Error("PDF 파일이 아니에요.");
    error.code = "NOT_PDF";
    throw error;
  }
  let encrypted = isEncrypted(bytes);
  let unlocked = false;
  let doc = null;
  if (encrypted && unlock) {
    try {
      ({ bytes, doc } = await security.decryptPdf(bytes, { password }));
      encrypted = false;
      unlocked = true;
    } catch (error) {
      // 글 속에 '/Encrypt 1 0 R' 같은 글자만 있던 보통 PDF
      if (error.code === "NOT_ENCRYPTED") encrypted = false;
    }
  }
  const signed = encrypted ? false : (await security.signatureOf(bytes, doc).catch(() => null))?.signed || false;
  const restored = encrypted ? null : await restoreEdits(bytes).catch(() => null);
  return {
    bytes: restored ? restored.bytes : bytes,
    restored: restored ? { pages: restored.pages, images: restored.images } : null,
    encrypted,
    unlocked,
    signed,
  };
};

module.exports = { looksLikePdf, isEncrypted, inspectPdf };
