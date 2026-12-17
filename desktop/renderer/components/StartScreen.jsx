// 빈 탭: PDF 열기, 그림으로 PDF 만들기, 최근 파일. 파일을 끌어다 놓아도 연다.
import Icon from "./Icon.jsx";

const fileName = (filePath) => filePath.split(/[\\/]/).pop();
const folderOf = (filePath) => filePath.split(/[\\/]/).slice(0, -1).join("\\");
// 최근 파일은 경로(데스크톱) 또는 { path, name, folder }(웹: web/client/doc/bridge.js)
const recentOf = (entry) => (typeof entry === "string" ? { path: entry, name: fileName(entry), folder: folderOf(entry) } : entry);
const web = !!window.wenotePdf?.web;

const StartScreen = ({ recentFiles, onOpen, onOpenPath, onImages, onMerge }) => (
  <main className="start">
    <div className="start-card">
      <h1 className="start-title">wepdf</h1>
      <p className="start-lead">
        {web ? "브라우저에서 PDF를 고쳐요. " : ""}원래 글자를 바로 고치고, 쪽을 정리하고, 여러 PDF를 이어 붙이고, 도장을 찍어요.
        {web ? "" : " Claude Desktop·Claude Code·ChatGPT와 연결하면 AI에게 맡길 수도 있어요."}
      </p>
      <div className="start-actions">
        <button type="button" className="button primary large" onClick={onOpen}>
          <Icon name="folder-open" />
          PDF 열기
        </button>
        <button type="button" className="button large" onClick={onMerge}>
          <Icon name="queue-list" />
          PDF 이어붙이기
        </button>
        <button type="button" className="button large" onClick={onImages}>
          <Icon name="photo" />
          그림으로 PDF 만들기
        </button>
      </div>
      <p className="start-drop">PDF나 그림 파일을 이 창에 끌어다 놓아도 열려요.</p>
      {recentFiles?.length > 0 && (
        <section className="start-recent">
          <h2>최근 파일</h2>
          <ul>
            {recentFiles.map(recentOf).map((recent) => (
              <li key={recent.path}>
                <button type="button" onClick={() => onOpenPath(recent.path)} title={web ? recent.name : recent.path}>
                  <Icon name="document-text" size="1.1em" />
                  <span className="recent-name">{recent.name}</span>
                  <span className="recent-folder">{recent.folder}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  </main>
);

export default StartScreen;
