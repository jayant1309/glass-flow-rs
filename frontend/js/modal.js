/**
 * Glass Flow — In-App Liquid Glass Prompt & Confirm Modal
 * Replaces native window.prompt() / window.confirm(), which macOS WKWebView blocks.
 */

let activeResolver = null;
let initialized = false;
let els = {};

function ensureModalElements() {
  if (initialized) return;
  initialized = true;
  els = {
    backdrop: document.getElementById("glass-dialog-modal"),
    title: document.getElementById("glass-dialog-title"),
    message: document.getElementById("glass-dialog-message"),
    form: document.getElementById("glass-dialog-form"),
    input: document.getElementById("glass-dialog-input"),
    btnCancel: document.getElementById("btn-glass-dialog-cancel"),
    btnConfirm: document.getElementById("btn-glass-dialog-confirm"),
  };

  if (!els.backdrop) return;

  els.btnCancel?.addEventListener("click", () => finishDialog(null));
  els.backdrop.addEventListener("pointerdown", (e) => {
    if (e.target === els.backdrop) finishDialog(null);
  });
  els.form?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!els.input.hidden) {
      finishDialog(els.input.value);
    } else {
      finishDialog(true);
    }
  });
  els.backdrop.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finishDialog(null);
    }
  });
}

function finishDialog(result) {
  if (!els.backdrop) return;
  els.backdrop.hidden = true;
  const resolve = activeResolver;
  activeResolver = null;
  if (resolve) resolve(result);
}

export function isGlassDialogOpen() {
  ensureModalElements();
  return Boolean(els.backdrop && !els.backdrop.hidden);
}

export function closeGlassDialog() {
  finishDialog(null);
}

export function openPromptModal({
  title = "Enter value",
  message = "",
  defaultValue = "",
  placeholder = "",
  confirmText = "Save",
  cancelText = "Cancel",
} = {}) {
  ensureModalElements();
  if (!els.backdrop) return Promise.resolve(null);
  if (activeResolver) finishDialog(null);

  els.title.textContent = title;
  els.message.textContent = message;
  els.message.hidden = !message;

  els.input.hidden = false;
  els.input.value = defaultValue;
  els.input.placeholder = placeholder;

  els.btnCancel.textContent = cancelText;
  els.btnConfirm.textContent = confirmText;
  els.btnConfirm.classList.remove("is-danger");

  els.backdrop.hidden = false;

  requestAnimationFrame(() => {
    els.input.focus();
    els.input.select();
  });

  return new Promise((resolve) => {
    activeResolver = (val) => {
      if (typeof val === "string") resolve(val);
      else resolve(null);
    };
  });
}

export function openConfirmModal({
  title = "Are you sure?",
  message = "",
  confirmText = "Confirm",
  cancelText = "Cancel",
  danger = false,
} = {}) {
  ensureModalElements();
  if (!els.backdrop) return Promise.resolve(false);
  if (activeResolver) finishDialog(null);

  els.title.textContent = title;
  els.message.textContent = message;
  els.message.hidden = !message;

  els.input.hidden = true;
  els.input.value = "";

  els.btnCancel.textContent = cancelText;
  els.btnConfirm.textContent = confirmText;
  els.btnConfirm.classList.toggle("is-danger", Boolean(danger));

  els.backdrop.hidden = false;

  requestAnimationFrame(() => {
    els.btnConfirm.focus();
  });

  return new Promise((resolve) => {
    activeResolver = (val) => resolve(val === true);
  });
}
