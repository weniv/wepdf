// 예전 이름(wenote PDF)에서 옮기기 (main/formerName.cjs): 설정 폴더는 폴더째 옮기고, AI 연결은 'wenote-pdf' → 'wepdf'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { parse } from "smol-toml";

const require = createRequire(import.meta.url);
const formerName = require("../desktop/main/formerName.cjs");
const claude = require("../desktop/main/claudeConfig.cjs");
const chatgpt = require("../desktop/main/chatgptConfig.cjs");

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-former-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const fakeApp = (appData) => {
  const paths = { appData, userData: path.join(appData, "wepdf") };
  return { getPath: (name) => paths[name], setPath: (name, value) => { paths[name] = value; } };
};
const entry = { command: "C:\\Programs\\wepdf\\wepdf.exe", args: ["C:\\Programs\\wepdf\\server.cjs", "--user-data", "C:\\AppData\\wepdf"], env: { ELECTRON_RUN_AS_NODE: "1" } };

test("예전 설정 폴더(보관본 포함)를 새 이름으로 옮긴다", (t) => {
  const appData = tempDir(t);
  const former = path.join(appData, "wenote-pdf");
  fs.mkdirSync(path.join(former, "recovery"), { recursive: true });
  fs.writeFileSync(path.join(former, "settings.json"), '{"recentFiles":["a.pdf"]}');
  fs.writeFileSync(path.join(former, "recovery", "보관본.pdf"), "보관본");
  // 앱 실행기가 먼저 만든 빈 새 폴더가 있어도 옮긴다
  fs.mkdirSync(path.join(appData, "wepdf", "Crashpad"), { recursive: true });
  const app = fakeApp(appData);
  assert.equal(formerName.adoptFormerUserData(app), "moved");
  assert.equal(app.getPath("userData"), path.join(appData, "wepdf"));
  assert.equal(fs.readFileSync(path.join(appData, "wepdf", "recovery", "보관본.pdf"), "utf8"), "보관본");
  assert.equal(fs.existsSync(former), false);
  // 두 번째부터는 할 일이 없다
  assert.equal(formerName.adoptFormerUserData(app), null);
});

test("새 폴더에 설정이 있으면 예전 폴더를 건드리지 않는다", (t) => {
  const appData = tempDir(t);
  fs.mkdirSync(path.join(appData, "wenote-pdf"));
  fs.mkdirSync(path.join(appData, "wepdf"));
  fs.writeFileSync(path.join(appData, "wepdf", "settings.json"), "{}");
  assert.equal(formerName.adoptFormerUserData(fakeApp(appData)), null);
  assert.equal(fs.existsSync(path.join(appData, "wenote-pdf")), true);
});

test("옮기지 못하면 이번에는 예전 폴더를 쓴다", (t) => {
  const appData = tempDir(t);
  fs.mkdirSync(path.join(appData, "wenote-pdf"));
  const app = fakeApp(appData);
  const rename = fs.renameSync;
  fs.renameSync = () => { throw Object.assign(new Error("잠김"), { code: "EBUSY" }); };
  t.after(() => { fs.renameSync = rename; });
  assert.equal(formerName.adoptFormerUserData(app), "former");
  assert.equal(app.getPath("userData"), path.join(appData, "wenote-pdf"));
});

test("옮긴 설정의 최근 파일 중 예전 폴더 안 경로(사용 안내 문서)는 새 폴더로 고친다", (t) => {
  const appData = tempDir(t);
  const former = path.join(appData, "wenote-pdf");
  const guide = path.join(former, "samples", "wenote PDF 사용 안내.pdf");
  const outside = path.join(appData, "문서", "보고서.pdf");
  fs.mkdirSync(former, { recursive: true });
  fs.writeFileSync(path.join(former, "settings.json"), JSON.stringify({ recentFiles: [guide, outside], openFiles: [guide], guideShown: true }));
  assert.equal(formerName.adoptFormerUserData(fakeApp(appData)), "moved");
  const saved = JSON.parse(fs.readFileSync(path.join(appData, "wepdf", "settings.json"), "utf8"));
  const moved = path.join(appData, "wepdf", "samples", "wenote PDF 사용 안내.pdf");
  assert.deepEqual(saved.recentFiles, [moved, outside]);
  assert.deepEqual(saved.openFiles, [moved]);
  assert.equal(saved.guideShown, true);
});

test("다른 설정 폴더(--user-data-dir)로 띄운 실행은 예전 폴더를 옮기지 않는다", (t) => {
  const appData = tempDir(t);
  fs.mkdirSync(path.join(appData, "wenote-pdf"));
  const app = fakeApp(appData);
  app.setPath("userData", path.join(appData, "시험", "profile"));
  assert.equal(formerName.adoptFormerUserData(app), null);
  assert.equal(fs.existsSync(path.join(appData, "wenote-pdf")), true);
});

test("예전 앱이 켜져 있으면(Mac) 옮기지 않고 이번에는 예전 폴더를 쓴다", (t) => {
  const appData = tempDir(t);
  fs.mkdirSync(path.join(appData, "wenote-pdf"));
  const app = fakeApp(appData);
  assert.equal(formerName.adoptFormerUserData(app, { running: () => true }), "former");
  assert.equal(app.getPath("userData"), path.join(appData, "wenote-pdf"));
  assert.equal(fs.existsSync(path.join(appData, "wenote-pdf")), true);
});

test("설정 폴더 자리를 알 수 없으면(getPath가 던지면) 아무것도 하지 않는다", () => {
  const app = { getPath: (name) => { if (name === "appData") throw new Error("Failed to get 'appData' path"); return path.join(os.tmpdir(), "wepdf"); }, setPath: () => { throw new Error("부르면 안 된다"); } };
  assert.equal(formerName.adoptFormerUserData(app), null);
});

test("Claude Desktop·ChatGPT·Codex의 'wenote-pdf' 연결을 'wepdf'로 옮긴다 (다른 앱·켜고 끈 상태는 그대로)", (t) => {
  const home = tempDir(t);
  const saved = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, CODEX_HOME: process.env.CODEX_HOME, HOME: process.env.HOME };
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  process.env.APPDATA = path.join(home, "Roaming");
  process.env.LOCALAPPDATA = path.join(home, "Local");
  process.env.HOME = home;
  process.env.CODEX_HOME = path.join(home, ".codex");
  const [claudeFile] = claude.configPaths();
  fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
  const wenote = { command: "wenote.exe", args: ["s.cjs"] };
  fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { wenote, "wenote-pdf": { command: "old\\wenote PDF.exe", args: ["old"], env: { ELECTRON_RUN_AS_NODE: "1", MINE: "1" } } } }));
  fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
  fs.writeFileSync(chatgpt.configPath(), '[mcp_servers.wenote-pdf]\ncommand = "old.exe"\nargs = ["old"]\nenabled = false\n\n[mcp_servers.wenote]\ncommand = "wenote.exe"\n');

  assert.equal(formerName.migrateDesktopAi({ entry, claudeConfig: claude, chatgptConfig: chatgpt }), true);
  const servers = JSON.parse(fs.readFileSync(claudeFile, "utf8")).mcpServers;
  assert.deepEqual(Object.keys(servers).sort(), ["wenote", "wepdf"]);
  assert.deepEqual(servers.wenote, wenote);
  assert.equal(servers.wepdf.command, entry.command);
  assert.deepEqual(servers.wepdf.args, entry.args);
  assert.equal(servers.wepdf.env.MINE, "1");
  const codex = parse(fs.readFileSync(chatgpt.configPath(), "utf8")).mcp_servers;
  assert.deepEqual(Object.keys(codex).sort(), ["wenote", "wepdf"]);
  // 사용자가 꺼 둔 연결은 옮겨도 꺼진 채로 둔다
  assert.equal(codex.wepdf.enabled, false);
  assert.equal(codex.wepdf.command, entry.command);
  // 옮긴 뒤에는 할 일이 없다
  assert.equal(formerName.migrateDesktopAi({ entry, claudeConfig: claude, chatgptConfig: chatgpt }), false);
});

test("Claude Code: 예전 연결이 있으면 새 이름으로 넣고 예전 것을 뺀다", async () => {
  const calls = [];
  const claudeCodeConfig = {
    findClaude: () => "claude",
    getServer: async () => null,
    connect: async (_claude, value) => calls.push(["connect", value.command]),
  };
  const { createClaudeCode } = require("../desktop/main/claudeCode.cjs");
  // 예전 이름 쪽은 실제 claude 대신 가짜 실행기로 확인한다
  const run = async (_file, args) => { calls.push(args.slice(0, 2).concat(args.at(-1))); return { code: 0, stdout: "Status: ✓ Connected", stderr: "" }; };
  const formerCode = createClaudeCode({ serverName: "wenote-pdf", appName: "wenote PDF", run });
  const result = await formerName.migrateClaudeCode({ entry, claudeCodeConfig, formerCode });
  assert.equal(result, true);
  assert.deepEqual(calls, [["mcp", "get", "wenote-pdf"], ["connect", entry.command], ["mcp", "remove", "wenote-pdf"]]);
});
