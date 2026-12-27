import type { Vault } from "../vault";
import type { AboutInfo } from "../about";
import { DEFAULT_EDITOR_SETTINGS } from "../editor";

type Escape = (value: string | null | undefined) => string;

export function renderSettingsView(options: {
  warning: string;
  vault: Vault;
  dataSize: number;
  storageBlocked: boolean;
  saveStatus: "saved" | "dirty" | "saving" | "error";
  saveError: string;
  about: AboutInfo;
  esc: Escape;
}): string {
  const { vault, esc } = options;
  const ed = vault.preferences.editor ?? DEFAULT_EDITOR_SETTINGS;
  const check = (path: string, label: string, checked: boolean) => `<label class="check-label"><input type="checkbox" data-setting="${path}"${checked ? " checked" : ""}><span>${esc(label)}</span></label>`;
  const status = options.storageBlocked ? "数据异常 · 写入锁定"
    : options.saveStatus === "saved" ? "已保存"
      : options.saveStatus === "error" ? esc(options.saveError) : "保存中";
  const lastBackupAt = vault.preferences.lastBackupAt;
  const backupDate = lastBackupAt ? new Date(lastBackupAt).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" }) : "尚未导出";
  const backupIsStale = !lastBackupAt || Date.now() - lastBackupAt > 14 * 24 * 60 * 60 * 1000;
  return `${options.warning}<section class="page-heading"><div><span class="eyebrow">SETTINGS</span><h1>数据与设置</h1></div></section>
    ${backupIsStale ? `<div class="notice warning" role="status"><div>${lastBackupAt ? `上次完整备份是 ${esc(backupDate)}。建议导出一份近期备份。` : "还没有导出过完整备份。建议现在保存一份，便于更换设备或恢复数据。"}</div><div class="notice-actions"><button class="btn btn-sm" data-action="export-backup">导出备份</button></div></div>` : ""}
    <div class="settings-grid"><section class="settings-card"><span class="eyebrow">BACKUP</span><h2>备份与恢复</h2><dl class="facts"><div><dt>存储占用</dt><dd>${(options.dataSize / 1024).toFixed(1)} KB</dd></div><div><dt>上次完整备份</dt><dd>${esc(backupDate)}</dd></div><div><dt>当前状态</dt><dd>${status}</dd></div></dl><div class="card-actions"><button class="btn btn-primary" data-action="export-backup">导出备份</button><button class="btn" data-action="import-backup">从备份恢复</button><button class="btn" data-action="save-now">立即保存</button></div></section>
    <section class="settings-card"><span class="eyebrow">APPEARANCE</span><h2>阅读与输入</h2><div class="form-grid two"><label>界面主题<select data-setting="theme"><option value="light"${vault.preferences.theme === "light" ? " selected" : ""}>浅色 · 纸面</option><option value="dark"${vault.preferences.theme === "dark" ? " selected" : ""}>深色 · 夜读</option></select></label><label>每天复习列表条数<input type="number" min="1" max="50" data-setting="reviewPageSize" value="${vault.preferences.reviewPageSize}"></label><label>编辑器字号（11–28）<input type="number" min="11" max="28" data-setting="editor.fontSize" value="${ed.fontSize}"></label><label>Tab 宽度<select data-setting="editor.tabSize">${[2, 4, 8].map((size) => `<option value="${size}"${ed.tabSize === size ? " selected" : ""}>${size} 个空格</option>`).join("")}</select></label></div><div class="toggle-grid">${check("editor.lineNumbers", "行号", ed.lineNumbers)}${check("editor.autoIndent", "自动缩进", ed.autoIndent)}${check("editor.bracketPairs", "括号配对", ed.bracketPairs)}${check("editor.currentLine", "当前行提示", ed.currentLine)}${check("editor.wordWrap", "自动换行", ed.wordWrap)}</div></section>
    <section class="settings-card wide"><span class="eyebrow">SCHEDULE</span><h2>复习节奏</h2><p>答错次日复习；连续答对按 1 / 3 / 7 / 14 天安排，连续答对四次后标记为已掌握。主观题与编程题通过自评安排复习。</p><div class="schedule-track">${[1, 3, 7, 14].map((d, i) => `<div><b>${d}</b><span>DAY · 连续答对 ${i + 1} 次</span></div>`).join("")}</div></section>
    <section class="settings-card wide settings-about-entry" aria-labelledby="settings-about-title"><div class="about-entry-copy"><h2 id="settings-about-title">关于</h2><p>版本信息与项目地址</p></div><div class="about-entry-actions"><span class="about-entry-version">当前版本 <b>v${esc(options.about.version)}</b></span><button class="btn" type="button" data-action="open-about">查看关于 <span aria-hidden="true">↗</span></button></div></section></div>`;
}

export function renderAboutView(about: AboutInfo, esc: Escape): string {
  const highlights = about.highlights.map((item, index) => `<li><span class="about-highlight-index">${String(index + 1).padStart(2, "0")} / HIGHLIGHTS</span><strong>${esc(item.title)}</strong><p>${esc(item.text)}</p></li>`).join("");
  return `<div class="modal-backdrop"><section class="modal-card about-card" role="dialog" aria-modal="true" aria-labelledby="about-title" tabindex="-1">
    <button class="modal-x" type="button" data-action="close-dialog" aria-label="关闭关于">×</button>
    <header class="about-hero"><div class="about-seal" aria-hidden="true"><span>SQ</span><i>STUDY DESK</i></div><div><span class="eyebrow">ABOUT · STUDY QUESTIONS</span><h2 id="about-title">${esc(about.title)}</h2><p class="about-subtitle">把题库变成自己的学习节奏。</p></div></header>
    <div class="about-body"><p class="about-intro">${esc(about.intro)}</p><ul class="about-highlights" aria-label="项目亮点">${highlights}</ul>
      <dl class="about-meta"><div><dt>当前版本 · VERSION</dt><dd><span class="about-version" id="about-version">v${esc(about.version)}</span></dd></div><div class="about-repo"><dt>项目地址 · GITHUB</dt><dd><button type="button" class="about-repo-link" id="about-repository-link" data-action="open-repository">${esc(about.repositoryUrl)}<span aria-hidden="true"> ↗</span></button></dd></div></dl>
      <div class="about-actions"><button class="btn btn-primary" type="button" data-action="open-repository">前往 GitHub <span aria-hidden="true">↗</span></button><button class="btn" type="button" data-action="copy-repository-url">复制仓库地址</button><button class="btn about-close-btn" type="button" data-action="close-dialog">关闭</button></div>
    </div></section></div>`;
}
