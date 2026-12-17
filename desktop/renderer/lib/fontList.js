// 글 상자 글꼴 목록. 키는 저장(desktop/pdf/fonts.cjs)과 같다. family는 컴퓨터에 깔린 글꼴과 섞이지 않도록 앱 전용 이름이다.
// variable: 가변 글꼴이라 굵기(weight)를 100 단위로 고를 수 있다. 아니면 보통·굵게만 있다.
// pdfName: 원래 글자 고치기에서 PDF 글꼴 이름(BaseFont)이 이 글꼴인지 알아보는 무늬
// 메뉴 차례: 본문 고딕 → 본문 명조 → 제목용 → 손글씨 → 코드
export const FONTS = {
  noto: { label: "본고딕", family: "WPDF Noto Sans KR", hasBold: true, variable: true, pdfName: /notosans(kr|cjk)|sourcehansans|본고딕/i },
  pretendard: { label: "프리텐다드", family: "WPDF Pretendard", hasBold: true, variable: true, pdfName: /pretendard/i },
  barun: { label: "나눔바른고딕", family: "WPDF NanumBarunGothic", hasBold: false, pdfName: /nanumbarungothic|나눔바른고딕/i },
  squareneo: { label: "나눔스퀘어 네오", family: "WPDF NanumSquareNeo", hasBold: true, pdfName: /nanumsquareneo|나눔스퀘어\s*네오/i },
  maru: { label: "마루 부리 (명조)", family: "WPDF MaruBuri", hasBold: true, pdfName: /maruburi|마루\s*부리/i },
  myeongjo: { label: "나눔명조", family: "WPDF NanumMyeongjo", hasBold: true, pdfName: /nanummyeongjo|나눔명조/i },
  paperlogy: { label: "페이퍼로지", family: "WPDF Paperlogy", hasBold: true, pdfName: /paperlogy|페이퍼로지/i },
  pen: { label: "나눔손글씨 펜", family: "WPDF NanumPen", hasBold: false, pdfName: /nanumpen|나눔손글씨\s*펜/i },
  d2coding: { label: "D2Coding (코드)", family: "WPDF D2Coding", hasBold: false, pdfName: /d2coding/i },
};
export const DEFAULT_FONT = "noto";

/** 가변 글꼴의 굵기 단계 */
export const WEIGHTS = [
  [100, "가장 가늘게"],
  [200, "아주 가늘게"],
  [300, "가늘게"],
  [400, "보통"],
  [500, "중간"],
  [600, "조금 굵게"],
  [700, "굵게"],
  [800, "아주 굵게"],
  [900, "가장 굵게"],
];

export const fontOf = (key) => FONTS[key] || FONTS[DEFAULT_FONT];

/**
 * PDF 글꼴 이름(BaseFont)에 맞는 글 상자 글꼴. 원래 글자 고치기에서 고른다.
 * @returns {{ key: string, exact: boolean }} exact가 false면 앱에 그 글꼴이 없어 비슷한 글꼴로 바꿔 쓴다
 */
export const fontForPdf = (baseFont = "", serif = false) => {
  // 'Noto-Sans-CJK-KR-Bold', 'Noto Sans KR'처럼 띄어쓰기·붙임표를 넣어 적는 프로그램이 있다
  const plain = String(baseFont || "").replace(/[\s_-]+/g, "");
  const found = plain && Object.entries(FONTS).find(([, font]) => font.pdfName.test(plain));
  if (found) return { key: found[0], exact: true };
  return { key: serif ? "maru" : DEFAULT_FONT, exact: false };
};

/** 화면·글자 재기에 쓰는 굵기. 가변 글꼴은 weight를, 아니면 굵게(bold)를 따른다 */
export const weightOf = (key, bold, weight) => {
  const font = fontOf(key);
  if (weight && font.variable) return Math.min(900, Math.max(100, Math.round(weight / 100) * 100));
  return bold && font.hasBold ? 700 : 400;
};

/** 글 상자가 굵게 보이는지 (굵게 단추를 켜 보일지) */
export const isBold = (item) => (item.weight && fontOf(item.font).variable ? item.weight >= 600 : !!item.bold);
