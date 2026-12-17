// 앱에 든 글꼴을 화면에 올린다. 글 상자는 PDF에 넣는 것과 같은 TTF 파일로 그려야 저장한 모양과 같다.
// 글 상자 글꼴은 저장(desktop/pdf/fonts.cjs)이 쓰는 desktop/fonts를 그대로 읽는다 (app-fonts/: 메인의 앱 주소 처리와 vite.config.js).
import pretendardUrl from "../../../node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2?url";
import { FONTS } from "./fontList.js";

const fontFile = (name) => `app-fonts/${name}`;
const faces = [
  // 화면 글꼴 (단추·메뉴)
  ["Pretendard", pretendardUrl, "45 920", "woff2-variations"],
  [FONTS.noto.family, fontFile("NotoSansKR-VF.ttf"), "100 900", "truetype"],
  [FONTS.maru.family, fontFile("MaruBuri-Regular.ttf"), "400", "truetype"],
  [FONTS.maru.family, fontFile("MaruBuri-Bold.ttf"), "700", "truetype"],
  [FONTS.barun.family, fontFile("NanumBarunGothic.ttf"), "400", "truetype"],
  [FONTS.pretendard.family, fontFile("PretendardVariable.ttf"), "45 920", "truetype"],
  [FONTS.squareneo.family, fontFile("NanumSquareNeo-bRg.ttf"), "400", "truetype"],
  [FONTS.squareneo.family, fontFile("NanumSquareNeo-cBd.ttf"), "700", "truetype"],
  [FONTS.myeongjo.family, fontFile("NanumMyeongjo-Regular.ttf"), "400", "truetype"],
  [FONTS.myeongjo.family, fontFile("NanumMyeongjo-Bold.ttf"), "700", "truetype"],
  [FONTS.paperlogy.family, fontFile("Paperlogy-4Regular.ttf"), "400", "truetype"],
  [FONTS.paperlogy.family, fontFile("Paperlogy-7Bold.ttf"), "700", "truetype"],
  [FONTS.pen.family, fontFile("NanumPenScript-Regular.ttf"), "400", "truetype"],
  [FONTS.d2coding.family, fontFile("D2Coding-Regular.ttf"), "400", "truetype"],
];

/** @font-face를 넣고 글 상자 글꼴을 모두 읽어 둔다 (글자 너비를 재기 전에 글꼴이 있어야 한다) */
export const installFonts = async () => {
  const style = document.createElement("style");
  style.textContent = faces
    .map(([family, url, weight, format]) =>
      `@font-face{font-family:"${family}";font-weight:${weight};font-style:normal;font-display:block;src:url("${new URL(url, window.location.href).href}") format("${format}")}`
    )
    .join("\n");
  document.head.appendChild(style);
  const loads = [];
  for (const font of Object.values(FONTS)) {
    loads.push(document.fonts.load(`400 16px "${font.family}"`, "가A"));
    if (font.hasBold) loads.push(document.fonts.load(`700 16px "${font.family}"`, "가A"));
  }
  loads.push(document.fonts.load('400 16px "Pretendard"', "가A"));
  await Promise.allSettled(loads);
};
