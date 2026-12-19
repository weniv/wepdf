// 이 브라우저에 남겨 두는 것: 도장 목록, 최근 파일 (IndexedDB). 데스크톱의 사용자 데이터 폴더(stamps/, settings.json) 대신이다.
// 서버에는 올리지 않는다. 브라우저·컴퓨터가 바뀌면 따로다.
import { recoveryToDrop } from "./recoveryLimit.js";
import sampleStampUrl from "../../../desktop/samples/견본-도장.png?url";

const DB_NAME = "wenote-pdf";
const DB_VERSION = 2;
const MAX_STAMPS = 40;
const MAX_STAMP_BYTES = 20 * 1024 * 1024;
const MAX_RECENT = 10;
const SAMPLE_NAME = "견본 도장";

let opening = null;
const openDb = () => {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("stamps")) db.createObjectStore("stamps", { keyPath: "id" });
        if (!db.objectStoreNames.contains("recent")) db.createObjectStore("recent", { keyPath: "id" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
        // 자동 보관: 고치던 문서(다시 고칠 수 있는 PDF)를 이 브라우저 안에만 둔다
        if (!db.objectStoreNames.contains("recovery")) db.createObjectStore("recovery", { keyPath: "id" });
      };
      request.onsuccess = () => {
        const db = request.result;
        // 다른 탭이 새 판으로 올리려 하면 이 연결을 닫아 길을 터 준다 (닫지 않으면 그 탭의 저장소 호출이 멈춘다)
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      // 옛 판 탭이 연결을 쥐고 있으면 올리기가 그 탭이 닫힐 때까지 기다린다
      request.onblocked = () => console.warn("[wepdf] 다른 탭이 옛 판 저장소를 쓰고 있어 기다려요. 그 탭을 닫거나 새로 고쳐 주세요.");
      request.onerror = () => reject(request.error);
    });
    opening.catch(() => {
      opening = null;
    });
  }
  return opening;
};

const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const run = async (storeName, mode, work) => {
  const db = await openDb();
  const tx = db.transaction(storeName, mode);
  const result = await work(tx.objectStore(storeName));
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return result;
};

const getAll = (storeName) => run(storeName, "readonly", (store) => done(store.getAll()));

// ── 도장 목록 (desktop/main/stamps.cjs와 같은 규칙) ──────────────────

const stampType = (bytes) => {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpg";
  return null;
};

/** 같은 그림인지 가리는 값. crypto.subtle은 https에서만 되므로 없으면 FNV-1a로 */
const hashOf = async (bytes) => {
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...digest.subarray(0, 8)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    a = Math.imul(a ^ bytes[i], 0x01000193) >>> 0;
    b = Math.imul(b ^ bytes[bytes.length - 1 - i], 0x811c9dc5) >>> 0;
  }
  return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}${bytes.length.toString(16)}`;
};

const addStampEntry = async ({ name, bytes }) => {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!stampType(data)) throw new Error("PNG·JPEG 그림만 도장으로 넣을 수 있어요.");
  if (data.length > MAX_STAMP_BYTES) throw new Error("20MB보다 큰 그림은 도장으로 넣을 수 없어요.");
  const hash = await hashOf(data);
  const id = `s${hash}`;
  const list = await getAll("stamps");
  const existing = list.find((entry) => entry.id === id);
  const entry = { id, name: existing?.name || String(name || "도장").slice(0, 80), bytes: existing?.bytes || data.slice(), added: Date.now() };
  const others = list.filter((item) => item.id !== id).sort((x, y) => y.added - x.added);
  await run("stamps", "readwrite", (store) => {
    store.put(entry);
    for (const removed of others.slice(MAX_STAMPS - 1)) store.delete(removed.id);
  });
  return { id: entry.id, name: entry.name };
};

/** 처음 쓸 때 견본 도장을 넣어 둔다 (한 번만) */
const seedStamps = async () => {
  const seeded = await run("meta", "readonly", (store) => done(store.get("stampsSeeded")));
  if (seeded) return;
  try {
    const response = await fetch(sampleStampUrl);
    if (response.ok) await addStampEntry({ name: SAMPLE_NAME, bytes: new Uint8Array(await response.arrayBuffer()) });
  } catch (error) {
    console.error("[wepdf] 견본 도장을 넣지 못했어요.", error);
  }
  await run("meta", "readwrite", (store) => store.put(true, "stampsSeeded"));
};

export const stamps = {
  /** [{ id, name, bytes }] 최근에 넣은 것부터 */
  list: async () => {
    await seedStamps().catch(() => {});
    const list = await getAll("stamps");
    return list.sort((x, y) => y.added - x.added).map(({ id, name, bytes }) => ({ id, name, bytes }));
  },
  add: async (stamp) => {
    try {
      return await addStampEntry(stamp);
    } catch (error) {
      return { error: error.message };
    }
  },
  remove: (id) => run("stamps", "readwrite", (store) => store.delete(id)),
};

// ── 예전 주소에서 옮기기 (shared/carry.js) ──────────────────────────

/** 예전 주소가 건네는 것 */
export const storedForCarry = async () => {
  const seeded = await run("meta", "readonly", (store) => done(store.get("stampsSeeded")));
  return { stamps: await getAll("stamps"), seeded: seeded === true, recent: (await getAll("recent")).length };
};

/** 예전 주소의 도장을 넣는다. 이미 있는 것은 그대로 두고, 넘치면 예전 것 가운데 최근 것부터. 새로 넣은 수(견본 도장 빼고)를 돌려준다 */
export const putCarriedStamps = async (list, seeded) => {
  const have = await getAll("stamps");
  const ids = new Set(have.map((entry) => entry.id));
  const fresh = [];
  for (const stamp of [...list].sort((x, y) => (Number(y?.added) || 0) - (Number(x?.added) || 0))) {
    if (have.length + fresh.length >= MAX_STAMPS) break;
    const bytes = stamp?.bytes;
    if (!(bytes instanceof Uint8Array) || !stampType(bytes) || bytes.length > MAX_STAMP_BYTES) continue;
    const id = `s${await hashOf(bytes)}`;
    if (ids.has(id)) continue;
    ids.add(id);
    fresh.push({ id, name: String(stamp.name || "도장").slice(0, 80), bytes: bytes.slice(), added: Number(stamp.added) || Date.now() });
  }
  await run("stamps", "readwrite", (store) => {
    for (const entry of fresh) store.put(entry);
  });
  // 예전 주소에서 견본 도장을 지웠으면 새 주소에도 다시 넣지 않는다
  if (seeded) await run("meta", "readwrite", (store) => store.put(true, "stampsSeeded"));
  return fresh.filter((entry) => entry.name !== SAMPLE_NAME).length;
};

// ── 최근 파일 (파일 접근 API로 연 파일만: 다시 열 수 있는 것) ─────────

/** [{ id, name, handle, opened }] 최근 것부터 */
export const recentFiles = async () => {
  try {
    const list = await getAll("recent");
    return list.sort((x, y) => y.opened - x.opened);
  } catch {
    return [];
  }
};

export const getRecent = (id) => run("recent", "readonly", (store) => done(store.get(id)));

export const rememberRecent = async (handle) => {
  if (!handle) return;
  const list = await recentFiles();
  const same = [];
  for (const entry of list) {
    if (await entry.handle.isSameEntry(handle).catch(() => false)) same.push(entry);
  }
  const id = same[0]?.id || `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const rest = list.filter((entry) => !same.includes(entry));
  await run("recent", "readwrite", (store) => {
    for (const entry of same.slice(1)) store.delete(entry.id);
    store.put({ id, name: handle.name, handle, opened: Date.now() });
    for (const removed of rest.slice(MAX_RECENT - 1)) store.delete(removed.id);
  });
};

export const removeRecent = (id) => run("recent", "readwrite", (store) => store.delete(id)).catch(() => {});
export const clearRecent = () => run("recent", "readwrite", (store) => store.clear()).catch(() => {});

// ── 자동 보관 (고치던 문서. 탭이 버려지거나 브라우저가 멈춰도 다음에 되살린다. 이 브라우저 안에만 있고 서버로 가지 않는다) ──

/** { id, name, time, bytes } */
export const saveRecovery = async (entry) => {
  await run("recovery", "readwrite", (store) => done(store.put(entry)));
  // 합계 한도를 넘으면 오래된 보관부터 지운다
  // 보관 전체를 한꺼번에 메모리로 올리지 않도록 커서로 하나씩 읽어 id·시각·크기만 모은다
  const all = await run("recovery", "readonly", (store) => new Promise((resolve, reject) => {
    const found = [];
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve(found);
      const value = cursor.value;
      found.push({ id: value.id, time: value.time, size: value.bytes?.length || value.bytes?.byteLength || 0 });
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  })).catch(() => []);
  for (const id of recoveryToDrop(all, entry.id)) await removeRecovery(id);
};
export const removeRecovery = (id) => run("recovery", "readwrite", (store) => store.delete(id)).catch(() => {});
export const recoveries = async () => {
  try {
    return (await getAll("recovery")).sort((x, y) => y.time - x.time);
  } catch {
    return [];
  }
};
/** 자동 보관한 문서를 가진 문서 화면의 표시. 문서 화면이 사는 동안 이 이름의 자물쇠를 쥔다 (꺼지면 풀려, 남은 보관을 알아본다) */
export const recoveryLockName = (id) => `wepdf-doc-${id}`;
/** 아직 살아 있는 문서 화면의 보관 id 목록. 알 수 없으면 null */
export const liveRecoveryIds = async () => {
  try {
    const state = await navigator.locks.query();
    return new Set((state.held || []).map((lock) => lock.name).filter((name) => name?.startsWith("wepdf-doc-")).map((name) => name.slice("wepdf-doc-".length)));
  } catch {
    return null;
  }
};

// ── 설정 (localStorage. 데스크톱 settings.json의 keepEditable·showThumbnails) ──

const SETTING_PREFIX = "wenote-pdf-web:";
const SETTING_DEFAULTS = { keepEditable: true, showThumbnails: true };

export const getSetting = (key) => {
  try {
    const raw = localStorage.getItem(SETTING_PREFIX + key);
    return raw == null ? SETTING_DEFAULTS[key] : JSON.parse(raw);
  } catch {
    return SETTING_DEFAULTS[key];
  }
};

export const setSetting = (key, value) => {
  try {
    localStorage.setItem(SETTING_PREFIX + key, JSON.stringify(value));
  } catch {
    // 저장 못 해도 이번 창에서는 그대로 쓴다
  }
};
