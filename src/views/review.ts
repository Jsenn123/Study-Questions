import { activeBanks, activeQuestions, type Vault } from "../vault";
import { dueRecords, ERROR_CAUSES } from "../review";
import { renderQuestionCard } from "../question-views";
import { plainTextPreview } from "../markdown";

type Escape = (value: string | null | undefined) => string;

export function renderReviewView(vault: Vault, requestedPage: number, esc: Escape, attr: Escape): { html: string; page: number } {
  const now = Date.now();
  const bankMap = new Map(activeBanks(vault).map((bank) => [bank.uid, bank]));
  const all = dueRecords(Object.values(vault.mastery), now).filter((mastery) => {
    const bank = bankMap.get(mastery.bankUid);
    return bank && activeQuestions(bank).some((question) => question.uid === mastery.questionUid);
  });
  const pageSize = vault.preferences.reviewPageSize || 8;
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  const page = Math.min(requestedPage, pages - 1);
  const pageRows = all.slice(page * pageSize, (page + 1) * pageSize);
  const byBank = new Map<string, number>();
  for (const row of all) byBank.set(row.bankUid, (byBank.get(row.bankUid) ?? 0) + 1);
  let html = `<section class="page-heading"><div><span class="eyebrow">SPACED REVIEW</span><h1>今日复习</h1><p>到期题目与需要回访的错题集中在这里。</p></div><div class="big-count"><strong>${all.length}</strong><span>道今日到期</span></div></section>`;
  if (all.length) html += `<div class="review-launches">${[...byBank].map(([uid, count]) => `<button class="btn btn-primary" data-action="review-bank" data-bank="${attr(uid)}">复习《${esc(bankMap.get(uid)?.title ?? "")}》 · ${count} 题</button>`).join("")}</div>`;
  if (!all.length) html += `<section class="empty-panel"><div class="empty-mark">✓</div><h3>今天没有到期题目</h3><button class="btn" data-action="nav" data-view="home">去刷题</button></section>`;
  html += `<div class="review-list">${pageRows.map((mastery) => {
    const bank = bankMap.get(mastery.bankUid)!;
    const question = activeQuestions(bank).find((item) => item.uid === mastery.questionUid)!;
    return `<article class="review-row"><div class="review-meta"><span class="pill">${esc(bank.title)}</span><span class="pill ${mastery.state === "mastered" ? "success" : "warning"}">${mastery.state === "mastered" ? "已掌握" : "待复习"}</span><span>下次 ${esc(mastery.nextReviewDate)}</span><span>累计答错 ${mastery.wrongCount}</span><button class="icon-btn${vault.stars[question.uid] ? " starred" : ""}" data-action="toggle-star" data-uid="${attr(question.uid)}" title="收藏" aria-label="${vault.stars[question.uid] ? "取消收藏" : "收藏"}">${vault.stars[question.uid] ? "★" : "☆"}</button></div>
      <div class="review-stem">${esc(plainTextPreview(question.stem, 180))}</div><details><summary>查看题目与掌握备注</summary><div class="review-detail">${renderQuestionCard(question, "", true, { mode: "batch", starred: !!vault.stars[question.uid], uid: question.uid, assessmentTarget: "none" })}<div class="review-fields"><label>错因<select data-review-field="errorCause" data-uid="${attr(question.uid)}"><option value="">未标注</option>${ERROR_CAUSES.filter(Boolean).map((cause) => `<option value="${attr(cause)}"${mastery.errorCause === cause ? " selected" : ""}>${esc(cause)}</option>`).join("")}</select></label><label>复盘备注<textarea rows="3" data-review-field="notes" data-uid="${attr(question.uid)}" placeholder="写下容易混淆的条件、下次提醒…">${esc(mastery.notes)}</textarea></label><button class="btn btn-sm" data-action="start-one-review" data-bank="${attr(bank.uid)}" data-uid="${attr(question.uid)}">单题再练</button></div></div></details></article>`;
  }).join("")}</div>`;
  if (pages > 1) html += `<div class="pager"><button class="btn btn-sm" data-action="review-page" data-page="${page - 1}" ${page === 0 ? "disabled" : ""}>上一页</button><span>第 ${page + 1} / ${pages} 页</span><button class="btn btn-sm" data-action="review-page" data-page="${page + 1}" ${page >= pages - 1 ? "disabled" : ""}>下一页</button></div>`;
  return { html, page };
}
