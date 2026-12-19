// 열어 둔 사이 다른 프로그램이 파일을 바꿨는지 알아보는 도구 (desktop/main/pdfFiles.cjs)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { diskStamp, stampChanged } = require("../desktop/main/pdfFiles.cjs");

test("파일이 그대로면 바뀌지 않은 것, 내용이나 시각이 달라지면 바뀐 것", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-stamp-"));
  try {
    const file = path.join(dir, "a.pdf");
    fs.writeFileSync(file, "one");
    const before = diskStamp(file);
    assert.equal(stampChanged(before, diskStamp(file)), false);
    fs.writeFileSync(file, "three");
    assert.equal(stampChanged(before, diskStamp(file)), true);
    // 크기가 같아도 고친 시각이 다르면 바뀐 것
    const same = diskStamp(file);
    fs.utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    assert.equal(stampChanged(same, diskStamp(file)), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("파일이 없어졌거나 적어 두지 못했으면 바뀐 것으로 보지 않는다", () => {
  assert.equal(diskStamp(path.join(os.tmpdir(), "wepdf-없는-파일.pdf")), null);
  assert.equal(stampChanged(null, { mtimeMs: 1, size: 1 }), false);
  assert.equal(stampChanged({ mtimeMs: 1, size: 1 }, null), false);
});

// ── 깨진 PDF를 저장할 때 오류는 쉬운 말로 ──
import { makePdf, buildPdf } from "./helpers.mjs";
const { describeSaveError } = require("../desktop/main/pdfFiles.cjs");
const notices = require("../desktop/pdf/notices.cjs");

test("끝이 잘린 PDF를 저장하다 난 영어 오류는 해요체 안내로 바뀐다", async () => {
  const whole = await makePdf({ sizes: [[300, 300], [300, 300]] });
  const cut = whole.slice(0, Math.floor(whole.length * 0.5));
  let caught = null;
  try {
    await buildPdf({ sources: new Map([["a", cut]]), primary: "a", pages: [{ src: "a", index: 0, rotate: 0, view: [0, 0, 300, 300] }] });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, "잘린 PDF는 저장에서 오류가 나야 한다");
  assert.equal(describeSaveError(caught), notices.PARSE_ERROR);
  assert.match(describeSaveError(new Error("something English only")), /[가-힣]/);
  assert.equal(describeSaveError(Object.assign(new Error("x"), { code: "ENOSPC" })), "디스크에 남은 자리가 없어요.");
});

test("메뉴의 가리기 이름이 실제 동작(글자를 지운다)과 어긋나는 '흰 상자' 표기를 쓰지 않는다 (데스크톱·웹 메뉴)", () => {
  for (const file of ["../desktop/main/menu.cjs", "../web/client/host/main.js"]) {
    const text = fs.readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(/label: "가리기",/.test(text), file);
    assert.ok(!/가리기 \(흰 상자\)/.test(text), file);
  }
});

// ── 시각만 달라진 것은 바뀐 것이 아니다 (동기화·백신이 시각만 건드릴 수 있다) ──
const { changedOnDisk, readPdf, writeFileSafely } = require("../desktop/main/pdfFiles.cjs");

test("내용이 같고 고친 시각만 다르면 바뀐 것으로 묻지 않고, 내용이 달라지면 묻는다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-hash-"));
  try {
    const file = path.join(dir, "a.pdf");
    fs.writeFileSync(file, await makePdf({ sizes: [[300, 300]] }));
    const opened = await readPdf(file);
    assert.ok(opened.diskStamp && opened.diskHash);
    assert.equal(await changedOnDisk(opened.diskStamp, opened.diskHash, file), false);
    fs.utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    assert.equal(await changedOnDisk(opened.diskStamp, opened.diskHash, file), false, "시각만 달라진 것");
    // 해시를 모르면 시각·크기만으로 본다
    assert.equal(await changedOnDisk(opened.diskStamp, null, file), true);
    fs.appendFileSync(file, "\n% 다른 프로그램이 덧붙임\n");
    assert.equal(await changedOnDisk(opened.diskStamp, opened.diskHash, file), true, "내용이 달라진 것");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── W:(rclone) 같은 드라이브는 있는 파일 위 rename 대신 원본을 비킨 뒤 바꿔 넣는다 ──
test("swap 방식: 원본을 먼저 옆으로 비키고 빈 자리로 바꿔 넣으며, 임시·옛 파일을 남기지 않는다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-swap-"));
  const realRename = fs.promises.rename;
  const calls = [];
  process.env.WEPDF_REPLACE_MODE = "swap";
  fs.promises.rename = async (from, to) => {
    calls.push([path.basename(from), path.basename(to)]);
    return realRename(from, to);
  };
  try {
    const file = path.join(dir, "a.pdf");
    fs.writeFileSync(file, "old");
    await writeFileSafely(file, Buffer.from("new content"));
    assert.equal(fs.readFileSync(file, "utf8"), "new content");
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], "a.pdf", "첫 rename은 원본을 비키는 것");
    assert.match(calls[0][1], /\.old$/);
    assert.equal(calls[1][1], "a.pdf");
    assert.deepEqual(fs.readdirSync(dir), ["a.pdf"]);
    // 새 파일(원본 없음)도 된다
    const fresh = path.join(dir, "b.pdf");
    await writeFileSafely(fresh, Buffer.from("x"));
    assert.equal(fs.readFileSync(fresh, "utf8"), "x");
    assert.deepEqual(fs.readdirSync(dir).sort(), ["a.pdf", "b.pdf"]);
  } finally {
    fs.promises.rename = realRename;
    delete process.env.WEPDF_REPLACE_MODE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("swap 방식: 바꿔 넣기가 실패하면 비켜 둔 원본을 되돌린다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-swap-"));
  const realRename = fs.promises.rename;
  process.env.WEPDF_REPLACE_MODE = "swap";
  let n = 0;
  fs.promises.rename = async (from, to) => {
    n += 1;
    if (n === 2) throw Object.assign(new Error("boom"), { code: "EIO" });
    return realRename(from, to);
  };
  try {
    const file = path.join(dir, "a.pdf");
    fs.writeFileSync(file, "old");
    await assert.rejects(writeFileSafely(file, Buffer.from("new")), { code: "EIO" });
    assert.equal(fs.readFileSync(file, "utf8"), "old");
    assert.deepEqual(fs.readdirSync(dir), ["a.pdf"]);
  } finally {
    fs.promises.rename = realRename;
    delete process.env.WEPDF_REPLACE_MODE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3차: 저장한 바이트의 해시를 적어 두면 시각만 달라진 파일은 묻지 않고, 저장 코드가 그 해시를 적는다", async () => {
  const { changedOnDisk, hashOf } = require("../desktop/main/pdfFiles.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-stamp-"));
  try {
    const file = path.join(dir, "a.pdf");
    const bytes = Buffer.from("saved bytes");
    fs.writeFileSync(file, bytes);
    const stamp = diskStamp(file);
    const hash = hashOf(bytes);
    fs.utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    assert.equal(await changedOnDisk(stamp, hash, file), false);
    fs.writeFileSync(file, "other");
    assert.equal(await changedOnDisk(stamp, hash, file), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const main = fs.readFileSync(new URL("../desktop/main/main.cjs", import.meta.url), "utf8");
  assert.match(main, /state\.diskHash = hashOf\(output\)/);
});
