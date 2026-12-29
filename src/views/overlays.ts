type Escape = (value: string | null | undefined) => string;

export interface ConfirmViewState {
  title: string;
  html: string;
  confirmLabel: string;
  danger?: boolean;
  /** 只读信息弹窗（如版本历史）只显示一个关闭按钮，避免两个按钮干同一件事。 */
  dismissOnly?: boolean;
}

export function renderConfirmOverlay(state: ConfirmViewState, esc: Escape, attr: Escape): string {
  const actions = state.dismissOnly
    ? `<button class="btn btn-primary" data-action="close-confirm">${esc(state.confirmLabel)}</button>`
    : `<button class="btn" data-action="close-confirm">取消 / 返回</button><button class="btn ${state.danger ? "btn-danger" : "btn-primary"}" data-action="confirm-accept">${esc(state.confirmLabel)}</button>`;
  return `<div class="modal-backdrop"><section class="modal-card ${state.html.includes("list-row") ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${attr(state.title)}"><button class="modal-x" data-action="close-confirm" aria-label="关闭">×</button><span class="eyebrow">CONFIRM / REVIEW</span><h2>${esc(state.title)}</h2><div class="confirm-body">${state.html}</div><div class="modal-actions">${actions}</div></section></div>`;
}

export function renderKeyboardHelpOverlay(view: string): string {
  const studyRows = view === "study" ? `<div class="shortcut-row"><kbd>←</kbd> / <kbd>→</kbd><span>切换上一题 / 下一题</span></div><div class="shortcut-row"><kbd>A–Z</kbd> / <kbd>1–9</kbd><span>选择客观题选项</span></div><div class="shortcut-row"><kbd>Ctrl</kbd> + <kbd>Enter</kbd><span>确认并进入下一题</span></div><div class="shortcut-row"><kbd>Shift</kbd> + <kbd>F</kbd><span>收藏或取消收藏当前题</span></div>` : "";
  const editorRows = view === "study" ? `<div class="shortcut-row"><kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd><span>代码缩进 / 取消缩进</span></div><div class="shortcut-row"><kbd>Ctrl</kbd> + <kbd>Z</kbd> / <kbd>Y</kbd><span>撤销 / 重做代码修改</span></div>` : "";
  return `<div class="modal-backdrop keyboard-help-backdrop" data-action="close-keyboard-help"><section class="modal-card keyboard-help-card" role="dialog" aria-modal="true" aria-labelledby="keyboard-help-title" tabindex="-1" data-stop-close="true"><button class="modal-x" type="button" data-action="close-keyboard-help" aria-label="关闭快捷键说明">×</button><span class="eyebrow">KEYBOARD · 快捷键</span><h2 id="keyboard-help-title">键盘操作说明</h2><div class="shortcut-list"><div class="shortcut-row"><kbd>?</kbd><span>打开这份快捷键说明</span></div>${studyRows}${editorRows}</div><p class="muted">输入框内保留浏览器原有的文字编辑快捷键。</p><div class="modal-actions"><button class="btn btn-primary" type="button" data-action="close-keyboard-help">知道了</button></div></section></div>`;
}
