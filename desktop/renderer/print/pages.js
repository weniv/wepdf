// 인쇄 범위와 출력 준비. DOM을 쓰지 않는 범위 계산은 단위 시험에서도 쓴다.
export const parsePageRange = (value, count) => {
  if (!Number.isInteger(count) || count < 1) throw new Error("인쇄할 쪽이 없어요.");
  if (!value.trim()) return Array.from({ length: count }, (_, i) => i);
  const selected = new Set();
  for (const part of value.split(",")) {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    const first = Number(match?.[1]), last = Number(match?.[2] ?? match?.[1]);
    if (!match || first < 1 || last < first || last > count) throw new Error(`쪽 범위를 1-${count} 안에서 입력해 주세요. 예: 1-3, 5`);
    for (let n = first; n <= last; n += 1) selected.add(n - 1);
  }
  return [...selected].sort((a, b) => a - b);
};

export const withTimeout = async (task, ms, message) => {
  let timer;
  try {
    return await Promise.race([task, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]);
  } finally {
    clearTimeout(timer);
  }
};

export const waitForResources = async (root) => {
  // 새로 그린 글이 쓰는 글꼴도 로딩을 시작하게 한다.
  root.getBoundingClientRect();
  await withTimeout(Promise.all([
    root.ownerDocument.fonts.ready,
    ...[...root.querySelectorAll("img[src]:not(.ProseMirror-separator)")].map(async (img) => {
      try { await img.decode(); } catch { throw new Error("그림을 불러오지 못했어요. 문서의 그림을 확인한 뒤 다시 인쇄해 주세요."); }
    }),
  ]), 30000, "글꼴·그림을 준비하는 데 시간이 오래 걸려요. 잠시 후 다시 시도해 주세요.");
};

export const nextLayout = () => new Promise((resolve) => {
  let frame;
  const finish = () => { cancelAnimationFrame(frame); clearTimeout(timer); resolve(); };
  // 탭이 뒤로 가거나 창이 최소화되어도 출력 준비가 멈추지 않게 한다.
  const timer = setTimeout(finish, 100);
  frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
});

/** Safari처럼 print()가 바로 돌아오는 브라우저에서도 인쇄가 끝날 때까지 원본을 유지한다. */
export const printWindow = (win, title) => new Promise((resolve) => {
  const before = win.document.title;
  if (title) win.document.title = title;
  const media = win.matchMedia("print");
  const finish = (result = { success: true }) => {
    win.removeEventListener("afterprint", onAfter);
    media.removeEventListener("change", onMedia);
    win.document.title = before;
    resolve(result);
  };
  const onAfter = () => finish();
  const onMedia = (event) => { if (!event.matches) finish(); };
  win.addEventListener("afterprint", onAfter, { once: true });
  media.addEventListener("change", onMedia);
  try { win.focus(); win.print(); }
  catch (error) { finish({ error: `인쇄하지 못했어요. ${error.message || ""}` }); }
});

/** 본문을 쪽 높이 안에서 나눈다. 들어갈 수 있는 마지막 행 경계를 우선한다. */
export const pageSlices = (height, pageHeight, boundaries = []) => {
  if (!(Number.isFinite(height) && height >= 0 && Number.isFinite(pageHeight) && pageHeight > 0)) throw new Error("용지 크기를 확인해 주세요.");
  const cuts = [...new Set(boundaries.filter((y) => Number.isFinite(y) && y > 0 && y <= height))].sort((a, b) => a - b);
  const slices = [];
  let top = 0;
  do {
    const limit = Math.min(height, top + pageHeight);
    const candidates = cuts.filter((y) => y > top + 0.5 && y <= limit + 0.01);
    const bottom = limit >= height - 0.01 ? height : candidates.at(-1) ?? limit;
    slices.push({ top, height: bottom - top });
    top = bottom;
  } while (top < height - 0.01);
  return slices;
};
