// wepdf 문서 화면 (탭 하나)
//
// 메인 프로세스에서 받은 PDF 바이트를 pdf.js로 열어 쪽 목록을 만들고(docState.js), 덧붙인 것과 쪽 정리를 고친 뒤
// 저장할 때 쪽 목록과 그림을 메인으로 보낸다. PDF 파일은 메인(desktop/pdf/buildPdf.cjs)이 만든다.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import Toolbar, { nextZoom } from "./components/Toolbar.jsx";
import PropertyBar from "./components/PropertyBar.jsx";
import Viewer from "./components/Viewer.jsx";
import Thumbnails from "./components/Thumbnails.jsx";
import StampMenu from "./components/StampMenu.jsx";
import ChartDialog from "./components/ChartDialog.jsx";
import FindBar from "./components/FindBar.jsx";
import StartScreen from "./components/StartScreen.jsx";
import { ContextMenu } from "./components/Controls.jsx";
import { LinkDialog, PageNumberDialog, RedactionDialog, PasswordDialog, RemovePasswordDialog, SetPasswordDialog, ShortcutsDialog, SignatureDialog, SplitDialog } from "./components/Dialogs.jsx";
import Outline from "./components/Outline.jsx";
import { EditorContext } from "./components/editorContext.js";
import { createPage, docReducer, initialState, isDirty, newId } from "./lib/docState.js";
import { baseBoxOf, clampBox, displayBoxOf, displaySize, intersects, itemBox, newItemPlace, normalizeAngle, placeItem, toBase, toDisplay, totalRotation } from "./lib/geometry.js";
import { A4, imagePage } from "./lib/imagePage.js";
import { closeSources, openSource, outlineOf, pageFields, pageImageBytes, pageImages, pageLinks, pageNotes, pageText, renderForPrint, sourceBases, webUrl } from "./lib/pdfjs.js";
import { showPrintPreview } from "./print/preview.js";
import { imageInfo, imagesFor, registerImage, removeWhiteBackground } from "./lib/images.js";
import { layoutText, lineWidth } from "./lib/textLayout.js";
import { fontForPdf, fontOf } from "./lib/fontList.js";
import { PAGE_NUMBER_TAG, pageNumberItems } from "./lib/pageNumbers.js";
import { clearPreviews, displaySource } from "./lib/previews.js";
import { itemBaseBox, redactRects, redactTextItems, replaceVisibleText } from "./lib/redactText.js";
import { findingKeys } from "./lib/textAudit.js";
import { lineBoxAt } from "./lib/textLines.js";
import { OPEN_BROKEN, errorDetail } from "./lib/errorText.js";
import MergeDialog from "./components/MergeDialog.jsx";
import { DEFAULT_STYLES, ONE_SHOT_TOOLS, TOOLS, isOldCover, isPlainCover, linePlace, styleKeyOf, toolOf } from "./lib/tools.js";

const api = window.wenotePdf;
const STYLE_STORAGE = "wenote-pdf:styles";
const NUMBER_STORAGE = "wenote-pdf:page-numbers";
const CLIPBOARD_TYPE = "application/x-wenote-pdf";
const NO_SELECTION = { pageKey: null, ids: [] };
const ITEM_TITLES = { text: "글 상자", image: "그림", rect: "사각형", ellipse: "원", ink: "펜", line: "선" };

const loadJson = (key, fallback) => {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value && typeof value === "object" ? value : fallback;
  } catch {
    return fallback;
  }
};
const saveJson = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 저장 못 해도 이번 창에서는 그대로 쓴다
  }
};

const isTyping = (target) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
const toBase64 = (bytes) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** 글 상자의 글·모양을 바꾸고 다시 배치한다 (왼쪽 위, 가운데 맞춤이면 가운데, 오른쪽 맞춤이면 오른쪽 끝을 지킨다) */
const relayoutText = (page, item, patch) => {
  const next = { ...item, ...patch };
  const layout = layoutText(next);
  const box = itemBox(item, page);
  const [w, h] = box.turn % 180 ? [layout.nh, layout.nw] : [layout.nw, layout.nh];
  const align = item.align || "left";
  const x = box.turn ? box.x : align === "center" ? box.x + box.w / 2 - w / 2 : align === "right" ? box.x + box.w - w : box.x;
  return { ...patch, lines: layout.lines, ...placeItem(item, page, { x, y: box.y, w, h }) };
};

/**
 * 원래 줄 너비에 맞는 자간 (글자 크기에 대한 비율). 원래 PDF가 글자 사이를 좁히거나 넓혀 썼으면 그만큼 따라간다.
 * 첫 줄의 첫 글자 왼쪽부터 끝 글자 오른쪽까지가 원래 너비다 (자간은 글자마다 뒤에 붙어 끝 글자 뒤 몫은 빼고 잰다).
 */
const fitTracking = (found, style) => {
  const line = found.text.split("\n")[0];
  const count = [...line].length;
  if (count < 2 || !found.firstWidth) return undefined;
  const natural = lineWidth(line, style.font, style.bold, style.weight) * style.size;
  const tracking = Math.round(((found.firstWidth - natural) / (style.size * (count - 1))) * 1000) / 1000;
  return Math.abs(tracking) < 0.005 ? undefined : Math.min(0.2, Math.max(-0.2, tracking));
};

/** 덮기만 하는 불투명 상자 (선 없음, 가리기 아님) */
const COVER_NOTICE_STORAGE = "wenote-pdf:old-cover-notices";

/** 저장할 때 메인으로 보낼 쪽 목록 */
const savePages = (pages) =>
  pages.map((page) => ({ src: page.src, index: page.index, rotate: totalRotation(page), view: page.base.view, items: page.items, erase: page.erase || [] }));

/** PDF에서 떼어 낸 그림의 이름 (내보낼 때는 문서 이름을 쓴다) */
const LIFTED_NAME = "떼어 낸 그림";

/** 쪽에 그려진 그림 (떼어 낸 그림은 지운 모양에서 읽으므로 빠진다). 쪽을 거의 다 덮는 그림(스캔한 쪽)은 뺀다 */
const imagesOf = async (page) => {
  if (!page.src) return [];
  const shown = await displaySource(page);
  const list = await pageImages(shown.src, shown.index);
  return list.filter((image) => image.box.w * image.box.h < page.base.w * page.base.h * 0.85);
};

/** 쪽 글자 조각 (원래 글자를 지운 쪽은 지운 모양에서) */
const runsOf = async (page) => {
  if (!page.src) return [];
  const shown = await displaySource(page);
  return pageText(shown.src, shown.index).catch(() => []);
};

const formatBytes = (size) => (size > 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(size / 1024))}KB`);

let toastId = 0;
// 전자서명이 있는 PDF를 저장할 때 알리는 말 (desktop/pdf/notices.cjs SIGNED와 같다)
const SIGNED_NOTICE = "이 PDF에는 전자서명이 있어요. 고쳐서 저장하면 서명이 무효가 돼요. 원본은 그대로 두고 다른 이름으로 저장해요.";

const App = () => {
  const [status, setStatus] = useState("loading");
  const [meta, setMeta] = useState({ filePath: null, name: "", primary: null, recentFiles: [] });
  // 암호(보안 설정)가 걸린 원본 PDF의 id. 그 쪽이 남아 있는 동안은 저장·인쇄할 수 없다
  const [encrypted, setEncrypted] = useState(() => new Set());
  // 전자서명이 있는 원본 PDF의 id. 그 쪽을 저장할 때 서명이 무효가 된다고 한 번 알린다
  const signedSources = useRef(new Set());
  const signedWarned = useRef(false);
  const [doc, dispatch] = useReducer(docReducer, initialState([]));
  const [tool, setToolState] = useState("select");
  const [styles, setStyles] = useState(() => {
    const saved = loadJson(STYLE_STORAGE, {});
    return Object.fromEntries(Object.entries(DEFAULT_STYLES).map(([key, value]) => [key, { ...value, ...(saved[key] || {}) }]));
  });
  const [selection, setSelection] = useState(NO_SELECTION);
  const [editing, setEditing] = useState(null);
  // 고르기 도구로 끌어 감싼 PDF 글자 { pageKey, text, boxes } (Ctrl+C로 복사)
  const [textPick, setTextPick] = useState(null);
  const pickHinted = useRef(false);
  // 글자 고치기가 글자를 찾지 못해 함께 만든 흰 상자 (빈 글 상자 id → 흰 상자 id). 글 상자를 비운 채 두면 함께 지운다
  const blankCovers = useRef(new Map());
  // 써넣는 중인 양식 칸 { pageKey, id }
  const [formEditing, setFormEditing] = useState(null);
  // 양식 칸 목록 ("원본:쪽" → Promise<칸[]>)
  const fieldCache = useRef(new Map());
  const [selectedPages, setSelectedPages] = useState(() => new Set());
  const [currentKey, setCurrentKey] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [showThumbnails, setShowThumbnails] = useState(true);
  const [pendingImage, setPendingImage] = useState(null);
  const [stampMenu, setStampMenu] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [find, setFind] = useState({ open: false, query: "", results: [], index: 0, searching: false, replace: false, replacement: "" });
  const [toasts, setToasts] = useState([]);
  const [saving, setSaving] = useState(false);
  // 오래 걸리는 일(인쇄 준비)의 진행 상황. 상태 줄에 보인다
  const [busy, setBusy] = useState(null);
  const viewerRef = useRef(null);
  const imageButtonRef = useRef(null);
  const thumbsFocused = useRef(false);
  const clipboardRef = useRef(null);
  // 가리기가 그림은 덮기만 한다는 알림은 탭마다 한 번
  const coverNoticeShown = useRef({});
  // 편집 동작(editor)이 쪽으로 옮길 때 쓴다 (goToPage는 아래에서 만든다)
  const goToRef = useRef(null);
  // 가리기 저장 뒤 검사에서 이미 알린 것 (같은 창을 되풀이하지 않게, 문서를 열 때 비운다)
  const seenFindings = useRef(new Set());
  const linkFollowedAt = useRef(0);
  // 글자 고치기는 누르면 비동기로 시작한다. 끝나기 전에 다시 누르면(두 번 누르기) 같은 줄을 두 번 고치므로 받지 않는다
  const retypeBusy = useRef(false);
  // 마지막으로 복사한 덧붙인 것 (오른쪽 단추 메뉴의 붙여넣기는 브라우저가 클립보드를 내주지 않을 수 있어 이것을 쓴다)
  const lastCopied = useRef(null);

  const pages = doc.pages;
  const dirty = isDirty(doc);
  const readOnly = useMemo(() => pages.some((page) => page.src && encrypted.has(page.src)), [pages, encrypted]);
  // 옆 막대: 쪽 목록(pages) 또는 책갈피(outline). 책갈피는 처음 연 PDF의 것
  const [sidePanel, setSidePanel] = useState("pages");
  const [outline, setOutline] = useState([]);
  // 이벤트·메뉴 처리에서 지금 값을 읽는다 (한 번 만든 함수가 옛 값을 붙들지 않게)
  const latest = useRef({});
  latest.current = { doc, meta, tool, styles, selection, editing, selectedPages, currentKey, pendingImage, find, zoom, busy, readOnly, textPick, outline };

  // 원래 글자 고치기에서 앱에 없는 글꼴을 알린 이름들 (같은 글꼴은 한 번만 알린다)
  const fontNotices = useRef(new Set());

  const toast = useCallback((message, kind = "info", timeout = 3600) => {
    toastId += 1;
    const id = toastId;
    setToasts((list) => [...list, { id, message, kind }]);
    setTimeout(() => setToasts((list) => list.filter((item) => item.id !== id)), timeout);
  }, []);

  // 실행 취소·쪽 지우기로 사라진 것은 고른 것에서도 뺀다
  useEffect(() => {
    const byKey = new Map(pages.map((page) => [page.key, page]));
    const exists = (pageKey, id) => byKey.get(pageKey)?.items.some((item) => item.id === id);
    setSelection((previous) => {
      if (!previous.ids.length) return previous;
      const ids = previous.ids.filter((id) => exists(previous.pageKey, id));
      if (ids.length === previous.ids.length) return previous;
      return ids.length ? { pageKey: previous.pageKey, ids } : NO_SELECTION;
    });
    setEditing((previous) => (previous && !exists(previous.pageKey, previous.id) ? null : previous));
    setSelectedPages((previous) => {
      const next = new Set([...previous].filter((key) => byKey.has(key)));
      return next.size === previous.size ? previous : next;
    });
  }, [pages]);

  useEffect(() => saveJson(STYLE_STORAGE, styles), [styles]);
  useEffect(() => {
    api.setDirty(dirty);
  }, [dirty]);

  // 지금 보는 쪽을 메인에 알린다 (AI 연결의 get_open_pdfs가 "지금 보는 쪽"을 안다)
  const currentNumberForAi = Math.max(0, pages.findIndex((page) => page.key === currentKey)) + 1;
  useEffect(() => {
    if (status !== "ready" || !api.setCurrentPage) return undefined;
    const timer = setTimeout(() => api.setCurrentPage(currentNumberForAi, pages.length), 300);
    return () => clearTimeout(timer);
  }, [currentNumberForAi, pages.length, status]);

  // 자동 보관: 고친 내용이 있으면 30초에 한 번쯤 메인이 recovery/에 보관한다 (멈추거나 갑자기 꺼져도 다음에 되살린다). PC 설치형만
  // 고칠 때마다 타이머를 다시 걸면 쉬지 않고 고치는 동안 한 번도 보관하지 않으므로, 걸린 타이머가 있으면 그대로 둔다
  const lastAutosave = useRef(0);
  const autosaveTimer = useRef(null);
  const autosaveWarned = useRef(false);
  useEffect(() => {
    if (!api.autosave || status !== "ready" || readOnly || !dirty) {
      clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
      if (api.autosave && status === "ready" && !dirty) {
        lastAutosave.current = 0;
        api.autosave(null).catch(() => {});
      }
      return;
    }
    if (autosaveTimer.current) return;
    const wait = Math.max(5000, 30000 - (Date.now() - lastAutosave.current));
    autosaveTimer.current = setTimeout(() => {
      autosaveTimer.current = null;
      const { doc: state, readOnly: locked } = latest.current;
      if (locked || !isDirty(state)) return;
      lastAutosave.current = Date.now();
      api
        .autosave({ pages: savePages(state.pages), images: imagesFor(state.pages), forms: state.forms })
        .then((result) => {
          if (result?.failed && !autosaveWarned.current) {
            autosaveWarned.current = true;
            toast("자동 보관을 못 하고 있어요. 저장 공간이 부족할 수 있어요. 고친 내용은 저장해 두세요.", "warning", 8000);
          }
        })
        .catch(() => {});
    }, wait);
  }, [doc.pages, doc.forms, dirty, status, readOnly]);
  useEffect(() => () => clearTimeout(autosaveTimer.current), []);

  // ── 문서 불러오기 ────────────────────────────────────────────────
  const askPassword = useCallback(
    (name, retry) =>
      new Promise((resolve) =>
        setDialog({
          type: "password",
          name,
          retry,
          resolve: (value) => {
            setDialog(null);
            resolve(value);
          },
        })
      ),
    []
  );

  /** 원본 PDF 하나를 열어 쪽 목록을 만든다 (되살릴 덧붙인 것도 넣는다) */
  const pagesFromSource = useCallback(
    async (source) => {
      const opened = await openSource(source.id, source.name, source.bytes, askPassword);
      if (!opened) return null;
      // 여는 암호를 넣어 열었으면 메인(웹은 서버)도 그 암호로 풀어 저장·인쇄할 수 있게 한다
      if (source.encrypted && opened.password != null && api.unlockSource) {
        const result = await api.unlockSource({ src: source.id, password: opened.password }).catch((error) => ({ error: error.message }));
        if (result?.ok) {
          source.unlocked = true;
          if (result.signed) source.signed = true;
        }
      }
      if (source.signed) signedSources.current.add(source.id);
      const bases = await sourceBases(source.id);
      const restored = new Map((source.restored?.pages || []).map((entry) => [entry.index, entry]));
      for (const [id, bytes] of Object.entries(source.restored?.images || {})) await registerImage(bytes, { id });
      return bases.map((base, index) =>
        createPage({ src: source.id, index, base, items: restored.get(index)?.items || [], erase: restored.get(index)?.erase || [] })
      );
    },
    [askPassword]
  );

  const loadPayload = useCallback(
    async (payload) => {
      setStatus("loading");
      await closeSources();
      clearPreviews();
      fieldCache.current.clear();
      seenFindings.current = new Set();
      setTextPick(null);
      setSelection(NO_SELECTION);
      setEditing(null);
      setFormEditing(null);
      setSelectedPages(new Set());
      setFind({ open: false, query: "", results: [], index: 0, searching: false, replace: false, replacement: "" });
      setShowThumbnails(payload.showThumbnails !== false);
      const locked = payload.sources.some((source) => source.encrypted);
      setMeta({ filePath: payload.filePath, name: payload.name, primary: payload.primary, recentFiles: payload.recentFiles || [] });
      setEncrypted(new Set(payload.sources.filter((source) => source.encrypted).map((source) => source.id)));
      signedSources.current = new Set();
      signedWarned.current = false;
      try {
        let list = [];
        for (const source of payload.sources) {
          const made = await pagesFromSource(source);
          if (made) list = list.concat(made);
        }
        // 암호를 넣어 푼 원본은 저장·인쇄할 수 있다
        const stillLocked = payload.sources.filter((source) => source.encrypted && !source.unlocked);
        const unlockedNow = payload.sources.some((source) => source.encrypted && source.unlocked);
        if (unlockedNow) setEncrypted(new Set(stillLocked.map((source) => source.id)));
        for (const image of payload.images || []) {
          try {
            list.push(imagePage(await registerImage(image.bytes, { name: image.name })));
          } catch {
            toast(`'${image.name}'은(는) 열 수 없는 그림이에요.`, "error");
          }
        }
        if (!list.length) {
          dispatch({ type: "reset", pages: [] });
          setStatus("empty");
          return;
        }
        // 덮기만 하는 상자(0.6.1까지의 가리기, 글자 고치기의 흰 덮개)가 있으면 아래 글자는 지워지지 않았다고 한 번 알린다
        const noticeKey = payload.filePath || payload.name || "";
        const noticed = loadJson(COVER_NOTICE_STORAGE, []);
        if (list.some((page) => page.items.some((item) => isOldCover(item))) && !noticed.includes(noticeKey)) {
          saveJson(COVER_NOTICE_STORAGE, [...noticed, noticeKey].slice(-200));
          toast("이 문서에는 덮기만 하는 상자(예전 판의 가리기나 글자 고치기의 흰 덮개)가 있어요. 상자 아래 원래 글자는 지워지지 않았어요. 지우려면 상자를 오른쪽 단추로 눌러 '가리기로 바꾸기'를 고르세요.", "warning", 10000);
        }
        // 그림으로 만든 문서·자동 보관본에서 되살린 문서는 아직 파일로 저장하지 않은 문서다
        dispatch({ type: "reset", pages: list, dirty: !!payload.images || !!payload.recovered });
        // AI가 "이 쪽을 보여 줘"라고 연 파일은 그 쪽부터 (open_in_wepdf의 page)
        const start = payload.startPage ? list[Math.min(list.length, payload.startPage) - 1] : null;
        startKey.current = start?.key || null;
        setCurrentKey((start || list[0]).key);
        needsFit.current = true;
        setStatus("ready");
        const signed = payload.sources.some((source) => source.signed);
        if (unlockedNow) {
          const unlockedText = "암호를 풀어 열었어요. 고칠 수 있고, 저장하면 같은 암호로 다시 잠가요 (처음 저장할 때는 다른 이름으로 저장을 물어요. 암호 없는 사본은 파일 → 암호 빼고 저장). 이 문서는 자동 보관하지 않아요.";
          toast(signed ? `${unlockedText} ${SIGNED_NOTICE}` : unlockedText, signed ? "warning" : "info", 9000);
        } else if (payload.notice) toast(payload.notice, locked || signed ? "warning" : "info", signed ? 9000 : 6000);
      } catch (error) {
        console.error(error);
        setStatus("error");
        // 웹판: 열기 전에 '고친 내용 있음'·파일 이름으로 정해 둔 탭을 빈 탭으로 되돌린다
        api.loadFailed?.();
        toast(`PDF를 열지 못했어요. ${errorDetail(error, OPEN_BROKEN)}`.trim(), "error", 8000);
      }
    },
    [pagesFromSource, toast]
  );

  useEffect(() => {
    api.getInitialDocument().then((payload) => payload && loadPayload(payload));
    const offs = [
      api.on("doc:load", loadPayload),
      api.on("app:recent", (recentFiles) => setMeta((previous) => ({ ...previous, recentFiles }))),
      api.on("app:notice", ({ message, kind }) => toast(message, kind)),
      api.on("settings:thumbnails", setShowThumbnails),
    ];
    return () => offs.forEach((off) => off());
  }, [loadPayload, toast]);

  // 책갈피(목차): 처음 연 PDF에 있으면 옆 막대에 '책갈피' 탭을 보인다
  useEffect(() => {
    if (status !== "ready" || !meta.primary) {
      setOutline([]);
      return undefined;
    }
    let live = true;
    outlineOf(meta.primary)
      .then((items) => live && setOutline(items))
      .catch(() => live && setOutline([]));
    return () => {
      live = false;
    };
  }, [status, meta.primary]);
  useEffect(() => {
    if (!outline.length) setSidePanel("pages");
  }, [outline]);
  /** 책갈피를 눌렀다: 그 쪽으로 가거나(문서 안), 바깥 주소면 묻고 연다 */
  const pickOutline = (entry) => {
    if (entry.url) {
      setDialog({ type: "link", url: entry.url });
      return;
    }
    const list = latest.current.doc.pages;
    const index = list.findIndex((page) => page.src === latest.current.meta.primary && page.index === entry.page);
    if (index < 0) toast("책갈피가 가리키는 쪽이 지금 문서에 없어요 (지웠거나 따로 저장한 쪽).", "warning");
    else goToRef.current(index);
  };

  // 문서를 처음 열었을 때만 쪽 폭에 맞춘다 (너무 크게는 하지 않는다). 쪽 순서를 바꿔도 배율은 그대로 둔다
  const needsFit = useRef(false);
  const startKey = useRef(null);
  useEffect(() => {
    if (status !== "ready" || !needsFit.current) return;
    needsFit.current = false;
    requestAnimationFrame(() => {
      const fit = viewerRef.current?.fitZoom("width");
      if (fit) setZoom(Math.min(1.5, Math.max(0.25, fit)));
    });
    // 배율을 맞춘 뒤 그 쪽으로 옮긴다
    const key = startKey.current;
    startKey.current = null;
    if (key) {
      setTimeout(() => {
        viewerRef.current?.scrollToPage(key);
        setCurrentKey(key);
      }, 150);
    }
  }, [status, pages]);

  // 고치던 글 상자에서 벗어나면(다른 것을 고르기, 빈 곳 누르기, 도구 바꾸기, 입력란 밖으로) 아무것도 쓰지 않은 글 상자는 지운다
  const lastEditing = useRef(null);
  useEffect(() => {
    const previous = lastEditing.current;
    lastEditing.current = editing;
    if (!previous || previous.id === editing?.id) return;
    const page = latest.current.doc.pages.find((candidate) => candidate.key === previous.pageKey);
    const item = page?.items.find((candidate) => candidate.id === previous.id);
    const cover = blankCovers.current.get(previous.id);
    blankCovers.current.delete(previous.id);
    if (item?.type !== "text" || item.text.trim()) return;
    const ids = [item.id, ...(cover && page.items.some((candidate) => candidate.id === cover) ? [cover] : [])];
    dispatch({ type: "removeItems", pageKey: page.key, ids });
  }, [editing]);

  // ── 편집 동작 ────────────────────────────────────────────────────
  const setTool = useCallback((next) => {
    setToolState(next);
    setStampMenu(false);
    if (next !== "image") setPendingImage(null);
    // 다른 도구를 고르면 고른 것을 풀어 속성 막대가 그 도구의 모양을 보이게 한다
    if (next !== "select") setSelection(NO_SELECTION);
    setEditing(null);
    setFormEditing(null);
    setTextPick(null);
  }, []);

  const pageOf = (key) => latest.current.doc.pages.find((page) => page.key === key);

  const editor = useMemo(() => {
    /** 원래 글꼴이 앱에 없어 다른 글꼴로 바꿔 쓸 때 알린다 (모양이 달라진 것을 앱 오류로 여기지 않게) */
    const noticeFont = (name, key) => {
      const id = name || "";
      if (fontNotices.current.has(id)) return;
      fontNotices.current.add(id);
      const label = fontOf(key).label;
      toast(
        name
          ? `원래 글꼴 '${name}'은(는) 이 앱에 없어서 '${label}' 글꼴로 바꿔 썼어요. 글자 모양과 너비가 원래와 조금 다를 수 있어요.`
          : `원래 글꼴을 PDF에서 알아내지 못해서 '${label}' 글꼴로 썼어요. 글자 모양과 너비가 원래와 조금 다를 수 있어요.`,
        "warning",
        8000
      );
    };
    const actions = {
      setTool,
      setCurrentPage: (key) => {
        if (key !== latest.current.currentKey) setCurrentKey(key);
      },
      select: (pageKey, ids) => {
        setSelection(ids.length ? { pageKey, ids } : NO_SELECTION);
        // 다른 것을 고르면 고치던 글 상자에서 벗어난다
        setEditing((current) => (current && !(current.pageKey === pageKey && ids.includes(current.id)) ? null : current));
        if (ids.length) setSelectedPages(new Set());
        setTextPick(null);
      },
      /** 끌어서 감싼 곳의 PDF 글자를 고른다 (덧붙인 것이 없을 때). Ctrl+C로 복사한다 */
      pickText: async (page, box) => {
        const found = page.src ? await textUnder(page, box) : null;
        if (!found) return false;
        setTextPick({ pageKey: page.key, text: found.copyText, lines: found.lineBoxes, boxes: found.lineBoxes.map((line) => displayBoxOf(page, line)) });
        if (!pickHinted.current) {
          pickHinted.current = true;
          toast(`글자 ${[...found.text.replace(/\s/g, "")].length}자를 골랐어요. ${api.platform === "darwin" ? "⌘C" : "Ctrl+C"}로 복사하고, 오른쪽 단추로 형광펜·밑줄·취소선을 그어요.`);
        }
        return true;
      },
      edit: (pageKey, id, mode = true) => {
        setSelection({ pageKey, ids: [id] });
        setEditing({ pageKey, id, mode });
      },
      // 아무것도 쓰지 않은 글 상자는 위의 editing 효과가 지운다
      endEdit: (pageKey, id) => setEditing((current) => (current?.id === id ? null : current)),
      changeText: (page, item, text) => {
        const fresh = pageOf(page.key);
        const current = fresh?.items.find((candidate) => candidate.id === item.id) || item;
        dispatch({ type: "updateItems", pageKey: page.key, changes: { [item.id]: { text, ...relayoutText(fresh || page, current, { text }) } }, merge: `type:${item.id}` });
      },
      addItems: (pageKey, items, { edit = false, select = true } = {}) => {
        dispatch({ type: "addItems", pageKey, items });
        if (select || edit) setSelection({ pageKey, ids: items.map((item) => item.id) });
        if (edit) setEditing({ pageKey, id: items.at(-1).id, mode: edit });
        if (ONE_SHOT_TOOLS.has(latest.current.tool)) {
          setToolState("select");
          setPendingImage(null);
        }
      },
      updateItems: (pageKey, changes, merge) => dispatch({ type: "updateItems", pageKey, changes, merge }),
      chooseImage: () => setStampMenu(true),
      placeImage: (page, box, origin) => {
        const pending = latest.current.pendingImage;
        const info = pending && imageInfo(pending.id);
        if (!info) return;
        const size = displaySize(page);
        const aspect = info.height / info.width;
        let w;
        let h;
        let x;
        let y;
        if (box) {
          w = box.w;
          h = w * aspect;
          x = box.x;
          y = box.y;
        } else {
          w = Math.min(pending.width || info.width * 0.75, size.width * 0.5);
          h = w * aspect;
          if (h > size.height * 0.6) {
            h = size.height * 0.6;
            w = h / aspect;
          }
          x = origin[0] - w / 2;
          y = origin[1] - h / 2;
        }
        const item = { id: newId(), type: "image", image: info.id, opacity: latest.current.styles.image.opacity, ...newItemPlace(page, clampBox({ x, y, w, h }, size)) };
        actions.addItems(page.key, [item]);
        setToolState("select");
        setPendingImage(null);
      },
      /**
       * 원래 글자 고치기: 화면 상자(box) 안의 PDF 글자를 PDF에서 지우고, 같은 자리·크기·색의 글 상자에 그 글을 담아 고치게 한다.
       * 직접 지울 수 없는 글자(스캔한 PDF, 드문 글꼴 방식)는 흰 상자로 가리고 다시 쓴다.
       */
      retype: async (page, box) => {
        if (retypeBusy.current) return;
        retypeBusy.current = true;
        try {
          await actions.retypeNow(page, box);
        } finally {
          retypeBusy.current = false;
        }
      },
      retypeNow: async (page, box) => {
        const textStyle = latest.current.styles.text;
        const found = page.src ? await textUnder(page, box) : null;
        if (!found) {
          const empty = layoutText({ ...textStyle, text: "" });
          const cover = { id: newId(), type: "rect", fill: "#ffffff", ...newItemPlace(page, box) };
          const text = { id: newId(), type: "text", text: "", ...textStyle, lines: empty.lines, ...newItemPlace(page, { x: box.x, y: box.y, w: empty.nw, h: empty.nh }) };
          blankCovers.current.set(text.id, cover.id);
          actions.addItems(page.key, [cover, text], { edit: true });
          if (page.src) toast("감싼 곳에서 글자를 찾지 못했어요. 흰 상자로 가리고 빈 글 상자를 만들었어요.", "info", 5000);
          return;
        }
        const plan = await actions.retypePlan(page, found);
        if (plan.editable) {
          dispatch(plan.action);
          setSelection({ pageKey: page.key, ids: [plan.text.id] });
          setEditing({ pageKey: page.key, id: plan.text.id, mode: true });
          setToolState("select");
          return;
        }
        actions.addItems(page.key, plan.action.items, { edit: true });
        toast(
          plan.reason === "invisible"
            ? "스캔한 PDF라 글자가 그림으로 들어 있어요. 흰 상자로 가리고 그 위에 다시 써요."
            : "이 글자는 PDF에서 바로 고칠 수 없는 방식이라, 흰 상자로 가리고 그 위에 다시 써요.",
          "info",
          6000
        );
      },
      /**
       * 원래 글자 고치기 한 자리의 편집 동작: 원래 글자를 지울 자리와, 원래 글자의 크기·글꼴·색으로 쓴 새 글 상자.
       * 글자 고치기와 찾아 바꾸기가 함께 쓴다. change로 새 글을 정한다 (고치기는 그대로, 바꾸기는 찾은 말을 바꾼 글).
       * 직접 지울 수 없는 글자면 흰 상자 + 글 상자를 넣는 동작이다 (editable: false)
       * @returns {Promise<{ action, text, editable: boolean, reason?: string }>}
       */
      retypePlan: async (page, found, change = (value) => value) => {
        const textStyle = latest.current.styles.text;
        const R = totalRotation(page);
        const info = await api.inspectText({ src: page.src, index: page.index, rect: found.cover, view: page.base.view }).catch(() => null);
        const size = info?.size ? Math.round(info.size * 2) / 2 : found.size;
        const serif = info?.font ? info.serif : found.serif;
        const match = fontForPdf(info?.font, serif);
        const weight = info?.weight || (info?.bold ? 700 : 400);
        const style = {
          ...textStyle,
          size,
          font: match.key,
          bold: weight >= 600,
          // 가변 글꼴이면 원래 굵기(예: ExtraBold 800)를 그대로 쓴다
          weight: fontOf(match.key).variable ? weight : undefined,
          tracking: undefined,
          lineHeight: undefined,
          width: undefined,
          color: info?.color || "#000000",
        };
        // 같은 글꼴이면 원래 자간도 맞춘다. 다른 글꼴로 바꿔 쓸 때 너비를 억지로 맞추면 글자가 뭉치거나 벌어져 맞추지 않는다
        if (match.exact) style.tracking = fitTracking(found, style);
        // 스캔한 PDF(보이지 않는 글자)는 따로 알린다
        if (!match.exact && info?.reason !== "invisible") noticeFont(info?.font, match.key);
        const value = change(found.text);
        const layout = layoutText({ ...style, text: value });
        const cover = displayBoxOf(page, found.cover);
        const anchor = R === 0 ? { x: found.left, y: found.baseline - layout.lines[0].y } : { x: cover.x, y: cover.y };
        const text = { id: newId(), type: "text", text: value, ...style, lines: layout.lines, ...newItemPlace(page, { x: anchor.x, y: anchor.y, w: layout.nw, h: layout.nh }) };
        if (info?.editable) return { action: { type: "editText", pageKey: page.key, erase: [{ id: newId("e"), rect: found.cover }], items: [text] }, text, editable: true };
        return { action: { type: "addItems", pageKey: page.key, items: [{ id: newId(), type: "rect", fill: "#ffffff", ...newItemPlace(page, cover) }, text] }, text, editable: false, reason: info?.reason };
      },
      /** 화면 점(pt)의 PDF 글자 줄을 고친다. 글자가 없으면 false */
      editTextAt: async (page, point) => {
        if (!page.src) return false;
        const [bx, by] = toBase(totalRotation(page), page.base.w, page.base.h, point[0], point[1]);
        const line = lineBoxAt(await runsOf(page), [bx, by]);
        if (!line) return false;
        await actions.retype(page, displayBoxOf(page, line));
        return true;
      },
      /**
       * 글자 줄(기본 틀 상자)마다 형광펜·밑줄·취소선을 하나씩 긋는다 (실행 취소 한 번). 모양은 형광펜·선 도구의 지금 모양
       * @param {"highlight"|"underline"|"strike"} kind
       */
      markLines: (page, lines, kind) => {
        if (!lines?.length) return;
        const { styles: current } = latest.current;
        const R = totalRotation(page);
        const toShown = (x, y) => toDisplay(R, page.base.w, page.base.h, x, y);
        const items = lines.map((line) => {
          if (kind === "highlight") {
            const pad = line.h * 0.08;
            const box = displayBoxOf(page, { x: line.x - pad, y: line.y - pad, w: line.w + pad * 2, h: line.h + pad * 2 });
            return { id: newId(), type: "rect", ...newItemPlace(page, box), fill: current.highlight.fill, opacity: current.highlight.opacity, blend: "multiply" };
          }
          // 글자 줄 상자 안에서 밑줄은 아래쪽(글자 아랫선 근처), 취소선은 가운데 조금 아래
          const y = line.y + line.h * (kind === "underline" ? 0.9 : 0.56);
          const width = Math.round(Math.max(0.6, line.h * 0.07) * 10) / 10;
          return { id: newId(), type: "line", ...linePlace(page, toShown(line.x, y), toShown(line.x + line.w, y)), color: current.line.color, width, arrow: false, mark: kind };
        });
        dispatch({ type: "addItems", pageKey: page.key, items });
        setTextPick(null);
      },
      /** 형광펜 도구로 끈 상자: 그 안에 PDF 글자가 있으면 글자 줄에 맞춰 칠하고, 없으면 끈 상자 그대로 칠한다 */
      highlightBox: async (page, box) => {
        const found = page.src ? await textUnder(page, box) : null;
        if (found) {
          actions.markLines(page, found.lineBoxes, "highlight");
          return;
        }
        const { styles: current } = latest.current;
        actions.addItems(page.key, [{ id: newId(), type: "rect", ...newItemPlace(page, box), fill: current.highlight.fill, opacity: current.highlight.opacity, blend: "multiply" }], { select: false });
      },
      /** 쪽 글자 조각 (원래 글자 고치기에서 누를 줄을 미리 보일 때) */
      textRuns: (page) => runsOf(page),
      /** 쪽에 그려진 그림 (고르기 도구로 눌러 떼어 낼 그림을 미리 보일 때) */
      pdfImages: (page) => imagesOf(page),
      /** 가리기 상자를 그렸다: 상자가 PDF 그림(사진·스캔한 쪽)에 걸치면, 그림은 지우지 않고 덮기만 한다고 한 번 알린다 */
      coverAdded: async (page, box) => {
        if (!page.src) return;
        const area = baseBoxOf(page, box);
        const [vx0, , , vy1] = page.base.view;
        const fromPdf = (rect) => ({ x: Math.min(rect[0], rect[2]) - vx0, y: vy1 - Math.max(rect[1], rect[3]), w: Math.abs(rect[2] - rect[0]), h: Math.abs(rect[3] - rect[1]) });
        // 양식 칸 값은 지우지 않는다: 값이 든 칸에 걸치면 그때마다 알린다
        const fields = (await actions.fieldsOf(page)).filter((field) => intersects(fromPdf(field.rect), area));
        const forms = latest.current.doc.forms;
        const filled = fields.filter((field) => {
          const value = Object.hasOwn(forms, field.name) ? forms[field.name] : field.value;
          return Array.isArray(value) ? value.length : value && value !== "Off";
        });
        if (filled.length) toast(`가리기 상자 아래 양식 칸(${[...new Set(filled.map((field) => field.name))].join(", ")})의 값은 지우지 않아요. 칸을 눌러 값을 지워 주세요.`, "warning", 9000);
        // 링크·메모는 저장할 때 뺀다 (한 번 알린다)
        const notes = [...(await actions.linksOf(page)), ...(await actions.notesOf(page))].filter((note) => intersects(fromPdf(note.rect), area));
        if (notes.length && !coverNoticeShown.current.annotations) {
          coverNoticeShown.current.annotations = true;
          toast("가리기 상자에 걸친 링크·메모는 저장할 때 함께 빼요.", "info", 6000);
        }
        // 그림·선은 지우지 않는다 (한 번 알린다)
        if (coverNoticeShown.current.images) return;
        const shown = await displaySource(page);
        const list = await pageImages(shown.src, shown.index).catch(() => []);
        if (!list.some((image) => intersects(image.box, area))) return;
        coverNoticeShown.current.images = true;
        toast("가리기는 상자에 걸친 원래 글자를 PDF에서 지워요. 그림(사진·스캔한 쪽)과 선·도형은 지우지 않고 상자로 덮기만 해요.", "info", 8000);
      },
      /**
       * PDF에 그려진 그림을 떼어 낸다: 원래 그림을 PDF에서 지우고, 같은 자리·크기의 그림으로 넣어 옮기고 크기를 바꾸고 지울 수 있게 한다.
       * @returns {Promise<object | null>} 새 그림 (떼어 내지 못했으면 null)
       */
      liftImage: async (page, image) => {
        const shown = await displaySource(page);
        const result = await pageImageBytes(shown.src, shown.index, image, totalRotation(page)).catch(() => null);
        if (!result) {
          toast("이 그림은 떼어 내지 못했어요.", "error");
          return null;
        }
        const info = await registerImage(result.bytes, { name: LIFTED_NAME });
        const item = { id: newId(), type: "image", image: info.id, opacity: 1, ...newItemPlace(page, result.box) };
        dispatch({ type: "editText", pageKey: page.key, erase: [{ id: newId("e"), rect: image.box, image: true }], items: [item] });
        setSelection({ pageKey: page.key, ids: [item.id] });
        return item;
      },
      /** 쪽의 양식 칸. 저장할 때 처음 연 PDF의 양식에 값을 넣으므로 그 PDF의 쪽만 */
      fieldsOf: (page) => {
        if (!page.src || page.src !== latest.current.meta.primary) return Promise.resolve([]);
        const key = `${page.src}:${page.index}`;
        if (!fieldCache.current.has(key)) fieldCache.current.set(key, pageFields(page.src, page.index).catch(() => []));
        return fieldCache.current.get(key);
      },
      /** 쪽의 메모(PDF 주석). 쪽마다 한 번 읽는다 */
      notesOf: (page) => {
        if (!page.src) return Promise.resolve([]);
        const key = `notes:${page.src}:${page.index}`;
        if (!fieldCache.current.has(key)) fieldCache.current.set(key, pageNotes(page.src, page.index).catch(() => []));
        return fieldCache.current.get(key);
      },
      setField: (field, value) => {
        if (latest.current.readOnly) {
          toast("암호(보안 설정)가 걸린 PDF는 고칠 수 없어요.", "error");
          return;
        }
        dispatch({ type: "setField", name: field.name, value, initial: field.value });
      },
      editField: (pageKey, id) => {
        setSelection(NO_SELECTION);
        setEditing(null);
        setFormEditing({ pageKey, id });
      },
      endField: (pageKey) => setFormEditing((current) => (current?.pageKey === pageKey ? null : current)),
      /** 쪽의 PDF 링크. 쪽마다 한 번 읽는다 */
      linksOf: (page) => {
        if (!page.src) return Promise.resolve([]);
        const key = `links:${page.src}:${page.index}`;
        if (!fieldCache.current.has(key)) fieldCache.current.set(key, pageLinks(page.src, page.index).catch(() => []));
        return fieldCache.current.get(key);
      },
      /** 방금(두 번 누르기 시간 안) 링크를 따라갔는지 */
      followedLinkJustNow: () => Date.now() - linkFollowedAt.current < 600,
      /** 링크를 따라간다: 문서 안이면 그 쪽으로 바로, 바깥 주소(http·https)는 주소를 보여 주고 물은 뒤 연다 */
      followLink: (page, link) => {
        linkFollowedAt.current = Date.now();
        const url = webUrl(link.url);
        if (url) {
          setDialog({ type: "link", url });
          return;
        }
        const list = latest.current.doc.pages;
        const index = list.findIndex((candidate) => candidate.src === page.src && candidate.index === link.page);
        if (index < 0) {
          toast("링크가 가리키는 쪽이 지금 문서에 없어요 (지웠거나 따로 저장한 쪽).", "warning");
          return;
        }
        goToRef.current(index);
      },
      /**
       * 끌어서 다른 쪽에 놓았다: 화면에서 놓은 자리(client 상자) 그대로 그 쪽으로 옮긴다 (copy면 복제). 실행 취소 한 번으로 되돌린다
       * @param {Array<{ item, client: { x, y, w, h }, turn }>} moved
       */
      moveToPage: (fromKey, toKey, moved, { copy = false } = {}) => {
        const target = pageOf(toKey);
        const element = document.querySelector(`.viewer [data-page-key="${toKey}"]`);
        if (!target || !element || !moved.length) return;
        const rect = element.getBoundingClientRect();
        const size = displaySize(target);
        const scale = rect.width / size.width;
        const items = moved.map(({ item, client, turn }) => {
          const fresh = { ...item, id: copy ? newId() : item.id, rot: normalizeAngle(totalRotation(target) - (turn || 0)) };
          const box = { x: (client.x - rect.left) / scale, y: (client.y - rect.top) / scale, w: client.w / scale, h: client.h / scale };
          return { ...fresh, ...placeItem(fresh, target, clampBox(box, size)) };
        });
        if (copy) dispatch({ type: "addItems", pageKey: toKey, items });
        else dispatch({ type: "moveItems", from: fromKey, to: toKey, items });
        setEditing(null);
        setSelection({ pageKey: toKey, ids: items.map((item) => item.id) });
        setCurrentKey(toKey);
      },
      /** Ctrl+끌기: 끈 자리에 복제한다 (원래 것은 그대로). items는 옮긴 자리의 값 */
      duplicateAt: (pageKey, items) => {
        const copies = items.map((item) => ({ ...item, id: newId() }));
        dispatch({ type: "addItems", pageKey, items: copies });
        setSelection({ pageKey, ids: copies.map((item) => item.id) });
      },
      notify: (message) => toast(message),
    };
    return actions;
  }, [setTool, toast]);

  /** 화면 상자 안의 PDF 글자: 줄로 모은 글, 덮을 상자(기본 틀), 글자 크기, 첫 줄 기준선 */
  const textUnder = async (page, displayBox) => {
    const box = baseBoxOf(page, displayBox);
    const runs = await runsOf(page);
    const chars = [];
    for (const run of runs) {
      if (run.vertical) continue;
      if (run.y > box.y + box.h || run.y + run.h < box.y) continue;
      const middle = run.y + run.h / 2;
      if (middle < box.y || middle > box.y + box.h) continue;
      const letters = [...run.str];
      const step = run.w / Math.max(1, letters.length);
      letters.forEach((ch, i) => {
        const cx = run.x + step * (i + 0.5);
        if (cx >= box.x && cx <= box.x + box.w) chars.push({ ch, x: run.x + step * i, w: step, run });
      });
    }
    if (!chars.some((c) => c.ch.trim())) return null;
    // 기준선이 가까운 글자끼리 한 줄
    const lines = [];
    for (const c of [...chars].sort((a, b) => a.run.baseline - b.run.baseline || a.x - b.x)) {
      const line = lines.find((item) => Math.abs(item.baseline - c.run.baseline) < c.run.size * 0.5);
      if (line) line.chars.push(c);
      else lines.push({ baseline: c.run.baseline, chars: [c] });
    }
    const texts = lines.map((line) => {
      const sorted = line.chars.sort((a, b) => a.x - b.x);
      let out = "";
      sorted.forEach((c, i) => {
        const previous = sorted[i - 1];
        if (previous && previous.run !== c.run && c.x - (previous.x + previous.w) > c.run.size * 0.2 && !out.endsWith(" ")) out += " ";
        // 띄어쓰기는 한 칸만 (제어 문자를 바꾼 띄어쓰기와 원래 띄어쓰기가 붙어 있는 일이 많다)
        if (c.ch === " " && out.endsWith(" ")) return;
        out += c.ch;
      });
      return out.trim();
    });
    const sizes = chars.map((c) => c.run.size).sort((a, b) => a - b);
    const size = Math.round(sizes[Math.floor(sizes.length / 2)] * 2) / 2;
    const x0 = Math.min(...chars.map((c) => c.x));
    const x1 = Math.max(...chars.map((c) => c.x + c.w));
    const y0 = Math.min(...chars.map((c) => c.run.y));
    const y1 = Math.max(...chars.map((c) => c.run.y + c.run.h));
    const pad = Math.max(1, size * 0.12);
    const first = lines[0].chars;
    const serif = chars.some((c) => /serif/i.test(c.run.fontFamily) && !/sans/i.test(c.run.fontFamily));
    // 글자 고르기(복사)용: 표 칸처럼 멀리 떨어진 글은 따로 상자를 보이고, 복사할 때는 탭으로 나눈다 (표 프로그램에 붙이면 칸이 맞는다)
    const lineBoxes = [];
    const copyLines = lines.map((line) => {
      let out = "";
      let piece = [];
      const flush = () => {
        if (!piece.length) return;
        const lx0 = Math.min(...piece.map((c) => c.x));
        const lx1 = Math.max(...piece.map((c) => c.x + c.w));
        const ly0 = Math.min(...piece.map((c) => c.run.y));
        const ly1 = Math.max(...piece.map((c) => c.run.y + c.run.h));
        lineBoxes.push({ x: lx0, y: ly0, w: lx1 - lx0, h: ly1 - ly0 });
        piece = [];
      };
      line.chars.forEach((c, i) => {
        const previous = line.chars[i - 1];
        const gap = previous ? c.x - (previous.x + previous.w) : 0;
        if (previous && gap > Math.max(previous.run.size, c.run.size) * 1.2) {
          flush();
          out = `${out.trimEnd()}\t`;
        } else if (previous && previous.run !== c.run && gap > c.run.size * 0.2 && !out.endsWith(" ") && !out.endsWith("\t")) out += " ";
        piece.push(c);
        if (c.ch === " " && (out.endsWith(" ") || out.endsWith("\t"))) return;
        out += c.ch;
      });
      flush();
      return out.trim();
    });
    return {
      lineBoxes,
      copyText: copyLines.join("\n"),
      text: texts.join("\n"),
      size: Math.max(4, size),
      serif,
      baseline: lines[0].baseline,
      left: x0,
      firstWidth: Math.max(...first.map((c) => c.x + c.w)) - Math.min(...first.map((c) => c.x)),
      cover: { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 },
    };
  };

  const editorValue = useMemo(
    () => ({ ...editor, tool, styles, pendingImage, forms: doc.forms, formEditing, textPick, eagerFields: doc.pages.length <= 30 }),
    [editor, tool, styles, pendingImage, doc.forms, formEditing, textPick, doc.pages.length]
  );

  // ── 고른 것 다루기 ───────────────────────────────────────────────
  const selectedItems = useMemo(() => {
    if (!selection.pageKey) return [];
    const page = pages.find((item) => item.key === selection.pageKey);
    return page ? page.items.filter((item) => selection.ids.includes(item.id)) : [];
  }, [pages, selection]);

  const deleteSelection = () => {
    const { selection: current } = latest.current;
    if (!current.ids.length) return false;
    dispatch({ type: "removeItems", pageKey: current.pageKey, ids: current.ids });
    setSelection(NO_SELECTION);
    setEditing(null);
    return true;
  };

  const duplicateSelection = (offset = 10) => {
    const { selection: current } = latest.current;
    const page = pageOf(current.pageKey);
    if (!page || !current.ids.length) return;
    const size = displaySize(page);
    const copies = page.items
      .filter((item) => current.ids.includes(item.id))
      .map((item) => {
        const box = itemBox(item, page);
        return { ...item, id: newId(), ...placeItem(item, page, clampBox({ ...box, x: box.x + offset, y: box.y + offset }, size)) };
      });
    dispatch({ type: "addItems", pageKey: page.key, items: copies });
    setSelection({ pageKey: page.key, ids: copies.map((item) => item.id) });
  };

  /** 고른 것을 화면에서 90°씩 돌린다 (가운데는 그대로, 실행 취소 한 번) */
  const turnSelection = (degrees) => {
    const { selection: current } = latest.current;
    const page = pageOf(current.pageKey);
    if (!page) return;
    const size = displaySize(page);
    const changes = {};
    for (const item of page.items.filter((candidate) => current.ids.includes(candidate.id))) {
      const turned = { ...item, rot: normalizeAngle((item.rot || 0) - degrees) };
      changes[item.id] = { rot: turned.rot, ...placeItem(turned, page, clampBox(itemBox(turned, page), size)) };
    }
    dispatch({ type: "updateItems", pageKey: page.key, changes });
  };

  const nudge = (dx, dy) => {
    const { selection: current } = latest.current;
    const page = pageOf(current.pageKey);
    if (!page) return;
    const size = displaySize(page);
    const changes = {};
    for (const item of page.items.filter((candidate) => current.ids.includes(candidate.id))) {
      const box = itemBox(item, page);
      changes[item.id] = placeItem(item, page, clampBox({ ...box, x: box.x + dx, y: box.y + dy }, size));
    }
    dispatch({ type: "updateItems", pageKey: page.key, changes, merge: `nudge:${current.ids.join(",")}` });
  };

  /** 속성 막대에서 모양을 바꿨다: 고른 것에 바로 쓰고, 그 도구의 다음 모양으로도 기억한다 */
  const applyStyle = (patch) => {
    const items = selectedItems;
    const styleKey = items.length ? styleKeyOf(items[0]) : latest.current.tool === "retype" ? "text" : latest.current.tool;
    // 글 상자 폭(width)은 그 글 상자에만 쓴다 (다음 글 상자의 모양으로 기억하지 않는다)
    const { width: _width, ...remembered } = patch;
    if (DEFAULT_STYLES[styleKey] && Object.keys(remembered).length) setStyles((previous) => ({ ...previous, [styleKey]: { ...previous[styleKey], ...remembered } }));
    if (!items.length) return;
    const page = pageOf(selection.pageKey);
    const changes = {};
    for (const item of items) {
      if (styleKeyOf(item) !== styleKey) continue;
      changes[item.id] = item.type === "text" ? relayoutText(page, item, patch) : patch;
    }
    dispatch({ type: "updateItems", pageKey: page.key, changes, merge: `style:${Object.keys(patch).join(",")}:${selection.ids.join(",")}` });
  };

  const selectionInfo = useMemo(() => {
    if (!selectedItems.length) return null;
    const keys = new Set(selectedItems.map(styleKeyOf));
    const styleKey = keys.size === 1 ? [...keys][0] : null;
    const first = selectedItems[0];
    return {
      count: selectedItems.length,
      styleKey,
      title: styleKey === "highlight" ? "형광펜" : styleKey === "cover" ? "가리기" : styleKey === "arrow" ? "화살표" : ITEM_TITLES[first.type],
      value: styleKey ? { ...DEFAULT_STYLES[styleKey], ...first } : null,
    };
  }, [selectedItems]);

  // ── 쪽 다루기 ────────────────────────────────────────────────────
  const targetPages = () => {
    const { selectedPages: chosen, currentKey: current, doc: state } = latest.current;
    const keys = state.pages.filter((page) => chosen.has(page.key)).map((page) => page.key);
    return keys.length ? keys : current ? [current] : [];
  };
  const currentIndex = () => {
    const { doc: state, currentKey: current } = latest.current;
    return Math.max(0, state.pages.findIndex((page) => page.key === current));
  };

  /** 읽어 온 파일(PDF·그림)로 쪽을 만든다 */
  const pagesFromFiles = async (result) => {
    const added = [];
    for (const source of result.pdfs) {
      try {
        const made = await pagesFromSource(source);
        if (made) added.push(...made);
        if (source.encrypted && !source.unlocked) {
          setEncrypted((previous) => new Set([...previous, source.id]));
          toast(`'${source.name}'은(는) 암호가 걸린 PDF라, 이 쪽들이 있는 동안은 저장할 수 없어요.`, "warning", 6000);
        } else if (source.signed) toast(`'${source.name}': ${SIGNED_NOTICE}`, "warning", 8000);
      } catch (error) {
        toast(`'${source.name}'을(를) 열지 못했어요. ${errorDetail(error, OPEN_BROKEN)}`.trim(), "error");
      }
    }
    for (const image of result.images) {
      try {
        added.push(imagePage(await registerImage(image.bytes, { name: image.name })));
      } catch {
        toast(`'${image.name}'은(는) 열 수 없는 그림이에요.`, "error");
      }
    }
    for (const error of result.errors || []) toast(error, "error");
    return added;
  };

  const insertFiles = async (result, at) => {
    if (!result) return;
    const added = await pagesFromFiles(result);
    if (!added.length) return;
    dispatch({ type: "insertPages", at, pages: added });
    setSelectedPages(new Set(added.map((page) => page.key)));
    toast(`${added.length}쪽을 넣었어요.`);
    setTimeout(() => viewerRef.current?.scrollToPage(added[0].key), 50);
  };

  /** 이어붙이기 대화 상자에 넣을 파일 (열기 창에서 고른다) */
  const chooseMergeFiles = async () => {
    const result = await api.readForInsert({ kind: "pdf" });
    if (!result) return [];
    for (const error of result.errors || []) toast(error, "error");
    return [
      ...result.pdfs.map((source) => ({ key: source.id, name: source.name, kind: "pdf", source })),
      ...result.images.map((image) => ({ key: newId("f"), name: image.name, kind: "image", image })),
    ];
  };

  /** PDF 이어붙이기: 열린 문서가 있으면 그 끝에, 없으면 새 PDF로 */
  const openMerge = async () => {
    const files = await chooseMergeFiles();
    if (!files.length) return;
    setDialog({ type: "merge", files, mode: latest.current.doc.pages.length ? "append" : "new" });
  };

  const applyMerge = async (files, mode) => {
    setDialog(null);
    setBusy("이어붙이는 중…");
    try {
      // 고른 순서대로 파일마다 차례로 쪽을 만든다
      const added = [];
      for (const file of files) {
        added.push(...(await pagesFromFiles(file.kind === "pdf" ? { pdfs: [file.source], images: [] } : { pdfs: [], images: [file.image] })));
      }
      if (!added.length) return;
      if (mode === "append") {
        dispatch({ type: "insertPages", at: latest.current.doc.pages.length, pages: added });
        setSelectedPages(new Set(added.map((page) => page.key)));
        setTimeout(() => viewerRef.current?.scrollToPage(added[0].key), 50);
        toast(`${files.length}개 파일(${added.length}쪽)을 끝에 이어 붙였어요.`);
        return;
      }
      const first = files[0].name.replace(/\.[^.]+$/, "");
      const name = files.length > 1 ? `${first} 외 ${files.length - 1}개.pdf` : `${first}.pdf`;
      dispatch({ type: "reset", pages: added, dirty: true });
      setMeta((previous) => ({ ...previous, name, filePath: null }));
      api.setName(name);
      setCurrentKey(added[0].key);
      needsFit.current = true;
      setStatus("ready");
      toast(`${files.length}개 파일을 이어 붙였어요 (${added.length}쪽). 저장하면 새 PDF 파일이 돼요.`, "info", 5000);
    } finally {
      setBusy(null);
    }
  };

  // ── 가리기 저장: 가린 글 모으기와 저장 뒤 검사 결과 알리기 ─────────────
  /**
   * 가리기 상자 아래의 원래 글(원래 쪽에서 읽는다)과 저장에서 뺀 글 상자 줄. 저장 엔진이 책갈피·문서 정보 등에
   * 같은 글이 있는지 볼 때만 쓰고 파일에는 적지 않는다
   */
  const redactedTextOf = async (list) => {
    const out = [];
    for (const page of list) {
      const covers = redactRects(page.items);
      if (!covers.length) continue;
      if (page.src) {
        const runs = await pageText(page.src, page.index).catch(() => []);
        for (const cover of covers) {
          for (const run of runs) {
            if (run.y > cover.y + cover.h || run.y + run.h < cover.y) continue;
            const letters = [...run.str];
            const step = run.w / Math.max(1, letters.length);
            const picked = letters.filter((_, i) => run.vertical || (run.x + step * (i + 1) >= cover.x && run.x + step * i <= cover.x + cover.w)).join("");
            out.push(...picked.split(/\s+/));
          }
        }
      }
      const kept = new Map(redactTextItems(page.items).items.map((item) => [item.id, item]));
      for (const item of page.items) {
        if (item.type !== "text") continue;
        const after = kept.get(item.id);
        (item.lines || []).forEach((line, i) => {
          if (line.text && (!after || !after.lines[i]?.text)) out.push(...line.text.split(/\s+/));
        });
      }
    }
    return [...new Set(out.filter((text) => [...text].length >= 3))].slice(0, 500);
  };
  /** 저장 요청: 쪽·그림·양식 값과 가린 글 */
  const saveRequest = async (list, forms = latest.current.doc.forms) => ({ pages: savePages(list), images: imagesFor(list), forms, redactedText: await redactedTextOf(list) });
  /**
   * 저장 뒤 검사 결과를 알린다. 지우지 못한 글·양식 칸 값·쪽 밖의 같은 글이 있으면 창으로 분명히 알리고 확실한 길을 안내한다
   * @param {object | object[]} reports buildPdf onRedaction 결과 (나눠 저장하면 여러 개)
   */
  const showRedaction = (reports) => {
    const list = (Array.isArray(reports) ? reports : [reports]).filter(Boolean);
    if (!list.length) return false;
    const leftovers = list.flatMap((report) => report.leftovers || []);
    const fields = list.flatMap((report) => report.fields || []);
    const elsewhere = [...new Set(list.flatMap((report) => report.elsewhere || []))];
    const labels = list.flatMap((report) => report.labels || []);
    const lines = list.reduce((sum, report) => sum + (report.textLines || 0), 0);
    const notes = list.reduce((sum, report) => sum + (report.annotations || 0), 0);
    const loose = list.reduce((sum, report) => sum + (report.looseOps || 0), 0);
    if (lines || notes || loose) {
      const parts = [lines ? `글 상자 줄 ${lines}개` : "", notes ? `링크·메모 ${notes}개` : ""].filter(Boolean);
      toast(`${parts.length ? `가리기 상자에 걸친 ${parts.join("와 ")}는 저장하지 않았어요. ` : ""}${loose ? `글자 자리를 잴 수 없는 글 ${loose}줄은 통째로 지웠어요(화면에 보이는 대로 상자 밖 글이 함께 지워졌을 수 있어요).` : ""}`.trim(), "info", 7000);
    }
    // 같은 내용의 확인 창은 문서마다 한 번만: 찾은 내용(쪽·종류·개수·칸 이름·글 상자)이 달라지면 다시 띄운다
    // (되풀이되는 창은 읽지 않고 닫게 된다). 창을 다시 띄우지 않을 때도 저장마다 짧게 알린다
    const keys = findingKeys({ leftovers, fields, elsewhere, labels });
    if (!keys.length) return false;
    if (keys.every((key) => seenFindings.current.has(key))) {
      toast("가리기 확인 사항이 지난번과 같아요. 지우지 못한 것이 아직 남아 있어요.", "warning", 6000);
      return false;
    }
    keys.forEach((key) => seenFindings.current.add(key));
    setDialog({ type: "redaction", leftovers, fields, elsewhere, labels });
    return true;
  };

  const exportPages = async () => {
    const keys = new Set(targetPages());
    const chosen = latest.current.doc.pages.filter((page) => keys.has(page.key));
    if (!chosen.length) return;
    const numbers = latest.current.doc.pages
      .map((page, i) => (keys.has(page.key) ? i + 1 : null))
      .filter(Boolean);
    const label = numbers.length === 1 ? `${numbers[0]}쪽` : `${numbers[0]}-${numbers.at(-1)}쪽`;
    const base = (latest.current.meta.name || "문서").replace(/\.pdf$/i, "");
    const result = await api.save({ ...(await saveRequest(chosen)), exportOnly: true, suggestedName: `${base} (${label})` });
    if (result?.error) toast(result.error, "error", 8000);
    else if (result) {
      toast(`${chosen.length}쪽을 '${result.name}'(으)로 저장했어요.`);
      showRedaction(result.redaction);
    }
  };

  /** 쪽을 그림(PNG)으로 저장한다. 쪽 목록에서 고른 쪽이 있으면 그 쪽만, 없으면 모든 쪽. 덧붙인 것·양식 값도 그린다 */
  const exportImages = async () => {
    if (!api.saveImages) {
      toast("쪽을 그림으로 저장하기는 PC 설치형에서 쓸 수 있어요.");
      return;
    }
    if (latest.current.busy) return;
    if (latest.current.readOnly) {
      toast("암호(보안 설정)가 걸린 PDF는 그림으로 저장할 수 없어요.", "error");
      return;
    }
    const { doc: state, selectedPages: chosenKeys, meta: info } = latest.current;
    const chosen = state.pages.filter((page) => chosenKeys.has(page.key));
    const list = chosen.length ? chosen : state.pages;
    if (!list.length) return;
    const numbers = list.map((page) => state.pages.indexOf(page) + 1);
    setBusy("그림으로 저장 준비 중…");
    try {
      const built = await api.build({ pages: savePages(list), images: imagesFor(list), forms: state.forms });
      if (built.error) {
        toast(built.error, "error", 8000);
        return;
      }
      const rendered = await renderForPrint(built.bytes, { dpi: 150, type: "image/png", onProgress: (done, total) => setBusy(`그림으로 바꾸는 중… ${done}/${total}쪽`) });
      setBusy(null);
      const base = (info.name || "문서").replace(/\.pdf$/i, "");
      const result = await api.saveImages({ baseName: base, pages: rendered.map((page, i) => ({ number: numbers[i], bytes: page.bytes })) });
      if (!result) return;
      if (result.error) toast(result.error, "error", 8000);
      else toast(`${result.count}쪽을 그림(PNG, 150dpi)으로 저장했어요: ${result.folder}`, "info", 6000);
    } catch (error) {
      toast(`그림으로 저장하지 못했어요. ${errorDetail(error)}`.trim(), "error", 8000);
    } finally {
      setBusy(null);
    }
  };

  const pageCommand = async (command) => {
    const keys = targetPages();
    switch (command) {
      case "page:rotateLeft":
      case "page:rotateRight":
        dispatch({ type: "rotatePages", keys, delta: command === "page:rotateLeft" ? -90 : 90 });
        break;
      case "page:duplicate":
        dispatch({ type: "duplicatePages", keys });
        break;
      case "page:delete": {
        if (keys.length >= latest.current.doc.pages.length) {
          toast("쪽을 모두 지울 수는 없어요. 한 쪽은 남겨 주세요.", "warning");
          return;
        }
        dispatch({ type: "removePages", keys });
        setSelectedPages(new Set());
        setSelection(NO_SELECTION);
        toast(`${keys.length}쪽을 지웠어요. 되돌리려면 Ctrl+Z`);
        break;
      }
      case "page:blank":
      case "page:blankBefore": {
        const current = pageOf(latest.current.currentKey) || latest.current.doc.pages[0];
        const { width, height } = current ? displaySize(current) : { width: A4.w, height: A4.h };
        const page = createPage({ src: null, base: { w: width, h: height, view: [0, 0, width, height], pdfRotate: 0 } });
        dispatch({ type: "insertPages", at: currentIndex() + (command === "page:blank" ? 1 : 0), pages: [page] });
        setSelectedPages(new Set([page.key]));
        setTimeout(() => viewerRef.current?.scrollToPage(page.key), 50);
        break;
      }
      case "page:insertPdf":
        await insertFiles(await api.readForInsert({ kind: "pdf" }), currentIndex() + 1);
        break;
      case "page:insertImages":
        await insertFiles(await api.readForInsert({ kind: "image" }), currentIndex() + 1);
        break;
      case "page:numbers": {
        const has = latest.current.doc.pages.some((page) => page.items.some((item) => item.tag === PAGE_NUMBER_TAG));
        setDialog({ type: "numbers", has });
        break;
      }
      case "page:split": {
        const { doc: state, selectedPages: chosen } = latest.current;
        if (state.pages.length < 2) {
          toast("한 쪽짜리 문서는 나눌 수 없어요.", "warning");
          return;
        }
        // 첫 쪽 앞에서는 나누지 않으니 첫 쪽을 고른 것은 세지 않는다
        const selectedCount = state.pages.filter((page, i) => i > 0 && chosen.has(page.key)).length;
        setDialog({ type: "split", pageCount: state.pages.length, selectedCount });
        break;
      }
      default:
    }
  };

  const goToPage = (index, smooth = false) => {
    const list = latest.current.doc.pages;
    const page = list[Math.max(0, Math.min(list.length - 1, index))];
    if (!page) return;
    viewerRef.current?.scrollToPage(page.key, { smooth });
    setCurrentKey(page.key);
  };
  goToRef.current = goToPage;

  /** 쪽 나누기: N쪽마다 또는 고른 쪽 앞에서 나눠 파일 여러 개로 저장한다 (지금 문서는 그대로) */
  const splitPages = async (options) => {
    setDialog(null);
    const { doc: state, selectedPages: chosen, meta: info } = latest.current;
    const list = state.pages;
    const groups = [];
    if (options.mode === "every") {
      const every = Math.max(1, options.every || 1);
      for (let i = 0; i < list.length; i += every) groups.push(list.slice(i, i + every));
    } else {
      let group = [];
      list.forEach((page, i) => {
        if (i > 0 && chosen.has(page.key) && group.length) {
          groups.push(group);
          group = [];
        }
        group.push(page);
      });
      if (group.length) groups.push(group);
    }
    if (groups.length < 2) {
      toast("나눌 곳이 없어요. 쪽 수나 고른 쪽을 확인해 주세요.", "warning");
      return;
    }
    const base = (info.name || "문서").replace(/\.pdf$/i, "");
    let start = 1;
    const parts = groups.map((group) => {
      const end = start + group.length - 1;
      const part = { name: `${base} (${start === end ? `${start}쪽` : `${start}-${end}쪽`})`, pages: savePages(group) };
      start = end + 1;
      return part;
    });
    setBusy("나눠서 저장하는 중…");
    try {
      const result = await api.saveParts({ parts, images: imagesFor(list), forms: state.forms, redactedText: await redactedTextOf(list) });
      if (result?.error) toast(result.error, "error", 8000);
      else if (result) {
        toast(`${result.count}개 파일로 나눠 저장했어요 (${result.folder}).`, "info", 6000);
        showRedaction(result.redaction);
      }
    } finally {
      setBusy(null);
    }
  };

  // ── 저장 ─────────────────────────────────────────────────────────
  const savingRef = useRef(false);
  const save = async ({ saveAs = false, password = null, closing = false } = {}) => {
    if (savingRef.current) return false;
    if (document.activeElement instanceof HTMLElement && document.activeElement.classList.contains("item-text-editor")) document.activeElement.blur();
    const { meta: info } = latest.current;
    if (latest.current.readOnly) {
      toast("암호(보안 설정)가 걸린 PDF는 저장할 수 없어요.", "error");
      return false;
    }
    // 글 상자 고치기를 마친 상태(blur)가 반영되도록 한 번 쉰다
    await new Promise((resolve) => setTimeout(resolve, 0));
    const snapshot = latest.current.doc.pages;
    const formsSnapshot = latest.current.doc.forms;
    // 전자서명이 있는 PDF는 저장하기 전에 한 번 알린다 (처음 저장은 다른 이름으로 저장을 묻는다)
    if (!signedWarned.current && snapshot.some((page) => page.src && signedSources.current.has(page.src))) {
      signedWarned.current = true;
      toast(SIGNED_NOTICE, "warning", 9000);
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await api.save({ ...(await saveRequest(snapshot, formsSnapshot)), saveAs: saveAs || !!password, ...(password ? { password } : {}) });
      if (!result) return false;
      if (result.error) {
        toast(result.error, "error", 8000);
        return false;
      }
      dispatch({ type: "markSaved", pages: snapshot, forms: formsSnapshot });
      if (result.formProblems?.length) toast(`양식 칸 일부를 넣지 못했어요: ${result.formProblems.join(" / ")}`, "warning", 9000);
      if (result.unsupported?.length) toast(`글꼴에 없는 글자(${result.unsupported.slice(0, 6).join(" ")})는 그릴 수 없어서 뺐어요.`, "warning", 9000);
      setMeta((previous) => ({ ...previous, filePath: result.filePath, name: result.name }));
      toast(
        result.encrypted
          ? password
            ? `암호를 걸어 저장했어요 (${formatBytes(result.size)}). 열 때 암호를 물어요.`
            : `저장했어요 (${formatBytes(result.size)}). 열 때 넣은 암호로 다시 잠갔어요.`
          : `저장했어요 (${formatBytes(result.size)}).`
      );
      // 닫으며 저장한 것이면, 새로 알릴 것이 있을 때 닫지 않는다 (알림이 탭과 함께 사라지지 않게)
      if (showRedaction(result.redaction) && closing) return false;
      return true;
    } catch (error) {
      toast(`저장하지 못했어요. ${errorDetail(error)}`.trim(), "error", 8000);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  /**
   * 암호 빼고 저장: 고친 내용 그대로 새 파일 하나만 암호 없이 쓴다 (기본 이름 '원래이름 (암호 없음).pdf', 원래 파일은 고를 수 없다).
   * 탭은 원래 파일·다시 걸 암호·고친 내용 있음 표시 그대로다.
   */
  const savePlain = async () => {
    if (savingRef.current) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement.classList.contains("item-text-editor")) document.activeElement.blur();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const snapshot = latest.current.doc.pages;
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await api.save({ ...(await saveRequest(snapshot)), plain: true });
      if (!result) return;
      if (result.error) toast(result.error, "error", 8000);
      else {
        toast(`암호 없이 '${result.name}'(으)로 저장했어요 (${formatBytes(result.size)}). 이 탭은 그대로 암호를 걸어 저장해요.`);
        showRedaction(result.redaction);
      }
    } catch (error) {
      toast(`저장하지 못했어요. ${errorDetail(error)}`.trim(), "error", 8000);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // ── 인쇄 ─────────────────────────────────────────────────────────
  // 고친 내용을 반영한 PDF를 메인에서 만들고, 쪽마다 200dpi로 그려 인쇄 창에 넘긴다
  const printPreviewBusy = useRef(false);
  const print = async () => {
    if (latest.current.busy || printPreviewBusy.current) return;
    if (latest.current.readOnly) {
      toast("암호(보안 설정)가 걸린 PDF는 인쇄할 수 없어요.", "error");
      return;
    }
    if (document.activeElement instanceof HTMLElement && document.activeElement.classList.contains("item-text-editor")) document.activeElement.blur();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const snapshot = latest.current.doc.pages;
    const forms = latest.current.doc.forms;
    const title = latest.current.meta.name;
    const urls = [];
    printPreviewBusy.current = true;
    setBusy("인쇄 준비 중…");
    try {
      const built = await api.build({ pages: savePages(snapshot), images: imagesFor(snapshot), forms });
      if (built.error) {
        toast(built.error, "error", 8000);
        return;
      }
      const pagesForPrint = await renderForPrint(built.bytes, { onProgress: (done, total) => setBusy(`인쇄 준비 중… ${done}/${total}쪽`) });
      const previewPages = pagesForPrint.map((page) => {
        const url = URL.createObjectURL(new Blob([page.bytes], { type: "image/jpeg" }));
        urls.push(url);
        return { width: page.width, height: page.height, create: () => {
          const image = document.createElement("img");
          image.src = url;
          image.alt = "";
          image.style.cssText = "display:block;width:100%;height:100%";
          return image;
        } };
      });
      setBusy(null);
      await showPrintPreview({
        pages: previewPages, title,
        onPrint: (indices) => api.print(indices.map((i) => pagesForPrint[i]), title),
        onExportPdf: async (indices) => {
          const chosen = indices.map((i) => snapshot[i]);
          const result = await api.save({ ...(await saveRequest(chosen, forms)), exportOnly: true, suggestedName: `${title.replace(/\.pdf$/i, "")} (출력)` });
          if (result && !result.error) showRedaction(result.redaction);
          return result;
        },
      });
    } catch (error) {
      toast(`인쇄하지 못했어요. ${errorDetail(error)}`.trim(), "error", 8000);
    } finally {
      urls.forEach((url) => URL.revokeObjectURL(url));
      printPreviewBusy.current = false;
      setBusy(null);
    }
  };

  // ── 찾기 ─────────────────────────────────────────────────────────
  // PDF 글자와 이 앱으로 넣은 글 상자(글자 고치기·바꾸기로 고친 줄 포함)에서 찾는다.
  // 덮개(선 없는 불투명 사각형) 아래 PDF 글자는 보이지 않으니 찾지 않는다 (덮어 쓴 자리를 다시 찾아 덮개가 쌓이지 않게)
  const findToken = useRef(0);
  const coverBoxes = (page) => page.items.filter((item) => item.type === "rect" && item.fill && !item.stroke && item.blend !== "multiply" && (item.opacity ?? 1) >= 1).map(itemBaseBox);
  const runFind = async (query, keepIndex = null) => {
    findToken.current += 1;
    const token = findToken.current;
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) {
      setFind((previous) => ({ ...previous, query, results: [], index: 0, searching: false }));
      return;
    }
    setFind((previous) => ({ ...previous, query, searching: true }));
    const results = [];
    for (const page of latest.current.doc.pages) {
      const covers = coverBoxes(page);
      const hidden = (box) => covers.some((cover) => box.x + box.w / 2 >= cover.x && box.x + box.w / 2 <= cover.x + cover.w && box.y + box.h / 2 >= cover.y && box.y + box.h / 2 <= cover.y + cover.h);
      const found = [];
      if (page.src) {
        const runs = await runsOf(page);
        if (token !== findToken.current) return;
        for (const run of runs) {
          const step = run.w / Math.max(1, run.str.length);
          for (const at of needleIn(run.str, needle)) {
            const box = run.vertical ? { x: run.x - run.h, y: run.y, w: run.h, h: run.h } : { x: run.x + step * at, y: run.y, w: step * needle.length, h: run.h };
            if (!hidden(box)) found.push({ pageKey: page.key, box });
          }
        }
      }
      // 글 상자: 상자 안에서 몇 번째 찾은 말인지(occurrence)로 바꾼다
      for (const item of redactTextItems(page.items).items) {
        if (item.type !== "text" || !item.text) continue;
        needleIn(item.text, needle).forEach((_, occurrence) => found.push({ pageKey: page.key, box: itemBaseBox(item), itemId: item.id, occurrence }));
      }
      found.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
      results.push(...found);
    }
    const index = keepIndex == null ? 0 : Math.min(keepIndex, Math.max(0, results.length - 1));
    setFind((previous) => ({ ...previous, results, index, searching: false }));
    if (results.length) showHit(results[index]);
  };

  // ── 찾아 바꾸기: 찾은 자리가 든 PDF 글자 줄을 글자 고치기와 같은 길(retypePlan)로 고치고, 글 상자는 글을 바꿔 다시 배치한다 ──
  const findAgain = useRef(null);
  useEffect(() => {
    const again = findAgain.current;
    if (!again) return;
    findAgain.current = null;
    runFind(again.query, again.index);
    // 쪽이 바뀐 뒤에만 (바꾸기가 반영된 다음)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.pages]);
  const needleIn = (text, needle) => {
    const out = [];
    const lower = String(text).toLocaleLowerCase();
    let at = lower.indexOf(needle);
    while (at >= 0) {
      out.push(at);
      at = lower.indexOf(needle, at + needle.length);
    }
    return out;
  };
  const replaceAt = (text, needle, replacement, positions) => {
    let out = "";
    let last = 0;
    for (const at of positions) {
      out += text.slice(last, at) + replacement;
      last = at + needle.length;
    }
    return out + text.slice(last);
  };
  /** 찾은 자리 → 그 자리가 든 글자 줄(화면 상자)과 줄 안에서 몇 번째 찾은 말인지 */
  const hitLine = async (hit, all) => {
    const page = pageOf(hit.pageKey);
    if (!page) return null;
    const runs = await runsOf(page);
    const center = [hit.box.x + hit.box.w / 2, hit.box.y + hit.box.h / 2];
    const line = lineBoxAt(runs, center);
    if (!line) return null;
    const inLine = (other) => !other.itemId && other.pageKey === hit.pageKey && other.box.y + other.box.h / 2 >= line.y && other.box.y + other.box.h / 2 <= line.y + line.h && other.box.x >= line.x - 1 && other.box.x <= line.x + line.w + 1;
    const occurrence = all.filter((other) => inLine(other) && other.box.x < hit.box.x - 0.01).length;
    return { page, line, key: `${hit.pageKey}:${Math.round(line.x)}:${Math.round(line.y)}`, occurrence };
  };
  /** 찾기·바꾸기가 보는 글 상자: 가리기로 빠지는 줄은 빈 줄로 둔 모양 (redactText.js, 화면에 보이는 것과 같다) */
  const visibleItem = (page, id) => redactTextItems(page.items).items.find((candidate) => candidate.id === id) || null;
  /**
   * 글 상자의 글을 바꾸는 동작. positions는 보이는 글(visibleItem)에서의 자리다.
   * 가린 줄이 든 글 상자는 줄마다 바꾸고 가린 줄은 그대로 둔다 (줄 자리가 움직여 가린 줄이 상자 밖으로 나오지 않게 폭 고정을 푼다)
   */
  const replaceInItem = (page, item, needle, replacement, positions) => {
    const kept = replaceVisibleText(item, visibleItem(page, item.id), needle, replacement, positions);
    if (kept === null) {
      const text = replaceAt(item.text, needle, replacement, positions);
      return { type: "updateItems", pageKey: page.key, changes: { [item.id]: { text, ...relayoutText(page, item, { text }) } } };
    }
    const text = kept;
    return { type: "updateItems", pageKey: page.key, changes: { [item.id]: { text, width: undefined, ...relayoutText(page, item, { text, width: undefined }) } } };
  };
  const OVERLAY_NOTICE = "이 줄의 글꼴은 PDF에서 바로 고칠 수 없어서, 흰 상자로 덮고 그 위에 다시 썼어요. 원래 글은 PDF 안에 남아요. 남에게 보낼 파일이면 가리기를 쓰세요.";
  // 바꾸는 동안 다시 누르면(단추 두 번, Enter 두 번) 같은 줄을 두 번 고친다. 끝날 때까지 받지 않는다
  const replacingRef = useRef(false);
  const [replacing, setReplacing] = useState(false);
  const guardReplace = async (work) => {
    if (replacingRef.current) return;
    replacingRef.current = true;
    setReplacing(true);
    try {
      await work();
    } finally {
      replacingRef.current = false;
      setReplacing(false);
    }
  };
  /** 지금 찾은 자리 하나를 바꾼다 */
  const replaceCurrent = () =>
    guardReplace(async () => {
      const { find: current, readOnly: locked } = latest.current;
      const needle = current.query.trim().toLocaleLowerCase();
      const hit = current.results[current.index];
      if (!hit || !needle) return;
      if (locked) {
        toast("암호(보안 설정)가 걸린 PDF는 고칠 수 없어요.", "error");
        return;
      }
      if (hit.itemId) {
        const page = pageOf(hit.pageKey);
        const item = page?.items.find((candidate) => candidate.id === hit.itemId);
        const shown = page && visibleItem(page, hit.itemId);
        const at = item && shown ? needleIn(shown.text, needle)[hit.occurrence] : undefined;
        if (at === undefined) return;
        dispatch(replaceInItem(page, item, needle, current.replacement, [at]));
        findAgain.current = { query: current.query, index: current.index };
        return;
      }
      const where = await hitLine(hit, current.results);
      const found = where && (await textUnder(where.page, displayBoxOf(where.page, where.line)));
      const at = found ? needleIn(found.text, needle)[where.occurrence] : undefined;
      if (at === undefined) {
        toast("이 자리는 바꾸지 못했어요. 글자 고치기로 직접 고쳐 주세요.", "warning");
        stepFind(1);
        return;
      }
      const plan = await editor.retypePlan(where.page, found, (text) => replaceAt(text, needle, current.replacement, [at]));
      dispatch(plan.action);
      setTextPick(null);
      if (!plan.editable) toast(OVERLAY_NOTICE, "warning", 9000);
      // 바꾼 쪽이 화면에 반영된 뒤(위 효과) 다시 찾는다. 바꾼 자리가 빠지므로 같은 번호가 다음 자리다
      findAgain.current = { query: current.query, index: current.index };
    });
  /** 찾은 자리를 모두 바꾼다 (실행 취소 한 번) */
  const replaceAll = () =>
    guardReplace(async () => {
      const { find: current, readOnly: locked } = latest.current;
      const needle = current.query.trim().toLocaleLowerCase();
      if (!needle || !current.results.length) return;
      if (locked) {
        toast("암호(보안 설정)가 걸린 PDF는 고칠 수 없어요.", "error");
        return;
      }
      setBusy("바꾸는 중…");
      try {
        const done = new Set();
        const actionsList = [];
        let replaced = 0;
        let overlaid = 0;
        let skipped = 0;
        for (const hit of current.results) {
          if (hit.itemId) {
            if (done.has(hit.itemId)) continue;
            done.add(hit.itemId);
            const page = pageOf(hit.pageKey);
            const item = page?.items.find((candidate) => candidate.id === hit.itemId);
            const shown = page && visibleItem(page, hit.itemId);
            const positions = item && shown ? needleIn(shown.text, needle) : [];
            if (!positions.length) continue;
            actionsList.push(replaceInItem(page, item, needle, current.replacement, positions));
            replaced += positions.length;
            continue;
          }
          const where = await hitLine(hit, current.results);
          if (!where) {
            skipped += 1;
            continue;
          }
          if (done.has(where.key)) continue;
          done.add(where.key);
          const found = await textUnder(where.page, displayBoxOf(where.page, where.line));
          const positions = found ? needleIn(found.text, needle) : [];
          if (!positions.length) {
            skipped += 1;
            continue;
          }
          const plan = await editor.retypePlan(where.page, found, (text) => replaceAt(text, needle, current.replacement, needleIn(text, needle)));
          actionsList.push(plan.action);
          replaced += positions.length;
          if (!plan.editable) overlaid += positions.length;
        }
        if (actionsList.length) dispatch({ type: "batch", actions: actionsList });
        setTextPick(null);
        const parts = [`${replaced}곳을 바꿨어요.`];
        if (overlaid) parts.push(`그중 ${overlaid}곳은 글꼴 때문에 원래 글자를 지우지 못해 흰 상자로 덮고 다시 썼어요(원래 글은 PDF 안에 남아요).`);
        if (skipped) parts.push(`${skipped}곳은 바꾸지 못했어요.`);
        if (!overlaid && !skipped) parts.push("되돌리려면 Ctrl+Z");
        toast(parts.join(" "), overlaid || skipped ? "warning" : "info", overlaid ? 10000 : 5000);
        findAgain.current = { query: current.query, index: 0 };
      } finally {
        setBusy(null);
      }
    });
  const showHit = (hit) => {
    const page = pageOf(hit.pageKey);
    if (!page) return;
    const box = displayBoxOf(page, hit.box);
    viewerRef.current?.scrollToPage(hit.pageKey, { y: box.y });
  };
  const stepFind = (direction) => {
    const { find: current } = latest.current;
    if (!current.results.length) return;
    const index = (current.index + direction + current.results.length) % current.results.length;
    setFind((previous) => ({ ...previous, index }));
    showHit(current.results[index]);
  };
  const findTimer = useRef(null);
  const onFindQuery = (query) => {
    setFind((previous) => ({ ...previous, query }));
    clearTimeout(findTimer.current);
    findTimer.current = setTimeout(() => runFind(query), 220);
  };
  const hits = useMemo(() => {
    const out = {};
    find.results.forEach((hit, i) => {
      const page = pages.find((item) => item.key === hit.pageKey);
      if (!page) return;
      (out[hit.pageKey] ||= []).push({ ...displayBoxOf(page, hit.box), current: i === find.index });
    });
    return out;
  }, [find.results, find.index, pages]);

  // ── 그림·도장 ────────────────────────────────────────────────────
  const pickStamp = async (stamp) => {
    setStampMenu(false);
    try {
      const info = await registerImage(stamp.bytes, { name: stamp.name });
      setToolState("image");
      setPendingImage({ id: info.id, width: 56 });
      toast("도장을 찍을 곳을 누르세요. 끌면 크기를 정할 수 있어요.");
    } catch {
      toast("그림을 읽지 못했어요.", "error");
    }
  };
  const pickImageFile = async () => {
    setStampMenu(false);
    const result = await api.readForInsert({ kind: "image" });
    const image = result?.images?.[0];
    if (!image) return;
    try {
      const info = await registerImage(image.bytes, { name: image.name });
      api.stamps.add({ name: image.name.replace(/\.[^.]+$/, ""), bytes: info.bytes });
      setToolState("image");
      setPendingImage({ id: info.id });
      toast("그림을 놓을 곳을 누르세요. 끌면 크기를 정할 수 있어요.");
    } catch {
      toast("그림을 읽지 못했어요.", "error");
    }
  };

  /** 서명 그리기에서 만든 PNG: 도장 목록에 넣고 바로 찍을 준비를 한다 */
  const applySignature = async (bytes) => {
    setDialog(null);
    try {
      const info = await registerImage(bytes, { name: "서명" });
      await api.stamps.add({ name: "서명", bytes: info.bytes });
      setToolState("image");
      setSelection(NO_SELECTION);
      setPendingImage({ id: info.id, width: 90 });
      toast("서명을 넣을 곳을 누르세요. 끌면 크기를 정할 수 있어요.");
    } catch {
      toast("서명을 만들지 못했어요.", "error");
    }
  };

  /** 차트 만들기에서 그린 PNG: 그림으로 놓을 준비를 한다 (그림 넣기와 같은 길) */
  const applyChart = async (bytes) => {
    setDialog(null);
    try {
      const info = await registerImage(bytes, { name: "차트" });
      setToolState("image");
      setSelection(NO_SELECTION);
      setPendingImage({ id: info.id, width: 300 });
      toast("차트를 넣을 곳을 누르세요. 끌면 크기를 정할 수 있어요.");
    } catch {
      toast("차트를 만들지 못했어요.", "error");
    }
  };

  const imageCommand = async (command) => {
    const item = selectedItems[0];
    if (!item || item.type !== "image") return;
    const info = imageInfo(item.image);
    if (command === "image:clearWhite") {
      let cleared;
      try {
        cleared = await removeWhiteBackground(item.image);
      } catch {
        toast("흰 바탕을 빼지 못했어요.", "error");
        return;
      }
      dispatch({ type: "updateItems", pageKey: selection.pageKey, changes: { [item.id]: { image: cleared.id } } });
      toast("흰 바탕을 뺐어요. 마음에 들지 않으면 Ctrl+Z");
    } else if (command === "image:saveStamp") {
      const result = await api.stamps.add({ name: info.name || "도장", bytes: info.bytes });
      toast(result?.error || "도장 목록에 넣었어요.", result?.error ? "error" : "info");
    } else if (command === "image:export") {
      // 넣은 그림은 그 파일 이름으로, PDF에서 떼어 낸 그림은 문서 이름으로
      const own = info.name && info.name !== LIFTED_NAME ? info.name.replace(/\.[^.]+$/, "") : "";
      const name = own || `${(latest.current.meta.name || "문서").replace(/\.pdf$/i, "")} 그림`;
      const result = await api.saveImage({ name, bytes: info.bytes, type: info.type });
      if (result?.error) toast(result.error, "error", 8000);
      else if (result) toast(`그림을 저장했어요: ${result.path}`, "info", 5000);
    }
  };

  // ── 명령 (메뉴·도구 막대·단축키) ─────────────────────────────────
  const runCommand = async (command) => {
    const state = latest.current;
    // 글 상자·찾기 칸에 쓰는 중에는 메뉴 단축키(Ctrl+D, Ctrl+Shift+L 등)가 쪽이나 고른 것을 건드리지 않게 한다
    if (isTyping(document.activeElement) && (command === "edit:duplicate" || command.startsWith("page:") || command.startsWith("tool:"))) return;
    if (command.startsWith("tool:")) {
      const next = command.slice(5);
      if (next === "image") {
        setToolState("image");
        setEditing(null);
        setSelection(NO_SELECTION);
        setStampMenu(true);
      } else setTool(next);
      return;
    }
    if (command.startsWith("page:")) {
      if (status === "ready") await pageCommand(command);
      return;
    }
    if (command.startsWith("nav:goto:")) {
      if (status === "ready") goToPage(Number(command.slice("nav:goto:".length)) - 1);
      return;
    }
    if (command.startsWith("image:")) {
      await imageCommand(command);
      return;
    }
    switch (command) {
      case "open":
        api.openDialog();
        break;
      case "save":
        if (status === "ready") await save();
        break;
      case "saveAs":
        if (status === "ready") await save({ saveAs: true });
        break;
      case "saveEncrypted":
        if (status === "ready") {
          if (!api.web && latest.current.readOnly) toast("암호(보안 설정)가 걸린 PDF는 저장할 수 없어요.", "error");
          else setDialog({ type: "setPassword" });
        }
        break;
      case "saveDecrypted":
        if (status === "ready") {
          if (!api.web && latest.current.readOnly) toast("암호(보안 설정)가 걸린 PDF는 저장할 수 없어요.", "error");
          else setDialog({ type: "removePassword" });
        }
        break;
      case "export:pages":
        if (status === "ready") await exportPages();
        break;
      case "export:images":
        if (status === "ready") await exportImages();
        break;
      case "print":
        if (status === "ready") await print();
        break;
      case "merge":
        await openMerge();
        break;
      case "edit:undo":
        if (isTyping(document.activeElement)) document.execCommand("undo");
        else {
          setEditing(null);
          dispatch({ type: "undo" });
        }
        break;
      case "edit:redo":
        if (isTyping(document.activeElement)) document.execCommand("redo");
        else {
          setEditing(null);
          dispatch({ type: "redo" });
        }
        break;
      // 웹판 메뉴의 잘라내기·복사·붙여넣기 (데스크톱 메뉴는 운영체제 기본 동작을 쓴다). 쓰는 길은 오른쪽 단추 메뉴와 같다
      case "edit:cut":
      case "edit:copy":
        if (isTyping(document.activeElement)) document.execCommand(command === "edit:cut" ? "cut" : "copy");
        else copyFromMenu(command === "edit:cut");
        break;
      case "edit:paste":
        if (!isTyping(document.activeElement)) pasteFromMenu();
        break;
      case "edit:delete":
        if (!deleteSelection() && thumbsFocused.current) pageCommand("page:delete");
        break;
      case "edit:duplicate":
        if (state.selection.ids.length) duplicateSelection();
        else if (thumbsFocused.current) pageCommand("page:duplicate");
        break;
      case "edit:selectAll":
        if (isTyping(document.activeElement)) {
          document.execCommand("selectAll");
        } else if (thumbsFocused.current) {
          setSelectedPages(new Set(state.doc.pages.map((page) => page.key)));
        } else {
          const page = pageOf(state.currentKey);
          if (page?.items.length) setSelection({ pageKey: page.key, ids: page.items.map((item) => item.id) });
        }
        break;
      case "edit:front":
      case "edit:back":
      case "edit:forward":
      case "edit:backward":
        if (state.selection.ids.length) dispatch({ type: "arrangeItems", pageKey: state.selection.pageKey, ids: state.selection.ids, to: command.slice(5) });
        break;
      case "chart:new":
        if (status === "ready") {
          setStampMenu(false);
          setDialog({ type: "chart" });
        }
        break;
      case "edit:find":
        if (status === "ready") {
          setFind((previous) => ({ ...previous, open: true }));
          // 닫았다 다시 열면 지난 찾을 말로 다시 찾는다 (결과는 닫을 때 비운다)
          if (state.find.query.trim() && !state.find.results.length) runFind(state.find.query);
        }
        break;
      case "edit:replace":
        if (status === "ready") {
          setFind((previous) => ({ ...previous, open: true, replace: true }));
          if (state.find.query.trim() && !state.find.results.length) runFind(state.find.query);
        }
        break;
      case "edit:findNext":
      case "edit:findPrevious":
        if (status !== "ready") break;
        if (!state.find.open || !state.find.results.length) {
          setFind((previous) => ({ ...previous, open: true }));
          if (state.find.query.trim()) runFind(state.find.query);
        } else stepFind(command === "edit:findNext" ? 1 : -1);
        break;
      case "view:outline":
        if (!state.outline.length) {
          toast("이 PDF에는 책갈피(목차)가 없어요.");
          break;
        }
        setShowThumbnails(true);
        setSidePanel("outline");
        break;
      case "zoom:in":
      case "zoom:out":
        viewerRef.current?.zoomTo(nextZoom(state.zoom, command === "zoom:in" ? 1 : -1));
        break;
      case "zoom:actual":
        viewerRef.current?.zoomTo(1);
        break;
      case "zoom:width":
      case "zoom:page": {
        const fit = viewerRef.current?.fitZoom(command.slice(5), state.currentKey);
        if (fit) viewerRef.current.zoomTo(fit);
        if (command === "zoom:page") setTimeout(() => viewerRef.current?.scrollToPage(state.currentKey), 30);
        break;
      }
      case "nav:prev":
        goToPage(currentIndex() - 1);
        break;
      case "nav:next":
        goToPage(currentIndex() + 1);
        break;
      case "nav:first":
        goToPage(0);
        break;
      case "nav:last":
        goToPage(state.doc.pages.length - 1);
        break;
      case "help:shortcuts":
        setDialog({ type: "shortcuts" });
        break;
      default:
    }
  };
  const commandRef = useRef(runCommand);
  commandRef.current = runCommand;

  useEffect(() => {
    const offs = [
      api.on("menu:command", (command) => commandRef.current(command)),
      // 닫으며 저장: 저장 뒤 가리기 검사에서 새로 알릴 것이 있으면 닫지 않고 그 창을 먼저 보인다
      api.on("app:close-request", async () => api.answerClose(await saveRef.current({ closing: true }))),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  const saveRef = useRef(save);
  saveRef.current = save;

  // ── 글쇠 ─────────────────────────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented || isTyping(event.target) || dialog) return;
      const state = latest.current;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && !event.altKey && ["]", "}", "[", "{"].includes(event.key)) {
        event.preventDefault();
        const up = event.key === "]" || event.key === "}";
        commandRef.current(event.shiftKey ? (up ? "edit:front" : "edit:back") : up ? "edit:forward" : "edit:backward");
        return;
      }
      if (event.key === "F3" && !mod && !event.altKey) {
        event.preventDefault();
        commandRef.current(event.shiftKey ? "edit:findPrevious" : "edit:findNext");
        return;
      }
      if (mod || event.altKey) return;
      const key = event.key.toLowerCase();
      const toolForKey = TOOLS.find((item) => item.key === key);
      if (toolForKey && status === "ready") {
        event.preventDefault();
        commandRef.current(`tool:${toolForKey.id}`);
        return;
      }
      switch (event.key) {
        case "Escape":
          if (stampMenu) setStampMenu(false);
          else if (state.find.open) setFind((previous) => ({ ...previous, open: false, results: [] }));
          else if (state.selection.ids.length) setSelection(NO_SELECTION);
          else if (state.tool !== "select") setTool("select");
          else setSelectedPages(new Set());
          break;
        case "Delete":
        case "Backspace":
          if (deleteSelection()) event.preventDefault();
          break;
        case "Enter": {
          const [item] = selectedItems;
          if (selectedItems.length === 1 && item.type === "text") {
            event.preventDefault();
            editor.edit(state.selection.pageKey, item.id);
          }
          break;
        }
        case "ArrowLeft":
        case "ArrowRight":
        case "ArrowUp":
        case "ArrowDown": {
          if (!state.selection.ids.length) return;
          event.preventDefault();
          const step = event.shiftKey ? 10 : 1;
          const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
          const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
          nudge(dx, dy);
          break;
        }
        case "PageUp":
        case "PageDown":
          event.preventDefault();
          goToPage(currentIndex() + (event.key === "PageDown" ? 1 : -1));
          break;
        case "Home":
        case "End":
          event.preventDefault();
          goToPage(event.key === "Home" ? 0 : state.doc.pages.length - 1);
          break;
        default:
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // ── 복사·붙여넣기 ────────────────────────────────────────────────
  /** 고른 덧붙인 것을 클립보드에 넣을 모양으로 (다른 쪽에 붙여도 같은 자리에 오도록 화면 상자로 적는다) */
  const copyPayload = () => {
    const { selection: current } = latest.current;
    const page = pageOf(current.pageKey);
    if (!page || !current.ids.length) return null;
    const items = page.items.filter((item) => current.ids.includes(item.id));
    const images = {};
    for (const item of items) {
      if (item.type === "image") {
        const info = imageInfo(item.image);
        if (info) images[item.image] = { name: info.name, data: toBase64(info.bytes) };
      }
    }
    return { page, payload: { items: items.map((item) => ({ item, box: itemBox(item, page) })), images }, text: items.filter((item) => item.type === "text").map((item) => item.text).join("\n") };
  };

  /**
   * 붙여넣기 (Ctrl+V와 오른쪽 단추 메뉴가 함께 쓴다). source: { custom: 이 앱의 덧붙인 것(JSON), image: 그림 바이트, imageName, text }
   * at: 붙일 쪽과 자리(화면 틀 pt). 없으면 화면 가운데
   */
  const pasteInto = async (source, at = null) => {
    const anchor = at || viewerRef.current?.visibleCenter();
    const page = pageOf(anchor?.key) || pageOf(latest.current.currentKey);
    if (!page) return false;
    const size = displaySize(page);
    if (source.custom) {
      const payload = JSON.parse(source.custom);
      for (const [id, image] of Object.entries(payload.images || {})) await registerImage(fromBase64(image.data), { id, name: image.name });
      let items;
      if (at) {
        // 누른 자리에 고른 것들의 왼쪽 위를 맞춘다
        const left = Math.min(...payload.items.map(({ box }) => box.x));
        const top = Math.min(...payload.items.map(({ box }) => box.y));
        items = payload.items.map(({ item, box }) => {
          const fresh = { ...item, id: newId(), rot: normalizeAngle(totalRotation(page) - (box.turn || 0)) };
          return { ...fresh, ...placeItem(fresh, page, clampBox({ ...box, x: at.x + box.x - left, y: at.y + box.y - top }, size)) };
        });
      } else {
        const last = clipboardRef.current;
        const shift = last?.pageKey === page.key ? 12 * (last.count + 1) : 0;
        if (last) last.count += 1;
        items = payload.items.map(({ item, box }) => {
          // 복사한 화면 모양(돌아간 각도 turn 포함) 그대로 이 쪽에 놓는다
          const fresh = { ...item, id: newId(), rot: normalizeAngle(totalRotation(page) - (box.turn || 0)) };
          return { ...fresh, ...placeItem(fresh, page, clampBox({ ...box, x: box.x + shift, y: box.y + shift }, size)) };
        });
      }
      editor.addItems(page.key, items);
      return true;
    }
    if (source.image) {
      try {
        const info = await registerImage(source.image, { name: source.imageName || "붙여넣은 그림" });
        const w = Math.min(info.width * 0.75, size.width * 0.6);
        const h = (w * info.height) / info.width;
        const x = (anchor?.x ?? size.width / 2) - (at ? 0 : w / 2);
        const y = (anchor?.y ?? size.height / 2) - (at ? 0 : h / 2);
        editor.addItems(page.key, [{ id: newId(), type: "image", image: info.id, ...newItemPlace(page, clampBox({ x, y, w, h }, size)) }]);
      } catch {
        toast("붙여넣은 그림을 읽지 못했어요.", "error");
      }
      return true;
    }
    if (source.text) {
      const style = latest.current.styles.text;
      const clean = source.text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").slice(0, 5000);
      const layout = layoutText({ ...style, text: clean });
      const x = (anchor?.x ?? 40) - (at ? 0 : Math.min(layout.nw, size.width) / 2);
      const y = (anchor?.y ?? 40) - (at ? 0 : layout.nh / 2);
      editor.addItems(page.key, [{ id: newId(), type: "text", ...style, text: clean, lines: layout.lines, ...newItemPlace(page, clampBox({ x, y, w: layout.nw, h: layout.nh }, size)) }]);
      return true;
    }
    return false;
  };

  /** 오른쪽 단추 메뉴의 잘라내기·복사: 브라우저 복사(Ctrl+C와 같은 길)를 부르고, 막히면 이 탭에만 기억한다 */
  const copyFromMenu = (cut) => {
    if (document.execCommand(cut ? "cut" : "copy")) return;
    const copied = copyPayload();
    if (!copied) return;
    lastCopied.current = { custom: JSON.stringify(copied.payload), text: copied.text };
    clipboardRef.current = { pageKey: copied.page.key, count: 0 };
    if (cut) deleteSelection();
  };

  /**
   * 오른쪽 단추 메뉴의 붙여넣기: 클립보드를 읽을 수 있으면 그것을, 이 앱에서 복사한 것이 그대로 있으면 그것을 누른 자리에 붙인다.
   * 웹에서 브라우저가 클립보드를 내주지 않으면 Ctrl+V를 알린다
   */
  const pasteFromMenu = async (at) => {
    const system = await api.readClipboard?.().catch(() => null);
    const mine = lastCopied.current;
    // 다른 앱에서 복사한 것이 더 새로우면(클립보드 글이 이 앱에서 복사한 글과 다르면) 그것을 붙인다
    if (mine && (!system || (!system.image && (system.text || "") === (mine.text || "")))) {
      await pasteInto({ custom: mine.custom }, at);
      return;
    }
    if (system?.image || system?.text) {
      await pasteInto({ image: system.image ? new Uint8Array(system.image) : null, text: system.text }, at);
      return;
    }
    toast(`붙여넣을 것이 없거나 브라우저가 클립보드를 내주지 않았어요. ${api.platform === "darwin" ? "⌘V" : "Ctrl+V"}로 붙여넣어 주세요.`);
  };

  useEffect(() => {
    const onCopy = (event, cut = false) => {
      if (isTyping(event.target) || isTyping(document.activeElement)) return;
      const { selection: current, textPick: picked } = latest.current;
      const page = pageOf(current.pageKey);
      // 덧붙인 것을 고르지 않았고 감싼 PDF 글자가 있으면 그 글자를 복사한다
      if ((!page || !current.ids.length) && picked?.text && !cut) {
        event.clipboardData.setData("text/plain", picked.text);
        event.preventDefault();
        lastCopied.current = null;
        toast(`글자를 복사했어요 (${[...picked.text.replace(/\s/g, "")].length}자).`);
        return;
      }
      const copied = copyPayload();
      if (!copied) return;
      const custom = JSON.stringify(copied.payload);
      event.clipboardData.setData(CLIPBOARD_TYPE, custom);
      event.clipboardData.setData("text/plain", copied.text);
      event.preventDefault();
      lastCopied.current = { custom, text: copied.text };
      clipboardRef.current = { pageKey: copied.page.key, count: 0 };
      if (cut) deleteSelection();
    };
    const onCut = (event) => onCopy(event, true);
    const onPaste = async (event) => {
      if (isTyping(event.target) || isTyping(document.activeElement) || status !== "ready") return;
      const data = event.clipboardData;
      const custom = data.getData(CLIPBOARD_TYPE);
      const file = [...data.files].find((item) => item.type.startsWith("image/"));
      const text = data.getData("text/plain");
      if (!custom && !file && !text) return;
      event.preventDefault();
      await pasteInto({ custom, image: file ? new Uint8Array(await file.arrayBuffer()) : null, imageName: file?.name, text });
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    };
  });

  // ── 파일 끌어다 놓기 ─────────────────────────────────────────────
  useEffect(() => {
    const onDragOver = (event) => {
      if ([...(event.dataTransfer?.types || [])].includes("Files")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }
    };
    const onDrop = async (event) => {
      if (![...(event.dataTransfer?.types || [])].includes("Files")) return;
      event.preventDefault();
      const files = [...event.dataTransfer.files];
      const paths = files.map((file) => api.pathForFile(file)).filter(Boolean);
      const pageElement = event.target.closest?.("[data-page-key]");
      const images = files.filter((file) => file.type.startsWith("image/"));
      // 쪽 위에 그림을 놓으면 그 자리에 붙인다
      if (pageElement && images.length && images.length === files.length && status === "ready") {
        const page = pageOf(pageElement.dataset.pageKey);
        const rect = pageElement.getBoundingClientRect();
        const scale = rect.width / displaySize(page).width;
        const size = displaySize(page);
        let offset = 0;
        for (const file of images) {
          try {
            const info = await registerImage(new Uint8Array(await file.arrayBuffer()), { name: file.name });
            const w = Math.min(info.width * 0.75, size.width * 0.5);
            const h = (w * info.height) / info.width;
            const x = (event.clientX - rect.left) / scale - w / 2 + offset;
            const y = (event.clientY - rect.top) / scale - h / 2 + offset;
            editor.addItems(page.key, [{ id: newId(), type: "image", image: info.id, ...newItemPlace(page, clampBox({ x, y, w, h }, size)) }]);
            offset += 14;
          } catch {
            toast(`'${file.name}'을(를) 읽지 못했어요.`, "error");
          }
        }
        return;
      }
      if (paths.length) api.openPaths(paths);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  });

  // ── 오른쪽 단추 메뉴 ─────────────────────────────────────────────
  const thumbMenu = (event) => {
    const count = targetPages().length;
    const what = count > 1 ? `${count}쪽` : "이 쪽";
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: `${what} 왼쪽으로 돌리기`, icon: "rotate-left", onClick: () => pageCommand("page:rotateLeft") },
        { label: `${what} 오른쪽으로 돌리기`, icon: "rotate-right", onClick: () => pageCommand("page:rotateRight") },
        { separator: true },
        { label: `${what} 복제`, icon: "document-duplicate", onClick: () => pageCommand("page:duplicate") },
        { label: "앞에 빈 쪽 넣기", icon: "document-plus", onClick: () => pageCommand("page:blankBefore") },
        { label: "뒤에 빈 쪽 넣기", icon: "document-plus", onClick: () => pageCommand("page:blank") },
        { label: "뒤에 PDF·그림 끼워 넣기…", icon: "document-arrow-up", onClick: () => pageCommand("page:insertPdf") },
        { separator: true },
        { label: `${what}만 따로 저장…`, icon: "arrow-down-tray", onClick: exportPages },
        { label: "쪽 나누기…", icon: "scissors", onClick: () => pageCommand("page:split") },
        { label: `${what} 지우기`, icon: "trash", onClick: () => pageCommand("page:delete") },
      ],
    });
  };
  const modKey = api.platform === "darwin" ? "⌘" : "Ctrl+";
  /** 쪽 위 오른쪽 단추: 덧붙인 것이면 그 메뉴, 골라 놓은 PDF 글자면 글자 메뉴, 빈 곳이면 붙여넣기·글 상자 */
  const itemMenu = (event) => {
    const element = event.target.closest?.("[data-item-id]");
    const pageElement = event.target.closest?.("[data-page-key]");
    if (!pageElement || isTyping(event.target)) return;
    event.preventDefault();
    const pageKey = pageElement.dataset.pageKey;
    const page = pageOf(pageKey);
    if (!page) return;
    const rect = pageElement.getBoundingClientRect();
    const scale = rect.width / displaySize(page).width;
    const at = { key: pageKey, x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
    const paste = { label: "붙여넣기", hint: `${modKey}V`, onClick: () => pasteFromMenu(at) };
    if (!element) {
      const picked = textPick?.pageKey === pageKey && textPick.boxes.some((box) => at.x >= box.x - 2 && at.x <= box.x + box.w + 2 && at.y >= box.y - 2 && at.y <= box.y + box.h + 2);
      if (picked) {
        setContextMenu({
          x: event.clientX,
          y: event.clientY,
          items: [
            { label: "글자 복사", hint: `${modKey}C`, onClick: () => document.execCommand("copy") },
            { separator: true },
            { label: "형광펜", icon: "paint-brush", onClick: () => editor.markLines(page, textPick.lines, "highlight") },
            { label: "밑줄", icon: "minus", onClick: () => editor.markLines(page, textPick.lines, "underline") },
            { label: "취소선", icon: "line", onClick: () => editor.markLines(page, textPick.lines, "strike") },
          ],
        });
        return;
      }
      setContextMenu({
        x: event.clientX,
        y: event.clientY,
        items: [
          paste,
          {
            label: "여기에 글 상자 넣기",
            icon: "type",
            onClick: () => {
              const style = latest.current.styles.text;
              const layout = layoutText({ ...style, text: "" });
              const box = { x: at.x, y: at.y - layout.nh / 2, w: layout.nw, h: layout.nh };
              editor.addItems(pageKey, [{ id: newId(), type: "text", text: "", ...style, lines: layout.lines, ...newItemPlace(page, clampBox(box, displaySize(page))) }], { edit: true });
            },
          },
          ...(page.items.length ? [{ separator: true }, { label: "이 쪽의 덧붙인 것 모두 고르기", hint: `${modKey}A`, onClick: () => setSelection({ pageKey, ids: page.items.map((item) => item.id) }) }] : []),
        ],
      });
      return;
    }
    const id = element.dataset.itemId;
    if (!(selection.pageKey === pageKey && selection.ids.includes(id))) setSelection({ pageKey, ids: [id] });
    const item = page.items.find((candidate) => candidate.id === id);
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        ...(item?.type === "text" ? [{ label: "글 고치기", icon: "pencil-square", onClick: () => editor.edit(pageKey, id) }, { separator: true }] : []),
        { label: "잘라내기", icon: "scissors", hint: `${modKey}X`, onClick: () => copyFromMenu(true) },
        { label: "복사", hint: `${modKey}C`, onClick: () => copyFromMenu(false) },
        paste,
        { separator: true },
        ...(item?.type === "image"
          ? [
              { label: "그림 내보내기…", icon: "arrow-down-tray", onClick: () => commandRef.current("image:export") },
              { label: "흰 바탕 빼기", icon: "sparkles", onClick: () => commandRef.current("image:clearWhite") },
              { label: "도장 목록에 넣기", icon: "rectangle-stack", onClick: () => commandRef.current("image:saveStamp") },
              { separator: true },
            ]
          : []),
        ...(isPlainCover(item) ? [{ label: "가리기로 바꾸기 (아래 글자도 지우기)", icon: "eye-slash", onClick: () => dispatch({ type: "updateItems", pageKey, changes: { [id]: { redact: true } } }) }, { separator: true }] : []),
        { label: "복제", icon: "document-duplicate", hint: `${modKey}D`, onClick: () => duplicateSelection() },
        { label: "오른쪽으로 90° 돌리기", icon: "rotate-right", onClick: () => turnSelection(90) },
        { label: "왼쪽으로 90° 돌리기", icon: "rotate-left", onClick: () => turnSelection(-90) },
        { label: "맨 앞으로", icon: "bars-arrow-up", hint: `${modKey}Shift+]`, onClick: () => commandRef.current("edit:front") },
        { label: "앞으로 한 칸", icon: "bars-arrow-up", hint: `${modKey}]`, onClick: () => commandRef.current("edit:forward") },
        { label: "뒤로 한 칸", icon: "bars-arrow-down", hint: `${modKey}[`, onClick: () => commandRef.current("edit:backward") },
        { label: "맨 뒤로", icon: "bars-arrow-down", hint: `${modKey}Shift+[`, onClick: () => commandRef.current("edit:back") },
        { separator: true },
        { label: "지우기", icon: "trash", hint: "Delete", onClick: () => deleteSelection() },
      ],
    });
  };

  // ── 화면 ─────────────────────────────────────────────────────────
  if (status === "loading" && !pages.length) {
    return (
      <>
        <div className="app-loading">PDF를 여는 중…</div>
        {dialog?.type === "password" && <PasswordDialog name={dialog.name} retry={dialog.retry} onSubmit={dialog.resolve} onCancel={() => dialog.resolve(null)} />}
      </>
    );
  }
  if (status === "empty" || status === "error") {
    return (
      <>
        <StartScreen
          recentFiles={meta.recentFiles}
          onOpen={() => api.openDialog()}
          onMerge={openMerge}
          onOpenPath={(filePath) => api.openPaths([filePath])}
          onImages={async () => {
            try {
              const result = await api.readForInsert({ kind: "image" });
              if (result?.errors?.length) toast(`열지 못한 파일이 있어요. ${result.errors.join(", ")}`, "error", 6000);
              if (!result?.images.length) return;
              const list = [];
              for (const image of result.images) list.push(imagePage(await registerImage(image.bytes, { name: image.name })));
              const name = `${result.images[0].name.replace(/\.[^.]+$/, "")}.pdf`;
              dispatch({ type: "reset", pages: list, dirty: true });
              setMeta((previous) => ({ ...previous, name, filePath: null }));
              api.setName(name);
              setCurrentKey(list[0].key);
              needsFit.current = true;
              setStatus("ready");
            } catch (error) {
              toast(`그림으로 PDF를 만들지 못했어요. ${errorDetail(error)}`.trim(), "error");
            }
          }}
        />
        <Toasts toasts={toasts} />
        {dialog?.type === "password" && <PasswordDialog name={dialog.name} retry={dialog.retry} onSubmit={dialog.resolve} onCancel={() => dialog.resolve(null)} />}
        {dialog?.type === "merge" && (
          <MergeDialog files={dialog.files} mode={dialog.mode} onAddMore={chooseMergeFiles} onConfirm={(files) => applyMerge(files, dialog.mode)} onClose={() => setDialog(null)} />
        )}
      </>
    );
  }

  const currentNumber = Math.max(0, pages.findIndex((page) => page.key === currentKey)) + 1;

  return (
    <EditorContext.Provider value={editorValue}>
      <div className="app">
        <Toolbar
          tool={tool}
          onTool={(next) => runCommand(`tool:${next}`)}
          imageButtonRef={imageButtonRef}
          canUndo={doc.past.length > 0}
          canRedo={doc.future.length > 0}
          onCommand={runCommand}
          zoom={zoom}
          onZoomChange={(value) => viewerRef.current?.zoomTo(value)}
          showThumbnails={showThumbnails}
          onToggleThumbnails={() => setShowThumbnails((value) => !value)}
          readOnly={readOnly}
        />
        <PropertyBar tool={tool} selection={selectionInfo} styles={styles} onStyle={applyStyle} onCommand={runCommand} pendingImage={pendingImage} />
        <div className="workspace">
          {showThumbnails && (
            <div className="side-panel">
              {outline.length > 0 && (
                <div className="side-tabs" role="tablist" aria-label="옆 막대">
                  <button type="button" role="tab" aria-selected={sidePanel === "pages"} className={sidePanel === "pages" ? "is-active" : ""} onClick={() => setSidePanel("pages")}>
                    쪽
                  </button>
                  <button type="button" role="tab" aria-selected={sidePanel === "outline"} className={sidePanel === "outline" ? "is-active" : ""} onClick={() => setSidePanel("outline")}>
                    책갈피
                  </button>
                </div>
              )}
              {sidePanel === "outline" && outline.length > 0 ? (
                <Outline items={outline} onPick={pickOutline} />
              ) : (
                <Thumbnails
                  pages={pages}
                  currentKey={currentKey}
                  selected={selectedPages}
                  onSelect={(keys) => {
                    setSelectedPages(new Set(keys));
                    setSelection(NO_SELECTION);
                  }}
                  onOpen={(key) => {
                    viewerRef.current?.scrollToPage(key);
                    setCurrentKey(key);
                  }}
                  onMove={(keys, to) => dispatch({ type: "movePages", keys, to })}
                  onDropFiles={async (paths, at) => insertFiles(await api.readForInsert({ paths }), at)}
                  onContextMenu={thumbMenu}
                  onKeyDown={(event) => {
                    if (event.key === "Delete" || event.key === "Backspace") {
                      event.preventDefault();
                      event.stopPropagation();
                      pageCommand("page:delete");
                    }
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      event.stopPropagation();
                      const index = currentIndex() + (event.key === "ArrowDown" ? 1 : -1);
                      const page = pages[Math.max(0, Math.min(pages.length - 1, index))];
                      setSelectedPages(new Set([page.key]));
                      goToPage(index);
                    }
                  }}
                  onFocusChange={(focused) => (thumbsFocused.current = focused)}
                />
              )}
            </div>
          )}
          <div
            className="viewer-wrap"
            onFocusCapture={() => (thumbsFocused.current = false)}
            onContextMenu={itemMenu}
          >
            {find.open && (
              <FindBar
                query={find.query}
                onQuery={onFindQuery}
                count={find.results.length}
                index={find.index}
                searching={find.searching}
                onStep={stepFind}
                replaceOpen={find.replace}
                onToggleReplace={() => setFind((previous) => ({ ...previous, replace: !previous.replace }))}
                replacement={find.replacement}
                onReplacement={(value) => setFind((previous) => ({ ...previous, replacement: value }))}
                onReplace={replaceCurrent}
                onReplaceAll={replaceAll}
                replacing={replacing}
                readOnly={readOnly}
                onClose={() => setFind((previous) => ({ ...previous, open: false, results: [] }))}
              />
            )}
            <Viewer
              ref={viewerRef}
              pages={pages}
              zoom={zoom}
              onZoom={setZoom}
              selection={selection}
              editing={editing}
              hits={hits}
              onCurrentChange={setCurrentKey}
              onError={(error) => console.error("[wepdf] 쪽을 그리지 못했어요.", error)}
            />
          </div>
        </div>
        <footer className="statusbar">
          <span className="status-page">
            <input
              key={currentNumber}
              className="page-input"
              defaultValue={currentNumber}
              aria-label="쪽 번호로 가기"
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  goToPage(Number(event.currentTarget.value) - 1);
                  event.currentTarget.blur();
                }
              }}
            />
            / {pages.length}쪽
          </span>
          <span className="status-zoom">{Math.round(zoom * 100)}%</span>
          <span className="status-path" title={meta.filePath || ""}>
            {meta.filePath || `${meta.name} (저장하지 않음)`}
          </span>
          {readOnly && <span className="status-flag">보기 전용</span>}
          {busy && <span className="status-busy">{busy}</span>}
          <span className={`status-state${dirty ? " is-dirty" : ""}`}>{saving ? "저장하는 중…" : dirty ? "고친 내용 있음" : "저장됨"}</span>
        </footer>
        {stampMenu && (
          <StampMenu
            anchor={imageButtonRef.current}
            onPick={pickStamp}
            onPickFile={pickImageFile}
            onSignature={() => {
              setStampMenu(false);
              setDialog({ type: "signature" });
            }}
            onChart={() => {
              setStampMenu(false);
              setDialog({ type: "chart" });
            }}
            onClose={() => setStampMenu(false)}
          />
        )}
        {dialog?.type === "merge" && (
          <MergeDialog files={dialog.files} mode={dialog.mode} onAddMore={chooseMergeFiles} onConfirm={(files) => applyMerge(files, dialog.mode)} onClose={() => setDialog(null)} />
        )}
        {dialog?.type === "chart" && <ChartDialog onSave={applyChart} onClose={() => setDialog(null)} />}
        {dialog?.type === "signature" && <SignatureDialog onSave={applySignature} onClose={() => setDialog(null)} />}
        {contextMenu && <ContextMenu {...contextMenu} onClose={() => setContextMenu(null)} />}
        {dialog?.type === "numbers" && (
          <PageNumberDialog
            initial={{ format: "plain", position: "bottom-center", start: 1, size: 10, margin: 28, font: "noto", skipFirst: false, ...loadJson(NUMBER_STORAGE, {}) }}
            hasNumbers={dialog.has}
            onClose={() => setDialog(null)}
            onRemove={() => {
              dispatch({ type: "replaceTagged", tag: PAGE_NUMBER_TAG, itemsByPage: {} });
              setDialog(null);
              toast("쪽 번호를 뺐어요.");
            }}
            onApply={(options) => {
              saveJson(NUMBER_STORAGE, options);
              dispatch({ type: "replaceTagged", tag: PAGE_NUMBER_TAG, itemsByPage: pageNumberItems(pages, options, layoutText) });
              setDialog(null);
              toast("쪽 번호를 넣었어요. 번호 하나하나를 옮기거나 고칠 수도 있어요.");
            }}
          />
        )}
        {dialog?.type === "shortcuts" && <ShortcutsDialog onClose={() => setDialog(null)} />}
        {dialog?.type === "link" && (
          <LinkDialog
            url={dialog.url}
            onClose={() => setDialog(null)}
            onOpen={() => {
              setDialog(null);
              api.openLink(dialog.url);
            }}
          />
        )}
        {dialog?.type === "redaction" && <RedactionDialog leftovers={dialog.leftovers} fields={dialog.fields} elsewhere={dialog.elsewhere} labels={dialog.labels} onClose={() => setDialog(null)} />}
        {dialog?.type === "split" && <SplitDialog pageCount={dialog.pageCount} selectedCount={dialog.selectedCount} onSplit={splitPages} onClose={() => setDialog(null)} />}
        {dialog?.type === "setPassword" && (
          <SetPasswordDialog
            onCancel={() => setDialog(null)}
            onSubmit={(password) => {
              setDialog(null);
              save({ password });
            }}
          />
        )}
        {dialog?.type === "removePassword" && (
          <RemovePasswordDialog
            onCancel={() => setDialog(null)}
            onSubmit={() => {
              setDialog(null);
              savePlain();
            }}
          />
        )}
        {dialog?.type === "password" && <PasswordDialog name={dialog.name} retry={dialog.retry} onSubmit={dialog.resolve} onCancel={() => dialog.resolve(null)} />}
        <Toasts toasts={toasts} />
      </div>
    </EditorContext.Provider>
  );
};

const Toasts = ({ toasts }) => (
  <div className="toasts" aria-live="polite">
    {toasts.map((item) => (
      <p key={item.id} className={`toast toast-${item.kind}`}>
        {item.message}
      </p>
    ))}
  </div>
);

export default App;
