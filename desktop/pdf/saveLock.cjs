// 저장할 때 걸 암호를 정한다. 데스크톱 메인(main.cjs doc:save)과 웹판(web/client/doc/bridge.js)이 같이 쓴다.
//
// 여는 암호로 열었거나 '암호 걸어 저장'한 탭(lockPassword)은 저장·다른 이름으로 저장·고른 쪽만 따로 저장 모두
// 같은 암호로 다시 잠근다 (모르게 풀린 파일이 생기지 않게). '암호 빼고 저장'(plain)만 그 한 파일을 암호 없이 쓰고,
// 탭의 lockPassword는 그대로 둔다.

/**
 * @param {object} options
 * @param {string|null} [options.password] '암호 걸어 저장'에서 새로 넣은 암호
 * @param {string|null} [options.lockPassword] 그 탭이 다시 걸 암호
 * @param {boolean} [options.plain] '암호 빼고 저장'
 * @returns {string|null} 걸 암호 (없으면 null)
 */
const lockFor = ({ password = null, lockPassword = null, plain = false } = {}) => {
  if (plain) return null;
  if (typeof password === "string" && password) return password;
  return typeof lockPassword === "string" && lockPassword ? lockPassword : null;
};

/** '암호 빼고 저장' 창의 기본 이름 (.pdf 없이): '원래이름 (암호 없음)' */
const plainCopyName = (name) => `${String(name || "").replace(/\.pdf$/i, "").trim() || "문서"} (암호 없음)`;

/** '암호 빼고 저장'을 고를 수 없을 때 알리는 말 */
const NOT_LOCKED = "이 탭에는 다시 걸 암호가 없어요. 그냥 저장하면 암호 없이 저장돼요.";
/** '암호 빼고 저장'으로 원래 파일(그 탭이 저장하는 파일)을 고르면 */
const SAME_FILE = "원래 파일은 암호를 뺀 채로 덮어쓰지 않아요. 다른 이름을 골라 주세요.";

module.exports = { lockFor, plainCopyName, NOT_LOCKED, SAME_FILE };
