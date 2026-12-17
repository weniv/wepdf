// 빌드한 화면과 실제 Electron 프로세스로 앱을 점검한다 (npm run smoke, 설치판은 npm run smoke -- --packaged).
// 임시 사용자 폴더에서 한글 PDF를 만들어 열고, 글 상자·도장을 넣어 저장한 뒤 다시 열어 되살아나는지 본다.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-smoke-"));
const packaged = process.argv.includes("--packaged");
const env = {
  ...process.env,
  WEPDF_SMOKE_ROOT: temp,
  WEPDF_SMOKE_APP: packaged ? path.join(root, "release/win-unpacked/resources/app.asar") : root,
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.WEPDF_DEV_URL;
const child = spawn(require("electron"), [path.join(root, "scripts/smoke.cjs")], { env, stdio: "inherit", windowsHide: true });
const result = await new Promise((resolve) => {
  child.on("error", (error) => {
    console.error(error);
    resolve(1);
  });
  child.on("exit", (code) => resolve(code ?? 1));
});
await new Promise((resolve) => setTimeout(resolve, 500));
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
process.exitCode = result;
