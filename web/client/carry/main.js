// 예전 주소에서만 쓰는 보이지 않는 화면: 이 주소의 도장·설정을 새 주소의 탭 틀에 건넨다 (shared/carry.js).
// 새 주소가 물을 때만, 새 주소에만 답한다. 지우지는 않는다.
import { CARRY_ASK, CARRY_GIVE, NEW_ORIGIN, readSettings } from "../shared/carry.js";
import { storedForCarry } from "../shared/store.js";

window.addEventListener("message", async (event) => {
  if (event.origin !== NEW_ORIGIN || event.source !== window.parent || event.data?.type !== CARRY_ASK) return;
  try {
    window.parent.postMessage({ type: CARRY_GIVE, settings: readSettings(), ...(await storedForCarry()) }, NEW_ORIGIN);
  } catch (error) {
    window.parent.postMessage({ type: CARRY_GIVE, error: String(error?.message || error) }, NEW_ORIGIN);
  }
});
