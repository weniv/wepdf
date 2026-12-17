// 설치형과 웹에서 같은 쪽을 확인한다. 화면에는 한 쪽만 만들고, 출력할 때 고른 쪽들을 만든다.
import { nextLayout, parsePageRange, waitForResources } from "./pages.js";
import "./preview.css";

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** pages: [{ width, height (pt), create: () => HTMLElement }] */
export const showPrintPreview = ({ pages, title, onPrint, onExportPdf, primary = "print" }) => {
  if (!pages.length) throw new Error("인쇄할 쪽이 없어요.");
  if (document.querySelector(".print-preview")) return Promise.resolve(null);
  const previousFocus = document.activeElement;
  const dialog = element("dialog", "print-preview");
  dialog.setAttribute("aria-label", "인쇄 미리보기");
  const header = element("header", "print-preview-header");
  const heading = element("div", "print-preview-title");
  heading.append(element("strong", "", "인쇄 미리보기"), element("span", "", title || "문서"));
  const actions = element("div", "print-preview-actions");
  const close = element("button", "", "닫기");
  const print = element("button", primary === "print" ? "is-primary" : "", "인쇄…");
  const pdf = element("button", primary === "pdf" ? "is-primary" : "", "PDF로 저장…");
  actions.append(close);
  if (onExportPdf) actions.append(pdf);
  actions.append(print);
  header.append(heading, actions);
  const controls = element("div", "print-preview-controls");
  const prev = element("button", "", "이전 쪽");
  const next = element("button", "", "다음 쪽");
  const pageInput = element("input");
  pageInput.type = "number";
  pageInput.min = "1";
  pageInput.max = String(pages.length);
  pageInput.setAttribute("aria-label", "미리볼 쪽");
  const count = element("span", "", `/ ${pages.length}쪽`);
  const zoom = element("select");
  zoom.setAttribute("aria-label", "미리보기 배율");
  for (const [value, label] of [[0, "너비에 맞춤"], [50, "50%"], [75, "75%"], [100, "100%"], [125, "125%"], [150, "150%"]]) {
    const option = element("option", "", label);
    option.value = String(value);
    zoom.append(option);
  }
  const rangeLabel = element("label", "print-preview-range", "출력할 쪽 ");
  const range = element("input");
  range.type = "text";
  range.placeholder = "전체 (예: 1-3, 5)";
  rangeLabel.append(range);
  controls.append(prev, pageInput, count, next, zoom, rangeLabel);
  const status = element("p", "print-preview-status", "용지 크기와 쪽 나눔을 확인한 뒤 출력해 주세요.");
  status.setAttribute("role", "status");
  const viewport = element("div", "print-preview-viewport");
  const sizing = element("div", "print-preview-sizing");
  const paper = element("div", "print-preview-paper");
  sizing.append(paper);
  viewport.append(sizing);
  dialog.append(header, controls, status, viewport);
  document.body.append(dialog);
  let index = 0, running = false, disposed = false;
  const resize = () => {
    const page = pages[index];
    const scale = Number(zoom.value) / 100 || Math.min(1, Math.max(0.1, (viewport.clientWidth - 64) / (page.width * 96 / 72)));
    paper.style.transform = `scale(${scale})`;
    sizing.style.width = `${page.width * 96 / 72 * scale}px`;
    sizing.style.height = `${page.height * 96 / 72 * scale}px`;
  };
  const render = () => {
    const page = pages[index];
    paper.style.width = `${page.width}pt`;
    paper.style.height = `${page.height}pt`;
    paper.replaceChildren(page.create());
    pageInput.value = String(index + 1);
    prev.disabled = running || index === 0;
    next.disabled = running || index === pages.length - 1;
    resize();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  prev.onclick = () => { index = Math.max(0, index - 1); render(); };
  next.onclick = () => { index = Math.min(pages.length - 1, index + 1); render(); };
  pageInput.onchange = () => { index = Math.max(0, Math.min(pages.length - 1, Math.round(Number(pageInput.value) || 1) - 1)); render(); };
  zoom.onchange = resize;
  // 메뉴/편집기 단축키가 미리보기 뒤 문서를 바꾸지 않게 한다. Ctrl+P는 미리보기에서 인쇄한다.
  dialog.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if ((event.ctrlKey || event.metaKey) && event.code === "KeyP") { event.preventDefault(); if (!running) print.click(); }
  });
  const run = async (job) => {
    if (running || disposed) return;
    let output;
    try {
      const indices = parsePageRange(range.value, pages.length);
      running = true;
      dialog.querySelectorAll("button,input,select").forEach((node) => { node.disabled = true; });
      status.textContent = `${indices.length}쪽을 준비하고 있어요…`;
      output = element("div", "print-output");
      const style = element("style");
      const sizes = new Map();
      for (const i of indices) {
        const page = pages[i], key = `${page.width}:${page.height}`;
        if (!sizes.has(key)) sizes.set(key, { name: `wenotePaper${sizes.size}`, ...page });
        const sheet = element("section", "print-page");
        sheet.style.cssText = `page:${sizes.get(key).name};width:${page.width}pt;height:calc(${page.height}pt - 0.02px)`;
        sheet.append(page.create());
        output.append(sheet);
      }
      style.textContent = [...sizes.values()].map((p) => `@page ${p.name}{size:${p.width}pt ${p.height}pt;margin:0}`).join("\n");
      output.prepend(style);
      document.body.append(output);
      document.body.classList.add("wenote-printing");
      await waitForResources(output);
      await nextLayout();
      const result = await job(indices);
      status.textContent = result?.error || (result?.filePath ? "PDF로 저장했어요." : "출력 창을 닫았어요. 다시 확인하거나 닫기를 눌러 주세요.");
    } catch (error) {
      status.textContent = error.message || String(error);
    } finally {
      document.body.classList.remove("wenote-printing");
      output?.remove();
      running = false;
      dialog.querySelectorAll("button,input,select").forEach((node) => { node.disabled = false; });
      prev.disabled = index === 0;
      next.disabled = index === pages.length - 1;
    }
  };
  print.onclick = () => run(onPrint);
  pdf.onclick = () => run(onExportPdf);
  return new Promise((resolve) => {
    const cleanup = () => {
      disposed = true;
      observer.disconnect();
      dialog.remove();
      if (previousFocus?.isConnected) previousFocus.focus();
      resolve(null);
    };
    dialog.addEventListener("cancel", (event) => { if (running) event.preventDefault(); });
    dialog.addEventListener("close", cleanup, { once: true });
    close.onclick = () => { if (!running) dialog.close(); };
    dialog.showModal();
    render();
    (primary === "pdf" && onExportPdf ? pdf : print).focus();
  });
};
