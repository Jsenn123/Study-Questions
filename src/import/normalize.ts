/** 候选题目 → 规范 Question；提交前唯一校验入口，不信任抽取阶段的猜测。 */
import { isKnownQuestionType, questionTypeMeta } from "../question-types";
import { validateSubjectiveContent } from "../subjective";
import { fingerprintQuestion } from "../vault";
import type { Choice, Question, SubjectiveContent } from "../types";
import { candidateRubric, candidateSubjectiveParts, type CandidateIssue, type CandidateQuestion } from "./model";
import { evaluateCandidate } from "./recognize";

export interface NormalizeOptions {
  /** 表格未提供题号时由调用方给出一个不冲突的临时题号。 */
  fallbackId?: (candidate: CandidateQuestion, index: number) => string;
  /** 从资料导入时用生成的唯一题号，避免不同资料中“1、2”题号互相撞车。 */
  preferFallbackIds?: boolean;
  reservedIds?: Iterable<string>;
}

export interface NormalizedCandidate {
  candidateId: string;
  question?: Question;
  issues: CandidateIssue[];
}

export function validateCandidate(c: CandidateQuestion): CandidateIssue[] {
  evaluateCandidate(c);
  const issues = [...c.issues];
  if (c.answerPresence === "not_found") issues.push({ code: "answer-not-found", message: "提交前请补填参考答案，或勾选“本题无参考答案”", severity: "error", field: "answer" });
  // 仅凭“猜测题型”的候选需要人工确认，不允许悄悄以猜测结果入库。
  if (c.issues.some((i) => i.code === "guessed-type") && !c.confirmed && c.status !== "ready") issues.push({ code: "needs-confirmation", message: "题型来自推测，请核对并点击“确认候选”", severity: "error", field: "type" });
  return issues;
}

/** 将人工校对后的候选转成规范 Question；字段级错误会阻止该候选入库。 */
export function candidateToQuestion(c: CandidateQuestion, fallbackId?: string, preferFallback = false): NormalizedCandidate {
  const issues = validateCandidate(c);
  if (issues.some((i) => i.severity === "error" || i.code === "needs-confirmation" || i.code === "answer-not-found")) {
    return { candidateId: c.id, issues };
  }
  let type = c.type;
  if (!isKnownQuestionType(type)) {
    return { candidateId: c.id, issues: [...issues, { code: "unknown-type", message: "题型不在注册表中", severity: "error", field: "type" }] };
  }
  const meta = questionTypeMeta(type);
  if (c.confirmed && type === "single" && c.choices.length >= 2 && /^[A-H]$/.test(c.answer) && false) type = type;
  let choices: Choice[] = [];
  let answer = c.answer.trim();
  if (["single", "multi", "truefalse", "code"].includes(type)) {
    const texts = c.choices.length >= 2 ? c.choices : type === "truefalse" ? ["正确", "错误"] : [];
    choices = texts.map((text, index) => ({ letter: String.fromCharCode(65 + index), text: text.trim() }));
    if (type === "truefalse" && !c.answer.trim()) answer = "A";
    answer = type === "multi" ? [...new Set(answer.toUpperCase().replace(/[^A-H]/g, "").split(""))].sort().join("") : answer.toUpperCase().replace(/[^A-H]/g, "");
  } else if (!meta.subjective) {
    choices = c.choices.map((text, index) => ({ letter: String.fromCharCode(65 + index), text: text.trim() }));
  }
  const objective = ["single", "multi", "truefalse", "code"].includes(type);
  if (objective) {
    if (choices.length < 2) return { candidateId: c.id, issues: [...issues, { code: "choices-shortage", message: "选择题至少需要两个选项", severity: "error", field: "choices" }] };
    if (c.answerPresence !== "declared_none") {
      if (!answer) return { candidateId: c.id, issues: [...issues, { code: "answer-not-found", message: "请填写答案或标记无参考答案", severity: "error", field: "answer" }] };
      if ((type !== "multi" && answer.length !== 1) || answer.split("").some((l) => !choices.some((ch) => ch.letter === l))) return { candidateId: c.id, issues: [...issues, { code: "answer-format", message: "答案应为已有选项的字母", severity: "error", field: "answer" }] };
    }
  }
  if (!meta.subjective && meta.input !== "longText" && !objective && c.answerPresence !== "declared_none" && !answer) {
    return { candidateId: c.id, issues: [...issues, { code: "answer-not-found", message: "请填写参考答案或标记无参考答案", severity: "error", field: "answer" }] };
  }
  let subjective: SubjectiveContent | undefined;
  if (meta.subjective) {
    const parts = candidateSubjectiveParts(c);
    const rubric = candidateRubric(c);
    const hasAny = parts.length > 0 || c.material?.trim() || (rubric && rubric.length > 0) || c.maxScore !== undefined;
    if (hasAny) {
      const draft: SubjectiveContent = {
        version: 1, ...(c.material?.trim() ? { material: c.material.trim() } : {}),
        ...(c.maxScore !== undefined ? { maxScore: c.maxScore } : {}),
        ...(rubric && rubric.length ? { rubric } : {}), ...(parts.length ? { parts } : {}),
      };
      const errors = validateSubjectiveContent(draft);
      if (errors.length) return { candidateId: c.id, issues: [...issues, ...errors.map((message) => ({ code: "subjective-invalid", message, severity: "error" as const }))] };
      subjective = draft;
    }
  }
  const id = ((preferFallback && fallbackId) ? fallbackId : (c.number || fallbackId || c.id)).trim();
  if (!id) return { candidateId: c.id, issues: [...issues, { code: "missing-id", message: "题号为空", severity: "error", field: "number" }] };
  const question: Question = {
    id, type, stem: c.stem.trim(), choices, answer, explanation: c.explanation?.trim() ?? "",
    ...(c.answerPresence === "declared_none" ? { referenceStatus: "missing" as const } : {}),
    ...(subjective ? { subjective } : {}),
  };
  const qMeta: NonNullable<Question["meta"]> = {};
  if (c.tags?.length) qMeta.tags = [...c.tags];
  if (c.difficulty !== undefined) qMeta.difficulty = c.difficulty;
  if (c.chapter?.trim()) qMeta.chapter = c.chapter.trim();
  if (Object.keys(qMeta).length) question.meta = qMeta;
  return { candidateId: c.id, question, issues };
}

export function normalizeCandidates(candidates: CandidateQuestion[], options: NormalizeOptions = {}): { results: NormalizedCandidate[]; questions: Question[]; errors: { candidateId: string; message: string }[] } {
  const results: NormalizedCandidate[] = []; const questions: Question[] = []; const errors: { candidateId: string; message: string }[] = [];
  const usedIds = new Set<string>();
  for (const id of options.reservedIds ?? []) usedIds.add(id);
  candidates.forEach((c, index) => {
    if (c.status === "ignored") return;
    let fallback = options.fallbackId?.(c, index);
    if (!c.number && fallback && usedIds.has(fallback)) fallback = `${fallback}-${index + 1}`;
    if (!options.preferFallbackIds && (c.number || fallback) && usedIds.has(c.number || fallback || "")) {
      results.push({ candidateId: c.id, issues: [{ code: "duplicate-id", message: `题号 ${c.number || fallback} 与前面的候选重复`, severity: "error", field: "number" }] });
      errors.push({ candidateId: c.id, message: `题号 ${c.number || fallback} 重复` });
      return;
    }
    const normalized = candidateToQuestion(c, fallback, options.preferFallbackIds);
    results.push(normalized);
    if (normalized.question) { questions.push(normalized.question); usedIds.add(normalized.question.id); }
    else for (const issue of normalized.issues.filter((i) => i.severity === "error" || i.code === "needs-confirmation")) errors.push({ candidateId: c.id, message: issue.message });
  });
  return { results, questions, errors };
}

export function questionFingerprint(question: Question): string { return fingerprintQuestion(question); }
