// 탭 틀의 묻는 창·알림 (데스크톱의 dialog.showMessageBox 대신)

/**
 * 단추를 고르게 한다. Esc나 바깥을 누르면 cancelId.
 * @returns {Promise<string>} 고른 단추의 id
 */
import { containModal } from "../shared/modal.js";

let queue = Promise.resolve();
let dialogCounter = 0;

const openDialog = ({ message, detail = "", buttons, cancelId }) =>
  new Promise((resolve) => {
    const backdrop = document.createElement("dialog");
    backdrop.className = "host-backdrop";
    const box = document.createElement("div");
    box.className = "host-dialog";
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-modal", "true");
    const title = document.createElement("p");
    title.className = "host-dialog-message";
    title.textContent = message;
    title.id = `host-dialog-${++dialogCounter}`;
    box.setAttribute("aria-labelledby", title.id);
    box.appendChild(title);
    if (detail) {
      const text = document.createElement("p");
      text.className = "host-dialog-detail";
      text.textContent = detail;
      box.appendChild(text);
    }
    const row = document.createElement("div");
    row.className = "host-dialog-actions";
    let done = false;
    let releaseFocus = () => {};
    const finish = (id) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      releaseFocus();
      resolve(id);
    };
    for (const button of buttons) {
      const element = document.createElement("button");
      element.type = "button";
      element.className = `host-button${button.primary ? " primary" : ""}`;
      element.textContent = button.label;
      element.addEventListener("click", () => finish(button.id));
      row.appendChild(element);
    }
    box.appendChild(row);
    backdrop.appendChild(box);
    backdrop.addEventListener("mousedown", (event) => {
      if (event.target === backdrop) finish(cancelId);
    });
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(cancelId);
      }
    };
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(backdrop);
    releaseFocus = containModal(backdrop, box);
    (row.querySelector(".primary") || row.querySelector("button"))?.focus();
  });

export const askDialog = (options) => {
  const next = queue.then(() => openDialog(options));
  queue = next.catch(() => {});
  return next;
};

export const alertDialog = ({ message, detail = "" }) => askDialog({ message, detail, buttons: [{ id: "ok", label: "확인", primary: true }], cancelId: "ok" });

/** 잠깐 보이는 알림 (아래 가운데) */
export const toast = (message, timeout = 4000) => {
  let list = document.querySelector(".host-toasts");
  if (!list) {
    list = document.createElement("div");
    list.className = "host-toasts";
    list.setAttribute("aria-live", "polite");
    document.body.appendChild(list);
  }
  const item = document.createElement("p");
  item.className = "host-toast";
  item.textContent = message;
  list.appendChild(item);
  setTimeout(() => item.remove(), timeout);
};
