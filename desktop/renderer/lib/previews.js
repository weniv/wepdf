// 원래 글자를 지운 쪽은 화면에서도 지운 모양으로 그린다.
// 메인이 그 쪽 하나만 든 PDF(글자를 실제로 지운 것)를 만들어 주면 pdf.js 원본으로 열어 그 쪽 대신 그린다.
// 저장할 때와 같은 방법(desktop/pdf/editText.cjs)으로 지우므로 화면과 저장한 PDF가 같다.
import { useEffect, useState } from "react";
import { openSource } from "./pdfjs.js";
import { redactRects as redactRectsOf } from "./redactText.js";

const cache = new Map();
const NONE = [];
let counter = 0;

// 가리기 상자(redact)도 저장할 때(buildPdf.cjs, 같은 redactText.js)처럼 그 아래 원래 글자를 지운 모양으로 그린다
const redactRects = (page) => redactRectsOf(page.items);
const eraseRects = (page) => [...(page.erase || []).map((part) => (part.image ? { ...part.rect, image: true } : part.rect)), ...redactRects(page)];
/** 화면에 그릴 때 지울 자리가 바뀌었는지 알아보는 열쇠 (가리기 상자를 옮기면 바뀐다) */
export const eraseKey = (page) => JSON.stringify(eraseRects(page));
const keyOf = (page) => `${page.src}:${page.index}:${JSON.stringify(eraseRects(page))}`;

/** 그릴 원본 { src, index }: 지운 자리가 없으면 원래 쪽, 있으면 미리 만든 쪽 (Promise) */
export const displaySource = (page) => {
  if (!page.src || !eraseRects(page).length) return Promise.resolve({ src: page.src, index: page.index });
  const key = keyOf(page);
  if (!cache.has(key)) {
    const pending = window.wenotePdf
      .previewPage({ src: page.src, index: page.index, rects: eraseRects(page), view: page.base.view })
      .then(async (result) => {
        if (!result?.bytes) throw new Error(result?.error || "쪽을 만들지 못했어요.");
        counter += 1;
        const id = `preview${counter}`;
        await openSource(id, "preview", result.bytes);
        return { src: id, index: 0 };
      });
    pending.catch(() => cache.delete(key));
    cache.set(key, pending);
  }
  return cache.get(key).catch(() => ({ src: page.src, index: page.index }));
};

/** 문서를 새로 열면 비운다 (pdf.js 원본도 함께 닫힌다) */
export const clearPreviews = () => cache.clear();

/**
 * 쪽을 그릴 원본. 미리 만든 쪽이 준비될 때까지는 원래 쪽을 그린다.
 * erase는 그 원본에 이미 지워져 있는 자리다 (아직 반영되지 않은 자리는 PageView가 잠깐 덮어 둔다).
 */
export const useDisplaySource = (page) => {
  const [shown, setShown] = useState(() => ({ src: page.src, index: page.index, erase: NONE }));
  const key = eraseKey(page);
  useEffect(() => {
    let live = true;
    const erase = page.erase || NONE;
    displaySource(page).then(
      (value) =>
        live &&
        setShown((previous) => {
          // 미리 만들지 못해 원래 쪽을 그리면 지운 자리가 없다
          const done = value.src === page.src && value.index === page.index ? NONE : erase;
          return previous.src === value.src && previous.index === value.index && previous.erase === done ? previous : { ...value, erase: done };
        })
    );
    return () => {
      live = false;
    };
    // 지울 자리(erase 배열·가리기 상자)가 바뀔 때만 다시 구한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.src, page.index, page.erase, key]);
  return shown;
};
