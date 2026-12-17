# wepdf 웹 버전

## 2026-10-16 웹 개선과 검증

- 파일을 연 뒤 다른 프로그램이 원본을 수정하거나 지웠으면 덮어쓰지 않고 다른 이름으로 저장하도록 알린다.
- 확인창을 순서대로 열고, 초점·Tab 이동·단축키를 창 안에 유지한다. 화면 준비가 늦게 끝나도 확인창 뒤 편집기로 초점을 빼앗지 않는다.
- `npm run web:check`: 세 브라우저에서 확인창 이름·초점·Tab 이동·배경 단축키 차단을 검증한다.
- 빌드 뒤 `WEB_PRIVACY_BASE=https://배포주소 node scripts/web-privacy.mjs`로 실제 웹판의 열기·편집·저장과 문서 유출 방지를 검증한다. 합성 문서만 사용하고 접속 통계는 시험 응답으로 바꾼다.
- `WEB_CHECK_BASE=https://배포주소 npm run web:check`로 운영 웹판의 키보드 동작을 확인한다.
- GitHub Actions의 `web` 작업은 웹 관련 변경마다 같은 검증을 자동 실행한다.

데스크톱 wepdf를 브라우저에서 쓰는 버전입니다. Docker로 띄웁니다.

화면은 데스크톱과 **같은 코드**(`desktop/renderer`, React + pdf.js)를 쓰고, PDF를 열고 만드는 일도 데스크톱과 **같은 코드**(`desktop/pdf`)를
**브라우저 안(Web Worker)** 에서 돌립니다. 바뀐 것은 둘 사이의 통로(데스크톱의 `desktop/preload.cjs` → `window.wenotePdf`)뿐입니다.

**문서는 서버로 보내지 않습니다.** PDF 바이트·문서 글자·파일 이름·암호가 어떤 형태로도 이 서버(또는 다른 곳)로 가지 않습니다.
서버는 정적 파일(화면·글꼴·wasm·pdf.js 자료)만 내주고, GET·HEAD 말고는 받지 않습니다.
밖으로 나가는 요청은 위니브 애널리틱스 페이지뷰 하나뿐이고, 본문은 주소(`{ url: origin + pathname }`)뿐입니다 (로컬 주소에서는 보내지 않습니다).
이것은 `npm run web:privacy`가 실제 브라우저 세 가지로 확인합니다 (아래 "개인정보 점검").

## 짜임

```
web/
  client/                 브라우저 화면 (Vite)
    index.html, host/     탭 틀: 메뉴 줄, 탭 줄(desktop/renderer/tabs 그대로), 탭마다 문서 화면 iframe
    doc.html, doc/        문서 화면: bridge.js(window.wenotePdf 웹판)를 놓고 desktop/renderer/main.jsx를 띄운다
      engine/             PDF 엔진 (Web Worker): 열기(되살리기·암호 풀기·전자서명 살피기)·저장할 PDF 만들기·원래 글자 살피기·지운 쪽 미리 만들기
        worker.js         desktop/pdf를 묶어 도는 Worker. 글꼴은 app-fonts/, 글꼴 줄이기는 HarfBuzz wasm(desktop/pdf/hbSubset.mjs)
        core.js           엔진 일 (Node 시험 tests/web-engine.test.mjs도 같은 코드를 돌린다)
        client.js         화면 쪽에서 Worker에 부탁하기
    shared/               파일 고르기·저장(files.js), 도장 목록·최근 파일(store.js, IndexedDB), 단축키(keys.js)
  server/server.mjs       정적 파일 서버 (의존성 없이 node:http): dist-web, 글꼴(/app-fonts/), 라이선스 글
  vite.config.js          desktop/pdf(CommonJS)를 브라우저용으로 바꾸는 플러그인, Node 전용 모듈은 빈 모듈로
  Dockerfile, docker-compose.yml
```

| 데스크톱이 하던 일 | 웹에서 하는 곳 |
| --- | --- |
| 창·탭·창 제목, 닫을 때 저장할지 묻기 | 탭 틀 (`client/host`) |
| 앱 메뉴·메뉴 단축키 | 메뉴 줄 (`host/menu.js`), 단축키 (`shared/keys.js`) |
| 파일 열기·저장 창, 파일에 쓰기 | 브라우저 파일 접근 API (Chrome·Edge). 그 밖의 브라우저는 열기 창 + 내려받기 |
| 도장 목록, 최근 파일, 설정 | 이 브라우저의 IndexedDB·localStorage |
| 인쇄 | 브라우저 인쇄 창 (쪽 그림 200dpi, 데스크톱과 같다) |
| PDF 만들기, 되살리기, 암호 풀기, 원래 글자 살피기·지우기 | 이 브라우저의 Web Worker (`client/doc/engine`, `desktop/pdf`) |
| AI 연결 (Claude·ChatGPT, MCP) | PC 설치형에만 있다. 메뉴 AI는 같게 두고, 누르면 다운로드 페이지(위니버시티)를 알린다 |

### 문서는 브라우저 안에서만

- PDF를 열면 화면(pdf.js)이 바로 그리고, 엔진(Worker)도 사본을 받아 둡니다. 저장·인쇄·원래 글자 고치기는 그 사본으로 합니다. 탭을 닫으면 사라집니다.
- wepdf로 저장했던 PDF는 엔진이 덧붙인 것을 되살리고, 편집 제한(보안 설정)만 걸린 PDF는 엔진이 풉니다 (`desktop/pdf/pdfSecurity.mjs`, 순수 JS 암호 함수 `pdfCrypto.mjs`).
  여는 암호가 걸린 PDF는 화면이 암호를 묻고, 그 암호로 엔진이 풉니다. 암호는 이 브라우저 밖으로 나가지 않습니다.
- 글 상자 글꼴은 정적 파일(`app-fonts/*.ttf`)을 받아 HarfBuzz wasm으로 쓴 글자만 남깁니다. 데스크톱(subset-font)과 같은 wasm·같은 설정이라 같은 바이트가 나옵니다.
- 전자서명이 있는 PDF는 열 때와 저장할 때 "서명이 무효가 된다"고 알리고, 처음 저장은 다른 이름으로 합니다.

### 개인정보 점검 (`npm run web:privacy`)

`npm run web:build` 뒤에 `npm run web:privacy`. Chromium·Firefox·WebKit(playwright-core, 처음 한 번 `npx playwright-core install chromium firefox webkit`)으로
열기 → 원래 글자 고치기 → 글 상자 → 도장 → 쪽 번호 → 이어붙이기 → 쪽 돌리기·지우기 → 저장, 여는 암호 PDF 열기 → 저장, 편집 제한·전자서명 PDF 열기 → 저장을 하면서
웹 서버 앞의 기록용 중계와 브라우저 요청 기록으로 모든 요청을 모읍니다. 우리 서버로 가는 요청이 정적 파일 GET·HEAD뿐인지,
어떤 요청의 주소·본문에도 PDF 바이트·문서 글자·파일 이름·암호가 없는지 확인합니다 (포트 5240·5241).

### 브라우저별

- **Chrome·Edge (https)**: 연 파일에 그대로 저장(Ctrl+S), 다른 이름으로 저장, 최근 파일. 데스크톱과 거의 같습니다.
- **그 밖의 브라우저, 또는 http로 연 경우**: 저장하면 내려받기 폴더에 내려받습니다. 최근 파일은 없습니다.
- 브라우저가 내주지 않는 단축키는 바꿨습니다: 새 탭 `Alt+N`, 탭 닫기 `Alt+W`. 잘라내기·복사·붙여넣기는 메뉴 대신 단축키로 합니다.

## 개발

```bash
npm install
npm run web:dev      # Vite 개발 서버(5185, WEPDF_WEB_PORT). 화면·PDF 엔진 코드는 고치면 바로 반영
npm run web:build    # dist-web/ 에 화면 빌드
npm run web:start    # 빌드한 화면을 정적 파일로 (PORT=8080)
npm run web:privacy  # 실제 브라우저로 문서가 밖으로 나가지 않는지 확인
npm test             # tests/web-engine.test.mjs 포함 (웹판 엔진을 Node에서 같은 코드로)
```

## 웹판 올리기

`web/docker-compose.yml`로 띄웁니다. 앞단의 리버스 프록시(Traefik)가 https를 붙이는 것을 전제로 합니다. 주소와 네트워크 이름은 쓰는 환경에 맞게 바꿔 주세요.

```bash
cd web
docker compose up -d --build
```

컨테이너에는 사용자 파일이 남지 않습니다.

### 예전 주소

예전 주소 `wenote-pdf.weniv.co.kr`은 새 주소로 넘깁니다(301). 브라우저 저장소는 주소마다 따로라서, 새 주소를 처음 열 때 예전 주소의
`carry.html`을 보이지 않는 틀로 띄워 그곳에 남은 도장·화면 설정을 브라우저 안에서 옮겨 옵니다(`client/shared/carry.js`). 최근 파일 목록은
브라우저가 주소끼리 넘겨주지 않아 옮기지 못하고 그 사실을 한 번 알립니다. Safari는 틀 안의 저장소를 따로 둬서 도장도 옮기지 못합니다.
그래서 예전 주소의 `/carry.html`과 `/assets/`는 301에서 뺐습니다. 확인: 빌드한 뒤 `npm run web:old-address`.

## 아직 하지 않는 것

- 로그인·접근 제한 (필요하면 리버스 프록시에서 막습니다)
- 브라우저를 닫았다 열 때 열려 있던 탭 다시 열기
- 메뉴에서 잘라내기·복사·붙여넣기 (단축키는 됩니다)
