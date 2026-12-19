// 열린 뒤 다른 프로그램이 고친 파일을 조용히 덮어쓰지 않는다.
// 열 때 읽은 바이트의 해시(hash)도 함께 적어 두면, 동기화·백신이 고친 시각만 건드린 파일은 바뀐 것으로 보지 않는다.
export const fileRevision = (file, hash = null) => file ? { size: file.size, lastModified: file.lastModified, hash } : null;

/** 바이트의 SHA-256 (16진 글자). 만들 수 없는 환경이면 null */
export const hashBytes = async (bytes) => {
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
};

export const assertFileUnchanged = async (handle, expected) => {
  if (!expected) return;
  let current;
  try {
    current = await handle.getFile();
  } catch (error) {
    if (error?.name !== "NotFoundError") throw error;
    throw new Error("열었던 파일이 없어졌어요. 다른 이름으로 저장해 주세요.");
  }
  if (current.size !== expected.size || current.lastModified !== expected.lastModified) {
    // 시각·크기가 달라도 내용이 열 때와 같으면 바뀐 것이 아니다
    if (expected.hash && (await hashBytes(new Uint8Array(await current.arrayBuffer()))) === expected.hash) return;
    const error = new Error("다른 프로그램에서 이 파일을 고쳤어요. 다른 이름으로 저장하면 두 내용을 모두 남길 수 있어요.");
    error.name = "FileChangedError";
    throw error;
  }
};
