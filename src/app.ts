/** 学习工作台：版本化数据、可恢复草稿、自适应复习、记录与备份。 */
import {
  activeBanks, activeQuestions, answerObjective, assessCompletionRecord, checkpointDraft, clearBankVersions, clearHistory,
  clearUndoDraft, cloneVault, createEmptyAnswer, deleteBankVersion, deleteHistoryRecord, deleteHistoryRecords, discardDraft,
  elapsedMs, exportReviewPaper, findBank, fingerprintQuestion, finishDraft, newId, orderForDraft, purgeBank,
  parseBankForVault, previewImport, recordObjectiveResult, recordProgrammingAssessment,
  restoreBank, restoreUndoDraft, selectTrainingQuestions, startDraft, studyMs,
  togglePause, touchDraft, trashBank, type AnswerState, type CompletionRecord,
  type ImportPreview, type StoredBank, type StoredQuestion, type TrainingConfig, type Vault,
} from "./vault";
import type { ParseDiagnostic } from "./bank";
import type { QuestionType, BankMetadata, QuestionMetadata, QuizMode } from "./types";
import type { Bank, Question, SubjectiveContent } from "./types";
import { TYPE_CN, serializeBank } from "./bank";
import { QUESTION_TYPE_DEFS, questionTypeMeta } from "./question-types";
import { hasSubjectiveWork, isSubjectiveQuestion, logicalParts, toggleRubricCheck, validateSubjectiveContent, withSelfScore } from "./subjective";
import {
  closeWindow, initDesktopChrome, isTauriRuntime, loadImportWorkspaceFile, minimizeWindow, onCloseRequested, pickBackupFile,
  openRepositoryUrl, pickBackupSavePath, pickImportDocument, pickSavePath, readTextFile, saveImportWorkspaceFile, toggleMaximizeWindow, writeTextFile,
} from "./desktop";
import { ImportWorkspace, type CommitOutcome } from "./import-workspace";
import { candidateQuestionTypes, formatLabel } from "./import/recognize";
import { candidateRubric, candidateSubjectiveParts, type CandidateQuestion } from "./import/model";
import { extractDocx } from "./import/docx";
import { dueRecords, ERROR_CAUSES } from "./review";
import type { ErrorCause } from "./review";
import { isSelfOnlyQuestion, renderQuestionCard } from "./question-views";
import { escapeAttr, escapeHtml, highlightCode, plainTextPreview } from "./markdown";
import sampleBankMd from "../md/sample.md?raw";
import { encodeVault, loadVaultState, saveVaultState, validateBackupBeforeRestore } from "./vault-store";
import {
  DEFAULT_EDITOR_SETTINGS, applyEditorKey, clearEditorHistory, createEditorHistory, editorLineAt,
  pushEditorHistory, redoEditorHistory, undoEditorHistory, type EditorSettings, type EditorSnapshot,
} from "./editor";
import { ABOUT } from "./about";
import { studyNavigatorCell } from "./study-navigator";
import { actionGlyph, fileStamp, formatDuration, splitMetaList, stamp } from "./ui/presentation";
import { renderAboutView, renderSettingsView } from "./views/settings";
import { renderConfirmOverlay, renderKeyboardHelpOverlay } from "./views/overlays";
import { renderHomeView } from "./views/home";
import { renderReviewView } from "./views/review";
import {
  AI_PROMPT_FILENAME, FORMAT_SPEC_FILENAME, FORMAT_SPEC_TEXT, buildAiConversionPrompt,
  normalizeStandardMarkdownInput, standardImportBlockers,
} from "./standard-format";

type View = "home" | "study" | "review" | "history" | "result" | "settings" | "editor" | "import";
type SaveStatus = "saved" | "dirty" | "saving" | "error";

interface ImportState {
  kind: "import";
  fileName: string;
  parsed: Bank;
  diagnostics: ParseDiagnostic[];
  target: string;
  link: boolean;
  mode: "append" | "replace";
  preview: ImportPreview;
}
interface TrainingState { kind: "training"; bankUid: string; config: TrainingConfig; }
interface AboutState { kind: "about"; }
interface QuestionForm {
  kind: "question"; uid?: string; id: string; type: QuestionType; stem: string; choices: string; answer: string;
  explanation: string; tags: string; difficulty: string; chapter: string;
  subjectiveJson: string; missing: boolean;
}
interface ConfirmState {
  title: string; html: string; confirmLabel: string; danger?: boolean; dismissOnly?: boolean; run: () => void | Promise<void>;
}

const esc = escapeHtml;
const attr = escapeAttr;
const DEFAULT_TRAINING: TrainingConfig = {
  tags: [], questionTypes: [], difficulty: null, shuffle: true, seed: 20260101, onlyUnseen: false,
  onlyWrong: false, onlyStarred: false, count: null,
};
const MODE_CN: Record<QuizMode, string> = { instant: "即时反馈", batch: "整套交卷" };
const QUESTION_TYPES: QuestionType[] = QUESTION_TYPE_DEFS.map((def) => def.id);
const SOURCE_CN = { normal: "自由刷题", review: "到期复习", training: "专项训练" } as const;

export function createApp() {
  const root = document.getElementById("app") as HTMLElement;
  const titleContext = document.getElementById("titlebar-context");
  let vault: Vault;
  let cachedVaultSize = 0;
  let view: View = "home";
  let selectedBankUid: string | null = null;
  let lastRecordId: string | null = null;
  let reviewPage = 0;
  let historyPage = 0;
  let historyManaging = false;
  const selectedHistoryIds = new Set<string>();
  let resultPage = 0;
  let lastRenderedView: View | null = null;
  let lastRenderedRecordId: string | null = null;
  let pendingFocusSelector: string | null = null;
  const expandedResults = new Set<string>();
  const HISTORY_PAGE_SIZE = 10;
  const RESULT_PAGE_SIZE = 6;
  const NAV_CHUNK_SIZE = 100;
  let navFilterType = "all";
  let resultFilter: "all" | "wrong" | "unanswered" | "pending" | "starred" = "all";
  let navDraftId = "";
  let historySyncing = false;
  let saveStatus: SaveStatus = "saved";
  let saveError = "";
  let storageBlocked = false;
  let loadWarning = "";
  let saveTimer: number | null = null;
  let saveLoop: Promise<boolean> | null = null;
  let queuedSave = false;
  let dialog: ImportState | TrainingState | QuestionForm | AboutState | null = null;
  let dialogContext: { kind: "import" | "training" | "question"; bankUid?: string; uid?: string } | null = null;
  let confirm: ConfirmState | null = null;
  let timerHandle: number | null = null;
  let toastTimer: number | null = null;
  let appFocused = true;
  let editorPreview = false;
  const editorHistory = createEditorHistory();
  let editorHistoryContext = "";
  let disposed = false;
  let unlistenClose: (() => void) | null = null;
  let importWs: ImportWorkspace | null = null;
  let importNotice = "";
  let importError = "";
  let importBusy = false;
  let importLastOutcome: CommitOutcome | null = null;
  let importEditId: string | null = null;
  let showAdvancedImport = false;
  let guidePreview: "spec" | "prompt" | null = null;
  let keyboardHelpOpen = false;

  function foreground(): boolean {
    return appFocused && document.visibilityState === "visible";
  }
  function currentDraft() {
    return selectedBankUid ? vault.activeDrafts[selectedBankUid] : undefined;
  }
  function chooseBank(uid: string | null) {
    selectedBankUid = uid;
    if (uid) vault.preferences.lastBankUid = uid;
  }
  function toast(message: string) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { el.classList.remove("show"); toastTimer = null; }, 2800);
  }
  function announce(message: string) {
    const live = document.getElementById("sr-live");
    if (live) live.textContent = message;
  }
  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
    if (target.isContentEditable) return true;
    return !!target.closest('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="combobox"]');
  }
  function applyTheme() {
    const dark = vault.preferences.theme === "dark";
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    const themeColor = dark ? "#13171e" : "#f3efe6";
    document.getElementById("meta-theme-color")?.setAttribute("content", themeColor);
    const glyph = dark ? "☀" : "☾";
    const icon = document.getElementById("theme-icon");
    if (icon) icon.textContent = glyph;
    const navIcon = root.querySelector(".nav-theme-icon");
    if (navIcon) navIcon.textContent = glyph;
  }
  function updateSaveBadge() {
    const badge = document.getElementById("save-status");
    if (!badge) return;
    badge.className = `save-badge ${storageBlocked ? "error" : saveStatus}`;
    badge.textContent = storageBlocked ? "写入已锁定" : saveStatus === "saved" ? "已保存" : saveStatus === "saving" ? "保存中…" : saveStatus === "error" ? "保存失败" : "有未保存更改";
    badge.title = storageBlocked ? loadWarning : saveError;
  }
  function nextRevision() {
    vault.revision += 1;
    vault.updatedAt = new Date().toISOString();
  }
  function changed(delay = 450) {
    nextRevision();
    cachedVaultSize = JSON.stringify(vault).length;
    if (!storageBlocked) saveStatus = "dirty";
    updateSaveBadge();
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => { saveTimer = null; void persistNow(); }, delay);
  }
  async function persistNow(): Promise<boolean> {
    if (saveTimer !== null) { window.clearTimeout(saveTimer); saveTimer = null; }
    if (storageBlocked) { saveStatus = "error"; updateSaveBadge(); return false; }
    if (saveLoop) { queuedSave = true; await saveLoop; return saveLoop; }
    saveLoop = (async () => {
      let ok = true;
      do {
        queuedSave = false;
        const rev = vault.revision;
        saveStatus = "saving"; updateSaveBadge();
        const result = await saveVaultState(cloneVault(vault), Date.now());
        if (!result.ok) {
          ok = false; saveStatus = "error"; saveError = result.error ?? "写入失败";
          queuedSave = false; break;
        }
        if (vault.revision === rev) { saveStatus = "saved"; saveError = ""; }
        else queuedSave = true;
      } while (queuedSave);
      updateSaveBadge();
      return ok;
    })();
    try { return await saveLoop; } finally { saveLoop = null; }
  }
  function checkpointCurrent(now = Date.now()) {
    const draft = currentDraft();
    if (!draft) return;
    checkpointDraft(draft, now, foreground());
    if (draft.elapsedRunningSince !== null) { /* 采样只更新计量，不额外增加 revision */ }
  }
  function markInteraction(now = Date.now()) {
    const draft = currentDraft();
    if (!draft) return;
    touchDraft(draft, now);
  }
  function ensureAnswer(uid: string, now = Date.now()): AnswerState {
    const draft = currentDraft();
    if (!draft) throw new Error("没有活动草稿");
    if (!draft.answers[uid]) draft.answers[uid] = createEmptyAnswer(now);
    return draft.answers[uid];
  }
  /** 主观题按文本或要点勾选判断是否有作答；未注册题型不参与作答进度与交卷提醒。 */
  function questionAnswered(q: StoredQuestion, ans: AnswerState | undefined): boolean {
    if (!ans) return false;
    const meta = questionTypeMeta(q.type);
    if (meta.grading === "unknown") return false;
    if (meta.input === "longText") return hasSubjectiveWork(q, { ...(ans.subjective ?? {}), value: ans.value });
    return !!ans.value.trim();
  }
  function pickBank(uid: string | null): StoredBank | undefined {
    return uid ? findBank(vault, uid) : undefined;
  }
  function dueForBank(bank: StoredBank): StoredQuestion[] {
    const active = new Map(activeQuestions(bank).map((q) => [q.uid, q]));
    return dueRecords(Object.values(vault.mastery).filter((m) => m.bankUid === bank.uid), Date.now())
      .map((m) => active.get(m.questionUid)).filter((q): q is StoredQuestion => !!q);
  }
  function dueAllCount(): number {
    const activeUids = new Set(activeBanks(vault).flatMap((b) => activeQuestions(b).map((q) => q.uid)));
    return dueRecords(Object.values(vault.mastery), Date.now()).filter((m) => activeUids.has(m.questionUid)).length;
  }
  function syncBrowserHistory(replace = false) {
    if (isTauriRuntime() || historySyncing || typeof window === "undefined" || !window.history?.pushState) return;
    const nextHash = view === "home" ? "#/" : `#/${view}`;
    const state = { view };
    if (replace) {
      window.history.replaceState(state, "", nextHash);
      return;
    }
    if (window.location.hash !== nextHash) {
      window.history.pushState(state, "", nextHash);
    }
  }
  function setView(next: View, fromPop = false) {
    if (view === "study") checkpointCurrent();
    if (next !== "history" || view !== "history") {
      historyManaging = false;
      selectedHistoryIds.clear();
    }
    view = next;
    closeDialog();
    if (!fromPop) syncBrowserHistory();
    render();
  }
  function closeDialog() {
    const returnToAboutEntry = dialog?.kind === "about" && view === "settings";
    dialog = null; dialogContext = null; confirm = null;
    if (returnToAboutEntry) pendingFocusSelector = '[data-action="open-about"]';
  }

  function makeImportPreview(state: ImportState): ImportState {
    state.preview = previewImport(vault, state.parsed, state.diagnostics, {
      targetBankUid: state.target === "new" ? null : state.target, linkCandidates: state.link, mode: state.mode,
    });
    return state;
  }

  const IMPORT_STORAGE_KEY = "study-questions-import-workspace-v1";
  async function ensureImportWorkspace(): Promise<ImportWorkspace> {
    if (importWs) return importWs;
    const storage = {
      load: async () => {
        if (isTauriRuntime()) {
          const stored = await loadImportWorkspaceFile();
          if (stored !== null) return stored;
          let legacy: string | null;
          try { legacy = window.localStorage.getItem(IMPORT_STORAGE_KEY); }
          catch { throw new Error("无法读取旧版导入草稿；请检查应用存储权限后重试"); }
          if (legacy !== null) {
            await saveImportWorkspaceFile(legacy);
            window.localStorage.removeItem(IMPORT_STORAGE_KEY);
          }
          return legacy;
        }
        try { return window.localStorage.getItem(IMPORT_STORAGE_KEY); }
        catch { throw new Error("无法读取导入草稿；请检查浏览器存储权限后重试"); }
      },
      save: async (json: string) => {
        if (isTauriRuntime()) { await saveImportWorkspaceFile(json); return; }
        try { window.localStorage.setItem(IMPORT_STORAGE_KEY, json); }
        catch { throw new Error("导入工作区本地存储空间不足，请提交或清理旧任务后重试"); }
      },
    };
    importWs = await ImportWorkspace.open(storage, () => Date.now());
    return importWs;
  }
  async function openImportCenter() {
    importError = ""; importNotice = ""; showAdvancedImport = false; guidePreview = null;
    view = "import"; closeDialog(); render();
  }
  function previewStandardMarkdown(text: string, fileName: string) {
    const normalized = normalizeStandardMarkdownInput(text);
    if (!normalized.trim()) { toast("请先输入题目内容，或选择一个 .md / .txt 文件"); return; }
    const parsed = parseBankForVault(normalized);
    const preview = previewImport(vault, parsed.bank, parsed.diagnostics, {
      targetBankUid: null, linkCandidates: false, mode: "append",
    });
    dialog = { kind: "import", fileName, parsed: parsed.bank, diagnostics: parsed.diagnostics, target: "new", link: false, mode: "append", preview };
    render();
  }
  async function importStandardPickedFile() {
    try {
      const picked = await pickImportDocument();
      if (!picked) return;
      if (picked.bytes.byteLength > 20 * 1024 * 1024) throw new Error("文件超过 20 MB，请拆分后再导入");
      if (!/\.(md|markdown|txt)$/i.test(picked.name)) throw new Error("请选择 UTF-8 编码的 .md 或 .txt 文件");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(picked.bytes);
      previewStandardMarkdown(text, picked.name);
    } catch (err) { toast(`读取文件失败：${err instanceof Error ? err.message : String(err)}`); }
  }
  async function downloadStandardResource(kind: "spec" | "prompt") {
    try {
      if (kind === "spec") {
        await saveMarkdown(FORMAT_SPEC_TEXT, FORMAT_SPEC_FILENAME, "text/markdown;charset=utf-8", false);
        toast("题目 MD 规范已导出");
      } else {
        await saveMarkdown(buildAiConversionPrompt(), AI_PROMPT_FILENAME, "text/plain;charset=utf-8", false, "text");
        toast("转换提示词已导出");
      }
    } catch (err) { toast(`下载失败：${err instanceof Error ? err.message : String(err)}`); }
  }
  async function addImportText(text: string, title: string, format?: "md" | "txt" | "csv" | "tsv" | "html" | "json") {
    if (!text.trim()) { importError = "资料内容为空，先粘贴文本或选择文件。"; render(); return; }
    importBusy = true; importError = ""; importNotice = ""; render();
    try {
      const ws = await ensureImportWorkspace();
      let session = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
      if (!session) session = await ws.newSession("资料导入");
      await ws.addSource(session.id, { text, title: title.trim() || `粘贴资料 ${session.documents.length + 1}`, ...(format ? { format } : {}) });
      importNotice = `已把《${title.trim() || "粘贴资料"}》加入导入任务；请校对候选与错误提示。`;
    } catch (err) { importError = err instanceof Error ? err.message : String(err); }
    finally { importBusy = false; render(); }
  }
  async function importPickedFile() {
    if (importBusy) return;
    importError = ""; importNotice = "";
    try {
      const picked = await pickImportDocument();
      if (!picked) return;
      if (picked.bytes.byteLength > 20 * 1024 * 1024) throw new Error("文件超过 20 MB，请拆分后再导入");
      const lower = picked.name.toLowerCase();
      if (lower.endsWith(".docx")) {
        const extracted = await extractDocx(picked.bytes);
        await addImportText(extracted.text, picked.name, "md");
        if (extracted.warnings.length) { importNotice += ` ${extracted.warnings.join("；")}`; render(); }
        return;
      }
      if (lower.endsWith(".doc")) throw new Error("旧版 .doc 二进制格式暂不支持，请在 Word/WPS 中另存为 .docx 后导入");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(picked.bytes).replace(/^\uFEFF/, "");
      await addImportText(text, picked.name);
    } catch (err) { importBusy = false; importError = `读取资料失败：${err instanceof Error ? err.message : String(err)}`; render(); }
  }

  function requestStart(bankUid: string, mode: QuizMode, order: string[], source: "normal" | "review" | "training") {
    const existing = vault.activeDrafts[bankUid];
    const launch = () => {
      startDraft(vault, bankUid, mode, order, Date.now(), source); chooseBank(bankUid); changed(0); view = "study"; syncBrowserHistory(); closeDialog(); render();
    };
    if (existing) {
      confirm = {
        title: "开始新一轮？", confirmLabel: "保留旧进度到撤销栈并开始", danger: true,
        html: `<p>这个题库已有进行中的草稿。开始新一轮后，仍可从侧栏恢复当前进度。</p>`,
        run: launch,
      };
      dialog = null; render();
    } else launch();
  }
  function startNormal(bank: StoredBank, mode?: QuizMode) {
    const order = activeQuestions(bank).map((q) => q.uid);
    if (!order.length) { toast("题库中没有可练的题目"); return; }
    requestStart(bank.uid, mode ?? (vault.preferences.savedQuizMode as QuizMode), order, "normal");
  }

  function openTraining(bank: StoredBank) {
    const stored = vault.preferences.training[bank.uid];
    const tags = [...new Set(activeQuestions(bank).flatMap((q) => q.meta?.tags ?? []))];
    const availableTypes = new Set(activeQuestions(bank).map((q) => q.type));
    dialog = {
      kind: "training", bankUid: bank.uid,
      config: {
        ...DEFAULT_TRAINING, ...stored,
        tags: (stored?.tags ?? []).filter((t) => tags.includes(t)),
        questionTypes: (stored?.questionTypes ?? []).filter((t) => availableTypes.has(t)),
      },
    };
    dialogContext = { kind: "training", bankUid: bank.uid }; render();
  }

  function openQuestionForm(bank: StoredBank, q?: StoredQuestion) {
    dialog = {
      kind: "question", uid: q?.uid, id: q?.id ?? String(bank.questions.length + 1), type: q?.type ?? "single",
      stem: q?.stem ?? "", choices: (q?.choices ?? []).map((c) => `${c.letter}. ${c.text}`).join("\n"),
      answer: q?.answer ?? "", explanation: q?.explanation ?? "",
      tags: (q?.meta?.tags ?? []).join(", "), difficulty: q?.meta?.difficulty ? String(q.meta.difficulty) : "",
      chapter: q?.meta?.chapter ?? "",
      subjectiveJson: q?.subjective ? JSON.stringify(q.subjective, null, 2) : "",
      missing: q?.referenceStatus === "missing",
    };
    dialogContext = { kind: "question", bankUid: bank.uid, uid: q?.uid }; render();
  }

  function openVersions(bank: StoredBank) {
    const versions = [...(vault.versions[bank.uid] ?? [])].reverse();
    const html = versions.length === 0 ? "<p>还没有历史版本。导入替换、编辑题库或删除前会自动保留，最多 12 份。</p>" :
      `<div class="versions-toolbar"><span>共 ${versions.length} 个历史版本，恢复前会先备份当前内容。</span><button class="btn btn-sm btn-danger" data-action="clear-versions" data-bank="${attr(bank.uid)}">${actionGlyph("trash")}清空全部版本</button></div>` +
      versions.map((v) => {
        const originalIndex = (vault.versions[bank.uid] ?? []).indexOf(v);
        return `<div class="list-row"><div><strong>${esc(v.reason)}</strong><small>${esc(stamp(v.savedAt))} · ${v.bank.questions.length} 题</small></div><div class="row-actions"><button class="btn btn-sm" data-action="restore-version" data-bank="${attr(bank.uid)}" data-index="${originalIndex}">恢复此版本</button><button class="btn btn-sm btn-danger danger-icon-btn" type="button" data-action="delete-version" data-bank="${attr(bank.uid)}" data-index="${originalIndex}" title="删除此版本" aria-label="删除 ${esc(stamp(v.savedAt))} 的版本">${actionGlyph("trash")}</button></div></div>`;
      }).join("");
    confirm = {
      title: `版本历史 · ${bank.title}`, confirmLabel: "关闭", dismissOnly: true, html,
      run: () => { confirm = null; render(); },
    };
    dialog = null; render();
  }

  function askRestoreVersion(bankUid: string, index: number) {
    const bank = pickBank(bankUid); const version = vault.versions[bankUid]?.[index];
    if (!bank || !version) return;
    confirm = {
      title: "恢复题库版本", confirmLabel: "保存当前并恢复此版本",
      html: `<p>将把《${esc(bank.title)}》恢复到 ${esc(stamp(version.savedAt))} 的「${esc(version.reason)}」。当前版本会先进入版本历史。</p>`,
      run: async () => {
        const current = pickBank(bankUid); if (!current) return;
        vault.versions[bankUid] = [...(vault.versions[bankUid] ?? []), { savedAt: Date.now(), bank: cloneBank(current), reason: "恢复历史前自动备份" }].slice(-12);
        const restored = cloneBank(version.bank); restoreBank(vault, bankUid, Date.now());
        const i = vault.banks.findIndex((b) => b.uid === bankUid);
        if (i >= 0) vault.banks[i] = restored;
        closeDialog(); changed(0); render(); toast("题库版本已恢复");
      },
    };
    render();
  }
  function cloneBank(bank: StoredBank): StoredBank { return JSON.parse(JSON.stringify(bank)) as StoredBank; }

  async function exportBackup() {
    const previousBackupAt = vault.preferences.lastBackupAt;
    try {
      vault.preferences.lastBackupAt = Date.now();
      const encoded = await encodeVault(vault);
      const name = `study-questions-backup-${fileStamp()}.json`;
      const path = await pickBackupSavePath(name);
      if (path) await writeTextFile(path, encoded);
      else if (typeof document !== "undefined") {
        const url = URL.createObjectURL(new Blob([encoded], { type: "application/json" }));
        const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
      }
      changed(0);
      const saved = await persistNow();
      toast(saved ? `备份已导出 · ${(encoded.length / 1024).toFixed(1)} KB` : `备份已导出，但上次备份时间未能保存：${saveError}`);
    } catch (err) {
      if (previousBackupAt === undefined) delete vault.preferences.lastBackupAt;
      else vault.preferences.lastBackupAt = previousBackupAt;
      toast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  async function importBackup() {
    try {
      const path = await pickBackupFile(); if (!path) return;
      const raw = await readTextFile(path);
      const validated = await validateBackupBeforeRestore(raw);
      if (!validated.value) { toast(validated.error ?? "备份无效，当前数据未改变"); return; }
      const restored = validated.value;
      confirm = {
        title: "恢复备份？", confirmLabel: "替换当前数据", danger: true,
        html: `<p>备份包含 ${restored.banks.filter((b) => !b.deletedAt).length} 个题库、${restored.history.length} 条记录和 ${Object.keys(restored.mastery).length} 条掌握档案。</p><p class="muted">恢复将替换当前所有数据。保存失败时会保留原数据。</p>`,
        run: async () => {
          const before = cloneVault(vault);
          vault = cloneVault(restored); vault.revision = before.revision + 1; storageBlocked = false;
          const ok = await persistNow();
          if (!ok) {
            vault = before; storageBlocked = false; toast(`恢复写入失败：${saveError}`); closeDialog(); render(); return;
          }
          loadWarning = ""; chooseBank(activeBanks(vault)[0]?.uid ?? null); view = "home"; closeDialog(); applyTheme(); render();
          toast("备份已恢复");
        },
      };
      render();
    } catch (err) { toast(`恢复失败，当前数据未改变：${err instanceof Error ? err.message : String(err)}`); }
  }
  async function saveMarkdown(text: string, defaultName: string, mime: string, isBackup: boolean, kind: "markdown" | "text" = "markdown") {
    if (isBackup) {
      const path = await pickBackupSavePath(defaultName);
      if (path) { await writeTextFile(path, text); toast("已导出到所选位置"); return; }
    } else {
      const path = await pickSavePath(defaultName, kind);
      if (path) { await writeTextFile(path, text); toast("已导出到所选位置"); return; }
    }
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement("a"); a.href = url; a.download = defaultName; a.click(); URL.revokeObjectURL(url);
  }
  async function exportBankMarkdown(bank: StoredBank) {
    try {
      const md = serializeBank({ title: bank.title, metadata: bank.metadata, questions: activeQuestions(bank) });
      await saveMarkdown(md, `${bank.title.replace(/[\\/:*?"<>|]/g, "_")}.md`, "text/markdown;charset=utf-8", false);
    } catch (err) { toast(`导出题库失败：${err instanceof Error ? err.message : String(err)}`); }
  }
  async function exportReview(bankUid: string, selection: "wrong" | "starred" | "record-wrong", record?: CompletionRecord) {
    try {
      const bank = pickBank(bankUid);
      const md = exportReviewPaper(vault, bankUid, selection, record);
      const parsed = parseBankForVault(md);
      if (parsed.bank.questions.length === 0) { toast("没有符合条件的题目可导出"); return; }
      await saveMarkdown(md, `${bank?.title ?? record?.bankTitle ?? "学习"}-${selection === "wrong" ? "错题" : selection === "starred" ? "收藏" : "本次错题"}.md`, "text/markdown;charset=utf-8", false);
    } catch (err) { toast(`导出复习卷失败：${err instanceof Error ? err.message : String(err)}`); }
  }

  // ============ 视图 ============
  function navHtml(): string {
    const due = dueAllCount();
    return `<nav class="app-nav" aria-label="主导航">
      <div class="nav-brand"><span class="eyebrow">STUDY DESK</span><strong>在线刷题</strong></div>
      <div class="nav-links">
        ${navButton("home", "题库", "▦")}${navButton("import", "导入", "⇥")}${navButton("review", due ? "复习" : "复习", "↻", due || undefined)}${navButton("history", "记录", "◷")}${navButton("settings", "设置", "⚙")}
      </div>
      <div class="nav-trailing">
        <button id="save-status" class="save-badge ${storageBlocked ? "error" : saveStatus}" data-action="save-now" title="${attr(storageBlocked ? loadWarning : "点击立即保存")}">${storageBlocked ? "写入已锁定" : "已保存"}</button>
        <button class="icon-btn nav-theme-btn" type="button" data-action="toggle-theme" aria-label="切换深色 / 浅色主题" title="切换主题"><span class="nav-theme-icon" aria-hidden="true">${vault.preferences.theme === "dark" ? "☀" : "☾"}</span></button>
      </div>
    </nav>`;
  }
  function navButton(target: View, label: string, icon: string, badge?: number): string {
    const active = view === target || (target === "home" && (view === "study" || view === "editor"));
    const badgeHtml = badge ? `<em class="nav-count" aria-label="${badge} 道待复习">${badge > 99 ? "99+" : badge}</em>` : "";
    return `<button class="nav-link${active ? " active" : ""}" type="button" data-action="nav" data-view="${target}"><span aria-hidden="true">${icon}</span><b>${esc(label)}</b>${badgeHtml}</button>`;
  }
  function warningHtml(): string {
    if (!loadWarning) return "";
    return `<div class="notice ${storageBlocked ? "danger" : "warning"}" role="alert"><div>${esc(loadWarning)}</div><div class="notice-actions">${storageBlocked ? `<button class="btn btn-sm btn-primary" data-action="import-backup">从备份恢复</button>` : ""}<button class="btn btn-sm" data-action="dismiss-warning">知道了</button></div></div>`;
  }
  function renderHome(): string {
    return renderHomeView({ vault, warning: warningHtml(), dueAllCount, dueForBank, esc, attr, formatDuration, stamp });
  }

  function matchesNavFilter(q: StoredQuestion): boolean {
    return navFilterType === "all" || q.type === navFilterType;
  }
  function studyNavFiltersHtml(questions: StoredQuestion[]): string {
    const typeCounts = new Map<string, number>();
    for (const q of questions) {
      typeCounts.set(q.type, (typeCounts.get(q.type) ?? 0) + 1);
    }
    const orderedTypes = QUESTION_TYPE_DEFS.filter((def) => typeCounts.has(def.id));
    if (orderedTypes.length <= 1) return "";
    return `<div class="study-nav-filters"><div class="nav-filter-row" role="group" aria-label="按题型筛选"><button class="nav-chip${navFilterType === "all" ? " active" : ""}" type="button" data-action="nav-filter-type" data-filter="all" aria-pressed="${navFilterType === "all"}">全部 <small>${questions.length}</small></button>${orderedTypes.map((def) => `<button class="nav-chip${navFilterType === def.id ? " active" : ""}" type="button" data-action="nav-filter-type" data-filter="${attr(def.id)}" aria-pressed="${navFilterType === def.id}">${esc(def.label)} <small>${typeCounts.get(def.id)}</small></button>`).join("")}</div></div>`;
  }
  function studyNavigatorHtml(questions: StoredQuestion[], draft: { currentIndex: number; answers: Vault["activeDrafts"][string]["answers"]; paused: boolean }): string {
    const locked = draft.paused ? " disabled" : "";
    const filtered = questions.map((item, i) => ({ item, i, a: draft.answers[item.uid] })).filter(({ item }) => matchesNavFilter(item));
    if (!filtered.length) return `<p class="nav-empty muted">当前筛选条件下没有题目</p>`;
    const showChunks = navFilterType === "all" && questions.length > 120;
    let html = "";
    let lastChunk = -1;
    for (const { item, i, a } of filtered) {
      if (showChunks) {
        const chunk = Math.floor(i / NAV_CHUNK_SIZE);
        if (chunk !== lastChunk) {
          lastChunk = chunk;
          const startNum = chunk * NAV_CHUNK_SIZE + 1;
          const endNum = Math.min(questions.length, (chunk + 1) * NAV_CHUNK_SIZE);
          html += `<span class="nav-chunk-label">${startNum}–${endNum}</span>`;
        }
      }
      const cell = studyNavigatorCell(i, i === draft.currentIndex, item, a);
      const typeLabel = TYPE_CN[item.type] || questionTypeMeta(item.type).label;
      html += `<button class="q-dot ${cell.className}" type="button" data-action="jump-question" data-index="${i}" data-status="${cell.status}" aria-label="${cell.label}，${esc(typeLabel)}" title="第 ${i + 1} 题 · ${esc(typeLabel)}"${i === draft.currentIndex ? ' aria-current="step"' : ""}${locked}><span>${String(i + 1).padStart(2, "0")}</span><i aria-hidden="true">${cell.icon}</i></button>`;
    }
    return html;
  }
  function studyShortcutsText(q: StoredQuestion): string {
    const meta = questionTypeMeta(q.type);
    if (meta.input === "single" || meta.input === "multi" || meta.input === "truefalse" || q.type === "code") {
      return "<kbd>A–Z</kbd>/<kbd>1–9</kbd> 选择 · <kbd>←</kbd>/<kbd>→</kbd> 切题 · <kbd>Ctrl+Enter</kbd> 确认并进入下一题 · <kbd>Shift</kbd>+<kbd>F</kbd> 收藏";
    }
    return "<kbd>Enter</kbd> 单空提交 · <kbd>←</kbd>/<kbd>→</kbd> 切题 · <kbd>Ctrl+Enter</kbd> 提交并进入下一题 · <kbd>Shift</kbd>+<kbd>F</kbd> 收藏";
  }
  function studyMainHtml(draft: NonNullable<ReturnType<typeof currentDraft>>, questions: StoredQuestion[], q: StoredQuestion, ans: AnswerState, revealed: boolean, paused: boolean): string {
    const isLast = draft.currentIndex >= questions.length - 1;
    return `<div class="study-toolbar"><span><b>${draft.currentIndex + 1}</b> / ${questions.length}</span><span class="muted">${draft.mode === "instant" ? "作答后立即揭示并记录" : "先完成整套，交卷后统一揭示与统计"}</span>${paused ? `<span class="pill warning">草稿已暂停 · 答案已保留</span>` : ""}</div>
      <div class="study-card-slot">${studyCardHtml(draft, q, ans, revealed)}</div>
      <div class="study-footer"><button class="btn" data-action="prev-question" ${paused || draft.currentIndex === 0 ? "disabled" : ""}>← 上一题</button><div>${isLast ? `<button class="btn btn-primary" data-action="finish-open" ${paused ? "disabled" : ""}>交卷查看结果 →</button>` : `<button class="btn btn-primary" data-action="next-question" ${paused ? "disabled" : ""}>下一题 →</button>`}</div></div>
      <p class="study-shortcuts muted" aria-label="键盘快捷操作">${paused ? "已暂停 · 计时、作答与切题均已冻结。点击「继续计时并作答」后恢复。" : studyShortcutsText(q)}</p>`;
  }
  function pausedStudyHtml(): string {
    return `<div class="paused-panel" role="status" aria-label="本轮已暂停">
      <div class="paused-mark" aria-hidden="true">Ⅱ</div>
      <span class="eyebrow">PAUSED · 答题已锁定</span>
      <h2>先歇一会儿。</h2>
      <p>计时已冻结，当前进度与已填写的答案均已保留。<br>继续计时后，才能作答、提交或切换题目。</p>
      <button class="btn btn-primary paused-resume" type="button" data-action="toggle-pause">▶ 继续计时并作答</button>
    </div>`;
  }
  function studyCardHtml(draft: NonNullable<ReturnType<typeof currentDraft>>, q: StoredQuestion, ans: AnswerState, revealed: boolean): string {
    if (draft.paused) return pausedStudyHtml();
    const meta = questionTypeMeta(q.type);
    const hint = q.type === "programming" ? "自评会影响编程题的复习安排，不影响客观题得分。"
      : meta.input === "longText" ? "主观题提交后显示参考答案与评分要点，由你自评；不计入自动正确率。"
      : meta.grading === "unknown" ? "该题型暂不可用，作答会保留，不参与判分。"
      : meta.grading === "objective" && isSelfOnlyQuestion(q) ? "本题未提供参考答案，提交后由你自评是否掌握。"
      : draft.mode === "batch" && !revealed ? "本题会保留到交卷后统一批改。" : "";
    const highlightOrig = draft.source === "training" || draft.source === "review" || String(draft.currentIndex + 1) !== String(q.id);
    return `${renderQuestionCard(q, ans.value, revealed, { mode: draft.mode, starred: !!vault.stars[q.uid], uid: q.uid, number: draft.currentIndex + 1, highlightOriginalId: highlightOrig, selfAssessment: ans.selfAssessment, subjective: ans.subjective })}
      <div class="study-submit"><span class="muted">${hint}</span><div>${draft.mode === "batch" && !revealed && q.type !== "programming" && meta.grading !== "unknown" ? `<button class="btn" data-action="reveal-answer">先看答案与解析</button>` : ""}</div></div>`;
  }
  /** 筛选未隐藏当前题时只更新状态位；筛选变更或跨题时重建列表，并让当前题号滚入可视区。 */
  function syncStudyNavigator(nav: HTMLElement, questions: StoredQuestion[], draft: NonNullable<ReturnType<typeof currentDraft>>): boolean {
    const buttons = [...nav.querySelectorAll<HTMLButtonElement>(".q-dot")];
    if (!buttons.length && navFilterType === "all") return false;
    if (navFilterType !== "all") return false;
    if (buttons.length !== questions.length) return false;
    for (const button of buttons) {
      const i = Number(button.dataset.index); const item = questions[i]; const a = draft.answers[item.uid];
      const isCurrent = i === draft.currentIndex;
      const cell = studyNavigatorCell(i, isCurrent, item, a);
      button.className = `q-dot ${cell.className}`;
      if (button.dataset.status !== cell.status) button.dataset.status = cell.status;
      if (isCurrent) {
        button.setAttribute("aria-current", "step");
        button.scrollIntoView({ block: "nearest", inline: "nearest" });
      } else button.removeAttribute("aria-current");
      const typeLabel = TYPE_CN[item.type] || questionTypeMeta(item.type).label;
      const aria = `${cell.label}，${typeLabel}`;
      if (button.getAttribute("aria-label") !== aria) button.setAttribute("aria-label", aria);
      const icon = button.querySelector("i");
      if (icon && icon.textContent !== cell.icon) icon.textContent = cell.icon;
    }
    return true;
  }
  function renderStudy(): string {
    const bankUid = selectedBankUid; const bank = pickBank(bankUid); const draft = currentDraft();
    if (!bank || !draft) return `<section class="empty-panel"><h3>没有可继续的答题草稿</h3><p>从题库开始一轮练习，进度会自动保留。</p><button class="btn btn-primary" data-action="nav" data-view="home">回到题库</button></section>`;
    if (navDraftId !== draft.id) { navDraftId = draft.id; navFilterType = "all"; }
    const questions = orderForDraft(vault, draft);
    if (!questions.length) return `<section class="empty-panel"><h3>这轮草稿中的题目已不在题库</h3><p>题库可能被覆盖或删除，可结束并查看记录，或恢复上一轮。</p><button class="btn btn-primary" data-action="finish-open">结束本轮</button></section>`;
    if (draft.currentIndex < 0) draft.currentIndex = 0;
    if (draft.currentIndex >= questions.length) draft.currentIndex = questions.length - 1;
    const q = questions[draft.currentIndex];
    const ans = draft.answers[q.uid] ?? createEmptyAnswer(0);
    const now = Date.now(); const paused = draft.paused;
    const answeredCount = questions.filter((item) => questionAnswered(item, draft.answers[item.uid])).length;
    const revealed = ans.revealed || ans.referenceViewed;
    const isLast = draft.currentIndex >= questions.length - 1;
    const navOpenAttr = typeof window === "undefined" || window.innerWidth > 820 ? " open" : "";
    return `<section class="study-shell">
      <aside class="study-side"><div class="side-top"><button class="text-back" data-action="nav" data-view="home">← 全部题库</button><span class="eyebrow">${esc(SOURCE_CN[draft.source])} / ${esc(MODE_CN[draft.mode])}</span><h2>${esc(bank.title)}</h2></div>
        <div class="timer-block"><div class="timer-label"><span>${paused ? "已暂停计时" : "本轮用时"}</span><span class="timer-dot${paused ? "" : " live"}"></span></div><strong id="study-timer">${formatDuration(elapsedMs(draft, now))}</strong><small>有效学习 <span id="study-study-timer">${formatDuration(studyMs(draft, now, foreground()))}</span></small></div>
        <div class="side-progress"><div><span>进度</span><b>${answeredCount} / ${questions.length} 已作答</b></div><div class="skill-bar"><i style="width:${questions.length ? answeredCount / questions.length * 100 : 0}%"></i></div></div>
        <details class="study-questions"${navOpenAttr}><summary>题号与筛选 <span>${draft.currentIndex + 1} / ${questions.length}</span></summary>${studyNavFiltersHtml(questions)}<div class="q-navigator">${studyNavigatorHtml(questions, draft)}</div></details>
        <div class="side-actions"><button class="btn" data-action="toggle-pause">${paused ? "▶ 继续计时" : "Ⅱ 暂停"}</button><button class="btn btn-primary" data-action="finish-open">交卷 / 结束</button><button class="btn btn-danger" data-action="discard-draft" data-bank="${attr(bank.uid)}">${actionGlyph("dismiss")}放弃本轮</button></div>
        ${vault.undoDrafts[bank.uid] ? `<div class="undo-draft-actions"><button class="text-back" data-action="restore-undo" data-bank="${attr(bank.uid)}">↶ 恢复上一轮草稿</button><button class="btn btn-sm" data-action="discard-undo" data-bank="${attr(bank.uid)}">清除上一轮</button></div>` : ""}
      </aside>
      <div class="study-main">${studyMainHtml(draft, questions, q, ans, revealed, paused)}</div></section>
      <nav class="study-mobile-bar" aria-label="快捷切题">
        <button class="btn" type="button" data-action="prev-question" ${paused || draft.currentIndex === 0 ? "disabled" : ""}>← 上一题</button>
        <button class="study-mobile-jump" type="button" data-action="toggle-mobile-nav" aria-label="打开题号列表"><b>${draft.currentIndex + 1}</b> / ${questions.length}</button>
        ${isLast
          ? `<button class="btn btn-primary" type="button" data-action="finish-open" ${paused ? "disabled" : ""}>交卷 →</button>`
          : `<button class="btn btn-primary" type="button" data-action="next-question" ${paused ? "disabled" : ""}>下一题 →</button>`}
      </nav>`;
  }

  /**
   * 答题中的最小更新：只替换当前主卡和导航窗口，侧栏身份、DOM 节点与窗口滚动保持不动。
   * 仅在整页样式或题目集合已经变化时才走 render()。
   */
  function refreshStudy(focus: "stem" | "feedback" | "option" | "assessment" | "none" = "none", letter = ""): void {
    const draft = currentDraft();
    if (view !== "study" || dialog || confirm || !draft) { render(); return; }
    if (draft.paused) { render(); return; }
    const main = root.querySelector<HTMLElement>(".study-main");
    const slot = main?.querySelector<HTMLElement>(".study-card-slot");
    const nav = root.querySelector<HTMLElement>(".q-navigator");
    const filtersBox = root.querySelector<HTMLElement>(".study-nav-filters");
    const progress = root.querySelector<HTMLElement>(".side-progress");
    if (!main || !slot || !nav || !progress) { render(); return; }
    const questions = orderForDraft(vault, draft);
    if (!questions.length) { render(); return; }
    if (draft.currentIndex < 0) draft.currentIndex = 0;
    if (draft.currentIndex >= questions.length) draft.currentIndex = questions.length - 1;
    const q = questions[draft.currentIndex];
    const ans = draft.answers[q.uid] ?? createEmptyAnswer(0);
    const revealed = ans.revealed || ans.referenceViewed;
    const isLast = draft.currentIndex >= questions.length - 1;
    slot.innerHTML = studyCardHtml(draft, q, ans, revealed);
    highlightCode(slot);
    const position = main.querySelector<HTMLElement>(".study-toolbar b"); if (position) position.textContent = String(draft.currentIndex + 1);
    const summarySpan = root.querySelector<HTMLElement>(".study-questions > summary span"); if (summarySpan) summarySpan.textContent = `${draft.currentIndex + 1} / ${questions.length}`;
    const mobileJump = root.querySelector<HTMLElement>(".study-mobile-jump b"); if (mobileJump) mobileJump.textContent = String(draft.currentIndex + 1);
    const prev = main.querySelector<HTMLButtonElement>('[data-action="prev-question"]'); if (prev) prev.disabled = draft.currentIndex === 0;
    const footerRight = main.querySelector<HTMLElement>(".study-footer > div");
    if (footerRight) footerRight.innerHTML = isLast
      ? `<button class="btn btn-primary" data-action="finish-open">交卷查看结果 →</button>`
      : `<button class="btn btn-primary" data-action="next-question">下一题 →</button>`;
    const mobileBar = root.querySelector<HTMLElement>(".study-mobile-bar");
    if (mobileBar) {
      const mPrev = mobileBar.querySelector<HTMLButtonElement>('[data-action="prev-question"]'); if (mPrev) mPrev.disabled = draft.currentIndex === 0;
      const mNext = mobileBar.querySelector<HTMLButtonElement>(".btn-primary");
      if (mNext) {
        mNext.dataset.action = isLast ? "finish-open" : "next-question";
        mNext.textContent = isLast ? "交卷 →" : "下一题 →";
      }
    }
    if (filtersBox) filtersBox.outerHTML = studyNavFiltersHtml(questions);
    if (!syncStudyNavigator(nav, questions, draft)) nav.innerHTML = studyNavigatorHtml(questions, draft);
    const answeredCount = questions.filter((item) => questionAnswered(item, draft.answers[item.uid])).length;
    const progressText = progress.querySelector("b"); if (progressText) progressText.textContent = `${answeredCount} / ${questions.length} 已作答`;
    const progressBar = progress.querySelector<HTMLElement>(".skill-bar i"); if (progressBar) progressBar.style.width = `${questions.length ? answeredCount / questions.length * 100 : 0}%`;
    const shortcuts = main.querySelector<HTMLElement>(".study-shortcuts"); if (shortcuts) shortcuts.innerHTML = studyShortcutsText(q);
    mountEditorDecorations();
    let target: HTMLElement | null = null;
    if (focus === "stem") target = slot.querySelector<HTMLElement>(".question-stem");
    else if (focus === "feedback") target = slot.querySelector<HTMLElement>(".answer-label, .ref-solution, .subjective-ref, .subjective-hint");
    else if (focus === "option") target = slot.querySelector<HTMLElement>(`[data-action="select-option"][data-letter="${CSS.escape(letter)}"]`) ?? slot.querySelector<HTMLElement>(".answer-label, .ref-solution");
    else if (focus === "assessment") target = slot.querySelector<HTMLElement>('.self-assessment button[aria-pressed="true"]') ?? slot.querySelector<HTMLElement>(".ref-solution");
    if (focus === "stem") {
      target?.focus({ preventScroll: true });
      const rect = main.getBoundingClientRect();
      if (rect.top < 0 || rect.top > window.innerHeight * 0.45) {
        main.scrollIntoView({ block: "start", behavior: "smooth" });
      }
    } else {
      target?.focus({ preventScroll: true });
    }
  }

  function renderReview(): string {
    const result = renderReviewView(vault, reviewPage, esc, attr);
    reviewPage = result.page;
    return result.html;
  }

  function historyScoreHtml(r: CompletionRecord): string {
    if (r.objectiveAnswered) return `<strong>${r.objectiveCorrect} / ${r.objectiveAnswered}</strong><span>客观题答对 / 已答</span>`;
    const subjTotal = r.subjectiveTotal ?? 0;
    if (subjTotal > 0) return `<strong>${r.subjectiveMastered ?? 0} / ${subjTotal}</strong><span>主观自评已掌握 / 共</span>`;
    const unknown = r.unknownTotal ?? 0;
    if (r.programmingTotal > 0 || unknown === 0) return `<strong>${r.programmingTotal}</strong><span>编程自评题</span>`;
    return `<strong>${unknown}</strong><span>道暂不支持的题型</span>`;
  }
  function renderHistory(): string {
    const records = [...vault.history].sort((a, b) => b.finishedAt - a.finishedAt);
    const pages = Math.max(1, Math.ceil(records.length / HISTORY_PAGE_SIZE));
    if (historyPage >= pages) historyPage = pages - 1;
    const rows = records.slice(historyPage * HISTORY_PAGE_SIZE, (historyPage + 1) * HISTORY_PAGE_SIZE);
    const recordIds = new Set(records.map((record) => record.id));
    for (const id of selectedHistoryIds) if (!recordIds.has(id)) selectedHistoryIds.delete(id);
    const selectedCount = selectedHistoryIds.size;
    const pageIds = rows.map((record) => record.id);
    const selectedOnPage = pageIds.filter((id) => selectedHistoryIds.has(id)).length;
    const allPageSelected = pageIds.length > 0 && selectedOnPage === pageIds.length;
    const toolbar = historyManaging
      ? `<div class="history-toolbar history-toolbar-managing">
          <div class="history-selection-state"><strong>已选 ${selectedCount} 条</strong><span>删除记录不会清除题目掌握档案</span></div>
          <div class="history-toolbar-actions">
            <label class="history-select-all" for="history-select-page"><input class="history-check-input" id="history-select-page" type="checkbox" data-action="toggle-history-page" data-partial="${selectedOnPage > 0 && !allPageSelected}" ${allPageSelected ? "checked" : ""}><span>全选本页</span></label>
            <button class="btn btn-sm" type="button" data-action="history-manage-done">完成</button>
            <button class="btn btn-sm btn-danger" type="button" data-action="clear-history">${actionGlyph("trash")}清空全部</button>
            <button class="btn btn-sm btn-danger" type="button" data-action="delete-selected-records" ${selectedCount === 0 ? "disabled" : ""}>${actionGlyph("trash")}删除所选${selectedCount > 0 ? ` (${selectedCount})` : ""}</button>
          </div>
        </div>`
      : `<div class="history-toolbar history-toolbar-end"><button class="btn btn-sm history-manage-open" type="button" data-action="history-manage-open">${actionGlyph("manage")}管理</button></div>`;
    const rowHtml = rows.map((r, index) => {
      const selected = historyManaging && selectedHistoryIds.has(r.id);
      const selectId = `history-select-${historyPage}-${index}`;
      const body = `<div><span class="pill">${esc(SOURCE_CN[r.source])}</span><span class="pill">${r.reason === "ended" ? "主动结束" : "完成交卷"}</span><h3>${esc(r.bankTitle)}</h3><small>${esc(stamp(r.finishedAt))} · ${esc(MODE_CN[r.mode])}</small></div><div class="history-score">${historyScoreHtml(r)}<small>专注 ${formatDuration(r.studyMs)}</small></div>`;
      const main = historyManaging
        ? `<label class="history-row history-row-selecting" for="${selectId}">${body}</label>`
        : `<button class="history-row" type="button" data-action="open-record" data-record="${attr(r.id)}">${body}<span class="row-arrow">→</span></button>`;
      return `<div class="history-entry${r.id === lastRecordId ? " latest" : ""}${historyManaging ? ` is-managing${selected ? " is-selected" : ""}` : ""}">
        ${historyManaging ? `<input class="history-check-input" id="${selectId}" type="checkbox" data-action="toggle-history-select" data-record="${attr(r.id)}" ${selected ? "checked" : ""} aria-label="选择《${esc(r.bankTitle)}》于 ${esc(stamp(r.finishedAt))} 的记录">` : ""}
        ${main}
        ${historyManaging ? `<button class="btn btn-sm btn-danger danger-icon-btn history-delete" type="button" data-action="delete-record" data-record="${attr(r.id)}" title="删除记录" aria-label="删除 ${esc(r.bankTitle)} 于 ${esc(stamp(r.finishedAt))} 的记录">${actionGlyph("trash")}</button>` : ""}
      </div>`;
    }).join("");
    return `<section class="page-heading"><div><span class="eyebrow">PRACTICE LOG</span><h1>完成记录</h1><p>回顾每次交卷的结果与逐题作答。</p></div><div class="big-count"><strong>${records.length}</strong><span>份学习记录</span></div></section>
      ${records.length === 0 ? `<section class="empty-panel"><h3>还没有完成记录</h3><button class="btn btn-primary" data-action="nav" data-view="home">选择题库</button></section>` :
      `${toolbar}<div class="history-list">${rowHtml}</div>`}
      ${pages > 1 ? `<div class="pager"><button class="btn btn-sm" data-action="history-page" data-page="${historyPage - 1}" ${historyPage === 0 ? "disabled" : ""}>上一页</button><span>第 ${historyPage + 1} / ${pages} 页</span><button class="btn btn-sm" data-action="history-page" data-page="${historyPage + 1}" ${historyPage >= pages - 1 ? "disabled" : ""}>下一页</button></div>` : ""}`;
  }

  function resultRowCategory(row: CompletionRecord["answers"][number]): "wrong" | "unanswered" | "pending" | "ok" {
    const rowMeta = questionTypeMeta(row.type);
    const rowSelfOnly = rowMeta.grading === "self" || (rowMeta.grading === "objective" && (row.referenceStatus === "missing" || !(row.correctAnswer || "").trim()));
    if (rowMeta.grading === "unknown") return "ok";
    if (rowSelfOnly) return row.selfAssessment === "review" ? "wrong" : row.selfAssessment === "mastered" ? "ok" : "pending";
    if (!row.userAnswer.trim()) return "unanswered";
    return row.correct === false ? "wrong" : "ok";
  }
  function matchesResultFilter(row: CompletionRecord["answers"][number]): boolean {
    if (resultFilter === "all") return true;
    if (resultFilter === "starred") return !!vault.stars[row.questionUid];
    return resultRowCategory(row) === resultFilter;
  }
  function renderResult(): string {
    const r = vault.history.find((x) => x.id === lastRecordId) ?? vault.history[vault.history.length - 1];
    if (!r) return `<section class="empty-panel"><h3>记录已不存在</h3><button class="btn" data-action="nav" data-view="history">返回记录</button></section>`;
    lastRecordId = r.id;
    if (lastRenderedRecordId !== r.id) { lastRenderedRecordId = r.id; resultPage = 0; resultFilter = "all"; expandedResults.clear(); }
    const wrongCount = r.answers.filter((row) => resultRowCategory(row) === "wrong").length;
    const unansweredCount = r.answers.filter((row) => resultRowCategory(row) === "unanswered").length;
    const pendingCount = r.answers.filter((row) => resultRowCategory(row) === "pending").length;
    const starredCount = r.answers.filter((row) => !!vault.stars[row.questionUid]).length;
    const filteredRows = r.answers.map((row, index) => ({ row, index })).filter(({ row }) => matchesResultFilter(row));
    const total = filteredRows.length;
    const visible = Math.min(total, (resultPage + 1) * RESULT_PAGE_SIZE);
    const allVisibleExpanded = total > 0 && filteredRows.slice(0, visible).every(({ row }) => expandedResults.has(row.questionUid));
    const answeredRatio = r.objectiveAnswered ? Math.round((r.objectiveCorrect / r.objectiveAnswered) * 100) : null;
    let html = `<section class="result-hero"><div><span class="eyebrow">SESSION REPORT · ${esc(stamp(r.finishedAt))}</span><h1 tabindex="-1">${r.reason === "ended" ? "这一轮，先停在这里。" : "这一轮，已完成。"}</h1><p>${esc(r.bankTitle)} · ${esc(MODE_CN[r.mode])} · ${esc(SOURCE_CN[r.source])}</p><div class="hero-actions"><button class="btn btn-primary" data-action="nav" data-view="home">继续学习</button><button class="btn" data-action="open-record" data-record="${attr(r.id)}">留在本次回顾</button>${vault.undoDrafts[r.bankUid] ? `<button class="btn" data-action="restore-undo" data-bank="${attr(r.bankUid)}">↶ 恢复上一轮草稿</button>` : ""}</div></div><div class="result-score">${answeredRatio === null ? "<strong>—</strong>" : `<strong>${answeredRatio}<small>%</small></strong><span>已答客观题正确率</span>`}</div></section>`;
    const subjTotal = r.subjectiveTotal ?? 0;
    const subjMastered = r.subjectiveMastered ?? 0;
    const subjReview = r.subjectiveReview ?? 0;
    const subjPending = r.subjectivePending ?? 0;
    const unknownTotal = r.unknownTotal ?? 0;
    html += `<div class="metric-grid"><div><span>客观题</span><strong>${r.objectiveCorrect}<small> / ${r.objectiveAnswered}</small></strong><small>答对 / 已答 · 共 ${r.objectiveTotal} 题</small></div><div><span>客观题未作答</span><strong>${r.objectiveTotal - r.objectiveAnswered}</strong><small>不计错、不更新掌握</small></div><div><span>编程自评</span><strong>${r.programmingMastered}<small> 掌握 · ${r.programmingReview} 待复习</small></strong><small>未自评 ${r.programmingPending} 题</small></div>${subjTotal > 0 ? `<div><span>主观自评</span><strong>${subjMastered}<small> 掌握 · ${subjReview} 待复习</small></strong><small>共 ${subjTotal} 题 · 已作答 ${subjTotal - subjPending} · 未自评 ${subjPending} 题</small></div>` : ""}<div><span>用时</span><strong>${formatDuration(r.elapsedMs)}</strong><small>有效学习 ${formatDuration(r.studyMs)}</small></div></div>${unknownTotal > 0 ? `<p class="muted small-note">另有 ${unknownTotal} 道暂不支持的题型，仅保留作答，不计入统计。</p>` : ""}`;
    const filterButtons = ([
      { id: "all", label: "全部", count: r.answers.length },
      { id: "wrong", label: "只看错题", count: wrongCount },
      { id: "starred", label: "已收藏", count: starredCount },
      { id: "unanswered", label: "未作答", count: unansweredCount },
      { id: "pending", label: "待自评", count: pendingCount },
    ] as const).filter((item) => item.id === "all" || item.id === "wrong" || item.id === "starred" || item.count > 0)
      .map((item) => `<button class="nav-chip${resultFilter === item.id ? " active" : ""}" type="button" data-action="result-filter" data-filter="${item.id}" aria-pressed="${resultFilter === item.id}">${item.label} <small>${item.count}</small></button>`).join("");
    html += `<div class="result-actions"><button class="btn" data-action="export-review" data-bank="${attr(r.bankUid)}" data-record="${attr(r.id)}" data-selection="record-wrong">导出本次错题</button><button class="btn" data-action="retry-record-bank" data-bank="${attr(r.bankUid)}">再练一轮</button></div>
      <div class="result-toolbar"><div><strong>逐题回顾</strong><span>已显示 ${visible} / ${total} 题 · 先看摘要，按需展开题干、你的作答与解析</span></div>${total > 0 ? `<button class="btn btn-sm" data-action="toggle-all-results">${allVisibleExpanded ? "收起已显示答案" : "展开已显示答案"}</button>` : ""}</div>
      <div class="result-filters" role="group" aria-label="筛选结果">${filterButtons}</div>
      <div class="review-list result-answers">`;
    if (!total) html += `<section class="empty-panel"><h3>当前筛选下没有题目</h3><button class="btn btn-sm" type="button" data-action="result-filter" data-filter="all">查看全部</button></section>`;
    for (let i = 0; i < visible; i += 1) {
      const { row, index } = filteredRows[i];
      const bodyId = `result-answer-body-${index}`;
      const expanded = expandedResults.has(row.questionUid);
      const rowMeta = questionTypeMeta(row.type);
      const rowSelfOnly = rowMeta.grading === "self" || (rowMeta.grading === "objective" && (row.referenceStatus === "missing" || !(row.correctAnswer || "").trim()));
      const kind = rowMeta.grading === "unknown" ? "仅存档"
        : rowSelfOnly ? (row.selfAssessment === "mastered" ? "已掌握" : row.selfAssessment === "review" ? "待复习" : "未自评")
        : row.correct ? "正确" : "错误";
      const pillClass = rowMeta.grading === "unknown" ? "" : rowSelfOnly ? (row.selfAssessment === "mastered" ? "success" : row.selfAssessment === "review" ? "warning" : "") : row.correct ? "success" : row.correct === false ? "warning" : "";
      const preview = plainTextPreview(row.stem, 84);
      html += `<article class="result-answer ${row.correct === false ? "is-wrong" : ""}${expanded ? " is-expanded" : ""}" data-result-index="${index}">
        <button class="result-answer-toggle" type="button" data-action="toggle-result-answer" data-uid="${attr(row.questionUid)}" data-index="${index}" aria-expanded="${expanded}" aria-controls="${bodyId}">
          <span class="result-answer-index">${String(index + 1).padStart(2, "0")}</span>
          <span class="result-answer-summary"><strong>${esc(TYPE_CN[row.type] || rowMeta.label)} · Q${esc(row.number)}</strong><span>${esc(preview)}</span></span>
          <span class="pill ${pillClass}">${kind}</span>
          <span class="result-answer-chevron" aria-hidden="true">${expanded ? "收起 ↑" : "展开 ↓"}</span>
        </button>`;
      if (expanded) {
        html += resultAnswerBodyHtml(row, r.id, bodyId);
      }
      html += "</article>";
    }
    html += "</div>";
    if (visible < total) html += `<div class="pager result-pager"><button class="btn" type="button" data-action="result-more">加载更多（剩余 ${total - visible} 题）</button>${total - visible <= 24 ? `<button class="btn btn-sm" type="button" data-action="result-show-all">显示全部 ${total} 题</button>` : ""}</div>`;
    return html;
  }

  function resultAnswerBodyHtml(row: CompletionRecord["answers"][number], recordId: string, bodyId: string): string {
    const pseudo: Question = {
      id: row.number, type: row.type, stem: row.stem, choices: row.choices, answer: row.correctAnswer, explanation: row.explanation,
      ...(row.referenceStatus ? { referenceStatus: row.referenceStatus } : {}),
      ...(row.subjective ? { subjective: row.subjective } : {}),
    };
    return `<div class="result-answer-body" id="${bodyId}">${renderQuestionCard(pseudo, row.userAnswer, true, { mode: "instant", starred: !!vault.stars[row.questionUid], uid: row.questionUid, selfAssessment: row.selfAssessment, subjective: row.subjectiveAnswer, assessmentTarget: "record", recordId })}</div>`;
  }

  function renderSettings(): string {
    return renderSettingsView({ warning: warningHtml(), vault, dataSize: cachedVaultSize, storageBlocked, saveStatus, saveError, about: ABOUT, esc });
  }

  function renderEditor(): string {
    const bank = pickBank(selectedBankUid);
    if (!bank) return renderHome();
    const qs = activeQuestions(bank);
    const meta = bank.metadata ?? {};
    const serialized = serializeBank({ title: bank.title, metadata: bank.metadata, questions: qs });
    return `<section class="page-heading editor-heading"><div><span class="eyebrow">EDITOR · ${qs.length} 题</span><h1>${esc(bank.title)}</h1><p>编辑题库资料与题目内容。</p></div><div><button class="btn" data-action="nav" data-view="home">完成编辑</button><button class="btn btn-primary" data-action="add-question">＋ 新增题目</button></div></section>
      <section class="settings-card wide editor-meta"><h2>题库资料</h2><div class="form-grid four"><label>标题<input data-bank-field="title" value="${attr(bank.title)}" maxlength="160"></label><label>来源<input data-bank-field="source" value="${attr(meta.source ?? "")}" placeholder="例如：408 真题 / 课程讲义"></label><label>版本<input data-bank-field="version" value="${attr(meta.version ?? "")}" placeholder="1.0"></label><label>标签<input data-bank-field="tags" value="${attr((meta.tags ?? []).join(", "))}" placeholder="用逗号分隔"></label></div><label class="full-label">描述<textarea data-bank-field="description" rows="2" placeholder="这套题的范围、目标…">${esc(meta.description ?? "")}</textarea></label></section>
      <section class="editor-questions"><div class="section-heading"><h2>题目结构</h2><button class="btn btn-sm" data-action="toggle-source">${editorPreview ? "隐藏 Markdown 预览" : "查看 Markdown 预览"}</button></div>
        ${editorPreview ? `<pre class="source-preview">${esc(serialized)}</pre>` : ""}
        ${qs.map((q, i) => `<article class="editor-q"><span class="editor-num">${String(i + 1).padStart(2, "0")}</span><div><div class="editor-q-meta"><span class="question-type-tag ${attr(q.type)}">${esc(TYPE_CN[q.type] || questionTypeMeta(q.type).label)}</span><span class="question-orig-id">Q${esc(q.id)}</span>${q.referenceStatus === "missing" ? `<span class="pill">无参考答案 · 自评</span>` : ""}${q.meta?.difficulty ? `<span class="pill">难度 ${q.meta.difficulty}</span>` : ""}${q.meta?.chapter ? `<span class="pill">${esc(q.meta.chapter)}</span>` : ""}${(q.meta?.tags ?? []).map((t) => `<span class="pill">#${esc(t)}</span>`).join("")}</div><p>${esc(plainTextPreview(q.stem, 160))}</p></div><div class="editor-q-actions"><button class="btn btn-sm" data-action="move-question" data-uid="${attr(q.uid)}" data-dir="-1" ${i === 0 ? "disabled" : ""} aria-label="上移">↑</button><button class="btn btn-sm" data-action="move-question" data-uid="${attr(q.uid)}" data-dir="1" ${i === qs.length - 1 ? "disabled" : ""} aria-label="下移">↓</button><button class="btn btn-sm" data-action="edit-question" data-uid="${attr(q.uid)}">编辑</button><button class="btn btn-sm btn-danger danger-icon-btn" type="button" data-action="delete-question" data-uid="${attr(q.uid)}" title="删除 Q${esc(q.id)}" aria-label="删除 Q${esc(q.id)}">${actionGlyph("trash")}</button></div></article>`).join("")}</section>`;
  }

  function guidePreviewInnerHtml(): string {
    const activePreview = guidePreview === "spec"
      ? { title: "题目 MD 规范", text: FORMAT_SPEC_TEXT }
      : guidePreview === "prompt" ? { title: "转换提示词", text: buildAiConversionPrompt() } : null;
    return activePreview
      ? `<div class="standard-preview-head"><strong>${esc(activePreview.title)}</strong><span>${activePreview.text.length.toLocaleString("zh-CN")} 字符 · 可滚动查看</span></div><pre class="standard-preview-text" tabindex="0" aria-label="${attr(activePreview.title)}预览">${esc(activePreview.text)}</pre>`
      : `<div class="standard-preview-empty"><strong>格式参考</strong><ul><li>题目 MD 规范与 13 种题型</li><li>转换提示词（含规范与输出要求）</li></ul><p>需要时可复制提示词整理题目，再回来粘贴导入。</p></div>`;
  }
  function renderStandardImportGuide(): string {
    const previewHtml = guidePreviewInnerHtml();
    return `<section class="standard-import" aria-labelledby="standard-import-title">
      <div class="standard-import-main">
        <span class="standard-kicker"><i aria-hidden="true"></i> IMPORT · 导入题库</span>
        <h1 id="standard-import-title">导入题库</h1>
        <p class="standard-lead">选择 Markdown / TXT 文件，或粘贴题目内容，预览后导入。</p>
        <div class="standard-paste">
          <label for="standard-md-text"><strong>粘贴题目内容</strong><span>支持 Markdown / TXT</span></label>
          <textarea id="standard-md-text" class="textarea" rows="5" spellcheck="false" placeholder="# 我的题库&#10;&#10;## Q1 [单选]&#10;……"></textarea>
          <div class="standard-paste-actions">
            <button class="btn btn-primary" data-action="standard-preview-paste">预览导入</button>
            <button class="btn" data-action="standard-import-file">选择 MD / TXT 文件</button>
            <small>预览确认后存入题库</small>
          </div>
        </div>
        <button class="standard-advanced-link" data-action="import-show-advanced">导入 Word、表格或其他资料？打开高级导入<span aria-hidden="true">→</span></button>
      </div>
      <aside class="standard-import-side" aria-label="格式参考">
        <div class="standard-side-head">
          <h2>格式参考</h2>
          <p>下载题目规范，或复制提示词整理题目格式。</p>
        </div>
        <div class="standard-primary-actions">
          <button class="btn" data-action="copy-ai-prompt">⧉ 复制转换提示词</button>
          <button class="btn" data-action="download-format-spec">↓ 下载题目 MD 规范</button>
        </div>
        <div class="standard-secondary-actions">
          <button class="btn btn-sm" data-action="download-ai-prompt">下载提示词 .txt</button>
          <button class="btn btn-sm${guidePreview === "spec" ? " btn-primary" : ""}" data-action="toggle-guide-preview" data-guide="spec" aria-pressed="${guidePreview === "spec"}">预览规范</button>
          <button class="btn btn-sm${guidePreview === "prompt" ? " btn-primary" : ""}" data-action="toggle-guide-preview" data-guide="prompt" aria-pressed="${guidePreview === "prompt"}">预览提示词</button>
        </div>
        <div class="standard-preview" aria-live="polite">${previewHtml}</div>
      </aside>
    </section>`;
  }

  function renderImportWorkspace(): string {
    const ws = importWs;
    if (!showAdvancedImport) return renderStandardImportGuide();
    const header = `<section class="page-heading import-heading"><div><span class="eyebrow">ADVANCED IMPORT · 高级导入</span><h1>导入、校对，再入库。</h1><p>识别结果可逐条修改、确认或忽略，确认后写入题库。导入草稿单独保存在本机，不包含在题库备份中。</p></div><div class="import-head-actions"><button class="btn btn-primary" data-action="import-pick-file">＋ 选择资料</button><button class="btn" data-action="import-new-session">新建导入任务</button><button class="btn" data-action="import-hide-advanced">返回快速导入</button></div></section>`;
    const notices = `${importError ? `<div class="notice danger" role="alert"><div>${esc(importError)}</div></div>` : ""}${importNotice ? `<div class="notice success" role="status">${esc(importNotice)}</div>` : ""}`;
    if (!ws) return `${header}${notices}<section class="empty-panel"><h3>正在准备导入工作区…</h3></section>`;
    const session = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
    const taskList = ws.sessions.length ? `<div class="import-sessions" aria-label="导入任务">${ws.sessions.map((s) => `<button type="button" class="import-session-tab${s.id === ws.activeSessionId ? " active" : ""}" data-action="import-switch-session" data-session="${attr(s.id)}">${esc(s.title || "未命名任务")}<small>${s.candidates.length} 条候选 · ${stamp(s.updatedAt)}</small></button>`).join("")}</div>` : "";
    const pastePanel = `<section class="import-paste"><h2>粘贴题目或答案</h2><p class="muted">支持纯文本、Markdown、表格、HTML 与 JSON。</p><label class="field-label" for="import-paste-title">资料名称（可选）</label><input id="import-paste-title" class="input" type="text" placeholder="例如：期中试卷 · 题目" autocomplete="off"><label class="field-label" for="import-paste-text">内容</label><textarea id="import-paste-text" class="textarea import-paste-text" rows="7" placeholder="粘贴试卷、题目或答案内容…"></textarea><div class="import-paste-actions"><button class="btn btn-primary" data-action="import-add-paste">添加到当前任务</button></div></section>`;
    if (!session) return `${header}${notices}${taskList}${pastePanel}<section class="empty-panel import-empty"><div class="empty-mark">⇥</div><h3>还没有导入任务</h3><p>支持 .docx、.md、.txt、.csv、.tsv、.html 与 .json 文件。</p><button class="btn btn-primary" data-action="import-pick-file">选择文件</button></section>`;
    const banks = activeBanks(vault);
    const docs = session.documents;
    const counts = { ready: 0, needs_review: 0, blocked: 0, ignored: 0 };
    for (const c of session.candidates) counts[c.status] += 1;
    const dry = ws.dryRun(session.id, vault, { bankUid: session.targetBankUid, title: session.title, mode: session.mode });
    const errorBy = new Map<string, string[]>(); for (const e of dry.errors) errorBy.set(e.candidateId, [...(errorBy.get(e.candidateId) ?? []), e.message]);
    const typeOptions = candidateQuestionTypes();
    const evidenceText = (span: CandidateQuestion["sourceSpans"][number] | undefined): string => {
      if (!span) return "";
      for (const doc of docs) { const block = doc.blocks.find((b) => b.id === span.blockId); if (block) return (block.text ?? "").slice(span.start, span.end); }
      return "";
    };
    const candidatesHtml = session.candidates.length ? session.candidates.map((c, index) => {
      const errors = errorBy.get(c.id) ?? [];
      const selfType = questionTypeMeta(c.type).grading === "self";
      const parts = candidateSubjectiveParts(c);
      const rubric = candidateRubric(c);
      const statusCn = { ready: "可提交", needs_review: "待校对", blocked: "需修正", ignored: "已忽略" }[c.status];
      const errorsHtml = [...c.issues, ...errors.map((message) => ({ code: "dry-run-error", message, severity: "error" as const }))].filter((v, i, arr) => arr.findIndex((x) => x.message === v.message) === i).map((issue) => `<li class="import-issue ${attr(issue.severity)}"${"field" in issue && issue.field ? ` data-field="${attr(issue.field)}"` : ""}>${esc(issue.message)}</li>`).join("");
      const evidence = c.sourceSpans?.[0];
      const answerEvidence = c.answerEvidence?.[0];
      const editing = importEditId === c.id;
      const fields = editing ? `<div class="import-edit-grid"><label>题号<input class="input" data-imp-field="number" value="${attr(c.number)}"></label><label>题型<select class="input" data-imp-field="type">${typeOptions.map((t) => `<option value="${attr(t.id)}"${t.id === c.type ? " selected" : ""}>${esc(t.label)}</option>`).join("")}</select></label><label class="wide">题干<textarea class="textarea" rows="4" data-imp-field="stem">${esc(c.stem)}</textarea></label><label class="wide">选项（每行一个选项，保留 A. / B. 前缀）<textarea class="textarea" rows="4" data-imp-field="choices">${esc(c.choices.join("\n"))}</textarea></label><label class="wide">参考答案<textarea class="textarea" rows="2" data-imp-field="answer">${esc(c.answer)}</textarea></label><label class="wide">解析<textarea class="textarea" rows="3" data-imp-field="explanation">${esc(c.explanation ?? "")}</textarea></label><label>标签（逗号分隔）<input class="input" data-imp-field="tags" value="${attr((c.tags ?? []).join("，"))}"></label><label>章节<input class="input" data-imp-field="chapter" value="${attr(c.chapter ?? "")}"></label><label>难度（1–5，留空不限）<input class="input" type="number" min="1" max="5" data-imp-field="difficulty" value="${attr(c.difficulty === undefined ? "" : String(c.difficulty))}"></label></div><div class="import-candidate-actions"><button class="btn btn-primary btn-sm" data-action="import-save-candidate" data-candidate="${attr(c.id)}">保存修改</button><button class="btn btn-sm" data-action="import-cancel-edit">取消</button></div>` : "";
      return `<article class="import-candidate status-${attr(c.status)}" data-candidate="${attr(c.id)}" id="import-c-${attr(c.id)}"><header class="import-candidate-head"><div><span class="import-order">${String(index + 1).padStart(2, "0")}</span><strong>第 ${esc(c.number || "—")} 题</strong><span class="pill">${esc(questionTypeMeta(c.type).label)}${c.confidence !== undefined && c.confidence < 1 ? ` · 推断 ${Math.round(c.confidence * 100)}%` : ""}</span><span class="pill import-status ${attr(c.status)}">${statusCn}</span>${c.confirmed ? `<span class="pill success">已人工确认</span>` : ""}${c.original && (c.editedFields?.length ?? 0) > 0 ? `<span class="pill">已修订 ${c.editedFields?.length} 项</span>` : ""}${c.answerPresence === "declared_none" ? `<span class="pill warning">已声明无参考答案 · 自评</span>` : ""}${selfType && !candidateRubric(c) ? `<span class="pill">自评题</span>` : ""}${rubric ? `<span class="pill">评分要点 ${rubric.length} 项</span>` : ""}${parts.length ? `<span class="pill">${parts.length} 个作答部分</span>` : ""}</div><label class="import-ignore"><input type="checkbox" data-import-ignore="${attr(c.id)}"${c.status === "ignored" ? " checked" : ""}> 忽略此条</label></header>${c.material ? `<div class="import-material">${esc(c.material)}</div>` : ""}<div class="import-stem">${esc(c.stem)}</div>${c.choices.length && !editing ? `<ol class="import-choices">${c.choices.map((ch) => `<li>${esc(ch)}</li>`).join("")}</ol>` : ""}${!editing && (c.parts?.length ?? 0) > 0 ? `<div class="import-parts">${c.parts!.map((p) => `<p><b>${esc(p.id)}</b> ${esc(p.prompt)} <small>${p.points ?? "—"} 分</small></p>`).join("")}</div>` : ""}${!editing ? `<div class="import-answer"><span class="eyebrow">参考答案</span><p>${c.answer.trim() ? esc(c.answer) : `<span class="muted">${c.answerPresence === "declared_none" ? "已由人工声明：本题没有参考答案" : "尚未找到参考答案"}</span>`}</p>${c.explanation ? `<p class="muted">${esc(c.explanation)}</p>` : ""}</div>` : ""}${errorsHtml ? `<ul class="import-issues">${errorsHtml}</ul>` : ""}<details class="import-evidence"><summary>原文证据与来源${evidence ? ` · 第 ${evidence.lineStart ?? "?"} 行` : ""}</summary><pre>${esc(evidenceText(evidence) || "（此候选无原文片段）")}</pre>${answerEvidence ? `<pre>答案片段：${esc(evidenceText(answerEvidence))}</pre>` : ""}</details>${fields}${editing ? "" : `<div class="import-candidate-actions">${c.status !== "ignored" ? `<button class="btn btn-sm" data-action="import-edit-candidate" data-candidate="${attr(c.id)}">校对 / 修改</button>` : ""}${c.status !== "ignored" && !c.confirmed ? `<button class="btn btn-sm" data-action="import-confirm-candidate" data-candidate="${attr(c.id)}">确认题型与字段</button>` : ""}${c.status !== "ignored" && selfType && c.answerPresence !== "declared_none" && !c.answer.trim() ? `<button class="btn btn-sm" data-action="import-mark-no-reference" data-candidate="${attr(c.id)}">声明本题无参考答案</button>` : ""}${c.status !== "ignored" && c.answerPresence === "declared_none" ? `<button class="btn btn-sm" data-action="import-clear-no-reference" data-candidate="${attr(c.id)}">撤销无参考答案声明</button>` : ""}</div>`}</article>`;
    }).join("") : `<section class="empty-panel"><h3>还没有识别到题目</h3><p>添加题目资料后，识别结果会显示在这里。</p></section>`;
    const docList = docs.length ? docs.map((d) => `<div class="import-doc"><div><strong>${esc(d.title)}</strong><small>${esc(formatLabel(d.format, d.title))} · ${d.blocks.length} 个文本块${d.warnings.length ? ` · ${esc(d.warnings.join("；"))}` : ""}</small></div><select class="input" data-import-doc-role="${attr(d.sourceId)}" aria-label="资料角色"><option value="questions"${d.role !== "answers" && d.role !== "material" ? " selected" : ""}>题目卷</option><option value="answers"${d.role === "answers" ? " selected" : ""}>答案卷</option><option value="material"${d.role === "material" ? " selected" : ""}>仅材料</option></select><button class="btn btn-sm btn-danger danger-icon-btn" type="button" data-action="import-remove-doc" data-doc="${attr(d.sourceId)}" title="移除这份资料" aria-label="移除资料：${esc(d.title)}">${actionGlyph("dismiss")}</button></div>`).join("") : `<p class="muted">暂无资料。</p>`;
    const unattached = session.unattached.length ? `<details class="import-unattached"><summary>未归属片段 · ${session.unattached.length} 条原文保留，可据此补录题目</summary>${session.unattached.map((u) => `<div class="import-unattached-item"><strong>${esc(u.reason)}</strong><pre>${esc(u.text)}</pre></div>`).join("")}</details>` : "";
    const taskIssues = session.issues.length ? `<details class="import-task-issues"><summary>任务级提示 · ${session.issues.length} 条</summary><ul>${session.issues.map((i) => `<li>${esc(i.message)}</li>`).join("")}</ul></details>` : "";
    const outcomeHtml = importLastOutcome ? `<div class="notice success import-done"><div><strong>已写入题库 · ${importLastOutcome.preview.changes.added.length + importLastOutcome.preview.changes.modified.length} 道题</strong></div><div class="notice-actions"><button class="btn btn-sm btn-primary" data-action="nav" data-view="home">返回题库</button></div></div>` : "";
    const settings = `<section class="import-settings"><label>任务名称<input class="input" id="import-session-title" type="text" value="${attr(session.title)}" maxlength="80"></label><label>导入到<select class="input" id="import-target-bank"><option value="">新建题库</option>${banks.map((b) => `<option value="${attr(b.uid)}"${session.targetBankUid === b.uid ? " selected" : ""}>追加 / 替换到《${esc(b.title)}》（${b.questions.filter((q) => q.deletedAt === undefined).length} 题）</option>`).join("")}</select></label><label>追加方式<select class="input" id="import-session-mode"${session.targetBankUid ? "" : " disabled"}><option value="append"${session.mode === "append" ? " selected" : ""}>追加并保留原题</option><option value="replace"${session.mode === "replace" ? " selected" : ""}>替换目标题库内容（版本可恢复）</option></select></label></section>`;
    const footer = `<section class="import-submit"><div><strong>提交前检查</strong><span>${dry.questions.length} 道可提交${dry.errors.length ? ` · ${dry.errors.length} 处需修正` : ""}${counts.ignored ? ` · ${counts.ignored} 条已忽略` : ""}</span><small>${counts.ready} 可提交 / ${counts.needs_review} 待校对 / ${counts.blocked} 需修正</small></div><button class="btn btn-primary" data-action="import-commit" ${importBusy || dry.errors.length > 0 || dry.questions.length === 0 ? "disabled" : ""}>${importBusy ? "处理中…" : `提交 ${dry.questions.length} 道题`}</button></section>`;
    return `${header}${notices}${outcomeHtml}${taskList}<section class="import-layout"><div class="import-main">${taskIssues}${pastePanel}<section class="import-documents"><div class="section-heading"><h2>资料与来源</h2><span class="muted">${docs.length} 份 · 可切换题目卷 / 答案卷</span></div>${docList}</section><section class="import-candidates"><div class="section-heading"><h2>候选校对</h2><span class="muted">${session.candidates.length} 条</span></div>${unattached}${candidatesHtml}</section></div><aside class="import-side">${settings}<section class="import-stats"><div><strong>${session.candidates.length}</strong><span>候选</span></div><div><strong>${counts.ready}</strong><span>可提交</span></div><div><strong>${counts.needs_review + counts.blocked}</strong><span>需处理</span></div><div><strong>${counts.ignored}</strong><span>已忽略</span></div></section>${footer}<div class="import-side-actions"><button class="btn btn-sm" data-action="import-undo"${session.history.length <= 1 ? " disabled" : ""}>↶ 撤销上次校对</button><button class="btn btn-sm" data-action="import-confirm-guessed">批量确认可推断题</button><button class="btn btn-sm" data-action="import-clear-sessions">清理空任务</button></div></aside></section>`;
  }

  function renderImport(state: ImportState): string {
    const blockers = standardImportBlockers(state.diagnostics);
    if (blockers.length) {
      return `<div class="modal-backdrop"><section class="modal-card wide format-check-card" role="dialog" aria-modal="true" aria-labelledby="format-check-title"><button class="modal-x" data-action="close-dialog" aria-label="关闭">×</button><span class="eyebrow">FORMAT CHECK · 格式校验</span><h2 id="format-check-title">这份题库还需要修正 ${blockers.length} 处</h2><p class="muted">${esc(state.fileName)} · 修正以下问题后再导入。</p>
        <div class="format-blockers" role="alert"><ul>${blockers.map((d) => `<li><span>${d.line ? `第 ${d.line} 行` : "格式检查"}</span><p>${esc(d.message)}</p></li>`).join("")}</ul></div>
        <p class="format-fix-tip">修正后从 <code># 题库标题</code> 开始保留完整文档，再重新粘贴或选择文件。</p>
        <div class="modal-actions"><button class="btn btn-primary" data-action="close-dialog">返回修改</button></div></section></div>`;
    }
    const c = state.preview.changes; const target = pickBank(state.target);
    const list = (label: string, arr: string[], cls = "") => arr.length ? `<span class="change-chip ${cls}">${label} ${arr.length}<small>${esc(arr.slice(0, 12).join("、"))}${arr.length > 12 ? "…" : ""}</small></span>` : "";
    const diags = state.diagnostics.length ? `<details class="diagnostics"><summary>解析提示 · ${state.diagnostics.length} 条</summary>${state.diagnostics.map((d) => `<div class="diag ${d.severity}">${d.line ? `第 ${d.line} 行 · ` : ""}${esc(d.message)}</div>`).join("")}</details>` : "";
    return `<div class="modal-backdrop"><section class="modal-card wide" role="dialog" aria-modal="true" aria-label="导入题库预览"><button class="modal-x" data-action="close-dialog" aria-label="关闭">×</button><span class="eyebrow">IMPORT PREVIEW · ${esc(state.fileName)}</span><h2>${esc(state.parsed.title || "未命名题库")}</h2><p class="muted">${state.parsed.questions.length} 道导入题</p>
      <div class="form-grid two"><label>导入到<select data-import-target><option value="new"${state.target === "new" ? " selected" : ""}>新建题库</option>${activeBanks(vault).map((b) => `<option value="${attr(b.uid)}"${state.target === b.uid ? " selected" : ""}>合并到：${esc(b.title)}</option>`).join("")}</select></label><label>合并已有题库时<select data-import-mode><option value="append"${state.mode === "append" ? " selected" : ""}>追加合并 · 保留未出现的题目</option><option value="replace"${state.mode === "replace" ? " selected" : ""}>替换 · 未出现的题目暂挂移除</option></select></label><label class="check-label import-link"><input type="checkbox" data-import-link${state.link ? " checked" : ""}><span>按题号重关联（仅同题号且唯一候选）</span></label></div>
      <div class="import-summary"><div><strong>${c.added.length}</strong><span>新增 / 接回</span></div><div><strong>${c.modified.length + c.modifiedByRelink.length}</strong><span>修改</span></div><div><strong>${c.removed.length}</strong><span>暂挂移除</span></div><div><strong>${c.unchanged.length}</strong><span>未变</span></div><div><strong>${c.retained ?? 0}</strong><span>追加保留</span></div><div><strong>${c.conflicts.length}</strong><span>冲突保留</span></div></div>
      <div class="change-list">${list("新增", c.added, "added")}${list("按题号重关联", c.modifiedByRelink, "modified")}${list("内容更新", c.modified, "modified")}${list("草稿删题暂挂", c.removed, "removed")}${list("未变", c.unchanged)}${c.conflicts.length ? `<div class="conflict-box"><strong>冲突保留 · 不静默覆盖</strong>${c.conflicts.map((m) => `<small>${esc(m)}</small>`).join("")}</div>` : ""}</div>
      ${target ? `<p class="muted small-note">覆盖前会自动保留《${esc(target.title)}》的当前版本（最多 12 份）。被移除的题目会暂存到回收站；未改动的题目保留原题号和草稿。</p>` : ""}${diags}
      <div class="modal-actions"><button class="btn" data-action="close-dialog">返回修改</button><button class="btn btn-primary" data-action="confirm-import">${state.target === "new" ? "确认创建题库" : "确认应用到题库"}</button></div></section></div>`;
  }
  function renderTraining(state: TrainingState): string {
    const bank = pickBank(state.bankUid); if (!bank) return "";
    const tags = [...new Set(activeQuestions(bank).flatMap((q) => q.meta?.tags ?? []))]; const c = state.config;
    const typeCounts = new Map<string, number>();
    for (const q of activeQuestions(bank)) typeCounts.set(q.type, (typeCounts.get(q.type) ?? 0) + 1);
    const typeChecks = candidateQuestionTypes().filter((def) => typeCounts.has(def.id)).map((def) => `<label class="check-label"><input type="checkbox" data-train-type value="${attr(def.id)}"${c.questionTypes?.includes(def.id as QuestionType) ? " checked" : ""}><span>${esc(def.label)} <small class="muted">${typeCounts.get(def.id)} 题</small></span></label>`).join("");
    return `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-label="专项训练"><button class="modal-x" data-action="close-dialog" aria-label="关闭">×</button><span class="eyebrow">FOCUSED TRAINING</span><h2>专项训练 · ${esc(bank.title)}</h2>
      <div class="tag-checks"><strong>题型</strong><div>${typeChecks || `<span class="muted">此题库暂无可用题型。</span>`}</div></div>
      <div class="tag-checks"><strong>标签</strong><div>${tags.length ? tags.map((t) => `<label class="check-label"><input type="checkbox" data-train-tag value="${attr(t)}"${c.tags.includes(t) ? " checked" : ""}><span>#${esc(t)}</span></label>`).join("") : `<span class="muted">此题库没有标签，可在编辑器补充。</span>`}</div></div>
      <div class="form-grid two"><label>难度<select data-train="difficulty"><option value="">不限</option>${[1, 2, 3, 4, 5].map((d) => `<option value="${d}"${c.difficulty === d ? " selected" : ""}>难度 ${d}</option>`).join("")}</select></label><label>题量上限<input type="number" min="1" max="${activeQuestions(bank).length}" placeholder="不限" data-train="count" value="${c.count ?? ""}"></label></div>
      <div class="toggle-grid"><label class="check-label"><input type="checkbox" data-train="shuffle"${c.shuffle ? " checked" : ""}><span>随机顺序</span></label><label class="check-label"><input type="checkbox" data-train="onlyUnseen"${c.onlyUnseen ? " checked" : ""}><span>仅未作答</span></label><label class="check-label"><input type="checkbox" data-train="onlyWrong"${c.onlyWrong ? " checked" : ""}><span>仅错题档案</span></label><label class="check-label"><input type="checkbox" data-train="onlyStarred"${c.onlyStarred ? " checked" : ""}><span>仅收藏</span></label></div>
      <details class="advanced-fold"><summary>高级选项（随机种子）</summary><div class="form-grid two"><label>随机种子（固定后可复现相同题序）<input type="number" data-train="seed" value="${c.seed}"${c.shuffle ? "" : " disabled"}></label></div></details>
      <div class="training-preview" id="training-count"></div><div class="modal-actions"><button class="btn" data-action="close-dialog">取消</button><button class="btn btn-primary" data-action="start-training">开始专项训练</button></div></section></div>`;
  }
  function renderQuestionForm(state: QuestionForm): string {
    const bank = pickBank(dialogContext?.bankUid ?? null); if (!bank) return "";
    return `<div class="modal-backdrop"><section class="modal-card wide" role="dialog" aria-modal="true" aria-label="编辑题目"><button class="modal-x" data-action="close-dialog" aria-label="关闭">×</button><span class="eyebrow">${state.uid ? "EDIT QUESTION" : "NEW QUESTION"} · ${esc(bank.title)}</span><h2>${state.uid ? "编辑题目结构" : "新增一道题"}</h2>
      <div class="form-grid four"><label>题号<input id="qf-id" value="${attr(state.id)}"></label><label>题型<select id="qf-type">${QUESTION_TYPES.map((t) => `<option value="${t}"${state.type === t ? " selected" : ""}>${esc(TYPE_CN[t] || questionTypeMeta(t).label)}</option>`).join("")}</select></label><label>难度（可选）<input id="qf-difficulty" type="number" min="1" max="5" value="${attr(state.difficulty)}"></label><label>章节（可选）<input id="qf-chapter" value="${attr(state.chapter)}" placeholder="例如：栈与队列"></label></div>
      <label class="full-label">题干 Markdown<textarea id="qf-stem" rows="5" placeholder="支持段落、列表、代码块与 LaTeX 风格文本">${esc(state.stem)}</textarea></label>
      <label class="full-label">选项（每行一个，如 A. 先进先出；判断/填空/编程/主观题可空）<textarea id="qf-choices" rows="5" placeholder="A. …&#10;B. …">${esc(state.choices)}</textarea></label>
      <div class="form-grid two"><label>答案 / 参考解答<textarea id="qf-answer" rows="5" placeholder="选择题填 B；编程题可放围栏代码">${esc(state.answer)}</textarea></label><label>解析<textarea id="qf-explanation" rows="5">${esc(state.explanation)}</textarea></label></div>
      <label class="check-label"><input type="checkbox" id="qf-missing"${state.missing ? " checked" : ""}><span>本题未提供参考答案（提交后仅自评，不参与自动正确率）</span></label>
      <label class="full-label">标签（逗号或空格分隔）<input id="qf-tags" value="${attr(state.tags)}" placeholder="线性结构, 高频"></label>
      <details class="advanced-fold"${state.subjectiveJson.trim() ? " open" : ""}><summary>高级：主观题结构化评分（JSON，可选）</summary><label class="full-label">仅六类主观题使用：材料、小问、满分与评分要点<textarea id="qf-subjective" rows="6" spellcheck="false" placeholder='{"version":1,"material":"材料…","maxScore":10,"rubric":[{"id":"r1","criterion":"答到关键结论","points":4}]}'>${esc(state.subjectiveJson)}</textarea></label></details>
      <div class="modal-actions"><button class="btn" data-action="close-dialog">取消</button><button class="btn btn-primary" data-action="save-question">保存题目</button></div></section></div>`;
  }
  function editorSettings(): EditorSettings {
    return { ...DEFAULT_EDITOR_SETTINGS, ...(vault.preferences.editor ?? {}) };
  }
  /** 编辑器偏好写入根令牌，下一次作答与 Markdown 预览共享同一组字号和排版。 */
  function applyEditorPreferences(): void {
    const settings = editorSettings();
    const html = document.documentElement;
    html.style.setProperty("--editor-font-size", `${settings.fontSize}px`);
    html.style.setProperty("--editor-tab-size", String(settings.tabSize));
    html.dataset.editorWrap = String(settings.wordWrap);
    html.dataset.editorLineNumbers = String(settings.lineNumbers);
    html.dataset.editorCurrentLine = String(settings.currentLine);
  }
  function editorContext(): string {
    const draft = currentDraft();
    if (!draft) return "";
    const q = orderForDraft(vault, draft)[draft.currentIndex];
    return q ? `${draft.id}:${draft.currentIndex}:${q.uid}` : "";
  }
  function prepareEditorHistory(): void {
    const context = editorContext();
    if (context === editorHistoryContext) return;
    clearEditorHistory(editorHistory);
    editorHistoryContext = context;
  }
  function editorSnapshot(input: HTMLTextAreaElement): EditorSnapshot {
    return { value: input.value, start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length };
  }
  /**
   * 同步代码编辑器的真实 DOM：逻辑行号、软换行后的视觉行号、滚动位置与当前行高亮。
   * 隐藏镜像使用与 textarea 相同的字体与宽度，因此无需依赖第三方编辑器即可准确计算换行高度。
   */
  function updateEditorDecorations(rebuild = true): void {
    const input = root.querySelector<HTMLTextAreaElement>("#fill-answer.code-editor");
    if (!(input instanceof HTMLTextAreaElement)) return;
    const shell = input.closest<HTMLElement>("[data-editor-shell]");
    const gutter = shell?.querySelector<HTMLElement>("[data-editor-gutter]");
    const band = shell?.querySelector<HTMLElement>("[data-editor-current]");
    const measure = shell?.querySelector<HTMLElement>("[data-editor-measure]");
    if (!shell || !gutter || !band || !measure) return;
    const settings = editorSettings();
    const css = window.getComputedStyle(input);
    const lineHeight = Number.parseFloat(css.lineHeight) || settings.fontSize * 1.7;
    const paddingTop = Number.parseFloat(css.paddingTop) || 14;
    const lines = input.value.split("\n");
    let rows = lines.map(() => 1);
    if (settings.wordWrap) {
      const contentWidth = Math.max(1, input.clientWidth - (Number.parseFloat(css.paddingLeft) || 0) - (Number.parseFloat(css.paddingRight) || 0));
      measure.style.width = `${contentWidth}px`;
      measure.style.fontFamily = css.fontFamily;
      measure.style.fontSize = css.fontSize;
      measure.style.fontWeight = css.fontWeight;
      measure.style.fontStyle = css.fontStyle;
      measure.style.lineHeight = css.lineHeight;
      measure.style.letterSpacing = css.letterSpacing;
      measure.style.setProperty("tab-size", css.getPropertyValue("tab-size"));
      if (rebuild || measure.childElementCount !== lines.length) {
        const fragment = document.createDocumentFragment();
        for (const line of lines) {
          const row = document.createElement("span");
          row.textContent = line || "\u200b";
          fragment.appendChild(row);
        }
        measure.replaceChildren(fragment);
      }
      rows = [...measure.children].map((row) => Math.max(1, Math.round(row.getBoundingClientRect().height / lineHeight)));
    }
    const visualCount = rows.reduce((sum, count) => sum + count, 0);
    const digits = Math.max(2, String(visualCount).length);
    gutter.style.width = `calc(${digits}ch + 22px)`;
    gutter.innerHTML = Array.from({ length: visualCount }, (_, index) => `<span>${index + 1}</span>`).join("");
    gutter.scrollTop = input.scrollTop;
    const cursor = Math.max(0, Math.min(input.selectionStart ?? input.value.length, input.value.length));
    const currentLine = Math.max(0, Math.min(editorLineAt(input.value, cursor), lines.length - 1));
    const currentTop = rows.slice(0, currentLine).reduce((sum, count) => sum + count, 0) * lineHeight;
    band.style.height = `${rows[currentLine] * lineHeight}px`;
    band.style.transform = `translateY(${paddingTop + currentTop - input.scrollTop}px)`;
  }
  function mountEditorDecorations(): void {
    if (view !== "study") {
      if (editorHistoryContext) { clearEditorHistory(editorHistory); editorHistoryContext = ""; }
      return;
    }
    const input = root.querySelector<HTMLTextAreaElement>("#fill-answer.code-editor");
    if (!(input instanceof HTMLTextAreaElement)) return;
    prepareEditorHistory();
    updateEditorDecorations();
    input.addEventListener("input", () => updateEditorDecorations(true));
    input.addEventListener("scroll", () => updateEditorDecorations(false), { passive: true });
    input.addEventListener("click", () => updateEditorDecorations(false));
    input.addEventListener("keyup", () => updateEditorDecorations(false));
    input.addEventListener("select", () => updateEditorDecorations(false));
  }
  function restoreEditorSnapshot(input: HTMLTextAreaElement, snapshot: EditorSnapshot): void {
    input.value = snapshot.value;
    input.setSelectionRange(snapshot.start, snapshot.end);
    updateDraftInput(input);
    updateEditorDecorations(true);
  }

  function render() {
    if (timerHandle !== null) { window.clearInterval(timerHandle); timerHandle = null; }
    applyTheme();
    applyEditorPreferences();
    const previousView = lastRenderedView;
    lastRenderedView = view;
    let body = "";
    if (view === "home") body = renderHome();
    else if (view === "study") body = renderStudy();
    else if (view === "review") body = renderReview();
    else if (view === "history") body = renderHistory();
    else if (view === "result") body = renderResult();
    else if (view === "settings") body = renderSettings();
    else if (view === "import") body = renderImportWorkspace();
    else body = renderEditor();
    let overlay = "";
    if (confirm) overlay += renderConfirmOverlay(confirm, esc, attr);
    if (keyboardHelpOpen) overlay += renderKeyboardHelpOverlay(view);
    if (dialog?.kind === "import") overlay += renderImport(dialog);
    else if (dialog?.kind === "training") overlay += renderTraining(dialog);
    else if (dialog?.kind === "about") overlay += renderAboutView(ABOUT, esc);
    else if (dialog && "stem" in dialog) overlay += renderQuestionForm(dialog);
    root.innerHTML = navHtml() + `<div class="view view-${view}">${body}</div>` + overlay;
    if (view === "history" && historyManaging) {
      const pageSelect = root.querySelector<HTMLInputElement>("#history-select-page");
      if (pageSelect) pageSelect.indeterminate = pageSelect.dataset.partial === "true";
    }
    mountEditorDecorations();
    // 结果页只给已挂载的展开卡着色；折叠摘要不生成代码块，也不触发高亮。
    if (view === "result") highlightCode(root);
    if (previousView !== null && previousView !== view) {
      if (view === "result") root.querySelector<HTMLElement>(".result-hero h1")?.focus({ preventScroll: true });
      else root.focus({ preventScroll: true });
    }
    if (pendingFocusSelector) {
      const selector = pendingFocusSelector;
      pendingFocusSelector = null;
      root.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    }
    const label = view === "study" || view === "editor" ? pickBank(selectedBankUid)?.title : view === "result" ? "学习报告" : undefined;
    if (titleContext) titleContext.textContent = label ?? "";
    updateSaveBadge();
    if (dialog?.kind === "training") updateTrainingPreview();
    if (view === "study" && currentDraft()) {
      timerHandle = window.setInterval(() => {
        const draft = currentDraft(); if (!draft) return;
        const now = Date.now(); const elapsed = document.getElementById("study-timer"); const study = document.getElementById("study-study-timer");
        if (elapsed) elapsed.textContent = formatDuration(elapsedMs(draft, now));
        if (study) study.textContent = formatDuration(studyMs(draft, now, foreground()));
      }, 500);
    }
  }
  function updateTrainingPreview() {
    if (dialog?.kind !== "training") return;
    const bank = pickBank(dialog.bankUid); const box = document.getElementById("training-count"); if (!bank || !box) return;
    const matches = selectTrainingQuestions(vault, bank, dialog.config);
    box.innerHTML = `匹配 <strong>${matches.length}</strong> 道题${dialog.config.count ? ` · 本轮取前 ${Math.min(dialog.config.count, matches.length)} 题` : ""}`;
  }
  function readTrainingForm(): boolean {
    if (dialog?.kind !== "training") return false;
    const c = dialog.config;
    c.tags = [...root.querySelectorAll<HTMLInputElement>("[data-train-tag]:checked")].map((el) => el.value);
    c.questionTypes = [...root.querySelectorAll<HTMLInputElement>("[data-train-type]:checked")].map((el) => el.value as QuestionType);
    c.onlyUnseen = !!root.querySelector<HTMLInputElement>('[data-train="onlyUnseen"]')?.checked;
    c.onlyWrong = !!root.querySelector<HTMLInputElement>('[data-train="onlyWrong"]')?.checked;
    c.onlyStarred = !!root.querySelector<HTMLInputElement>('[data-train="onlyStarred"]')?.checked;
    c.shuffle = !!root.querySelector<HTMLInputElement>('[data-train="shuffle"]')?.checked;
    const diff = root.querySelector<HTMLSelectElement>('[data-train="difficulty"]')?.value ?? "";
    if (c.difficulty !== null && !root.querySelector('[data-train="difficulty"]')) return false;
    c.difficulty = diff ? Number(diff) : null;
    const countRaw = root.querySelector<HTMLInputElement>('[data-train="count"]')?.value.trim() ?? "";
    c.count = countRaw ? Math.max(1, Math.floor(Number(countRaw))) : null;
    const seed = Number(root.querySelector<HTMLInputElement>('[data-train="seed"]')?.value ?? c.seed);
    c.seed = Number.isFinite(seed) ? Math.trunc(seed) : c.seed;
    return true;
  }

  function revealCurrentAnswer(q: StoredQuestion, now: number) {
    const draft = currentDraft(); if (!draft || draft.paused) return;
    const ans = ensureAnswer(q.uid, now);
    const meta = questionTypeMeta(q.type);
    if (meta.grading === "unknown") return;
    if (meta.grading === "self" || (meta.grading === "objective" && isSelfOnlyQuestion(q))) {
      ans.revealed = true; ans.referenceViewed = true; ans.correct = null;
    } else {
      const next = answerObjective(q, ans, true); Object.assign(ans, next);
      if (draft.mode === "instant" && ans.masteryRecordedAt === undefined) {
        recordObjectiveResult(vault, pickBank(draft.bankUid)!, q, !!ans.correct, now);
        ans.masteryRecordedAt = now;
      }
    }
    ans.updatedAt = now; draft.updatedAt = now; touchDraft(draft, now);
  }
  function captureTypedAnswer(q: StoredQuestion, ans: AnswerState): boolean {
    const meta = questionTypeMeta(q.type);
    if (meta.input === "longText") {
      const inputs = [...root.querySelectorAll<HTMLTextAreaElement>("textarea[data-subjective-part]")];
      if (!inputs.length) return false;
      const subj = { ...(ans.subjective ?? {}) };
      const parts: Record<string, string> = { ...(subj.parts ?? {}) };
      for (const input of inputs) {
        const id = input.dataset.subjectivePart ?? "";
        if (id === "main") ans.value = input.value;
        else if (id) parts[id] = input.value;
      }
      if (Object.keys(parts).length) subj.parts = parts; else delete subj.parts;
      ans.subjective = withSelfScore(q, subj);
      return true;
    } else if (q.type === "programming" || q.type === "codefill") {
      const input = root.querySelector<HTMLTextAreaElement>("#fill-answer");
      if (!input) return false;
      ans.value = input.value; return true;
    } else if (q.type === "fill") {
      const blanks = root.querySelectorAll<HTMLInputElement>("input[data-blank]");
      if (blanks.length) { ans.value = JSON.stringify([...blanks].map((el) => el.value)); return true; }
      const input = root.querySelector<HTMLInputElement>("#fill-answer");
      if (input) { ans.value = input.value; return true; }
    }
    return false;
  }
  function submitTypedAnswer() {
    const draft = currentDraft(); const bank = pickBank(selectedBankUid); if (!draft || !bank || draft.paused) return;
    const ordered = orderForDraft(vault, draft); const q = ordered[draft.currentIndex]; if (!q) return;
    const ans = ensureAnswer(q.uid); const now = Date.now();
    captureTypedAnswer(q, ans);
    if ((q.type === "fill" || q.type === "codefill") && !questionAnswered(q, ans)) {
      toast("请先填写答案再提交");
      return;
    }
    ans.updatedAt = now;
    if (!ans.revealed && !ans.referenceViewed) revealCurrentAnswer(q, now);
    changed(0); refreshStudy("feedback");
  }
  function moveQuestion(delta: number) {
    const draft = currentDraft(); const bank = pickBank(selectedBankUid); if (!draft || !bank || draft.paused) return;
    const questions = orderForDraft(vault, draft);
    const next = draft.currentIndex + delta; if (next < 0 || next >= questions.length) return;
    checkpointCurrent(); draft.currentIndex = next; draft.updatedAt = Date.now(); changed(0); refreshStudy("stem");
  }
  function confirmAndAdvance() {
    const draft = currentDraft(); const bank = pickBank(selectedBankUid); if (!draft || !bank || draft.paused) return;
    const questions = orderForDraft(vault, draft); const q = questions[draft.currentIndex]; if (!q) return;
    const ans = ensureAnswer(q.uid); const now = Date.now();
    markInteraction();
    if (!ans.revealed && !ans.referenceViewed) {
      captureTypedAnswer(q, ans);
      if (!questionAnswered(q, ans)) {
        toast(q.type === "multi" ? "请先选择至少一个选项，再确认进入下一题"
          : questionTypeMeta(q.type).input === "longText" ? "请先写下作答或勾选评分要点，再确认进入下一题"
          : "请先作答或选择选项，再确认进入下一题");
        return;
      }
      revealCurrentAnswer(q, now); changed(0);
      const selfOnly = questionTypeMeta(q.type).grading === "self" || isSelfOnlyQuestion(q);
      const outcome = selfOnly ? "已提交作答并显示参考内容，请自行记录是否掌握" : ans.correct ? "回答正确，已确认并揭示解析" : "回答错误，已确认并揭示解析";
      if (draft.currentIndex >= questions.length - 1) { refreshStudy("feedback"); announce(outcome); openFinishConfirm(); return; }
      checkpointCurrent(now); draft.currentIndex += 1; draft.updatedAt = now; refreshStudy("stem"); announce(`${outcome}，已进入第 ${draft.currentIndex + 1} 题`);
      return;
    }
    if (draft.currentIndex >= questions.length - 1) openFinishConfirm(); else moveQuestion(1);
  }
  function finishCurrent(reason: "finished" | "ended") {
    const draft = currentDraft(); if (!draft) return;
    const record = finishDraft(vault, draft, reason, Date.now(), foreground(), true);
    if (!record) { render(); return; }
    lastRecordId = record.id; closeDialog(); changed(0); view = "result"; syncBrowserHistory(); render(); toast("本轮已保存为完成记录");
  }
  function openFinishConfirm() {
    const draft = currentDraft(); if (!draft) return;
    const qs = orderForDraft(vault, draft);
    const unanswered = qs.filter((q) => questionTypeMeta(q.type).grading !== "unknown" && !questionAnswered(q, draft.answers[q.uid])).length;
    const pendingProgram = qs.filter((q) => q.type === "programming" && (!draft.answers[q.uid]?.referenceViewed)).length;
    const archived = qs.filter((q) => questionTypeMeta(q.type).grading === "unknown").length;
    confirm = {
      title: unanswered || pendingProgram ? "还有未完成的题目" : "提交本轮答案？", confirmLabel: "交卷并查看结果",
      html: `<p>本轮共 ${qs.length} 题${unanswered ? `，还有 <strong>${unanswered}</strong> 题未作答` : ""}${pendingProgram ? `，<strong>${pendingProgram}</strong> 道编程题还未查看参考解答` : ""}${archived ? `，另有 <strong>${archived}</strong> 道暂不支持的题型` : ""}。</p><p>未作答的题目不计错。编程题与主观题按自评计入掌握度，可在交卷后补评。</p>${unanswered || pendingProgram ? `<button class="btn btn-sm" type="button" data-action="finish-ended">提前结束本轮（不补答）</button>` : ""}`,
      run: () => finishCurrent("finished"),
    };
    dialog = null; render();
  }

  async function copyTextToClipboard(value: string, successMessage: string, manualHint: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        toast(successMessage);
        return true;
      }
    } catch { /* 部分 WebView 通过系统剪贴板写入失败时，回退到页内选区复制。 */ }
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const helper = document.createElement("textarea");
    helper.value = value;
    helper.readOnly = true;
    helper.setAttribute("aria-hidden", "true");
    helper.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(helper);
    try {
      helper.focus({ preventScroll: true });
      helper.select();
      helper.setSelectionRange(0, value.length);
      const copied = document.execCommand("copy");
      toast(copied ? successMessage : manualHint);
      return copied;
    } catch {
      toast(manualHint);
      return false;
    } finally {
      helper.remove();
      previousFocus?.focus({ preventScroll: true });
    }
  }
  async function copyRepositoryAddress(): Promise<void> {
    await copyTextToClipboard(ABOUT.repositoryUrl, "GitHub 仓库地址已复制", "复制未完成，可选中仓库地址后按 Ctrl+C");
  }

  async function handleAction(action: string, el: HTMLElement) {
    const bankUid = el.dataset.bank ?? null;
    switch (action) {
      case "close-keyboard-help": keyboardHelpOpen = false; render(); return;
      case "toggle-home-stats": {
        const expanded = el.getAttribute("aria-expanded") !== "true";
        el.setAttribute("aria-expanded", String(expanded));
        return;
      }
      case "toggle-theme":
        vault.preferences.theme = vault.preferences.theme === "dark" ? "light" : "dark"; changed(); applyTheme(); return;
      case "window-minimize": void minimizeWindow(); return;
      case "window-toggle-maximize": void toggleMaximizeWindow(); return;
      case "home": case "nav": {
        const target = action === "home" ? "home" : (el.dataset.view as View | undefined);
        if (target === "import") { await openImportCenter(); return; }
        if (target === "home" || target === "review" || target === "history" || target === "settings") { setView(target); }
        return;
      }
      case "save-now": {
        const ok = await persistNow();
        toast(ok ? "已保存" : `保存失败：${storageBlocked ? loadWarning : saveError}`); updateSaveBadge(); return;
      }
      case "dismiss-warning": loadWarning = ""; render(); return;
      case "load-sample": {
        const parsed = parseBankForVault(sampleBankMd);
        const preview = previewImport(vault, parsed.bank, parsed.diagnostics, { targetBankUid: null, linkCandidates: false, mode: "append" });
        vault = cloneVault(preview.next); chooseBank(preview.targetBankUid); nextRevision(); changed(0); render();
        toast("已导入示例题库（15 题），点「开始刷题」体验");
        return;
      }
      case "import-markdown": dialog = null; await openImportCenter(); return;
      case "standard-import-file": await importStandardPickedFile(); return;
      case "download-format-spec": await downloadStandardResource("spec"); return;
      case "download-ai-prompt": await downloadStandardResource("prompt"); return;
      case "standard-preview-paste": {
        const input = document.getElementById("standard-md-text") as HTMLTextAreaElement | null;
        previewStandardMarkdown(input?.value ?? "", "粘贴的规范 MD");
        return;
      }
      case "toggle-guide-preview": {
        const next = el.dataset.guide === "prompt" ? "prompt" : "spec";
        guidePreview = guidePreview === next ? null : next;
        const previewBox = root.querySelector<HTMLElement>(".standard-preview");
        if (previewBox) {
          previewBox.innerHTML = guidePreviewInnerHtml();
          for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-action="toggle-guide-preview"]')) {
            const active = btn.dataset.guide === guidePreview;
            btn.classList.toggle("btn-primary", active);
            btn.setAttribute("aria-pressed", String(active));
          }
        } else {
          render();
        }
        return;
      }
      case "copy-ai-prompt": {
        const copied = await copyTextToClipboard(
          buildAiConversionPrompt(),
          "转换提示词已复制",
          "已打开提示词预览，请选中文本后按 Ctrl+C 复制",
        );
        if (!copied) { guidePreview = "prompt"; render(); }
        return;
      }
      case "import-show-advanced": {
        if (importBusy) return;
        showAdvancedImport = true; render();
        try {
          const ws = await ensureImportWorkspace();
          if (!ws.activeSessionId) await ws.newSession("资料导入");
          importError = ""; render();
        } catch (err) { importError = `打开自动识别工作区失败：${err instanceof Error ? err.message : String(err)}`; render(); }
        return;
      }
      case "import-hide-advanced": showAdvancedImport = false; importError = ""; importNotice = ""; render(); return;
      case "import-pick-file": await importPickedFile(); return;
      case "import-add-paste": {
        if (importBusy) return;
        const textEl = document.getElementById("import-paste-text") as HTMLTextAreaElement | null;
        const titleEl = document.getElementById("import-paste-title") as HTMLInputElement | null;
        const text = textEl?.value ?? ""; const title = titleEl?.value.trim() ?? "";
        await addImportText(text, title || "粘贴资料", "txt");
        return;
      }
      case "import-new-session": {
        try { const ws = await ensureImportWorkspace(); await ws.newSession(`导入任务 ${ws.sessions.length + 1}`); importEditId = null; importLastOutcome = null; importError = ""; importNotice = "已新建空白导入任务。"; render(); }
        catch (err) { importError = err instanceof Error ? err.message : String(err); render(); }
        return;
      }
      case "import-switch-session": {
        try { const ws = await ensureImportWorkspace(); await ws.selectSession(el.dataset.session ?? null); importEditId = null; importLastOutcome = null; importError = ""; importNotice = ""; render(); }
        catch (err) { importError = err instanceof Error ? err.message : String(err); render(); }
        return;
      }
      case "import-clear-sessions": {
        const ws = await ensureImportWorkspace(); await ws.clearEmptySessions(); importEditId = null; render(); return;
      }
      case "import-remove-doc": {
        const ws = await ensureImportWorkspace(); const s = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
        if (s && el.dataset.doc) { await ws.removeDocument(s.id, el.dataset.doc); importEditId = null; render(); }
        return;
      }
      case "import-undo": {
        const ws = await ensureImportWorkspace(); const s = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
        if (s) { const ok = await ws.undo(s.id); importEditId = null; importNotice = ok ? "已撤销上一次校对修改。" : "没有可撤销的校对步骤。"; render(); }
        return;
      }
      case "import-confirm-guessed": {
        const ws = await ensureImportWorkspace(); const s = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
        if (s) { const n = await ws.confirmAllGuessed(s.id); importNotice = n ? `已确认 ${n} 条仅剩题型推断的候选。` : "没有可批量确认的候选；请先处理错误或警告。"; render(); }
        return;
      }
      case "import-edit-candidate": importEditId = el.dataset.candidate ?? null; render(); return;
      case "import-cancel-edit": importEditId = null; render(); return;
      case "import-confirm-candidate": {
        const ws = await ensureImportWorkspace(); const s = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
        if (s && el.dataset.candidate) { const c = await ws.confirmCandidate(s.id, el.dataset.candidate); importNotice = c ? `已确认第 ${c.number || "?"} 题。` : "候选不存在。"; render(); }
        return;
      }
      case "import-mark-no-reference": case "import-clear-no-reference": {
        const ws = await ensureImportWorkspace(); const s = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
        if (s && el.dataset.candidate) {
          const enabled = action === "import-mark-no-reference";
          await ws.markNoReference(s.id, el.dataset.candidate, enabled);
          importNotice = enabled ? "已声明本题无参考答案，将作为主观自评题处理。" : "已撤销无参考答案声明，请补填参考答案。";
          render();
        }
        return;
      }
      case "import-save-candidate": {
        const ws = await ensureImportWorkspace(); const s = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
        const article = el.closest<HTMLElement>("article.import-candidate"); const id = el.dataset.candidate;
        if (!s || !id || !article) return;
        const value = (field: string) => article.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[data-imp-field="${field}"]`)?.value ?? "";
        const diffText = value("difficulty").trim();
        const patch = {
          number: value("number").trim(), type: value("type").trim(), stem: value("stem").trim(),
          choices: value("choices").split(/\r?\n/).map((v) => v.trim()).filter(Boolean),
          answer: value("answer").trim(), explanation: value("explanation").trim(),
          tags: [...new Set(value("tags").split(/[,，]+/).map((v) => v.trim().replace(/^#/, "")).filter(Boolean))],
          chapter: value("chapter").trim(), difficulty: diffText ? Number(diffText) : undefined,
        };
        try { await ws.updateCandidate(s.id, id, patch); importEditId = null; importNotice = "修改已保存。"; render(); }
        catch (err) { importError = err instanceof Error ? err.message : String(err); render(); }
        return;
      }
      case "import-commit": {
        if (importBusy) return;
        const ws = await ensureImportWorkspace(); const s = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
        if (!s) return;
        importBusy = true; importError = ""; importNotice = ""; render();
        try {
          const outcome = await ws.commit(s.id, cloneVault(vault), { bankUid: s.targetBankUid, title: s.title.trim() || "导入题库", mode: s.mode, now: Date.now() });
          if ("nextVault" in outcome) {
            importLastOutcome = outcome; vault = cloneVault(outcome.nextVault); chooseBank(outcome.targetBankUid); nextRevision();
            changed(0); const saved = await persistNow();
            importNotice = saved ? "已导入并保存到题库。" : `已导入，但保存失败：${saveError || loadWarning}`;
          } else if ("errors" in outcome) {
            importError = `仍有 ${outcome.errors.length} 处无法提交：${outcome.errors.slice(0, 6).map((e) => e.message).join("；")}`;
          } else importError = outcome.error;
        } catch (err) { importError = `提交失败：${err instanceof Error ? err.message : String(err)}`; }
        finally { importBusy = false; render(); }
        return;
      }
      case "export-backup": await exportBackup(); return;
      case "import-backup": await importBackup(); return;
      case "export-bank": { const b = pickBank(bankUid); if (b) await exportBankMarkdown(b); return; }
      case "export-review": {
        const selection = el.dataset.selection as "wrong" | "starred" | "record-wrong";
        const r = vault.history.find((x) => x.id === el.dataset.record);
        if (bankUid) await exportReview(bankUid, selection, r); return;
      }
      case "start-bank": { const b = pickBank(bankUid); if (b) startNormal(b); return; }
      case "resume-bank": chooseBank(bankUid); view = "study"; syncBrowserHistory(); render(); return;
      case "retry-record-bank": { const b = pickBank(bankUid); if (!b || b.deletedAt !== undefined) { toast("原题库已移入回收站，可从备份恢复或另建题库"); return; } startNormal(b); return; }
      case "set-quiz-mode": {
        const mode = el.dataset.mode;
        if (mode !== "instant" && mode !== "batch") return;
        if (vault.preferences.savedQuizMode === mode) return;
        vault.preferences.savedQuizMode = mode; changed(0); render();
        toast(`答题模式已设为${MODE_CN[mode]}；用于新一轮开始刷题或专项训练`);
        return;
      }
      case "training-bank": { const b = pickBank(bankUid); if (b) openTraining(b); return; }
      case "versions-bank": { const b = pickBank(bankUid); if (b) openVersions(b); return; }
      case "restore-version": askRestoreVersion(bankUid ?? selectedBankUid ?? "", Number(el.dataset.index)); return;
      case "delete-version": {
        const b = pickBank(bankUid); const index = Number(el.dataset.index); const version = b ? vault.versions[b.uid]?.[index] : undefined;
        if (!b || !version) return;
        confirm = {
          title: "删除这个历史版本？", confirmLabel: "删除此版本", danger: true,
          html: `<p>将永久删除《${esc(b.title)}》在 ${esc(stamp(version.savedAt))} 保存的「${esc(version.reason)}」。当前题库不受影响，删除后不可恢复。</p>`,
          run: () => {
            if (deleteBankVersion(vault, b.uid, index)) { changed(0); openVersions(pickBank(b.uid)!); toast("历史版本已删除"); }
          },
        };
        render(); return;
      }
      case "clear-versions": {
        const b = pickBank(bankUid); const count = b ? vault.versions[b.uid]?.length ?? 0 : 0;
        if (!b || !count) return;
        confirm = {
          title: "清空全部历史版本？", confirmLabel: `清空 ${count} 个版本`, danger: true,
          html: `<p>将永久删除《${esc(b.title)}》的 <strong>${count}</strong> 个历史版本。当前题库不受影响，删除后不可恢复。</p>`,
          run: () => {
            clearBankVersions(vault, b.uid); changed(0); openVersions(pickBank(b.uid)!); toast(`已清空 ${count} 个历史版本`);
          },
        };
        render(); return;
      }
      case "delete-bank": {
        const b = pickBank(bankUid); if (!b) return;
        confirm = {
          title: `移入回收站 · ${b.title}`, confirmLabel: "移入回收站（可恢复）", danger: true,
          html: `<p>题库将从列表隐藏，但会连同版本历史、草稿和掌握档案保留在本地。你可以稍后从回收站恢复。</p>`,
          run: () => { trashBank(vault, b.uid, Date.now()); if (selectedBankUid === b.uid) chooseBank(activeBanks(vault)[0]?.uid ?? null); changed(0); closeDialog(); render(); toast("已移入回收站"); },
        };
        render(); return;
      }
      case "restore-bank": if (bankUid && restoreBank(vault, bankUid, Date.now())) { changed(0); render(); toast("题库已恢复"); } return;
      case "purge-bank": {
        const b = pickBank(bankUid);
        if (!b || !b.deletedAt) return;
        const owned = new Set(b.questions.map((q) => q.uid));
        const mastered = [...owned].filter((uid) => vault.mastery[uid]).length;
        confirm = {
          title: `彻底删除《${b.title}》？`, confirmLabel: "永久删除", danger: true,
          html: `<p>题库及其 <strong>${b.questions.length}</strong> 道题、版本历史、草稿、收藏和 <strong>${mastered}</strong> 条掌握档案会永久删除，不可恢复。</p><p>已完成记录仍作为独立历史保留。</p>`,
          run: () => {
            if (!purgeBank(vault, b.uid)) return;
            if (selectedBankUid === b.uid) chooseBank(activeBanks(vault)[0]?.uid ?? null);
            changed(0); closeDialog(); render(); toast("题库及相关数据已彻底删除");
          },
        };
        render(); return;
      }
      case "restore-undo": {
        if (!bankUid) return;
        const restored = restoreUndoDraft(vault, bankUid); if (!restored) { toast("没有可恢复的上一轮"); return; }
        chooseBank(bankUid); changed(0); view = "study"; closeDialog(); render(); toast("已恢复上一轮草稿，原草稿也保留以便再切回"); return;
      }
      case "discard-undo": {
        if (!bankUid) return;
        confirm = {
          title: "清除上一轮草稿？", confirmLabel: "清除上一轮", danger: true,
          html: `<p>上一轮保留的答案、计时与进度会永久删除，不影响正在进行的一轮。</p>`,
          run: () => { if (clearUndoDraft(vault, bankUid)) { changed(0); closeDialog(); render(); toast("上一轮草稿已清除"); } },
        };
        render(); return;
      }
      case "discard-draft": {
        if (!bankUid || !vault.activeDrafts[bankUid]) return;
        confirm = {
          title: "放弃本轮作答？", confirmLabel: "放弃本轮", danger: true,
          html: `<p>本轮已填写的答案、计时与进度会永久删除，不计入完成记录，也不更新掌握档案。</p>`,
          run: () => { if (discardDraft(vault, bankUid)) { view = "home"; changed(0); closeDialog(); render(); toast("已放弃本轮作答，未生成完成记录"); } },
        };
        render(); return;
      }
      case "edit-bank": chooseBank(bankUid); view = "editor"; render(); return;
      case "toggle-source": editorPreview = !editorPreview; render(); return;
      case "add-question": { const b = pickBank(selectedBankUid); if (b) openQuestionForm(b); return; }
      case "edit-question": { const b = pickBank(selectedBankUid); const q = b?.questions.find((x) => x.uid === el.dataset.uid); if (b && q) openQuestionForm(b, q); return; }
      case "delete-question": {
        const b = pickBank(selectedBankUid); const q = b?.questions.find((x) => x.uid === el.dataset.uid); if (!b || !q) return;
        confirm = {
          title: `删除 Q${q.id}？`, confirmLabel: "保存版本并删除", danger: true,
          html: `<p>将删除这道题的当前结构。删除前自动保存整库版本，稍后可从版本历史恢复；已有完成记录与掌握档案不会被物理清除。</p>`,
          run: () => {
            vault.versions[b.uid] = [...(vault.versions[b.uid] ?? []), { savedAt: Date.now(), bank: cloneBank(b), reason: "编辑删除题目前" }].slice(-12);
            b.questions = b.questions.filter((x) => x.uid !== q.uid); b.updatedAt = Date.now(); changed(0); closeDialog(); render(); toast("题目已删除，版本已保留");
          },
        };
        render(); return;
      }
      case "move-question": {
        const b = pickBank(selectedBankUid); const uid = el.dataset.uid; const delta = Number(el.dataset.dir); if (!b || !uid) return;
        const active = activeQuestions(b); const i = active.findIndex((q) => q.uid === uid); const j = i + delta; if (i < 0 || j < 0 || j >= active.length) return;
        [active[i], active[j]] = [active[j], active[i]]; b.questions = active; b.updatedAt = Date.now(); changed(0); render(); return;
      }
      case "save-question": saveQuestionForm(); return;
      case "open-about": dialog = { kind: "about" }; pendingFocusSelector = ".about-card"; render(); return;
      case "open-repository": await openRepositoryUrl(); return;
      case "copy-repository-url": await copyRepositoryAddress(); return;
      case "close-dialog": closeDialog(); render(); return;
      case "close-confirm": confirm = null; render(); return;
      case "confirm-accept": {
        const pending = confirm; if (!pending) return;
        await pending.run();
        return;
      }
      case "confirm-import": {
        if (dialog?.kind !== "import") return;
        if (standardImportBlockers(dialog.diagnostics).length || dialog.parsed.questions.length === 0) {
          toast("格式校验未通过，请修正后重新导入"); render(); return;
        }
        const state = dialog; const target = state.preview.targetBankUid;
        vault = cloneVault(state.preview.next); chooseBank(target); nextRevision(); closeDialog(); changed(0); view = "home"; render();
        await persistNow();
        toast(`导入已应用：${state.preview.changes.added.length} 道新增或接回，原版本可恢复`); return;
      }
      case "start-training": {
        if (dialog?.kind !== "training") return;
        if (!readTrainingForm()) return;
        const state = dialog; const bank = pickBank(state.bankUid); if (!bank) return;
        const config = { ...state.config, tags: [...state.config.tags], questionTypes: [...(state.config.questionTypes ?? [])] };
        vault.preferences.training[bank.uid] = config;
        const matched = selectTrainingQuestions(vault, bank, config);
        const picked = config.count ? matched.slice(0, config.count) : matched;
        if (!picked.length) { toast("当前筛选条件交集为空，请放宽条件"); return; }
        dialog = null; dialogContext = null;
        requestStart(bank.uid, vault.preferences.savedQuizMode as QuizMode, picked.map((q) => q.uid), "training"); return;
      }
      case "review-bank": {
        const b = pickBank(bankUid); if (!b) return;
        const due = dueForBank(b); if (!due.length) { toast("这个题库当前没有到期题"); return; }
        requestStart(b.uid, "instant", due.map((q) => q.uid), "review"); return;
      }
      case "start-one-review": {
        const uid = el.dataset.uid; if (!bankUid || !uid) return;
        const q = pickBank(bankUid)?.questions.find((x) => x.uid === uid); if (q) requestStart(bankUid, "instant", [q.uid], "review"); return;
      }
      case "review-page": reviewPage = Number(el.dataset.page); render(); window.scrollTo({ top: 0 }); return;
      case "history-page": historyPage = Number(el.dataset.page); render(); window.scrollTo({ top: 0 }); return;
      case "history-manage-open": {
        if (!vault.history.length) return;
        historyManaging = true;
        selectedHistoryIds.clear();
        pendingFocusSelector = '[data-action="toggle-history-select"]';
        render();
        announce(`记录管理模式，共 ${vault.history.length} 条记录`);
        return;
      }
      case "history-manage-done": {
        historyManaging = false;
        selectedHistoryIds.clear();
        pendingFocusSelector = '[data-action="history-manage-open"]';
        render();
        announce("已退出记录管理模式");
        return;
      }
      case "toggle-history-select": {
        const recordId = el.dataset.record;
        if (!historyManaging || !recordId) return;
        const selected = !selectedHistoryIds.has(recordId);
        if (selected) selectedHistoryIds.add(recordId); else selectedHistoryIds.delete(recordId);
        pendingFocusSelector = `[data-action="toggle-history-select"][data-record="${CSS.escape(recordId)}"]`;
        render();
        announce(`${selected ? "已选择" : "已取消选择"}，当前已选 ${selectedHistoryIds.size} 条记录`);
        return;
      }
      case "toggle-history-page": {
        if (!historyManaging) return;
        const records = [...vault.history].sort((a, b) => b.finishedAt - a.finishedAt);
        const pages = Math.max(1, Math.ceil(records.length / HISTORY_PAGE_SIZE));
        const page = Math.min(Math.max(0, historyPage), pages - 1);
        const ids = records.slice(page * HISTORY_PAGE_SIZE, (page + 1) * HISTORY_PAGE_SIZE).map((record) => record.id);
        const allSelected = ids.length > 0 && ids.every((id) => selectedHistoryIds.has(id));
        for (const id of ids) {
          if (allSelected) selectedHistoryIds.delete(id); else selectedHistoryIds.add(id);
        }
        pendingFocusSelector = "#history-select-page";
        render();
        announce(allSelected ? `已取消选择本页 ${ids.length} 条记录` : `已选择本页 ${ids.length} 条记录，当前已选 ${selectedHistoryIds.size} 条`);
        return;
      }
      case "delete-selected-records": {
        if (!historyManaging) return;
        const ids = vault.history.filter((record) => selectedHistoryIds.has(record.id)).map((record) => record.id);
        if (ids.length === 0) return;
        confirm = {
          title: `删除所选的 ${ids.length} 条完成记录？`, confirmLabel: `删除 ${ids.length} 条记录`, danger: true,
          html: `<p>将永久删除所选 <strong>${ids.length}</strong> 条完成记录及其作答详情。</p><p>题库、当前草稿、收藏和掌握档案不受影响。</p>`,
          run: () => {
            const removed = deleteHistoryRecords(vault, ids);
            for (const id of ids) selectedHistoryIds.delete(id);
            if (lastRecordId && ids.includes(lastRecordId)) lastRecordId = null;
            if (!vault.history.length) { historyManaging = false; historyPage = 0; }
            else historyPage = Math.min(historyPage, Math.max(0, Math.ceil(vault.history.length / HISTORY_PAGE_SIZE) - 1));
            changed(0); closeDialog(); render(); toast(`已删除 ${removed} 条完成记录`);
          },
        };
        render(); return;
      }
      case "delete-record": {
        if (!historyManaging) return;
        const record = vault.history.find((item) => item.id === el.dataset.record);
        if (!record) return;
        confirm = {
          title: "删除这条完成记录？", confirmLabel: "删除记录", danger: true,
          html: `<p>将永久删除《${esc(record.bankTitle)}》于 ${esc(stamp(record.finishedAt))} 的完成记录及 <strong>${record.answers.length}</strong> 条作答详情。</p><p>题库、当前草稿、收藏和掌握档案不受影响。</p>`,
          run: () => {
            if (!deleteHistoryRecord(vault, record.id)) return;
            selectedHistoryIds.delete(record.id);
            if (lastRecordId === record.id) lastRecordId = null;
            if (!vault.history.length) { historyManaging = false; historyPage = 0; }
            changed(0); closeDialog(); if (view === "result") view = "history"; render(); toast("完成记录已删除");
          },
        };
        render(); return;
      }
      case "clear-history": {
        if (!historyManaging) return;
        const count = vault.history.length;
        if (!count) return;
        confirm = {
          title: "清空全部完成记录？", confirmLabel: `清空 ${count} 条记录`, danger: true,
          html: `<p>将永久删除全部 <strong>${count}</strong> 条完成记录及其作答详情。题库、当前草稿、收藏和掌握档案不受影响。</p>`,
          run: () => {
            const removed = clearHistory(vault); lastRecordId = null; historyPage = 0; historyManaging = false; selectedHistoryIds.clear();
            changed(0); closeDialog(); if (view === "result") view = "history"; render(); toast(`已清空 ${removed} 条完成记录`);
          },
        };
        render(); return;
      }
      case "nav-filter-type": {
        navFilterType = el.dataset.filter ?? "all";
        refreshStudy("none");
        return;
      }
      case "toggle-mobile-nav": {
        const panel = root.querySelector<HTMLDetailsElement>(".study-questions");
        if (!panel) return;
        panel.open = !panel.open;
        if (panel.open) panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      case "result-filter": {
        const next = el.dataset.filter;
        if (next === "all" || next === "wrong" || next === "unanswered" || next === "pending" || next === "starred") {
          resultFilter = next; resultPage = 0; render();
        }
        return;
      }
      case "result-more": {
        resultPage += 1; render();
        return;
      }
      case "result-show-all": {
        resultPage = 9999; render();
        return;
      }
      case "open-record": lastRecordId = el.dataset.record ?? null; view = "result"; syncBrowserHistory(); if (lastRenderedView === "result") pendingFocusSelector = ".result-hero h1"; render(); window.scrollTo({ top: 0 }); return;
      case "toggle-result-answer": {
        const uid = el.dataset.uid; const index = Number(el.dataset.index);
        if (!uid || !Number.isInteger(index)) return;
        const expanded = expandedResults.has(uid);
        if (expanded) expandedResults.delete(uid); else expandedResults.add(uid);
        const record = vault.history.find((item) => item.id === lastRecordId);
        const row = record?.answers[index];
        const article = root.querySelector<HTMLElement>(`.result-answer[data-result-index="${index}"]`);
        if (!record || !row || !article) return;
        const bodyId = `result-answer-body-${index}`;
        if (expanded) article.querySelector(`#${bodyId}`)?.remove();
        else article.insertAdjacentHTML("beforeend", resultAnswerBodyHtml(row, record.id, bodyId));
        article.classList.toggle("is-expanded", !expanded);
        const toggle = article.querySelector<HTMLButtonElement>(".result-answer-toggle");
        toggle?.setAttribute("aria-expanded", String(!expanded));
        const chevron = article.querySelector<HTMLElement>(".result-answer-chevron");
        if (chevron) chevron.textContent = expanded ? "展开 ↓" : "收起 ↑";
        announce(expanded ? `第 ${index + 1} 题已收起` : `第 ${index + 1} 题已展开题干、你的作答与参考解析`);
        return;
      }
      case "toggle-all-results": {
        const r = vault.history.find((x) => x.id === lastRecordId); if (!r) return;
        const filtered = r.answers.filter((row) => matchesResultFilter(row));
        const visible = Math.min(filtered.length, (resultPage + 1) * RESULT_PAGE_SIZE);
        const rows = filtered.slice(0, visible);
        const allExpanded = rows.every((row) => expandedResults.has(row.questionUid));
        for (const row of rows) { if (allExpanded) expandedResults.delete(row.questionUid); else expandedResults.add(row.questionUid); }
        pendingFocusSelector = '[data-action="toggle-all-results"]';
        render();
        announce(allExpanded ? "已收起当前显示的答案" : `已展开当前显示的 ${visible} 道题`);
        return;
      }
      case "result-page": {
        const r = vault.history.find((x) => x.id === lastRecordId); if (!r) return;
        const pages = Math.max(1, Math.ceil(r.answers.length / RESULT_PAGE_SIZE));
        const target = Math.max(0, Math.min(pages - 1, Number(el.dataset.page)));
        if (!Number.isFinite(target) || target === resultPage) return;
        const oldVisible = Math.min(r.answers.length, (resultPage + 1) * RESULT_PAGE_SIZE);
        resultPage = target;
        const newVisible = Math.min(r.answers.length, (resultPage + 1) * RESULT_PAGE_SIZE);
        pendingFocusSelector = newVisible > oldVisible ? `.result-answer[data-result-index="${oldVisible}"] .result-answer-toggle` : ".result-answer-toggle";
        render();
        announce(`已显示前 ${newVisible} 题，共 ${r.answers.length} 题`);
        return;
      }
      case "select-option": selectOption(el.dataset.letter ?? ""); return;
      case "confirm-multi": {
        const draft = currentDraft(); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined;
        if (!draft || !q || draft.paused) return;
        const ans = ensureAnswer(q.uid); if (!ans.value) { toast("请先选择至少一个选项"); return; }
        revealCurrentAnswer(q, Date.now()); changed(0); refreshStudy("feedback"); announce(ans.correct ? "回答正确，已揭示答案与解析" : "回答错误，已揭示答案与解析"); return;
      }
      case "submit-fill": submitTypedAnswer(); return;
      case "reveal-answer": {
        const draft = currentDraft(); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined; if (!draft || !q || draft.paused) return;
        revealCurrentAnswer(q, Date.now()); changed(0); refreshStudy("feedback");
        announce(q.type === "programming" ? "已显示参考解答" : questionTypeMeta(q.type).input === "longText" ? "已显示参考答案与评分要点，请自行自评" : "已揭示答案与解析"); return;
      }
      case "assess-programming":
      case "assess-subjective": {
        const draft = currentDraft(); const bank = pickBank(selectedBankUid); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined; if (!draft || !bank || !q || draft.paused) return;
        const allowed = action === "assess-programming" ? q.type === "programming" : (isSubjectiveQuestion(q) || isSelfOnlyQuestion(q));
        if (!allowed) return;
        const kind = el.dataset.kind; if (kind !== "review" && kind !== "mastered") return;
        const ans = ensureAnswer(q.uid); if (ans.selfAssessment === kind && ans.assessmentRecordedAt !== undefined) return;
        const now = Date.now(); ans.selfAssessment = kind; ans.revealed = true; ans.referenceViewed = true; ans.updatedAt = now;
        recordProgrammingAssessment(vault, bank, q, kind, now); ans.assessmentRecordedAt = now; touchDraft(draft, now); changed(0); refreshStudy("assessment"); toast(kind === "mastered" ? "已记录为掌握，将于 14 天后回访" : "已记录待复习，明日到期"); return;
      }
      case "assess-record": {
        const recordId = el.dataset.record; const uid = el.dataset.uid; const kind = el.dataset.kind;
        if (!recordId || !uid || (kind !== "review" && kind !== "mastered")) return;
        const result = assessCompletionRecord(vault, recordId, uid, kind, Date.now(), { source: view === "history" ? "history" : "result" });
        if (!result) { toast("这道题当前没有可补评的自评记录"); return; }
        if (!result.applied) return;
        changed(0);
        pendingFocusSelector = `[data-action="assess-record"][data-record="${CSS.escape(recordId)}"][data-uid="${CSS.escape(uid)}"][data-kind="${kind}"]`;
        render();
        toast(kind === "mastered" ? "已记录为掌握，将于 14 天后回访" : "已记录待复习，明日到期");
        return;
      }
      case "toggle-star": {
        const uid = el.dataset.uid; if (!uid) return;
        if (vault.stars[uid]) delete vault.stars[uid]; else vault.stars[uid] = true;
        changed(0);
        const nowStarred = !!vault.stars[uid];
        announce(nowStarred ? "已收藏当前题目" : "已取消收藏当前题目");
        if (view === "study") { refreshStudy("none"); root.querySelector<HTMLElement>('[data-action="toggle-star"]')?.focus(); }
        else if (view === "review") {
          for (const btn of root.querySelectorAll<HTMLButtonElement>(`[data-action="toggle-star"][data-uid="${CSS.escape(uid)}"]`)) {
            btn.classList.toggle("starred", nowStarred);
            btn.textContent = nowStarred ? "★" : "☆";
            btn.setAttribute("aria-pressed", String(nowStarred));
            btn.setAttribute("aria-label", nowStarred ? "取消收藏" : "收藏");
          }
        }
        else render();
        return;
      }
      case "prev-question": markInteraction(); moveQuestion(-1); return;
      case "next-question": markInteraction(); moveQuestion(1); return;
      case "jump-question": markInteraction(); checkpointCurrent(); {
        el.closest(".study-questions")?.removeAttribute("open");
        const draft = currentDraft(); const index = Number(el.dataset.index); if (draft && !draft.paused && Number.isInteger(index) && index >= 0 && index < orderForDraft(vault, draft).length) { draft.currentIndex = index; draft.updatedAt = Date.now(); changed(0); refreshStudy("stem"); }
      } return;
      case "toggle-pause": {
        const draft = currentDraft(); if (!draft) return; const now = Date.now();
        if (!draft.paused) checkpointCurrent(now);
        togglePause(draft, now); changed(0); render();
        root.querySelector<HTMLElement>(draft.paused ? ".paused-resume" : ".question-stem")?.focus({ preventScroll: true });
        announce(draft.paused ? "已暂停，本轮答题锁已开启" : "已继续计时，可以作答");
        return;
      }
      case "finish-open": openFinishConfirm(); return;
      case "finish-ended": finishCurrent("ended"); return;
      default: return;
    }
  }
  function selectOption(letter: string) {
    const draft = currentDraft(); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined; if (!draft || !q || draft.paused) return;
    const ans = ensureAnswer(q.uid); if (ans.revealed) return;
    markInteraction();
    if (q.type === "multi") {
      const set = new Set(ans.value.toUpperCase().replace(/[^A-Z]/g, "").split("").filter(Boolean));
      if (set.has(letter)) set.delete(letter); else set.add(letter);
      ans.value = [...set].sort().join("");
    } else if (q.type === "single" || q.type === "truefalse" || q.type === "code") {
      ans.value = letter;
    } else return;
    ans.updatedAt = Date.now(); touchDraft(draft, ans.updatedAt);
    if (draft.mode === "instant" && q.type !== "multi") revealCurrentAnswer(q, ans.updatedAt);
    changed(0);
    if (q.type === "multi" && !ans.revealed) { refreshStudy("option", letter); announce(ans.value ? `已选择 ${ans.value.split("").join("、")}` : "已清空选择"); }
    else { refreshStudy("feedback"); if (ans.revealed) announce(ans.correct ? "回答正确，已揭示答案与解析" : "回答错误，已揭示答案与解析"); }
  }
  function saveQuestionForm() {
    if (dialog?.kind !== "question" || !dialogContext) return;
    const bank = pickBank(dialogContext.bankUid ?? null); if (!bank) return;
    const value = (id: string) => root.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`#${id}`)?.value ?? "";
    const id = value("qf-id").trim(); const type = value("qf-type") as QuestionType; const stem = value("qf-stem").trim();
    let answer = value("qf-answer").trim(); let explanation = value("qf-explanation").trim();
    if (!(QUESTION_TYPES as string[]).includes(type)) { toast("请选择题型"); return; }
    const typeMeta = questionTypeMeta(type);
    const missing = root.querySelector<HTMLInputElement>("#qf-missing")?.checked ?? false;
    if (!id) { toast("题号不能为空"); return; }
    if (!stem) { toast("题干不能为空"); return; }
    let subjective: SubjectiveContent | undefined;
    const subjectiveRaw = value("qf-subjective").trim();
    if (subjectiveRaw) {
      if (!typeMeta.subjective) { toast("只有六类主观题可以填写主观题结构"); return; }
      let parsed: unknown;
      try { parsed = JSON.parse(subjectiveRaw); } catch (err) { toast(`主观题结构 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`); return; }
      const errors = validateSubjectiveContent(parsed);
      if (errors.length) { toast(`主观题结构有误：${errors[0]}`); return; }
      subjective = parsed as SubjectiveContent;
    }
    const hasStructuredParts = !!subjective && Array.isArray(subjective.parts) && subjective.parts.length > 0;
    if (typeMeta.subjective) {
      if (!answer && !hasStructuredParts && !missing) { toast("请填写参考答案、提供带小问的主观题结构，或勾选“本题未提供参考答案”"); return; }
      if (hasStructuredParts) { answer = ""; explanation = ""; }
    } else if (!answer && !missing) { toast("答案或参考解答不能为空；如确无答案请勾选“本题未提供参考答案”"); return; }
    if (bank.questions.some((q) => q.uid !== dialogContext?.uid && q.deletedAt === undefined && q.id === id)) { toast(`题号 Q${id} 已存在，请用不同题号`); return; }
    let choices: { letter: string; text: string }[] = [];
    if (["single", "multi", "truefalse", "code"].includes(type)) {
      if (type === "truefalse") { if (answer === "正确") answer = "A"; if (answer === "错误") answer = "B"; }
      const rawChoices = value("qf-choices").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const parsedChoices = rawChoices.map((line) => {
        const m = line.match(/^([A-Za-z])[\.\、\:：\)]?\s+(.+)$/); return m ? { letter: m[1].toUpperCase(), text: m[2] } : null;
      });
      if (parsedChoices.some((c) => c === null)) { toast("选项每行应以字母加空格或点号开头，例如 A. 先进先出"); return; }
      choices = parsedChoices.filter((c): c is { letter: string; text: string } => !!c);
      if (choices.some((c, i) => choices.findIndex((x) => x.letter === c.letter) !== i)) { toast("选项字母不能重复"); return; }
      if (type === "truefalse") choices = choices.length >= 2 ? choices : [{ letter: "A", text: "正确" }, { letter: "B", text: "错误" }];
      if (["single", "multi", "code"].includes(type) && choices.length < 2) { toast("选择题至少需要两个选项"); return; }
      if (answer || !missing) {
        answer = answer.toUpperCase().replace(/[^A-Z]/g, "");
        if (!answer || [...answer].some((letter) => !choices.some((c) => c.letter === letter))) { toast("答案应为已有选项的字母；如确无答案请勾选“本题未提供参考答案”"); return; }
        if (type === "single" || type === "truefalse" || type === "code") answer = answer[0];
      }
    }
    const diffText = value("qf-difficulty").trim(); const diffNum = Number(diffText);
    const meta: QuestionMetadata = {};
    const tags = [...new Set(value("qf-tags").split(/[,，\s]+/).map((v) => v.trim()).filter(Boolean))];
    if (tags.length) meta.tags = tags;
    if (diffText) { if (!Number.isInteger(diffNum) || diffNum < 1 || diffNum > 5) { toast("难度应为 1–5 的整数或留空"); return; } meta.difficulty = diffNum; }
    const chapter = value("qf-chapter").trim(); if (chapter) meta.chapter = chapter;
    const core: Question = { id, type, stem, choices, answer, explanation };
    if (missing) core.referenceStatus = "missing";
    if (subjective) core.subjective = subjective;
    if (Object.keys(meta).length) core.meta = meta;
    const now = Date.now();
    if (dialogContext.uid) {
      const existing = bank.questions.find((q) => q.uid === dialogContext?.uid); if (!existing) return;
      Object.assign(existing, core, { meta: core.meta, fingerprint: fingerprintFor(core), updatedAt: now });
      if (!core.subjective) delete existing.subjective;
      if (!core.referenceStatus) delete existing.referenceStatus;
    } else {
      bank.questions.push({ ...core, uid: newId("q"), fingerprint: fingerprintFor(core), fingerprintVersion: 1, createdAt: now, updatedAt: now });
    }
    bank.updatedAt = now; dialog = null; dialogContext = null; changed(0); render(); toast("题目已保存");
  }
  function fingerprintFor(q: Question): string { return fingerprintQuestion(q); }

  function updateDraftInput(target: HTMLElement) {
    const draft = currentDraft(); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined; if (!draft || !q || draft.paused) return;
    const ans = ensureAnswer(q.uid); const now = Date.now();
    if (target.dataset.subjectivePart) {
      const partId = target.dataset.subjectivePart; const value = (target as HTMLTextAreaElement).value;
      const subj = { ...(ans.subjective ?? {}) };
      if (partId === "main") ans.value = value;
      else { subj.parts = { ...(subj.parts ?? {}), [partId]: value }; }
      ans.subjective = withSelfScore(q, subj);
    } else if (target.id === "fill-answer") ans.value = (target as HTMLInputElement | HTMLTextAreaElement).value;
    else if (target.dataset.blank) {
      ans.value = JSON.stringify([...root.querySelectorAll<HTMLInputElement>("input[data-blank]")].map((input) => input.value));
    } else return;
    ans.updatedAt = now; touchDraft(draft, now); changed(650);
  }
  function applyBankField(target: HTMLInputElement | HTMLTextAreaElement) {
    const bank = pickBank(selectedBankUid); const field = target.dataset.bankField; if (!bank || !field) return;
    if (field === "title") { bank.title = target.value.trim() || "未命名题库"; if (!target.value.trim()) target.value = bank.title; }
    else {
      const metadata: BankMetadata = bank.metadata ?? {};
      if (field === "tags") metadata.tags = splitMetaList(target.value);
      else if (field === "source" || field === "version" || field === "description") metadata[field] = target.value.trim();
      else return;
      bank.metadata = metadata;
    }
    bank.updatedAt = Date.now(); changed(500);
    if (field === "title" && titleContext) titleContext.textContent = bank.title;
  }
  function handleInput(event: Event) {
    const target = event.target as HTMLElement | null; if (!target) return;
    if (view === "study" && (target.id === "fill-answer" || target.dataset.blank || target.dataset.subjectivePart)) updateDraftInput(target);
    else if (view === "editor" && target.dataset.bankField) applyBankField(target as HTMLInputElement | HTMLTextAreaElement);
    else if (target.dataset.reviewField === "notes") {
      const rec = vault.mastery[target.dataset.uid ?? ""]; if (rec) { rec.notes = (target as HTMLTextAreaElement).value; rec.updatedAt = new Date().toISOString(); changed(650); }
    }
  }
  function handleChange(event: Event) {
    const target = event.target as HTMLElement | null; if (!target) return;
    if (view === "import" && importWs) {
      const ws = importWs; const s = ws.activeSessionId ? ws.session(ws.activeSessionId) : undefined;
      if (!s) return;
      const run = (task: Promise<unknown>) => { void task.then(() => { render(); }).catch((err) => { importError = err instanceof Error ? err.message : String(err); render(); }); };
      if ("importDocRole" in target.dataset) {
        run(ws.setDocumentRole(s.id, target.dataset.importDocRole ?? "", (target as HTMLSelectElement).value as "questions" | "answers" | "material"));
        return;
      }
      if ("importIgnore" in target.dataset) {
        const id = target.dataset.importIgnore ?? "";
        run(ws.setCandidateStatus(s.id, id, (target as HTMLInputElement).checked ? "ignored" : "needs_review"));
        return;
      }
      if (target.id === "import-target-bank") {
        const value = (target as HTMLSelectElement).value || null;
        run(ws.setSessionSettings(s.id, { targetBankUid: value, ...(value ? {} : { mode: "append" as const }) }));
        return;
      }
      if (target.id === "import-session-mode") {
        run(ws.setSessionSettings(s.id, { mode: (target as HTMLSelectElement).value === "replace" ? "replace" : "append" }));
        return;
      }
      if (target.id === "import-session-title") {
        run(ws.setSessionSettings(s.id, { title: (target as HTMLInputElement).value.trim() || "未命名导入任务" }));
        return;
      }
    }
    if (view === "study" && target instanceof HTMLInputElement && target.dataset.rubricPart && target.dataset.criterionId) {
      const draft = currentDraft(); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined; if (!draft || !q || draft.paused) return;
      const ans = ensureAnswer(q.uid); if (ans.revealed || ans.referenceViewed) return;
      const partId = target.dataset.rubricPart; const criterionId = target.dataset.criterionId;
      const part = logicalParts(q).find((p) => p.id === partId); if (!part) return;
      const now = Date.now();
      ans.subjective = toggleRubricCheck(q, ans.subjective ?? {}, part, criterionId, target.checked);
      ans.updatedAt = now; touchDraft(draft, now);
      changed(650);
      refreshStudy("none");
      root.querySelector<HTMLInputElement>(`input[data-rubric-part="${CSS.escape(partId)}"][data-criterion-id="${CSS.escape(criterionId)}"]`)?.focus();
      announce(target.checked ? "已勾选评分要点，参考自评分已更新" : "已取消勾选评分要点，参考自评分已更新");
      return;
    }
    if (target.dataset.setting) {
      const path = target.dataset.setting;
      const input = target as HTMLInputElement | HTMLSelectElement;
      const checked = input instanceof HTMLInputElement && input.type === "checkbox" ? input.checked : undefined;
      if (path === "theme") {
        vault.preferences.theme = input.value === "dark" ? "dark" : "light"; applyTheme();
      } else if (path === "reviewPageSize") {
        vault.preferences.reviewPageSize = Math.min(50, Math.max(1, Math.floor(Number(input.value) || 8))); input.value = String(vault.preferences.reviewPageSize);
      } else if (path.startsWith("editor.")) {
        const editor = editorSettings();
        const key = path.slice("editor.".length);
        if (key === "fontSize") { editor.fontSize = Math.min(28, Math.max(11, Math.floor(Number(input.value) || 14))); input.value = String(editor.fontSize); }
        else if (key === "tabSize") { editor.tabSize = [2, 4, 8].includes(Number(input.value)) ? Number(input.value) : 2; input.value = String(editor.tabSize); }
        else if (checked !== undefined) (editor as unknown as Record<string, boolean>)[key] = checked;
        vault.preferences.editor = editor;
        applyEditorPreferences();
        updateEditorDecorations(true);
      }
      changed(0); updateSaveBadge(); return;
    }
    if (target.dataset.reviewField === "errorCause") {
      const cause = (target as HTMLSelectElement).value as ErrorCause;
      const rec = vault.mastery[target.dataset.uid ?? ""];
      if (rec && ERROR_CAUSES.includes(cause)) { rec.errorCause = cause; rec.updatedAt = new Date().toISOString(); changed(0); }
      return;
    }
    if (view === "editor" && target.dataset.bankField) { applyBankField(target as HTMLInputElement | HTMLTextAreaElement); return; }
    if (dialog?.kind === "import") {
      if ("importTarget" in target.dataset) {
        dialog.target = (target as HTMLSelectElement).value; makeImportPreview(dialog); render();
      } else if ("importLink" in target.dataset) {
        dialog.link = (target as HTMLInputElement).checked; makeImportPreview(dialog); render();
      } else if ("importMode" in target.dataset) {
        dialog.mode = (target as HTMLSelectElement).value === "replace" ? "replace" : "append"; makeImportPreview(dialog); render();
      }
      return;
    }
    if (dialog?.kind === "training") {
      if (readTrainingForm()) {
        const seed = root.querySelector<HTMLInputElement>('[data-train="seed"]'); if (seed) seed.disabled = !dialog.config.shuffle;
        updateTrainingPreview();
      }
    }
  }
  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && keyboardHelpOpen) { event.preventDefault(); keyboardHelpOpen = false; render(); return; }
    if (event.key === "Escape" && (dialog || confirm)) { event.preventDefault(); closeDialog(); render(); return; }
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (dialog || confirm || keyboardHelpOpen) return;
    if (event.key === "?" && !event.ctrlKey && !event.metaKey && !event.altKey && !isEditableTarget(target)) {
      event.preventDefault(); keyboardHelpOpen = true; render(); root.querySelector<HTMLElement>(".keyboard-help-card")?.focus(); return;
    }
    const pausedDraft = view === "study" ? currentDraft() : undefined;
    if (pausedDraft?.paused) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === "Enter") {
      if (view === "study") { event.preventDefault(); confirmAndAdvance(); }
      return;
    }
    if (target instanceof HTMLInputElement && (target.id === "fill-answer" || target.dataset.blank) && view === "study") {
      if (!event.isComposing && event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        const draft = currentDraft(); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined;
        if (!draft || !q) return;
        const ans = ensureAnswer(q.uid);
        if (ans.revealed || ans.referenceViewed) {
          if (draft.currentIndex >= orderForDraft(vault, draft).length - 1) openFinishConfirm();
          else moveQuestion(1);
        } else if (draft.mode === "instant") {
          submitTypedAnswer();
        } else {
          confirmAndAdvance();
        }
        return;
      }
    }
    if (target instanceof HTMLTextAreaElement && target.id === "fill-answer" && view === "study") {
      const command = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && !event.altKey && (command === "z" || command === "y")) {
        event.preventDefault();
        if (target.disabled) return;
        prepareEditorHistory();
        const current = editorSnapshot(target);
        const next = command === "y" || event.shiftKey ? redoEditorHistory(editorHistory, current) : undoEditorHistory(editorHistory, current);
        if (next) restoreEditorSnapshot(target, next);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (target.disabled) return;
      prepareEditorHistory();
      const settings = editorSettings();
      const key = event.key === "Tab" && event.shiftKey ? "Shift+Tab" : event.key;
      const edit = applyEditorKey(target.value, target.selectionStart ?? target.value.length, target.selectionEnd ?? target.value.length, key, settings);
      if (!edit) return;
      event.preventDefault();
      const before = editorSnapshot(target);
      if (edit.value !== before.value) pushEditorHistory(editorHistory, before);
      target.value = edit.value; target.setSelectionRange(edit.start, edit.end);
      updateDraftInput(target);
      updateEditorDecorations(true);
      if (settings.currentLine) {
        target.dataset.cursorLine = String(editorLineAt(target.value, edit.start));
      }
      return;
    }
    // 文本框、文本域、下拉框、可编辑区域和弹层内保留原生键盘行为，不抢占输入。
    if (isEditableTarget(target) || target?.closest('[role="dialog"], [role="alertdialog"]')) return;
    if (view !== "study") return;
    const draft = pausedDraft;
    const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined;
    if (!draft || !q) return;
    if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (event.key === "ArrowLeft") { event.preventDefault(); markInteraction(); moveQuestion(-1); return; }
      if (event.key === "ArrowRight") { event.preventDefault(); markInteraction(); moveQuestion(1); return; }
      let letter = "";
      if (/^[a-zA-Z]$/.test(event.key)) letter = event.key.toUpperCase();
      else if (/^[1-9]$/.test(event.key)) letter = q.choices[Number(event.key) - 1]?.letter.toUpperCase() ?? "";
      if (letter && ["single", "multi", "truefalse", "code"].includes(q.type) && q.choices.some((choice) => choice.letter.toUpperCase() === letter)) {
        const ans = ensureAnswer(q.uid);
        if (!ans.revealed) { event.preventDefault(); markInteraction(); selectOption(letter); }
        return;
      }
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault(); markInteraction();
      if (vault.stars[q.uid]) delete vault.stars[q.uid]; else vault.stars[q.uid] = true;
      changed(0); refreshStudy("none");
      root.querySelector<HTMLElement>('[data-action="toggle-star"]')?.focus();
      announce(vault.stars[q.uid] ? "已收藏当前题目" : "已取消收藏当前题目");
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (event.key === "ArrowLeft") { event.preventDefault(); markInteraction(); moveQuestion(-1); return; }
      if (event.key === "ArrowRight") { event.preventDefault(); markInteraction(); moveQuestion(1); return; }
    }
  }
  function handleBeforeInput(event: InputEvent) {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement) || target.id !== "fill-answer" || view !== "study" || target.disabled) return;
    if (currentDraft()?.paused) return;
    prepareEditorHistory();
    const current = editorSnapshot(target);
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault();
      const next = event.inputType === "historyRedo" ? redoEditorHistory(editorHistory, current) : undoEditorHistory(editorHistory, current);
      if (next) restoreEditorSnapshot(target, next);
      return;
    }
    if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") pushEditorHistory(editorHistory, current);
  }
  async function requestClose(): Promise<boolean> {
    if (view === "study") checkpointCurrent();
    if (storageBlocked) {
      toast("学习数据异常，已暂停保存；关闭不会覆盖原文件"); return true;
    }
    const ok = await persistNow();
    if (!ok) toast(`保存失败，窗口保持打开：${saveError}`);
    return ok;
  }
  function bind() {
    document.addEventListener("click", (event) => {
      const target = event.target as Element | null; if (!target || typeof target.closest !== "function") return;
      const el = target.closest<HTMLElement>("[data-action]"); if (!el) return;
      const action = el.dataset.action; if (!action) return;
      if (action === "close-keyboard-help" && el.classList.contains("keyboard-help-backdrop") && event.target instanceof Element && event.target.closest("[data-stop-close]")) return;
      event.preventDefault();
      if (action === "window-close") { void closeWindow(); return; }
      void handleAction(action, el).catch((err) => toast(`操作失败：${err instanceof Error ? err.message : String(err)}`));
    });
    root.addEventListener("input", handleInput);
    root.addEventListener("change", handleChange);
    root.addEventListener("beforeinput", handleBeforeInput);
    document.addEventListener("keydown", handleKeydown);
    window.addEventListener("blur", () => {
      appFocused = false;
      if (view === "study" && currentDraft() && !currentDraft()?.paused) { checkpointCurrent(); changed(100); }
    });
    window.addEventListener("focus", () => {
      appFocused = true; markInteraction();
      if (view === "study" && currentDraft() && !currentDraft()?.paused) changed(250);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && view === "study" && currentDraft() && !currentDraft()?.paused) { checkpointCurrent(); changed(0); }
    });
    const desktopMq = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 821px)") : null;
    if (desktopMq) {
      const syncNavOpen = (isDesktop: boolean) => {
        const panel = root.querySelector<HTMLDetailsElement>(".study-questions");
        if (panel) panel.open = isDesktop;
      };
      desktopMq.addEventListener?.("change", (ev) => syncNavOpen(ev.matches));
    }
    window.addEventListener("popstate", () => {
      if (isTauriRuntime()) return;
      historySyncing = true;
      try {
        if (keyboardHelpOpen) { keyboardHelpOpen = false; render(); return; }
        if (dialog || confirm) { closeDialog(); render(); return; }
        const raw = window.location.hash.replace(/^#\/?/, "");
        const allowed: View[] = ["home", "study", "review", "history", "result", "settings", "editor", "import"];
        const target = (allowed.includes(raw as View) ? raw : "home") as View;
        if (target !== view) setView(target, true);
      } finally {
        historySyncing = false;
      }
    });
    window.addEventListener("beforeunload", (event) => {
      if (storageBlocked) return;
      checkpointCurrent();
      if (saveTimer !== null || saveStatus !== "saved") { event.preventDefault(); event.returnValue = ""; }
    });
  }

  async function init() {
    root.innerHTML = `<section class="empty-panel loading-panel"><div class="empty-mark">SQ</div><h3>正在加载学习数据…</h3></section>`;
    try { await initDesktopChrome(); } catch { /* 普通浏览器预览没有原生窗口装饰 */ }
    const loaded = await loadVaultState(Date.now());
    vault = loaded.vault; cachedVaultSize = JSON.stringify(vault).length; storageBlocked = loaded.source === "blocked"; loadWarning = loaded.warning ?? "";
    if (storageBlocked) saveStatus = "error";
    reviewPage = 0; historyPage = 0;
    const active = activeBanks(vault);
    const remembered = vault.preferences.lastBankUid && active.some((b) => b.uid === vault.preferences.lastBankUid) ? vault.preferences.lastBankUid : active[0]?.uid ?? null;
    chooseBank(remembered);
    const drafts = active.filter((b) => vault.activeDrafts[b.uid]);
    const resume = drafts.find((b) => b.uid === remembered) ?? drafts[0];
    if (resume) { chooseBank(resume.uid); view = "study"; } else view = "home";
    syncBrowserHistory(true);
    bind(); render();
    if (!storageBlocked && (loaded.source === "legacy" || loaded.source === "native-backup" || loaded.source === "browser-backup")) {
      changed(0); void persistNow();
    }
    try {
      unlistenClose = await onCloseRequested(requestClose);
    } catch { unlistenClose = null; }
  }
  function dispose() {
    disposed = true;
    if (timerHandle !== null) window.clearInterval(timerHandle);
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    if (unlistenClose) unlistenClose();
  }
  return {
    init, dispose,
    get state() { return { view, selectedBankUid, lastRecordId, saveStatus, storageBlocked, disposed, vault }; },
  };
}
