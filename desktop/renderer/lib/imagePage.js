// 그림 한 장으로 쪽 하나 (A4, 그림 방향에 맞춰 가로·세로). 화면(그림을 쪽으로 넣기·그림으로 새 PDF)과 AI 연결(images_to_pdf·insert_image_pages)이 함께 쓴다.
import { createPage, newId } from "./docState.js";
import { newItemPlace } from "./geometry.js";

export const A4 = { w: 595.28, h: 841.89 };

/** info: { id(registerImage가 준 그림 id), width, height(px) } */
export const imagePage = (info) => {
  const landscape = info.width > info.height;
  const w = landscape ? A4.h : A4.w;
  const h = landscape ? A4.w : A4.h;
  const page = createPage({ src: null, base: { w, h, view: [0, 0, w, h], pdfRotate: 0 } });
  const fit = Math.min(w / info.width, h / info.height);
  const box = { x: (w - info.width * fit) / 2, y: (h - info.height * fit) / 2, w: info.width * fit, h: info.height * fit };
  return { ...page, items: [{ id: newId(), type: "image", image: info.id, ...newItemPlace(page, box) }] };
};
