/**
 * 导入任务区：管理校对会话、来源、候选编辑/撤销与提交到题库。
 * 只依赖抽象存储与纯 Vault 函数；桌面端负责真正写盘。
 */
import { activeBanks, findBank, previewImport } from "./vault";
import { sha256Hex } from "./import/sha256";
import {
  cloneSession, newCandidate, pushSessionHistory, snapshotSession, undoSession,
  type CandidateIssue, type CandidateQuestion, type ImportSession, type SourceBlock,
  type SourceDocument, type SourceFormat,
} from "./import/model";
import { documentFromSource, evaluateCandidate, recognizeDocument, type SourceInput } from "./import/recognize";
import { normalizeCandidates } from "./import/normalize";
import type { ImportChanges, ImportPreview, Vault } from "./vault";

export interface WorkspaceStorage {
  load(): Promise<string | null>;
  save(json: string): Promise<void>;
}

const STORAGE_KEY_FORMAT = "study-questions-import-workspace";
const STORAGE_VERSION = 1;

interface StoredWorkspace {
  format: typeof STORAGE_KEY_FORMAT;
  version: typeof STORAGE_VERSION;
  activeSessionId: string | null;
  sessions: ImportSession[];
}

export interface CommitOutcome {
  nextVault: Vault;
  targetBankUid: string;
  changes: ImportChanges;
  preview: ImportPreview;
  session: ImportSession;
}

export class ImportWorkspace {
  sessions: ImportSession[] = [];
  activeSessionId: string | null = null;
  private storage: WorkspaceStorage | null;
  private now: () => number;
  private saveChain: Promise<void> = Promise.resolve();

  constructor(storage: WorkspaceStorage | null = null, now: () => number = () => Date.now()) {
    this.storage = storage; this.now = now;
  }

  static async open(storage: WorkspaceStorage, now: () => number = () => Date.now()): Promise<ImportWorkspace> {
    const ws = new ImportWorkspace(storage, now);
    const raw = await storage.load();
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<StoredWorkspace>;
        if (parsed && parsed.format === STORAGE_KEY_FORMAT && parsed.version === STORAGE_VERSION && Array.isArray(parsed.sessions)) {
          ws.sessions = parsed.sessions.filter((s): s is ImportSession => !!s && typeof s.id === "string" && Array.isArray(s.candidates) && Array.isArray(s.documents));
          ws.activeSessionId = ws.sessions.some((s) => s.id === parsed.activeSessionId) ? (parsed.activeSessionId ?? null) : (ws.sessions[0]?.id ?? null);
          // 恢复时重新评估，避免旧版本保存的候选绕过最新校验。
          for (const s of ws.sessions) {
            if (!Array.isArray(s.history)) s.history = [];
            if (!Array.isArray(s.unattached)) s.unattached = [];
            if (!Array.isArray(s.issues)) s.issues = [];
            for (const c of s.candidates) if (c.status !== "ignored") evaluateCandidate(c);
          }
        } else {
          throw new Error("导入草稿格式无法识别；为避免覆盖数据，未创建空白工作区");
        }
      } catch (err) {
        if (err instanceof SyntaxError) throw new Error("导入草稿内容损坏，未覆盖现有文件；请先备份应用数据再清理草稿");
        throw err;
      }
    }
    return ws;
  }

  get active(): ImportSession | null { return this.sessions.find((s) => s.id === this.activeSessionId) ?? null; }
  session(id: string): ImportSession | undefined { return this.sessions.find((s) => s.id === id); }

  private touch(session: ImportSession): ImportSession { session.updatedAt = this.now(); return session; }

  private async persist(): Promise<void> {
    if (!this.storage) return;
    const snapshot: StoredWorkspace = {
      format: STORAGE_KEY_FORMAT, version: STORAGE_VERSION,
      activeSessionId: this.activeSessionId,
      // 历史快照最多保留最近 5 步，限制重复保存原文带来的占用。
      sessions: this.sessions.map((s) => ({ ...cloneSession(s), history: s.history.slice(-5) })),
    };
    const json = JSON.stringify(snapshot);
    // 允许下一次写入在前一次失败后重试，但必须把本次错误交给界面显示。
    this.saveChain = this.saveChain.catch(() => {}).then(() => this.storage!.save(json));
    await this.saveChain;
  }

  async newSession(title = "资料导入"): Promise<ImportSession> {
    const id = `imp-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const session: ImportSession = {
      id, createdAt: this.now(), updatedAt: this.now(), title, documents: [], candidates: [], unattached: [], issues: [],
      history: [], targetBankUid: null, mode: "append",
    };
    session.history.push(snapshotSession(session));
    this.sessions.unshift(session); this.activeSessionId = id;
    await this.persist();
    return session;
  }

  async selectSession(id: string | null): Promise<void> { this.activeSessionId = id && this.sessions.some((s) => s.id === id) ? id : null; await this.persist(); }

  async removeSession(id: string): Promise<void> {
    this.sessions = this.sessions.filter((s) => s.id !== id);
    if (this.activeSessionId === id) this.activeSessionId = this.sessions[0]?.id ?? null;
    await this.persist();
  }

  async clearEmptySessions(): Promise<void> {
    this.sessions = this.sessions.filter((s) => s.documents.length > 0 || s.candidates.length > 0 || s.id === this.activeSessionId);
    this.sessions = this.sessions.slice(0, 8);
    await this.persist();
  }

  private recognizeInto(session: ImportSession): void {
    const questionsDocs = session.documents.filter((d) => d.role !== "answers" && d.role !== "material");
    const answerDoc = session.documents.find((d) => d.role === "answers");
    const candidates: CandidateQuestion[] = []; const unattached: ImportSession["unattached"] = []; const issues: CandidateIssue[] = [];
    questionsDocs.forEach((doc, docIndex) => {
      const result = recognizeDocument(doc, { answerSheet: answerDoc, idSeed: `${doc.sourceId}:${docIndex}` });
      candidates.push(...result.candidates);
      unattached.push(...result.unattached.map((u) => ({ ...u, blockId: `${doc.sourceId}:${u.blockId}` })));
      for (const issue of result.issues) issues.push({ ...issue, message: `《${doc.title}》${issue.message}` });
    });
    if (questionsDocs.length === 0 && answerDoc) issues.push({ code: "answers-only", message: "当前只有答案卷：请再添加对应题目卷后重新识别，或把该文件角色切回“题目/资料”。", severity: "info" });
    const materialDocs = session.documents.filter((d) => d.role === "material");
    for (const doc of materialDocs) for (const b of doc.blocks) if (b.text?.trim()) unattached.push({ blockId: `${doc.sourceId}:${b.id}`, text: b.text, reason: "公共资料素材，尚未归属到题目", locator: b.locator });
    session.candidates = candidates; session.unattached = unattached; session.issues = issues;
  }

  /** 添加来源并重新识别。解答卷用于与题干配对；已有编辑会记入历史，可撤销。 */
  async addSource(sessionIdOrInput: string | SourceInput, maybeInput?: SourceInput & { idSeed?: string; replaceSourceId?: string }): Promise<ImportSession> {
    let sessionId: string; let input: SourceInput & { idSeed?: string; replaceSourceId?: string };
    if (typeof sessionIdOrInput === "string") { sessionId = sessionIdOrInput; input = maybeInput!; }
    else {
      if (!this.active) await this.newSession();
      sessionId = this.active!.id; input = sessionIdOrInput;
    }
    const session = this.session(sessionId); if (!session) throw new Error("导入会话不存在");
    const doc = documentFromSource(input);
    doc.role = input.role ?? "questions";
    pushSessionHistory(session);
    let duplicate = false;
    if (input.replaceSourceId) {
      const index = session.documents.findIndex((d) => d.sourceId === input.replaceSourceId);
      if (index >= 0) session.documents.splice(index, 1, doc); else session.documents.push(doc);
    } else {
      duplicate = session.documents.some((d) => d.sha256 === doc.sha256 && d.role === doc.role);
      if (!duplicate) {
        // 多份题目卷各自识别；一份答案卷（role=answers）与所有题目卷按题号配对。
        session.documents.push(doc);
      }
    }
    if (duplicate) { session.history.pop(); return this.touch(session); }
    this.recognizeInto(session);
    pushSessionHistory(session);
    this.touch(session);
    await this.persist();
    return session;
  }

  async removeDocument(sessionId: string, sourceId: string): Promise<void> {
    const session = this.session(sessionId); if (!session) return;
    pushSessionHistory(session);
    session.documents = session.documents.filter((d) => d.sourceId !== sourceId);
    this.recognizeInto(session); this.touch(session); await this.persist();
  }

  async setDocumentRole(sessionId: string, sourceId: string, role: SourceDocument["role"]): Promise<void> {
    const session = this.session(sessionId); if (!session) return;
    const doc = session.documents.find((d) => d.sourceId === sourceId); if (!doc || doc.role === role) return;
    pushSessionHistory(session); doc.role = role;
    this.recognizeInto(session); this.touch(session); await this.persist();
  }

  async setSessionSettings(sessionId: string, patch: { title?: string; targetBankUid?: string | null; mode?: "append" | "replace" }): Promise<void> {
    const session = this.session(sessionId); if (!session) return;
    if (patch.title !== undefined) session.title = patch.title.trim() || "资料导入";
    if (patch.targetBankUid !== undefined) session.targetBankUid = patch.targetBankUid || null;
    if (patch.mode) session.mode = patch.mode;
    await this.persist();
  }

  async updateCandidate(sessionId: string, candidateId: string, patch: Partial<Pick<CandidateQuestion, "number" | "type" | "stem" | "material" | "choices" | "answer" | "explanation" | "answerPresence" | "parts" | "maxScore" | "rubric" | "tags" | "chapter" | "difficulty">>): Promise<CandidateQuestion | undefined> {
    const session = this.session(sessionId); const c = session?.candidates.find((x) => x.id === candidateId); if (!session || !c) return undefined;
    const before = JSON.stringify(c);
    pushSessionHistory(session);
    const next = { ...c, ...patch } as CandidateQuestion;
    // 人工修改题型/答案后，需要重新确认；避免沿用旧确认。结构字段由调用方通过 patch 提供完整数组。
    if (patch.type !== undefined || patch.choices !== undefined || patch.answer !== undefined) next.confirmed = false;
    if (patch.answer !== undefined && patch.answerPresence === undefined) next.answerPresence = patch.answer.trim() ? "found" : "not_found";
    if (patch.choices) next.choices = patch.choices.map((x) => x.trim()).filter((x) => x !== "");
    if (patch.type !== undefined && patch.type !== c.type && c.choices.length === 0 && ["truefalse"].includes(patch.type)) next.choices = ["正确", "错误"];
    if (next.type === "truefalse" && next.choices.length === 0) next.choices = ["正确", "错误"];
    next.editedFields = [...new Set([...(c.editedFields ?? []), ...Object.keys(patch)])];
    next.status = "needs_review"; next.issues = [];
    evaluateCandidate(next);
    if (JSON.stringify(next) === before) { session.history.pop(); return c; }
    session.candidates = session.candidates.map((x) => x.id === candidateId ? next : x);
    this.touch(session); await this.persist(); return next;
  }

  async confirmCandidate(sessionId: string, candidateId: string): Promise<CandidateQuestion | undefined> {
    const session = this.session(sessionId); const c = session?.candidates.find((x) => x.id === candidateId); if (!session || !c) return undefined;
    pushSessionHistory(session); c.confirmed = true; c.issues = c.issues.filter((i) => !["missing-type", "missing-answer", "guessed-type"].includes(i.code));
    if (c.type === "truefalse" && c.choices.length === 0) c.choices = ["正确", "错误"];
    evaluateCandidate(c); this.touch(session); await this.persist(); return c;
  }

  async markNoReference(sessionId: string, candidateId: string, enabled: boolean): Promise<CandidateQuestion | undefined> {
    const session = this.session(sessionId); const c = session?.candidates.find((x) => x.id === candidateId); if (!session || !c) return undefined;
    pushSessionHistory(session); c.answerPresence = enabled ? "declared_none" : "not_found"; c.confirmed = true;
    if (enabled) { c.answer = ""; c.issues = c.issues.filter((i) => i.code !== "missing-answer"); }
    c.status = "needs_review"; c.issues = c.issues.filter((i) => !["missing-answer", "guessed-type"].includes(i.code));
    evaluateCandidate(c); this.touch(session); await this.persist(); return c;
  }

  async setCandidateStatus(sessionId: string, candidateId: string, status: "ignored" | "needs_review"): Promise<void> {
    const session = this.session(sessionId); const c = session?.candidates.find((x) => x.id === candidateId); if (!session || !c) return;
    pushSessionHistory(session);
    if (status === "ignored") { c.status = "ignored"; c.confirmed = false; }
    else { c.status = "needs_review"; c.confirmed = false; c.issues = []; evaluateCandidate(c); }
    this.touch(session); await this.persist();
  }

  /** 批量确认可提交候选：只把没有错误/警告、仅剩“推测题型”提示的候选转为 ready。 */
  async confirmAllGuessed(sessionId: string): Promise<number> {
    const session = this.session(sessionId); if (!session) return 0;
    let count = 0;
    for (const c of session.candidates) {
      if (c.status === "ignored" || c.status === "blocked" || c.answerPresence === "not_found") continue;
      if (c.issues.some((i) => i.severity === "error" || i.severity === "warning")) continue;
      if (c.issues.some((i) => i.code === "guessed-type")) { c.confirmed = true; c.issues = c.issues.filter((i) => i.code !== "guessed-type"); c.status = "ready"; count += 1; }
    }
    if (count) { pushSessionHistory(session); this.touch(session); await this.persist(); }
    return count;
  }

  async undo(sessionId: string): Promise<boolean> {
    const session = this.session(sessionId); if (!session) return false;
    const done = undoSession(session); if (done) await this.persist(); return done;
  }

  /** 只生成预览（不写正式题库）；errors 非空时候选题一个也不能提交。 */
  async commit(sessionId: string, vault: Vault, options: { bankUid?: string | null; title?: string; mode?: "append" | "replace"; now?: number; ignoreSessionCommittedGuard?: boolean } = {}): Promise<CommitOutcome | { errors: { candidateId: string; message: string }[] } | { error: string }> {
    const session = this.session(sessionId); if (!session) return { error: "导入会话不存在" };
    const previewNow = options.now ?? this.now();
    const fingerprint = sha256Hex(JSON.stringify({ docs: session.documents.map((d) => d.sha256), candidates: session.candidates, mode: options.mode ?? session.mode, title: options.title ?? session.title }));
    if (!options.ignoreSessionCommittedGuard && session.committedFingerprint === fingerprint) return { error: "本次校对内容已经提交过，未重复写入题库。继续修改后可再次提交。" };
    const targetBankUid = options.bankUid ?? session.targetBankUid;
    const bank = targetBankUid ? findBank(vault, targetBankUid) : undefined;
    if (bank?.deletedAt !== undefined) return { error: "目标题库已在回收站中，请先恢复或选择其他题库。" };
    const reserved = new Set<string>();
    if (bank) for (const q of bank.questions) reserved.add(q.id);
    const stamp = previewNow.toString(36);
    const normalized = normalizeCandidates(session.candidates, {
      preferFallbackIds: true, reservedIds: reserved,
      fallbackId: (_c, index) => `IMP-${stamp}-${String(index + 1).padStart(3, "0")}`,
    });
    // 非 ignored 候选如果有一个没生成题目，则整体失败；不允许静默漏题。
    const expected = session.candidates.filter((c) => c.status !== "ignored").length;
    if (expected === 0) return { error: "没有可提交的候选题目（全部被忽略或尚未识别）。" };
    if (normalized.questions.length !== expected || normalized.errors.length > 0) {
      return { errors: normalized.errors.length ? normalized.errors : [{ candidateId: "", message: "部分候选未能规范化，请检查" }] };
    }
    const bankDoc = {
      title: (options.title ?? session.title ?? "导入题库").trim() || "导入题库",
      questions: normalized.questions,
    } as Parameters<typeof previewImport>[1];
    const preview = previewImport(vault, bankDoc, [], { targetBankUid: bank ? targetBankUid : null, mode: options.mode ?? session.mode, now: previewNow });
    session.committedFingerprint = fingerprint; session.targetBankUid = preview.targetBankUid; this.touch(session);
    await this.persist();
    return { nextVault: preview.next, targetBankUid: preview.targetBankUid, changes: preview.changes, preview, session };
  }

  /** 供 UI 预览使用：不改变会话/幂等指纹。 */
  dryRun(sessionId: string, vault: Vault, options: { bankUid?: string | null; title?: string; mode?: "append" | "replace" } = {}): ReturnType<typeof normalizeCandidates> {
    const session = this.session(sessionId);
    if (!session) return { results: [], questions: [], errors: [] };
    const targetBankUid = options.bankUid ?? session.targetBankUid;
    const bank = targetBankUid ? findBank(vault, targetBankUid) : undefined;
    const reserved = new Set<string>(); if (bank) for (const q of bank.questions) reserved.add(q.id);
    return normalizeCandidates(session.candidates, { preferFallbackIds: true, reservedIds: reserved, fallbackId: (_c, i) => `IMP-NEW-${String(i + 1).padStart(3, "0")}` });
  }
}

export function activeImportBanks(vault: Vault): { uid: string; title: string; count: number }[] {
  return activeBanks(vault).map((b) => ({ uid: b.uid, title: b.title, count: b.questions.filter((q) => q.deletedAt === undefined).length }));
}

export type { ImportSession, CandidateQuestion, SourceDocument, SourceBlock, SourceFormat };
export { newCandidate };
