// PDF 쪽 내용 스트림 읽기·고치기 (원래 글자 직접 고치기에 쓴다)
const { concatBytes, latin1Bytes } = require("./bytes.cjs");
//
// 내용 스트림을 낱말(token)로 나눠 연산자마다 바이트 범위를 기억한다. 고칠 때는 바뀐 연산자의 범위만 새 바이트로 바꿔
// 끼우고 나머지(그림, 인라인 그림 등)는 원래 바이트를 그대로 둔다.

const WHITE = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...`()<>[]{}/%`].map((ch) => ch.charCodeAt(0)));
const isRegular = (c) => !WHITE.has(c) && !DELIM.has(c);

/** PDF 문자열 값 (리터럴·16진 모두 바이트로) */
class PdfString {
  constructor(bytes) {
    this.bytes = bytes;
  }
}
class PdfName {
  constructor(name) {
    this.name = name;
  }
}

const decodeLatin = (buf, start, end) => {
  let out = "";
  for (let i = start; i < end; i += 1) out += String.fromCharCode(buf[i]);
  return out;
};

/**
 * 내용 스트림을 연산자 목록으로 나눈다.
 * @param {Uint8Array} buf
 * @returns {Array<{ op: string, operands: any[], start: number, end: number }>} start·end: 피연산자부터 연산자 끝까지의 바이트 범위
 */
const parseContent = (buf) => {
  const ops = [];
  let pos = 0;
  let operands = [];
  let opStart = -1;

  const skipSpace = () => {
    while (pos < buf.length) {
      const c = buf[pos];
      if (WHITE.has(c)) pos += 1;
      else if (c === 0x25) {
        // % 주석: 줄 끝까지
        while (pos < buf.length && buf[pos] !== 10 && buf[pos] !== 13) pos += 1;
      } else break;
    }
  };

  const readLiteral = () => {
    // 여는 ( 다음부터
    pos += 1;
    const out = [];
    let depth = 1;
    while (pos < buf.length) {
      const c = buf[pos];
      if (c === 0x5c) {
        const n = buf[pos + 1];
        pos += 2;
        if (n === 0x6e) out.push(10);
        else if (n === 0x72) out.push(13);
        else if (n === 0x74) out.push(9);
        else if (n === 0x62) out.push(8);
        else if (n === 0x66) out.push(12);
        else if (n >= 0x30 && n <= 0x37) {
          let value = n - 0x30;
          for (let k = 0; k < 2 && buf[pos] >= 0x30 && buf[pos] <= 0x37; k += 1) {
            value = value * 8 + (buf[pos] - 0x30);
            pos += 1;
          }
          out.push(value & 0xff);
        } else if (n === 13) {
          if (buf[pos] === 10) pos += 1;
        } else if (n === 10) {
          // 줄 이음
        } else if (n !== undefined) out.push(n);
        continue;
      }
      if (c === 0x28) depth += 1;
      if (c === 0x29) {
        depth -= 1;
        if (depth === 0) {
          pos += 1;
          break;
        }
      }
      out.push(c);
      pos += 1;
    }
    return new PdfString(Uint8Array.from(out));
  };

  const readHex = () => {
    pos += 1;
    let digits = "";
    while (pos < buf.length && buf[pos] !== 0x3e) {
      if (!WHITE.has(buf[pos])) digits += String.fromCharCode(buf[pos]);
      pos += 1;
    }
    pos += 1;
    if (digits.length % 2) digits += "0";
    const out = new Uint8Array(digits.length / 2);
    for (let i = 0; i < out.length; i += 1) out[i] = parseInt(digits.substr(i * 2, 2), 16) || 0;
    return new PdfString(out);
  };

  const readWord = () => {
    const start = pos;
    while (pos < buf.length && isRegular(buf[pos])) pos += 1;
    return decodeLatin(buf, start, pos);
  };

  /** 값 하나. 연산자(맨 낱말)를 만나면 { keyword } */
  const readValue = () => {
    skipSpace();
    if (pos >= buf.length) return undefined;
    const c = buf[pos];
    if (c === 0x28) return readLiteral();
    if (c === 0x3c) {
      if (buf[pos + 1] === 0x3c) {
        pos += 2;
        const dict = {};
        for (;;) {
          skipSpace();
          if (pos >= buf.length) break;
          if (buf[pos] === 0x3e && buf[pos + 1] === 0x3e) {
            pos += 2;
            break;
          }
          const key = readValue();
          const value = readValue();
          if (key instanceof PdfName) dict[key.name] = value;
          else if (key === undefined) break;
        }
        return dict;
      }
      return readHex();
    }
    if (c === 0x5b) {
      pos += 1;
      const list = [];
      for (;;) {
        skipSpace();
        if (pos >= buf.length) break;
        if (buf[pos] === 0x5d) {
          pos += 1;
          break;
        }
        const value = readValue();
        if (value === undefined) break;
        if (value && value.keyword !== undefined) continue;
        list.push(value);
      }
      return list;
    }
    if (c === 0x2f) {
      pos += 1;
      return new PdfName(readWord());
    }
    if (c === 0x5d || c === 0x3e || c === 0x29 || c === 0x7b || c === 0x7d) {
      pos += 1;
      return { keyword: "" };
    }
    const word = readWord();
    if (word === "") {
      pos += 1;
      return { keyword: "" };
    }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return Number(word);
    if (word === "true") return true;
    if (word === "false") return false;
    if (word === "null") return null;
    return { keyword: word };
  };

  for (;;) {
    skipSpace();
    if (pos >= buf.length) break;
    if (opStart < 0) opStart = pos;
    const value = readValue();
    if (value === undefined) break;
    if (value && typeof value === "object" && value.keyword !== undefined) {
      const op = value.keyword;
      if (op === "BI") {
        // 인라인 그림: ID 다음 바이너리를 EI까지 건너뛴다
        for (;;) {
          skipSpace();
          const key = readValue();
          if (key === undefined || (key && key.keyword === "ID")) break;
          readValue();
        }
        pos += 1;
        while (pos < buf.length) {
          if (buf[pos] === 0x45 && buf[pos + 1] === 0x49 && WHITE.has(buf[pos - 1]) && (pos + 2 >= buf.length || WHITE.has(buf[pos + 2]) || DELIM.has(buf[pos + 2]))) {
            pos += 2;
            break;
          }
          pos += 1;
        }
        ops.push({ op: "BI", operands: [], start: opStart, end: pos });
      } else if (op) {
        ops.push({ op, operands, start: opStart, end: pos });
      }
      operands = [];
      opStart = -1;
    } else {
      operands.push(value);
    }
  }
  return ops;
};

// ── 행렬 (PDF 행 벡터 방식: [a b c d e f]) ───────────────────────────
const IDENTITY = [1, 0, 0, 1, 0, 0];
const multiply = (m, n) => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// ── 바이트 만들기 ─────────────────────────────────────────────────────
const hexOf = (bytes) => `<${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}>`;
const num = (value) => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

/**
 * 고친 연산자로 내용 스트림을 다시 만든다. replacements: Map<연산자 번호, 새 바이트 문자열(latin1)>
 */
const rewriteContent = (buf, ops, replacements) => {
  const parts = [];
  let cursor = 0;
  ops.forEach((op, index) => {
    if (!replacements.has(index)) return;
    parts.push(buf.subarray(cursor, op.start));
    parts.push(latin1Bytes(replacements.get(index)));
    cursor = op.end;
  });
  parts.push(buf.subarray(cursor));
  return concatBytes(parts);
};

module.exports = { PdfString, PdfName, parseContent, rewriteContent, multiply, apply, IDENTITY, hexOf, num };
