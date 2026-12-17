// PDF 암호 풀기에 쓰는 암호 함수 (MD5, SHA-256·384·512, RC4, AES-128·256 CBC). 순수 JS라 Node와 브라우저에서 똑같이 돈다.
//
// 웹판은 암호가 걸린 PDF와 사용자가 넣은 암호를 서버로 보내지 않고 브라우저 안에서 푼다. WebCrypto에는 MD5와
// 채움(padding) 없는 AES가 없어 직접 만든다. 결과는 tests/decrypt.test.mjs가 node:crypto와 맞춰 본다.
// 값은 모두 Uint8Array로 주고받는다.

/** 바이트 배열 이어 붙이기 */
export const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

export const equalBytes = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

// ── MD5 ───────────────────────────────────────────────────────────────
const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export const md5 = (...parts) => {
  const data = parts.length === 1 ? parts[0] : concat(...parts);
  const length = data.length;
  const total = (length + 9 + 63) & ~63;
  const padded = new Uint8Array(total);
  padded.set(data);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(total - 8, (length * 8) >>> 0, true);
  view.setUint32(total - 4, Math.floor(length / 0x20000000), true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let offset = 0; offset < total; offset += 64) {
    for (let j = 0; j < 16; j += 1) m[j] = view.getUint32(offset + j * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const s = MD5_S[(i >> 4) * 4 + (i % 4)];
      f = (f + a + MD5_K[i] + m[g]) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((f << s) | (f >>> (32 - s)))) | 0;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  [a0, b0, c0, d0].forEach((word, i) => outView.setUint32(i * 4, word >>> 0, true));
  return out;
};

// ── SHA-2 ─────────────────────────────────────────────────────────────
// 상수는 소수의 제곱근·세제곱근 소수 부분이다. 64비트 값을 BigInt로 한 번 구해 32비트 둘로 나눠 둔다.
const PRIMES = [];
for (let n = 2; PRIMES.length < 80; n += 1) if (PRIMES.every((p) => n % p)) PRIMES.push(n);
const iroot = (value, k) => {
  // value의 k제곱근 (내림), 뉴턴 방법
  let x = 1n << BigInt(Math.ceil(value.toString(2).length / k) + 1);
  for (;;) {
    const next = ((BigInt(k) - 1n) * x + value / x ** BigInt(k - 1)) / BigInt(k);
    if (next >= x) return x;
    x = next;
  }
};
const fraction64 = (p, k) => iroot(BigInt(p) << BigInt(64 * k), k) & ((1n << 64n) - 1n);
const split = (value) => [Number(value >> 32n) >>> 0, Number(value & 0xffffffffn) >>> 0];
const K512 = PRIMES.map((p) => split(fraction64(p, 3)));
const IV512 = PRIMES.slice(0, 8).map((p) => split(fraction64(p, 2)));
const IV384 = PRIMES.slice(8, 16).map((p) => split(fraction64(p, 2)));
const K256 = K512.slice(0, 64).map(([hi]) => hi);
// SHA-224·256의 첫 값은 SHA-512 첫 값의 위 32비트와 같다
const IV256 = IV512.map(([hi]) => hi);

const pad = (data, block, lengthBytes) => {
  const total = Math.ceil((data.length + 1 + lengthBytes) / block) * block;
  const out = new Uint8Array(total);
  out.set(data);
  out[data.length] = 0x80;
  const view = new DataView(out.buffer);
  view.setUint32(total - 8, Math.floor(data.length / 0x20000000), false);
  view.setUint32(total - 4, (data.length * 8) >>> 0, false);
  return { out, view };
};

const sha256 = (data) => {
  const { out: padded, view } = pad(data, 64, 8);
  const h = IV256.slice();
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(offset + t * 4, false);
    for (let t = 16; t < 64; t += 1) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t += 1) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[t] + w[t]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((value, i) => (h[i] = (h[i] + value) | 0));
  }
  const result = new Uint8Array(32);
  const resultView = new DataView(result.buffer);
  h.forEach((value, i) => resultView.setUint32(i * 4, value >>> 0, false));
  return result;
};

/** SHA-384·512: 64비트 수를 [위 32비트, 아래 32비트]로 다룬다 */
const sha512Core = (data, iv, outBytes) => {
  const { out: padded, view } = pad(data, 128, 16);
  const hh = new Uint32Array(8);
  const hl = new Uint32Array(8);
  iv.forEach(([hi, lo], i) => {
    hh[i] = hi;
    hl[i] = lo;
  });
  const wh = new Uint32Array(80);
  const wl = new Uint32Array(80);
  // (hi, lo)를 n비트 오른쪽으로 돌린 값의 hi·lo
  const rh = (hi, lo, n) => (n < 32 ? (hi >>> n) | (lo << (32 - n)) : (lo >>> (n - 32)) | (hi << (64 - n)));
  const rl = (hi, lo, n) => (n < 32 ? (lo >>> n) | (hi << (32 - n)) : (hi >>> (n - 32)) | (lo << (64 - n)));
  for (let offset = 0; offset < padded.length; offset += 128) {
    for (let t = 0; t < 16; t += 1) {
      wh[t] = view.getUint32(offset + t * 8, false);
      wl[t] = view.getUint32(offset + t * 8 + 4, false);
    }
    for (let t = 16; t < 80; t += 1) {
      const xh = wh[t - 15];
      const xl = wl[t - 15];
      const s0h = rh(xh, xl, 1) ^ rh(xh, xl, 8) ^ (xh >>> 7);
      const s0l = rl(xh, xl, 1) ^ rl(xh, xl, 8) ^ ((xl >>> 7) | (xh << 25));
      const yh = wh[t - 2];
      const yl = wl[t - 2];
      const s1h = rh(yh, yl, 19) ^ rh(yh, yl, 61) ^ (yh >>> 6);
      const s1l = rl(yh, yl, 19) ^ rl(yh, yl, 61) ^ ((yl >>> 6) | (yh << 26));
      const lo = (wl[t - 16] >>> 0) + (s0l >>> 0) + (wl[t - 7] >>> 0) + (s1l >>> 0);
      wl[t] = lo;
      wh[t] = wh[t - 16] + s0h + wh[t - 7] + s1h + Math.floor(lo / 0x100000000);
    }
    let [ah, bh, ch, dh, eh, fh, gh, xh] = hh;
    let [al, bl, cl, dl, el, fl, gl, xl] = hl;
    for (let t = 0; t < 80; t += 1) {
      const sig1h = rh(eh, el, 14) ^ rh(eh, el, 18) ^ rh(eh, el, 41);
      const sig1l = rl(eh, el, 14) ^ rl(eh, el, 18) ^ rl(eh, el, 41);
      const chh = (eh & fh) ^ (~eh & gh);
      const chl = (el & fl) ^ (~el & gl);
      const t1l = (xl >>> 0) + (sig1l >>> 0) + (chl >>> 0) + K512[t][1] + wl[t];
      const t1h = (xh + sig1h + chh + K512[t][0] + wh[t] + Math.floor(t1l / 0x100000000)) >>> 0;
      const sig0h = rh(ah, al, 28) ^ rh(ah, al, 34) ^ rh(ah, al, 39);
      const sig0l = rl(ah, al, 28) ^ rl(ah, al, 34) ^ rl(ah, al, 39);
      const majh = (ah & bh) ^ (ah & ch) ^ (bh & ch);
      const majl = (al & bl) ^ (al & cl) ^ (bl & cl);
      const t2l = (sig0l >>> 0) + (majl >>> 0);
      const t2h = (sig0h + majh + Math.floor(t2l / 0x100000000)) >>> 0;
      xh = gh;
      xl = gl;
      gh = fh;
      gl = fl;
      fh = eh;
      fl = el;
      const el2 = (dl >>> 0) + (t1l >>> 0);
      eh = (dh + t1h + Math.floor(el2 / 0x100000000)) >>> 0;
      el = el2 >>> 0;
      dh = ch;
      dl = cl;
      ch = bh;
      cl = bl;
      bh = ah;
      bl = al;
      const al2 = (t1l >>> 0) + (t2l >>> 0);
      ah = (t1h + t2h + Math.floor(al2 / 0x100000000)) >>> 0;
      al = al2 >>> 0;
    }
    const add = (i, hi, lo) => {
      const sum = hl[i] + (lo >>> 0);
      hl[i] = sum;
      hh[i] = hh[i] + hi + Math.floor(sum / 0x100000000);
    };
    [
      [ah, al],
      [bh, bl],
      [ch, cl],
      [dh, dl],
      [eh, el],
      [fh, fl],
      [gh, gl],
      [xh, xl],
    ].forEach(([hi, lo], i) => add(i, hi, lo));
  }
  const result = new Uint8Array(64);
  const resultView = new DataView(result.buffer);
  for (let i = 0; i < 8; i += 1) {
    resultView.setUint32(i * 8, hh[i], false);
    resultView.setUint32(i * 8 + 4, hl[i], false);
  }
  return result.subarray(0, outBytes);
};

/** SHA-2. bits: 256 | 384 | 512 */
export const sha = (bits, ...parts) => {
  const data = parts.length === 1 ? parts[0] : concat(...parts);
  if (bits === 256) return sha256(data);
  if (bits === 384) return sha512Core(data, IV384, 48);
  if (bits === 512) return sha512Core(data, IV512, 64);
  throw new Error(`SHA-${bits}은 다루지 않아요.`);
};

// ── RC4 ───────────────────────────────────────────────────────────────
export const rc4 = (key, data) => {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + s[i] + key[i % key.length]) & 255;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
  }
  const out = new Uint8Array(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n += 1) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
};

// ── AES (표 방식) ─────────────────────────────────────────────────────
const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
{
  const rotl8 = (x, n) => ((x << n) | (x >> (8 - n))) & 0xff;
  let p = 1;
  let q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q ^= q << 1;
    q ^= q << 2;
    q ^= q << 4;
    q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    SBOX[p] = (q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63) & 0xff;
  } while (p !== 1);
  SBOX[0] = 0x63;
  for (let i = 0; i < 256; i += 1) INV_SBOX[SBOX[i]] = i;
}
const gmul = (a, b) => {
  let result = 0;
  for (; b; b >>= 1) {
    if (b & 1) result ^= a;
    a = (a << 1) ^ (a & 0x80 ? 0x11b : 0);
  }
  return result & 0xff;
};
const word = (b0, b1, b2, b3) => ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
const ror8 = (x) => ((x >>> 8) | (x << 24)) >>> 0;
const tables = (base) => {
  const t1 = new Uint32Array(base);
  const t2 = t1.map(ror8);
  const t3 = t2.map(ror8);
  const t4 = t3.map(ror8);
  return [t1, t2, t3, t4];
};
const [T1, T2, T3, T4] = tables(Array.from({ length: 256 }, (_, x) => word(gmul(SBOX[x], 2), SBOX[x], SBOX[x], gmul(SBOX[x], 3))));
const [T5, T6, T7, T8] = tables(Array.from({ length: 256 }, (_, x) => word(gmul(INV_SBOX[x], 14), gmul(INV_SBOX[x], 9), gmul(INV_SBOX[x], 13), gmul(INV_SBOX[x], 11))));
const [U1, U2, U3, U4] = tables(Array.from({ length: 256 }, (_, x) => word(gmul(x, 14), gmul(x, 9), gmul(x, 13), gmul(x, 11))));

const keyCache = new Map();
/** 열쇠(16·24·32바이트) → 암호화·풀기 라운드 열쇠 */
const expandKey = (key) => {
  const cacheKey = Array.from(key).join(",");
  if (keyCache.has(cacheKey)) return keyCache.get(cacheKey);
  const rounds = { 16: 10, 24: 12, 32: 14 }[key.length];
  if (!rounds) throw new Error(`AES 열쇠 길이가 맞지 않아요 (${key.length}바이트).`);
  const nk = key.length / 4;
  const total = (rounds + 1) * 4;
  const ke = new Uint32Array(total);
  for (let i = 0; i < nk; i += 1) ke[i] = word(key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]);
  let rcon = 1;
  for (let i = nk; i < total; i += 1) {
    let t = ke[i - 1];
    if (i % nk === 0) {
      t = word(SBOX[(t >>> 16) & 255] ^ rcon, SBOX[(t >>> 8) & 255], SBOX[t & 255], SBOX[t >>> 24]);
      rcon = gmul(rcon, 2);
    } else if (nk > 6 && i % nk === 4) {
      t = word(SBOX[t >>> 24], SBOX[(t >>> 16) & 255], SBOX[(t >>> 8) & 255], SBOX[t & 255]);
    }
    ke[i] = (ke[i - nk] ^ t) >>> 0;
  }
  // 풀기: 라운드 열쇠를 거꾸로, 가운데 라운드에는 InvMixColumns를 미리 건다 (같은 꼴의 풀기)
  const kd = new Uint32Array(total);
  for (let r = 0; r <= rounds; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      const t = ke[(rounds - r) * 4 + c];
      kd[r * 4 + c] = r === 0 || r === rounds ? t : (U1[t >>> 24] ^ U2[(t >>> 16) & 255] ^ U3[(t >>> 8) & 255] ^ U4[t & 255]) >>> 0;
    }
  }
  const value = { rounds, ke, kd };
  if (keyCache.size > 64) keyCache.clear();
  keyCache.set(cacheKey, value);
  return value;
};

const cryptBlock = (input, inOffset, output, outOffset, { rounds, ke, kd }, decrypt) => {
  const k = decrypt ? kd : ke;
  const [A, B, C, D] = decrypt ? [T5, T6, T7, T8] : [T1, T2, T3, T4];
  const box = decrypt ? INV_SBOX : SBOX;
  let s0 = word(input[inOffset], input[inOffset + 1], input[inOffset + 2], input[inOffset + 3]) ^ k[0];
  let s1 = word(input[inOffset + 4], input[inOffset + 5], input[inOffset + 6], input[inOffset + 7]) ^ k[1];
  let s2 = word(input[inOffset + 8], input[inOffset + 9], input[inOffset + 10], input[inOffset + 11]) ^ k[2];
  let s3 = word(input[inOffset + 12], input[inOffset + 13], input[inOffset + 14], input[inOffset + 15]) ^ k[3];
  // 암호화는 열을 왼쪽으로(1,2,3), 풀기는 오른쪽으로(3,2,1) 민다
  for (let r = 1; r < rounds; r += 1) {
    const o = r * 4;
    let t0;
    let t1;
    let t2;
    let t3;
    if (decrypt) {
      t0 = A[s0 >>> 24] ^ B[(s3 >>> 16) & 255] ^ C[(s2 >>> 8) & 255] ^ D[s1 & 255] ^ k[o];
      t1 = A[s1 >>> 24] ^ B[(s0 >>> 16) & 255] ^ C[(s3 >>> 8) & 255] ^ D[s2 & 255] ^ k[o + 1];
      t2 = A[s2 >>> 24] ^ B[(s1 >>> 16) & 255] ^ C[(s0 >>> 8) & 255] ^ D[s3 & 255] ^ k[o + 2];
      t3 = A[s3 >>> 24] ^ B[(s2 >>> 16) & 255] ^ C[(s1 >>> 8) & 255] ^ D[s0 & 255] ^ k[o + 3];
    } else {
      t0 = A[s0 >>> 24] ^ B[(s1 >>> 16) & 255] ^ C[(s2 >>> 8) & 255] ^ D[s3 & 255] ^ k[o];
      t1 = A[s1 >>> 24] ^ B[(s2 >>> 16) & 255] ^ C[(s3 >>> 8) & 255] ^ D[s0 & 255] ^ k[o + 1];
      t2 = A[s2 >>> 24] ^ B[(s3 >>> 16) & 255] ^ C[(s0 >>> 8) & 255] ^ D[s1 & 255] ^ k[o + 2];
      t3 = A[s3 >>> 24] ^ B[(s0 >>> 16) & 255] ^ C[(s1 >>> 8) & 255] ^ D[s2 & 255] ^ k[o + 3];
    }
    s0 = t0 >>> 0;
    s1 = t1 >>> 0;
    s2 = t2 >>> 0;
    s3 = t3 >>> 0;
  }
  const o = rounds * 4;
  const s = [s0, s1, s2, s3];
  for (let i = 0; i < 4; i += 1) {
    const kk = k[o + i];
    const a = s[i];
    const b = s[decrypt ? (i + 3) % 4 : (i + 1) % 4];
    const c = s[(i + 2) % 4];
    const d = s[decrypt ? (i + 1) % 4 : (i + 3) % 4];
    output[outOffset + 4 * i] = box[a >>> 24] ^ (kk >>> 24);
    output[outOffset + 4 * i + 1] = box[(b >>> 16) & 255] ^ ((kk >>> 16) & 255);
    output[outOffset + 4 * i + 2] = box[(c >>> 8) & 255] ^ ((kk >>> 8) & 255);
    output[outOffset + 4 * i + 3] = box[d & 255] ^ (kk & 255);
  }
};

/** AES-CBC 암호화 (채움 없음: data는 16의 배수). R6 암호 해시에 쓴다 */
export const aesCbcEncrypt = (key, iv, data) => {
  if (data.length % 16) throw new Error("AES 암호화할 길이가 16의 배수가 아니에요.");
  const expanded = expandKey(key);
  const out = new Uint8Array(data.length);
  const block = new Uint8Array(16);
  let previous = iv;
  let prevOffset = 0;
  for (let offset = 0; offset < data.length; offset += 16) {
    for (let i = 0; i < 16; i += 1) block[i] = data[offset + i] ^ previous[prevOffset + i];
    cryptBlock(block, 0, out, offset, expanded, false);
    previous = out;
    prevOffset = offset;
  }
  return out;
};

/**
 * AES-CBC 풀기. padding이면 끝의 PKCS#7 채움을 뺀다 (채움이 망가졌으면 빼지 않고 그대로 돌려준다).
 * data 길이가 16의 배수가 아니면 남는 끝은 버린다.
 */
export const aesCbcDecrypt = (key, iv, data, { padding = true } = {}) => {
  const length = data.length - (data.length % 16);
  const expanded = expandKey(key);
  const out = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 16) {
    cryptBlock(data, offset, out, offset, expanded, true);
    for (let i = 0; i < 16; i += 1) out[offset + i] ^= offset ? data[offset - 16 + i] : iv[i];
  }
  if (!padding || !length) return out;
  const last = out[length - 1];
  if (last < 1 || last > 16) return out;
  for (let i = length - last; i < length; i += 1) if (out[i] !== last) return out;
  return out.subarray(0, length - last);
};
