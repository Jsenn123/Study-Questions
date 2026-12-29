/** 题目渲染：全部用户文本经 HTML 转义；状态来自持久草稿，渲染保持纯函数。 */
import { acceptedForBlank, checkAnswer, countBlanks, matchUnorderedBlanks, TYPE_CN } from "./bank";
import { codeBlockHtml, escapeAttr, escapeHtml, renderMd, splitFencedCode } from "./markdown";
import { questionTypeMeta } from "./question-types";
import { isRubricChecked, logicalParts, partText, scoreRubric, typeLabel, withSelfScore } from "./subjective";
import type { Question, QuizMode, SubjectiveAnswerFields, SubjectiveSelfAssessment } from "./types";

export interface QuestionCardOptions {
  mode: QuizMode;
  starred: boolean;
  uid?: string;
  number?: number;
  selfAssessment?: SubjectiveSelfAssessment;
  /** 主观题草稿或冻结作答中的勾选/分问状态；旧调用缺省视为空。 */
  subjective?: SubjectiveAnswerFields;
  /** 自评按钮写回草稿（study）、已完成记录（record）或不显示（none）。 */
  assessmentTarget?: "study" | "record" | "none";
  recordId?: string;
  /** 乱序或专项训练时当前序号与题库原题号不同，提示「原 Qx」。 */
  highlightOriginalId?: boolean;
}

function fmtScore(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

/** 旧编程题、六类主观题以及明确无参考答案的题走自评；未知题型不判分也不自评。 */
export function isSelfOnlyQuestion(q: Pick<Question, "type" | "answer" | "referenceStatus">): boolean {
  const meta = questionTypeMeta(q.type);
  if (meta.grading === "unknown") return false;
  if (meta.grading === "self") return true;
  return q.referenceStatus === "missing" || (typeof q.answer === "string" && !q.answer.trim());
}

export function renderQuestionCard(
  q: Question, userAns: string, isRevealed: boolean, opts: QuestionCardOptions,
): string {
  const uid = opts.uid ?? q.id;
  const meta = questionTypeMeta(q.type);
  const assessmentTarget = opts.assessmentTarget ?? "study";
  const renderButtons = (chosen: SubjectiveSelfAssessment, studyAction: "assess-programming" | "assess-subjective") => {
    if (assessmentTarget === "none") return "";
    if (assessmentTarget === "record") {
      return renderAssessmentButtons(chosen, "assess-record", ' data-record="' + escapeAttr(opts.recordId ?? "") + '" data-uid="' + escapeAttr(uid) + '"');
    }
    return renderAssessmentButtons(chosen, studyAction, "");
  };
  const starLabel = opts.starred ? "取消收藏" : "收藏本题";
  const typeText = TYPE_CN[q.type] || typeLabel(q.type);
  const origDiff = opts.highlightOriginalId ?? (opts.number !== undefined && String(opts.number) !== String(q.id));
  const origIdHtml = q.id
    ? '<span class="question-orig-id' + (origDiff ? " is-different" : "") + '">' + (origDiff ? "原 Q" : "Q") + escapeHtml(q.id) + "</span>"
    : "";
  let html =
    '<article class="question-card"><div class="question-head"><div class="question-head-meta"><span class="question-type-tag ' +
    escapeAttr(q.type) + '">' + escapeHtml(typeText) + "</span>" + origIdHtml +
    '</div><button class="icon-btn star-btn' + (opts.starred ? " starred" : "") +
    '" type="button" data-action="toggle-star" data-uid="' + escapeAttr(uid) +
    '" aria-pressed="' + opts.starred + '" aria-label="' + starLabel + '" title="' + starLabel + '">' +
    (opts.starred ? "★" : "☆") + "</button></div>";
  if (q.meta?.tags?.length) {
    html += '<div class="meta-tags">' + q.meta.tags.map((t) => "<span>#" + escapeHtml(t) + "</span>").join("") + "</div>";
  }
  html += '<div class="question-stem" tabindex="-1">' + renderMd(q.stem) + "</div>";
  if (meta.grading === "unknown") {
    html += '<div class="subjective-hint unknown-type-notice" tabindex="-1">该题型「' + escapeHtml(q.type) +
      '」暂不可用。作答会保留，不参与判分和统计。</div>';
    if (isRevealed && q.explanation) html += renderExplanationBox(q);
    return html + "</article>";
  }
  if (meta.input === "longText") html += renderSubjective(q, userAns, isRevealed, opts.subjective ?? {});
  else if (q.type === "truefalse") html += renderTrueFalse(q, userAns, isRevealed);
  else if (q.type === "fill") html += renderFill(q, userAns, isRevealed, opts.mode);
  else if (q.type === "codefill") html += renderCodeFill(q, userAns, isRevealed, opts.mode);
  else if (q.type === "programming") html += renderProgramming(q, userAns, isRevealed, opts.mode);
  else html += renderOptions(q, userAns, isRevealed, opts.mode);
  if (isRevealed) {
    if (q.type === "programming") {
      const chosen = opts.selfAssessment ?? "pending";
      const ref = splitFencedCode((q.answer || "").trim());
      html += '<div class="ref-solution" tabindex="-1"><h4>参考解答</h4>' + codeBlockHtml(ref.code, ref.lang) + "</div>";
      const buttons = renderButtons(chosen, "assess-programming");
      if (buttons) html += '<div class="self-assessment"><p class="muted">本题不运行代码，请对照参考思路与边界条件自评。</p>' + buttons + "</div>";
    } else if (meta.input === "longText") {
      html += renderSubjectiveReference(q);
      const buttons = renderButtons(opts.selfAssessment ?? "pending", "assess-subjective");
      if (buttons) html += '<div class="self-assessment"><p class="muted">' +
        (q.referenceStatus === "missing" || !logicalParts(q).some((p) => p.reference.trim() || p.rubric.length)
          ? "请回顾作答过程后自评。"
          : "请对照参考答案与评分要点自评。") +
        "</p>" + buttons + "</div>";
    } else if (isSelfOnlyQuestion(q)) {
      html += '<div class="ref-solution" tabindex="-1"><h4>参考答案</h4><p class="muted">本题未提供参考答案。</p></div>';
      const buttons = renderButtons(opts.selfAssessment ?? "pending", "assess-subjective");
      if (buttons) html += '<div class="self-assessment"><p class="muted">请回顾作答过程后自评。</p>' + buttons + "</div>";
    } else {
      html += renderAnswerFeedback(q, userAns);
    }
    html += renderExplanationBox(q);
  }
  return html + "</article>";
}

function renderAssessmentButtons(chosen: SubjectiveSelfAssessment, action: string, extraAttrs: string): string {
  return '<button type="button" class="btn' + (chosen === "review" ? " btn-primary" : "") + '" data-action="' + action + '" data-kind="review" aria-pressed="' + (chosen === "review") + '"' + extraAttrs + '>待复习</button>' +
    '<button type="button" class="btn' + (chosen === "mastered" ? " btn-primary" : "") + '" data-action="' + action + '" data-kind="mastered" aria-pressed="' + (chosen === "mastered") + '"' + extraAttrs + '>已掌握</button>';
}

/** 六类主观题共享渲染：材料、单区/多小问作答、要点勾选与参考自评分。 */
export function renderSubjective(
  q: Question,
  userAns: string,
  isRevealed: boolean,
  subjective: SubjectiveAnswerFields = {},
): string {
  const state = withSelfScore(q, subjective);
  const parts = logicalParts(q);
  let html = "";
  const material = q.subjective?.material;
  if (material && material.trim()) {
    html += '<section class="subjective-material"><h4>材料</h4><div class="subjective-material-body">' + renderMd(material) + "</div></section>";
  }
  if (parts.length > 1 || q.subjective?.maxScore !== undefined) {
    html += '<div class="subjective-meta">';
    if (parts.length > 1) html += '<span class="subjective-chip">共 ' + parts.length + " 个小问</span>";
    if (q.subjective?.maxScore !== undefined) html += '<span class="subjective-chip">满分 ' + escapeHtml(fmtScore(q.subjective.maxScore)) + " 分</span>";
    html += '<span class="subjective-chip subtle">自评练习 · 不计入自动正确率</span></div>';
  }
  parts.forEach((p, index) => {
    const value = partText(q, { ...state, value: userAns } as SubjectiveAnswerFields & { value?: string }, p.id);
    const label = p.root ? "主观题作答" : "小问 " + (index + 1) + " 作答";
    html += '<section class="subjective-part" data-subjective-part-block="' + escapeAttr(p.id) + '">';
    if (!p.root) {
      html += '<div class="subjective-part-prompt"><span class="part-index">小问 ' + (index + 1) + "</span>" +
        (p.points !== undefined ? '<span class="part-points muted">（' + escapeHtml(fmtScore(p.points)) + " 分）</span>" : "") +
        "</div>" + renderMd(p.prompt);
    }
    const rows = Math.min(9, Math.max(4, Math.ceil((p.root ? q.stem.length : p.prompt.length) / 36) + 2));
    html += '<div class="subjective-input-wrap"><textarea class="fill-input subjective-textarea"' + (p.root ? ' id="fill-answer"' : "") +
      ' data-subjective-part="' + escapeAttr(p.id) + '" rows="' + rows + '" aria-label="' + escapeAttr(label) +
      '" placeholder="写下你的思路、要点与结论…" autocomplete="off" spellcheck="false"' + (isRevealed ? " disabled" : "") + ">" +
      escapeHtml(value) + "</textarea></div>";
    if (p.rubric.length) {
      let possible = 0;
      let anyPoints = false;
      for (const c of p.rubric) { if (typeof c.points === "number") { possible += c.points; anyPoints = true; } }
      html += '<fieldset class="rubric-box"><legend>评分要点<small>（勾选你已答到的要点' + (anyPoints ? " · 参考满分 " + fmtScore(possible) + " 分" : "") + "）</small></legend>";
      for (const c of p.rubric) {
        const checked = isRubricChecked(state, p, c.id);
        html += '<label class="rubric-item' + (checked ? " checked" : "") + '"><input type="checkbox" data-rubric-part="' + escapeAttr(p.id) +
          '" data-criterion-id="' + escapeAttr(c.id) + '"' + (checked ? " checked" : "") + (isRevealed ? " disabled" : "") + ">" +
          '<span class="rubric-text">' + escapeHtml(c.criterion) +
          (typeof c.points === "number" ? '<span class="rubric-points">' + escapeHtml(fmtScore(c.points)) + " 分</span>" : "") +
          (c.note ? '<small class="rubric-note">' + escapeHtml(c.note) + "</small>" : "") + "</span></label>";
      }
      html += "</fieldset>";
    }
    html += "</section>";
  });
  const summary = scoreRubric(q, state);
  if (summary.scored) {
    html += '<div class="subjective-score" data-subjective-score><span>参考自评分</span><strong>' + escapeHtml(fmtScore(summary.earned)) + "</strong><span>/ " +
      escapeHtml(fmtScore(summary.possible)) + " 分</span><small>" + (isRevealed ? "已保存的自评参考分" : "勾选要点后自动合计，仅供参考") + "</small></div>";
  } else if (!isRevealed) {
    html += '<p class="muted subjective-hint">本题无评分要点，请自行判断掌握情况。</p>';
  }
  return html;
}

/** 提交后展示的参考答案：逐小问对齐参考文本；整题缺失时提示自评。 */
export function renderSubjectiveReference(q: Question): string {
  const parts = logicalParts(q);
  let html = "";
  parts.forEach((p, index) => {
    if (!p.reference.trim()) return;
    const title = parts.length > 1 ? "小问 " + (index + 1) + " 参考答案" : "参考答案";
    html += '<div class="ref-solution subjective-ref" tabindex="-1"><h4>' + title +
      (p.points !== undefined ? ' <span class="muted">（' + escapeHtml(fmtScore(p.points)) + " 分）</span>" : "") +
      "</h4>" + renderMd(p.reference) + "</div>";
  });
  if (!html) {
    html = '<div class="ref-solution subjective-ref" tabindex="-1"><h4>参考答案</h4><p class="muted">本题未提供参考答案。请回顾自己的作答过程，必要时标记为待复习。</p></div>';
  }
  return html;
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
    '<div class="code-editor-surface"><textarea class="code-fill-textarea code-editor" id="fill-answer" rows="10" aria-label="编程题作答" placeholder="在此编写代码…（Tab / Shift+Tab 缩进，Ctrl+Z 撤销）" autocomplete="off" spellcheck="false" autocapitalize="off"' + (isRevealed ? " disabled" : "") + ">" + escapeHtml(userAns) + "</textarea>" +
    '<div class="code-editor-band" data-editor-current aria-hidden="true"></div><div class="code-editor-measure" data-editor-measure aria-hidden="true"></div></div></div>' +
    '<div class="editor-tools"><span class="muted">' + (isRevealed ? "已显示参考解答；可继续修改草稿练习，点击下方按钮完成自评" : "Tab / Shift+Tab 缩进 · Ctrl+Z 撤销 · Ctrl+Y 重做 · 提交后查看参考解答") + '</span>' +
    (isRevealed ? "" : '<button class="btn btn-primary" type="button" data-action="submit-fill">提交并查看参考解答</button>') + "</div></div>";
}

export function renderAnswerFeedback(q: Question, userAns: string): string {
  if (checkAnswer(q, userAns)) return '<div class="answer-label correct" tabindex="-1">回答正确 · 标准答案：' + escapeHtml(q.answer) + "</div>";
  return '<div class="answer-label wrong" tabindex="-1">回答错误' + (userAns.trim() ? " · 你的答案：" + escapeHtml(userAns) : " · 未作答") + " · 正确答案：" + escapeHtml(q.answer) + "</div>";
}

export function renderExplanationBox(q: Question): string {
  const parts = q.subjective?.parts;
  if (Array.isArray(parts) && parts.length > 0) {
    const blocks = parts.map((p, i) => (p.explanation && p.explanation.trim())
      ? '<div class="explanation-part"><h5>小问 ' + (i + 1) + ' 解析</h5>' + renderMd(p.explanation) + "</div>" : "").join("");
    return blocks ? '<div class="explanation-box"><h4>解析</h4>' + blocks + "</div>" : "";
  }
  return q.explanation ? '<div class="explanation-box"><h4>解析</h4>' + renderMd(q.explanation) + "</div>" : "";
}
