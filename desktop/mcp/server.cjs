// wepdf MCP 서버: Claude Desktop·Claude Code·ChatGPT Desktop이 PDF를 읽고 고치는 통로 (Model Context Protocol, 표준 입출력).
//
// AI 앱이 wepdf 실행 파일을 Node 모드(ELECTRON_RUN_AS_NODE=1)로 이 파일과 함께 띄운다. 따로 Node를 설치하지 않아도 된다.
// 설정은 앱 메뉴 AI → Claude Desktop에 연결… / Claude Code에 연결… / ChatGPT Desktop에 연결…이 넣는다
// (main/claudeConfig.cjs, main/claudeCodeConfig.cjs, main/chatgptConfig.cjs). Claude Code에서 앱 메뉴 Claude Code 열기로 연 창은 readOnlyHint 도구를 묻지 않고 쓴다.
//   wepdf.exe <이 파일> --user-data <앱 사용자 데이터 폴더> [--app <개발 실행의 앱 폴더>]
// 표준 출력에는 프로토콜 메시지(한 줄에 JSON 하나)만 쓴다. 기록은 표준 오류로 남긴다.
//
// 설치판에서는 이 파일만 app.asar 밖(app.asar.unpacked)에 두고, 나머지(PDF 엔진·pdf.js·글꼴)는 app.asar 안에서 읽는다.
const path = require("node:path");
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const { pathToFileURL } = require("node:url");

/** 앱 파일이 있는 곳 (설치판: resources/app.asar, 개발: 저장소 맨 위) */
const APP_ROOT = path.join(__dirname.replace(/app\.asar\.unpacked(?=[\\/]|$)/, "app.asar"), "../..");

const appVersion = () => {
  try {
    return require(path.join(APP_ROOT, "package.json")).version;
  } catch {
    return "0.0.0";
  }
};

const SERVER_INFO = { name: "wepdf", title: "wepdf", version: appVersion() };
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `wepdf는 PDF 편집기다. 이 연결로 사용자 컴퓨터의 PDF를 읽고, 고친 결과를 새 PDF 파일로 만든다.
- 원본 PDF는 절대 덮어쓰지 않는다. 고치는 도구는 모두 새 파일(기본: 원본 옆 '이름 (AI 수정).pdf')로 저장하고 그 경로를 돌려준다. 여러 번 고칠 때는 앞에서 만든 파일을 다음 도구의 path로 넘긴다.
- 사용자가 "이 PDF", "지금 보는 PDF", "이 쪽"이라고 하면 get_open_pdfs로 wepdf에서 지금 보는 파일과 쪽을 찾는다.
- 닿을 수 있는 곳은 사용자가 고른 'AI가 볼 PDF 폴더'와 wepdf에 열린 파일뿐이다. 그 밖의 파일이 필요하면 request_folder_access로 사용자에게 허락을 받는다 (앱 창에 묻는 창이 뜬다). 설정 파일을 직접 고치지 않는다.
- 좌표는 쪽이 화면에 보이는 모양의 왼쪽 위가 0인 pt다(x는 오른쪽, y는 아래쪽, A4는 595×842). 자리는 read_pdf_text의 positions: true나 search_pdfs로 본다.
- 글을 바꿀 때는 read_pdf_text로 읽은 글 그대로(띄어쓰기 포함) replace_text의 find로 준다. 원래 글자를 지우고 같은 자리·크기·색으로 다시 쓴다.
- 도장은 list_stamps로 사용자의 도장 목록을 보고, add_stamp의 at_text로 "(인)" 같은 글 위에 찍을 수 있다.
- 그림·사진·그래프 그림은 add_stamp(image_path 또는 image_base64)로 넣고, 그림으로 쪽을 만들려면 images_to_pdf(새 PDF)·insert_image_pages(기존 PDF에 끼우기)를 쓴다. 그림은 PNG·JPEG만 받는다(WEBP·GIF 등은 PNG로 바꿔서). 도형은 add_shape, 막대·꺾은선 그래프는 add_chart. 이미 넣은 것은 list_items로 번호를 보고 edit_item으로 옮기거나 지우고, 겹친 것의 앞뒤 차례(order)도 바꾼다.
- 신청서·서식을 채울 때는 먼저 list_form_fields로 양식 칸(AcroForm)이 있는지 본다. 있으면 fill_form으로 칸에 값을 넣고, 없으면(칸이 그려져 있기만 한 PDF) read_pdf_text의 positions로 자리를 보고 add_text로 글 상자를 넣는다.
- 도장·글 상자 자리처럼 눈으로 봐야 하는 결과는 render_page로 쪽 그림을 보고 확인한다 (crop으로 그 자리만 크게 볼 수 있다. 앱이 켜져 있어야 한다).
- 다 고친 뒤에는 open_in_wepdf로 결과를 열어 사용자가 확인하게 한다. 만든 글 상자·도장·고친 글자는 앱에서 그대로 다시 고칠 수 있다.`;

const pathProperty = (description) => ({ type: "string", description });
const outputProperty = pathProperty("저장할 새 파일 경로 (선택). 주지 않으면 원본 옆 '이름 (AI 수정).pdf'. 원본이나 이미 있는 파일에는 쓰지 않는다.");
const pagesProperty = (description) => ({ anyOf: [{ type: "string" }, { type: "array", items: { type: "integer", minimum: 1 } }], description });
const FONT_KEYS = ["noto", "pretendard", "barun", "squareneo", "maru", "myeongjo", "paperlogy", "pen", "d2coding"];
const FONT_HELP = "noto(본고딕, 기본), pretendard(프리텐다드), barun(나눔바른고딕), squareneo(나눔스퀘어 네오), maru(마루 부리 명조), myeongjo(나눔명조), paperlogy(페이퍼로지, 제목용), pen(나눔손글씨 펜), d2coding(D2Coding, 코드용 고정폭)";

const TOOLS = [
  {
    name: "list_pdfs",
    title: "PDF 목록",
    description: "AI가 볼 수 있는 PDF 폴더의 PDF 목록과 지금 wepdf에 열린 파일. 목록이 길면 끊고 이어 볼 from을 알려 준다.",
    inputSchema: {
      type: "object",
      properties: {
        folder: pathProperty("이 폴더만 본다 (선택). PDF 폴더 안이어야 한다."),
        from: { type: "integer", minimum: 1, description: "이 번째 PDF부터 (선택, 1부터). 목록이 길어 끊겼을 때 알려 준 값" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_open_pdfs",
    title: "wepdf에 열린 파일",
    description: "지금 wepdf 탭에 열린 PDF들. 지금 보는 탭과 그 탭에서 보고 있는 쪽, 저장하지 않은 고친 내용이 있는지 알려 준다. 사용자가 \"이 쪽\"이라고 하면 여기의 지금 보는 쪽이다.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "pdf_info",
    title: "PDF 정보",
    description: "쪽 수, 쪽마다 크기(pt)와 방향, 제목, wepdf로 넣은 것이 있는지.",
    inputSchema: { type: "object", properties: { path: pathProperty("PDF 경로. 절대 경로 또는 첫 번째 PDF 폴더 기준 상대 경로") }, required: ["path"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "read_pdf_text",
    title: "PDF 글 읽기",
    description:
      "쪽마다 글을 위에서 아래로 줄 토막(표는 칸마다)으로 읽는다. positions: true면 줄마다 자리(x, y, w, h pt)를 붙인다. wepdf로 넣은 글 상자는 [글 상자], PDF 양식 값은 [양식 칸], PDF 주석(메모)은 [메모]로 표시한다. " +
      "글이 아주 길면 쪽 단위로 끊고 이어서 읽을 pages를 알려 준다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        pages: pagesProperty('읽을 쪽 (선택, 1부터). 예: "1-3,5" 또는 [1, 2]. 주지 않으면 모든 쪽'),
        positions: { type: "boolean", description: "줄마다 자리를 붙인다 (글 상자·도장 자리를 정할 때)" },
      },
      required: ["path"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "search_pdfs",
    title: "PDF에서 찾기",
    description: "PDF 하나(path) 또는 PDF 폴더 전체에서 글을 찾는다 (대소문자 구분 없음). 파일, 쪽, 자리, 그 줄을 돌려준다.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "찾을 말" }, path: pathProperty("이 PDF에서만 찾는다 (선택)"), folder: pathProperty("이 폴더에서만 찾는다 (선택)") },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "merge_pdfs",
    title: "PDF 이어붙이기",
    description: "PDF 여러 개를 준 순서대로 이어 붙여 새 PDF로 저장한다.",
    inputSchema: {
      type: "object",
      properties: { paths: { type: "array", items: { type: "string" }, minItems: 2, description: "이어붙일 PDF 경로들 (이 순서대로)" }, output: outputProperty },
      required: ["paths"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "extract_pages",
    title: "쪽 골라 새 PDF",
    description: "고른 쪽만 준 순서대로 담은 새 PDF를 만든다. 나누기·쪽 순서 바꾸기에 쓴다 (예: \"3,1,2\"는 3쪽, 1쪽, 2쪽 순서).",
    inputSchema: {
      type: "object",
      properties: { path: pathProperty("PDF 경로"), pages: pagesProperty('담을 쪽과 순서 (1부터). 예: "1-3,5" 또는 "3,1,2"'), output: outputProperty },
      required: ["path", "pages"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "delete_pages",
    title: "쪽 지우기",
    description: "고른 쪽을 뺀 새 PDF를 만든다.",
    inputSchema: {
      type: "object",
      properties: { path: pathProperty("PDF 경로"), pages: pagesProperty('뺄 쪽 (1부터). 예: "2,4-5"'), output: outputProperty },
      required: ["path", "pages"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "rotate_pages",
    title: "쪽 돌리기",
    description: "고른 쪽을 돌린 새 PDF를 만든다. wepdf로 넣은 글 상자·도장도 쪽과 함께 돈다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        angle: { type: "integer", enum: [90, -90, 180], description: "90: 오른쪽(시계 방향), -90: 왼쪽, 180: 거꾸로" },
        pages: pagesProperty("돌릴 쪽 (선택, 1부터). 주지 않으면 모든 쪽"),
        output: outputProperty,
      },
      required: ["path", "angle"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "add_text",
    title: "글 상자 넣기",
    description:
      "쪽에 글 상자를 넣은 새 PDF를 만든다. 한글 글꼴을 PDF에 담는다. 줄은 \\n으로 나누고, width를 주면 그 너비(칸 너비)에 맞춰 줄을 바꾼다. " +
      "after_text를 주면 그 글(예: 신청서의 \"성명\") 바로 오른쪽 같은 줄에 넣는다 (x, y 대신). 양식 칸(AcroForm)이 있는 PDF는 fill_form이 낫다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        page: { type: "integer", minimum: 1, description: "쪽 (1부터)" },
        text: { type: "string", description: "넣을 글" },
        x: { type: "number", description: "글 상자 왼쪽 위 x (pt). after_text를 쓰면 주지 않는다" },
        y: { type: "number", description: "글 상자 왼쪽 위 y (pt, 아래로 커진다). after_text를 쓰면 주지 않는다" },
        after_text: { type: "string", description: "이 글 바로 오른쪽에 넣는다 (선택, 예: \"성명\"). page를 주지 않으면 처음 나오는 곳" },
        gap: { type: "number", description: "after_text 글과 띄울 거리 pt (기본 6)" },
        width: { type: "number", description: "이 너비(pt)에 맞춰 자동 줄바꿈 (선택). 칸 너비를 주면 칸 안에 들어간다. 앱에서 고쳐도 이 폭에 맞춰 다시 흐른다" },
        line_height: { type: "number", minimum: 0.8, maximum: 4, description: "줄 간격 (글자 크기의 배수, 선택, 기본 1.3)" },
        size: { type: "number", description: "글자 크기 pt (기본 12, after_text를 쓰면 그 글과 같은 크기)" },
        font: { type: "string", enum: FONT_KEYS, description: `글꼴: ${FONT_HELP}` },
        bold: { type: "boolean", description: "굵게 (나눔바른고딕은 굵게가 없다)" },
        color: { type: "string", description: '글자 색 "#000000" (기본 검정)' },
        align: { type: "string", enum: ["left", "center", "right"], description: "여러 줄일 때 맞춤" },
        output: outputProperty,
      },
      required: ["path", "text"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "list_stamps",
    title: "도장 목록",
    description: "사용자가 wepdf에 넣어 둔 도장·서명 그림 목록.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "add_stamp",
    title: "도장 찍기",
    description: "도장 목록의 도장(stamp), 그림 파일(image_path), 또는 base64 그림(image_base64)을 찍은 새 PDF를 만든다 (그림은 PNG·JPEG만, 다른 형식은 PNG로 바꿔서). 그래프·사진 넣기에도 쓴다. at_text를 주면 그 글(예: \"(인)\") 한가운데에 찍는다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        stamp: { type: "string", description: "도장 이름 (list_stamps). stamp와 image_path를 모두 주지 않으면 목록의 첫 도장" },
        image_path: pathProperty("찍을 그림 파일 (PNG·JPEG, 선택)"),
        image_base64: { type: "string", description: "찍을 그림을 base64로 (PNG·JPEG, 12MB까지, 선택). image_path와 함께 쓰지 않는다" },
        page: { type: "integer", minimum: 1, description: "쪽 (1부터). at_text를 쓸 때는 선택 (주지 않으면 처음 나오는 곳)" },
        at_text: { type: "string", description: "이 글 한가운데에 찍는다 (선택)" },
        x: { type: "number", description: "도장 왼쪽 위 x (pt, at_text를 쓰지 않을 때)" },
        y: { type: "number", description: "도장 왼쪽 위 y (pt, at_text를 쓰지 않을 때)" },
        width: { type: "number", description: "도장 너비 pt (기본 56). 높이는 그림 비율대로" },
        output: outputProperty,
      },
      required: ["path"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "images_to_pdf",
    title: "그림으로 새 PDF 만들기",
    description:
      "그림(PNG·JPEG) 여러 장으로 새 PDF를 만든다. 그림 한 장이 A4 한 쪽(그림 방향에 맞춰 가로·세로, 비율대로 꽉 맞춤). 경로(image_paths)나 base64(images_base64)로 준다. " +
      "WEBP·GIF·SVG 등은 PNG로 바꿔서 줘야 한다. 이미 있는 PDF에 넣으려면 insert_image_pages.",
    inputSchema: {
      type: "object",
      properties: {
        image_paths: { type: "array", items: { type: "string" }, description: "그림 파일 경로 (PNG·JPEG, AI가 볼 수 있는 폴더 안), 차례대로 한 쪽씩" },
        images_base64: { type: "array", items: { type: "string" }, description: "그림을 base64로 (data:image/png;base64,… 머리말은 있어도 없어도 된다). 한 장 12MB까지. image_paths 다음 쪽부터" },
        output: outputProperty,
      },
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "insert_image_pages",
    title: "그림 쪽 끼워 넣기",
    description: "기존 PDF의 after_page쪽 뒤에 그림(PNG·JPEG)마다 A4 쪽 하나씩 끼워 넣은 새 PDF를 만든다. after_page 0이면 맨 앞.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        after_page: { type: "integer", minimum: 0, description: "이 쪽 뒤에 넣는다 (0 = 맨 앞, 쪽 수 = 맨 뒤, 기본 0)" },
        image_paths: { type: "array", items: { type: "string" }, description: "그림 파일 경로 (PNG·JPEG)" },
        images_base64: { type: "array", items: { type: "string" }, description: "그림 base64 (PNG·JPEG)" },
        output: outputProperty,
      },
      required: ["path"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "add_shape",
    title: "도형 그리기",
    description:
      "쪽에 도형(사각형 rect·원 ellipse·선 line·화살표 arrow)을 그린 새 PDF를 만든다. 사각형·원은 왼쪽 위 x, y와 width, height, 선·화살표는 시작 x, y와 끝 x2, y2 (pt, 쪽 왼쪽 위가 0). " +
      "선 색(color)·굵기(line_width)·채우기(fill)·투명도(opacity). 앱에서 다시 열어 고칠 수 있다. 자리는 read_pdf_text의 positions로 본다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        page: { type: "integer", minimum: 1, description: "쪽 (1부터)" },
        shape: { type: "string", enum: ["rect", "ellipse", "line", "arrow"], description: "도형 종류" },
        x: { type: "number", description: "왼쪽 위 x (선·화살표는 시작점 x), pt" },
        y: { type: "number", description: "왼쪽 위 y (선·화살표는 시작점 y), pt" },
        width: { type: "number", description: "너비 pt (사각형·원)" },
        height: { type: "number", description: "높이 pt (사각형·원)" },
        x2: { type: "number", description: "끝점 x (선·화살표)" },
        y2: { type: "number", description: "끝점 y (선·화살표)" },
        color: { type: "string", description: '선 색 "#c92a2a" (기본 빨강)' },
        line_width: { type: "number", description: "선 굵기 pt (기본 1.5, 사각형·원은 0이면 선 없음)" },
        fill: { type: "string", description: '채우기 색 "#ffe066" (사각형·원, 없으면 비움)' },
        opacity: { type: "number", description: "투명도 0.05~1 (기본 1)" },
        output: outputProperty,
      },
      required: ["path", "page", "shape"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "add_chart",
    title: "차트(그래프) 넣기",
    description:
      "쪽에 막대(bar)·꺾은선(line) 차트를 그려 넣은 새 PDF를 만든다. 축·눈금·범례·값 글자를 도형과 글 상자로 조립하므로 글자가 선명하고 앱에서 하나씩 고칠 수 있다. " +
      "labels(가로축 항목)와 series(계열별 values)를 준다. 원 차트는 아직 없다. 그림으로 이미 만든 그래프는 add_stamp(image_path·image_base64)로 넣는다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        page: { type: "integer", minimum: 1, description: "쪽 (1부터)" },
        chart: { type: "string", enum: ["bar", "line"], description: "bar(막대, 기본) 또는 line(꺾은선)" },
        title: { type: "string", description: "차트 제목 (선택)" },
        labels: { type: "array", items: { type: "string" }, description: '항목 이름 (1~24개). 예: ["1월","2월","3월"]' },
        series: {
          type: "array",
          description: '계열 1~6개. 예: [{"name":"매출","values":[10,20,15]}]. values 개수는 labels와 같아야 한다',
          items: { type: "object", properties: { name: { type: "string" }, values: { type: "array", items: { type: "number" } } }, required: ["values"] },
        },
        x: { type: "number", description: "차트 왼쪽 위 x (pt)" },
        y: { type: "number", description: "차트 왼쪽 위 y (pt)" },
        width: { type: "number", description: "너비 pt (기본 360)" },
        height: { type: "number", description: "높이 pt (기본 240)" },
        colors: { type: "array", items: { type: "string" }, description: '계열 색 ["#1c4ed8", …] (선택)' },
        size: { type: "number", description: "글자 크기 pt (기본 10)" },
        output: outputProperty,
      },
      required: ["path", "page", "labels", "series", "x", "y"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "list_items",
    title: "덧붙인 것 목록",
    description: "wepdf로 덧붙인 것(글 상자·그림·도장·도형·펜)의 번호·종류·자리 목록. 각 줄 끝의 차례는 겹쳤을 때 위아래 순서(1이 맨 뒤, 큰 수가 맨 앞)다. edit_item이 이 번호로 옮기거나 지우거나 차례를 바꾼다. 원래 PDF 안의 글자·그림은 나오지 않는다.",
    inputSchema: { type: "object", properties: { path: pathProperty("PDF 경로"), page: { type: "integer", minimum: 1, description: "이 쪽만 (선택)" } }, required: ["path"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "edit_item",
    title: "덧붙인 것 옮기기·지우기·차례 바꾸기",
    description: "list_items의 번호로 덧붙인 것을 옮기거나(x, y), 크기를 바꾸거나(width, height: 그림·사각형·원만), 지우거나(delete: true), 겹친 것의 차례를 바꾼(order: front 맨 앞·back 맨 뒤·forward 한 칸 앞·backward 한 칸 뒤) 새 PDF를 만든다. 옮기기와 order는 함께 줄 수 있다. 원본은 그대로다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        item: { type: "string", description: "list_items가 알려 준 번호" },
        delete: { type: "boolean", description: "true면 지운다" },
        x: { type: "number", description: "새 왼쪽 위 x (pt)" },
        y: { type: "number", description: "새 왼쪽 위 y (pt)" },
        width: { type: "number", description: "새 너비 pt" },
        height: { type: "number", description: "새 높이 pt" },
        order: { type: "string", enum: ["front", "back", "forward", "backward"], description: "겹친 차례: front 맨 앞으로, back 맨 뒤로, forward 한 칸 앞으로, backward 한 칸 뒤로" },
        output: outputProperty,
      },
      required: ["path", "item"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "add_page_numbers",
    title: "쪽 번호 넣기",
    description: "모든 쪽에 쪽 번호 글 상자를 넣은 새 PDF를 만든다. 전에 wepdf로 넣은 쪽 번호는 바꾼다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        format: { type: "string", enum: ["plain", "dash", "total", "korean"], description: 'plain: "1", dash: "- 1 -", total: "1 / 10", korean: "1쪽"' },
        position: { type: "string", enum: ["bottom-center", "bottom-right", "bottom-left", "top-center", "top-right"], description: "자리 (기본 아래 가운데)" },
        start: { type: "integer", minimum: 1, description: "시작 번호 (기본 1)" },
        size: { type: "number", description: "글자 크기 pt (기본 10)" },
        margin: { type: "number", description: "쪽 가장자리에서 떨어진 거리 pt (기본 28)" },
        font: { type: "string", enum: FONT_KEYS, description: `글꼴: ${FONT_HELP}` },
        skip_first: { type: "boolean", description: "첫 쪽(표지)은 빼고 번호를 매긴다" },
        output: outputProperty,
      },
      required: ["path"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "list_form_fields",
    title: "양식 칸 보기",
    description:
      "PDF 양식(AcroForm)의 칸 목록: 칸 이름, 종류(글·체크·하나 고르기·목록), 지금 값, 고를 것, 쪽과 자리, 꼭 채울 칸·읽기 전용. " +
      "양식 칸이 없는 PDF면 글 상자로 채우는 방법을 알려 준다. 넣은 값은 read_pdf_text에 나오지 않으니 양식 값은 이것으로 본다. 칸이 아주 많으면 끊고 이어 볼 from을 알려 준다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        from: { type: "integer", minimum: 1, description: "이 번째 칸부터 (선택, 1부터). 칸이 많아 끊겼을 때 알려 준 값" },
      },
      required: ["path"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "fill_form",
    title: "양식 칸 채우기",
    description:
      "PDF 양식(AcroForm) 칸에 값을 넣은 새 PDF를 만든다. 칸 모양도 새로 그려 다른 PDF 프로그램에서도 보이고, 한글도 된다. " +
      "글 칸은 글, 체크 칸은 true/false, 하나 고르기·목록은 list_form_fields의 '고를 것' 중 하나(여러 개 고르기 목록은 배열)를 준다. 칸 이름이 틀리면 저장하지 않고 있는 칸을 알려 준다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        values: {
          type: "object",
          description: '칸 이름 → 값. 예: { "성명": "홍길동", "생년월일": "1990-01-01", "동의": true, "성별": "남" }',
          additionalProperties: { anyOf: [{ type: "string" }, { type: "boolean" }, { type: "number" }, { type: "array", items: { type: "string" } }] },
        },
        font: { type: "string", enum: FONT_KEYS, description: `한글 등을 그릴 글꼴: ${FONT_HELP}` },
        output: outputProperty,
      },
      required: ["path", "values"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "replace_text",
    title: "원래 글자 고치기",
    description:
      "PDF에 원래 있던 글(또는 wepdf로 넣은 글 상자)에서 find를 replace로 바꾼 새 PDF를 만든다. 원래 글자를 PDF에서 지우고 같은 자리·크기·색·글꼴로 그 줄을 다시 쓴다. " +
      "find가 여러 곳에 있으면 page로 좁히거나 all: true를 준다. 한 줄 안의 글만 바꿀 수 있다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        find: { type: "string", description: "바꿀 글 (read_pdf_text로 읽은 글 그대로, 띄어쓰기 포함, 대소문자 구분 없음)" },
        replace: { type: "string", description: "새 글 (지우려면 빈 글)" },
        page: { type: "integer", minimum: 1, description: "이 쪽에서만 (선택)" },
        all: { type: "boolean", description: "찾은 곳을 모두 바꾼다 (기본 false: 한 곳만 있어야 한다)" },
        output: outputProperty,
      },
      required: ["path", "find", "replace"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "request_folder_access",
    title: "폴더 보기 허락받기",
    description:
      "AI가 볼 수 있는 폴더 밖의 PDF를 다뤄야 할 때 쓴다. 켜져 있는 wepdf 창에 'AI가 이 폴더를 보려고 해요 [허락] [거절]' 창을 띄우고, 사용자가 허락하면 그 폴더를 AI가 볼 PDF 폴더에 더한다. " +
      "파일 경로를 주면 그 파일이 든 폴더를 묻는다. 이미 볼 수 있으면 바로 알려 준다. 사용자가 답할 때까지 최대 50초쯤 기다리고, 그 안에 답이 없으면 묻는 창은 그대로 두고 다시 불러 확인하라고 알린다. " +
      "wepdf가 꺼져 있으면 켜 달라고 사용자에게 말해야 한다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("볼 폴더 또는 그 안의 파일 (절대 경로)"),
        reason: { type: "string", description: "사용자에게 보일 까닭 (선택, 짧게). 예: \"신청서.pdf에 도장을 찍으려고\"" },
      },
      required: ["path"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "render_page",
    title: "쪽 그림 보기",
    description:
      "PDF 쪽 하나를 PNG 그림으로 보여 준다 (화면과 같은 모양: 글 상자·도장·양식 칸 포함). 도장·글 상자가 제자리에 들어갔는지, 원래 글자 고치기가 자연스러운지 눈으로 확인할 때 쓴다. " +
      "crop으로 쪽의 일부만 크게 볼 수 있다. 켜져 있는 wepdf가 그리므로 앱이 꺼져 있으면 먼저 open_in_wepdf로 연다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("PDF 경로"),
        page: { type: "integer", minimum: 1, description: "쪽 (1부터, 기본 1)" },
        crop: {
          type: "object",
          description: "잘라 볼 곳 (선택, pt, 쪽 왼쪽 위가 0). 예: 도장 자리 { x: 400, y: 700, w: 120, h: 80 }",
          properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } },
          required: ["x", "y", "w", "h"],
        },
        size: { type: "integer", minimum: 200, maximum: 2000, description: "그림의 긴 변 px (기본 1400)" },
      },
      required: ["path"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "open_in_wepdf",
    title: "wepdf에서 열기",
    description: "PDF를 wepdf 탭으로 연다 (꺼져 있으면 켠다). 고친 결과를 사용자에게 보여 줄 때 쓴다. page를 주면 그 쪽을 보여 준다. 탭이 실제로 열렸는지 확인해서 알려 준다.",
    inputSchema: {
      type: "object",
      properties: { path: pathProperty("PDF 경로"), page: { type: "integer", minimum: 1, description: "보여 줄 쪽 (선택, 1부터). 고친 쪽을 바로 보이게 할 때" } },
      required: ["path"],
    },
    annotations: { readOnlyHint: true },
  },
];

// 도구 결과 글 하나의 상한. AI 앱이 받는 한도(Claude Code 기본 25,000토큰)를 넘으면 결과를 통째로 버린다.
// 도구마다 쪽·from으로 나눠 읽게 하고(pdfTools.mjs MAX_CHARS), 여기서는 그래도 넘친 글(아주 긴 오류 등)을 줄 경계에서 자른다.
const RESULT_LIMIT = 24_000;

/** RESULT_LIMIT을 넘는 글은 줄 경계에서 자르고 좁혀 부르는 법을 덧붙인다 */
const limitText = (text) => {
  if (typeof text !== "string" || text.length <= RESULT_LIMIT) return text;
  const tail = (shown, total) =>
    `\n… (결과가 길어서 ${total.toLocaleString("en-US")}자 중 앞 ${shown.toLocaleString("en-US")}자만 보였어요. path·folder·pages·from으로 좁혀 다시 불러 주세요.)`;
  const room = RESULT_LIMIT - tail(RESULT_LIMIT, text.length).length;
  const cut = text.lastIndexOf("\n", room);
  const head = text.slice(0, cut > room / 2 ? cut : room);
  return `${head}${tail(head.length, text.length)}`;
};

/** 결과의 글(content의 text)마다 limitText. 그림은 그대로 */
const limitResult = (result) =>
  result && Array.isArray(result.content)
    ? { ...result, content: result.content.map((item) => (item?.type === "text" ? { ...item, text: limitText(item.text) } : item)) }
    : result;

const parseArgs = (argv) => {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--user-data") options.userDataDir = argv[(index += 1)];
    else if (argv[index] === "--app") options.appDir = argv[(index += 1)];
  }
  return options;
};

/** PDF를 wepdf에서 연다(앱을 새로 띄운다). 이미 켜져 있으면 켜진 앱이 받아 탭으로 연다 (second-instance). */
const openInApp = (filePath, { appDir }) => {
  if (!process.versions.electron) throw new Error("wepdf 실행 파일로 띄운 연결에서만 열 수 있어요.");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, appDir ? [appDir, filePath] : [filePath], { detached: true, stdio: "ignore", env });
  child.on("error", () => {});
  child.unref();
};

/**
 * @param {{ userDataDir: string, appDir?: string, write: (message) => void, bridge?: object, askTimeoutMs?: number, openWaitMs?: number }} options
 *   bridge·askTimeoutMs: 시험에서 가짜 앱 통로와 짧은 기다림을 줄 때
 */
const createServer = ({ userDataDir, appDir, write, bridge, askTimeoutMs, openWaitMs = 20_000 }) => {
  // PDF 엔진·pdf.js는 처음 쓸 때 읽는다 (initialize·tools/list는 바로 답한다)
  let loading = null;
  const load = () => {
    if (!loading) {
      loading = import(pathToFileURL(path.join(APP_ROOT, "desktop/mcp/pdfTools.mjs")).href).then((module) => ({
        module,
        api: module.createPdfTools({ userDataDir, ...(bridge ? { bridge } : {}), ...(askTimeoutMs ? { askTimeoutMs } : {}) }),
      }));
      loading.catch(() => {
        loading = null;
      });
    }
    return loading;
  };

  /** 진행 알림 (요청에 progressToken이 있을 때만). 오래 걸리는 도구가 AI 앱에 아직 일하고 있다고 알린다 */
  const progressFor = (token) =>
    token === undefined || token === null
      ? () => {}
      : (progress, total, message) =>
          write({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress, ...(total ? { total } : {}), ...(message ? { message } : {}) } });

  /** 열었는지 ai-session.json으로 확인한다 (앱을 새로 띄운 경우, 최대 waitMs) */
  const waitUntilOpen = async (api, filePath, waitMs) => {
    const until = Date.now() + waitMs;
    const same = (a, b) => (process.platform === "linux" ? a === b : String(a).toLowerCase() === String(b).toLowerCase());
    while (Date.now() < until) {
      if (api.openDocuments().some((doc) => doc.path && same(path.resolve(doc.path), filePath))) return true;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return false;
  };

  const openInWenote = async (api, args) => {
    const filePath = api.resolveInput(args?.path);
    const name = path.basename(filePath);
    // 켜져 있으면 통로로 부탁한다 (열렸는지 바로 안다)
    const page = Number.isInteger(args?.page) && args.page > 0 ? args.page : null;
    if (await api.bridge.current()) {
      const result = await api.bridge.call("open", { path: filePath, ...(page ? { page } : {}) }, { timeout: 60_000 });
      return result?.already
        ? `'${name}'은(는) 이미 wepdf 탭에 열려 있어서 그 탭을 앞으로 가져왔어요.${result.dirty ? " 저장하지 않은 고친 내용이 있는 탭이라 디스크의 새 내용으로 바꾸지 않았어요." : ""}`
        : `wepdf 탭으로 '${name}'을(를) 열었어요${page ? ` (${page}쪽)` : ""}.`;
    }
    openInApp(filePath, { appDir });
    return (await waitUntilOpen(api, filePath, openWaitMs))
      ? `wepdf를 켜서 '${name}'을(를) 열었어요.`
      : `wepdf를 켜는 중이에요. 잠시 뒤 get_open_pdfs로 '${name}'이(가) 열렸는지 확인할 수 있어요.`;
  };

  const runTool = async ({ name, arguments: args = {}, _meta: meta } = {}) => {
    if (!TOOLS.some((tool) => tool.name === name)) return { content: [{ type: "text", text: `알 수 없는 도구: ${name}` }], isError: true };
    let module;
    try {
      const loaded = await load();
      module = loaded.module;
      const { api } = loaded;
      if (name === "open_in_wepdf") return { content: [{ type: "text", text: await openInWenote(api, args) }] };
      const result = await api.tools[name](args || {}, { progress: progressFor(meta?.progressToken) });
      // 그림을 돌려주는 도구(render_page)는 content를 그대로
      return typeof result === "string" ? { content: [{ type: "text", text: result }] } : result;
    } catch (error) {
      // 사용자가 고칠 수 있는 문제(경로·쪽 번호·이미 있는 파일)는 AI에게 그대로 알린다
      const known = module && (error instanceof module.ToolError || error?.name === "BridgeError" || error?.constructor?.name === "BridgeError");
      if (!known) process.stderr.write(`[wepdf-mcp] ${name}: ${error.stack || error}\n`);
      return { content: [{ type: "text", text: known ? error.message : `처리하지 못했어요. ${error.message}` }], isError: true };
    }
  };

  // 어느 도구든 결과 글이 RESULT_LIMIT을 넘지 않게 한다
  const callTool = async (params) => limitResult(await runTool(params));

  const methods = {
    initialize: ({ protocolVersion } = {}) => ({
      protocolVersion: PROTOCOL_VERSIONS.includes(protocolVersion) ? protocolVersion : PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS,
    }),
    ping: () => ({}),
    "tools/list": () => ({ tools: TOOLS }),
    "tools/call": callTool,
  };

  /** 메시지 하나를 처리한다. 요청이면 답을 쓰고, 알림(id 없음)은 답하지 않는다. */
  const handle = async (message) => {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") {
      write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
      return;
    }
    const { id, method, params } = message;
    const isRequest = id !== undefined && id !== null;
    if (!method) return; // 클라이언트가 보낸 답 (이 서버는 요청을 보내지 않는다)
    const run = Object.hasOwn(methods, method) ? methods[method] : null;
    if (!run) {
      if (isRequest) write({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
      return;
    }
    try {
      const result = await run(params);
      if (isRequest) write({ jsonrpc: "2.0", id, result });
    } catch (error) {
      if (isRequest) write({ jsonrpc: "2.0", id, error: { code: -32603, message: error.message } });
    }
  };

  return { handle };
};

const main = () => {
  const options = parseArgs(process.argv.slice(2));
  if (!options.userDataDir) {
    process.stderr.write("[wepdf-mcp] --user-data <폴더>가 필요해요.\n");
    process.exit(2);
  }
  // pdf.js가 표준 출력에 경고를 쓰지 않게 한다 (표준 출력은 프로토콜 전용)
  console.log = (...items) => process.stderr.write(`${items.join(" ")}\n`);
  console.warn = console.log;
  console.info = console.log;
  const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const server = createServer({ ...options, userDataDir: path.resolve(options.userDataDir), write });
  // 같은 파일을 두 번 고칠 때 이름이 겹치지 않게 순서대로 처리한다
  let pending = Promise.resolve();
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    for (const item of Array.isArray(message) ? message : [message]) pending = pending.then(() => server.handle(item));
  });
  lines.on("close", () =>
    pending.then(() => {
      process.exitCode = 0;
    })
  );
};

if (require.main === module) main();

module.exports = { RESULT_LIMIT, TOOLS, createServer, limitText };
