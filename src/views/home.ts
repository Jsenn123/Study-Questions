import { activeBanks, activeQuestions, orderForDraft, type StoredBank, type StoredQuestion, type Vault } from "../vault";
import type { QuizMode } from "../types";
import { actionGlyph } from "../ui/presentation";

type Escape = (value: string | null | undefined) => string;
const MODE_CN: Record<QuizMode, string> = { instant: "即时反馈", batch: "整套交卷" };

export function renderHomeView(options: {
  vault: Vault;
  warning: string;
  dueAllCount: () => number;
  dueForBank: (bank: StoredBank) => StoredQuestion[];
  esc: Escape;
  attr: Escape;
  formatDuration: (ms: number) => string;
  stamp: (ms: number) => string;
}): string {
  const { vault, esc, attr } = options;
  const banks = activeBanks(vault);
  const allQuestions = banks.flatMap(activeQuestions);
  const activeQuestionIds = new Set(allQuestions.map((q) => q.uid));
  const averageMastered = [...activeQuestionIds].filter((uid) => vault.mastery[uid]?.state === "mastered").length;
  const totalStudy = vault.history.reduce((sum, h) => sum + h.studyMs, 0);
  const selectedMode = vault.preferences.savedQuizMode as QuizMode;
  const modePicker = `<div class="quiz-mode-picker" role="group" aria-label="新一轮答题模式"><span class="quiz-mode-label">新一轮模式</span><div class="quiz-mode-options">${(["instant", "batch"] as QuizMode[]).map((mode) => `<button class="quiz-mode-option${selectedMode === mode ? " active" : ""}" type="button" data-action="set-quiz-mode" data-mode="${mode}" aria-pressed="${selectedMode === mode}">${MODE_CN[mode]}</button>`).join("")}</div><small class="quiz-mode-hint muted">${selectedMode === "instant" ? "答一题立即核对解析" : "做完整套后再统一批改"}</small></div>`;
  let html = `${options.warning}<section class="hero-panel"><div><span class="eyebrow">QUESTION LIBRARY</span><h1>把不会的，<em>练成会的。</em></h1><div class="hero-actions"><button class="btn btn-primary" data-action="import-markdown">＋ 导入题库</button><button class="btn" data-action="export-backup">备份数据</button></div></div>
    <div class="home-stats"><button class="home-stats-toggle" type="button" data-action="toggle-home-stats" aria-expanded="false"><span>学习统计</span><span>今日 ${options.dueAllCount()} 题到期</span><i aria-hidden="true">⌄</i></button><div class="hero-stats"><div><strong>${banks.length}</strong><span>题库</span></div><div><strong>${allQuestions.length}</strong><span>题目</span></div><div><strong>${options.dueAllCount()}</strong><span>今日到期</span></div><div><strong>${vault.history.length}</strong><span>已交卷</span></div><small>累计专注 ${options.formatDuration(totalStudy)} · 已掌握 ${averageMastered} 题</small></div></div></section>`;
  html += `<div class="section-heading"><div><span class="eyebrow">LIBRARY</span><h2>我的题库</h2></div><div class="section-heading-actions"><span class="muted">${banks.length} 个题库</span></div></div>`;
  if (banks.length) html += `<div class="mode-toolbar">${modePicker}</div>`;
  if (banks.length === 0) html += `<section class="empty-panel"><div class="empty-mark">SQ</div><h3>从第一套题开始</h3><p>可以先一键体验内置示例题库（15 题，覆盖全部 13 种题型），或导入自己的 Markdown、TXT、JSON、Word 题库。</p><div class="empty-actions"><button class="btn btn-primary" type="button" data-action="load-sample">体验示例题库（15 题）</button><button class="btn" data-action="import-markdown">导入题库</button><button class="btn" data-action="import-backup">恢复备份</button></div><details class="syntax-help"><summary>查看题库格式</summary><pre># 数据结构基础\n\n## Q1 [single] 栈的特点是什么？ {#stack tags=线性结构 difficulty=2}\nA. 先进先出\nB. 后进先出\n**答案：** B\n**解析：** 栈顶删除与插入。</pre></details></section>`;
  html += `<div class="bank-grid${banks.length === 1 ? " single-bank-grid" : ""}">${banks.map((bank) => bankCard(bank, options)).join("")}</div>`;
  const trashed = vault.banks.filter((bank) => bank.deletedAt !== undefined);
  if (trashed.length) html += `<details class="trash-section"><summary>回收站 · ${trashed.length} 个题库</summary>${trashed.map((bank) => `<div class="list-row"><div><strong>${esc(bank.title)}</strong><small>${activeQuestions(bank).length} 题 · 删除于 ${esc(options.stamp(bank.deletedAt!))}</small></div><div class="trash-actions"><button class="btn btn-sm btn-primary" type="button" data-action="restore-bank" data-bank="${attr(bank.uid)}">恢复</button><button class="btn btn-sm btn-danger" type="button" data-action="purge-bank" data-bank="${attr(bank.uid)}">${actionGlyph("trash")}彻底删除</button></div></div>`).join("")}</details>`;
  return html;
}

function bankCard(bank: StoredBank, options: Parameters<typeof renderHomeView>[0]): string {
  const { vault, esc, attr } = options;
  const qs = activeQuestions(bank);
  const mastered = qs.filter((q) => vault.mastery[q.uid]?.state === "mastered").length;
  const wrong = qs.filter((q) => vault.mastery[q.uid]?.state === "review").length;
  const starred = qs.filter((q) => vault.stars[q.uid]).length;
  const draft = vault.activeDrafts[bank.uid];
  const due = options.dueForBank(bank).length;
  const pct = qs.length ? Math.round((mastered / qs.length) * 100) : 0;
  const draftTotal = draft ? orderForDraft(vault, draft).length : 0;
  return `<article class="bank-card"><div class="bank-card-top"><span class="bank-index">${esc(bank.metadata?.version ? `v${bank.metadata.version}` : "LIBRARY")}</span><div class="card-menu"><button class="icon-btn danger-icon-btn" type="button" data-action="delete-bank" data-bank="${attr(bank.uid)}" title="移入回收站" aria-label="移入回收站">${actionGlyph("trash")}</button></div></div>
    <h3>${esc(bank.title)}</h3>${bank.metadata?.description ? `<p class="bank-desc">${esc(bank.metadata.description)}</p>` : ""}<div class="meta-tags">${(bank.metadata?.tags ?? []).map((tag) => `<span>#${esc(tag)}</span>`).join("")}</div>
    <div class="skill-bar" aria-label="掌握进度 ${pct}%"><i style="width:${pct}%"></i></div><div class="bank-numbers"><span><strong>${qs.length}</strong> 题</span><span><strong>${mastered}</strong> 已掌握</span><span><strong>${wrong}</strong> 待巩固</span><span><strong>${starred}</strong> 收藏</span></div>
    ${draft ? `<div class="draft-status-line">● ${draft.paused ? "已暂停" : "进行中"} · ${MODE_CN[draft.mode]} · 第 ${draft.currentIndex + 1} / ${draftTotal} 题</div>` : ""}
    <div class="bank-actions">${draft ? `<button class="btn btn-primary" data-action="resume-bank" data-bank="${attr(bank.uid)}">继续本轮</button><button class="btn" data-action="training-bank" data-bank="${attr(bank.uid)}">专项训练</button><button class="btn" data-action="start-bank" data-bank="${attr(bank.uid)}">重新开始</button>` : `<button class="btn btn-primary" data-action="start-bank" data-bank="${attr(bank.uid)}">开始刷题</button><button class="btn" data-action="training-bank" data-bank="${attr(bank.uid)}">专项训练</button>`}${due ? `<button class="btn" data-action="review-bank" data-bank="${attr(bank.uid)}">复习 ${due}</button>` : ""}</div>
    <details class="bank-links"><summary>更多管理</summary><div><button data-action="edit-bank" data-bank="${attr(bank.uid)}">编辑题库</button><button data-action="export-bank" data-bank="${attr(bank.uid)}">导出 Markdown</button><button data-action="versions-bank" data-bank="${attr(bank.uid)}">历史 ${vault.versions[bank.uid]?.length ?? 0}</button></div></details></article>`;
}
