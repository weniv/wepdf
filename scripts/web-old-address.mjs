// 예전 주소(wenote-pdf.weniv.co.kr)에 넣어 둔 도장·설정이 새 주소(wepdf.weniv.co.kr)로 옮겨지는지 실제 브라우저 셋으로 확인한다.
// 먼저 npm run web:build. 두 주소로 가는 요청을 가로채 로컬 웹 서버(web/server)의 답으로 채우고, 예전 주소는 docker-compose.yml의
// 라우터처럼 carry.html·assets/ 말고는 301로 넘긴다. 실제 운영 주소에는 가지 않는다.
// OLD_ADDRESS_LIVE=1이면 가로채지 않고 배포한 두 주소로 확인한다 (예전 주소의 저장소는 carry.html에서 채운다).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright-core";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OLD = "https://wenote-pdf.weniv.co.kr";
const NEW = "https://wepdf.weniv.co.kr";
const LIVE = process.env.OLD_ADDRESS_LIVE === "1";
const PORT = Number(process.env.OLD_ADDRESS_PORT) || 5246;
const SKIP_CARRY = Symbol("옮기지 않는 브라우저");
const stampPng = [...fs.readFileSync(path.join(ROOT, "desktop/build/icon.png"))];

const server = LIVE ? null : spawn(process.execPath, [path.join(ROOT, "web/server/server.mjs")], { env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
if (server) await new Promise((resolve, reject) => {
  server.stdout.on("data", (chunk) => /http:\/\//.test(chunk) && resolve());
  server.on("exit", (code) => reject(new Error(`웹 서버가 끝났어요 (${code})`)));
});

const serve = async (route) => {
  const url = new URL(route.request().url());
  if (url.origin === OLD && url.pathname !== "/carry.html" && !url.pathname.startsWith("/assets/")) {
    // WebKit은 가로챈 요청에 301로 답하지 못하게 한다. 넘어가는 것만 흉내 내고, 실제 301은 배포한 주소에서 curl로 본다
    return route.fulfill({ status: 200, contentType: "text/html", body: `<script>location.replace(${JSON.stringify(NEW + url.pathname + url.search)})</script>` });
  }
  const response = await fetch(`http://127.0.0.1:${PORT}${url.pathname}`);
  const headers = Object.fromEntries(response.headers);
  delete headers["content-encoding"];
  delete headers["content-length"];
  return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
};

/** 예전 주소에서 쓰던 것처럼 저장소를 채운다 */
const fillOld = (page, { stamp, recents }) =>
  page.evaluate(async ({ bytes, recents: count }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("wenote-pdf", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("stamps", { keyPath: "id" });
        request.result.createObjectStore("recent", { keyPath: "id" });
        request.result.createObjectStore("meta");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(["stamps", "recent", "meta"], "readwrite");
    tx.objectStore("stamps").put({ id: "sold", name: "회사 직인", bytes: new Uint8Array(bytes), added: 1000 });
    tx.objectStore("stamps").put({ id: "sbad", name: "그림 아님", bytes: new Uint8Array([1, 2, 3]), added: 999 });
    for (let i = 0; i < count; i += 1) tx.objectStore("recent").put({ id: `r${i}`, name: `문서${i}.pdf`, opened: i });
    tx.objectStore("meta").put(true, "stampsSeeded");
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    localStorage.setItem("wenote-pdf-web:showThumbnails", "false");
    localStorage.setItem("wenote-pdf-web:keepEditable", "false");
  }, { bytes: stamp, recents });

const readNew = (page) =>
  page.evaluate(async () => {
    // 판 번호 없이 연다: 새 주소의 앱은 0.10.0부터 저장소를 판 2로 올린다(판 1로 열면 VersionError로 멈춘다)
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("wenote-pdf");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const list = await new Promise((resolve) => {
      const request = db.transaction("stamps").objectStore("stamps").getAll();
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return {
      stamps: list.map((entry) => ({ name: entry.name, size: entry.bytes.length })),
      carried: localStorage.getItem("wenote-pdf-web:carried"),
      thumbnails: localStorage.getItem("wenote-pdf-web:showThumbnails"),
      editable: localStorage.getItem("wenote-pdf-web:keepEditable"),
    };
  });

const open = async (engine) => {
  const browser = await engine.launch();
  const context = await browser.newContext();
  await context.route("https://dev.wenivops.co.kr/**", (route) => route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, contentType: "application/json", body: "{}" }));
  if (!LIVE) {
    await context.route(`${OLD}/**`, serve);
    await context.route(`${NEW}/**`, serve);
  }
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (process.env.OLD_ADDRESS_DEBUG) {
    page.on("console", (message) => !/downloadable font/.test(message.text()) && console.log(`  [${message.type()}]`, message.text()));
    page.on("requestfailed", (request) => console.log("  실패", request.url(), request.failure()?.errorText));
  }
  return { browser, context, page, errors };
};
const waitDoc = (page) => page.waitForFunction(() => !!document.querySelector(".doc-frame")?.contentWindow?.wenotePdf);

let failed = false;
try {
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
    try {
      // 예전 주소를 쓰던 사람
      try {
        const { browser, page, errors } = await open(engine);
        await page.goto(`${OLD}/carry.html`);
        await fillOld(page, { stamp: stampPng, recents: 2 });
        // 새 주소에서 이미 고른 설정은 덮지 않는다
        if (!LIVE) {
          await page.goto(`${NEW}/carry.html`);
          await page.evaluate(() => localStorage.setItem("wenote-pdf-web:keepEditable", "true"));
        }
        await page.goto(`${OLD}/?from=bookmark`);
        await page.waitForURL(`${NEW}/?from=bookmark`);
        if (name === "webkit") {
          // WebKit(Safari)은 틀 안의 저장소를 맨 위 주소마다 따로 둬 예전 주소의 것이 보이지 않는다. 옮기지 못해도 정상으로 열려야 한다
          await waitDoc(page);
          await page.waitForFunction(() => localStorage.getItem("wenote-pdf-web:carried") === "true");
          assert.equal(await page.getByRole("alertdialog").count(), 0);
          assert.deepEqual(errors, []);
          await browser.close();
          throw SKIP_CARRY;
        }
        const dialog = page.getByRole("alertdialog", { name: /wepdf로 이름을 바꿨어요/ });
        await dialog.waitFor({ timeout: 20000 }).catch(async (error) => {
          throw new Error(`${error.message} 저장소: ${JSON.stringify(await readNew(page).catch((e) => e.message))}`);
        });
        const text = await dialog.innerText();
        assert.match(text, /도장은 옮겨 왔어요/);
        assert.match(text, /최근 파일 목록은/);
        await waitDoc(page);
        const now = await readNew(page);
        assert.ok(now.stamps.some((stamp) => stamp.name === "회사 직인" && stamp.size === stampPng.length), "도장이 그대로 옮겨진다");
        assert.ok(!now.stamps.some((stamp) => stamp.name === "그림 아님"), "그림이 아닌 것은 받지 않는다");
        assert.equal(now.carried, "true");
        assert.equal(now.thumbnails, "false", "설정이 옮겨진다");
        if (!LIVE) assert.equal(now.editable, "true", "새 주소에서 고른 설정은 그대로다");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert.equal(await page.locator(`iframe[src^="${OLD}"]`).count(), 0, "옮긴 뒤 틀을 치운다");
        // 다시 열면 묻지도 옮기지도 않는다
        let again = 0;
        page.on("request", (request) => request.url().startsWith(OLD) && (again += 1));
        await page.reload();
        await waitDoc(page);
        await page.waitForTimeout(1000);
        assert.equal(again, 0, "한 번만 옮긴다");
        assert.equal(await page.getByRole("alertdialog").count(), 0);
        assert.deepEqual(errors, []);
        await browser.close();
      } catch (error) {
        if (error !== SKIP_CARRY) throw error;
      }
      // 처음 온 사람: 알림 없이 열리고 견본 도장은 하나다
      {
        const { browser, page, errors } = await open(engine);
        await page.goto(`${NEW}/`);
        await waitDoc(page);
        await page.waitForFunction(() => localStorage.getItem("wenote-pdf-web:carried") === "true");
        await page.waitForTimeout(500);
        assert.equal(await page.getByRole("alertdialog").count(), 0, "옮길 것이 없으면 알리지 않는다");
        assert.deepEqual(errors, []);
        await browser.close();
      }
      // 예전 주소가 답하지 않아도 열린다. 다른 주소의 틀에는 carry.html을 띄우지 못한다
      if (!LIVE) {
        const { browser, context, page, errors } = await open(engine);
        await context.route(`${OLD}/**`, (route) => route.abort());
        await page.goto(`${NEW}/`);
        await waitDoc(page);
        assert.equal(await page.evaluate(() => localStorage.getItem("wenote-pdf-web:carried")), "1", "다음에 다시 해 본다");
        assert.deepEqual(errors, []);
        await browser.close();
        const headers = (await fetch(`http://127.0.0.1:${PORT}/carry.html`)).headers.get("content-security-policy");
        assert.ok(headers.includes(`frame-ancestors ${NEW};`), headers);
        assert.ok((await fetch(`http://127.0.0.1:${PORT}/`)).headers.get("content-security-policy").includes("frame-ancestors 'self';"));
      }
      console.log(`PASS ${name}`);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${name}: ${error.stack}`);
    }
  }
} finally {
  server?.kill();
}
process.exit(failed ? 1 : 0);
