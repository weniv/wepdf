// 웹판 PDF 엔진을 도는 Web Worker. 화면(bridge.js)이 engine/client.js로 부탁한다.
// 큰 PDF를 저장해도 화면이 멈추지 않게 따로 돈다. 문서는 이 브라우저 안에서만 다루고 서버로 보내지 않는다.
// 이 Worker가 서버에서 받는 것은 정적 파일뿐이다: 글 상자 글꼴(app-fonts/*.ttf)과 글꼴 줄이기 wasm(HarfBuzz).
import * as pdfLib from "pdf-lib";
import hbWasmUrl from "harfbuzzjs/dist/harfbuzz-subset.wasm?url";
import * as security from "../../../../desktop/pdf/pdfSecurity.mjs";
import { createHbSubset } from "../../../../desktop/pdf/hbSubset.mjs";
import buildModule from "../../../../desktop/pdf/buildPdf.cjs";
import editModule from "../../../../desktop/pdf/editText.cjs";
import fontsModule from "../../../../desktop/pdf/fonts.cjs";
import openModule from "../../../../desktop/pdf/openPdf.cjs";
import libModule from "../../../../desktop/pdf/pdfLib.cjs";
import { createEngine } from "./core.js";

let engine = null;

const init = ({ fontBase }) => {
  const subset = createHbSubset(async () => (await fetch(hbWasmUrl)).arrayBuffer());
  fontsModule.setFontPlatform({
    readFont: async (file) => {
      const response = await fetch(new URL(file, fontBase));
      if (!response.ok) throw new Error(`글꼴을 받지 못했어요 (${file}).`);
      return new Uint8Array(await response.arrayBuffer());
    },
    subset: (bytes, text, options) => subset(bytes, text, options),
  });
  engine = createEngine({
    pdfLib,
    security,
    buildPdf: buildModule.buildPdf,
    inspectPdf: openModule.inspectPdf,
    inspectRegion: editModule.inspectRegion,
    eraseGlyphs: editModule.eraseGlyphs,
    removeAnnotations: editModule.removeAnnotations,
    loadPdf: libModule.loadPdf,
    saveOptions: libModule.SAVE_OPTIONS,
    objectsPerTick: libModule.OBJECTS_PER_TICK,
  });
};

/** 돌려줄 값 안의 바이트는 옮겨(transfer) 보낸다 (복사하지 않게) */
const transferables = (value) => {
  const out = [];
  if (value?.bytes instanceof Uint8Array) out.push(value.bytes.buffer);
  return out;
};

self.onmessage = async (event) => {
  const { id, name, payload } = event.data || {};
  try {
    if (name === "init") {
      init(payload);
      self.postMessage({ id, result: { ok: true } });
      return;
    }
    if (!engine) throw new Error("PDF 엔진을 아직 준비하지 못했어요.");
    if (!Object.hasOwn(engine, name)) throw new Error(`알 수 없는 일: ${name}`);
    const result = await engine[name](payload || {});
    // 받아 둔 원본과 같은 버퍼는 옮기면 안 된다 (옮기면 여기서 비워진다). 새로 만든 바이트만 옮긴다
    const transfer = name === "build" || name === "preview" ? transferables(result) : [];
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: { message: error?.message || String(error), code: error?.code || null } });
  }
};
