// Claude Code(터미널) 연결의 wepdf 몫: 서버 이름과 앱 이름만 정한다. 나머지는 가족 앱 공통 claudeCode.cjs에 있다.
module.exports = require("./claudeCode.cjs").createClaudeCode({ serverName: "wepdf", appName: "wepdf" });
