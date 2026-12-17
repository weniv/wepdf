// Node(데스크톱 메인·AI 연결)에서 쓰는 암호 풀기·전자서명 살피기. 실제 일은 desktop/pdf/pdfSecurity.mjs가 한다
// (웹판은 같은 파일을 브라우저에서 돌린다). 그 파일은 ES 모듈이라 처음 쓸 때 불러온다.
const pdfLib = require("pdf-lib");
const { loadPdf, OBJECTS_PER_TICK } = require("./pdfLib.cjs");

let loading = null;
const security = () => (loading ??= import("./pdfSecurity.mjs"));

/**
 * 암호가 걸린 PDF를 푼다. 여는 암호가 없으면(편집 제한만) 빈 암호로 풀린다.
 * @returns {Promise<{ bytes: Uint8Array, restricted: boolean, doc }>}
 * @throws code "PDF_PASSWORD" (암호가 필요하거나 틀림), "NOT_ENCRYPTED"
 */
const decryptPdf = async (bytes, { password = "" } = {}) => (await security()).decryptPdf(bytes, { pdfLib, password, objectsPerTick: OBJECTS_PER_TICK });

/**
 * 전자서명이 있는지. doc(pdf-lib)을 주면 그것을, 아니면 바이트를 읽어 본다. 바이트에 서명 흔적이 없으면 읽지 않는다.
 * @returns {Promise<{ signed: boolean, signatures: number, certified: boolean }>}
 */
const signatureOf = async (bytes, doc = null) => {
  const { mayHaveSignature, signatureInfo } = await security();
  if (!mayHaveSignature(bytes)) return { signed: false, signatures: 0, certified: false };
  try {
    return signatureInfo(doc || (await loadPdf(bytes, { ignoreEncryption: true })), pdfLib);
  } catch {
    return { signed: false, signatures: 0, certified: false };
  }
};

/** 여는 암호를 건다 (AES-256). 저장할 때 '암호 걸어 저장'에 쓴다 */
const encryptPdf = async (bytes, { password }) => (await security()).encryptPdf(bytes, { pdfLib, password, objectsPerTick: OBJECTS_PER_TICK });

module.exports = { decryptPdf, encryptPdf, signatureOf };
