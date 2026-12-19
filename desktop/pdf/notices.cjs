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

/** 깨진 PDF를 pdf-lib이 읽다 낸 영어 오류인가 (끝이 잘렸거나 쪽 목록이 없는 파일) */
const isParseError = (message) => /Failed to parse PDF|Invalid object ref|Unexpected end|Expected instance of|reading 'Pages'|Cannot read properties of undefined \(reading|PDFInvalidObject|No PDF header|Trailer|xref/i.test(String(message || ""));
/** 저장·인쇄에서 난 오류 글을 쉬운 말로: 깨진 PDF 오류는 해요체 문구로, 한글이 든 글은 그대로, 영어뿐인 글은 고정 문구로 */
const PARSE_ERROR = "이 PDF가 일부 깨져 있어서 저장할 수 없어요. 다른 PDF 프로그램에서 열어 '다른 이름으로 저장'한 파일로 다시 시도해 주세요.";
const friendlyError = (message, fallback = "알 수 없는 문제가 생겼어요.") => {
  const text = String(message || "");
  if (isParseError(text)) return PARSE_ERROR;
  return /[가-힣]/.test(text) ? text : fallback;
};

module.exports = { isParseError, friendlyError, PARSE_ERROR, SIGNED, UNLOCKED, LOCKED, AI_SIGNED, AI_UNLOCKED, openNotice };
