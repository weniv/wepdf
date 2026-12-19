import assert from "node:assert/strict";
import test from "node:test";
import { fileRevision, hashBytes } from "../web/client/shared/fileSafety.js";
import { writeHandle } from "../web/client/shared/files.js";

const makeHandle = () => {
  const state = { file: { size: 3, lastModified: 10 }, writes: 0, closed: false, aborted: false, fail: false };
  const handle = {
    getFile: async () => ({ ...state.file }),
    createWritable: async () => ({
      write: async (bytes) => {
        state.writes += 1;
        if (state.fail) throw new Error("disk full");
        state.file = { size: bytes.byteLength ?? bytes.length, lastModified: state.file.lastModified + 1 };
      },
      close: async () => { state.closed = true; },
      abort: async () => { state.aborted = true; },
    }),
  };
  return { state, handle };
};
test("external edits are rejected before opening a write stream", async () => {
  const { state, handle } = makeHandle();
  const expected = fileRevision(await handle.getFile());
  state.file.lastModified += 1;
  await assert.rejects(writeHandle(handle, new Uint8Array([1]), expected), { name: "FileChangedError" });
  assert.equal(state.writes, 0);
});
test("a changed size blocks overwrite even with the same timestamp", async () => {
  const { state, handle } = makeHandle();
  const expected = fileRevision(state.file);
  state.file.size += 1;
  await assert.rejects(writeHandle(handle, new Uint8Array([1]), expected), { name: "FileChangedError" });
  assert.equal(state.writes, 0);
});
test("successful writes return the revision for the next save", async () => {
  const { state, handle } = makeHandle();
  let expected = fileRevision(state.file);
  expected = await writeHandle(handle, new Uint8Array([1, 2]), expected);
  assert.equal(expected.size, state.file.size);
  assert.equal(expected.lastModified, state.file.lastModified);
  assert.equal(typeof expected.hash, "string", "쓴 내용의 해시를 다음 저장 확인에 쓴다");
  await writeHandle(handle, new Uint8Array([3]), expected);
  assert.equal(state.writes, 2);
  assert.equal(state.closed, true);
});
test("a write failure aborts the stream", async () => {
  const { state, handle } = makeHandle();
  state.fail = true;
  await assert.rejects(writeHandle(handle, new Uint8Array([1]), fileRevision(state.file)), /disk full/);
  assert.equal(state.aborted, true);
  assert.equal(state.closed, false);
});
test("an explicitly chosen destination does not need an opening revision", async () => {
  const { state, handle } = makeHandle();
  await writeHandle(handle, new Uint8Array([1]));
  assert.equal(state.writes, 1);
});
test("deleted originals remain unsaved", async () => {
  const { state, handle } = makeHandle();
  const expected = fileRevision(state.file);
  handle.getFile = async () => { throw Object.assign(new Error("gone"), { name: "NotFoundError" }); };
  await assert.rejects(writeHandle(handle, new Uint8Array([1]), expected), /다른 이름/);
  assert.equal(state.writes, 0);
});

test("고친 시각만 달라지고 내용이 같으면 저장을 막지 않는다 (동기화·백신), 내용이 달라지면 막는다", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const state = { file: { size: 3, lastModified: 10, bytes }, writes: 0 };
  const handle = {
    getFile: async () => ({ size: state.file.size, lastModified: state.file.lastModified, arrayBuffer: async () => state.file.bytes.slice().buffer }),
    createWritable: async () => ({ write: async () => { state.writes += 1; }, close: async () => {}, abort: async () => {} }),
  };
  const expected = fileRevision(await handle.getFile(), await hashBytes(bytes));
  state.file.lastModified += 1000;
  await writeHandle(handle, new Uint8Array([9]), expected);
  assert.equal(state.writes, 1);
  state.file = { size: 3, lastModified: 5000, bytes: new Uint8Array([7, 7, 7]) };
  await assert.rejects(writeHandle(handle, new Uint8Array([9]), expected), { name: "FileChangedError" });
  assert.equal(state.writes, 1);
});

// ── 되살린 문서를 저장·버릴 때 옛 자동 보관도 지운다 (화면 코드는 브라우저가 필요해 글로 확인) ──
import fs from "node:fs";
test("되살린 문서: 보관을 비우는 길(autosave(null)·보관 안 함)과 탭 닫기가 옛 보관(recoveredFrom)도 지운다", () => {
  const bridge = fs.readFileSync(new URL("../web/client/doc/bridge.js", import.meta.url), "utf8");
  const block = bridge.slice(bridge.indexOf("autosave: async (request)"), bridge.indexOf("loadFailed:"));
  const clear = block.slice(0, block.indexOf("if (doc.noRecovery"));
  assert.match(clear, /dropRecoveredFrom\(\)/, "autosave(null)");
  assert.match(block.slice(block.indexOf("if (doc.noRecovery"), block.indexOf("const ids")), /dropRecoveredFrom\(\)/, "보관 안 함");
  assert.match(bridge, /recoveredFrom: \(\) => doc\.recoveredFrom/);
  const host = fs.readFileSync(new URL("../web/client/host/main.js", import.meta.url), "utf8");
  const destroy = host.slice(host.indexOf("const destroyTab"), host.indexOf("tabs = tabs.filter", host.indexOf("const destroyTab")));
  assert.match(destroy, /recoveredFrom\?\.\(\)/);
});

import { recoveryToDrop } from "../web/client/shared/recoveryLimit.js";
test("자동 보관 합계가 한도를 넘으면 방금 쓴 것을 남기고 오래된 것부터 지운다", () => {
  const mb = (n) => new Uint8Array(n * 1024 * 1024);
  const entries = [
    { id: "old", time: 1, bytes: mb(100) },
    { id: "mid", time: 2, bytes: mb(100) },
    { id: "new", time: 3, bytes: mb(100) },
    { id: "now", time: 4, bytes: mb(100) },
  ];
  assert.deepEqual(recoveryToDrop(entries, "now"), ["old"]);
  assert.deepEqual(recoveryToDrop(entries.slice(0, 3), "new"), []);
  // 크기만 든 목록(bytes 없이)도 같게 센다
  assert.deepEqual(recoveryToDrop(entries.map(({ id, time, bytes }) => ({ id, time, size: bytes.length })), "now"), ["old"]);
  // 방금 쓴 것이 가장 오래돼 보여도 남긴다
  assert.deepEqual(recoveryToDrop([{ id: "k", time: 0, bytes: mb(200) }, { id: "b", time: 5, bytes: mb(200) }], "k"), ["b"]);
});

test("3차: 자동 보관 쓰기가 실패해도 마지막으로 성공한 옛 보관은 지우지 않는다", () => {
  const bridge = fs.readFileSync(new URL("../web/client/doc/bridge.js", import.meta.url), "utf8");
  const catchBlock = bridge.slice(bridge.indexOf("await saveRecovery("), bridge.indexOf("dropRecoveredFrom();", bridge.indexOf("await saveRecovery(")));
  assert.doesNotMatch(catchBlock, /removeRecovery/);
});
