/** 版本化学习数据与纯领域操作。所有修改先返回新状态，由持久化层确认落盘。 */
import { checkAnswer, parseBankDetailed, serializeBank } from "./bank";
import type { ParseDiagnostic } from "./bank";
import {
  applyObjectiveOutcome, applyProgrammingAssessment, localDateKey,
} from "./review";
import type { MasteryRecord } from "./review";
import { DEFAULT_EDITOR_SETTINGS } from "./editor";
import type { EditorSettings } from "./editor";
import type { Bank, BankMetadata, Question, QuestionMetadata, QuizMode } from "./types";

export const VAULT_SCHEMA_VERSION = 1 as const;
export type SelfAssessment = "pending" | "review" | "mastered";

export interface StoredQuestion extends Question {
  uid: string;
  fingerprint: string;
  fingerprintVersion: 1;
  meta?: QuestionMetadata;
  deletedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface StoredBank extends BankMetadata {
  uid: string;
  title: string;
  metadata?: BankMetadata;
  questions: StoredQuestion[];
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface AnswerState {
  value: string;
  revealed: boolean;
  referenceViewed: boolean;
  selfAssessment: SelfAssessment;
  correct: boolean | null;
  /** 即时反馈已记过一次，结束时不得二次累加。 */
  masteryRecordedAt?: number;
  /** 编程自评已落库的时间，结束时不得二次累加。 */
  assessmentRecordedAt?: number;
  updatedAt: number;
}

export interface TrainingConfig {
  tags: string[];
  difficulty: number | null;
  shuffle: boolean;
  seed: number;
  onlyUnseen: boolean;
  onlyWrong: boolean;
  onlyStarred: boolean;
  count: number | null;
}

export const DEFAULT_TRAINING: TrainingConfig = {
  tags: [], difficulty: null, shuffle: false, seed: 1,
  onlyUnseen: false, onlyWrong: false, onlyStarred: false, count: null,
};

export interface ActiveDraft {
  id: string;
  bankUid: string;
  mode: QuizMode;
  order: string[];
  currentIndex: number;
  answers: Record<string, AnswerState>;
  startedAt: number;
  /** 墙上总用时 = base + (runningSince ? now-runningSince : 0)。暂停时 base 结算、runningSince=null。 */
  elapsedBaseMs: number;
  elapsedRunningSince: number | null;
  /** 经前台/未空闲规则核算的有效学习毫秒。 */
  studyAccumulatedMs: number;
  studyTickAt: number;
  lastInteractionAt: number;
  paused: boolean;
  pausedAt: number | null;
  source: "normal" | "review" | "training";
  updatedAt: number;
}

export interface CompletionAnswer {
  questionUid: string;
  number: string;
  type: string;
  stem: string;
  choices: { letter: string; text: string }[];
  userAnswer: string;
  correctAnswer: string;
  explanation: string;
  revealed: boolean;
  correct: boolean | null;
  referenceViewed: boolean;
  selfAssessment: SelfAssessment;
}

export interface CompletionRecord {
  id: string;
  bankUid: string;
  bankTitle: string;
  mode: QuizMode;
  source: ActiveDraft["source"];
  startedAt: number;
  finishedAt: number;
  reason: "finished" | "ended";
  objectiveTotal: number;
  objectiveAnswered: number;
  objectiveCorrect: number;
  programmingTotal: number;
  programmingPending: number;
  programmingReview: number;
  programmingMastered: number;
  elapsedMs: number;
  studyMs: number;
  answers: CompletionAnswer[];
}

export interface BankVersion {
  savedAt: number;
  bank: StoredBank;
  reason: string;
}

export interface VaultPreferences {
  theme: "light" | "dark";
  lastView: string;
  lastBankUid: string | null;
  savedQuizMode: QuizMode;
  reviewPageSize: number;
  editor: EditorSettings;
  training: Record<string, TrainingConfig>;
}

export interface Vault {
  schemaVersion: typeof VAULT_SCHEMA_VERSION;
  revision: number;
  updatedAt: string;
  banks: StoredBank[];
  stars: Record<string, boolean>;
  mastery: Record<string, MasteryRecord>;
  history: CompletionRecord[];
  activeDrafts: Record<string, ActiveDraft>;
  undoDrafts: Record<string, ActiveDraft>;
  versions: Record<string, BankVersion[]>;
  preferences: VaultPreferences;
}

export interface VaultEnvelope {
  format: "study-questions-vault";
  version: 1;
  savedAt: string;
  checksum: string;
  payload: string;
}

export interface ImportChanges {
  added: string[];
  modified: string[];
  modifiedByRelink: string[];
  removed: string[];
  unchanged: string[];
  conflicts: string[];
}

export interface ImportPreview {
  next: Vault;
  targetBankUid: string;
  changes: ImportChanges;
  diagnostics: ParseDiagnostic[];
}

export function newId(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${uuid}`;
}

export function cloneVault(vault: Vault): Vault {
  return JSON.parse(JSON.stringify(vault)) as Vault;
}

export function blankVault(now = Date.now()): Vault {
  return {
    schemaVersion: VAULT_SCHEMA_VERSION, revision: 0, updatedAt: new Date(now).toISOString(),
    banks: [], stars: {}, mastery: {}, history: [], activeDrafts: {}, undoDrafts: {}, versions: {},
    preferences: {
      theme: "light", lastView: "home", lastBankUid: null, savedQuizMode: "instant", reviewPageSize: 8,
      editor: { ...DEFAULT_EDITOR_SETTINGS }, training: {},
    },
  };
}

function fnv64(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(input);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

/** 版本化内容指纹 v1：题型 + 规范题干 + 规范选项；答案/解析不参与“同一题”身份。 */
export function fingerprintQuestion(q: Pick<Question, "type" | "stem" | "choices">): string {
  const norm = (s: string) => s.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim();
  const choices = q.choices.map((c) => `${c.letter.toUpperCase()}:${norm(c.text)}`).join("\x1e");
  return `v1:${fnv64([q.type, norm(q.stem), choices].join("\x1f"))}`;
}

function coreFromQuestion(q: Question): Question {
  const core: Question = { id: q.id, type: q.type, stem: q.stem, choices: q.choices.map((c) => ({ ...c })), answer: q.answer, explanation: q.explanation };
  const meta = q.meta ? { ...q.meta, tags: q.meta.tags ? [...q.meta.tags] : undefined } : undefined;
  if (meta) core.meta = meta;
  return core;
}

export function coreFromStored(q: StoredQuestion): Question {
  return coreFromQuestion(q);
}

function sameQuestion(a: Question, b: Question, ignoreId = false): boolean {
  return (ignoreId || a.id === b.id) && a.type === b.type && a.stem === b.stem && a.answer === b.answer
    && a.explanation === b.explanation && JSON.stringify(a.choices) === JSON.stringify(b.choices)
    && JSON.stringify(a.meta ?? null) === JSON.stringify(b.meta ?? null);
}

export function activeQuestions(bank: StoredBank): StoredQuestion[] {
  return bank.questions.filter((q) => q.deletedAt === undefined);
}

export function activeBanks(vault: Vault): StoredBank[] {
  return vault.banks.filter((b) => b.deletedAt === undefined);
}

export function findBank(vault: Vault, uid: string): StoredBank | undefined {
  return vault.banks.find((b) => b.uid === uid);
}

function makeStoredQuestion(q: Question, uid: string, now: number): StoredQuestion {
  return {
    ...coreFromQuestion(q), uid, fingerprint: fingerprintQuestion(q), fingerprintVersion: 1,
    createdAt: now, updatedAt: now,
  };
}

function makeStoredBank(parsed: Bank, now: number, uid = newId("bank")): StoredBank {
  const bank: StoredBank = {
    uid, title: parsed.title, questions: parsed.questions.map((q) => makeStoredQuestion(q, newId("q"), now)),
    createdAt: now, updatedAt: now,
  };
  if (parsed.metadata) bank.metadata = { ...parsed.metadata, tags: parsed.metadata.tags ? [...parsed.metadata.tags] : undefined };
  return bank;
}

/** 一次性迁移旧 localStorage；旧标题/题号只作为迁移输入，此后所有引用使用 uid。 */
export function migrateLegacy(banks: Bank[], mistakes: Record<string, { wrong: string[]; starred: string[] }>, now = Date.now()): Vault {
  const vault = blankVault(now);
  for (const legacy of banks) {
    if (!legacy || !Array.isArray(legacy.questions)) continue;
    const dedup = new Set(vault.banks.map((b) => b.title));
    let title = legacy.title || "未命名题库";
    if (dedup.has(title)) title = `${title}（迁移 ${vault.banks.length + 1}）`;
    const bank = makeStoredBank({ ...legacy, title }, now);
    vault.banks.push(bank);
    const legacyMistake = mistakes[legacy.title];
    if (legacyMistake) {
      for (const id of legacyMistake.wrong ?? []) {
        const q = bank.questions.find((item) => item.id === id);
        if (q && q.type !== "programming") {
          vault.mastery[q.uid] = {
            ...applyObjectiveOutcome(null, q.uid, bank.uid, false, now),
            nextReviewDate: localDateKey(now), notes: "由旧错题记录迁移",
          };
        }
      }
      for (const id of legacyMistake.starred ?? []) {
        const q = bank.questions.find((item) => item.id === id);
        if (q) vault.stars[q.uid] = true;
      }
    }
  }
  return vault;
}

/** 备份解码入口：校验结构、版本并做纯升级自检（当前只有 v1）。 */
export function normalizeVault(raw: unknown): Vault {
  if (!raw || typeof raw !== "object") throw new Error("数据不是对象");
  const candidate = raw as Partial<Vault>;
  if (candidate.schemaVersion !== VAULT_SCHEMA_VERSION) throw new Error(`不支持的数据版本：${String(candidate.schemaVersion)}`);
  if (!Array.isArray(candidate.banks) || !Array.isArray(candidate.history) || !candidate.preferences) throw new Error("学习数据缺少必要字段");
  const base = blankVault();
  const merged: Vault = {
    ...base, ...candidate, schemaVersion: VAULT_SCHEMA_VERSION,
    stars: candidate.stars ?? {}, mastery: candidate.mastery ?? {},
    activeDrafts: candidate.activeDrafts ?? {}, undoDrafts: candidate.undoDrafts ?? {}, versions: candidate.versions ?? {},
    preferences: { ...base.preferences, ...candidate.preferences, editor: { ...base.preferences.editor, ...candidate.preferences.editor }, training: candidate.preferences.training ?? {} },
  };
  for (const bank of merged.banks) {
    if (!bank.uid || !Array.isArray(bank.questions)) throw new Error("题库结构损坏");
    for (const q of bank.questions) if (!q.uid || !q.fingerprint) throw new Error("题目稳定身份缺失");
  }
  return merged;
}

export function previewImport(
  vault: Vault,
  parsed: Bank,
  diagnostics: ParseDiagnostic[],
  options: { targetBankUid?: string | null; linkCandidates?: boolean; now?: number } = {},
): ImportPreview {
  const now = options.now ?? Date.now();
  const next = cloneVault(vault);
  let target = options.targetBankUid ? findBank(next, options.targetBankUid) : undefined;
  if (target?.deletedAt !== undefined) target = undefined;
  let isNew = false;
  if (!target) {
    target = makeStoredBank({ ...parsed, questions: [] }, now);
    next.banks.push(target);
    isNew = true;
  } else {
    const versions = next.versions[target.uid] ?? [];
    versions.push({ savedAt: now, bank: JSON.parse(JSON.stringify(target)) as StoredBank, reason: "导入覆盖前自动备份" });
    next.versions[target.uid] = versions.slice(-12);
  }
  const changes: ImportChanges = { added: [], modified: [], modifiedByRelink: [], removed: [], unchanged: [], conflicts: [] };
  // 仅本轮导入前已经存在的活动题参与“缺失暂挂”判断；
  // 本次新增的题尚未被任何既有草稿引用，不能在循环末尾被误标为软删。
  const previouslyActive = new Set(target.questions.filter((q) => q.deletedAt === undefined).map((q) => q.uid));
  const consumed = new Set<string>();
  const incomingFingerprints = new Map<string, number>();
  for (const q of parsed.questions) {
    const fp = fingerprintQuestion(q);
    incomingFingerprints.set(fp, (incomingFingerprints.get(fp) ?? 0) + 1);
  }
  const explicit = parsed.questions.filter((q) => q.meta?.id);
  const incomingByFp = new Map<string, Question[]>();
  for (const q of parsed.questions) {
    const fp = fingerprintQuestion(q);
    const list = incomingByFp.get(fp) ?? [];
    list.push(q);
    incomingByFp.set(fp, list);
  }
  // 显式 ID 优先占位，避免另一道同指纹题把带 ID 的题挤到新增分支。
  const ordered = [...explicit, ...parsed.questions.filter((q) => !q.meta?.id)];
  for (const incoming of ordered) {
    const fp = fingerprintQuestion(incoming);
    let match: StoredQuestion | undefined;
    const explicitId = incoming.meta?.id;
    if (explicitId) match = target.questions.find((x) => !consumed.has(x.uid) && (x.uid === explicitId || x.meta?.id === explicitId));
    if (!match && (incomingFingerprints.get(fp) ?? 0) === 1) {
      const fpMatches = target.questions.filter((x) => !consumed.has(x.uid) && x.fingerprint === fp);
      if (fpMatches.length === 1) match = fpMatches[0];
      else if (fpMatches.length > 1) changes.conflicts.push(`内容指纹 ${fp} 在原题库出现 ${fpMatches.length} 次，未自动合并`);
    }
    if (!match && (incomingFingerprints.get(fp) ?? 0) > 1) {
      changes.conflicts.push(`导入内容中「Q${incoming.id}」与他题指纹相同，按独立题目保留`);
    }
    if (!match && options.linkCandidates) {
      const candidates = target.questions.filter((x) => !consumed.has(x.uid) && x.deletedAt === undefined && x.id === incoming.id);
      if (candidates.length === 1) {
        match = candidates[0];
        changes.modifiedByRelink.push(`Q${incoming.id}`);
      }
    }
    if (match) {
      consumed.add(match.uid);
      const core = coreFromQuestion(incoming);
      if (match.deletedAt !== undefined) {
        delete match.deletedAt;
        Object.assign(match, core, { fingerprint: fp, updatedAt: now });
        changes.added.push(`Q${incoming.id}`);
      } else if (sameQuestion(match, core)) {
        changes.unchanged.push(`Q${incoming.id}`);
      } else {
        Object.assign(match, core, { fingerprint: fp, updatedAt: now });
        changes.modified.push(`Q${incoming.id}`);
      }
    } else {
      const stored = makeStoredQuestion(incoming, newId("q"), now);
      target.questions.push(stored);
      changes.added.push(`Q${incoming.id}`);
    }
  }
  for (const q of target.questions) {
    if (!previouslyActive.has(q.uid) || consumed.has(q.uid) || q.deletedAt !== undefined) continue;
    q.deletedAt = now;
    q.updatedAt = now;
    changes.removed.push(`Q${q.id}`);
  }
  target.title = parsed.title || target.title;
  if (parsed.metadata) target.metadata = { ...parsed.metadata, tags: parsed.metadata.tags ? [...parsed.metadata.tags] : undefined };
  target.updatedAt = now;
  target.title = parsed.title || target.title;
  if (isNew) target.title = parsed.title || "未命名题库";
  return { next, targetBankUid: target.uid, changes, diagnostics };
}

export function createEmptyAnswer(now: number): AnswerState {
  return { value: "", revealed: false, referenceViewed: false, selfAssessment: "pending", correct: null, updatedAt: now };
}

export function startDraft(
  vault: Vault,
  bankUid: string,
  mode: QuizMode,
  order: string[],
  now: number,
  source: ActiveDraft["source"] = "normal",
): ActiveDraft {
  const old = vault.activeDrafts[bankUid];
  if (old) vault.undoDrafts[bankUid] = JSON.parse(JSON.stringify(old)) as ActiveDraft;
  const draft: ActiveDraft = {
    id: newId("draft"), bankUid, mode, order: [...order], currentIndex: 0, answers: {},
    startedAt: now, elapsedBaseMs: 0, elapsedRunningSince: now,
    studyAccumulatedMs: 0, studyTickAt: now, lastInteractionAt: now,
    paused: false, pausedAt: null, source, updatedAt: now,
  };
  vault.activeDrafts[bankUid] = draft;
  return draft;
}

export function elapsedMs(draft: ActiveDraft, now: number): number {
  return Math.max(0, draft.elapsedBaseMs + (draft.elapsedRunningSince !== null ? Math.max(0, now - draft.elapsedRunningSince) : 0));
}

/** 仅在调用方确认处于前台时累加；空闲 5 分钟后不再计数，任何新交互重新激活。 */
export function sampleStudy(draft: ActiveDraft, now: number, foreground: boolean, idleMs = 5 * 60_000): number {
  const delta = now - draft.studyTickAt;
  if (foreground && !draft.paused && delta > 0) {
    const activeUntil = Math.min(now, draft.lastInteractionAt + idleMs);
    const countedFrom = Math.max(draft.studyTickAt, draft.lastInteractionAt);
    if (activeUntil > countedFrom) draft.studyAccumulatedMs += activeUntil - countedFrom;
  }
  draft.studyTickAt = now;
  return draft.studyAccumulatedMs;
}

export function studyMs(draft: ActiveDraft, now: number, foreground: boolean): number {
  const copy = { ...draft };
  return sampleStudy(copy, now, foreground);
}

export function touchDraft(draft: ActiveDraft, now: number): void {
  if (!draft.paused) draft.lastInteractionAt = now;
}

export function togglePause(draft: ActiveDraft, now: number, foreground = true): void {
  if (draft.paused) {
    draft.paused = false;
    draft.elapsedRunningSince = now;
    draft.pausedAt = null;
    draft.lastInteractionAt = now;
    draft.studyTickAt = now;
  } else {
    // 纯函数自身先结算，避免调用方遗漏采样；同刻重复结算不会重复累计。
    sampleStudy(draft, now, foreground);
    draft.elapsedBaseMs = elapsedMs(draft, now);
    draft.elapsedRunningSince = null;
    draft.paused = true;
    draft.pausedAt = now;
    draft.studyTickAt = now;
  }
  draft.updatedAt = now;
}

export function checkpointDraft(draft: ActiveDraft, now: number, foreground: boolean): void {
  sampleStudy(draft, now, foreground);
  if (draft.elapsedRunningSince !== null) {
    draft.elapsedBaseMs = elapsedMs(draft, now);
    draft.elapsedRunningSince = now;
  }
  draft.updatedAt = now;
}

export function restoreUndoDraft(vault: Vault, bankUid: string): ActiveDraft | null {
  const undo = vault.undoDrafts[bankUid];
  if (!undo) return null;
  const current = vault.activeDrafts[bankUid];
  vault.activeDrafts[bankUid] = undo;
  if (current) vault.undoDrafts[bankUid] = current;
  else delete vault.undoDrafts[bankUid];
  return undo;
}

export function orderForDraft(vault: Vault, draft: ActiveDraft): StoredQuestion[] {
  const bank = findBank(vault, draft.bankUid);
  if (!bank) return [];
  const byUid = new Map(bank.questions.map((q) => [q.uid, q]));
  return draft.order.map((uid) => byUid.get(uid)).filter((q): q is StoredQuestion => !!q && q.deletedAt === undefined);
}

export function answerObjective(q: Question, answer: AnswerState, revealed: boolean): AnswerState {
  const next = { ...answer, revealed, updatedAt: Date.now() };
  if (q.type === "programming") {
    next.correct = null;
    next.referenceViewed = revealed;
  } else {
    next.correct = revealed ? checkAnswer(q, answer.value) : null;
  }
  return next;
}

export function recordObjectiveResult(vault: Vault, bank: StoredBank, q: StoredQuestion, correct: boolean, now: number): void {
  if (q.type === "programming") return;
  vault.mastery[q.uid] = applyObjectiveOutcome(vault.mastery[q.uid] ?? null, q.uid, bank.uid, correct, now);
}

export function recordProgrammingAssessment(vault: Vault, bank: StoredBank, q: StoredQuestion, outcome: "review" | "mastered", now: number): void {
  vault.mastery[q.uid] = applyProgrammingAssessment(vault.mastery[q.uid] ?? null, q.uid, bank.uid, outcome, now);
}

function completionOutcome(q: Question, answer: AnswerState | undefined, revealedByFinish: boolean): { correct: boolean | null; revealed: boolean; selfAssessment: SelfAssessment; evidenceCorrect: boolean } {
  const current = answer ?? createEmptyAnswer(0);
  if (q.type === "programming") {
    return {
      correct: null, revealed: current.revealed || current.referenceViewed, selfAssessment: current.selfAssessment,
      evidenceCorrect: false,
    };
  }
  const revealed = revealedByFinish || current.revealed;
  const correct = revealed && checkAnswer(q, current.value);
  return { correct, revealed, selfAssessment: current.selfAssessment, evidenceCorrect: correct };
}

/** 完成/主动结束：冻结快照、更新六类客观题统计与相应掌握记录，再移除活动草稿。 */
export function finishDraft(
  vault: Vault, draft: ActiveDraft, reason: "finished" | "ended", now: number, foreground: boolean, revealAll: boolean,
): CompletionRecord | null {
  // 交卷必须具备当前活动草稿身份；双击/过期引用不得重复追加历史或二次更新掌握度。
  if (vault.activeDrafts[draft.bankUid]?.id !== draft.id) return null;
  sampleStudy(draft, now, foreground);
  const bank = findBank(vault, draft.bankUid);
  const title = bank?.title ?? "已删除题库";
  const record: CompletionRecord = {
    id: newId("record"), bankUid: draft.bankUid, bankTitle: title, mode: draft.mode, source: draft.source,
    startedAt: draft.startedAt, finishedAt: now, reason,
    objectiveTotal: 0, objectiveAnswered: 0, objectiveCorrect: 0,
    programmingTotal: 0, programmingPending: 0, programmingReview: 0, programmingMastered: 0,
    elapsedMs: elapsedMs(draft, now), studyMs: draft.studyAccumulatedMs, answers: [],
  };
  const ordered = bank ? orderForDraft(vault, draft) : [];
  for (const q of ordered) {
    const ans = draft.answers[q.uid];
    const outcome = completionOutcome(q, ans, revealAll);
    const row: CompletionAnswer = {
      questionUid: q.uid, number: q.id, type: q.type, stem: q.stem,
      choices: q.choices.map((c) => ({ ...c })), userAnswer: ans?.value ?? "", correctAnswer: q.answer,
      explanation: q.explanation, revealed: outcome.revealed, correct: outcome.correct,
      referenceViewed: ans?.referenceViewed ?? false, selfAssessment: outcome.selfAssessment,
    };
    record.answers.push(row);
    if (q.type === "programming") {
      record.programmingTotal++;
      if (outcome.selfAssessment === "pending") record.programmingPending++;
      else if (outcome.selfAssessment === "review") record.programmingReview++;
      else record.programmingMastered++;
    } else {
      record.objectiveTotal++;
      if ((ans?.value ?? "").trim()) record.objectiveAnswered++;
      if (outcome.evidenceCorrect) record.objectiveCorrect++;
      if (outcome.revealed && ans && ans.value.trim() && ans.masteryRecordedAt === undefined) {
        vault.mastery[q.uid] = applyObjectiveOutcome(vault.mastery[q.uid] ?? null, q.uid, bank!.uid, outcome.evidenceCorrect, now);
      }
    }
  }
  vault.history.push(record);
  if (bank) {
    for (const q of ordered) {
      if (q.type !== "programming") continue;
      const assessment = draft.answers[q.uid]?.selfAssessment ?? "pending";
      if (assessment === "pending" || draft.answers[q.uid]?.assessmentRecordedAt !== undefined) continue;
      vault.mastery[q.uid] = applyProgrammingAssessment(vault.mastery[q.uid] ?? null, q.uid, bank.uid, assessment, now);
    }
  }
  // 完成不等于丢弃：保留刚交卷的原始作答供页内“恢复上一轮草稿”；
  // 客观/编程掌握档案分别由 masteryRecordedAt / assessmentRecordedAt 防重复记账。
  vault.undoDrafts[draft.bankUid] = JSON.parse(JSON.stringify(draft)) as ActiveDraft;
  delete vault.activeDrafts[draft.bankUid];
  return record;
}

export function trashBank(vault: Vault, bankUid: string, now: number): boolean {
  const bank = findBank(vault, bankUid);
  if (!bank || bank.deletedAt !== undefined) return false;
  vault.versions[bankUid] = [...(vault.versions[bankUid] ?? []), { savedAt: now, bank: JSON.parse(JSON.stringify(bank)) as StoredBank, reason: "移入回收站前" }].slice(-12);
  bank.deletedAt = now;
  bank.updatedAt = now;
  return true;
}

export function restoreBank(vault: Vault, bankUid: string, now: number): boolean {
  const bank = findBank(vault, bankUid);
  if (!bank || bank.deletedAt === undefined) return false;
  delete bank.deletedAt;
  bank.updatedAt = now;
  return true;
}

export function exportReviewPaper(
  vault: Vault, bankUid: string, selection: "wrong" | "starred" | "record-wrong", record?: CompletionRecord,
): string {
  const bank = findBank(vault, bankUid);
  const questions: StoredQuestion[] = [];
  if (selection === "record-wrong" && record) {
    const bankQs = new Map((bank?.questions ?? []).map((q) => [q.uid, q]));
    for (const row of record.answers) {
      if (row.type === "programming" || row.correct !== false) continue;
      const q = bankQs.get(row.questionUid);
      if (q) questions.push(q);
    }
  } else if (bank) {
    for (const q of activeQuestions(bank)) {
      if (selection === "starred" ? vault.stars[q.uid] : vault.mastery[q.uid]?.state === "review" && vault.mastery[q.uid]?.wrongCount) questions.push(q);
    }
  }
  const label = selection === "starred" ? "收藏" : selection === "wrong" ? "错题" : "本次错题";
  return serializeBank({
    title: `${label}复习 · ${bank?.title ?? record?.bankTitle ?? "题库"}`,
    metadata: { source: "Study-Questions 复习卷", version: "1", tags: [label, "复习"], description: bankUid ? `来源题库：${bankUid}` : "来自完成记录" },
    questions: questions.map((q) => ({ ...coreFromQuestion(q), meta: { ...q.meta, id: q.uid } })),
  });
}

/** 训练筛选纯函数：不同字段交集、同字段多值并集；零匹配保持为空。 */
export function selectTrainingQuestions(vault: Vault, bank: StoredBank, config: TrainingConfig): StoredQuestion[] {
  let list = activeQuestions(bank).filter((q) => {
    const tags = q.meta?.tags ?? [];
    const rec = vault.mastery[q.uid];
    if (config.tags.length && !config.tags.some((tag) => tags.includes(tag))) return false;
    if (config.difficulty !== null && q.meta?.difficulty !== config.difficulty) return false;
    if (config.onlyUnseen && vault.history.some((h) => h.answers.some((a) => a.questionUid === q.uid && a.userAnswer.trim()))) return false;
    if (config.onlyWrong && !(rec && rec.wrongCount > 0)) return false;
    if (config.onlyStarred && !vault.stars[q.uid]) return false;
    return true;
  });
  if (config.shuffle) {
    let seed = (config.seed || 1) >>> 0 || 1;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [list[i], list[j]] = [list[j]!, list[i]!];
    }
  }
  const limit = config.count === null ? list.length : Math.max(0, Math.min(config.count, list.length));
  list = list.slice(0, limit);
  return list;
}

export function parseBankForVault(text: string): { bank: Bank; diagnostics: ParseDiagnostic[] } {
  return parseBankDetailed(text);
}
