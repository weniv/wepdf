// 바이트 다루기. desktop/pdf는 Node(데스크톱·AI 연결)와 브라우저(웹판, Web Worker)에서 같이 돌아 Buffer를 쓰지 않는다.

/** 바이트 배열 이어 붙이기 */
const concatBytes = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

/** 글자(코드 0~255) → 바이트 (Latin-1) */
const latin1Bytes = (text) => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
};

/** 바이트 → 글자 (Latin-1) */
const latin1Text = (bytes) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return out;
};

/** 바이트 안에서 ASCII 글자 찾기. 없으면 -1 */
const indexOfAscii = (bytes, text, from = 0) => {
  const needle = latin1Bytes(text);
  for (let at = bytes.indexOf(needle[0], from); at >= 0 && at <= bytes.length - needle.length; at = bytes.indexOf(needle[0], at + 1)) {
    let k = 1;
    while (k < needle.length && bytes[at + k] === needle[k]) k += 1;
    if (k === needle.length) return at;
  }
  return -1;
};

const utf8Bytes = (text) => new TextEncoder().encode(text);
const utf8Text = (bytes) => new TextDecoder("utf-8").decode(bytes);

module.exports = { concatBytes, latin1Bytes, latin1Text, indexOfAscii, utf8Bytes, utf8Text };
