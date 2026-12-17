// 보안 설정(암호)이 걸린 PDF 풀기와 전자서명 알아보기. Node(데스크톱·AI 연결)와 브라우저(웹판)가 같은 코드를 쓴다.
//
// 표준 보안 처리기(Standard security handler)의 RC4 40·128비트(R2·R3), AES-128(R4), AES-256(R5·R6)을 다룬다.
// 기관·회사가 내려 주는 PDF(신청서, 증명서, 공고문)는 여는 암호 없이 편집 제한(소유자 암호)만 걸린 것이 많다.
// 여는 암호가 비어 있으면(또는 넣은 암호가 맞으면) 모든 글자열·스트림을 풀고 /Encrypt를 뺀 PDF를 돌려준다.
//
// 웹판은 이것을 브라우저(Web Worker)에서 돌린다. 문서와 사용자가 넣은 암호는 서버로 가지 않는다.
// 그래서 이 파일은 node: 모듈·Buffer를 쓰지 않고, pdf-lib도 부르는 쪽이 넘겨준다 (Node는 CJS, 브라우저는 ES 판).
// 객체 스트림(/ObjStm)은 pdf-lib이 읽으면서 바로 풀어 버려, 읽는 중에 먼저 암호를 푼다 (parseWith).
import { aesCbcDecrypt, aesCbcEncrypt, concat, equalBytes, md5, rc4, sha } from "./pdfCrypto.mjs";

const PAD = Uint8Array.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a".match(/../g), (hex) => parseInt(hex, 16));
const ascii = (text) => Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
const ENDOBJ = [...ascii("endobj")];
const EMPTY = new Uint8Array(0);

export class PasswordError extends Error {
  constructor() {
    super("PDF 암호가 맞지 않아요.");
    this.code = "PDF_PASSWORD";
  }
}

/** 바이트 안에서 글자(ASCII) 찾기. from부터, 없으면 -1 */
export const indexOfAscii = (bytes, text, from = 0) => {
  const needle = ascii(text);
  const first = needle[0];
  for (let at = bytes.indexOf(first, from); at >= 0 && at <= bytes.length - needle.length; at = bytes.indexOf(first, at + 1)) {
    let k = 1;
    while (k < needle.length && bytes[at + k] === needle[k]) k += 1;
    if (k === needle.length) return at;
  }
  return -1;
};

/** 전자서명이 있을 수 있는지 (서명 값 사전의 /ByteRange, 문서 권한 /Perms). 바이트만 훑어 빠르다 */
export const mayHaveSignature = (bytes) => indexOfAscii(bytes, "/ByteRange") >= 0 || indexOfAscii(bytes, "/Perms") >= 0 || indexOfAscii(bytes, "/DocMDP") >= 0;

/**
 * 전자서명: 양식의 서명 칸(/FT /Sig)에 값(/V)이 있거나, 문서 권한(/Perms의 DocMDP·UR3)이 있다.
 * @param {object} doc pdf-lib PDFDocument
 * @param {object} pdfLib pdf-lib 모듈
 * @returns {{ signed: boolean, signatures: number, certified: boolean }}
 */
export const signatureInfo = (doc, pdfLib) => {
  const { PDFName, PDFDict, PDFArray } = pdfLib;
  const { catalog, context } = doc;
  const perms = catalog.lookup(PDFName.of("Perms"));
  const certified = perms instanceof PDFDict && (!!perms.get(PDFName.of("DocMDP")) || !!perms.get(PDFName.of("UR3")));
  let signatures = 0;
  const form = catalog.lookup(PDFName.of("AcroForm"));
  const seen = new Set();
  const visit = (value, inheritedType, depth) => {
    const dict = context.lookup(value);
    if (!(dict instanceof PDFDict) || depth > 32) return;
    const key = value?.tag || dict;
    if (seen.has(key)) return;
    seen.add(key);
    const type = dict.get(PDFName.of("FT")) || inheritedType;
    if (type === PDFName.of("Sig") && context.lookup(dict.get(PDFName.of("V"))) instanceof PDFDict) signatures += 1;
    const kids = context.lookup(dict.get(PDFName.of("Kids")));
    if (kids instanceof PDFArray) for (const kid of kids.asArray()) visit(kid, type, depth + 1);
  };
  if (form instanceof PDFDict) {
    const fields = context.lookup(form.get(PDFName.of("Fields")));
    if (fields instanceof PDFArray) for (const field of fields.asArray()) visit(field, null, 0);
  }
  return { signed: signatures > 0 || certified, signatures, certified };
};

// ── 암호 풀기 ─────────────────────────────────────────────────────────

const latin1Password = (password) => Uint8Array.from(String(password), (ch) => ch.charCodeAt(0) & 0xff);
/** 암호 바이트 (R2~R4: Latin-1로 32바이트 채움, R5·R6: UTF-8 127바이트까지) */
const padPassword = (password) => concat(latin1Password(password).subarray(0, 32), PAD).subarray(0, 32);
const utf8Password = (password) => new TextEncoder().encode(String(password).normalize("NFKC")).subarray(0, 127);

const int32le = (value) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value | 0, true);
  return out;
};

/** R6 암호 해시 (ISO 32000-2 알고리즘 2.B) */
const hashR6 = (password, salt, userKey = EMPTY) => {
  let k = sha(256, password, salt, userKey);
  for (let round = 0; ; round += 1) {
    const unit = concat(password, k, userKey);
    const k1 = new Uint8Array(unit.length * 64);
    for (let i = 0; i < 64; i += 1) k1.set(unit, i * unit.length);
    const e = aesCbcEncrypt(k.subarray(0, 16), k.subarray(16, 32), k1);
    let sum = 0;
    for (let i = 0; i < 16; i += 1) sum += e[i];
    k = sha([256, 384, 512][sum % 3], e);
    if (round >= 63 && e[e.length - 1] <= round - 31) break;
  }
  return k.subarray(0, 32);
};

/**
 * /Encrypt 사전과 문서 ID로 파일 열쇠를 구한다. 암호가 맞지 않으면 null.
 * @returns {null | { unsupported?: string, key?: Uint8Array, rev?: number, stream?: string, string?: string, encryptMetadata?: boolean }}
 */
const fileKeyOf = (pdfLib, encrypt, id0, password) => {
  const { PDFName, PDFNumber, PDFDict } = pdfLib;
  const bytesOf = stringBytes(pdfLib);
  const num = (key, fallback = 0) => {
    const value = encrypt.lookup(PDFName.of(key));
    return value instanceof PDFNumber ? value.asNumber() : fallback;
  };
  const filter = encrypt.lookup(PDFName.of("Filter"));
  if (filter !== PDFName.of("Standard")) return { unsupported: `보안 방식(${filter?.decodeText?.() || "?"})` };
  const v = num("V");
  const rev = num("R");
  const o = bytesOf(encrypt.lookup(PDFName.of("O"))) || EMPTY;
  const u = bytesOf(encrypt.lookup(PDFName.of("U"))) || EMPTY;
  const p = num("P");
  const metadataFlag = encrypt.lookup(PDFName.of("EncryptMetadata"));
  const encryptMetadata = metadataFlag?.asBoolean ? metadataFlag.asBoolean() : true;

  // 글자열·스트림을 푸는 방법 (V4·V5는 거르개 사전 CF에서)
  let stream = "RC4";
  let string = "RC4";
  let length = v === 1 ? 40 : num("Length", 40);
  if (v >= 4) {
    const filters = encrypt.lookup(PDFName.of("CF"));
    const methodOf = (which) => {
      const nameValue = encrypt.lookup(PDFName.of(which));
      const filterName = nameValue instanceof PDFName ? nameValue.decodeText() : "Identity";
      if (filterName === "Identity") return { method: "None" };
      const cf = filters instanceof PDFDict ? filters.lookup(PDFName.of(filterName)) : null;
      const cfm = cf instanceof PDFDict ? cf.lookup(PDFName.of("CFM")) : null;
      const cfLength = cf instanceof PDFDict ? cf.lookup(PDFName.of("Length")) : null;
      return { method: cfm instanceof PDFName ? cfm.decodeText() : "None", length: cfLength instanceof PDFNumber ? cfLength.asNumber() : null };
    };
    const methods = { V2: "RC4", AESV2: "AES128", AESV3: "AES256", None: "None" };
    const sm = methodOf("StmF");
    const st = methodOf("StrF");
    stream = methods[sm.method] || "unknown";
    string = methods[st.method] || "unknown";
    // CF의 Length는 바이트(16)로 적는 프로그램과 비트(128)로 적는 프로그램이 있다
    const cfLength = sm.length || st.length;
    if (cfLength) length = cfLength <= 32 ? cfLength * 8 : cfLength;
    if (v === 4 && !cfLength && (stream === "AES128" || string === "AES128")) length = 128;
  }
  if (stream === "unknown" || string === "unknown") return { unsupported: "보안 방식(거르개)" };

  if (rev >= 5) {
    const pw = utf8Password(password);
    const hash = (input, salt, extra = EMPTY) => (rev === 5 ? sha(256, input, salt, extra) : hashR6(input, salt, extra));
    const zero = new Uint8Array(16);
    const ue = bytesOf(encrypt.lookup(PDFName.of("UE")));
    const oe = bytesOf(encrypt.lookup(PDFName.of("OE")));
    if (u.length < 48 || o.length < 48) return null;
    const u48 = u.subarray(0, 48);
    if (equalBytes(hash(pw, u.subarray(32, 40)), u.subarray(0, 32)) && ue) {
      return { key: aesCbcDecrypt(hash(pw, u.subarray(40, 48)), zero, ue.subarray(0, 32), { padding: false }), rev, stream, string, encryptMetadata };
    }
    if (equalBytes(hash(pw, o.subarray(32, 40), u48), o.subarray(0, 32)) && oe) {
      return { key: aesCbcDecrypt(hash(pw, o.subarray(40, 48), u48), zero, oe.subarray(0, 32), { padding: false }), rev, stream, string, encryptMetadata };
    }
    return null;
  }

  const n = rev === 2 ? 5 : Math.max(5, Math.min(16, Math.floor(length / 8)));
  const keyFor = (paddedUser) => {
    let hash = md5(paddedUser, o.subarray(0, 32), int32le(p), id0, rev >= 4 && !encryptMetadata ? Uint8Array.of(255, 255, 255, 255) : EMPTY);
    if (rev >= 3) for (let i = 0; i < 50; i += 1) hash = md5(hash.subarray(0, n));
    return hash.subarray(0, n);
  };
  const userMatches = (key) => {
    if (rev === 2) return equalBytes(rc4(key, PAD), u.subarray(0, 32));
    let x = rc4(key, md5(PAD, id0));
    for (let i = 1; i <= 19; i += 1) x = rc4(key.map((b) => b ^ i), x);
    return equalBytes(x, u.subarray(0, 16));
  };
  // 여는 암호(사용자 암호)로
  const asUser = keyFor(padPassword(password));
  if (userMatches(asUser)) return { key: asUser, rev, stream, string, encryptMetadata };
  // 편집 암호(소유자 암호)로: 그것으로 사용자 암호를 꺼낸다
  let ownerHash = md5(padPassword(password));
  if (rev >= 3) for (let i = 0; i < 50; i += 1) ownerHash = md5(ownerHash);
  const ownerKey = ownerHash.subarray(0, n);
  let user = o.subarray(0, 32);
  if (rev === 2) user = rc4(ownerKey, user);
  else for (let i = 19; i >= 0; i -= 1) user = rc4(ownerKey.map((b) => b ^ i), user);
  const asOwner = keyFor(user);
  if (userMatches(asOwner)) return { key: asOwner, rev, stream, string, encryptMetadata };
  return null;
};

const stringBytes = ({ PDFString, PDFHexString }) => (value) => (value instanceof PDFString || value instanceof PDFHexString ? Uint8Array.from(value.asBytes()) : null);

/** 객체마다 푸는 함수 */
const makeCipher = (file) => {
  const objectKey = (ref, aes) => {
    if (file.rev >= 5) return file.key;
    const extra = Uint8Array.of(ref.objectNumber & 255, (ref.objectNumber >> 8) & 255, (ref.objectNumber >> 16) & 255, ref.generationNumber & 255, (ref.generationNumber >> 8) & 255);
    return md5(file.key, extra, aes ? ascii("sAlT") : EMPTY).subarray(0, Math.min(file.key.length + 5, 16));
  };
  // AES로 쓴 글자열·스트림: 앞 16바이트가 IV
  const aes = (key, data) => (data.length < 32 ? EMPTY : aesCbcDecrypt(key, data.subarray(0, 16), data.subarray(16)));
  const run = (method, ref, data) => {
    const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
    if (method === "None") return bytes;
    if (method === "RC4") return rc4(objectKey(ref, false), bytes);
    if (method === "AES128") return aes(objectKey(ref, true), bytes);
    return aes(file.key, bytes);
  };
  return { string: (ref, data) => run(file.string, ref, data), stream: (ref, data) => run(file.stream, ref, data) };
};

const hexOf = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** 값 안의 글자열을 모두 푼다 (사전·배열은 그 자리에서 바꾼다). 바뀐 값을 돌려준다 */
const decryptValue = (pdfLib, value, ref, cipher) => {
  const { PDFString, PDFHexString, PDFDict, PDFArray, PDFName } = pdfLib;
  if (value instanceof PDFString || value instanceof PDFHexString) return PDFHexString.of(hexOf(cipher.string(ref, value.asBytes())));
  if (value instanceof PDFDict) {
    // 서명 사전의 /Contents는 풀지 않는다 (암호로 감싸지 않는 값)
    const isSignature = value.lookup(PDFName.of("Type")) === PDFName.of("Sig");
    for (const [key, item] of value.entries()) {
      if (isSignature && key === PDFName.of("Contents")) continue;
      const next = decryptValue(pdfLib, item, ref, cipher);
      if (next !== item) value.set(key, next);
    }
    return value;
  }
  if (value instanceof PDFArray) {
    for (let i = 0; i < value.size(); i += 1) {
      const item = value.get(i);
      const next = decryptValue(pdfLib, item, ref, cipher);
      if (next !== item) value.set(i, next);
    }
  }
  return value;
};

/** 스트림의 /Filter에서 /Crypt를 뺀다. Identity 거르개면 true (그 스트림은 풀지 않는다) */
const dropCryptFilter = ({ PDFName, PDFArray }, dict) => {
  const filter = dict.lookup(PDFName.of("Filter"));
  const crypt = PDFName.of("Crypt");
  if (filter === crypt) {
    dict.delete(PDFName.of("Filter"));
    dict.delete(PDFName.of("DecodeParms"));
    return true;
  }
  if (filter instanceof PDFArray) {
    const index = filter.asArray().indexOf(crypt);
    if (index >= 0) {
      filter.remove(index);
      const parms = dict.lookup(PDFName.of("DecodeParms"));
      if (parms instanceof PDFArray && index < parms.size()) parms.remove(index);
      return true;
    }
  }
  return false;
};

/**
 * pdf-lib 읽기 + 객체 스트림 미리 풀기. PDFDocument.load와 같은 일을 하되, 객체 스트림을 만나면 먼저 암호를 푼다.
 * (pdf-lib 1.17 PDFParser.parseIndirectObject와 같은 짜임이다)
 * @returns {Promise<{ doc, plain: Set<string> }>} plain: 객체 스트림에서 나와 이미 풀린 객체
 */
const parseWith = async (pdfLib, bytes, cipher, objectsPerTick) => {
  const { PDFParser, PDFRawStream, PDFName, PDFObjectStreamParser, PDFXRefStreamParser, PDFDocument } = pdfLib;
  const parser = PDFParser.forBytesWithOptions(bytes, objectsPerTick, false, false);
  const plain = new Set();
  const { context } = parser;
  let inObjectStream = false;
  const assign = context.assign.bind(context);
  context.assign = (ref, object) => {
    if (inObjectStream) plain.add(ref.tag);
    else plain.delete(ref.tag);
    return assign(ref, object);
  };
  parser.parseIndirectObject = async function parseIndirectObject() {
    const ref = this.parseIndirectObjectHeader();
    this.skipWhitespaceAndComments();
    const object = this.parseObject();
    this.skipWhitespaceAndComments();
    this.matchKeyword(ENDOBJ);
    if (object instanceof PDFRawStream && object.dict.lookup(PDFName.of("Type")) === PDFName.of("ObjStm")) {
      const identity = dropCryptFilter(pdfLib, object.dict);
      const data = identity ? object.contents : cipher.stream(ref, object.contents);
      inObjectStream = true;
      try {
        await PDFObjectStreamParser.forStream(PDFRawStream.of(object.dict, data), this.shouldWaitForTick).parseIntoContext();
      } finally {
        inObjectStream = false;
      }
    } else if (object instanceof PDFRawStream && object.dict.lookup(PDFName.of("Type")) === PDFName.of("XRef")) {
      PDFXRefStreamParser.forStream(object).parseIntoContext();
    } else {
      this.context.assign(ref, object);
    }
    return ref;
  };
  await parser.parseDocument();
  // PDFDocument.load가 하는 것과 같다 (ignoreEncryption: 아래에서 /Encrypt를 뺀다)
  return { doc: new PDFDocument(context, true, false), plain };
};

/** 문서의 /Encrypt 사전과 첫 ID */
const encryptionOf = (pdfLib, doc) => {
  const { PDFArray, PDFDict } = pdfLib;
  const { context } = doc;
  const encryptRef = context.trailerInfo.Encrypt;
  const encrypt = context.lookup(encryptRef);
  const ids = context.lookup(context.trailerInfo.ID);
  const id0 = ids instanceof PDFArray ? stringBytes(pdfLib)(context.lookup(ids.get(0))) || EMPTY : EMPTY;
  return { encryptRef, encrypt: encrypt instanceof PDFDict ? encrypt : null, id0 };
};

/**
 * 암호가 걸린 PDF를 푼다.
 * @param {Uint8Array} bytes
 * @param {{ pdfLib: object, password?: string, objectsPerTick?: number }} options
 *   pdfLib: pdf-lib 모듈. password: 여는 암호 또는 편집 암호 (주지 않으면 빈 암호: 편집 제한만 걸린 PDF)
 * @returns {Promise<{ bytes: Uint8Array, restricted: boolean, doc: object }>}
 *   restricted: 여는 암호 없이 편집 제한만 걸려 있었는지. doc: 푼 문서 (pdf-lib, 서명 살피기 등에 쓴다)
 * @throws {PasswordError} 암호가 맞지 않거나 필요할 때 (code "PDF_PASSWORD"). 암호가 걸리지 않았으면 code "NOT_ENCRYPTED"
 */
export const decryptPdf = async (bytes, { pdfLib, password = "", objectsPerTick = 5000 } = {}) => {
  const { PDFDocument, PDFName, PDFRef, PDFRawStream, PDFNumber, PDFString, PDFHexString } = pdfLib;
  const first = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, parseSpeed: objectsPerTick });
  const { encrypt, id0 } = encryptionOf(pdfLib, first);
  if (!encrypt) {
    const error = new Error("암호가 걸린 PDF가 아니에요.");
    error.code = "NOT_ENCRYPTED";
    throw error;
  }
  const file = fileKeyOf(pdfLib, encrypt, id0, password);
  if (file?.unsupported) throw new Error(`이 PDF의 ${file.unsupported}은(는) 풀 수 없어요.`);
  if (!file) throw new PasswordError();
  const restricted = !password || !!fileKeyOf(pdfLib, encrypt, id0, "")?.key;
  const cipher = makeCipher(file);
  // 객체 스트림이 있으면 읽으면서 풀어야 그 안의 객체가 살아난다
  const { doc, plain } = indexOfAscii(bytes, "/ObjStm") >= 0 ? await parseWith(pdfLib, bytes, cipher, objectsPerTick) : { doc: first, plain: new Set() };
  const { context } = doc;
  const { encryptRef } = encryptionOf(pdfLib, doc);
  const metadata = PDFName.of("Metadata");
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (plain.has(ref.tag) || (encryptRef instanceof PDFRef && ref === encryptRef)) continue;
    if (object instanceof PDFRawStream) {
      const { dict } = object;
      const type = dict.lookup(PDFName.of("Type"));
      if (type === PDFName.of("XRef")) continue;
      decryptValue(pdfLib, dict, ref, cipher);
      const identity = dropCryptFilter(pdfLib, dict);
      if (identity || (type === metadata && !file.encryptMetadata)) continue;
      const data = cipher.stream(ref, object.contents);
      dict.set(PDFName.of("Length"), PDFNumber.of(data.length));
      context.assign(ref, PDFRawStream.of(dict, data));
    } else if (object instanceof PDFString || object instanceof PDFHexString) {
      context.assign(ref, decryptValue(pdfLib, object, ref, cipher));
    } else {
      decryptValue(pdfLib, object, ref, cipher);
    }
  }
  if (encryptRef instanceof PDFRef) context.delete(encryptRef);
  delete context.trailerInfo.Encrypt;
  const out = await doc.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false, objectsPerTick });
  return { bytes: out, restricted, doc };
};


// ── 암호 걸기 (저장할 때) ──────────────────────────────────────────────
// AES-256 (표준 보안 처리기 V5·R6, ISO 32000-2). 여는 암호를 걸고 권한은 모두 허락한다(편집 제한은 걸지 않는다).
// 모든 글자열·스트림을 파일 열쇠로 AES-256-CBC(앞에 무작위 IV 16바이트, PKCS#7 채움)로 감싼다. 객체 스트림 없이 저장한다
// (교차 참조 스트림·객체 스트림은 암호로 감싸지 않는 규칙이 있어, 평범한 교차 참조 표가 안전하다).

const randomBytes = (length) => {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
};
const pkcs7 = (data) => {
  const pad = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + pad);
  out.set(data);
  out.fill(pad, data.length);
  return out;
};
const ZERO_IV = new Uint8Array(16);

/**
 * PDF에 여는 암호를 건다 (AES-256).
 * @param {Uint8Array} bytes 암호가 걸리지 않은 PDF
 * @param {{ pdfLib: object, password: string, objectsPerTick?: number }} options
 * @returns {Promise<Uint8Array>}
 */
export const encryptPdf = async (bytes, { pdfLib, password, objectsPerTick = 5000 } = {}) => {
  const { PDFDocument, PDFName, PDFRawStream, PDFNumber, PDFString, PDFHexString, PDFArray } = pdfLib;
  if (typeof password !== "string" || !password) throw new Error("걸 암호를 주세요.");
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: objectsPerTick, ignoreEncryption: true });
  const { context } = doc;
  if (context.trailerInfo.Encrypt) throw new Error("이미 암호가 걸린 PDF예요.");
  const key = randomBytes(32);
  const userPw = utf8Password(password);
  // 편집 암호는 따로 받지 않는다 (권한을 모두 허락하므로). 아무도 모르는 무작위 값으로 둔다
  const ownerPw = utf8Password([...randomBytes(24)].map((b) => b.toString(16).padStart(2, "0")).join(""));
  const [uvs, uks, ovs, oks] = [randomBytes(8), randomBytes(8), randomBytes(8), randomBytes(8)];
  const u = concat(hashR6(userPw, uvs), uvs, uks);
  const ue = aesCbcEncrypt(hashR6(userPw, uks), ZERO_IV, key);
  const o = concat(hashR6(ownerPw, ovs, u), ovs, oks);
  const oe = aesCbcEncrypt(hashR6(ownerPw, oks, u), ZERO_IV, key);
  const permissions = -4; // 모든 권한 (1·2번째 비트만 0)
  const perms = aesCbcEncrypt(key, ZERO_IV, concat(int32le(permissions), Uint8Array.of(0xff, 0xff, 0xff, 0xff), ascii("Tadb"), randomBytes(4)));

  // 모든 글자열·스트림을 감싼다 (교차 참조·객체 스트림 자체는 빼고, 서명 값은 decryptValue가 건너뛴다)
  const cipher = {
    string: (_ref, data) => {
      const iv = randomBytes(16);
      return concat(iv, aesCbcEncrypt(key, iv, pkcs7(Uint8Array.from(data))));
    },
  };
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream) {
      const { dict } = object;
      const type = dict.lookup(PDFName.of("Type"));
      if (type === PDFName.of("XRef") || type === PDFName.of("ObjStm")) continue;
      decryptValue(pdfLib, dict, ref, cipher);
      const data = cipher.string(ref, object.contents);
      dict.set(PDFName.of("Length"), PDFNumber.of(data.length));
      context.assign(ref, PDFRawStream.of(dict, data));
    } else if (object instanceof PDFString || object instanceof PDFHexString) {
      context.assign(ref, decryptValue(pdfLib, object, ref, cipher));
    } else {
      decryptValue(pdfLib, object, ref, cipher);
    }
  }
  const hex = (data) => PDFHexString.of(hexOf(data));
  const encrypt = context.obj({
    Filter: "Standard",
    V: 5,
    R: 6,
    Length: 256,
    CF: { StdCF: { AuthEvent: "DocOpen", CFM: "AESV3", Length: 32 } },
    StmF: "StdCF",
    StrF: "StdCF",
    P: permissions,
  });
  for (const [name, value] of [["O", o], ["U", u], ["OE", oe], ["UE", ue], ["Perms", perms]]) encrypt.set(PDFName.of(name), hex(value));
  context.trailerInfo.Encrypt = context.register(encrypt);
  if (!(context.lookup(context.trailerInfo.ID) instanceof PDFArray)) {
    const id = hex(randomBytes(16));
    context.trailerInfo.ID = context.obj([id, id]);
  }
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false, objectsPerTick });
};
