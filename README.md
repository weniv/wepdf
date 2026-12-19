# wepdf

**AI 연결:** Claude Desktop·Claude Code 터미널·ChatGPT Desktop·Codex 터미널을 지원합니다. 메뉴 **AI → Codex에 연결…**로 연결하고 **Codex 열기**로 지금 문서의 폴더에서 시작합니다. ChatGPT Desktop과 Codex는 같은 MCP 설정을 쓰므로 연결·해제가 함께 적용됩니다.

PDF 편집기입니다. [wenote](https://github.com/weniv/wenote)(마크다운 편집기)와 같은 짜임(Electron, 탭, Pretendard, Heroicons)으로 만들었고, PDF를 고치는 일만 합니다.

## 할 수 있는 일

**인쇄 미리보기**: 파일 → 인쇄(Ctrl+P)에서 쪽 이동·확대로 확인한 뒤 인쇄합니다. 출력할 쪽을 `1-3, 5`처럼 지정하거나 비워 전체를 출력할 수 있고, **PDF로 저장**을 누르면 고른 쪽의 원래 글자·도형과 고친 내용을 별도 PDF로 저장합니다. 서로 다른 크기의 쪽도 각각의 용지 크기로 표시합니다.

| 구분 | 기능 |
| --- | --- |
| 쪽 정리 | PDF 이어붙이기(여러 파일 순서 정해 하나로, 열린 문서 끝에 붙이기), 쪽 순서 바꾸기(쪽 목록에서 끌기), 돌리기, 지우기, 복제, 빈 쪽 넣기, 다른 PDF·그림 끼워 넣기, 고른 쪽만 따로 저장, 쪽 나누기(정한 쪽 수마다·고른 쪽 앞에서), 쪽 번호 넣기 |
| 글 | 원래 글자 직접 고치기(PDF 글자를 두 번 누르거나 글자 고치기 도구로 누르면, 원래 글자를 PDF에서 지우고 같은 자리·크기·색으로 고침), 글 상자(글꼴 9가지, 굵게, 자간, 줄 간격, 정렬, 색, 옆 손잡이로 폭을 정하면 그 폭에서 줄 바꿈), 찾기(F3)·찾아 바꾸기(Ctrl+H, 원래 글자 고치기와 같은 방법), PDF 글자 골라 복사(고르기 도구로 끌어 감싸고 Ctrl+C, 표는 칸마다 탭으로)·형광펜·밑줄·취소선(오른쪽 단추) |
| 그림 | PDF에 든 사진·그림 떼어 내 옮기기·크기 바꾸기·지우기(고르기 도구로 누르기), 그림·도장 찍기, 차트 만들기(막대·꺾은선·원, 표를 적으면 그림으로 넣음), 도장 목록(자주 쓰는 도장 보관, 견본 도장 포함), 서명 그리기(투명 PNG로 도장 목록에 보관), 흰 바탕 빼기(종이에 찍어 스캔한 도장), 붙여넣기, 끌어다 놓기, 겹친 것의 차례 바꾸기(맨 앞·맨 뒤·한 칸 앞·한 칸 뒤: 메뉴·오른쪽 클릭·Ctrl+Shift+]·[·Ctrl+]·[) |
| 그리기 | 펜(서명), 형광펜(PDF 글자를 감싸면 글자 줄에 맞춤), 가리기(상자에 걸친 원래 글자를 PDF에서 지우고, 지우지 못한 것은 저장 뒤 알림), 사각형, 원, 선, 화살표 |
| 양식 | PDF 양식(AcroForm) 칸에 바로 써넣기(글 칸·체크·하나 고르기·목록), 저장하면 칸 모양까지 새로 그림(한글 포함) |
| 파일 | 탭 여러 개, 저장·다른 이름으로 저장, 자동 보관(멈추거나 꺼져도 다음에 되살림), 인쇄, 쪽을 그림(PNG 150dpi)으로 저장, 그림으로 새 PDF 만들기, 보안 설정(암호)이 걸린 PDF 풀어 고치기, 암호 걸어 저장(AES-256)·암호 빼고 저장 |
| 편집 | 실행 취소·다시 실행, 복사·잘라내기·붙여넣기(오른쪽 단추 메뉴에도), 복제(Ctrl+끌기), 다른 쪽으로 끌어 옮기기, 90° 돌리기(돌리기 손잡이), 맨 앞·맨 뒤, 방향키로 1pt씩 옮기기 |
| 보기 | 쪽 목록, 책갈피(목차) 보기, 링크 따라가기(바깥 주소는 묻고 연다), Space+끌기·가운데 단추로 넘기기, Ctrl+휠 확대·축소, 폭·쪽 맞춤 |
| AI 연결 | Claude Desktop·Claude Code·ChatGPT Desktop에 연결(MCP): PDF 읽기·찾기, 이어붙이기·쪽 고르기·지우기·돌리기, 글 상자·도장·쪽 번호, 원래 글자 고치기, 양식 칸 채우기, 쪽 그림으로 결과 확인. 결과는 늘 새 파일 |

### 저장한 뒤에도 다시 고칠 수 있다

저장하면 덧붙인 것(글 상자·도장·도형·펜)이 PDF 쪽 내용으로 그려져 다른 PDF 프로그램에서도 그대로 보입니다.
이와 함께 쪽 사전의 `/WenotePDF`에 원래 모양(JSON)과 그림 원본을 적어 두어, wepdf로 다시 열면 그것을 걷어 내고 고칠 수 있게 되살립니다.
다른 프로그램이 쪽 내용을 다시 써서 그 스트림이 없어졌으면 쪽에 녹아든 것으로 보고 건드리지 않습니다.
`파일 → 다시 고칠 수 있게 저장`을 끄면 표시 없이 저장합니다.

### 원래 글자 직접 고치기

PDF 쪽 내용 스트림을 읽어 글자 하나하나의 자리를 계산하고(`desktop/pdf/contentStream.cjs`, `editText.cjs`), 고칠 자리의 글자를 실제로 지웁니다.
지운 글자는 같은 너비만큼 띄우는 `TJ` 숫자로 바꿔 넣어 같은 줄의 다른 글자는 움직이지 않습니다. 흰 상자로 덮지 않으므로 표 선·바탕색이 그대로 남고, 지운 글자는 찾기·복사에도 나오지 않습니다.
새 글은 원래 글자의 기준선·크기·색(명조·고딕, 굵기는 원래 글꼴 이름으로 짐작)에 맞춰 글 상자로 넣습니다. 원래 PDF의 글꼴은 대개 쓴 글자만 담겨 있어 새 글자를 쓸 수 없기 때문입니다.
화면도 메인이 글자를 지운 그 쪽을 미리 만들어 그리므로(`renderer/lib/previews.js`) 저장한 PDF와 같습니다.

- 고칠 수 있는 글꼴: Identity-H CID 글꼴(Chromium·Word·한글 등 한글 PDF 대부분), 너비 정보가 있는 단순 글꼴과 Type3 글꼴(한글 HWP), 표준 14 글꼴
- 쪽 안의 양식(Form XObject)은 한 단계까지 고칩니다.
- 스캔한 PDF(보이지 않는 글자), 디자인 도구가 글자를 선으로 바꾸고 깔아 둔 빈 Type3 글자, 세로쓰기, 드문 CMap은 흰 상자로 가리고 다시 씁니다.
- 원래 글꼴 이름은 UTF-8(Word·PowerPoint)·EUC-KR(한글)로 든 한글 이름도 읽어(맑은 고딕, 휴먼명조…) 명조는 마루 부리, 고딕은 본고딕으로 바꿔 씁니다. 굵기는 PDF에 적힌 FontWeight, 없으면 글꼴 이름으로 압니다.
- 저장한 PDF를 다시 열면 지우기 전 내용으로 되돌려 다시 고칠 수 있습니다.

### 가리기

가리기의 약속은 **"상자에 걸친 글자는 지우고, 지우지 못한 것은 알린다"**까지입니다. 주민등록번호·계좌번호를 가린 파일을 남에게 보낼 때, 지웠다고 믿었는데 남아 있는 일이 없게 하려는 것입니다. 두 겹으로 합니다.

1. **지운다.** 가리기 상자에 조금이라도 걸친 원래 글자를 PDF에서 지웁니다(`editText.cjs`의 `eraseGlyphs`, redact 상자). 글자 고치기와 같은 방법이지만 사생활 쪽으로 넉넉하게 지웁니다.
   - 보이지 않는 글자(스캔한 PDF에 깔린 찾기용 글자), 양식 XObject 안의 글자(깊이 상관없이. 같은 양식을 다른 자리·다른 쪽에 그린 것은 그대로 둡니다)
   - 글자 자리를 셈할 수 없는 글(너비 정보가 없는 글꼴, 쪽 자원에 없는 글꼴, 세로쓰기): 그 연산자가 차지할 수 있는 자리(글자 수 × 글꼴 상자 폭)가 상자에 걸치면 연산자의 글을 통째로 지웁니다. 그래서 상자 밖 글이 함께 지워질 수 있고, 화면 미리보기에 지워진 모양 그대로 보이며 저장할 때 알립니다.
   - 지운 글자를 감싼 표시 내용의 읽어 주기·복사용 글(ActualText·Alt)
   - 이 앱으로 넣은 글 상자(글자 고치기·찾아 바꾸기로 고친 줄 포함) 가운데 가리기 상자 **아래에 깔린** 것은 상자에 걸친 줄을 저장하지 않습니다(화면에서도 사라집니다). 가리기 상자 **위에 나중에 얹은** 글 상자("비공개" 같은 표시)는 사람이 일부러 얹은 것이라 남깁니다.
   - 가리기 상자가 자리의 절반 이상을 덮는 링크(주소)·메모·자유 글 주석은 저장할 때 빼고 화면에서도 숨깁니다. 조금만 걸친 큰 주석은 남기고 저장할 때 알립니다.
   - 저장할 때 가린 글자는 되살릴 원래 내용에도 남기지 않습니다. 다시 열어 가리기 상자를 지워도 가린 글자는 돌아오지 않습니다.
2. **저장한 뒤 다른 근거로 다시 보고, 남았으면 알린다.** 저장한 PDF를 pdf.js로 다시 읽어(다른 PDF 프로그램이 글을 뽑는 방식으로) 가리기 상자와 겹치는 글 조각이 남았는지 봅니다(`renderer/lib/textAudit.js`). 지우는 코드와 셈을 나눠 쓰지 않으므로, 지우는 쪽이 글자 자리를 잘못 셈해 남긴 글도 여기서 잡힙니다. 글 높이는 글꼴이 적은 값을 믿지 않고 글자 크기로 넉넉하게 잽니다. 지우는 쪽이 일부러 남긴 것(셈할 수 없는 무늬·자기를 다시 부르는 양식, 조금만 걸친 주석, 양식 칸 값)은 엔진으로 다시 읽어 봅니다(`redactAudit.cjs`).
   남은 것이 있으면 저장을 끝낸 뒤 몇 쪽인지와 확실한 길(파일 → 쪽을 그림으로 저장… 뒤 파일 → 그림으로 새 PDF 만들기…)을 창으로 알립니다. 탭이나 창을 닫으며 '저장'을 골랐을 때도 새로 알릴 것이 있으면 닫지 않고 그 창을 먼저 보입니다. 같은 내용의 창은 문서마다 한 번만 띄우고, 새로 찾은 것이 있을 때 다시 띄웁니다. 데스크톱(메인의 pdf.js)과 웹판(문서 화면의 pdf.js)의 모든 손 저장(저장·다른 이름으로·고른 쪽만·쪽 나누기·암호 걸어·암호 빼고·인쇄 창의 PDF로 저장)에서 돕니다.

지우지 않고 알리기만 하는 것:

- **그림(사진·스캔한 쪽)과 선·도형**은 지우지 않고 상자로 덮기만 합니다. 덮인 그림은 다른 프로그램에서 꺼낼 수 있습니다. 가리기 상자가 그림에 걸치면 한 번 알립니다.
- **양식 칸(AcroForm) 값**은 지우지 않습니다. 값이 든 칸에 가리기 상자를 그리면 바로, 저장할 때 한 번 더 알립니다. 칸을 눌러 값을 지우세요.
- **다른 자리의 같은 글**: 가린 글과 같은 글이 책갈피 제목·문서 정보·XMP·태그(구조 트리)의 읽어 주기 글·모든 쪽의 메모와 양식 칸 값·첨부 파일 이름·다른 쪽 본문에 있으면 어디에 있는지 알립니다(지우지는 않습니다). 첨부 파일이 있으면 그 내용은 확인하지 못했다고 알립니다.
- 글자 크기 0으로 쓴 글이나 Type3 글꼴의 글자 그리기 안에 든 글처럼 pdf.js도 뽑지 않는 글은 검사가 보지 못합니다. 이런 글은 다른 프로그램의 찾기·복사에도 나오지 않지만 파일 바이트에는 남을 수 있습니다.
- 0.6.1까지의 가리기 도구로 그린 상자와 글자 고치기의 흰 덮개는 덮기만 한 상자입니다. 그런 상자가 있는 파일을 처음 열 때 한 번 알리고, 상자를 오른쪽 단추로 눌러 '가리기로 바꾸기'를 고르면 아래 글자를 지웁니다.

**글자 고치기·찾아 바꾸기는 가리기가 아닙니다.** 고친 원래 글은 '파일 → 다시 고칠 수 있게 저장'(기본 켜짐)이 켜져 있으면 다시 고칠 수 있게 파일 안에 남깁니다. 남에게 보낼 파일에서 글을 감추려면 가리기를 쓰거나, 그 설정을 끄고 저장하세요. 고칠 수 없는 글꼴의 줄은 흰 상자로 덮고 다시 쓰며, 그때도 원래 글이 남는다고 알립니다.

### 보안 설정(암호)이 걸린 PDF

기관·회사가 내려 주는 신청서·증명서·공고문은 여는 암호 없이 편집 제한(소유자 암호)만 걸린 것이 많습니다.
이런 PDF는 열 때 풀어서(`desktop/pdf/pdfSecurity.mjs`, 표준 보안 처리기 RC4 40·128비트, AES-128, AES-256 R5·R6) 보통 PDF처럼 고치고 저장·인쇄합니다.
암호 함수(MD5·SHA-2·RC4·AES)는 순수 JS(`pdfCrypto.mjs`)라 웹판은 같은 코드를 브라우저 안에서 돌립니다.
여는 암호가 걸린 PDF는 암호를 물어 보고, 맞는 암호(여는 암호나 편집 암호)를 넣으면 같은 방법으로 풉니다.

- 편집 제한만 걸렸던 PDF는 보안 설정 없이 저장합니다. 원본의 보안 설정을 모르게 없애지 않도록, 푼 PDF를 처음 저장할 때는 다른 이름으로 저장을 묻습니다.
- 여는 암호로 연 PDF는 저장할 때(다른 이름으로 저장·고른 쪽만 따로 저장 포함) 넣은 암호로 다시 잠급니다(AES-256). 이런 문서와 **암호 걸어 저장…**한 문서는 자동 보관하지 않습니다(풀린 내용이 recovery/에 남지 않게).
- 암호를 뺀 파일이 필요하면 **파일 → 암호 빼고 저장…**을 씁니다. "누구나 열 수 있어요"라고 한 번 묻고(기본 단추는 취소), 새 이름('원래이름 (암호 없음).pdf')으로만 저장합니다. 원래 파일은 고를 수 없고, 그 탭은 다음 저장에도 같은 암호로 잠급니다. 암호가 없는 탭에서는 흐리게 보입니다.
- AI 연결도 편집 제한 PDF를 풀어서 고치고(결과는 늘 새 파일), 여는 암호가 걸린 PDF는 앱에서 열라고 알립니다.

### 전자서명이 있는 PDF

서명 칸에 서명 값(`/V`)이 들어 있거나 문서 권한(`/Perms`의 DocMDP·UR3)이 있는 PDF를 열면
"이 PDF에는 전자서명이 있어요. 고쳐서 저장하면 서명이 무효가 돼요. 원본은 그대로 두고 다른 이름으로 저장해요."라고 알리고,
저장할 때 한 번 더 알린 뒤 처음 저장은 다른 이름으로 묻습니다(데스크톱·웹). AI 연결은 도구 결과(`pdf_info`, 고친 새 파일)에 같은 경고를 붙입니다.

### AI 연결 (Claude Desktop · Claude Code · ChatGPT Desktop, MCP)

메뉴 **AI → Claude Desktop에 연결… / ChatGPT Desktop에 연결…**을 누르고 AI가 볼 PDF 폴더를 고르면, 그 앱의 설정에 wepdf MCP 서버를 더합니다
(wenote와 같은 방식). AI 앱이 wepdf 실행 파일을 Node 모드(`ELECTRON_RUN_AS_NODE=1`)로 `desktop/mcp/server.cjs`와 함께 띄우므로 Node를 따로 설치하지 않아도 됩니다.

- 설정 파일: Claude는 `claude_desktop_config.json`의 `mcpServers["wepdf"]`, ChatGPT는 `~/.codex/config.toml`(`CODEX_HOME`)의 `[mcp_servers.wepdf]`.
  다른 설정과 wenote 항목은 그대로 두고, 고치기 전에 `.wepdf-backup`을 남깁니다 (`desktop/main/claudeConfig.cjs`, `chatgptConfig.cjs`).
- **Claude Code(터미널)**: 메뉴 **AI → Claude Code에 연결…**은 Claude Code 자신의 명령 `claude mcp add-json --scope user wepdf <JSON>`으로
  사용자 범위에 넣습니다(이미 있으면 `claude mcp remove`로 빼고 다시 넣어 바뀐 설치 경로를 반영). 어느 폴더에서 Claude Code를 열어도 도구가 보입니다.
  `claude` 명령은 PATH와 `~/.local/bin`에서 찾고, Windows는 `claude.exe`만 직접 부릅니다(npm의 `claude.cmd`·`claude.ps1`은 따옴표·`--` 문제로 부르지 않음).
  찾지 못하거나 실패하면 **등록 요청 복사**를 눌러 Claude Code 대화창에 붙여 넣으면 Claude가 직접 등록합니다(못 찾았을 때는 **설치 안내 열기**도). 연결한 뒤 Claude Code를 새로 열면(또는 `/mcp`) 도구가 보입니다.
  **AI → Claude Code 연결 끊기**는 `claude mcp remove --scope user wepdf`입니다.
- **AI → Claude Code 열기**: 새 터미널 창(Windows 새 콘솔·Windows Terminal, Mac 터미널 앱)에 Claude Code를 지금 보는 PDF의 폴더(없으면 AI가 볼 PDF 폴더)에서 엽니다.
  연결하지 않았으면 먼저 연결하고, 첫 부탁으로 `get_open_pdfs`를 불러 wepdf에 열린 PDF를 확인합니다. 그 창에서는 읽기 도구(`readOnlyHint`: 목록·정보·읽기·찾기·쪽 그림 등)를 묻지 않고(`--allowedTools`),
  새 파일을 만드는 도구는 Claude Code가 그대로 묻습니다. 연결을 마친 안내 창에서도 바로 열 수 있습니다.
  연결 코드는 wenote 가족 다섯 앱이 같은 파일(`desktop/main/claudeCode.cjs`, 앱 몫은 `claudeCodeConfig.cjs` 한 줄)을 씁니다. 고치는 절차와 출시 전 점검(`npm run check:claude-code -- --call`)은 wenote 저장소의 `docs/claude-code-연결.md`.
- **결과 크기**: Claude Code는 도구 결과가 기본 25,000토큰을 넘으면 통째로 버리므로, 결과 글은 24,000자를 넘기지 않습니다.
  `read_pdf_text`는 쪽 단위로 끊고 이어 읽을 `pages`를, `list_pdfs`·`list_form_fields`는 이어 볼 `from`을 알려 줍니다. 그래도 넘친 글은 서버가 줄 경계에서 자릅니다.
- 닿을 수 있는 곳: 고른 PDF 폴더(`settings.json`의 `aiFolders`) 안과 지금 앱에 열린 파일(`ai-session.json`). 앱이 꺼져 있어도 동작합니다.
  메뉴 **AI → AI가 볼 PDF 폴더…**는 지금 폴더를 보여 주고 더하기·다시 고르기·모두 빼기를 고릅니다.
- **폴더 밖 파일**: 오류 문구에 등록 방법(메뉴 경로)과 `request_folder_access` 도구를 함께 알립니다. AI가 `request_folder_access {path, reason}`을 부르면
  켜져 있는 앱 창에 "AI가 이 폴더를 보려고 해요 [허락] [거절]"이 뜨고(기본 단추는 거절), 허락했을 때만 그 폴더를 더합니다. 파일 경로를 주면 그 파일의 폴더를 묻습니다.
  앱이 꺼져 있으면 켜 달라고 알리고, 사용자가 50초 안에 답하지 않으면 묻는 창은 그대로 두고 다시 불러 확인하게 합니다(같은 폴더를 다시 물으면 창이 또 뜨지 않음).
- **AI 통로**: 앱이 켜지면 이름 있는 통로(Windows `\\.\pipe\wepdf-…`, Mac·리눅스 사용자 데이터 폴더의 `ai.sock`)를 열고 켤 때마다 바뀌는 무작위 이름과 새 열쇠를, 통로를 실제로 연 뒤에만 `ai-session.json`(이 사용자만 읽기)에 적습니다
  (`desktop/main/aiBridge.cjs` ↔ `desktop/mcp/bridge.mjs`). PDF 일은 앱 없이 하고, 통로는 폴더 허락, `open_in_wepdf`(탭이 실제로 열렸는지 확인), `render_page`(앱이 보이지 않는 창 `render.html`에서 화면과 같은 pdf.js로 그린 PNG)에만 씁니다.
- **원본은 덮어쓰지 않습니다.** 고치는 도구는 모두 새 파일(`이름 (AI 수정).pdf`, 이어서 고치면 `(AI 수정 2)`)로 저장하고, 이미 있는 파일에도 쓰지 않습니다.
- 앱과 같은 코드로 만듭니다(`desktop/pdf`, `renderer/lib`의 좌표·쪽 번호·글꼴). 글자 읽기는 pdf.js, 글 상자 너비는 화면(Chrome)과 같은 HarfBuzz로 잽니다(`desktop/mcp/textLayout.mjs`).
  그래서 AI가 넣은 글 상자·도장·고친 글자를 앱에서 열어 그대로 다시 고칠 수 있습니다.
- 도구: `list_pdfs`, `get_open_pdfs`, `pdf_info`, `read_pdf_text`(positions로 자리), `search_pdfs`, `merge_pdfs`, `extract_pages`(나누기·순서 바꾸기), `delete_pages`, `rotate_pages`,
  `add_text`(after_text로 칸 이름 오른쪽에, width로 줄 바꿈), `list_stamps`, `add_stamp`(at_text로 "(인)" 위에, 그림 파일 image_path·base64 image_base64도 됨), `images_to_pdf`(그림으로 새 PDF)·`insert_image_pages`(PDF에 그림 쪽 끼우기), `add_shape`(사각형·원·선·화살표), `add_chart`(막대·꺾은선 차트를 도형·글 상자로), `list_items`(차례 포함)·`edit_item`(넣은 것 옮기기·지우기·앞뒤 차례 바꾸기), `add_page_numbers`, `replace_text`(원래 글자 고치기), `list_form_fields`·`fill_form`(양식 칸), `render_page`(쪽 그림으로 눈으로 확인), `open_in_wepdf`, `request_folder_access`
- **양식 칸(AcroForm)**: `fill_form`은 값(/V)을 넣고 칸 모양도 새로 그립니다(`desktop/pdf/forms.cjs`). 한글이 든 값은 앱 글꼴을 그 글자만큼 줄여 넣어 그리므로 다른 PDF 프로그램에서도 보입니다.
  칸이 그려져 있기만 한 서식(한글·스캔 PDF)은 양식 칸이 아니라서 `list_form_fields`가 글 상자로 채우는 방법을 알려 줍니다.
- 포터블판은 실행 파일 자리가 켤 때마다 바뀌어 연결할 수 없습니다. 설치판은 옮기거나 다시 설치하면 켤 때 연결 설정을 따라 고칩니다.
- 웹 버전에는 같은 메뉴가 있고, 누르면 PC 설치형을 내려받는 곳을 알립니다.

### 한글 글꼴

글 상자에 쓴 글자만 PDF에 담습니다(HarfBuzz 부분 포함, `subset-font`). pdf-lib의 기본 부분 포함은 한글 OTF(CFF) 글꼴과 일부 TTF에서 글자가 깨져서 쓰지 않습니다.
그래서 앱에 넣는 글꼴은 모두 TTF입니다: Noto Sans KR·프리텐다드(가변, 고른 굵기로 고정해 담음), 나눔바른고딕, 마루 부리·나눔스퀘어 네오·나눔명조·페이퍼로지 보통·굵게, 나눔손글씨 펜, D2Coding. 모두 SIL OFL 1.1입니다.
원래 글자 고치기에서는 PDF의 글꼴 이름이 이 글꼴들이면 그 글꼴로 쓰고, 아니면 명조는 마루 부리, 고딕은 본고딕으로 바꿔 씁니다.

## 실행

```bash
npm install
npm run dev        # 화면 개발 서버 + Electron (화면 코드는 고치면 바로 반영)
npm start          # 빌드한 화면으로 실행
```

## 점검

```bash
npm test           # 저장 엔진·좌표·편집 상태·AI 연결(MCP) (node:test)
npm run smoke      # 실제 Electron으로 열기·글 상자·도장·원래 글자 고치기·저장·다시 열기
npm run smoke -- --packaged   # 설치판(release/win-unpacked)으로 같은 점검
npm run check:claude-code     # Claude Code 등록 상태 (-- --call: 실제 claude -p로 읽기 도구 하나를 불러 본다)
```

## 웹 버전

브라우저에서 쓰는 버전이 `web/`에 있습니다. 화면과 PDF 엔진은 데스크톱과 같은 코드를 쓰고, PDF 엔진은 브라우저 안(Web Worker)에서 돕니다.
**문서는 서버로 보내지 않습니다**: 서버는 화면·글꼴·wasm 같은 정적 파일만 내줍니다. 다만 고치던 문서는 멈춤에 대비해 이 브라우저의 저장소(IndexedDB)에 자동 보관하고(암호를 푼 문서·100MB가 넘는 문서는 제외, 14일 뒤 지움), 저장하거나 닫으면 지웁니다. 공용 PC에서는 저장하고 탭을 닫아 주세요. 자세한 것은 [web/README.md](web/README.md).

```bash
npm run web:dev    # 개발 (Vite)
npm run web:build && npm run web:start
npm run web:privacy   # 실제 브라우저 세 가지로 문서가 밖으로 나가지 않는지 확인
```

## 설치 파일

```bash
npm run dist:win   # release/ 에 설치판(nsis)과 실행 파일 하나짜리(portable)
npm run dist:mac   # Mac에서 dmg
```

Mac dmg는 Mac에서만 만들 수 있습니다. `v*` 태그를 올리거나 Actions 탭에서 `desktop`을 직접 실행하면 GitHub Actions가 Windows 설치 파일과 Mac dmg를 함께 만들어 실행 결과의 Artifacts에 올립니다 (`.github/workflows/desktop.yml`).

### 서명

- **Windows**: CI가 설치 파일·포터블·앱 실행 파일에 WENIV Corp. 코드 서명(Azure Artifact Signing, 타임스탬프 포함)을 하고,
  모든 exe가 서명됐는지 확인한 뒤에만 릴리스에 올립니다. 로컬 빌드(`npm run dist:win`)는 서명 없이 만들어집니다.
- **Mac**: 저장소 Secrets의 Developer ID Application 인증서로 서명하고 Apple 공증을 받습니다(2026-10-17부터 배포판). 인증서가 없는 빌드는 임시 서명(ad-hoc)만 합니다. CI가 dmg 안의 앱을 `codesign --verify --deep --strict`로 확인합니다.
  서명이 아예 없으면 "손상되었기 때문에 열 수 없습니다"라고만 나오지만, 임시 서명판은 처음 열 때 "확인할 수 없다"는 창이 뜨면
  [완료]를 누른 뒤 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**를 누르면 됩니다(한 번만).
  저장소 Secrets에 `MAC_CERTIFICATE_P12_BASE64`·`MAC_CERTIFICATE_PASSWORD`(Developer ID Application 인증서)를 넣으면 그것으로 서명하고,
  `APPLE_ID`·`APPLE_APP_SPECIFIC_PASSWORD`·`APPLE_TEAM_ID`까지 넣으면 공증합니다.

### 설치 파일 공개 배포 (위니버시티 스토어)

`v*` 태그를 올리면 빌드가 끝난 뒤 공개 저장소 [weniv/wenote-releases](https://github.com/weniv/wenote-releases)에
릴리스 `wepdf-v<버전>`을 만들고 설치 파일을 올립니다(wenote와 같은 저장소, 태그로 나눔). 위니버시티 스토어
wepdf 상품 화면은 이 릴리스를 그대로 보여 주고, 사용자는 로그인 없이 GitHub에서 받습니다(상품 편집의
'GitHub 릴리스 저장소' `weniv/wenote-releases`, 태그 앞부분 `wepdf-v`). 버전마다 S3에 파일을 따로 올릴 필요가 없습니다.

1. `package.json` 버전을 올리고, 스토어에 보일 짧은 노트를 `release-notes/<버전>.md`에 씁니다.
2. `git tag v<버전>` → `git push origin v<버전>`

처음 한 번, 저장소 Secrets에 `WENOTE_RELEASES_TOKEN`을 넣어야 합니다(wenote 저장소와 같은 토큰을 써도 됩니다):
GitHub → Settings → Developer settings → Fine-grained tokens에서 Resource owner `weniv`, 저장소 `weniv/wenote-releases`만,
Permissions → Contents **Read and write**. 이미 올린 태그를 다시 올리려면 Actions → desktop → Run workflow에
태그(예: `v0.1.2`)를 넣어 실행합니다. 같은 버전 릴리스가 있으면 파일과 노트를 바꿔 올립니다.

## 짜임

```
desktop/
  main/        Electron 메인: 창·탭·자동 보관(main.cjs), 메뉴, 설정, 도장 목록, 파일 읽고 쓰기, AI 앱 설정 고치기(claudeConfig·chatgptConfig·claudeCodeConfig, Claude Code는 가족 앱 공통 claudeCode.cjs),
               AI 통로(aiBridge.cjs: MCP 서버 ↔ 켜진 앱), 폴더 허락(folderAccess.cjs)
  mcp/         AI 연결 MCP 서버(server.cjs), 도구(pdfTools.mjs), 켜진 앱으로 가는 통로(bridge.mjs), 화면 없이 글줄 배치(textLayout.mjs)
  pdf/         PDF 만들기(buildPdf.cjs), 다시 열 때 되살리기(restoreEdits.cjs), 원래 글자 지우기(editText.cjs·contentStream.cjs), 글꼴 줄이기(fonts.cjs·hbSubset.mjs),
               열 때 살피기(openPdf.cjs), 보안 설정 풀기·전자서명(pdfSecurity.mjs·pdfCrypto.mjs), 양식 칸 읽기·채우기(forms.cjs). Node와 브라우저(웹판 Worker)에서 같이 돈다
  renderer/    화면 (React + pdf.js)
    App.jsx            문서 하나(탭)의 상태·명령·단축키·복사·찾기·인쇄
    lib/geometry.js    쪽을 돌렸을 때의 좌표 (기본 틀 ↔ 화면 틀)
    lib/docState.js    쪽 목록과 덧붙인 것, 실행 취소
    lib/textLayout.js  글 상자 글줄 배치 (화면과 PDF가 같은 값을 쓴다)
    components/        도구 막대, 쪽 목록, 편집 층(Overlay), 양식 칸 층(FormFields), 대화 상자
    render.html        AI 연결의 쪽 그림(render_page)을 그리는 보이지 않는 창
  fonts/       글 상자 글꼴 (TTF)
  samples/     견본 도장
tests/         node:test
scripts/       개발 실행, 빌드 준비(pdf.js 자료 복사, 라이선스 고지), 점검
```

좌표 약속: 덧붙인 것은 돌리지 않은 쪽(보이는 영역의 왼쪽 위가 0, 아래로 y가 커지는 pt)에서 가운데·자기 크기·만들 때의 각도로 적습니다.
그 각도로 볼 때 똑바로 보이고, 쪽을 더 돌리면 쪽 내용과 함께 돕니다. 화면(`geometry.js`)과 저장(`buildPdf.cjs`)이 같은 약속을 씁니다.

화면은 `wenote-pdf://app/` 주소로 엽니다. `file://`로는 pdf.js 작업자(worker)와 글자 지도(cmaps) 읽기가 막혀서입니다.

## 아직 하지 않는 것

- 문단 전체 다시 흘리기 (고친 줄이 길어져도 다음 줄을 밀어내지 않습니다)
- 덧붙인 것 자유 각도 돌리기(지금은 90°씩), 여러 개 맞추기·같은 간격·달라붙는 안내선, 쪽 자르기(crop), Tab으로 덧붙인 것 사이 다니기
- PDF 주석(메모) 쓰기·고치기(읽기는 고르기 도구에서 올려 보기와 AI 연결 read_pdf_text), 양식 칸의 계산·서식 스크립트(JavaScript)와 XFA(동적 양식) 칸
- 편집 제한(소유자 암호)만 걸어 저장하기, 인증서(공개 키) 방식 보안 PDF 열기
- 인쇄는 쪽을 200dpi 그림으로 바꿔 보냅니다 (글자가 벡터로 찍히지는 않습니다)

## 데이터는 어디로 가나

설치판은 PDF를 위니브 서버로 보내지 않고, 사용 통계나 오류 보고도 보내지 않습니다. 인터넷을 쓰는 때는 다음뿐입니다.

- 링크를 눌러 브라우저로 열 때

Claude나 ChatGPT 같은 AI를 연결하면, AI가 읽은 내용은 그 AI 회사로 전달됩니다. 연결하지 않으면 가지 않습니다.

웹판은 방문 수를 세려고 페이지 주소만 위니브로 보냅니다. PDF 내용과 파일 이름은 보내지 않습니다.

## 라이선스

[MIT](LICENSE)입니다. 개인과 회사 모두 무료로 쓰고, 고치고, 나눠 줄 수 있습니다.

함께 들어간 라이브러리·글꼴·프로그램에는 각자의 라이선스가 적용됩니다: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
`wepdf`·`WENIV` 이름과 로고는 MIT에 포함되지 않습니다. 고친 판을 나눠 줄 때는 다른 이름을 써 주세요.
