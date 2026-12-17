// 설치 파일에 들어가는 파일만으로 메인·AI 연결이 도는지: 부르는 파일이 모두 electron-builder.yml의 files에 있는지 본다.
// 개발 폴더에는 모든 파일이 있어 빠짐이 드러나지 않는다 (0.8.0~0.9.1: imagePage.js·tools.js·chartMath.js가 빠져 AI 연결의 PDF 도구가 모두 실패했다).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

/** electron-builder.yml의 files 목록 (빼는 것 말고) */
const packed = () => {
  const lines = fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8").split(/\r?\n/);
  const list = [];
  for (const line of lines.slice(lines.indexOf("files:") + 1)) {
    if (/^\S/.test(line) && !line.startsWith("#")) break;
    const item = /^\s+- ([^"!].*)$/.exec(line);
    if (item) list.push(item[1]);
  }
  return list;
};

test("메인·AI 연결이 부르는 파일이 모두 설치 파일에 들어간다", () => {
  const list = packed();
  const isPacked = (file) => list.some((item) => (item.endsWith("/**") ? file.startsWith(item.slice(0, -2)) : file === item));
  const seen = new Set();
  const missing = [];
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!isPacked(file)) missing.push(file);
    if (!/\.[cm]?js$/.test(file)) return;
    const code = fs.readFileSync(path.join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const [, name] of code.matchAll(/(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) {
      const target = path.posix.join(path.posix.dirname(file), name);
      if (fs.existsSync(path.join(root, target))) visit(target);
    }
  };
  for (const folder of ["desktop/main", "desktop/mcp", "desktop/pdf"]) {
    for (const name of fs.readdirSync(path.join(root, folder))) if (/\.[cm]?js$/.test(name)) visit(`${folder}/${name}`);
  }
  assert.ok(seen.has("desktop/renderer/lib/imagePage.js"));
  assert.deepEqual(missing, []);
});
