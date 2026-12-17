// 쪽 그림(화면이 pdf.js로 그린 JPEG)으로 인쇄한다 (desktop/main/main.cjs doc:print와 같은 모양).
// 보이지 않는 틀(iframe)에 쪽마다 그림 한 장을 놓고 브라우저 인쇄 창을 띄운다. 쪽마다 용지 크기가 달라도 이름 붙인 @page로 그 크기에 찍는다.

import { printWindow, waitForResources } from "../../../desktop/renderer/print/pages.js";

/** @param {Array<{ width: number, height: number, bytes: Uint8Array }>} pages pt 단위 크기와 JPEG */
export const printPages = async (pages, title = "wepdf") => {
  if (!pages?.length) return { error: "인쇄할 쪽이 없어요." };
  const urls = pages.map((page) => URL.createObjectURL(new Blob([page.bytes], { type: "image/jpeg" })));
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument;
    const css = pages
      .map((page, i) => `@page s${i}{size:${page.width}pt ${page.height}pt;margin:0}.p${i}{page:s${i};width:${page.width}pt;height:${page.height}pt}`)
      .join("\n");
    doc.open();
    doc.write("<!doctype html><html><head><meta charset=\"utf-8\"><title></title></head><body></body></html>");
    doc.close();
    doc.title = title;
    const style = doc.createElement("style");
    style.textContent = `html,body{margin:0;padding:0}img{display:block}img:not(:last-child){break-after:page}${css}`;
    doc.head.appendChild(style);
    urls.forEach((url, i) => {
      const img = doc.createElement("img");
      img.className = `p${i}`;
      img.alt = "";
      img.src = url;
      doc.body.appendChild(img);
    });
    await waitForResources(doc.body);
    return await printWindow(frame.contentWindow, title);
  } catch (error) {
    return { error: `인쇄하지 못했어요. ${error.message || ""}` };
  } finally {
    frame.remove();
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
};
