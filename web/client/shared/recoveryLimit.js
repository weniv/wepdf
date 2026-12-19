// 웹판 자동 보관의 합계 한도: 문서마다 100MB씩 14일 두면 브라우저 저장 공간이 차므로, 합계가 넘으면 오래된 것부터 지운다.
export const RECOVERY_TOTAL_LIMIT = 300 * 1024 * 1024;

/** 합계가 limit를 넘으면 지울 보관의 id 목록 (오래된 것부터, keepId는 방금 쓴 것이라 남긴다) */
export const recoveryToDrop = (entries, keepId, limit = RECOVERY_TOTAL_LIMIT) => {
  const sizeOf = (entry) => entry.size ?? (entry.bytes?.length || entry.bytes?.byteLength || 0);
  let total = entries.reduce((sum, entry) => sum + sizeOf(entry), 0);
  const drop = [];
  for (const entry of [...entries].sort((a, b) => a.time - b.time)) {
    if (total <= limit) break;
    if (entry.id === keepId) continue;
    drop.push(entry.id);
    total -= sizeOf(entry);
  }
  return drop;
};
