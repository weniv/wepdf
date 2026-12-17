// pdf.js가 쓰는 글자 지도(cmaps, 한글·한자 PDF), 표준 글꼴, 그림 풀기(wasm), 색 정보(iccs)를 화면 폴더(public/pdfjs)에 복사한다.
// 인터넷 없이 열리게 앱에 넣는다. npm run dev·build 전에 저절로 돈다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const from = path.join(root, "node_modules/pdfjs-dist");
const to = path.join(root, "desktop/renderer/public/pdfjs");
/** fs.cpSync는 Windows의 Node 22에서 경로에 한글이 있으면 프로세스가 꺼져서(Segmentation fault) 파일마다 복사한다 */
const copyDir = (source, target) => {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (entry.isDirectory()) copyDir(path.join(source, entry.name), path.join(target, entry.name));
    else fs.copyFileSync(path.join(source, entry.name), path.join(target, entry.name));
  }
};
fs.rmSync(to, { recursive: true, force: true });
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  if (fs.existsSync(path.join(from, dir))) copyDir(path.join(from, dir), path.join(to, dir));
}
console.log(`pdf.js 자료: ${path.relative(root, to)}`);
