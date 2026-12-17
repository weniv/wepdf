// 웹판 빌드에서 Node 모듈(node:fs, node:path, subset-font)의 자리. desktop/pdf는 Node에서만 그것을 부른다
// (desktop/pdf/fonts.cjs nodePlatform). 브라우저에서는 engine/worker.js가 글꼴 읽기·줄이기를 따로 준다.
export default {};
