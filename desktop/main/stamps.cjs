// 도장 목록: 자주 찍는 그림(도장·서명)을 사용자 데이터 폴더의 stamps/에 모아 둔다.
// stamps.json에 이름과 파일을 적고, 그림 파일은 그대로 복사해 둔다 (PNG·JPEG).
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_STAMPS = 40;
const MAX_BYTES = 20 * 1024 * 1024;

const extensionOf = (bytes) => {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpg";
  return null;
};

const createStampStore = (dir) => {
  const indexFile = path.join(dir, "stamps.json");
  const readIndex = () => {
    try {
      const list = JSON.parse(fs.readFileSync(indexFile, "utf8"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const writeIndex = (list) => {
    fs.mkdirSync(dir, { recursive: true });
    // 다 쓴 뒤 바꿔 넣는다 (쓰다가 꺼져도 도장 목록이 사라지지 않게)
    fs.writeFileSync(`${indexFile}.tmp`, JSON.stringify(list, null, 2));
    fs.renameSync(`${indexFile}.tmp`, indexFile);
  };

  return {
    /** [{ id, name, bytes }] 최근에 넣은 것부터 */
    list: () =>
      readIndex().flatMap((entry) => {
        try {
          return [{ id: entry.id, name: entry.name, bytes: fs.readFileSync(path.join(dir, entry.file)) }];
        } catch {
          return [];
        }
      }),
    /** 같은 그림이 이미 있으면 그것을 맨 앞으로 올린다 */
    add: ({ name, bytes }) => {
      const data = Buffer.from(bytes);
      const ext = extensionOf(data);
      if (!ext) throw new Error("PNG·JPEG 그림만 도장으로 넣을 수 있어요.");
      if (data.length > MAX_BYTES) throw new Error("20MB보다 큰 그림은 도장으로 넣을 수 없어요.");
      const hash = crypto.createHash("sha256").update(data).digest("hex").slice(0, 16);
      const list = readIndex();
      const existing = list.find((entry) => entry.hash === hash);
      const entry = existing || { id: `s${hash}`, hash, name: String(name || "도장").slice(0, 80), file: `${hash}.${ext}` };
      if (!existing) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, entry.file), data);
      }
      const next = [entry, ...list.filter((item) => item !== existing)];
      for (const removed of next.slice(MAX_STAMPS)) fs.rmSync(path.join(dir, removed.file), { force: true });
      writeIndex(next.slice(0, MAX_STAMPS));
      return { id: entry.id, name: entry.name };
    },
    remove: (id) => {
      const list = readIndex();
      const entry = list.find((item) => item.id === id);
      if (!entry) return;
      fs.rmSync(path.join(dir, entry.file), { force: true });
      writeIndex(list.filter((item) => item !== entry));
    },
  };
};

module.exports = { createStampStore };
