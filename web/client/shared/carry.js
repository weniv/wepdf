// 예전 주소(wenote-pdf.weniv.co.kr)의 브라우저 저장소에 남은 도장·설정을 새 주소로 한 번 옮긴다.
//
// 브라우저 저장소는 주소마다 따로다. 예전 주소는 새 주소로 넘기지만(301, web/docker-compose.yml) carry.html만은 남겨 두고,
// 새 주소가 처음 열릴 때 그 화면을 보이지 않는 iframe으로 띄워 postMessage로 받는다. 이 브라우저 안에서만 오가고 서버로 가지 않는다.
// 최근 파일은 옮기지 못한다: 파일 접근 핸들은 주소가 다르면 넘길 수 없다(브라우저가 막는다). 몇 개였는지만 받아 알린다.
// Safari(WebKit)는 틀 안의 저장소를 맨 위 주소마다 따로 둬서 예전 주소의 것이 빈 것으로 보인다. 그때는 옮기지 않고 그대로 연다
// (2026-12 통계에서 예전 주소의 PC Safari 사용자는 없었다).
export const FORMER_ORIGIN = "https://wenote-pdf.weniv.co.kr";
export const NEW_ORIGIN = "https://wepdf.weniv.co.kr";
export const CARRY_ASK = "wepdf:carry-ask";
export const CARRY_GIVE = "wepdf:carry-give";

/** 함께 옮기는 화면 설정 (shared/store.js, desktop/renderer/App.jsx가 쓰는 이름) */
const SETTING_KEYS = ["wenote-pdf-web:keepEditable", "wenote-pdf-web:showThumbnails", "wenote-pdf:styles", "wenote-pdf:page-numbers"];
const STATE_KEY = "wenote-pdf-web:carried";
const MAX_TRIES = 5;

export const readSettings = () => {
  const settings = {};
  for (const key of SETTING_KEYS) {
    const value = localStorage.getItem(key);
    if (value != null) settings[key] = value;
  }
  return settings;
};

/** 새 주소에서 이미 고른 설정은 두고, 없는 것만 채운다 */
export const fillSettings = (settings) => {
  for (const key of SETTING_KEYS) {
    const value = settings?.[key];
    if (typeof value !== "string" || value.length > 100000 || localStorage.getItem(key) != null) continue;
    try {
      JSON.parse(value);
      localStorage.setItem(key, value);
    } catch {
      // 읽을 수 없는 값은 버린다
    }
  }
};

const askFormer = (timeout) =>
  new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "예전 주소에서 도장 옮기기";
    const finish = (settle, value) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      frame.remove();
      settle(value);
    };
    const onMessage = (event) => {
      if (event.origin !== FORMER_ORIGIN || event.source !== frame.contentWindow || event.data?.type !== CARRY_GIVE) return;
      if (event.data.error) finish(reject, new Error(event.data.error));
      else finish(resolve, event.data);
    };
    const timer = setTimeout(() => finish(reject, new Error("예전 주소가 답하지 않아요.")), timeout);
    window.addEventListener("message", onMessage);
    frame.addEventListener("load", () => frame.contentWindow?.postMessage({ type: CARRY_ASK }, FORMER_ORIGIN));
    frame.src = `${FORMER_ORIGIN}/carry.html`;
    document.body.appendChild(frame);
  });

/**
 * 새 주소에서 한 번만 옮긴다. 실패하면 다음에 다시 해 보고, 몇 번 안 되면 그만둔다.
 * @param {(stamps: object[], seeded: boolean) => Promise<number>} putStamps 새로 넣은 도장 수를 돌려준다
 * @returns {Promise<{ stamps: number, recent: number } | null>} 옮긴 것 (이미 옮겼거나 옮길 곳이 아니면 null)
 */
export const carryFromFormer = async (putStamps, { timeout = 15000 } = {}) => {
  if (location.origin !== NEW_ORIGIN) return null;
  let tries = 0;
  try {
    const state = JSON.parse(localStorage.getItem(STATE_KEY) || "0");
    if (state === true || state >= MAX_TRIES) return null;
    tries = Number(state) || 0;
    localStorage.setItem(STATE_KEY, String(tries + 1));
  } catch {
    return null; // 저장소를 못 쓰면 옮겨 넣을 곳도 없다
  }
  const given = await askFormer(timeout);
  const stamps = await putStamps(Array.isArray(given.stamps) ? given.stamps : [], given.seeded === true);
  fillSettings(given.settings);
  localStorage.setItem(STATE_KEY, "true");
  return { stamps, recent: Number(given.recent) || 0 };
};
