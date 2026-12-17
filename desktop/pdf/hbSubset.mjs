// HarfBuzz(hb-subset wasm)로 TTF 글꼴을 쓴 글자만 남게 줄인다. 웹판(브라우저, Web Worker)이 쓴다.
//
// 데스크톱은 subset-font(같은 harfbuzzjs의 harfbuzz-subset.wasm)를 쓰고, 이 파일은 그것과 같은 순서·같은 설정으로
// 부른다 (subset-font 2.x index.js): 레이아웃 기능은 모두 두고(--layout-features=*), 뺄 표를 빼고, 쓴 글자만 남기고,
// 가변 글꼴은 축을 한 값에 고정한다. 우리 글꼴은 모두 TTF라 글꼴 형식 바꾸기(fontverter)는 하지 않는다.
// 같은 wasm·같은 설정이라 데스크톱과 같은 바이트가 나온다 (tests/web-engine.test.mjs가 맞춰 본다).

const HB_MEMORY_MODE_WRITABLE = 2;
const HB_SUBSET_SETS_DROP_TABLE_TAG = 3;
const HB_SUBSET_SETS_LAYOUT_FEATURE_TAG = 6;
const tag = (text) => [...text].reduce((value, ch) => (value << 8) + ch.charCodeAt(0), 0);

/**
 * @param {() => Promise<ArrayBuffer | Uint8Array | WebAssembly.Module>} loadWasm harfbuzz-subset.wasm 바이트(또는 모듈)
 * @returns {(font: Uint8Array, text: string, options?: { dropTables?: string[], variationAxes?: Record<string, number> }) => Promise<Uint8Array>}
 */
export const createHbSubset = (loadWasm) => {
  let ready = null;
  const harfbuzz = () => {
    if (!ready) {
      ready = (async () => {
        const source = await loadWasm();
        const { instance } = source instanceof WebAssembly.Module ? { instance: await WebAssembly.instantiate(source) } : await WebAssembly.instantiate(source);
        instance.exports._initialize();
        return instance.exports;
      })();
      ready.catch(() => {
        ready = null;
      });
    }
    return ready;
  };
  // subset-font처럼 한 번에 하나씩 (wasm 메모리를 함께 쓴다)
  let queue = Promise.resolve();
  const subset = async (font, text, { dropTables = [], variationAxes = null } = {}) => {
    const hb = await harfbuzz();
    const heap = () => new Uint8Array(hb.memory.buffer);
    const input = hb.hb_subset_input_create_or_fail();
    if (!input) throw new Error("글꼴을 줄이지 못했어요 (hb_subset_input_create_or_fail).");
    const fontBuffer = hb.malloc(font.byteLength);
    heap().set(font, fontBuffer);
    const blob = hb.hb_blob_create(fontBuffer, font.byteLength, HB_MEMORY_MODE_WRITABLE, 0, 0);
    const face = hb.hb_face_create(blob, 0);
    hb.hb_blob_destroy(blob);
    const cleanup = () => {
      hb.hb_face_destroy(face);
      hb.free(fontBuffer);
    };
    const features = hb.hb_subset_input_set(input, HB_SUBSET_SETS_LAYOUT_FEATURE_TAG);
    hb.hb_set_clear(features);
    hb.hb_set_invert(features);
    const drop = hb.hb_subset_input_set(input, HB_SUBSET_SETS_DROP_TABLE_TAG);
    for (const name of dropTables) hb.hb_set_add(drop, tag(name));
    const unicodes = hb.hb_subset_input_unicode_set(input);
    for (const ch of text) hb.hb_set_add(unicodes, ch.codePointAt(0));
    for (const [axis, value] of Object.entries(variationAxes || {})) {
      if (!hb.hb_subset_input_pin_axis_location(input, face, tag(axis), value)) {
        hb.hb_subset_input_destroy(input);
        cleanup();
        throw new Error(`글꼴의 ${axis} 축을 ${value}에 고정하지 못했어요.`);
      }
    }
    let result;
    try {
      result = hb.hb_subset_or_fail(face, input);
    } finally {
      hb.hb_subset_input_destroy(input);
    }
    if (!result) {
      cleanup();
      throw new Error("글꼴을 줄이지 못했어요 (hb_subset_or_fail).");
    }
    const out = hb.hb_face_reference_blob(result);
    const offset = hb.hb_blob_get_data(out, 0);
    const length = hb.hb_blob_get_length(out);
    const bytes = length ? heap().slice(offset, offset + length) : null;
    hb.hb_blob_destroy(out);
    hb.hb_face_destroy(result);
    cleanup();
    if (!bytes) throw new Error("글꼴을 줄이지 못했어요 (빈 결과).");
    return bytes;
  };
  return (...args) => {
    const run = queue.then(() => subset(...args));
    queue = run.catch(() => {});
    return run;
  };
};
