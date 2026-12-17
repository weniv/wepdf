// 문서 편집 상태: 쪽 목록과 쪽마다 덧붙인 것. 바꿀 때마다 이전 상태를 쌓아 실행 취소·다시 실행을 한다.
//
// 쪽 { key, src, index, rotate, base: { w, h, view, pdfRotate }, items, erase }
//   src·index: 원본 PDF와 그 안의 쪽 번호(0부터). 빈 쪽은 src가 null이다.
//   rotate: 사용자가 돌린 각도 (원본 /Rotate에 더한다)
//   base: 돌리지 않은 쪽의 크기(pt)와 보이는 영역, 원본 /Rotate
//   erase: 원래 글자를 지운 자리 [{ id, rect, image? }] (기본 틀 상자). 원래 글자 고치기는 지운 자리 + 새 글 상자다.
//          image가 참이면 그 자리의 그림을 지운 것이다 (그림 떼어 내기: 지운 그림 + 새 그림)
// 덧붙인 것 { id, type, cx, cy, nw, nh, rot, ... } — 좌표 약속은 geometry.js
// 양식 칸 값 forms { 칸 이름: 값 } — 처음 연 PDF의 양식(AcroForm)에 넣을 값 중 바꾼 것만. 쪽과 함께 실행 취소한다

const HISTORY_LIMIT = 200;

let counter = 0;
/** 이 화면에서 겹치지 않는 id (PDF 이름에도 쓸 수 있게 영문·숫자만) */
export const newId = (prefix = "i") => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

export const createPage = ({ src = null, index = 0, base, rotate = 0, items = [], erase = [] }) => ({
  key: newId("p"),
  src,
  index,
  rotate,
  base,
  items,
  erase,
});

/** 쪽을 복제할 때 덧붙인 것도 새 id로 복사한다 */
const clonePage = (page) => ({
  ...page,
  key: newId("p"),
  items: page.items.map((item) => ({ ...item, id: newId() })),
});

const NO_FORMS = Object.freeze({});

export const initialState = (pages = []) => ({ pages, forms: NO_FORMS, past: [], future: [], mergeKey: null, savedPages: pages, savedForms: NO_FORMS });

/** 실행 취소 한 칸: 쪽 목록과 양식 칸 값 */
const snapshot = (state) => ({ pages: state.pages, forms: state.forms });

const mapPage = (pages, key, fn) => {
  let changed = false;
  const next = pages.map((page) => {
    if (page.key !== key) return page;
    const updated = fn(page);
    if (updated !== page) changed = true;
    return updated;
  });
  return changed ? next : pages;
};

/** 편집 동작 하나를 쪽 목록에 적용한다. 바뀐 것이 없으면 같은 배열을 돌려준다 */
/**
 * 겹친 것의 차례 바꾸기. items는 뒤(아래)에서 앞(위) 순서다. to: front 맨 앞, back 맨 뒤, forward 한 칸 앞, backward 한 칸 뒤.
 * 여러 개를 골랐으면 고른 것끼리의 차례는 그대로 두고 함께 움직인다. 바뀐 것이 없으면 같은 배열을 돌려준다.
 */
export const arrangeList = (items, ids, to) => {
  const picked = new Set(ids);
  if (!items.some((item) => picked.has(item.id))) return items;
  let next;
  if (to === "front" || to === "back") {
    const chosen = items.filter((item) => picked.has(item.id));
    const rest = items.filter((item) => !picked.has(item.id));
    next = to === "back" ? [...chosen, ...rest] : [...rest, ...chosen];
  } else {
    next = [...items];
    if (to === "forward") {
      for (let i = next.length - 2; i >= 0; i--) if (picked.has(next[i].id) && !picked.has(next[i + 1].id)) [next[i], next[i + 1]] = [next[i + 1], next[i]];
    } else {
      for (let i = 1; i < next.length; i++) if (picked.has(next[i].id) && !picked.has(next[i - 1].id)) [next[i], next[i - 1]] = [next[i - 1], next[i]];
    }
  }
  return next.every((item, index) => item === items[index]) ? items : next;
};

export const applyEdit = (pages, action) => {
  switch (action.type) {
    case "editText":
      // 원래 글자 고치기: 지울 자리와 새 글 상자를 한 번에 (실행 취소 한 번으로 되돌린다)
      return mapPage(pages, action.pageKey, (page) => ({
        ...page,
        erase: [...(page.erase || []), ...action.erase],
        items: [...page.items, ...action.items],
      }));
    case "addItems":
      return mapPage(pages, action.pageKey, (page) => ({ ...page, items: [...page.items, ...action.items] }));
    case "updateItems": {
      return mapPage(pages, action.pageKey, (page) => {
        let changed = false;
        const items = page.items.map((item) => {
          const change = action.changes[item.id];
          if (!change) return item;
          changed = true;
          return { ...item, ...change };
        });
        return changed ? { ...page, items } : page;
      });
    }
    case "removeItems": {
      const ids = new Set(action.ids);
      return mapPage(pages, action.pageKey, (page) =>
        page.items.some((item) => ids.has(item.id)) ? { ...page, items: page.items.filter((item) => !ids.has(item.id)) } : page
      );
    }
    case "moveItems": {
      // 다른 쪽으로 옮긴다 (끌어서 쪽을 넘길 때). items: 새 쪽에서의 값
      const ids = new Set(action.items.map((item) => item.id));
      if (action.from === action.to) {
        return mapPage(pages, action.from, (page) => ({
          ...page,
          items: page.items.map((item) => action.items.find((moved) => moved.id === item.id) || item),
        }));
      }
      return pages.map((page) => {
        if (page.key === action.from) return { ...page, items: page.items.filter((item) => !ids.has(item.id)) };
        if (page.key === action.to) return { ...page, items: [...page.items, ...action.items] };
        return page;
      });
    }
    case "arrangeItems": {
      // 맨 앞으로(front)·맨 뒤로(back)·앞으로 한 칸(forward)·뒤로 한 칸(backward)
      return mapPage(pages, action.pageKey, (page) => {
        const items = arrangeList(page.items, action.ids, action.to);
        return items === page.items ? page : { ...page, items };
      });
    }
    case "rotatePages": {
      const keys = new Set(action.keys);
      let changed = false;
      const next = pages.map((page) => {
        if (!keys.has(page.key)) return page;
        changed = true;
        return { ...page, rotate: (((page.rotate + action.delta) % 360) + 360) % 360 };
      });
      return changed ? next : pages;
    }
    case "removePages": {
      const keys = new Set(action.keys);
      const next = pages.filter((page) => !keys.has(page.key));
      // PDF에는 쪽이 하나는 있어야 한다
      return next.length && next.length !== pages.length ? next : pages;
    }
    case "duplicatePages": {
      const keys = new Set(action.keys);
      if (!pages.some((page) => keys.has(page.key))) return pages;
      return pages.flatMap((page) => (keys.has(page.key) ? [page, clonePage(page)] : [page]));
    }
    case "movePages": {
      // keys를 지금 순서대로 모아 to(옮기기 전 목록에서 그 앞에 넣을 쪽의 자리, 맨 끝이면 pages.length)에 넣는다
      const keys = new Set(action.keys);
      const moving = pages.filter((page) => keys.has(page.key));
      if (!moving.length) return pages;
      const before = pages.slice(0, action.to).filter((page) => !keys.has(page.key));
      const after = pages.slice(action.to).filter((page) => !keys.has(page.key));
      const next = [...before, ...moving, ...after];
      return next.every((page, i) => page === pages[i]) ? pages : next;
    }
    case "insertPages": {
      const at = Math.max(0, Math.min(pages.length, action.at));
      return [...pages.slice(0, at), ...action.pages, ...pages.slice(at)];
    }
    case "replaceTagged": {
      // tag가 붙은 것(쪽 번호 등)을 모든 쪽에서 지우고 새로 넣는다. itemsByPage: { 쪽 key: [덧붙인 것] }
      let changed = false;
      const next = pages.map((page) => {
        const kept = page.items.filter((item) => item.tag !== action.tag);
        const added = action.itemsByPage[page.key] || [];
        if (kept.length === page.items.length && !added.length) return page;
        changed = true;
        return { ...page, items: [...kept, ...added] };
      });
      return changed ? next : pages;
    }
    case "batch":
      // 여러 동작을 실행 취소 한 번으로 (찾아 모두 바꾸기 등)
      return action.actions.reduce((current, item) => applyEdit(current, item), pages);
    default:
      return pages;
  }
};

export const docReducer = (state, action) => {
  switch (action.type) {
    case "reset":
      // dirty: 아직 파일로 저장한 적 없는 새 문서 (그림으로 만든 PDF)
      return { ...initialState(action.pages), savedPages: action.dirty ? null : action.pages };
    case "markSaved":
      return { ...state, savedPages: action.pages || state.pages, savedForms: action.forms || state.forms, mergeKey: null };
    case "undo": {
      if (!state.past.length) return state;
      const previous = state.past.at(-1);
      return {
        ...state,
        ...previous,
        past: state.past.slice(0, -1),
        future: [snapshot(state), ...state.future],
        mergeKey: null,
      };
    }
    case "redo": {
      if (!state.future.length) return state;
      return {
        ...state,
        ...state.future[0],
        past: [...state.past, snapshot(state)],
        future: state.future.slice(1),
        mergeKey: null,
      };
    }
    case "setField": {
      // 양식 칸 값. 처음 값(initial)과 같아지면 지워서, 다시 처음으로 돌리면 고친 것이 없게 한다
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const has = Object.hasOwn(state.forms, action.name);
      if (has ? same(state.forms[action.name], action.value) : same(action.initial, action.value)) return state;
      let forms = { ...state.forms };
      if (same(action.initial, action.value)) delete forms[action.name];
      else forms[action.name] = action.value;
      // 저장한 값과 같아지면 저장한 것 그대로 둔다 (다시 처음으로 돌리면 고친 것이 없게)
      if (same(forms, state.savedForms)) forms = state.savedForms;
      return { ...state, forms, past: [...state.past, snapshot(state)].slice(-HISTORY_LIMIT), future: [], mergeKey: null };
    }
    default: {
      const pages = applyEdit(state.pages, action);
      if (pages === state.pages) return state;
      // 글자를 칠 때처럼 이어지는 바꿈(같은 merge)은 실행 취소 한 번으로 되돌린다
      if (action.merge && action.merge === state.mergeKey) return { ...state, pages, future: [] };
      return {
        ...state,
        pages,
        past: [...state.past, snapshot(state)].slice(-HISTORY_LIMIT),
        future: [],
        mergeKey: action.merge || null,
      };
    }
  }
};

/** 저장한 뒤 바뀐 것이 있는지 */
export const isDirty = (state) => state.pages !== state.savedPages || state.forms !== state.savedForms;
