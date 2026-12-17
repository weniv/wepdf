// pdf-lib으로 PDF를 읽고 쓸 때의 설정. 저장·되살리기·글자 고치기·미리 그리기·AI 연결·웹 서버가 모두 이것을 쓴다.
//
// pdf-lib은 기본으로 객체 100개(읽기)·200개(쓰기)마다 한 번씩 쉬어(setTimeout) 다른 일을 돌린다.
// 한 번 쉴 때마다 몇 ms씩 걸려 큰 PDF는 읽고 쓰는 데 수십 배 느려진다 (35MB 53쪽 PDF를 그대로 저장: 12초 → 1.4초,
// 1844쪽 PDF: 15초 → 0.9초). 5000개마다 쉬면 거의 쉬지 않을 때만큼 빠르고, 아주 큰 PDF에서도 메인 프로세스가
// 한 번에 오래 멈추지 않는다.
const { PDFDocument } = require("pdf-lib");

const OBJECTS_PER_TICK = 5000;

/** PDF 바이트를 pdf-lib 문서로 (문서 정보는 바꾸지 않는다) */
const loadPdf = (bytes, options = {}) => PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: OBJECTS_PER_TICK, ...options });

/** doc.save에 넘길 기본값 */
const SAVE_OPTIONS = Object.freeze({ updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: OBJECTS_PER_TICK });

module.exports = { loadPdf, SAVE_OPTIONS, OBJECTS_PER_TICK };
