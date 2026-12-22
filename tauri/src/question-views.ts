/** 题目渲染：全部用户文本经 HTML 转义；状态来自持久草稿，渲染保持纯函数。 */
import { acceptedForBlank, checkAnswer, countBlanks, matchUnorderedBlanks, TYPE_CN } from "./bank";
import { codeBlockHtml, escapeAttr, escapeHtml, renderMd, splitFencedCode } from "./markdown";
import type { Question, QuizMode } from "./types";

export interface QuestionCardOptions {
  mode: QuizMode;
  starred: boolean;
  uid?: string;
  number?: number;
  selfAssessment?: "pending" | "review" | "mastered";
}

export function renderQuestionCard(
  q: Question, userAns: string, isRevealed: boolean, opts: QuestionCardOptions,
): string {
  const uid = opts.uid ?? q.id;
  const starLabel = opts.starred ? "取消收藏" : "收藏本题";
  let html =
    '<article class="question-card"><div class="question-head"><span class="question-type-tag ' +
    escapeAttr(q.type) + '">' + (opts.number ? String(opts.number).padStart(2, "0") + " / " : "") +
    "Q" + escapeHtml(q.id) + " · " + escapeHtml(TYPE_CN[q.type] || q.type) +
    '</span><button class="icon-btn star-btn' + (opts.starred ? " starred" : "") +
    '" type="button" data-action="toggle-star" data-uid="' + escapeAttr(uid) +
    '" aria-pressed="' + opts.starred + '" aria-label="' + starLabel + '" title="' + starLabel + '">' +
    (opts.starred ? "★" : "☆") + "</button></div>";
  if (q.meta?.tags?.length) {
    html += '<div class="meta-tags">' + q.meta.tags.map((t) => "<span>#" + escapeHtml(t) + "</span>").join("") + "</div>";
  }
  html += '<div class="question-stem" tabindex="-1">' + renderMd(q.stem) + "</div>";
  if (q.type === "truefalse") html += renderTrueFalse(q, userAns, isRevealed);
  else if (q.type === "fill") html += renderFill(q, userAns, isRevealed, opts.mode);
  else if (q.type === "codefill") html += renderCodeFill(q, userAns, isRevealed, opts.mode);
  else if (q.type === "programming") html += renderProgramming(q, userAns, isRevealed, opts.mode);
  else html += renderOptions(q, userAns, isRevealed, opts.mode);
  if (isRevealed) {
    if (q.type === "programming") {
      const chosen = opts.selfAssessment ?? "pending";
      const ref = splitFencedCode((q.answer || "").trim());
    html += '<div class="ref-solution" tabindex="-1"><h4>参考解答</h4>' + codeBlockHtml(ref.code, ref.lang) + "</div>";
      html += '<div class="self-assessment"><p class="muted">编程题不运行代码，也不按参考文本判分。请对照思路与边界条件，自行记录是否掌握。</p>' +
        '<button type="button" class="btn' + (chosen === "review" ? " btn-primary" : "") + '" data-action="assess-programming" data-kind="review" aria-pressed="' + (chosen === "review") + '">待复习</button>' +
        '<button type="button" class="btn' + (chosen === "mastered" ? " btn-primary" : "") + '" data-action="assess-programming" data-kind="mastered" aria-pressed="' + (chosen === "mastered") + '">已掌握</button></div>';
    } else {
      html += renderAnswerFeedback(q, userAns);
    }
    html += renderExplanationBox(q);
  }
  return html + "</article>";
}

export function renderOptions(q: Question, userAns: string, isRevealed: boolean, mode: QuizMode): string {
  const correct = (q.answer || "").toUpperCase().replace(/[^A-Z]/g, "").split("");
  const picked = userAns ? userAns.toUpperCase().replace(/[^A-Z]/g, "").split("") : [];
  let html = '<div class="options-list">';
  for (const c of q.choices) {
    let cls = "option-item";
    if (isRevealed) {
      cls += " disabled";
      if (correct.includes(c.letter)) cls += " correct";
      else if (picked.includes(c.letter)) cls += " wrong";
    } else if (picked.includes(c.letter)) cls += " selected";
    html += '<button class="' + cls + '" type="button" data-action="select-option" data-letter="' +
      escapeAttr(c.letter) + '" aria-pressed="' + picked.includes(c.letter) + '"' + (isRevealed ? " disabled" : "") + '><span class="option-marker">' +
      escapeHtml(c.letter) + '</span><span class="option-text">' + renderMd(c.text) + "</span></button>";
  }
  html += "</div>";
  if (q.type === "multi" && mode === "instant" && !isRevealed && picked.length > 0) {
    html += '<div class="editor-tools"><button class="btn btn-primary" type="button" data-action="confirm-multi">确认选择（' + picked.length + ' 项）</button></div>';
  }
  return html;
}

export function renderTrueFalse(q: Question, userAns: string, isRevealed: boolean): string {
  const ca = (q.answer || "").trim().toUpperCase();
  let html = '<div class="tf-options">';
  for (const c of q.choices) {
    let cls = "tf-btn";
    if (isRevealed) {
      cls += " disabled";
      if (c.letter === ca) cls += " correct";
      else if (c.letter === userAns) cls += " wrong";
    } else if (c.letter === userAns) cls += " selected";
    html += '<button class="' + cls + '" type="button" data-action="select-option" data-letter="' +
      escapeAttr(c.letter) + '" aria-pressed="' + (c.letter === userAns) + '"' + (isRevealed ? " disabled" : "") + ">" + escapeHtml(c.text) + "</button>";
  }
  return html + "</div>";
}

export function renderFill(q: Question, userAns: string, isRevealed: boolean, mode: QuizMode): string {
  const blanks = countBlanks(q.stem);
  if (blanks > 1) {
    let values: string[] = [];
    try { if (userAns.startsWith("[")) values = (JSON.parse(userAns) as unknown[]).map((v) => String(v ?? "")); } catch { /* 旧草稿内容不完整时保持空白 */ }
    const answerPart = (q.answer || "").trim();
    const answerParts = answerPart.split(answerPart.includes("||") ? "||" : "|").map((s) => s.trim());
    let perBlank: boolean[] = [];
    if (isRevealed) {
      if (answerPart.includes("||")) {
        // 不分顺序的题目按“每个输入能分到哪个唯一答案槽”着色；重复填写仍会使整题判错。
        const blanksInput = Array.from({ length: blanks }, (_, i) => values[i] ?? "");
        perBlank = matchUnorderedBlanks(blanksInput, answerParts.map(acceptedForBlank)).map((slot) => slot >= 0);
      } else {
        perBlank = Array.from({ length: blanks }, (_, i) =>
          acceptedForBlank(answerParts[i] ?? "").includes((values[i] ?? "").trim().toLowerCase()));
      }
    }
    let html = '<div class="fill-blanks-group">';
    for (let i = 0; i < blanks; i += 1) {
      const stateClass = isRevealed ? (perBlank[i] ? " correct" : " wrong") : "";
      html += '<div class="blank-field"><span class="blank-index">' + (i + 1) + '.</span><input type="text" class="fill-input' + stateClass + '" data-blank="' + (i + 1) +
        '" aria-label="第 ' + (i + 1) + ' 空" placeholder="第 ' + (i + 1) + ' 空…" autocomplete="off" spellcheck="false" value="' + escapeAttr(values[i] || "") + '"' + (isRevealed ? " disabled" : "") + "></div>";
    }
    if (!isRevealed && mode === "instant") html += '<div class="editor-tools"><button class="btn btn-primary" type="button" data-action="submit-fill">确认提交</button></div>';
    return html + "</div>";
  }
  const ok = isRevealed && q.type !== "programming" && checkAnswer(q, userAns);
  let html = '<div class="fill-input-group"><input type="text" class="fill-input' + (isRevealed ? (ok ? " correct" : " wrong") : "") +
    '" id="fill-answer" aria-label="填空题作答" placeholder="输入答案…" autocomplete="off" spellcheck="false" value="' + escapeAttr(userAns) + '"' + (isRevealed ? " disabled" : "") + "></div>";
  if (!isRevealed && mode === "instant") html += '<div class="editor-tools"><button class="btn btn-primary" type="button" data-action="submit-fill">确认提交</button></div>';
  return html;
}

export function renderCodeFill(q: Question, userAns: string, isRevealed: boolean, mode: QuizMode): string {
  if (countBlanks(q.stem) > 1) return renderFill(q, userAns, isRevealed, mode);
  const ok = isRevealed && checkAnswer(q, userAns);
  return '<div class="code-fill-wrap"><textarea class="code-fill-textarea' + (isRevealed ? (ok ? " correct" : " wrong") : "") +
    '" id="fill-answer" rows="4" aria-label="代码填空作答" placeholder="在此输入代码…" autocomplete="off" spellcheck="false"' + (isRevealed ? " disabled" : "") + ">" + escapeHtml(userAns) + "</textarea>" +
    (!isRevealed && mode === "instant" ? '<div class="editor-tools"><button class="btn btn-primary" type="button" data-action="submit-fill">确认提交</button></div>' : "") + "</div>";
}

export function renderProgramming(_q: Question, userAns: string, isRevealed: boolean, _mode: QuizMode): string {
  return '<div class="code-fill-wrap"><div class="code-editor-shell" data-editor-shell><div class="code-editor-gutter" data-editor-gutter aria-hidden="true"></div>' +
    '<div class="code-editor-surface"><textarea class="code-fill-textarea code-editor" id="fill-answer" rows="10" aria-label="编程题作答" placeholder="在此编写代码…（Tab / Shift+Tab 缩进，Ctrl+Z 撤销）" autocomplete="off" spellcheck="false" autocapitalize="off" wrap="soft">' + escapeHtml(userAns) + "</textarea>" +
    '<div class="code-editor-band" data-editor-current aria-hidden="true"></div><div class="code-editor-measure" data-editor-measure aria-hidden="true"></div></div></div>' +
    '<div class="editor-tools"><span class="muted">Tab / Shift+Tab 调整缩进 · Ctrl+Z 撤销 · Ctrl+Y 重做。参考代码只在提交后显示，最终以自评作为复习依据。</span>' +
    (isRevealed ? "" : '<button class="btn btn-primary" type="button" data-action="submit-fill">提交并查看参考解答</button>') + "</div></div>";
}

export function renderAnswerFeedback(q: Question, userAns: string): string {
  if (checkAnswer(q, userAns)) return '<div class="answer-label correct" tabindex="-1">回答正确 · 标准答案：' + escapeHtml(q.answer) + "</div>";
  return '<div class="answer-label wrong" tabindex="-1">回答错误' + (userAns.trim() ? " · 你的答案：" + escapeHtml(userAns) : " · 未作答") + " · 正确答案：" + escapeHtml(q.answer) + "</div>";
}

export function renderExplanationBox(q: Question): string {
  return q.explanation ? '<div class="explanation-box"><h4>解析</h4>' + renderMd(q.explanation) + "</div>" : "";
}
