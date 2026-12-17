// 대화 상자들: 쪽 번호 넣기, 암호 묻기·걸기·빼기, 단축키, 서명 그리기
import { useEffect, useRef, useState } from "react";
import { Dialog, NumberField } from "./Controls.jsx";
import { FORMATS, POSITIONS } from "../lib/pageNumbers.js";
import { FONTS } from "../lib/fontList.js";
import { TOOLS } from "../lib/tools.js";

export const PageNumberDialog = ({ initial, hasNumbers, onApply, onRemove, onClose }) => {
  const [options, setOptions] = useState(initial);
  const set = (key) => (value) => setOptions((previous) => ({ ...previous, [key]: value }));
  return (
    <Dialog
      title="쪽 번호 넣기"
      onClose={onClose}
      actions={
        <>
          {hasNumbers && (
            <button type="button" className="button" onClick={onRemove}>
              쪽 번호 빼기
            </button>
          )}
          <span className="dialog-actions-spacer" />
          <button type="button" className="button" onClick={onClose}>
            취소
          </button>
          <button type="button" className="button primary" onClick={() => onApply(options)}>
            넣기
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label htmlFor="pn-position">자리</label>
        <select id="pn-position" value={options.position} onChange={(event) => set("position")(event.target.value)}>
          {Object.entries(POSITIONS).map(([key, item]) => (
            <option key={key} value={key}>
              {item.label}
            </option>
          ))}
        </select>
        <label htmlFor="pn-format">모양</label>
        <select id="pn-format" value={options.format} onChange={(event) => set("format")(event.target.value)}>
          {Object.entries(FORMATS).map(([key, item]) => (
            <option key={key} value={key}>
              {item.label}
            </option>
          ))}
        </select>
        <span>시작 번호</span>
        <NumberField value={options.start} onChange={set("start")} min={0} max={9999} label="시작 번호" />
        <span>글자 크기</span>
        <NumberField value={options.size} onChange={set("size")} min={5} max={48} unit="pt" label="쪽 번호 글자 크기" />
        <span>가장자리에서</span>
        <NumberField value={options.margin} onChange={set("margin")} min={4} max={200} step={2} unit="pt" label="가장자리에서 떨어진 거리" />
        <label htmlFor="pn-font">글꼴</label>
        <select id="pn-font" value={options.font} onChange={(event) => set("font")(event.target.value)}>
          {Object.entries(FONTS).map(([key, font]) => (
            <option key={key} value={key}>
              {font.label}
            </option>
          ))}
        </select>
        <span />
        <label className="check">
          <input type="checkbox" checked={options.skipFirst} onChange={(event) => set("skipFirst")(event.target.checked)} />
          첫 쪽(표지)에는 넣지 않기
        </label>
      </div>
      <p className="dialog-note">넣은 번호는 글 상자라서 하나씩 옮기거나 고칠 수 있어요. 다시 넣으면 앞의 번호를 바꿔요.</p>
    </Dialog>
  );
};

const PAD_WIDTH = 520;
const PAD_HEIGHT = 200;
const PAD_SCALE = 3;

/** 서명 그리기: 투명 바탕에 그린 서명을 둘레만 남겨 PNG로 돌려준다 (onSave(bytes)) */
export const SignatureDialog = ({ onSave, onClose }) => {
  const canvasRef = useRef(null);
  const drawing = useRef(null);
  const [empty, setEmpty] = useState(true);
  const [color, setColor] = useState("#111111");

  useEffect(() => {
    const canvas = canvasRef.current;
    canvas.width = PAD_WIDTH * PAD_SCALE;
    canvas.height = PAD_HEIGHT * PAD_SCALE;
  }, []);

  const pointOf = (event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    return [((event.clientX - rect.left) / rect.width) * canvasRef.current.width, ((event.clientY - rect.top) / rect.height) * canvasRef.current.height];
  };
  const context = () => {
    const ctx = canvasRef.current.getContext("2d");
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2.6 * PAD_SCALE;
    return ctx;
  };
  const onDown = (event) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointOf(event);
    drawing.current = point;
    const ctx = context();
    ctx.beginPath();
    ctx.arc(point[0], point[1], ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    setEmpty(false);
  };
  const onMove = (event) => {
    if (!drawing.current) return;
    const point = pointOf(event);
    const ctx = context();
    ctx.beginPath();
    ctx.moveTo(...drawing.current);
    ctx.lineTo(...point);
    ctx.stroke();
    drawing.current = point;
  };
  const onUp = () => {
    drawing.current = null;
  };
  const clear = () => {
    const canvas = canvasRef.current;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    setEmpty(true);
  };
  const save = () => {
    const canvas = canvasRef.current;
    const { data, width, height } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    let [x0, y0, x1, y1] = [width, height, 0, 0];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (data[(y * width + x) * 4 + 3] > 8) {
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
      }
    }
    if (x1 <= x0 || y1 <= y0) return;
    const pad = 6 * PAD_SCALE;
    const crop = document.createElement("canvas");
    crop.width = Math.min(width, x1 - x0 + pad * 2);
    crop.height = Math.min(height, y1 - y0 + pad * 2);
    crop.getContext("2d").drawImage(canvas, x0 - pad, y0 - pad, crop.width, crop.height, 0, 0, crop.width, crop.height);
    crop.toBlob(async (blob) => onSave(new Uint8Array(await blob.arrayBuffer())), "image/png");
  };

  return (
    <Dialog
      title="서명 그리기"
      width={580}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button" onClick={clear} disabled={empty}>
            지우고 다시
          </button>
          <span className="dialog-actions-spacer" />
          <button type="button" className="button" onClick={onClose}>
            취소
          </button>
          <button type="button" className="button primary" onClick={save} disabled={empty}>
            도장 목록에 넣고 찍기
          </button>
        </>
      }
    >
      <div className="signature-colors" role="group" aria-label="서명 색">
        {[
          ["#111111", "검정"],
          ["#1c3fa8", "파랑"],
          ["#c92a2a", "빨강"],
        ].map(([value, label]) => (
          <button key={value} type="button" className={`swatch${color === value ? " is-active" : ""}`} style={{ background: value }} title={label} aria-label={label} onClick={() => setColor(value)} />
        ))}
      </div>
      <canvas
        ref={canvasRef}
        className="signature-pad"
        style={{ width: PAD_WIDTH, height: PAD_HEIGHT }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        aria-label="서명을 그리는 곳"
      />
      <p className="dialog-note">마우스나 펜으로 서명하세요. 바탕은 투명하게 저장되어 글자 위에 찍어도 글자가 보여요.</p>
    </Dialog>
  );
};

export const PasswordDialog =({ name, retry, onSubmit, onCancel }) => {
  const [password, setPassword] = useState("");
  return (
    <Dialog
      title="암호가 걸린 PDF"
      onClose={onCancel}
      actions={
        <>
          <button type="button" className="button" onClick={onCancel}>
            취소
          </button>
          <button type="button" className="button primary" onClick={() => onSubmit(password)}>
            열기
          </button>
        </>
      }
    >
      <p>{retry ? "암호가 맞지 않아요. 다시 넣어 주세요." : `'${name}'을(를) 열려면 암호가 필요해요.`}</p>
      <input
        type="password"
        className="text-input"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && onSubmit(password)}
        aria-label="암호"
      />
      <p className="dialog-note">암호를 넣으면 보고 고칠 수 있어요. 고친 내용을 저장하면 같은 암호로 다시 잠가요.</p>
    </Dialog>
  );
};

/** 암호 걸어 저장: 여는 암호를 두 번 넣는다 */
export const SetPasswordDialog = ({ onSubmit, onCancel }) => {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [tried, setTried] = useState(false);
  const problem = !password ? "암호를 넣어 주세요." : password !== confirm ? "두 암호가 달라요." : "";
  const submit = () => {
    setTried(true);
    if (!problem) onSubmit(password);
  };
  return (
    <Dialog
      title="암호 걸어 저장"
      onClose={onCancel}
      actions={
        <>
          <button type="button" className="button" onClick={onCancel}>
            취소
          </button>
          <button type="button" className="button primary" onClick={submit}>
            저장할 곳 고르기
          </button>
        </>
      }
    >
      <p>PDF를 열 때 넣을 암호를 정해요. 암호를 모르면 아무도 열 수 없으니 꼭 기억해 두세요.</p>
      <input
        type="password"
        className="text-input"
        value={password}
        autoFocus
        onChange={(event) => setPassword(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && submit()}
        aria-label="암호"
        placeholder="암호"
      />
      <input
        type="password"
        className="text-input"
        value={confirm}
        onChange={(event) => setConfirm(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && submit()}
        aria-label="암호 다시"
        placeholder="암호 다시"
      />
      {tried && problem && <p className="dialog-note is-error">{problem}</p>}
      <p className="dialog-note">AES-256으로 잠가 새 파일로 저장해요. 원래 파일은 그대로예요. 이 탭에서 다시 저장하면 같은 암호로 잠가요.</p>
    </Dialog>
  );
};

/** '암호 빼고 저장' 전에 한 번 묻는다. 기본 단추(처음 고른 단추·Enter)는 취소다 */
export const RemovePasswordDialog = ({ onSubmit, onCancel }) => (
  <Dialog
    title="암호 빼고 저장"
    onClose={onCancel}
    actions={
      <>
        <button type="button" className="button primary" onClick={onCancel}>
          취소
        </button>
        <button type="button" className="button" onClick={onSubmit}>
          암호 빼고 저장할 곳 고르기
        </button>
      </>
    }
  >
    <p>암호를 빼고 저장하면 누구나 열 수 있어요.</p>
    <p className="dialog-note">새 파일로만 저장하고 원래 파일은 그대로예요. 이 탭에서 다시 저장하면 지금처럼 암호를 걸어요.</p>
  </Dialog>
);

const mod = window.wenotePdf?.platform === "darwin" ? "Cmd" : "Ctrl";
// 웹에서는 브라우저가 Ctrl+N·Ctrl+W를 내주지 않아 다른 글쇠를 쓴다 (web/client/shared/keys.js)
const tabKeys = window.wenotePdf?.shortcuts || { newTab: `${mod}+N`, closeTab: `${mod}+W` };
const SHORTCUTS = [
  ["파일", [[`${mod}+O`, "열기"], [`${mod}+S`, "저장"], [`${mod}+Shift+S`, "다른 이름으로 저장"], [`${mod}+P`, "인쇄"], [tabKeys.newTab, "새 탭"], [tabKeys.closeTab, "탭 닫기"]]],
  ["편집", [[`${mod}+Z`, "실행 취소"], [`${mod}+Y`, "다시 실행"], [`${mod}+C · ${mod}+V`, "복사·붙여넣기 (그림도 붙여넣을 수 있어요)"], [`${mod}+D`, "복제"], [`${mod}+끌기`, "복제해서 옮기기"], ["Delete", "지우기"], [`${mod}+Shift+] · ${mod}+Shift+[`, "맨 앞으로 · 맨 뒤로"], [`${mod}+] · ${mod}+[`, "앞으로 한 칸 · 뒤로 한 칸"], ["방향키", "1pt 옮기기 (Shift: 10pt)"], ["Shift+모서리 끌기", "비율 지키며 크기 바꾸기"], [`${mod}+F`, "찾기"], [mod === "Cmd" ? "Option+Cmd+F" : "Ctrl+H", "찾아 바꾸기"], ["F3 · Shift+F3", "다음·이전 찾기"]]],
  ["도구", TOOLS.map((tool) => [tool.key.toUpperCase(), tool.label]).concat([["Esc", "고르기로 돌아가기"]])],
  ["쪽", [[`${mod}+Shift+L · R`, "왼쪽·오른쪽으로 돌리기"], ["PageUp · PageDown", "이전·다음 쪽"], ["Home · End", "처음·마지막 쪽"]]],
  ["보기", [[`${mod}+휠`, "확대·축소"], [`${mod}+0`, "실제 크기"], [`${mod}+1 · 2`, "폭에 맞추기 · 쪽 전체 보기"], ["Space+끌기", "손으로 끌어 넘기기"], [`${mod}+Shift+E`, "쪽 목록"]]],
];

export const ShortcutsDialog = ({ onClose }) => (
  <Dialog
    title="단축키"
    width={560}
    onClose={onClose}
    actions={
      <button type="button" className="button primary" onClick={onClose}>
        닫기
      </button>
    }
  >
    <div className="shortcuts">
      {SHORTCUTS.map(([group, rows]) => (
        <section key={group}>
          <h3>{group}</h3>
          <dl>
            {rows.map(([keys, label]) => (
              <div key={label} className="shortcut-row">
                <dt>
                  <kbd>{keys}</kbd>
                </dt>
                <dd>{label}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  </Dialog>
);

/** PDF 안의 바깥 링크를 열기 전에 주소를 보여 주고 묻는다 (http·https만 연다) */
export const LinkDialog = ({ url, onOpen, onClose }) => (
  <Dialog
    title="링크 열기"
    onClose={onClose}
    actions={
      <>
        <button type="button" className="button" onClick={onClose}>
          취소
        </button>
        <button type="button" className="button primary" onClick={onOpen}>
          열기
        </button>
      </>
    }
  >
    <p>이 주소를 기본 브라우저로 열까요?</p>
    <p className="dialog-url">{url}</p>
    <p className="dialog-note">PDF에 든 링크예요. 모르는 주소면 열지 마세요.</p>
  </Dialog>
);

/**
 * 쪽 나누기: N쪽마다 또는 고른 쪽 앞에서 나눠 파일 여러 개로 저장한다.
 * onSplit({ mode: "every", every } | { mode: "selected" })
 */
export const SplitDialog = ({ pageCount, selectedCount, onSplit, onClose }) => {
  const [mode, setMode] = useState(selectedCount ? "selected" : "every");
  const [every, setEvery] = useState(1);
  const parts = mode === "every" ? Math.ceil(pageCount / Math.max(1, every)) : null;
  return (
    <Dialog
      title="쪽 나누기"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button" onClick={onClose}>
            취소
          </button>
          <button type="button" className="button primary" disabled={mode === "every" ? parts < 2 : !selectedCount} onClick={() => onSplit(mode === "every" ? { mode, every } : { mode })}>
            나눠서 저장할 곳 고르기
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="check">
          <input type="radio" name="split-mode" checked={mode === "every"} onChange={() => setMode("every")} />
          정한 쪽 수마다 나누기
        </label>
        <NumberField value={every} onChange={(value) => setEvery(Math.max(1, Math.round(value)))} min={1} max={Math.max(1, pageCount)} unit="쪽" label="몇 쪽마다 나눌지" />
        <label className="check">
          <input type="radio" name="split-mode" checked={mode === "selected"} disabled={!selectedCount} onChange={() => setMode("selected")} />
          고른 쪽 앞에서 나누기
        </label>
        <span className="dialog-note">{selectedCount ? `쪽 목록에서 고른 ${selectedCount}쪽마다 그 앞에서 나눠요.` : "쪽 목록에서 나눌 쪽을 고르면 쓸 수 있어요."}</span>
      </div>
      <p className="dialog-note">{mode === "every" ? `${pageCount}쪽을 ${parts}개 파일로 나눠요. ` : ""}고친 내용은 나눈 파일마다 들어가고, 지금 문서는 그대로예요.</p>
    </Dialog>
  );
};

/**
 * 저장 뒤 가리기 검사에서 지우지 못한 것이 나왔을 때 (저장은 끝났다). 어디에 남았는지와 확실한 길을 알린다
 * @param {{ leftovers: Array<{ page, glyphs, loose, unread, annotations }>, fields: Array<{ page, names }>, elsewhere: string[] }} props
 */
export const RedactionDialog = ({ leftovers, fields, elsewhere, labels = [], onClose }) => (
  <Dialog
    title="가리기 확인이 필요해요"
    width={520}
    onClose={onClose}
    actions={
      <button type="button" className="button primary" onClick={onClose}>
        알겠어요
      </button>
    }
  >
    <p>저장은 끝났지만, 저장한 파일을 다시 읽어 보니 가린 내용이 다른 프로그램에서 보일 수 있는 곳이 있어요.</p>
    <ul className="dialog-list">
      {leftovers.some((item) => item.text || item.glyphs || item.loose || item.unread) && (
        <li>{`${[...new Set(leftovers.filter((item) => item.text || item.glyphs || item.loose || item.unread).map((item) => item.page))].join(", ")}쪽: 가리기 상자 자리에 지우지 못한 글이 남았어요.`}</li>
      )}
      {leftovers.some((item) => item.annotations) && <li>{`${[...new Set(leftovers.filter((item) => item.annotations).map((item) => item.page))].join(", ")}쪽: 가리기 상자에 걸친 주석(링크·메모)이 남아 있어요. 상자가 주석 자리의 절반 이상을 덮어야 저장에서 빼요.`}</li>}
      {fields.map((item) => (
        <li key={`f${item.page}`}>{`${item.page}쪽: 양식 칸(${item.names.join(", ")})의 값은 지우지 않았어요. 칸을 눌러 값을 지우고 다시 저장하세요.`}</li>
      ))}
      {labels.map((item, i) => (
        <li key={`l${i}`}>{`${item.page}쪽: 가리기 상자 위에 얹은 글 상자('${item.start}…')에 가린 글과 같은 글이 들어 있어요. 그 글 상자는 저장했으니 지우거나 고친 뒤 다시 저장하세요.`}</li>
      ))}
      {elsewhere.length > 0 && <li>{`가린 글과 같은 글이 쪽 밖에 있어요: ${elsewhere.join(", ")}.`}</li>}
    </ul>
    <p className="dialog-note">
      확실하게 지우려면 그 쪽을 그림으로 바꾸세요: 파일 → 쪽을 그림으로 저장…으로 그 쪽을 그림으로 저장하고, 파일 → 그림으로 새 PDF 만들기…로 다시 PDF를 만들면 글자가 남지 않아요.
    </p>
  </Dialog>
);
