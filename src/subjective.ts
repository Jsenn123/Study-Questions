/**
 * 六类主观题共享领域逻辑：单区/多小问归一、参考答案存在性、要点勾选与参考自评分、
 * 结构化内容校验。纯函数，不依赖 DOM 或存储。
 */
import { questionTypeMeta } from "./question-types";
import type {
  Question, RubricCriterion, SubjectiveAnswerFields, SubjectiveContent, SubjectivePart,
} from "./types";

export type SubjectiveAnswerState = SubjectiveAnswerFields;
export type AnswerPresence = "found" | "not_found" | "declared_none";

export interface LogicalSubjectivePart {
  /** 单区题为 "main"，多小问为题内稳定小问 ID。 */
  id: string;
  prompt: string;
  reference: string;
  explanation: string;
  points?: number;
  rubric: RubricCriterion[];
  /** 是否来自根 answer/explanation（单区题）而非 parts。 */
  root: boolean;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 归一化单区与多区：单区把根 answer/explanation 当作唯一小问，多区只看 parts。 */
export function logicalParts(q: Pick<Question, "stem" | "answer" | "explanation" | "subjective">): LogicalSubjectivePart[] {
  const parts = q.subjective?.parts;
  if (Array.isArray(parts) && parts.length > 0) {
    return parts.map((part) => ({
      id: part.id,
      prompt: part.prompt,
      reference: text(part.reference),
      explanation: text(part.explanation),
      points: isFiniteNumber(part.points) ? part.points : undefined,
      rubric: Array.isArray(part.rubric) ? part.rubric.filter(isCriterionLike) : [],
      root: false,
    }));
  }
  return [{
    id: "main",
    prompt: q.stem,
    reference: text(q.answer),
    explanation: text(q.explanation),
    points: isFiniteNumber(q.subjective?.maxScore) ? q.subjective?.maxScore : undefined,
    rubric: Array.isArray(q.subjective?.rubric) ? q.subjective!.rubric!.filter(isCriterionLike) : [],
    root: true,
  }];
}

function isCriterionLike(c: unknown): c is RubricCriterion {
  return !!c && typeof c === "object" && typeof (c as RubricCriterion).id === "string";
}

export function isSubjectiveQuestion(q: Pick<Question, "type">): boolean {
  return questionTypeMeta(q.type).subjective;
}

/** 参考答案存在性：declared_none 明确无答案；found 有原文；not_found 可能漏抽，待确认。 */
export function answerPresence(q: Pick<Question, "type" | "answer" | "subjective" | "referenceStatus">): AnswerPresence {
  if (q.referenceStatus === "missing") return "declared_none";
  if (!isSubjectiveQuestion(q)) {
    return text(q.answer).trim() ? "found" : "not_found";
  }
  const parts = q.subjective?.parts;
  if (Array.isArray(parts) && parts.length > 0) {
    return parts.some((p) => text(p.reference).trim().length > 0) ? "found" : "not_found";
  }
  return text(q.answer).trim() ? "found" : "not_found";
}

/** 是否具备可对照的参考答案/得分依据（rubric 也可作为自评依据）。 */
export function hasReferenceMaterial(q: Pick<Question, "type" | "answer" | "subjective" | "referenceStatus">): boolean {
  if (answerPresence(q) === "found") return true;
  if (q.subjective?.rubric?.length && q.subjective.rubric.some((c) => c.criterion.trim())) return true;
  return logicalParts({ stem: "", explanation: "", ...q }).some((p) => p.rubric.length > 0 && p.rubric.some((c) => c.criterion.trim()));
}

/** 读某个逻辑范围的作答文本：单区存于 answer.value，多区存于 subjective.parts[id]。 */
export function partText(q: Pick<Question, "subjective">, answer: SubjectiveAnswerFields, partId: string): string {
  const parts = q.subjective?.parts;
  if (Array.isArray(parts) && parts.length > 0) return text(answer.parts?.[partId]);
  return text((answer as { value?: string }).value) || text(answer.parts?.main);
}

/** 是否已有任何作答内容（文本或勾选）。 */
export function hasSubjectiveWork(q: Pick<Question, "subjective" | "stem" | "answer" | "explanation">, answer: SubjectiveAnswerFields & { value?: string }): boolean {
  return logicalParts(q).some((p) => partText(q, answer, p.id).trim().length > 0)
    || Object.values(answer.rubricChecks ?? {}).some(Boolean)
    || Object.values(answer.partRubricChecks ?? {}).some((checks) => Object.values(checks).some(Boolean));
}

export function isRubricChecked(answer: SubjectiveAnswerFields, part: LogicalSubjectivePart, criterionId: string): boolean {
  if (part.root) return !!answer.rubricChecks?.[criterionId];
  return !!answer.partRubricChecks?.[part.id]?.[criterionId];
}

export interface ScoreSummary {
  earned: number;
  possible: number;
  /** 至少有一条带分值要点，才存在可显示的参考自评分。 */
  scored: boolean;
}

/** 参考自评分：只累计用户勾选且带分值的要点，四舍五入到两位小数，不产生系统正误。 */
export function scoreRubric(q: Pick<Question, "stem" | "answer" | "explanation" | "subjective">, answer: SubjectiveAnswerFields): ScoreSummary {
  let earned = 0;
  let possible = 0;
  let scored = false;
  for (const part of logicalParts(q)) {
    for (const criterion of part.rubric) {
      if (!isFiniteNumber(criterion.points)) continue;
      scored = true;
      possible += criterion.points;
      if (isRubricChecked(answer, part, criterion.id)) earned += criterion.points;
    }
  }
  earned = Math.round(earned * 100) / 100;
  possible = Math.round(possible * 100) / 100;
  return { earned, possible, scored: scored && possible > 0 };
}

/** 写回由勾选导出的参考自评分；无带分值要点时清掉旧值。 */
export function withSelfScore(q: Pick<Question, "stem" | "answer" | "explanation" | "subjective">, answer: SubjectiveAnswerFields): SubjectiveAnswerFields {
  const summary = scoreRubric(q, answer);
  const next: SubjectiveAnswerFields = { ...answer };
  if (summary.scored) next.selfScore = summary.earned;
  else delete next.selfScore;
  return next;
}

/** 返回新的答案对象：切换一条要点勾选并重算参考自评分。 */
export function toggleRubricCheck(
  q: Pick<Question, "stem" | "answer" | "explanation" | "subjective">,
  answer: SubjectiveAnswerFields,
  part: LogicalSubjectivePart,
  criterionId: string,
  checked: boolean,
): SubjectiveAnswerFields {
  const next: SubjectiveAnswerFields = {
    ...answer,
    rubricChecks: { ...(answer.rubricChecks ?? {}) },
    partRubricChecks: Object.fromEntries(Object.entries(answer.partRubricChecks ?? {}).map(([k, v]) => [k, { ...v }])),
  };
  if (part.root) {
    if (checked) next.rubricChecks![criterionId] = true; else delete next.rubricChecks![criterionId];
  } else {
    const bucket = { ...(next.partRubricChecks![part.id] ?? {}) };
    if (checked) bucket[criterionId] = true; else delete bucket[criterionId];
    next.partRubricChecks![part.id] = bucket;
  }
  return withSelfScore(q, next);
}

export interface RubricValidationOptions {
  /** 该范围满分（整题 maxScore 或小问 points）。 */
  limit?: number;
  label: string;
}

/** 校验一组评分要点；返回人类可读错误列表。 */
export function validateRubric(rubric: unknown, options: RubricValidationOptions): string[] {
  const errors: string[] = [];
  if (rubric === undefined) return errors;
  if (!Array.isArray(rubric)) return [`${options.label}必须是数组`];
  const seen = new Set<string>();
  let pointsSum = 0;
  let scoredCount = 0;
  rubric.forEach((raw, index) => {
    const c = raw as Partial<RubricCriterion> | null;
    const where = `${options.label}第 ${index + 1} 项`;
    if (!c || typeof c !== "object") { errors.push(`${where}结构不合法`); return; }
    const id = text(c.id).trim();
    if (!id) errors.push(`${where}缺少 ID`);
    else if (seen.has(id)) errors.push(`${where} ID「${id}」重复`);
    seen.add(id);
    if (!text(c.criterion).trim()) errors.push(`${where}要点内容不能为空`);
    if (c.points !== undefined) {
      if (!isFiniteNumber(c.points)) errors.push(`${where}分值必须是数字`);
      else if (c.points < 0) errors.push(`${where}分值不能为负数`);
      else { pointsSum += c.points; scoredCount += 1; }
    }
    if (c.note !== undefined && typeof c.note !== "string") errors.push(`${where}备注必须是文本`);
  });
  if (scoredCount > 0) {
    const rounded = Math.round(pointsSum * 100) / 100;
    if (options.limit !== undefined) {
      if (scoredCount === rubric.length && rounded !== options.limit) {
        errors.push(`${options.label}分值合计 ${rounded} 与满分 ${options.limit} 不一致`);
      } else if (rounded > options.limit) {
        errors.push(`${options.label}分值合计 ${rounded} 超过满分 ${options.limit}`);
      }
    }
  }
  return errors;
}

/** 校验 SubjectiveContent 的结构、ID 唯一性、分值与文本完整性。 */
export function validateSubjectiveContent(subjective: unknown): string[] {
  if (subjective === undefined) return [];
  const errors: string[] = [];
  if (!subjective || typeof subjective !== "object") return ["主观题结构必须是对象"];
  const s = subjective as Partial<SubjectiveContent>;
  if (s.version !== 1) errors.push("主观题结构 version 必须为 1");
  if (s.material !== undefined && typeof s.material !== "string") errors.push("材料必须是文本");
  if (s.maxScore !== undefined) {
    if (!isFiniteNumber(s.maxScore)) errors.push("整题满分必须是数字");
    else if (s.maxScore <= 0) errors.push("整题满分必须大于 0");
  }
  if (s.parts !== undefined && !Array.isArray(s.parts)) errors.push("parts 必须是数组");
  const parts = Array.isArray(s.parts) ? (s.parts as Partial<SubjectivePart>[]) : [];
  if (s.parts !== undefined && s.parts.length === 0) errors.push("parts 若提供则至少包含一个小问");
  const seenParts = new Set<string>();
  let allPartsScored = parts.length > 0;
  let partPointsSum = 0;
  parts.forEach((part, index) => {
    const where = `小问 ${index + 1}`;
    if (!part || typeof part !== "object") { errors.push(`${where}结构不合法`); allPartsScored = false; return; }
    const id = text(part.id).trim();
    if (!id) errors.push(`${where}缺少 ID`);
    else if (seenParts.has(id)) errors.push(`${where} ID「${id}」重复`);
    seenParts.add(id);
    if (!text(part.prompt).trim()) errors.push(`${where}问题不能为空`);
    if (part.reference !== undefined && typeof part.reference !== "string") errors.push(`${where}参考答案必须是文本`);
    if (part.explanation !== undefined && typeof part.explanation !== "string") errors.push(`${where}解析必须是文本`);
    if (part.points !== undefined) {
      if (!isFiniteNumber(part.points)) { errors.push(`${where}分值必须是数字`); allPartsScored = false; }
      else if (part.points <= 0) { errors.push(`${where}分值必须大于 0`); allPartsScored = false; }
      else partPointsSum += part.points;
    } else allPartsScored = false;
    errors.push(...validateRubric(part.rubric, { limit: isFiniteNumber(part.points) ? part.points : undefined, label: `${where}评分要点` }));
  });
  if (parts.length > 0) {
    if (s.maxScore !== undefined && isFiniteNumber(s.maxScore)) {
      if (allPartsScored && Math.round(partPointsSum * 100) / 100 !== s.maxScore) {
        errors.push(`小问分值合计 ${partPointsSum} 与整题满分 ${s.maxScore} 不一致`);
      } else if (partPointsSum > s.maxScore) {
        errors.push(`小问已知分值合计 ${partPointsSum} 超过整题满分 ${s.maxScore}`);
      }
    }
    if (s.rubric !== undefined && Array.isArray(s.rubric) && s.rubric.length > 0) {
      errors.push("多小问题请在各自小问内填写评分要点，或清空根级要点");
    }
  } else {
    errors.push(...validateRubric(s.rubric, { limit: isFiniteNumber(s.maxScore) ? s.maxScore : undefined, label: "整题评分要点" }));
  }
  return errors;
}

/** 逻辑小问数量（单区题恒为 1）。 */
export function partCount(q: Pick<Question, "subjective">): number {
  const parts = q.subjective?.parts;
  return Array.isArray(parts) && parts.length > 0 ? parts.length : 1;
}

/** 题型展示名（未知类型保留原标签）。 */
export function typeLabel(type: string): string {
  return questionTypeMeta(type).label;
}
