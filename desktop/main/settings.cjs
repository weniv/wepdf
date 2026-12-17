// 앱 설정(최근 파일, 창 크기)을 사용자 데이터 폴더의 settings.json에 둔다.
const fs = require("node:fs");
const path = require("node:path");

const MAX_RECENT = 10;
const DEFAULTS = {
  recentFiles: [],
  windowBounds: null,
  // 마지막 창에 열려 있던 파일 (다음에 켤 때 탭으로 다시 연다)
  openFiles: [],
  // 저장한 PDF를 다시 열었을 때 글 상자·도장을 고칠 수 있게 저장한다 (파일 → 다시 고칠 수 있게 저장)
  keepEditable: true,
  // 쪽 목록을 보이는지
  showThumbnails: true,
  // 처음 켰을 때 견본 도장을 도장 목록에 넣었는지
  stampsSeeded: false,
  // AI 연결(MCP)이 볼 수 있는 PDF 폴더 (메뉴 AI → AI가 볼 PDF 폴더…)
  aiFolders: [],
};

const createSettings = (dir) => {
  const file = path.join(dir, "settings.json");
  let data = { ...DEFAULTS };
  try {
    data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    // 처음 실행했거나 파일이 깨졌으면 기본값으로 시작한다
  }

  const persist = () => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      // 다 쓴 뒤 바꿔 넣는다 (쓰다가 꺼져도 설정이 깨지지 않게)
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.error("[wepdf] 설정을 저장하지 못했어요.", error);
    }
  };
  const same = (a, b) => (process.platform === "darwin" ? a === b : a.toLowerCase() === b.toLowerCase());

  return {
    get: (key) => data[key],
    set: (key, value) => {
      data[key] = value;
      persist();
    },
    addRecent: (filePath) => {
      data.recentFiles = [filePath, ...data.recentFiles.filter((item) => !same(item, filePath))].slice(0, MAX_RECENT);
      persist();
    },
    removeRecent: (filePath) => {
      data.recentFiles = data.recentFiles.filter((item) => !same(item, filePath));
      persist();
    },
    clearRecent: () => {
      data.recentFiles = [];
      persist();
    },
  };
};

module.exports = { createSettings };
