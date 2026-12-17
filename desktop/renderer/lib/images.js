// 넣은 그림(도장·서명·사진). PDF에는 PNG·JPEG만 바로 들어가므로 다른 형식은 PNG로 바꾼다.
// 사진의 EXIF 방향(휴대폰으로 찍은 사진)은 PDF가 모르므로 그 방향대로 다시 그려 넣는다.
import { newId } from "./docState.js";

/** id → { id, bytes, url, width, height, name } */
const registry = new Map();

export const imageInfo = (id) => registry.get(id);
export const allImages = () => registry;

const typeOf = (bytes) => {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  return null;
};

/** JPEG의 EXIF 방향 (1이면 그대로) */
export const jpegOrientation = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 < view.byteLength) {
    if (view.getUint8(offset) !== 0xff) return 1;
    const marker = view.getUint8(offset + 1);
    const length = view.getUint16(offset + 2);
    if (marker === 0xe1 && view.getUint32(offset + 4) === 0x45786966) {
      const tiff = offset + 10;
      const little = view.getUint16(tiff) === 0x4949;
      const ifd = tiff + view.getUint32(tiff + 4, little);
      const count = view.getUint16(ifd, little);
      for (let i = 0; i < count; i += 1) {
        const entry = ifd + 2 + i * 12;
        if (entry + 10 > view.byteLength) return 1;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
      }
      return 1;
    }
    if (marker === 0xda) return 1;
    offset += 2 + length;
  }
  return 1;
};

const canvasBytes = (canvas, type, quality) =>
  new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject) : reject(new Error("그림을 바꾸지 못했어요."))),
      type,
      quality
    )
  );

/**
 * 그림 바이트를 등록하고 { id, url, width, height }를 돌려준다. id를 주면 그 id로 등록한다 (저장한 PDF에서 되살릴 때).
 */
export const registerImage = async (input, { id = newId("img"), name = "" } = {}) => {
  if (registry.has(id)) return registry.get(id);
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let type = typeOf(bytes);
  const bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: "from-image" });
  const { width, height } = bitmap;
  const rotated = type === "image/jpeg" && jpegOrientation(bytes) !== 1;
  if (!type || rotated) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    type = type === "image/jpeg" ? "image/jpeg" : "image/png";
    bytes = await canvasBytes(canvas, type, 0.92);
  }
  bitmap.close();
  const info = { id, bytes, type, width, height, name, url: URL.createObjectURL(new Blob([bytes], { type })) };
  registry.set(id, info);
  return info;
};

/**
 * 흰 바탕을 투명하게 한 새 그림을 만든다 (종이에 찍어 스캔한 도장). threshold: 이보다 밝은 점을 지운다
 */
export const removeWhiteBackground = async (id, threshold = 235) => {
  const info = registry.get(id);
  const bitmap = await createImageBitmap(new Blob([info.bytes]));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const data = context.getImageData(0, 0, canvas.width, canvas.height);
  const pixels = data.data;
  const soft = 255 - threshold;
  for (let i = 0; i < pixels.length; i += 4) {
    const light = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    if (light >= threshold) {
      // 경계가 거칠지 않게 밝을수록 더 투명하게
      pixels[i + 3] = Math.round(pixels[i + 3] * Math.max(0, (255 - light) / soft) * 0.4);
    }
  }
  context.putImageData(data, 0, 0);
  return registerImage(await canvasBytes(canvas, "image/png"), { name: info.name });
};

/** 저장할 때 보낼 그림 바이트 (쓰인 것만) */
export const imagesFor = (pages) => {
  const out = {};
  for (const page of pages) {
    for (const item of page.items) {
      if (item.type === "image" && registry.has(item.image)) out[item.image] = registry.get(item.image).bytes;
    }
  }
  return out;
};
