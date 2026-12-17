// 글 상자 줄 바꿈 규칙: 너비(pt) 안으로 띄어쓰기에서 먼저 나누고, 한 낱말이 너비보다 길면 글자 단위로 나눈다.
// 화면(textLayout.js, 캔버스로 잰다)과 AI 연결(mcp/textLayout.mjs·pdfTools.mjs, HarfBuzz로 잰다)이 같은 규칙을 써야
// 폭을 정한 글 상자가 어느 쪽에서 다시 배치해도 같은 줄로 나뉜다. 줄 끝 띄어쓰기는 뺀다.

/**
 * @param {string} text  Enter(\n)로 나뉜 글
 * @param {number} maxWidth  줄 너비 (pt)
 * @param {(line: string) => number} width  글줄 너비(pt)를 재는 함수
 * @returns {string[]} 줄
 */
export const wrapRows = (text, maxWidth, width) => {
  const out = [];
  for (const paragraph of String(text ?? "").split("\n")) {
    if (!paragraph) {
      out.push("");
      continue;
    }
    let line = "";
    // 한 낱말이 너비보다 길면 글자 단위로 끊는다
    const splitLong = () => {
      while (width(line.trimEnd()) > maxWidth && [...line].length > 1) {
        const chars = [...line];
        let cut = chars.length - 1;
        while (cut > 1 && width(chars.slice(0, cut).join("")) > maxWidth) cut -= 1;
        out.push(chars.slice(0, cut).join("").trimEnd());
        line = chars.slice(cut).join("");
      }
    };
    for (const word of paragraph.split(/(?<=\s)/)) {
      if (width(line + word) <= maxWidth || !line) line += word;
      else {
        out.push(line.trimEnd());
        line = word.trimStart();
      }
      splitLong();
    }
    out.push(line.trimEnd());
  }
  return out;
};
