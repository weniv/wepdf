// PDF 이어붙이기: 고른 PDF·그림의 순서를 정하고 위에서부터 차례로 이어 붙인다.
// 열린 문서가 있으면 그 끝에 붙이고, 빈 탭이면 새 PDF를 만든다.
import { useState } from "react";
import Icon from "./Icon.jsx";
import { Dialog } from "./Controls.jsx";

const MergeDialog = ({ files: initial, mode, onAddMore, onConfirm, onClose }) => {
  const [files, setFiles] = useState(initial);
  const move = (index, step) =>
    setFiles((list) => {
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(Math.max(0, Math.min(next.length, index + step)), 0, item);
      return next;
    });
  const add = async () => {
    const more = await onAddMore();
    if (more?.length) setFiles((list) => [...list, ...more]);
  };
  return (
    <Dialog
      title="PDF 이어붙이기"
      width={520}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button" onClick={add}>
            <Icon name="plus" size="1.1em" />
            파일 더하기…
          </button>
          <span className="dialog-actions-spacer" />
          <button type="button" className="button" onClick={onClose}>
            취소
          </button>
          <button type="button" className="button primary" disabled={!files.length} onClick={() => onConfirm(files)}>
            이어붙이기
          </button>
        </>
      }
    >
      <p>{mode === "append" ? "지금 문서의 끝에 위에서부터 차례로 붙여요." : "위에서부터 차례로 이어 붙여 새 PDF를 만들어요."}</p>
      <ol className="merge-list">
        {files.map((file, index) => (
          <li key={file.key} className="merge-item">
            <span className="merge-number">{index + 1}</span>
            <Icon name={file.kind === "image" ? "photo" : "document-text"} size="1.1em" />
            <span className="merge-name" title={file.name}>
              {file.name}
            </span>
            <button type="button" className="icon-button" title="위로" aria-label={`${file.name} 위로`} disabled={index === 0} onClick={() => move(index, -1)}>
              <Icon name="chevron-up" size="1.1em" />
            </button>
            <button type="button" className="icon-button" title="아래로" aria-label={`${file.name} 아래로`} disabled={index === files.length - 1} onClick={() => move(index, 1)}>
              <Icon name="chevron-down" size="1.1em" />
            </button>
            <button type="button" className="icon-button" title="빼기" aria-label={`${file.name} 빼기`} onClick={() => setFiles((list) => list.filter((item) => item !== file))}>
              <Icon name="x-mark" size="1.1em" />
            </button>
          </li>
        ))}
      </ol>
      <p className="dialog-note">붙인 뒤에도 쪽 목록에서 끌어 순서를 바꾸거나 쪽을 지울 수 있어요.</p>
    </Dialog>
  );
};

export default MergeDialog;
