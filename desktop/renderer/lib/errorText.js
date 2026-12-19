// 화면에 보이는 오류 글을 쉬운 말로 (desktop/pdf/notices.cjs friendlyError와 같은 뜻: 영어 오류를 그대로 보여 주지 않는다)

/** 깨진 PDF를 읽다 난 영어 오류인가 (notices.cjs isParseError + pdf.js가 여는 데서 내는 오류) */
export const isBrokenPdfError = (error) =>
  /Failed to parse PDF|Invalid object ref|Unexpected end|Expected instance of|reading 'Pages'|Cannot read properties of undefined \(reading|PDFInvalidObject|No PDF header|Trailer|xref|Invalid PDF structure|InvalidPDFException|Missing PDF|bad XRef/i.test(
    `${error?.name || ""} ${error?.message || String(error || "")}`
  );

export const OPEN_BROKEN = "이 PDF가 일부 깨져 있어 열 수 없어요.";
export const ACTION_BROKEN = "이 PDF가 일부 깨져 있어요. 다른 PDF 프로그램에서 '다른 이름으로 저장'한 파일로 다시 시도해 주세요.";

/**
 * 오류 뒤에 붙일 쉬운 설명. 깨진 PDF 오류는 해요체 문구로, 한글이 든 글은 그대로, 영어뿐인 글은 빈 글로 한다.
 * @param {unknown} error
 * @param {string} [broken]  깨진 PDF일 때 보일 문구
 */
export const errorDetail = (error, broken = ACTION_BROKEN) => {
  if (isBrokenPdfError(error)) return broken;
  const message = String(error?.message || "");
  return /[가-힣]/.test(message) ? message : "";
};
