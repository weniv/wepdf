# wepdf — 일하는 에이전트를 위한 안내

기능·구조·명령의 자세한 설명은 [README.md](README.md)와 [web/README.md](web/README.md)에 있다. 여기에는 코드만 읽어서는 알기 어려운 의도와 약속, 확인하는 법을 적는다.

## 무엇을 위한 앱인가

서류에 글 써넣기, 서명·도장 찍기, 쪽 정리(합치기·나누기·순서), 가리기, 원래 글자 조금 고치기를 하는 사람이 쓰는 PDF 편집기다. 위니브 "위노트 가족"(wenote·wedocs·wesheet·wecut)의 하나로 무료로 나눠 준다. 문서는 사용자 컴퓨터에만 있고, 웹판도 PDF를 서버로 보내지 않는다(PDF 엔진이 브라우저 Worker에서 돈다).

- 사용자는 이미 쓰는 AI(Claude Desktop·Claude Code·ChatGPT·Codex)를 MCP로 연결해 PDF를 고치게 할 수 있다. 앱 안에 LLM은 없다.
- **AI 연결은 덤이지 전제가 아니다.** "AI 없이 쓰기에는 편집이 너무 불편하다"는 말을 들었다. 기능을 MCP 도구부터 만들다 보니 손으로 하는 길이 뒤처졌다. 그래서 편집 기능은 사람이 화면에서(메뉴·도구 막대·단축키·오른쪽 클릭·마우스) 할 수 있고 AI도 MCP 도구로 할 수 있어야 끝난 것으로 본다. 새 MCP 도구를 만들면 같은 일을 손으로 하는 길이 있는지부터 본다.
- 이 앱은 손 길과 AI 길이 **일부러 다르다.** 손 편집은 열린 탭의 편집 상태(`renderer/lib/docState.js` 리듀서)를 바꾸고 조작 하나가 실행 취소 한 단계다. AI 편집은 파일을 읽어 **늘 새 파일**(`이름 (AI 수정).pdf`)을 만들고 탭으로 열어 보여 준다. PDF는 계약서·신청서처럼 원본이 중요한 서류가 많아, AI가 원본을 덮어쓰거나 사람이 고치는 탭을 바꾸지 않게 한 것이다. 두 길은 PDF를 쓰는 코드에서 만난다(아래 구조).
- 단축키·마우스 동작은 PDF·문서 프로그램에서 흔히 쓰는 방식을 따르고, 다르게 하려면 까닭이 있어야 한다.
- 잘 만든 것: 연 PDF에서 건드리지 않은 부분(책갈피·양식·문서 정보·다른 쪽)이 그대로 남고, 화면에 보이는 것과 저장한 PDF가 같고, 저장한 뒤에도 다시 열어 고칠 수 있다.

## 지켜야 할 것

- **원래 글자는 덮지 않고 실제로 지운다.** 흰 상자로 덮으면 표 선·바탕색이 끊기고, 덮인 글자가 찾기·복사로 나온다. 글자 고치기·찾아 바꾸기·가리기 모두 `desktop/pdf/editText.cjs`의 `eraseGlyphs`로 쪽 내용에서 글자를 뺀다. 흰 상자는 지울 수 없는 글꼴일 때만 쓰고 그때는 사용자에게 알린다(글자 고치기·찾아 바꾸기 모두).
- **가리기의 약속은 "글자는 지우고, 지우지 못한 것은 알린다"까지다.** 남에게 보낼 파일에서 가장 나쁜 것은 지웠다고 믿게 해 놓고 남기는 것이라 두 겹으로 한다. (1) 지운다: `eraseGlyphs`의 redact 상자가 걸친 글자를 넉넉하게 지우고(셈할 수 없는 글은 연산자째, 양식은 깊이 상관없이 그린 자리만 사본으로), 상자 아래 깔린 글 상자의 걸친 줄과 절반 이상 덮인 주석을 빼며(`renderer/lib/redactText.js`, 화면과 저장이 함께 씀), 되살릴 원래 내용(`OrigContents`)에도 남기지 않는다. (2) 저장한 바이트를 **지우는 코드와 다른 근거**인 pdf.js로 다시 읽어(`renderer/lib/textAudit.js`; 데스크톱은 메인 `desktop/main/textAuditNode.cjs`, 웹은 문서 화면 `bridge.js`) 가리기 자리에 글 조각이 남았는지 보고, 엔진으로는 일부러 남긴 것(무늬·자기를 부르는 양식·걸친 주석·양식 칸 값)과 쪽 밖의 같은 글을 본다(`desktop/pdf/redactAudit.cjs`). 남은 것은 손 저장 경로 전부에서 알리고, 닫으며 저장할 때는 닫지 않고 먼저 알린다. 검사를 지우는 쪽과 같은 셈으로 바꾸면 둘이 함께 놓치는 길이 생긴다(재검토 R1). 저장 코드를 고치면 `tests/redact.test.mjs`(검토가 뚫은 길마다 하나씩, 압축을 푼 모든 스트림과 `/WenotePDF`까지 본다)와 smoke의 "가리기 뒤 닫으며 저장"이 통과하는지 본다. 이것을 약하게 하는 변경은 사람에게 먼저 묻는다.
- **글자 고치기·찾아 바꾸기는 가리기가 아니다.** 바꾼 원래 글은 '다시 고칠 수 있게 저장'이 켜져 있으면 `OrigContents`에 남는다(설계). README에 밝혀 두었다.
- **화면과 저장한 PDF가 같다.** 글자를 지운 쪽은 화면도 같은 `eraseGlyphs`로 그 쪽을 미리 만들어 그린다(`renderer/lib/previews.js` → 데스크톱 `doc:preview-page`, 웹 Worker `preview`). 글 상자 줄 배치는 화면이 잰 `lines`를 그대로 저장에 쓴다. 지우는 자리를 새로 만들면(가리기 상자처럼) 미리 그리는 자리에도 넣는다.
- **저장한 뒤에도 다시 고칠 수 있다.** 덧붙인 것의 원래 모양을 쪽 사전 `/WenotePDF`에 JSON으로 적고 `restoreEdits.cjs`가 되살린다. 덧붙인 것에 새 속성(예: `lineHeight`·`width`·`redact`)을 더하면 그 속성이 없는 옛 파일이 예전 모양 그대로 열려야 한다. 저장→다시 열기 왕복 시험을 붙인다(`tests/build-pdf.test.mjs`, `tests/text-box.test.mjs`).
- **AI 결과는 늘 새 파일이다.** 원본이나 이미 있는 파일에 쓰지 않는다(`mcp/pdfTools.mjs`의 출력 이름 규칙).
- **웹판은 문서 내용을 밖으로 보내지 않는다.** `npm run web:privacy`가 세 브라우저에서 모든 요청을 본다. 바깥 링크는 묻고 http·https만 열며, `noopener,noreferrer`로 연다.
- **데스크톱과 웹판 둘 다에서 된다.** 메뉴가 두 곳에 따로 있다: `desktop/main/menu.cjs`와 `web/client/host/main.js`. 웹의 메뉴 단축키는 `web/client/shared/keys.js`에도 있다. 하나만 고치면 한쪽에서 기능이 사라진다. 데스크톱에만 있는 통로 함수는 웹 `web/client/doc/bridge.js`에도 같은 이름으로 만든다.
- 새 의존성은 꼭 필요할 때만, MIT 계열만 쓴다. `npm run build`가 제3자 고지를 다시 만든다.

## 구조에서 헷갈리기 쉬운 것

- 두 길이 만나는 곳: 저장은 `desktop/pdf/buildPdf.cjs` 하나다(손: 데스크톱 main `doc:save` 또는 웹 Worker, AI: `mcp/pdfTools.mjs`). AI 쪽도 화면의 `renderer/lib/`(docState `createPage`, geometry, fontList, pageNumbers, textWrap)를 그대로 가져다 덧붙인 것을 만든다. 같은 일을 하는 로직을 한쪽에 따로 만들지 않는다.
- 글 상자 줄 배치는 두 벌이다: 화면 `renderer/lib/textLayout.js`(캔버스로 잰다)와 AI `mcp/textLayout.mjs`(HarfBuzz로 잰다). 같은 값을 내야 하므로 한쪽을 고치면 다른 쪽도 고친다. 줄 나누기 규칙은 `renderer/lib/textWrap.js` 하나를 함께 쓴다.
- 좌표는 "기본 틀"(돌리지 않은 쪽, 보이는 영역 왼쪽 위 0, pt)과 "화면 틀"(쪽을 돌려 보이는 모양)이 있다(`renderer/lib/geometry.js` 머리말). 덧붙인 것의 `rot`은 90°의 배수만 다룬다. 자유 각도는 geometry·저장 행렬·손잡이를 함께 바꿔야 하는 큰 일이다.
- 쪽 목록(`Thumbnails.jsx`)도 덧붙인 것을 같은 `ItemView`로 그린다. DOM에서 `.item`을 셀 때는 `.viewer .item`처럼 범위를 좁힌다.
- 데스크톱 화면은 모든 권한 요청을 거절한다(`main.cjs`). 클립보드 읽기는 IPC `clipboard:read`로 한다.
- **가족 공통 파일은 여기서 고치지 않는다.** 원본은 wenote 저장소이고 wenote의 `npm run sync:claude-code`가 복사한다: `desktop/main/claudeCode.cjs`, `terminal.cjs`, `aiConfig.cjs`, `codex.cjs`, `codexConnection.cjs`, `tests/claude-code.test.mjs`, `tests/ai-connection.test.mjs`, `scripts/claude-code-check.mjs`, `scripts/ai-smoke.cjs`, `scripts/ai-connection-check.mjs`, `scripts/smoke-errors.cjs`. 고칠 일이 있으면 wenote 담당에게 알린다.

## 확인하는 법

끝났을 때 아래가 모두 통과해야 한다. 시간은 2026-11에 Windows 노트북에서 Node 26으로 잰 것이다.

| 무엇을 고쳤나 | 명령 | 시간 |
| --- | --- | --- |
| PDF 엔진·MCP·편집 상태 | `npm test` | 10~40초 |
| 화면 | `npm run build`, `npm run web:build` | 25초, 30초 |
| Electron에서 실제로 | `npm run smoke` (빌드한 화면을 쓴다. 창은 띄우지 않는다) | 50~75초 |
| 웹판 개인정보 | `WEB_PRIVACY_PORT=<포트> npm run web:privacy` (먼저 web:build. 포트와 포트+1을 쓴다) | 90초 |
| 웹판 키보드·확인창 | `WEB_CHECK_BASE=http://127.0.0.1:<포트> npm run web:check` | 25초 |

- 엔진 로직은 `tests/`에 시험을 더한다. 화면 동작은 빌드한 웹판(`PORT=<포트> HOST=127.0.0.1 node web/server/server.mjs`)을 headless Playwright로 열어 직접 눌러 본다. 문서 화면은 `iframe.is-active` 안에 있어 그 안에서 잰 자리에 iframe 자리를 더해야 하고, 키를 보내기 전에 보기 영역 빈 곳을 한 번 눌러 초점을 옮긴다. 처음 열면 폭 맞춤(큰 배율)이라 아래쪽이 화면 밖이니 Ctrl+2로 쪽 전체를 보이게 한다. 되풀이할 값어치가 있으면 `scripts/smoke.cjs`(Electron)나 `scripts/web-check.mjs`에 얹고 새 시험 틀은 만들지 않는다.
- smoke는 창을 숨겨 쪽을 그리지 않는다. 화면 가까이 온 쪽만 읽는 기능(그림·링크·양식 칸)은 쪽이 적은 문서에서 바로 읽게(`eagerFields`) 해 두어야 smoke로 확인할 수 있다. smoke는 임시 사용자 폴더·임시 `CODEX_HOME`을 써서 사용자의 실제 AI 앱 설정을 건드리지 않는다.
- **Node 버전 사정**: Node 22.12 이상이 필요하다(CI는 22, `.nvmrc`). Node 20으로는 `npm test`가 돌지 않는다(Windows에서 `tests/*.test.mjs`를 펼치지 못하고, 펼쳐도 pdf.js가 `Promise.withResolvers`를 찾지 못해 49개가 실패한다). 2026-11에는 Node 26으로 돌려 확인했다.
- Playwright 브라우저는 `PLAYWRIGHT_BROWSERS_PATH=<저장소>/claude/pw npx playwright-core install chromium firefox webkit`로 저장소 안 무시되는 폴더에 받는다(80초쯤).

## 일하는 관례

- 브랜치: `종류/내용-YYMMDD`(예: `feat/hand-editing-261110`). main에 바로 커밋하지 않는다.
- 커밋 제목은 한국어 한 줄로 무엇을 하게 하는지("…게 한다", "…를 고친다"). 판을 낼 때는 `0.x.y: 요약`.
- 사용자에게 보이는 변경은 `CHANGELOG.md`의 "다음 판 (아직 내지 않음)"에 쌓고 README 기능 표·설명을 함께 고친다. 버전(`package.json`·`package-lock.json`)과 `release-notes/x.y.z.md`(설치 화면에 쓰는 쉬운 말)는 판을 낼 때 올린다. `node scripts/verify-version.mjs`가 버전을 맞춰 본다.
- 화면 글은 지금 메뉴가 쓰는 쉬운 우리말("쪽 나누기", "가리기", "~해요")을 따른다. 새 단축키는 메뉴의 단축키 칸, 말풍선, 도움말 → 단축키(`Dialogs.jsx` `SHORTCUTS`)에 함께 적는다. 웹에서 브라우저가 먼저 가져가는 단축키(Ctrl+N·Ctrl+W 등)는 다른 글쇠로 바꾸고 메뉴에 적는다.
- 임시 작업물(조사 스크립트·로그·스크린숏·Playwright 브라우저)은 `claude/`에 둔다. gitignore돼 있다.
- 저장소는 LF(`.gitattributes`의 `eol=lf`)다.

## 사람에게 먼저 물을 일

- push·PR·태그·릴리스·배포·설치 파일 서명. 되돌리기 어렵거나 밖으로 나가는 일이다.
- 사용자의 실제 AI 앱 설정을 바꾸는 실행(앱의 "AI → 연결", `npm run check:claude-code -- --call`, `npm run check:ai`). 실행 전에 스크립트가 임시 설정으로 격리되는지 읽어 본다.
- 가리기·글자 지우기처럼 남에게 보내는 파일의 안전에 닿는 동작을 약하게 하는 변경, 저장 형식(`/WenotePDF`)의 호환을 깨는 변경.
- Electron 메이저 올리기. 같은 메이저 안의 보안 패치판은 올리고 smoke·시험으로 확인한다.

## 알려진 함정 (직접 겪은 것)

- Node 20의 `npm ci`는 경고만 내고 Electron 실행 파일을 받지 않는다(Electron 44의 `install.js`가 Node 22.12 이상의 `require(esm)`을 쓴다). Node 26의 npm 11은 설치 스크립트를 기본으로 막아 `npm install` 뒤에도 같다. 두 경우 모두 `node node_modules/electron/install.js`를 따로 돌린다(10~30초). `node_modules/electron/dist`가 없으면 smoke가 바로 실패한다.
- `npm audit`의 undici(high)는 electron-builder → node-gyp 밑의 빌드 도구라 설치판에 들어가지 않는다. `npm audit --omit=dev`는 0건이다.
- 웹판에서 화면 밖 쪽은 `.page.is-loading`으로 남는다. "모든 쪽이 그려질 때까지" 기다리면 끝나지 않는다.
- smoke 스크립트가 불러올 때 오류(문법 오류 등)를 내면 Electron이 끝나지 않고 남는다. `npm run smoke`에 시간 제한을 걸고, 남으면 이 저장소의 `scripts/smoke.cjs`를 띄운 electron.exe PID만 끈다.
- 누르면 비동기로 일이 시작되는 동작(그림 떼어 내기, 글자 고치기, 바꾸기, 링크 따라가기)은 끝나기 전에 다시 누르는 경우(두 번 누르기, 한글 조합 중 Enter)를 막아야 한다. 막지 않아 그림이 두 장 생기고, 같은 줄이 두 번 고쳐지고, 넘어간 쪽에 글 상자가 생긴 적이 있다.
- `buildPdf.cjs`·`editText.cjs`·`redactAudit.cjs`(CommonJS)는 화면과 함께 쓰는 ES 모듈 `renderer/lib/redactText.js`·`textAudit.js`를 `require`한다. Node 22.12 이상·Electron 44(Node 24)에서 되고, 웹 Worker는 `web/vite.config.js`의 engineCjs가 import로 바꾼다.
- 이 Windows 셸에서 heredoc으로 파이썬을 돌려 파일을 고치면 `\n` 같은 역슬래시가 실제 줄바꿈으로 들어간 적이 있다. 역슬래시가 든 코드는 편집 도구로 고친다.
