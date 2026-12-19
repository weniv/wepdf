// 웹 서버(web/server/server.mjs): 깨진 주소는 500이 아니라 400
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
const get = (port, target) =>
  new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: target }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    }).on("error", reject);
  });

test("깨진 퍼센트 주소는 400, 없는 주소는 404, 서버는 계속 산다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wepdf-web-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>x</title>");
  const port = await freePort();
  const script = fileURLToPath(new URL("../web/server/server.mjs", import.meta.url));
  const child = spawn(process.execPath, [script], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", STATIC_DIR: dir }, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (chunk) => /wepdf web/.test(String(chunk)) && resolve());
      child.once("exit", () => reject(new Error(`서버가 꺼졌어요: ${stderr}`)));
    });
    assert.equal(await get(port, "/%E0%A4%A"), 400);
    assert.equal(await get(port, "/%EC%97%86%EB%8A%94"), 404);
    assert.equal(await get(port, "/"), 200);
    assert.equal(stderr, "");
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
