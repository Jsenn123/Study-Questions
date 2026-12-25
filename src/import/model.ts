/**
 * 通用资料导入 —— 中立来源、候选题目与校对会话。
 *
 * 这一层只处理任务区数据：不读取/写入 Vault，不依赖 DOM。
 * 来源文本与中间块属于临时任务；“提交到题库”时才由 normalize 层变成 Question。
 */
import type { SubjectivePart, RubricCriterion } from "../types";

export type SourceFormat = "paste" | "txt" | "md" | "csv" | "tsv" | "html" | "json" | "unknown";

export type SourceLocator =
  | { page: number; rect?: [number, number, number, number]; charStart?: number; charEnd?: number }
  | { paragraph?: number; table?: number; row?: number; column?: number; line?: number }
  | { rangeStart: number; rangeEnd: number };

export interface SourceBlock {
  id: string;
  kind: "heading" | "paragraph" | "list-item" | "table" | "code" | "blockquote" | "answer" | "unknown";
  text?: string;
  level?: number;
  rows?: string[][];
  headers?: string[];
  locator: SourceLocator;
  confidence?: number;
  warnings?: string[];
  /** 该块在原文中的行范围（1 起，含首尾），用于候选证据回跳。 */
  lineStart?: number;
  lineEnd?: number;
}

export interface SourceDocument {
  sourceId: string;
  title: string;
  format: SourceFormat;
  sha256: string;
  blocks: SourceBlock[];
  warnings: string[];
  /** 导入工作区中的角色：题目卷/答案卷。规范题库直接解析时仍可用。 */
  role?: "questions" | "answers" | "material";
}

export interface SourceSpan {
  blockId: string;
  start: number;
  end: number;
  locator?: SourceLocator;
  role?: "questions" | "answers";
  /** 原文行号（1 起），用于“跳到原文”。 */
  lineStart?: number;
  lineEnd?: number;
}

export type CandidateStatus = "ready" | "needs_review" | "blocked" | "ignored";
export type IssueSeverity = "info" | "warning" | "error";

export interface CandidateIssue {
  code: string;
  message: string;
  severity: IssueSeverity;
  field?: string;
}

export interface CandidatePart {
  id: string;
  prompt: string;
  reference?: string;
  points?: number;
  rubric?: RubricCriterion[];
}

export interface CandidateQuestion {
  id: string;
  /** 原卷上的题号标签，仅用于展示与配对。 */
  number: string;
  type: string;
  stem: string;
  material?: string;
  parts?: CandidatePart[];
  maxScore?: number;
  rubric?: RubricCriterion[];
  choices: string[];
  answer: string;
  explanation?: string;
  answerPresence: "found" | "not_found" | "declared_none";
  answerEvidence?: SourceSpan[];
  sourceSpans: SourceSpan[];
  status: CandidateStatus;
  /** 用户已核对题型/字段，允许把“推测”或仅有提示的候选确认为可提交。 */
  confirmed?: boolean;
  confidence?: number;
  issues: CandidateIssue[];
  /** 人工改过后的字段；只做提示，不覆盖抽取证据。 */
  editedFields?: string[];
  original?: { type: string; stem: string; choices: string[]; answer: string };
  /** 是否允许在未发现参考答案时，由用户显式确认“无参考答案”提交。 */
  tags?: string[];
  chapter?: string;
  difficulty?: number;
  /** 保留来源表格未知列，预览时提示。 */
  extra?: Record<string, string>;
}

export interface ImportSession {
  id: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  documents: SourceDocument[];
  candidates: CandidateQuestion[];
  /** 未归属到任何题目的材料/答案片段/未知块。 */
  unattached: { blockId: string; text: string; reason: string; locator?: SourceLocator }[];
  issues: CandidateIssue[];
  /** 校对动作日志，撤销以整个会话快照实现。 */
  history: ImportSessionSnapshot[];
  targetBankUid: string | null;
  mode: "append" | "replace";
  /** 提交成功后用于幂等保护：相同会话版本只入库一次。 */
  committedFingerprint?: string;
}

export type ImportSessionSnapshot = Pick<ImportSession, "candidates" | "unattached" | "issues" | "mode" | "targetBankUid">;

export function cloneSession(s: ImportSession): ImportSession {
  return JSON.parse(JSON.stringify(s)) as ImportSession;
}

export function snapshotSession(s: ImportSession): ImportSessionSnapshot {
  return {
    candidates: JSON.parse(JSON.stringify(s.candidates)) as CandidateQuestion[],
    unattached: JSON.parse(JSON.stringify(s.unattached)) as ImportSession["unattached"],
    issues: JSON.parse(JSON.stringify(s.issues)) as CandidateIssue[],
    mode: s.mode,
    targetBankUid: s.targetBankUid,
  };
}

export function pushSessionHistory(session: ImportSession, label?: string): void {
  const snap = snapshotSession(session);
  const last = session.history[session.history.length - 1];
  if (!label && last && JSON.stringify(last) === JSON.stringify(snap)) return;
  session.history.push(snap);
  if (session.history.length > 40) session.history.shift();
  session.updatedAt = Date.now();
}

/** 撤销最近一次校对动作；会话建立前的初始快照也保留在 history[0]。 */
export function undoSession(session: ImportSession): boolean {
  const previous = session.history.pop();
  if (!previous) return false;
  session.candidates = previous.candidates;
  session.unattached = previous.unattached;
  session.issues = previous.issues;
  session.mode = previous.mode;
  session.targetBankUid = previous.targetBankUid;
  session.updatedAt = Date.now();
  return true;
}

export function newCandidate(input: Partial<CandidateQuestion> & { id: string }): CandidateQuestion {
  return {
    number: "", type: "", stem: "", choices: [], answer: "", answerPresence: "not_found",
    sourceSpans: [], status: "needs_review", issues: [], ...input,
  };
}

export function candidateSubjectiveParts(c: CandidateQuestion): SubjectivePart[] {
  return (c.parts ?? []).map((p) => ({
    id: p.id, prompt: p.prompt, ...(p.reference ? { reference: p.reference } : {}),
    ...(p.points !== undefined ? { points: p.points } : {}),
    ...(p.rubric?.length ? { rubric: p.rubric.map((r) => ({ ...r })) } : {}),
  }));
}

export function candidateRubric(c: CandidateQuestion): RubricCriterion[] | undefined {
  return c.rubric?.length ? c.rubric.map((r) => ({ ...r, ...(r.note ? { note: r.note } : {}) })) : undefined;
}
