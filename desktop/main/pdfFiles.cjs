// PDF·그림 파일 읽고 쓰기 (메인 프로세스)
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const security = require("../pdf/decrypt.cjs");
const { friendlyError } = require("../pdf/notices.cjs");
const { inspectPdf, isEncrypted, looksLikePdf } = require("../pdf/openPdf.cjs");

const PDF_EXTENSIONS = [".pdf"];
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"];
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

const hashOf = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

const extOf = (filePath) => path.extname(filePath).toLowerCase();
const isPdfPath = (filePath) => PDF_EXTENSIONS.includes(extOf(filePath));
const isImagePath = (filePath) => IMAGE_EXTENSIONS.includes(extOf(filePath));

/**
 * PDF 파일을 읽는다. wepdf가 저장한 파일이면 덧붙인 것을 되살린다.
 * @returns {Promise<{ bytes: Uint8Array, restored: null | { pages, images }, encrypted: boolean, unlocked: boolean, signed: boolean }>}
 */
const readPdf = async (filePath) => {
  // 읽기 직전에 모습을 적고, 읽은 바이트의 해시도 함께 돌려준다 (저장할 때 시각만 달라진 것인지 가려 낸다)
  const stamp = diskStamp(filePath);
  const raw = await fs.promises.readFile(filePath);
  const result = await readPdfBytes(raw);
  result.diskStamp = stamp;
  result.diskHash = hashOf(raw);
  return result;
};

/**
 * 읽어 온 PDF 바이트를 살핀다 (readPdf와 같은 결과). AI 연결(desktop/mcp)도 쓴다. 웹판은 같은 일을 브라우저에서 한다.
 * 암호(보안 설정)가 걸린 PDF는 여는 암호가 없으면(편집 제한만 걸린 PDF) 또는 password가 맞으면 풀어서 돌려준다 (unlocked).
 * 여는 암호가 필요한데 없거나 틀리면 encrypted: true로 원래 바이트를 돌려준다 (화면이 암호를 묻는다).
 * signed: 전자서명이 있다 (고쳐서 저장하면 서명이 무효가 된다)
 * @param {Uint8Array} input
 * @param {{ password?: string }} [options]
 */
const readPdfBytes = async (input, { password = "" } = {}) => {
  // Buffer도 보통 Uint8Array로 (pdf.js는 Buffer를 받지 않는다)
  const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return inspectPdf(bytes, { security, password });
};

const readImage = async (filePath) => {
  const stat = await fs.promises.stat(filePath);
  if (stat.size > MAX_IMAGE_BYTES) throw new Error("50MB보다 큰 그림은 넣을 수 없어요.");
  return { name: path.basename(filePath), bytes: await fs.promises.readFile(filePath) };
};

// Windows는 다른 프로그램이 대상 파일을 잠깐 읽는 중이면 바꿔치기를 EPERM·EBUSY로 거절한다. 짧게 다시 해 본다.
const renameWithRetry = async (from, to) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.promises.rename(from, to);
    } catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 8) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.min(10 * 2 ** attempt, 100)));
    }
  }
};

// rclone(WinFsp)으로 붙인 드라이브(위니브 드라이브 W: 등)는 있는 파일 위로의 rename을 Windows에는
// 성공이라 알리고 속으로는 실패해, 몇 초 뒤 옛 내용이 서버에 올라가 저장이 되돌아간다(2026-11-23 W:의 계약서, wedocs에서 겪음).
// 그래서 NTFS·ReFS 로컬 디스크가 아닌 곳에서는 원본을 옆 이름으로 비킨 뒤 빈 자리로 rename한다.
const LOCAL_ATOMIC_FORMATS = new Set(["NTFS", "REFS"]);
const replaceModes = new Map();
const replaceModeOf = (target) => {
  const forced = process.env.WEPDF_REPLACE_MODE;
  if (forced === "swap" || forced === "rename") return Promise.resolve(forced);
  if (process.platform !== "win32") return Promise.resolve("rename");
  const root = path.parse(path.resolve(target)).root;
  // UNC 경로(\\server\share\)는 드라이브 정보를 묻지 않고 안전한 쪽을 쓴다
  if (!/^[a-z]:\\$/i.test(root)) return Promise.resolve("swap");
  const key = root.toUpperCase();
  if (!replaceModes.has(key)) {
    replaceModes.set(
      key,
      new Promise((resolve) => {
        const script = `$d=[IO.DriveInfo]::new('${key}'); [string]$d.DriveType + '|' + $d.DriveFormat`;
        execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 5000, windowsHide: true }, (error, stdout) => {
          const [type, format] = String(stdout || "").trim().split("|");
          resolve(!error && type === "Fixed" && LOCAL_ATOMIC_FORMATS.has(String(format).toUpperCase()) ? "rename" : "swap");
        });
      })
    );
  }
  return replaceModes.get(key);
};

/** 원본을 옆으로 비키고 빈 자리로 바꿔 넣는다. 둘째 rename이 실패하면 비킨 원본을 되돌린다 */
const swapReplacing = async (from, to) => {
  const aside = path.join(path.dirname(to), `.${path.basename(to)}.${crypto.randomBytes(4).toString("hex")}.old`);
  let moved = false;
  try {
    await renameWithRetry(to, aside);
    moved = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  try {
    await renameWithRetry(from, to);
  } catch (error) {
    if (moved) await renameWithRetry(aside, to).catch(() => {});
    throw error;
  }
  if (moved) await fs.promises.rm(aside, { force: true }).catch(() => {});
};

/**
 * 같은 폴더에 임시 파일로 다 쓴 뒤 바꿔 넣는다. 쓰다가 멈춰도 원래 파일이 망가지지 않는다.
 * 다른 프로그램이 파일을 열어 잠가 두었으면 바꿔 넣기가 안 되므로 그 자리에 바로 쓴다.
 * 로컬 NTFS가 아닌 드라이브(rclone W: 등)는 원본을 비킨 뒤 바꿔 넣는다(swap).
 */
const writeFileSafely = async (target, bytes) => {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(4).toString("hex")}.tmp`);
  try {
    try {
      await fs.promises.writeFile(temp, bytes);
    } catch (error) {
      // 파일은 고칠 수 있지만 새 파일은 만들 수 없는 폴더(일부 공유 폴더)면 그 자리에 바로 쓴다
      if (!["EPERM", "EACCES"].includes(error.code)) throw error;
      await fs.promises.writeFile(target, bytes);
      return;
    }
    try {
      if ((await replaceModeOf(target)) === "swap") await swapReplacing(temp, target);
      else await renameWithRetry(temp, target);
    } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY", "EXDEV"].includes(error.code)) throw error;
      await fs.promises.writeFile(target, bytes);
    }
  } finally {
    await fs.promises.rm(temp, { force: true }).catch(() => {});
  }
};

/** 파일의 지금 모습(고친 시각·크기). 열 때와 저장할 때 견줘, 열어 둔 사이 다른 프로그램이 바꿨는지 본다. 파일이 없으면 null */
const diskStamp = (filePath) => {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? { mtimeMs: Math.round(stat.mtimeMs), size: stat.size } : null;
  } catch {
    return null;
  }
};

/** 열 때 적어 둔 모습(before)과 지금(now)이 다른가. 어느 쪽이든 모르면(파일이 없어졌거나 적어 두지 못함) 바뀌지 않은 것으로 본다 */
const stampChanged = (before, now) => !!before && !!now && (before.mtimeMs !== now.mtimeMs || before.size !== now.size);

/**
 * 열 때와 달라졌는지 최종으로 가린다. 고친 시각·크기가 달라도 열 때 읽은 내용과 지금 파일의 내용이 같으면
 * (동기화·백신이 시각만 건드린 경우) 바뀐 것이 아니다. 해시를 모르면 시각·크기만으로 판단한다.
 */
const changedOnDisk = async (before, beforeHash, filePath) => {
  const now = diskStamp(filePath);
  if (!stampChanged(before, now)) return false;
  if (!beforeHash) return true;
  try {
    return hashOf(await fs.promises.readFile(filePath)) !== beforeHash;
  } catch {
    return false;
  }
};

/** 저장하지 못한 까닭을 쉬운 말로 */
const describeSaveError = (error) => {
  if (error?.name === "EncryptedPDFError" || /encrypt/i.test(error?.message || "")) {
    return "암호(보안 설정)가 걸린 PDF는 저장할 수 없어요. 보안을 푼 PDF로 다시 열어 주세요.";
  }
  if (["EPERM", "EACCES", "EBUSY"].includes(error?.code)) {
    return "다른 프로그램이 이 파일을 쓰고 있거나 쓸 수 없는 곳이에요. PDF를 열어 둔 프로그램을 닫거나 다른 이름으로 저장해 주세요.";
  }
  if (error?.code === "ENOSPC") return "디스크에 남은 자리가 없어요.";
  return friendlyError(error?.message || String(error), "저장하지 못했어요. 다른 이름으로 저장해 보세요.");
};

module.exports = { hashOf, IMAGE_EXTENSIONS, PDF_EXTENSIONS, changedOnDisk, describeSaveError, diskStamp, stampChanged, isEncrypted, isImagePath, isPdfPath, looksLikePdf, readImage, readPdf, readPdfBytes, writeFileSafely };
