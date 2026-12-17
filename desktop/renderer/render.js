// 쪽 그림 만들기 (보이지 않는 창). AI 연결의 render_page가 고친 결과를 눈으로 확인할 수 있게, 메인(main.cjs renderPdfPage)이
// 이 창에 PDF를 주면 화면과 같은 pdf.js·같은 그리기(양식 칸·주석 모양 포함)로 쪽 하나를 PNG로 그려 돌려준다.
import { closeSource, openSource, pageBase, renderPage } from "./lib/pdfjs.js";

const MAX_SIDE = 2000;
let counter = 0;

const fromBase64 = (text) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));

/**
 * @param {{ data: string, page: number, crop?: { x, y, w, h }, long?: number }} request data: PDF 바이트(base64), page: 0부터,
 *   crop: 보이는 쪽(왼쪽 위가 0인 pt)에서 잘라 볼 곳, long: 그림의 긴 변(px)
 * @returns {Promise<{ png: string, width, height, pageCount, pageWidth, pageHeight, scale }>} png는 base64
 */
window.renderPdfPage = async ({ data, page, crop = null, long = 1400 }) => {
  counter += 1;
  const id = `render-${counter}`;
  const opened = await openSource(id, "render", fromBase64(data));
  if (!opened) throw new Error("여는 암호가 걸린 PDF는 그릴 수 없어요.");
  try {
    if (!(page >= 0 && page < opened.numPages)) throw new Error(`${page + 1}쪽이 없어요. 이 PDF는 ${opened.numPages}쪽이에요.`);
    const base = await pageBase(id, page);
    const rotation = ((base.pdfRotate % 360) + 360) % 360;
    const [pageWidth, pageHeight] = rotation % 180 ? [base.h, base.w] : [base.w, base.h];
    const area = crop
      ? {
          x: Math.max(0, Math.min(pageWidth, crop.x)),
          y: Math.max(0, Math.min(pageHeight, crop.y)),
          w: Math.max(1, Math.min(pageWidth - Math.max(0, crop.x), crop.w)),
          h: Math.max(1, Math.min(pageHeight - Math.max(0, crop.y), crop.h)),
        }
      : { x: 0, y: 0, w: pageWidth, h: pageHeight };
    const target = Math.min(MAX_SIDE, Math.max(200, long));
    // 잘라 볼 때는 크게 그리되, 쪽 전체 그림이 너무 커지지 않게 (pt당 최대 8px)
    const scale = Math.min(8, target / Math.max(area.w, area.h), Math.sqrt(60_000_000 / (pageWidth * pageHeight)));
    const full = document.createElement("canvas");
    await renderPage(id, page, full, { scale, rotation }).promise;
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(area.w * scale));
    out.height = Math.max(1, Math.round(area.h * scale));
    const context = out.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, out.width, out.height);
    context.drawImage(full, area.x * scale, area.y * scale, area.w * scale, area.h * scale, 0, 0, out.width, out.height);
    full.width = 0;
    full.height = 0;
    const png = out.toDataURL("image/png").split(",")[1];
    return { png, width: out.width, height: out.height, pageCount: opened.numPages, pageWidth, pageHeight, scale, area };
  } finally {
    await closeSource(id);
  }
};
window.renderReady = true;
