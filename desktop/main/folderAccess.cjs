// AI가 "이 폴더를 보게 해 달라"고 부탁할 때(MCP 도구 request_folder_access → AI 통로) 앱이 하는 일.
// 사용자에게 묻고, 허락했을 때만 AI가 볼 PDF 폴더(settings.json의 aiFolders)에 더한다. 사용자 허락 없이는 절대 더하지 않는다.
// Electron 없이 시험할 수 있게 묻는 창(ask)과 설정 읽기·쓰기를 밖에서 받는다.
const fs = require("node:fs");
const path = require("node:path");

const caseless = process.platform === "win32" || process.platform === "darwin";
const comparable = (filePath) => (caseless ? path.resolve(filePath).toLowerCase() : path.resolve(filePath));
const isSameOrInside = (filePath, dir) => {
  const relative = path.relative(comparable(dir), comparable(filePath));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};
/** 등록된 폴더의 실제 경로 (Windows 짧은 이름 RUNNER~1·연결 폴더(junction)·Mac /var → /private/var). 없으면 적힌 그대로 */
const realFolder = (dir) => {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return dir;
  }
};
/** 부탁한 폴더(실제 경로)가 등록된 폴더 가운데 하나와 같거나 그 안인지. 등록된 폴더도 실제 경로로 바꿔 견준다 */
const isRegistered = (folder, dirs) => dirs.some((dir) => isSameOrInside(folder, dir) || isSameOrInside(folder, realFolder(dir)));

/** 보이지 않는 글자·줄바꿈을 걷어 낸 짧은 까닭 (묻는 창에 그대로 보인다) */
const cleanReason = (reason) =>
  typeof reason === "string" ? reason.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]+/g, " ").trim().slice(0, 300) : "";

/** 경로 → 더할 폴더. 파일이면 그 파일이 든 폴더, 아직 없는 .pdf 경로면 그 위 폴더 */
const folderOf = (input) => {
  if (typeof input !== "string" || !input.trim()) throw Object.assign(new Error("경로(path)를 주세요."), { code: "INPUT" });
  const raw = input.trim();
  if (!path.isAbsolute(raw)) throw Object.assign(new Error(`절대 경로를 주세요: ${raw}`), { code: "INPUT" });
  let target = path.resolve(raw);
  let stat = null;
  try {
    stat = fs.statSync(target);
  } catch {
    // 아직 없는 파일
  }
  if (!stat || stat.isFile()) target = path.dirname(target);
  try {
    target = fs.realpathSync.native(target);
  } catch {
    throw Object.assign(new Error(`폴더가 없어요: ${target}`), { code: "NOT_FOUND" });
  }
  if (!fs.statSync(target).isDirectory()) throw Object.assign(new Error(`폴더가 아니에요: ${target}`), { code: "NOT_FOUND" });
  return target;
};

/**
 * @param {{ getFolders: () => string[], setFolders: (folders: string[]) => void, ask: (folder: string, reason: string) => Promise<boolean> }} options
 */
const createFolderAccess = ({ getFolders, setFolders, ask }) => {
  // 같은 폴더를 다시 부탁하면(AI가 기다리다 다시 부른 경우) 묻는 창을 또 띄우지 않고 앞의 답을 기다린다
  const pending = new Map();

  /** @returns {Promise<{ folder: string, granted: boolean, already?: boolean }>} */
  const request = async ({ path: input, reason } = {}) => {
    const folder = folderOf(input);
    const current = (getFolders() || []).filter((dir) => typeof dir === "string");
    if (isRegistered(folder, current)) return { folder, granted: true, already: true };
    const key = comparable(folder);
    if (!pending.has(key)) {
      const asking = (async () => {
        try {
          const granted = (await ask(folder, cleanReason(reason))) === true;
          if (granted) {
            const latest = (getFolders() || []).filter((dir) => typeof dir === "string");
            if (!isRegistered(folder, latest)) setFolders([...latest, folder]);
          }
          return { folder, granted };
        } finally {
          pending.delete(key);
        }
      })();
      pending.set(key, asking);
    }
    return pending.get(key);
  };

  return { request, isPending: (folder) => pending.has(comparable(folder)) };
};

/** 드라이브 전체이거나, 사용자 폴더(home)이거나 그 윗 폴더(C:\Users 등)인지. 허락 창에서 넓다고 경고한다 */
const isWideFolder = (folder, home) => path.parse(path.resolve(folder)).root === path.resolve(folder) || isSameOrInside(home, folder);

module.exports = { cleanReason, createFolderAccess, folderOf, isWideFolder };
