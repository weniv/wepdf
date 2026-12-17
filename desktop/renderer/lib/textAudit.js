// 가리기 저장 뒤 검사의 글자 근거: 저장한 PDF를 pdf.js로 다시 읽어(다른 PDF 프로그램이 글을 뽑는 방식으로)
// 가리기 상자와 겹치는 글 조각이 남았는지 본다. 지우는 코드(desktop/pdf/editText.cjs)와 셈을 나눠 쓰지 않는다:
// 지우는 쪽이 글자 자리를 잘못 셈해 남긴 글도 여기서는 pdf.js가 뽑은 자리로 잡힌다.
// 높이는 글꼴이 적은 값(Ascent)을 믿지 않고 글자 크기로 넉넉하게 잰다(기준선 아래 0.25배~위 0.95배).
// 앞뒤는 pdf.js가 잰 글 너비 그대로 쓴다 (바로 옆에 남긴 글자까지 남은 것으로 보면 알림이 쓸모없어진다).
// 데스크톱 메인(desktop/main/textAuditNode.cjs, pdf.js legacy)과 웹 문서 화면(web/client/doc/bridge.js, 화면의 pdf.js)이 함께 쓴다.

const normalize = (text) => String(text || "").toLocaleLowerCase().replace(/\s+/g, "");

/** 기본 틀 상자(왼쪽 위 0, 아래로 +) → 쪽 좌표 상자 [x0, y0, x1, y1] (editText.cjs userRect와 같은 약속이지만 따로 셈한다) */
const toUser = (rect, view) => [view[0] + rect.x, view[3] - rect.y - rect.h, view[0] + rect.x + rect.w, view[3] - rect.y];

/** pdf.js 글 조각의 넉넉한 상자 [x0, y0, x1, y1] (쪽 좌표) */
const itemBox = (item, vertical) => {
  const [a, b, c, d, e, f] = item.transform;
  const size = Math.hypot(c, d) || Math.hypot(a, b) || item.height || 1;
  const len = (x, y) => Math.hypot(x, y) || 1;
  const dir = Math.hypot(a, b) ? [a / len(a, b), b / len(a, b)] : [1, 0];
  const up = Math.hypot(c, d) ? [c / len(c, d), d / len(c, d)] : [-dir[1], dir[0]];
  // 너비를 모르면 글자 수로 어림한다 (글자 하나에 글자 크기의 0.6배)
  const measured = Math.max(item.width || 0, vertical ? item.height || 0 : 0);
  const length = measured > 0 ? measured : [...item.str].length * size * 0.6;
  const along = vertical ? [-0.6 * size, 0.6 * size] : [0, length];
  const across = vertical ? [-length, 0.95 * size] : [-0.25 * size, 0.95 * size];
  // 세로쓰기는 글자가 아래(up의 반대)로 늘어서고, 가로는 dir로 늘어선다
  const point = (s, t) => (vertical ? [e + dir[0] * s + up[0] * t, f + dir[1] * s + up[1] * t] : [e + dir[0] * s + up[0] * t, f + dir[1] * s + up[1] * t]);
  const corners = [point(along[0], across[0]), point(along[1], across[0]), point(along[0], across[1]), point(along[1], across[1])];
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

// 맞닿기만 한 것은 겹친 것으로 보지 않는다 (상자 가장자리에서 그친 옆 글자)
const touches = (a, b) => a[0] < b[2] - 0.01 && a[2] > b[0] + 0.01 && a[1] < b[3] - 0.01 && a[3] > b[1] + 0.01;

/**
 * @param {(bytes: Uint8Array) => Promise<object>} loadDocument  pdf.js 문서(PDFDocumentProxy)를 여는 함수
 * @param {Uint8Array} bytes 저장한 PDF
 * @param {Array<{ index: number, rects: Array<{ x, y, w, h }>, view: number[], labels?: Array<{ x, y, w, h, text }> }>} pages 가리기 상자가 있는 쪽 (0부터).
 *   labels: 가리기 상자 위에 일부러 얹은 글 상자 (그 자리의 그 글은 남은 글로 보지 않는다)
 * @param {string[]} needles 가린 글 (다른 쪽 본문에 같은 글이 있는지 볼 때)
 * @returns {Promise<{ leftovers: Array<{ page: number, text: number, unread?: number }>, samePages: number[] }>}
 */
export const auditText = async (loadDocument, bytes, pages, needles = []) => {
  const leftovers = [];
  const samePages = [];
  const wanted = [...new Set(needles.map(normalize).filter((text) => [...text].length >= 3))];
  const byIndex = new Map(pages.map((entry) => [entry.index, entry]));
  let doc;
  try {
    doc = await loadDocument(bytes);
  } catch {
    return { leftovers: pages.map((entry) => ({ page: entry.index + 1, text: 0, unread: 1 })), samePages };
  }
  try {
    for (let n = 1; n <= doc.numPages; n += 1) {
      const entry = byIndex.get(n - 1);
      if (!entry && !wanted.length) continue;
      let content;
      try {
        content = await (await doc.getPage(n)).getTextContent();
      } catch {
        if (entry) leftovers.push({ page: n, text: 0, unread: 1 });
        continue;
      }
      const covers = entry ? entry.rects.map((rect) => toUser(rect, entry.view)) : [];
      const labels = entry?.labels?.map((label) => ({ box: toUser(label, entry.view), text: normalize(label.text) })) || [];
      let hits = 0;
      let outside = "";
      for (const item of content.items) {
        if (!item.str || !item.str.trim() || !item.transform) continue;
        const box = itemBox(item, !!content.styles?.[item.fontName]?.vertical);
        const own = labels.some((label) => touches(box, label.box) && label.text.includes(normalize(item.str)));
        if (!own && covers.some((cover) => touches(box, cover))) hits += 1;
        else outside += item.str;
      }
      if (hits) leftovers.push({ page: n, text: hits });
      const plain = normalize(outside);
      if (wanted.some((needle) => plain.includes(needle))) samePages.push(n);
    }
  } finally {
    await doc.destroy?.();
  }
  return { leftovers, samePages };
};

/** 엔진 검사 결과(redactAudit.cjs)에 pdf.js 검사 결과를 더한다 (쪽마다 하나로) */
export const mergeTextAudit = (report, found) => {
  report.textChecked = true;
  for (const entry of found.leftovers) {
    const existing = report.leftovers.find((item) => item.page === entry.page);
    if (existing) Object.assign(existing, { text: entry.text, unread: (existing.unread || 0) + (entry.unread || 0) });
    else report.leftovers.push({ page: entry.page, glyphs: 0, loose: 0, unread: entry.unread || 0, annotations: 0, text: entry.text });
  }
  if (found.samePages.length) report.elsewhere.push(`본문 ${found.samePages.join(", ")}쪽`);
  report.leftovers.sort((a, b) => a.page - b.page);
  return report;
};

/**
 * 확인 창을 다시 띄울지 가르는 열쇠: 찾은 내용(쪽·종류·개수·칸 이름·얹은 글 상자)마다 하나.
 * 같은 쪽이라도 남은 글 수가 달라지면 열쇠가 달라져 창을 다시 띄운다
 */
export const findingKeys = ({ leftovers = [], fields = [], elsewhere = [], labels = [] }) => [
  ...leftovers.map((item) => `left:${item.page}:t${item.text || 0}:g${item.glyphs || 0}:l${item.loose || 0}:u${item.unread || 0}:a${item.annotations || 0}`),
  ...fields.map((item) => `field:${item.page}:${item.names.join(",")}`),
  ...elsewhere.map((place) => `else:${place}`),
  ...labels.map((item) => `label:${item.page}:${item.start}`),
];
