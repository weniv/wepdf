// PDF를 열 때·저장할 때 알리는 말. 데스크톱 메인, 웹판(bridge.js), AI 연결이 같이 쓴다.
// (화면 desktop/renderer/App.jsx는 저장할 때 SIGNED와 같은 말을 띄운다)

/** 전자서명(값이 든 서명 칸, 문서 권한 DocMDP·UR3)이 있는 PDF */
const SIGNED = "이 PDF에는 전자서명이 있어요. 고쳐서 저장하면 서명이 무효가 돼요. 원본은 그대로 두고 다른 이름으로 저장해요.";
/** 편집 제한(소유자 암호)만 걸려 열 때 푼 PDF */
const UNLOCKED = "편집 제한(보안 설정)이 걸린 PDF라 풀어서 열었어요. 고칠 수 있고, 저장하면 보안 설정이 없는 PDF가 돼요 (처음 저장할 때는 다른 이름으로 저장을 물어요).";
/** 여는 암호가 걸린 PDF (화면이 암호를 묻는다) */
const LOCKED = "암호가 걸린 PDF예요. 암호를 넣으면 보고 고칠 수 있어요.";
/** AI 연결이 고친 결과에 붙이는 말 */
const AI_SIGNED = "참고: 원본에 전자서명이 있어요. 고친 새 파일에서는 서명이 무효가 돼요 (원본과 그 서명은 그대로예요).";
const AI_UNLOCKED = "참고: 원본에 편집 제한(보안 설정)이 걸려 있어 풀어서 고쳤어요. 새 파일에는 보안 설정이 없어요.";

/** 열 때 알릴 말 (편집 제한을 풀었고 서명도 있으면 둘 다) */
const openNotice = ({ encrypted = false, unlocked = false, signed = false } = {}) => {
  if (encrypted) return LOCKED;
  return [unlocked ? UNLOCKED : null, signed ? SIGNED : null].filter(Boolean).join(" ") || null;
};

module.exports = { SIGNED, UNLOCKED, LOCKED, AI_SIGNED, AI_UNLOCKED, openNotice };
