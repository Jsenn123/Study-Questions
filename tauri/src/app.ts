/** 学习工作台：版本化数据、可恢复草稿、自适应复习、记录与备份。 */
import {
  activeBanks, activeQuestions, answerObjective, checkpointDraft, cloneVault, createEmptyAnswer,
  elapsedMs, exportReviewPaper, findBank, fingerprintQuestion, finishDraft, newId, orderForDraft,
  parseBankForVault, previewImport, recordObjectiveResult, recordProgrammingAssessment,
  restoreBank, restoreUndoDraft, selectTrainingQuestions, startDraft, studyMs,
  togglePause, touchDraft, trashBank, type AnswerState, type CompletionRecord,
  type ImportPreview, type StoredBank, type StoredQuestion, type TrainingConfig, type Vault,
} from "./vault";
import type { ParseDiagnostic } from "./bank";
import type { QuestionType, BankMetadata, QuestionMetadata, QuizMode } from "./types";
import type { Bank, Question } from "./types";
import { TYPE_CN, serializeBank } from "./bank";
import {
  closeWindow, initDesktopChrome, minimizeWindow, onCloseRequested, pickBackupFile,
  pickBackupSavePath, pickMarkdownFile, pickSavePath, readTextFile, toggleMaximizeWindow, writeTextFile,
} from "./desktop";
import { dueRecords, ERROR_CAUSES } from "./review";
import type { ErrorCause } from "./review";
import { renderQuestionCard } from "./question-views";
import { escapeAttr, escapeHtml, highlightCode } from "./markdown";
import { encodeVault, loadVaultState, saveVaultState, validateBackupBeforeRestore } from "./vault-store";
import {
  DEFAULT_EDITOR_SETTINGS, applyEditorKey, clearEditorHistory, createEditorHistory, editorLineAt,
  pushEditorHistory, redoEditorHistory, undoEditorHistory, type EditorSettings, type EditorSnapshot,
} from "./editor";
import { ABOUT } from "./about";
import { studyNavigatorCell } from "./study-navigator";

type View = "home" | "study" | "review" | "history" | "result" | "settings" | "editor";
type SaveStatus = "saved" | "dirty" | "saving" | "error";

interface ImportState {
  kind: "import";
  fileName: string;
  parsed: Bank;
  diagnostics: ParseDiagnostic[];
  target: string;
  link: boolean;
  preview: ImportPreview;
}
interface TrainingState { kind: "training"; bankUid: string; config: TrainingConfig; }
interface AboutState { kind: "about"; }
interface QuestionForm {
  kind: "question"; uid?: string; id: string; type: QuestionType; stem: string; choices: string; answer: string;
  explanation: string; tags: string; difficulty: string; chapter: string;
}
interface ConfirmState {
  title: string; html: string; confirmLabel: string; danger?: boolean; run: () => void | Promise<void>;
}

const esc = escapeHtml;
const attr = escapeAttr;
function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fileStamp(now = Date.now()): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function splitMetaList(value: string): string[] {
  return [...new Set(value.split(/[,，\s]+/).map((v) => v.trim()).filter(Boolean))];
}
const DEFAULT_TRAINING: TrainingConfig = {
  tags: [], difficulty: null, shuffle: true, seed: 20260101, onlyUnseen: false,
  onlyWrong: false, onlyStarred: false, count: null,
};
const MODE_CN: Record<QuizMode, string> = { instant: "即时反馈", batch: "整套交卷" };
const QUESTION_TYPES: QuestionType[] = ["single", "multi", "truefalse", "fill", "codefill", "programming", "code"];
const SOURCE_CN = { normal: "自由刷题", review: "到期复习", training: "专项训练" } as const;

export function createApp() {
  const root = document.getElementById("app") as HTMLElement;
  const titleContext = document.getElementById("titlebar-context");
  let vault: Vault;
  let view: View = "home";
  let selectedBankUid: string | null = null;
  let lastRecordId: string | null = null;
  let reviewPage = 0;
  let historyPage = 0;
  let resultPage = 0;
  let lastRenderedView: View | null = null;
  let lastRenderedRecordId: string | null = null;
  let pendingFocusSelector: string | null = null;
  const expandedResults = new Set<string>();
  const RESULT_PAGE_SIZE = 6;
  const NAV_WINDOW = 21;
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
  let appFocused = true;
  let editorPreview = false;
  const editorHistory = createEditorHistory();
  let editorHistoryContext = "";
  let disposed = false;
  let unlistenClose: (() => void) | null = null;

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
    window.setTimeout(() => el.classList.remove("show"), 2800);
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
    const icon = document.getElementById("theme-icon");
    if (icon) icon.textContent = dark ? "☀" : "☾";
    const light = document.getElementById("hljs-light-theme");
    const darkCss = document.getElementById("hljs-dark-theme");
    if (light && darkCss) {
      (light as HTMLLinkElement).disabled = dark;
      (darkCss as HTMLLinkElement).disabled = !dark;
    }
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
  function setView(next: View) {
    if (view === "study") checkpointCurrent();
    view = next;
    closeDialog();
    render();
  }
  function closeDialog() {
    const returnToAboutEntry = dialog?.kind === "about" && view === "settings";
    dialog = null; dialogContext = null; confirm = null;
    if (returnToAboutEntry) pendingFocusSelector = '[data-action="open-about"]';
  }

  function makeImportPreview(state: ImportState): ImportState {
    state.preview = previewImport(vault, state.parsed, state.diagnostics, {
      targetBankUid: state.target === "new" ? null : state.target, linkCandidates: state.link,
    });
    return state;
  }

  async function openImport() {
    try {
      const path = await pickMarkdownFile();
      if (!path) return;
      const text = await readTextFile(path);
      const result = parseBankForVault(text);
      if (result.bank.questions.length === 0) {
        toast("未发现题目；请检查题号、题型标记与答案"); return;
      }
      const state: ImportState = {
        kind: "import", fileName: path.split(/[\\/]/).pop() || "题库.md", parsed: result.bank,
        diagnostics: result.diagnostics, target: "new", link: false, preview: result as unknown as ImportPreview,
      };
      makeImportPreview(state);
      dialog = state; dialogContext = { kind: "import" }; render();
    } catch (err) { toast(`读取导入文件失败：${err instanceof Error ? err.message : String(err)}`); }
  }

  function requestStart(bankUid: string, mode: QuizMode, order: string[], source: "normal" | "review" | "training") {
    const existing = vault.activeDrafts[bankUid];
    const launch = () => {
      startDraft(vault, bankUid, mode, order, Date.now(), source); chooseBank(bankUid); changed(0); view = "study"; closeDialog(); render();
    };
    if (existing) {
      confirm = {
        title: "开始新一轮？", confirmLabel: "保留旧进度到撤销栈并开始", danger: true,
        html: `<p>这个题库已有进行中的草稿。新轮次会保留旧计时、答案与进度到「可撤销上一轮」，随后可用一次撤销按钮切回。</p>`,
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
    dialog = { kind: "training", bankUid: bank.uid, config: { ...DEFAULT_TRAINING, ...stored, tags: (stored?.tags ?? []).filter((t) => tags.includes(t)) } };
    dialogContext = { kind: "training", bankUid: bank.uid }; render();
  }

  function openQuestionForm(bank: StoredBank, q?: StoredQuestion) {
    dialog = {
      kind: "question", uid: q?.uid, id: q?.id ?? String(bank.questions.length + 1), type: q?.type ?? "single",
      stem: q?.stem ?? "", choices: (q?.choices ?? []).map((c) => `${c.letter}. ${c.text}`).join("\n"),
      answer: q?.answer ?? "", explanation: q?.explanation ?? "",
      tags: (q?.meta?.tags ?? []).join(", "), difficulty: q?.meta?.difficulty ? String(q.meta.difficulty) : "",
      chapter: q?.meta?.chapter ?? "",
    };
    dialogContext = { kind: "question", bankUid: bank.uid, uid: q?.uid }; render();
  }

  function openVersions(bank: StoredBank) {
    const versions = [...(vault.versions[bank.uid] ?? [])].reverse();
    const html = versions.length === 0 ? "<p>还没有覆盖或删除前版本。导入替换、删除题库时会自动保留最近 12 份。</p>" :
      versions.map((v) => {
        const originalIndex = (vault.versions[bank.uid] ?? []).indexOf(v);
        return `<div class="list-row"><div><strong>${esc(v.reason)}</strong><small>${esc(stamp(v.savedAt))} · ${v.bank.questions.length} 题</small></div><button class="btn btn-sm" data-action="restore-version" data-index="${originalIndex}">恢复此版本</button></div>`;
      }).join("");
    confirm = {
      title: `版本历史 · ${bank.title}`, confirmLabel: "关闭", html,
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
    try {
      const encoded = await encodeVault(vault);
      const name = `study-questions-backup-${fileStamp()}.json`;
      const path = await pickBackupSavePath(name);
      if (path) await writeTextFile(path, encoded);
      else if (typeof document !== "undefined") {
        const url = URL.createObjectURL(new Blob([encoded], { type: "application/json" }));
        const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
      }
      toast(`完整备份已导出 · ${(encoded.length / 1024).toFixed(1)} KB`);
    } catch (err) { toast(`导出失败：${err instanceof Error ? err.message : String(err)}`); }
  }
  async function importBackup() {
    try {
      const path = await pickBackupFile(); if (!path) return;
      const raw = await readTextFile(path);
      const validated = await validateBackupBeforeRestore(raw);
      if (!validated.value) { toast(validated.error ?? "备份无效，当前数据未改变"); return; }
      const restored = validated.value;
      confirm = {
        title: "恢复完整备份？", confirmLabel: "校验通过 · 替换当前数据", danger: true,
        html: `<p>备份通过 SHA-256 与结构校验：${restored.banks.filter((b) => !b.deletedAt).length} 个题库、${restored.history.length} 条记录、${Object.keys(restored.mastery).length} 条掌握档案。</p><p class="muted">确认后先保存恢复结果；写入失败会保留当前内存数据，原损坏文件在锁定状态下不会被覆盖。</p>`,
        run: async () => {
          const before = cloneVault(vault);
          vault = cloneVault(restored); vault.revision = before.revision + 1; storageBlocked = false;
          const ok = await persistNow();
          if (!ok) {
            vault = before; storageBlocked = false; toast(`恢复写入失败：${saveError}`); closeDialog(); render(); return;
          }
          loadWarning = ""; chooseBank(activeBanks(vault)[0]?.uid ?? null); view = "home"; closeDialog(); applyTheme(); render();
          toast("完整备份已恢复并通过落盘校验");
        },
      };
      render();
    } catch (err) { toast(`恢复失败，当前数据未改变：${err instanceof Error ? err.message : String(err)}`); }
  }
  async function saveMarkdown(text: string, defaultName: string, mime: string, isBackup: boolean) {
    if (isBackup) {
      const path = await pickBackupSavePath(defaultName);
      if (path) { await writeTextFile(path, text); toast("已导出到所选位置"); return; }
    } else {
      const path = await pickSavePath(defaultName);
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
      <div class="nav-brand"><span class="eyebrow">STUDY DESK / 学习台</span><strong>Study Questions</strong></div>
      <div class="nav-links">
        ${navButton("home", "题库", "▦")}${navButton("review", `复习${due ? ` · ${due}` : ""}`, "↻")}${navButton("history", "记录", "◷")}${navButton("settings", "数据与设置", "⚙")}
      </div>
      <button id="save-status" class="save-badge ${storageBlocked ? "error" : saveStatus}" data-action="save-now" title="${attr(storageBlocked ? loadWarning : "点击立即保存")}">${storageBlocked ? "写入已锁定" : "已保存"}</button>
    </nav>`;
  }
  function navButton(target: View, label: string, icon: string): string {
    const active = view === target || (target === "home" && (view === "study" || view === "editor"));
    return `<button class="nav-link${active ? " active" : ""}" type="button" data-action="nav" data-view="${target}"><span aria-hidden="true">${icon}</span>${esc(label)}</button>`;
  }
  function warningHtml(): string {
    if (!loadWarning) return "";
    return `<div class="notice ${storageBlocked ? "danger" : "warning"}" role="alert"><div>${esc(loadWarning)}</div><div class="notice-actions">${storageBlocked ? `<button class="btn btn-sm btn-primary" data-action="import-backup">从有效完整备份恢复</button>` : ""}<button class="btn btn-sm" data-action="dismiss-warning">知道了</button></div></div>`;
  }
  function renderHome(): string {
    const banks = activeBanks(vault);
    const allQuestions = banks.flatMap(activeQuestions);
    const averageMastered = Object.values(vault.mastery).filter((m) => m.state === "mastered").length;
    const completed = vault.history.length;
    const totalStudy = vault.history.reduce((sum, h) => sum + h.studyMs, 0);
    let html = `${warningHtml()}<section class="hero-panel">
      <div><span class="eyebrow">YOUR PERSONAL QUESTION LIBRARY</span><h1>把不会的，<em>练成会的。</em></h1><p>本地优先的个人题库工作台。保留每次作答的现场，把错题送回恰好的时间。</p><div class="hero-actions"><button class="btn btn-primary" data-action="import-markdown">＋ 导入 Markdown 题库</button><button class="btn" data-action="export-backup">导出完整备份</button></div></div>
      <div class="hero-stats"><div><strong>${banks.length}</strong><span>题库</span></div><div><strong>${allQuestions.length}</strong><span>有效题目</span></div><div><strong>${dueAllCount()}</strong><span>今日到期</span></div><div><strong>${completed}</strong><span>已交卷</span></div><small>累计专注 ${formatDuration(totalStudy)} · 已掌握 ${averageMastered} 题</small></div>
    </section>`;
    html += `<div class="section-heading"><div><span class="eyebrow">LIBRARY</span><h2>我的题库</h2></div><span class="muted">${banks.length} 个有效题库</span></div>`;
    if (banks.length === 0) {
      html += `<section class="empty-panel"><div class="empty-mark">AQ</div><h3>从第一套题开始</h3><p>导入 Markdown 题库。支持选择题、判断题、填空、代码填空与需要自评的编程题。</p><div class="empty-actions"><button class="btn btn-primary" data-action="import-markdown">导入我的题库</button><button class="btn" data-action="import-backup">恢复完整备份</button></div><details class="syntax-help"><summary>查看题库格式</summary><pre># 数据结构基础\n\n## Q1 [single] 栈的特点是什么？ {#stack tags=线性结构 difficulty=2}\nA. 先进先出\nB. 后进先出\n**答案：** B\n**解析：** 栈顶删除与插入。</pre></details></section>`;
    }
    html += `<div class="bank-grid">${banks.map(bankCard).join("")}</div>`;
    const trashed = vault.banks.filter((b) => b.deletedAt !== undefined);
    if (trashed.length) {
      html += `<details class="trash-section"><summary>回收站 · ${trashed.length} 个暂存题库</summary>${trashed.map((b) => `<div class="list-row"><div><strong>${esc(b.title)}</strong><small>${activeQuestions(b).length} 题 · 删除于 ${esc(stamp(b.deletedAt!))}</small></div><button class="btn btn-sm" data-action="restore-bank" data-bank="${attr(b.uid)}">恢复题库</button></div>`).join("")}</details>`;
    }
    return html;
  }
  function bankCard(bank: StoredBank): string {
    const qs = activeQuestions(bank);
    const mastered = qs.filter((q) => vault.mastery[q.uid]?.state === "mastered").length;
    const wrong = qs.filter((q) => vault.mastery[q.uid]?.state === "review").length;
    const starred = qs.filter((q) => vault.stars[q.uid]).length;
    const draft = vault.activeDrafts[bank.uid];
    const due = dueForBank(bank).length;
    const pct = qs.length ? Math.round((mastered / qs.length) * 100) : 0;
    const selectedMode = vault.preferences.savedQuizMode as QuizMode;
    const modePicker = `<div class="quiz-mode-picker" role="group" aria-label="${draft ? "新一轮答题模式" : "答题模式"}"><span class="quiz-mode-label" aria-hidden="true">${draft ? "新一轮模式" : "答题模式"}</span><div class="quiz-mode-options">${(["instant", "batch"] as QuizMode[]).map((mode) => `<button class="quiz-mode-option${selectedMode === mode ? " active" : ""}" type="button" data-action="set-quiz-mode" data-mode="${mode}" aria-pressed="${selectedMode === mode}">${MODE_CN[mode]}</button>`).join("")}</div></div>`;
    return `<article class="bank-card">
      <div class="bank-card-top"><span class="bank-index">${esc((bank.metadata?.version ? `v${bank.metadata.version}` : "LIBRARY"))}</span><div class="card-menu"><button class="icon-btn" type="button" data-action="versions-bank" data-bank="${attr(bank.uid)}" title="版本历史" aria-label="版本历史">◷</button><button class="icon-btn" type="button" data-action="delete-bank" data-bank="${attr(bank.uid)}" title="移入回收站" aria-label="移入回收站">⌫</button></div></div>
      <h3>${esc(bank.title)}</h3>${bank.metadata?.description ? `<p class="bank-desc">${esc(bank.metadata.description)}</p>` : ""}
      <div class="meta-tags">${(bank.metadata?.tags ?? []).map((t) => `<span>#${esc(t)}</span>`).join("")}</div>
      <div class="skill-bar" aria-label="掌握进度 ${pct}%"><i style="width:${pct}%"></i></div>
      <div class="bank-numbers"><span><strong>${qs.length}</strong> 题</span><span><strong>${mastered}</strong> 已掌握</span><span><strong>${wrong}</strong> 待巩固</span><span><strong>${starred}</strong> 收藏</span></div>
      ${draft ? `<button class="resume-strip" data-action="resume-bank" data-bank="${attr(bank.uid)}"><span>● ${draft.paused ? "已暂停" : "进行中的草稿"} · ${MODE_CN[draft.mode]} · ${draft.currentIndex + 1}/${orderForDraft(vault, draft).length}</span><b>进入本轮 →</b></button>` : ""}
      <div class="bank-actions"><button class="btn btn-primary" data-action="start-bank" data-bank="${attr(bank.uid)}">${draft ? "重新开始" : "开始刷题"}</button><button class="btn" data-action="training-bank" data-bank="${attr(bank.uid)}">专项训练</button>${due ? `<button class="btn" data-action="review-bank" data-bank="${attr(bank.uid)}">复习 ${due}</button>` : ""}${modePicker}</div>
      <div class="bank-links"><button data-action="edit-bank" data-bank="${attr(bank.uid)}">编辑题库</button><button data-action="export-bank" data-bank="${attr(bank.uid)}">导出 Markdown</button><button data-action="versions-bank" data-bank="${attr(bank.uid)}">历史 ${vault.versions[bank.uid]?.length ?? 0}</button></div>
    </article>`;
  }

  function studyNavigatorHtml(questions: StoredQuestion[], draft: { currentIndex: number; answers: Vault["activeDrafts"][string]["answers"]; paused: boolean }): string {
    const total = questions.length;
    const start = total > NAV_WINDOW ? Math.max(0, Math.min(draft.currentIndex - Math.floor(NAV_WINDOW / 2), total - NAV_WINDOW)) : 0;
    const end = Math.min(total, start + NAV_WINDOW);
    const locked = draft.paused ? " disabled" : "";
    let html = start > 0 ? `<button class="nav-group" type="button" data-action="jump-question" data-index="${start - 1}" aria-label="前一小题组，第 ${start} 题"${locked}>‹ 前一组</button>` : "";
    for (let i = start; i < end; i += 1) {
      const item = questions[i]; const a = draft.answers[item.uid];
      const cell = studyNavigatorCell(i, i === draft.currentIndex, item, a);
      html += `<button class="q-dot ${cell.className}" type="button" data-action="jump-question" data-index="${i}" data-status="${cell.status}" aria-label="${cell.label}"${i === draft.currentIndex ? ' aria-current="step"' : ""}${locked}><span>${String(i + 1).padStart(2, "0")}</span><i aria-hidden="true">${cell.icon}</i></button>`;
    }
    if (end < total) html += `<button class="nav-group" type="button" data-action="jump-question" data-index="${end}" aria-label="下一小题组，第 ${end + 1} 题"${locked}>后一组 ›</button>`;
    return html;
  }
  function studyMainHtml(draft: NonNullable<ReturnType<typeof currentDraft>>, questions: StoredQuestion[], q: StoredQuestion, ans: AnswerState, revealed: boolean, paused: boolean): string {
    return `<div class="study-toolbar"><span>第 <b>${draft.currentIndex + 1}</b> / ${questions.length} 题</span><span class="muted">${draft.mode === "instant" ? "作答后立即揭示并记录" : "先完成整套，交卷后统一揭示与统计"}</span>${paused ? `<span class="pill warning">草稿已暂停 · 答案已保留</span>` : ""}</div>
      <div class="study-card-slot">${studyCardHtml(draft, q, ans, revealed)}</div>
      <div class="study-footer"><button class="btn" data-action="prev-question" ${paused || draft.currentIndex === 0 ? "disabled" : ""}>← 上一题</button><div><button class="btn btn-primary" data-action="next-question" ${paused || draft.currentIndex >= questions.length - 1 ? "disabled" : ""}>下一题 →</button></div></div>
      <p class="study-shortcuts muted" aria-label="键盘快捷操作">${paused ? "已暂停 · 计时、作答与切题均已冻结。点击「继续计时并作答」后恢复。" : "<kbd>A–Z</kbd>/<kbd>1–9</kbd> 选择 · <kbd>←</kbd>/<kbd>→</kbd> 切题 · <kbd>Ctrl+Enter</kbd> 确认并进入下一题 · <kbd>Shift</kbd>+<kbd>F</kbd> 收藏"}</p>`;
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
    return `${renderQuestionCard(q, ans.value, revealed, { mode: draft.mode, starred: !!vault.stars[q.uid], uid: q.uid, number: draft.currentIndex + 1, selfAssessment: ans.selfAssessment })}
      <div class="study-submit"><span class="muted">${q.type === "programming" ? "自评会影响编程题的复习安排，不影响客观题得分。" : draft.mode === "batch" && !revealed ? "本题会保留到交卷后统一批改。" : ""}</span><div>${draft.mode === "batch" && !revealed && q.type !== "programming" ? `<button class="btn" data-action="reveal-answer">先看答案与解析</button>` : ""}</div></div>`;
  }
  /** 导航窗口覆盖当前题时只改变化的状态位；跨窗口才重建那 60 个按钮。 */
  function syncStudyNavigator(nav: HTMLElement, questions: StoredQuestion[], draft: NonNullable<ReturnType<typeof currentDraft>>): boolean {
    const first = nav.querySelector<HTMLButtonElement>(".q-dot");
    if (!first) return false;
    const firstIndex = Number(first.dataset.index); const last = [...nav.querySelectorAll<HTMLButtonElement>(".q-dot")].at(-1);
    const lastIndex = last ? Number(last.dataset.index) : firstIndex;
    if (!Number.isFinite(firstIndex) || draft.currentIndex < firstIndex || draft.currentIndex > lastIndex) return false;
    for (const button of nav.querySelectorAll<HTMLButtonElement>(".q-dot")) {
      const i = Number(button.dataset.index); const item = questions[i]; const a = draft.answers[item.uid];
      const isCurrent = i === draft.currentIndex;
      const cell = studyNavigatorCell(i, isCurrent, item, a);
      button.className = `q-dot ${cell.className}`;
      if (button.dataset.status !== cell.status) button.dataset.status = cell.status;
      if (isCurrent) button.setAttribute("aria-current", "step"); else button.removeAttribute("aria-current");
      if (button.getAttribute("aria-label") !== cell.label) button.setAttribute("aria-label", cell.label);
      const icon = button.querySelector("i");
      if (icon && icon.textContent !== cell.icon) icon.textContent = cell.icon;
    }
    return true;
  }
  function renderStudy(): string {
    const bankUid = selectedBankUid; const bank = pickBank(bankUid); const draft = currentDraft();
    if (!bank || !draft) return `<section class="empty-panel"><h3>没有可继续的答题草稿</h3><p>从题库开始一轮练习，进度会自动保留。</p><button class="btn btn-primary" data-action="nav" data-view="home">回到题库</button></section>`;
    const questions = orderForDraft(vault, draft);
    if (!questions.length) return `<section class="empty-panel"><h3>这轮草稿中的题目已不在题库</h3><p>题库可能被覆盖或删除，可结束并查看记录，或恢复上一轮。</p><button class="btn btn-primary" data-action="finish-open">结束本轮</button></section>`;
    if (draft.currentIndex < 0) draft.currentIndex = 0;
    if (draft.currentIndex >= questions.length) draft.currentIndex = questions.length - 1;
    const q = questions[draft.currentIndex];
    const ans = draft.answers[q.uid] ?? createEmptyAnswer(0);
    const now = Date.now(); const paused = draft.paused;
    const answeredCount = questions.filter((item) => draft.answers[item.uid]?.value.trim()).length;
    const revealed = ans.revealed || ans.referenceViewed;
    return `<section class="study-shell">
      <aside class="study-side"><div class="side-top"><button class="text-back" data-action="nav" data-view="home">← 全部题库</button><span class="eyebrow">${esc(SOURCE_CN[draft.source])} / ${esc(MODE_CN[draft.mode])}</span><h2>${esc(bank.title)}</h2></div>
        <div class="timer-block"><div class="timer-label"><span>${paused ? "已暂停计时" : "本轮用时"}</span><span class="timer-dot${paused ? "" : " live"}"></span></div><strong id="study-timer">${formatDuration(elapsedMs(draft, now))}</strong><small>有效学习 <span id="study-study-timer">${formatDuration(studyMs(draft, now, foreground()))}</span> · 后台与 5 分钟空闲不计入</small></div>
        <div class="side-progress"><div><span>进度</span><b>${answeredCount} / ${questions.length} 已作答</b></div><div class="skill-bar"><i style="width:${questions.length ? answeredCount / questions.length * 100 : 0}%"></i></div></div>
        <div class="q-navigator">${studyNavigatorHtml(questions, draft)}</div>
        <div class="side-actions"><button class="btn" data-action="toggle-pause">${paused ? "▶ 继续计时" : "Ⅱ 暂停"}</button><button class="btn btn-primary" data-action="finish-open">交卷 / 结束</button></div>
        ${vault.undoDrafts[bank.uid] ? `<button class="text-back" data-action="restore-undo" data-bank="${attr(bank.uid)}">↶ 恢复上一轮草稿</button>` : ""}
      </aside>
      <div class="study-main">${studyMainHtml(draft, questions, q, ans, revealed, paused)}</div></section>`;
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
    const progress = root.querySelector<HTMLElement>(".side-progress");
    if (!main || !slot || !nav || !progress) { render(); return; }
    const questions = orderForDraft(vault, draft);
    if (!questions.length) { render(); return; }
    if (draft.currentIndex < 0) draft.currentIndex = 0;
    if (draft.currentIndex >= questions.length) draft.currentIndex = questions.length - 1;
    const q = questions[draft.currentIndex];
    const ans = draft.answers[q.uid] ?? createEmptyAnswer(0);
    const revealed = ans.revealed || ans.referenceViewed;
    slot.innerHTML = studyCardHtml(draft, q, ans, revealed);
    highlightCode(slot);
    const position = main.querySelector<HTMLElement>(".study-toolbar b"); if (position) position.textContent = String(draft.currentIndex + 1);
    const prev = main.querySelector<HTMLButtonElement>('[data-action="prev-question"]'); if (prev) prev.disabled = draft.currentIndex === 0;
    const next = main.querySelector<HTMLButtonElement>('[data-action="next-question"]'); if (next) next.disabled = draft.currentIndex >= questions.length - 1;
    if (!syncStudyNavigator(nav, questions, draft)) nav.innerHTML = studyNavigatorHtml(questions, draft);
    const answeredCount = questions.filter((item) => draft.answers[item.uid]?.value.trim()).length;
    const progressText = progress.querySelector("b"); if (progressText) progressText.textContent = `${answeredCount} / ${questions.length} 已作答`;
    const progressBar = progress.querySelector<HTMLElement>(".skill-bar i"); if (progressBar) progressBar.style.width = `${questions.length ? answeredCount / questions.length * 100 : 0}%`;
    mountEditorDecorations();
    let target: HTMLElement | null = null;
    if (focus === "stem") target = slot.querySelector<HTMLElement>(".question-stem");
    else if (focus === "feedback") target = slot.querySelector<HTMLElement>(".answer-label, .ref-solution");
    else if (focus === "option") target = slot.querySelector<HTMLElement>(`[data-action="select-option"][data-letter="${CSS.escape(letter)}"]`) ?? slot.querySelector<HTMLElement>(".answer-label, .ref-solution");
    else if (focus === "assessment") target = slot.querySelector<HTMLElement>('.self-assessment button[aria-pressed="true"]') ?? slot.querySelector<HTMLElement>(".ref-solution");
    target?.focus();
  }

  function renderReview(): string {
    const now = Date.now(); const bankMap = new Map(activeBanks(vault).map((b) => [b.uid, b]));
    const all = dueRecords(Object.values(vault.mastery), now).filter((m) => {
      const b = bankMap.get(m.bankUid); return b && activeQuestions(b).some((q) => q.uid === m.questionUid);
    });
    const pageSize = vault.preferences.reviewPageSize || 8;
    const pages = Math.max(1, Math.ceil(all.length / pageSize)); if (reviewPage >= pages) reviewPage = pages - 1;
    const pageRows = all.slice(reviewPage * pageSize, (reviewPage + 1) * pageSize);
    const byBank = new Map<string, number>(); for (const row of all) byBank.set(row.bankUid, (byBank.get(row.bankUid) ?? 0) + 1);
    let html = `<section class="page-heading"><div><span class="eyebrow">SPACED REVIEW / 1 · 3 · 7 · 14</span><h1>今天，该回头看一眼。</h1><p>错题次日重启，连续答对按 1、3、7、14 天拉开间隔；编程题以你的诚实自评为准，可随时调整。</p></div><div class="big-count"><strong>${all.length}</strong><span>道今日到期</span></div></section>`;
    if (all.length) {
      html += `<div class="review-launches">${[...byBank].map(([uid, n]) => `<button class="btn btn-primary" data-action="review-bank" data-bank="${attr(uid)}">复习《${esc(bankMap.get(uid)?.title ?? "")}》 · ${n} 题</button>`).join("")}</div>`;
    }
    if (!all.length) html += `<section class="empty-panel"><div class="empty-mark">✓</div><h3>今日到期队列已清空</h3><p>在练习中使用即时反馈交卷，或为题目记录编程自评，系统会据此安排下一次复习。</p><button class="btn" data-action="nav" data-view="home">去刷题</button></section>`;
    html += `<div class="review-list">${pageRows.map((m) => {
      const b = bankMap.get(m.bankUid)!; const q = activeQuestions(b).find((x) => x.uid === m.questionUid)!;
      return `<article class="review-row"><div class="review-meta"><span class="pill">${esc(b.title)}</span><span class="pill ${m.state === "mastered" ? "success" : "warning"}">${m.state === "mastered" ? "已掌握" : "待复习"}</span><span>下次 ${esc(m.nextReviewDate)}</span><span>累计答错 ${m.wrongCount}</span><button class="icon-btn${vault.stars[q.uid] ? " starred" : ""}" data-action="toggle-star" data-uid="${attr(q.uid)}" title="收藏" aria-label="${vault.stars[q.uid] ? "取消收藏" : "收藏"}">${vault.stars[q.uid] ? "★" : "☆"}</button></div>
        <div class="review-stem">${esc(q.stem.slice(0, 180))}${q.stem.length > 180 ? "…" : ""}</div>
        <details><summary>查看题目与掌握备注</summary><div class="review-detail">${renderQuestionCard(q, "", true, { mode: "batch", starred: !!vault.stars[q.uid], uid: q.uid })}<div class="review-fields"><label>错因<select data-review-field="errorCause" data-uid="${attr(q.uid)}"><option value="">未标注</option>${ERROR_CAUSES.filter(Boolean).map((c) => `<option value="${attr(c)}"${m.errorCause === c ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></label><label>复盘备注<textarea rows="3" data-review-field="notes" data-uid="${attr(q.uid)}" placeholder="写下容易混淆的条件、下次提醒…">${esc(m.notes)}</textarea></label><button class="btn btn-sm" data-action="start-one-review" data-bank="${attr(b.uid)}" data-uid="${attr(q.uid)}">单题再练</button></div></div></details>
      </article>`;
    }).join("")}</div>`;
    if (pages > 1) html += `<div class="pager"><button class="btn btn-sm" data-action="review-page" data-page="${reviewPage - 1}" ${reviewPage === 0 ? "disabled" : ""}>上一页</button><span>第 ${reviewPage + 1} / ${pages} 页</span><button class="btn btn-sm" data-action="review-page" data-page="${reviewPage + 1}" ${reviewPage >= pages - 1 ? "disabled" : ""}>下一页</button></div>`;
    return html;
  }

  function renderHistory(): string {
    const records = [...vault.history].sort((a, b) => b.finishedAt - a.finishedAt);
    const pageSize = 10; const pages = Math.max(1, Math.ceil(records.length / pageSize)); if (historyPage >= pages) historyPage = pages - 1;
    const rows = records.slice(historyPage * pageSize, (historyPage + 1) * pageSize);
    return `<section class="page-heading"><div><span class="eyebrow">PRACTICE LOG</span><h1>每一次交卷，都有迹可循。</h1><p>完成快照冻结当时的题干、答案与自评；后续修改或删除题库不改变历史。</p></div><div class="big-count"><strong>${records.length}</strong><span>份学习记录</span></div></section>
      ${records.length === 0 ? `<section class="empty-panel"><h3>还没有完成记录</h3><p>完成一次练习并交卷，结果与逐题回顾会保存在这里。</p><button class="btn btn-primary" data-action="nav" data-view="home">选择题库</button></section>` :
      `<div class="history-list">${rows.map((r) => `<button class="history-row" data-action="open-record" data-record="${attr(r.id)}"><div><span class="pill">${esc(SOURCE_CN[r.source])}</span><span class="pill">${r.reason === "ended" ? "主动结束" : "完成交卷"}</span><h3>${esc(r.bankTitle)}</h3><small>${esc(stamp(r.finishedAt))} · ${esc(MODE_CN[r.mode])}</small></div><div class="history-score">${r.objectiveAnswered ? `<strong>${r.objectiveCorrect} / ${r.objectiveAnswered}</strong><span>客观题答对 / 已答</span>` : `<strong>${r.programmingTotal}</strong><span>编程自评题</span>`}<small>专注 ${formatDuration(r.studyMs)}</small></div><span class="row-arrow">→</span></button>`).join("")}</div>`}
      ${pages > 1 ? `<div class="pager"><button class="btn btn-sm" data-action="history-page" data-page="${historyPage - 1}" ${historyPage === 0 ? "disabled" : ""}>上一页</button><span>第 ${historyPage + 1} / ${pages} 页</span><button class="btn btn-sm" data-action="history-page" data-page="${historyPage + 1}" ${historyPage >= pages - 1 ? "disabled" : ""}>下一页</button></div>` : ""}`;
  }

  function renderResult(): string {
    const r = vault.history.find((x) => x.id === lastRecordId) ?? vault.history[vault.history.length - 1];
    if (!r) return `<section class="empty-panel"><h3>记录已不存在</h3><button class="btn" data-action="nav" data-view="history">返回记录</button></section>`;
    lastRecordId = r.id;
    if (lastRenderedRecordId !== r.id) { lastRenderedRecordId = r.id; resultPage = 0; expandedResults.clear(); }
    const total = r.answers.length;
    const visible = Math.min(total, (resultPage + 1) * RESULT_PAGE_SIZE);
    const allVisibleExpanded = total > 0 && r.answers.slice(0, visible).every((row) => expandedResults.has(row.questionUid));
    const answeredRatio = r.objectiveAnswered ? Math.round((r.objectiveCorrect / r.objectiveAnswered) * 100) : null;
    let html = `<section class="result-hero"><div><span class="eyebrow">SESSION REPORT · ${esc(stamp(r.finishedAt))}</span><h1 tabindex="-1">${r.reason === "ended" ? "这一轮，先停在这里。" : "这一轮，已完成。"}</h1><p>${esc(r.bankTitle)} · ${esc(MODE_CN[r.mode])} · ${esc(SOURCE_CN[r.source])}</p><div class="hero-actions"><button class="btn btn-primary" data-action="nav" data-view="home">继续学习</button><button class="btn" data-action="open-record" data-record="${attr(r.id)}">留在本次回顾</button>${vault.undoDrafts[r.bankUid] ? `<button class="btn" data-action="restore-undo" data-bank="${attr(r.bankUid)}">↶ 恢复上一轮草稿</button>` : ""}</div></div><div class="result-score">${answeredRatio === null ? "<strong>—</strong>" : `<strong>${answeredRatio}<small>%</small></strong><span>已答客观题正确率</span>`}</div></section>`;
    html += `<div class="metric-grid"><div><span>客观题</span><strong>${r.objectiveCorrect}<small> / ${r.objectiveAnswered}</small></strong><small>答对 / 已答 · 共 ${r.objectiveTotal} 题</small></div><div><span>未作答</span><strong>${r.objectiveTotal - r.objectiveAnswered}</strong><small>客观题未作答，不计错、不更新掌握</small></div><div><span>编程自评</span><strong>${r.programmingMastered}<small> 掌握 · ${r.programmingReview} 待复习</small></strong><small>未自评 ${r.programmingPending} 题</small></div><div><span>用时</span><strong>${formatDuration(r.elapsedMs)}</strong><small>有效学习 ${formatDuration(r.studyMs)}</small></div></div>`;
    html += `<div class="result-actions"><button class="btn" data-action="export-review" data-bank="${attr(r.bankUid)}" data-record="${attr(r.id)}" data-selection="record-wrong">导出本次错题</button><button class="btn" data-action="retry-record-bank" data-bank="${attr(r.bankUid)}">题库还在？再练一轮</button></div>
      <div class="result-toolbar"><div><strong>逐题回顾</strong><span>已显示 ${visible} / ${total} 题 · 先看摘要，按需展开题干、你的作答与解析</span></div>${total > RESULT_PAGE_SIZE ? `<button class="btn btn-sm" data-action="toggle-all-results">${allVisibleExpanded ? "收起已显示答案" : "展开已显示答案"}</button>` : ""}</div>
      <div class="review-list result-answers">`;
    for (let index = 0; index < visible; index += 1) {
      const row = r.answers[index];
      const bodyId = `result-answer-body-${index}`;
      const expanded = expandedResults.has(row.questionUid);
      const kind = row.type === "programming" ? (row.selfAssessment === "mastered" ? "已掌握" : row.selfAssessment === "review" ? "待复习" : "未自评") : row.correct ? "正确" : "错误";
      const preview = row.stem.replace(/\s+/g, " ").trim();
      html += `<article class="result-answer ${row.correct === false ? "is-wrong" : ""}${expanded ? " is-expanded" : ""}" data-result-index="${index}">
        <button class="result-answer-toggle" type="button" data-action="toggle-result-answer" data-uid="${attr(row.questionUid)}" data-index="${index}" aria-expanded="${expanded}" aria-controls="${bodyId}">
          <span class="result-answer-index">${String(index + 1).padStart(2, "0")}</span>
          <span class="result-answer-summary"><strong>Q${esc(row.number)} · ${esc(TYPE_CN[row.type] || row.type)}</strong><span>${esc(preview.length > 76 ? `${preview.slice(0, 76)}…` : preview)}</span></span>
          <span class="pill ${row.correct ? "success" : row.correct === false ? "warning" : ""}">${kind}</span>
          <span class="result-answer-chevron" aria-hidden="true">${expanded ? "收起 ↑" : "展开 ↓"}</span>
        </button>`;
      if (expanded) {
        const pseudo: Question = {
          id: row.number, type: row.type, stem: row.stem, choices: row.choices, answer: row.correctAnswer, explanation: row.explanation,
        };
        html += `<div class="result-answer-body" id="${bodyId}">${renderQuestionCard(pseudo, row.userAnswer, true, { mode: "instant", starred: !!vault.stars[row.questionUid], uid: row.questionUid, selfAssessment: row.selfAssessment })}</div>`;
      }
      html += "</article>";
    }
    html += "</div>";
    if (total > RESULT_PAGE_SIZE) html += `<div class="pager result-pager"><button class="btn btn-sm" type="button" data-action="result-page" data-page="${resultPage - 1}" ${resultPage === 0 ? "disabled" : ""}>← 上一页</button><span>第 ${resultPage + 1} / ${Math.ceil(total / RESULT_PAGE_SIZE)} 页 · ${visible} / ${total} 题</span><button class="btn btn-sm" type="button" data-action="result-page" data-page="${resultPage + 1}" ${visible >= total ? "disabled" : ""}>继续查看 →</button></div>`;
    return html;
  }

  function renderSettings(): string {
    const ed = vault.preferences.editor ?? DEFAULT_EDITOR_SETTINGS;
    const dataSize = JSON.stringify(vault).length;
    return `${warningHtml()}<section class="page-heading"><div><span class="eyebrow">LOCAL-FIRST DATA</span><h1>你的数据，握在自己手里。</h1><p>题库、掌握档案、草稿、历史与设置组成一个带版本号的完整快照。保存经 SHA-256 完整性校验，失败会明确提示。</p></div></section>
      <div class="settings-grid"><section class="settings-card"><span class="eyebrow">SNAPSHOT</span><h2>完整备份与恢复</h2><p>导出包含所有题库、草稿和历史的一份 JSON。恢复会先验证校验和与结构，再替换并落盘；任何解析或写入失败都保留当前数据。</p><dl class="facts"><div><dt>结构版本</dt><dd>vault v${vault.schemaVersion}</dd></div><div><dt>修订号</dt><dd>#${vault.revision}</dd></div><div><dt>快照体量</dt><dd>${(dataSize / 1024).toFixed(1)} KB</dd></div><div><dt>当前状态</dt><dd>${storageBlocked ? "原快照损坏 · 写入锁定" : saveStatus === "saved" ? "已保存" : saveStatus === "error" ? esc(saveError) : "保存中 / 待保存"}</dd></div></dl><div class="card-actions"><button class="btn btn-primary" data-action="export-backup">导出完整备份</button><button class="btn" data-action="import-backup">从完整备份恢复</button><button class="btn" data-action="save-now">立即保存</button></div></section>
      <section class="settings-card"><span class="eyebrow">APPEARANCE</span><h2>阅读与输入</h2><div class="form-grid two"><label>界面主题<select data-setting="theme"><option value="light"${vault.preferences.theme === "light" ? " selected" : ""}>浅色 · 纸面</option><option value="dark"${vault.preferences.theme === "dark" ? " selected" : ""}>深色 · 夜读</option></select></label><label>每天复习列表条数<input type="number" min="1" max="50" data-setting="reviewPageSize" value="${vault.preferences.reviewPageSize}"></label><label>编辑器字号（11–28）<input type="number" min="11" max="28" data-setting="editor.fontSize" value="${ed.fontSize}"></label><label>Tab 宽度<select data-setting="editor.tabSize">${[2, 4, 8].map((size) => `<option value="${size}"${ed.tabSize === size ? " selected" : ""}>${size} 个空格</option>`).join("")}</select></label></div><div class="toggle-grid">${checkSetting("editor.lineNumbers", "行号", ed.lineNumbers)}${checkSetting("editor.autoIndent", "自动缩进", ed.autoIndent)}${checkSetting("editor.bracketPairs", "括号配对", ed.bracketPairs)}${checkSetting("editor.currentLine", "当前行提示", ed.currentLine)}${checkSetting("editor.wordWrap", "自动换行", ed.wordWrap)}</div><p class="muted editor-settings-help">作答时 Tab 缩进、Shift+Tab 取消缩进，Ctrl+Z 撤销、Ctrl+Y 重做；自动换行开启后，行号与当前行提示跟随软换行。</p></section>
      <section class="settings-card wide"><span class="eyebrow">SCHEDULE</span><h2>复习节奏</h2><p>客观题第一次答错后次日复习；答对时按已连续答对次数安排 1 / 3 / 7 / 14 天间隔，连续答对四次进入「已掌握」并每 14 天回访。编程题提交后显示参考解答，由你标记待复习或已掌握；调整自评会立即更新档案。</p><div class="schedule-track">${[1, 3, 7, 14].map((d, i) => `<div><b>${d}</b><span>DAY · 连续答对 ${i + 1} 次</span></div>`).join("")}</div></section>
      <section class="settings-card wide settings-about-entry" aria-labelledby="settings-about-title"><div class="about-entry-copy"><span class="eyebrow">ABOUT</span><h2 id="settings-about-title">关于本项目</h2><p>查看在线刷题的简要介绍、当前版本与 GitHub 仓库地址。</p></div><div class="about-entry-actions"><span class="about-entry-version">当前版本 <b>v${esc(ABOUT.version)}</b></span><button class="btn" type="button" data-action="open-about">关于 <span aria-hidden="true">↗</span></button></div></section></div>`;
  }
  function renderAbout(): string {
    const highlights = ABOUT.highlights.map((item, index) => `<li><span class="about-highlight-index">${String(index + 1).padStart(2, "0")} / HIGHLIGHTS</span><strong>${esc(item.title)}</strong><p>${esc(item.text)}</p></li>`).join("");
    return `<div class="modal-backdrop"><section class="modal-card about-card" role="dialog" aria-modal="true" aria-labelledby="about-title" tabindex="-1">
      <button class="modal-x" type="button" data-action="close-dialog" aria-label="关闭关于">×</button>
      <header class="about-hero"><div class="about-seal" aria-hidden="true"><span>AQ</span><i>STUDY DESK</i></div><div><span class="eyebrow">ABOUT · STUDY QUESTIONS</span><h2 id="about-title">${esc(ABOUT.title)}</h2><p class="about-subtitle">把题库变成自己的学习节奏。</p></div></header>
      <div class="about-body">
        <p class="about-intro">${esc(ABOUT.intro)}</p>
        <ul class="about-highlights" aria-label="项目亮点">${highlights}</ul>
        <dl class="about-meta">
          <div><dt>当前版本 · VERSION</dt><dd><span class="about-version" id="about-version">v${esc(ABOUT.version)}</span></dd></div>
          <div class="about-repo"><dt>项目地址 · GITHUB</dt><dd><a id="about-repository-link" href="${attr(ABOUT.repositoryUrl)}" target="_blank" rel="noopener noreferrer">${esc(ABOUT.repositoryUrl)}<span aria-hidden="true"> ↗</span></a></dd></div>
        </dl>
        <div class="about-actions"><a class="btn btn-primary" href="${attr(ABOUT.repositoryUrl)}" target="_blank" rel="noopener noreferrer">前往 GitHub <span aria-hidden="true">↗</span></a><button class="btn" type="button" data-action="copy-repository-url">复制仓库地址</button><button class="btn about-close-btn" type="button" data-action="close-dialog">关闭</button></div>
      </div>
    </section></div>`;
  }
  function checkSetting(path: string, label: string, checked: boolean): string {
    return `<label class="check-label"><input type="checkbox" data-setting="${path}"${checked ? " checked" : ""}><span>${esc(label)}</span></label>`;
  }

  function renderEditor(): string {
    const bank = pickBank(selectedBankUid);
    if (!bank) return renderHome();
    const qs = activeQuestions(bank);
    const meta = bank.metadata ?? {};
    const serialized = serializeBank({ title: bank.title, metadata: bank.metadata, questions: qs });
    return `<section class="page-heading editor-heading"><div><span class="eyebrow">STRUCTURED EDITOR · ${qs.length} QUESTIONS</span><h1>${esc(bank.title)}</h1><p>修改元数据与单题结构；每次保存重建内容指纹，草稿按稳定题号继续关联。</p></div><div><button class="btn" data-action="nav" data-view="home">完成编辑</button><button class="btn btn-primary" data-action="add-question">＋ 新增题目</button></div></section>
      <section class="settings-card wide editor-meta"><h2>题库资料</h2><div class="form-grid four"><label>标题<input data-bank-field="title" value="${attr(bank.title)}" maxlength="160"></label><label>来源<input data-bank-field="source" value="${attr(meta.source ?? "")}" placeholder="例如：408 真题 / 课程讲义"></label><label>版本<input data-bank-field="version" value="${attr(meta.version ?? "")}" placeholder="1.0"></label><label>标签<input data-bank-field="tags" value="${attr((meta.tags ?? []).join(", "))}" placeholder="用逗号分隔"></label></div><label class="full-label">描述<textarea data-bank-field="description" rows="2" placeholder="这套题的范围、目标…">${esc(meta.description ?? "")}</textarea></label></section>
      <section class="editor-questions"><div class="section-heading"><h2>题目结构</h2><button class="btn btn-sm" data-action="toggle-source">${editorPreview ? "隐藏 Markdown 预览" : "查看 Markdown 预览"}</button></div>
        ${editorPreview ? `<pre class="source-preview">${esc(serialized)}</pre>` : ""}
        ${qs.map((q, i) => `<article class="editor-q"><span class="editor-num">${String(i + 1).padStart(2, "0")}</span><div><div class="editor-q-meta"><span class="question-type-tag ${attr(q.type)}">Q${esc(q.id)} · ${esc(TYPE_CN[q.type] || q.type)}</span>${q.meta?.difficulty ? `<span class="pill">难度 ${q.meta.difficulty}</span>` : ""}${q.meta?.chapter ? `<span class="pill">${esc(q.meta.chapter)}</span>` : ""}${(q.meta?.tags ?? []).map((t) => `<span class="pill">#${esc(t)}</span>`).join("")}</div><p>${esc(q.stem.replace(/\s+/g, " ").slice(0, 160))}${q.stem.length > 160 ? "…" : ""}</p></div><div class="editor-q-actions"><button class="btn btn-sm" data-action="move-question" data-uid="${attr(q.uid)}" data-dir="-1" ${i === 0 ? "disabled" : ""} aria-label="上移">↑</button><button class="btn btn-sm" data-action="move-question" data-uid="${attr(q.uid)}" data-dir="1" ${i === qs.length - 1 ? "disabled" : ""} aria-label="下移">↓</button><button class="btn btn-sm" data-action="edit-question" data-uid="${attr(q.uid)}">编辑</button><button class="btn btn-sm btn-danger" data-action="delete-question" data-uid="${attr(q.uid)}">删除</button></div></article>`).join("")}</section>`;
  }

  function renderImport(state: ImportState): string {
    const c = state.preview.changes; const target = pickBank(state.target);
    const list = (label: string, arr: string[], cls = "") => arr.length ? `<span class="change-chip ${cls}">${label} ${arr.length}<small>${esc(arr.slice(0, 12).join("、"))}${arr.length > 12 ? "…" : ""}</small></span>` : "";
    const diags = state.diagnostics.length ? `<details class="diagnostics"><summary>解析诊断 · ${state.diagnostics.length} 条</summary>${state.diagnostics.map((d) => `<div class="diag ${d.severity}">${d.line ? `第 ${d.line} 行 · ` : ""}${esc(d.message)}</div>`).join("")}</details>` : "";
    return `<div class="modal-backdrop"><section class="modal-card wide" role="dialog" aria-modal="true" aria-label="导入题库预览"><button class="modal-x" data-action="close-dialog" aria-label="关闭">×</button><span class="eyebrow">IMPORT PREVIEW · ${esc(state.fileName)}</span><h2>${esc(state.parsed.title || "未命名题库")}</h2><p class="muted">${state.parsed.questions.length} 道导入题 · 先看差异，再决定怎么合并。</p>
      <div class="form-grid two"><label>导入到<select data-import-target><option value="new"${state.target === "new" ? " selected" : ""}>新建题库</option>${activeBanks(vault).map((b) => `<option value="${attr(b.uid)}"${state.target === b.uid ? " selected" : ""}>合并到：${esc(b.title)}</option>`).join("")}</select></label><label class="check-label import-link"><input type="checkbox" data-import-link${state.link ? " checked" : ""}><span>按题号重关联（仅同题号且唯一候选）</span></label></div>
      <div class="import-summary"><div><strong>${c.added.length}</strong><span>新增 / 接回</span></div><div><strong>${c.modified.length + c.modifiedByRelink.length}</strong><span>修改</span></div><div><strong>${c.removed.length}</strong><span>暂挂移除</span></div><div><strong>${c.unchanged.length}</strong><span>未变</span></div><div><strong>${c.conflicts.length}</strong><span>冲突保留</span></div></div>
      <div class="change-list">${list("新增", c.added, "added")}${list("按题号重关联", c.modifiedByRelink, "modified")}${list("内容更新", c.modified, "modified")}${list("草稿删题暂挂", c.removed, "removed")}${list("未变", c.unchanged)}${c.conflicts.length ? `<div class="conflict-box"><strong>冲突保留 · 不静默覆盖</strong>${c.conflicts.map((m) => `<small>${esc(m)}</small>`).join("")}</div>` : ""}</div>
      ${target ? `<p class="muted small-note">覆盖前会把现有《${esc(target.title)}》的完整版本保留到历史（最多 12 份）。旧草稿中的已删除题暂挂在回收站，不物理清除；按完整内容指纹唯一匹配的题保留原题号和草稿。</p>` : ""}${diags}
      <div class="modal-actions"><button class="btn" data-action="close-dialog">取消</button><button class="btn btn-primary" data-action="confirm-import">${state.target === "new" ? "创建题库" : "应用导入"}</button></div></section></div>`;
  }
  function renderTraining(state: TrainingState): string {
    const bank = pickBank(state.bankUid); if (!bank) return "";
    const tags = [...new Set(activeQuestions(bank).flatMap((q) => q.meta?.tags ?? []))]; const c = state.config;
    return `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-label="专项训练"><button class="modal-x" data-action="close-dialog" aria-label="关闭">×</button><span class="eyebrow">FOCUSED TRAINING</span><h2>专项训练 · ${esc(bank.title)}</h2><p class="muted">同字段多值取并集，不同条件取交集。筛选结果保持顺序，可关闭随机；随机种子可复现。</p>
      <div class="tag-checks"><strong>标签</strong><div>${tags.length ? tags.map((t) => `<label class="check-label"><input type="checkbox" data-train-tag value="${attr(t)}"${c.tags.includes(t) ? " checked" : ""}><span>#${esc(t)}</span></label>`).join("") : `<span class="muted">此题库没有标签，可在编辑器补充。</span>`}</div></div>
      <div class="form-grid two"><label>难度<select data-train="difficulty"><option value="">不限</option>${[1, 2, 3, 4, 5].map((d) => `<option value="${d}"${c.difficulty === d ? " selected" : ""}>难度 ${d}</option>`).join("")}</select></label><label>题量上限<input type="number" min="1" max="${activeQuestions(bank).length}" placeholder="不限" data-train="count" value="${c.count ?? ""}"></label><label>随机种子<input type="number" data-train="seed" value="${c.seed}"${c.shuffle ? "" : " disabled"}></label></div>
      <div class="toggle-grid"><label class="check-label"><input type="checkbox" data-train="shuffle"${c.shuffle ? " checked" : ""}><span>随机顺序</span></label><label class="check-label"><input type="checkbox" data-train="onlyUnseen"${c.onlyUnseen ? " checked" : ""}><span>仅未作答</span></label><label class="check-label"><input type="checkbox" data-train="onlyWrong"${c.onlyWrong ? " checked" : ""}><span>仅错题档案</span></label><label class="check-label"><input type="checkbox" data-train="onlyStarred"${c.onlyStarred ? " checked" : ""}><span>仅收藏</span></label></div>
      <div class="training-preview" id="training-count"></div><div class="modal-actions"><button class="btn" data-action="close-dialog">取消</button><button class="btn btn-primary" data-action="start-training">开始专项训练</button></div></section></div>`;
  }
  function renderQuestionForm(state: QuestionForm): string {
    const bank = pickBank(dialogContext?.bankUid ?? null); if (!bank) return "";
    return `<div class="modal-backdrop"><section class="modal-card wide" role="dialog" aria-modal="true" aria-label="编辑题目"><button class="modal-x" data-action="close-dialog" aria-label="关闭">×</button><span class="eyebrow">${state.uid ? "EDIT QUESTION" : "NEW QUESTION"} · ${esc(bank.title)}</span><h2>${state.uid ? "编辑题目结构" : "新增一道题"}</h2>
      <div class="form-grid four"><label>题号<input id="qf-id" value="${attr(state.id)}"></label><label>题型<select id="qf-type">${QUESTION_TYPES.map((t) => `<option value="${t}"${state.type === t ? " selected" : ""}>${esc(TYPE_CN[t] || t)}</option>`).join("")}</select></label><label>难度（可选）<input id="qf-difficulty" type="number" min="1" max="5" value="${attr(state.difficulty)}"></label><label>章节（可选）<input id="qf-chapter" value="${attr(state.chapter)}" placeholder="例如：栈与队列"></label></div>
      <label class="full-label">题干 Markdown<textarea id="qf-stem" rows="5" placeholder="支持段落、列表、代码块与 LaTeX 风格文本">${esc(state.stem)}</textarea></label>
      <label class="full-label">选项（每行一个，如 A. 先进先出；判断/填空/编程可空）<textarea id="qf-choices" rows="5" placeholder="A. …&#10;B. …">${esc(state.choices)}</textarea></label>
      <div class="form-grid two"><label>答案 / 参考解答<textarea id="qf-answer" rows="5" placeholder="选择题填 B；编程题可放围栏代码">${esc(state.answer)}</textarea></label><label>解析<textarea id="qf-explanation" rows="5">${esc(state.explanation)}</textarea></label></div>
      <label class="full-label">标签（逗号或空格分隔）<input id="qf-tags" value="${attr(state.tags)}" placeholder="线性结构, 高频"></label>
      <div class="modal-actions"><button class="btn" data-action="close-dialog">取消</button><button class="btn btn-primary" data-action="save-question">保存题目</button></div></section></div>`;
  }
  function renderConfirm(state: ConfirmState): string {
    return `<div class="modal-backdrop"><section class="modal-card ${state.html.includes("list-row") ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${attr(state.title)}"><button class="modal-x" data-action="close-confirm" aria-label="关闭">×</button><span class="eyebrow">CONFIRM / REVIEW</span><h2>${esc(state.title)}</h2><div class="confirm-body">${state.html}</div><div class="modal-actions"><button class="btn" data-action="close-confirm">取消 / 返回</button><button class="btn ${state.danger ? "btn-danger" : "btn-primary"}" data-action="confirm-accept">${esc(state.confirmLabel)}</button></div></section></div>`;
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
    else body = renderEditor();
    let overlay = "";
    if (confirm) overlay += renderConfirm(confirm);
    if (dialog?.kind === "import") overlay += renderImport(dialog);
    else if (dialog?.kind === "training") overlay += renderTraining(dialog);
    else if (dialog?.kind === "about") overlay += renderAbout();
    else if (dialog && "stem" in dialog) overlay += renderQuestionForm(dialog);
    root.innerHTML = navHtml() + `<div class="view view-${view}">${body}</div>` + overlay;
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
    if (titleContext) titleContext.textContent = label ? `/ ${label}` : "";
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
    if (q.type === "programming") {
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
    if (q.type === "programming" || q.type === "codefill") {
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
      if (!ans.value.trim()) { toast(q.type === "multi" ? "请先选择至少一个选项，再确认进入下一题" : "请先作答或选择选项，再确认进入下一题"); return; }
      revealCurrentAnswer(q, now); changed(0);
      const outcome = q.type === "programming" ? "已提交作答并显示参考解答" : ans.correct ? "回答正确，已确认并揭示解析" : "回答错误，已确认并揭示解析";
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
    lastRecordId = record.id; closeDialog(); changed(0); view = "result"; render(); toast("本轮已保存为完成记录");
  }
  function openFinishConfirm() {
    const draft = currentDraft(); if (!draft) return;
    const qs = orderForDraft(vault, draft);
    const unanswered = qs.filter((q) => !draft.answers[q.uid]?.value.trim()).length;
    const pendingProgram = qs.filter((q) => q.type === "programming" && (!draft.answers[q.uid]?.referenceViewed)).length;
    confirm = {
      title: unanswered || pendingProgram ? "还有未完成的题目" : "提交本轮答案？", confirmLabel: "交卷并查看结果",
      html: `<p>本轮共 ${qs.length} 题，${unanswered ? `其中 <strong>${unanswered}</strong> 题尚未作答，` : "均已作答，"}${pendingProgram ? `<strong>${pendingProgram}</strong> 道编程题还未查看参考解答。` : ""}</p><p>交卷会冻结逐题快照，客观题统一揭示答案并只统计已作答的题；未作答不计错、不更新掌握档案。当前草稿会保留在撤销栈。</p>${unanswered || pendingProgram ? `<button class="btn btn-sm" type="button" data-action="finish-ended">提前结束本轮（不补答）</button>` : ""}`,
      run: () => finishCurrent("finished"),
    };
    dialog = null; render();
  }

  async function copyRepositoryAddress(): Promise<void> {
    const value = ABOUT.repositoryUrl;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        toast("GitHub 仓库地址已复制");
        return;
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
      toast(copied ? "GitHub 仓库地址已复制" : "复制未完成，可选中仓库地址后按 Ctrl+C");
    } catch {
      toast("复制未完成，可选中仓库地址后按 Ctrl+C");
    } finally {
      helper.remove();
      previousFocus?.focus({ preventScroll: true });
    }
  }

  async function handleAction(action: string, el: HTMLElement) {
    const bankUid = el.dataset.bank ?? null;
    switch (action) {
      case "toggle-theme":
        vault.preferences.theme = vault.preferences.theme === "dark" ? "light" : "dark"; changed(); applyTheme(); updateThemeIconOnly(); return;
      case "window-minimize": void minimizeWindow(); return;
      case "window-toggle-maximize": void toggleMaximizeWindow(); return;
      case "window-close": if (await requestClose()) void closeWindow(); return;
      case "home": case "nav": {
        const target = action === "home" ? "home" : (el.dataset.view as View | undefined);
        if (target === "home" || target === "review" || target === "history" || target === "settings") { setView(target); }
        return;
      }
      case "save-now": {
        const ok = await persistNow();
        toast(ok ? "快照已落盘并通过保存确认" : `保存失败：${storageBlocked ? loadWarning : saveError}`); updateSaveBadge(); return;
      }
      case "dismiss-warning": loadWarning = ""; render(); return;
      case "import-markdown": dialog = null; await openImport(); return;
      case "export-backup": await exportBackup(); return;
      case "import-backup": await importBackup(); return;
      case "export-bank": { const b = pickBank(bankUid); if (b) await exportBankMarkdown(b); return; }
      case "export-review": {
        const selection = el.dataset.selection as "wrong" | "starred" | "record-wrong";
        const r = vault.history.find((x) => x.id === el.dataset.record);
        if (bankUid) await exportReview(bankUid, selection, r); return;
      }
      case "start-bank": { const b = pickBank(bankUid); if (b) startNormal(b); return; }
      case "resume-bank": chooseBank(bankUid); view = "study"; render(); return;
      case "retry-record-bank": { const b = pickBank(bankUid); if (!b || b.deletedAt !== undefined) { toast("原题库已移入回收站，可从完整备份恢复或另建题库"); return; } startNormal(b); return; }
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
      case "restore-version": askRestoreVersion(selectedBankUid ?? "", Number(el.dataset.index)); return;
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
      case "restore-undo": {
        if (!bankUid) return;
        const restored = restoreUndoDraft(vault, bankUid); if (!restored) { toast("没有可恢复的上一轮"); return; }
        chooseBank(bankUid); changed(0); view = "study"; closeDialog(); render(); toast("已恢复上一轮草稿，原草稿也保留以便再切回"); return;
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
        const state = dialog; const target = state.preview.targetBankUid;
        vault = cloneVault(state.preview.next); chooseBank(target); nextRevision(); closeDialog(); changed(0); view = "home"; render();
        toast(`导入已应用：${state.preview.changes.added.length} 道新增或接回，原版本可恢复`); return;
      }
      case "start-training": {
        if (dialog?.kind !== "training") return;
        if (!readTrainingForm()) return;
        const state = dialog; const bank = pickBank(state.bankUid); if (!bank) return;
        const config = { ...state.config, tags: [...state.config.tags] };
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
      case "open-record": lastRecordId = el.dataset.record ?? null; view = "result"; if (lastRenderedView === "result") pendingFocusSelector = ".result-hero h1"; render(); window.scrollTo({ top: 0 }); return;
      case "toggle-result-answer": {
        const uid = el.dataset.uid; const index = Number(el.dataset.index);
        if (!uid || !Number.isInteger(index)) return;
        const expanded = expandedResults.has(uid);
        if (expanded) expandedResults.delete(uid); else expandedResults.add(uid);
        pendingFocusSelector = `[data-action="toggle-result-answer"][data-index="${index}"]`;
        render();
        announce(expanded ? `第 ${index + 1} 题已收起` : `第 ${index + 1} 题已展开题干、你的作答与参考解析`);
        return;
      }
      case "toggle-all-results": {
        const r = vault.history.find((x) => x.id === lastRecordId); if (!r) return;
        const visible = Math.min(r.answers.length, (resultPage + 1) * RESULT_PAGE_SIZE);
        const rows = r.answers.slice(0, visible);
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
        revealCurrentAnswer(q, Date.now()); changed(0); refreshStudy("feedback"); announce(q.type === "programming" ? "已显示参考解答" : "已揭示答案与解析"); return;
      }
      case "assess-programming": {
        const draft = currentDraft(); const bank = pickBank(selectedBankUid); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined; if (!draft || !bank || !q || q.type !== "programming" || draft.paused) return;
        const kind = el.dataset.kind; if (kind !== "review" && kind !== "mastered") return;
        const ans = ensureAnswer(q.uid); if (ans.selfAssessment === kind && ans.assessmentRecordedAt !== undefined) return;
        const now = Date.now(); ans.selfAssessment = kind; ans.revealed = true; ans.referenceViewed = true; ans.updatedAt = now;
        recordProgrammingAssessment(vault, bank, q, kind, now); ans.assessmentRecordedAt = now; touchDraft(draft, now); changed(0); refreshStudy("assessment"); toast(kind === "mastered" ? "已记录为掌握，将于 14 天后回访" : "已记录待复习，明日到期"); return;
      }
      case "toggle-star": {
        const uid = el.dataset.uid; if (!uid) return;
        if (vault.stars[uid]) delete vault.stars[uid]; else vault.stars[uid] = true;
        changed(0);
        const nowStarred = !!vault.stars[uid];
        announce(nowStarred ? "已收藏当前题目" : "已取消收藏当前题目");
        if (view === "study") { refreshStudy("none"); root.querySelector<HTMLElement>('[data-action="toggle-star"]')?.focus(); }
        else render();
        return;
      }
      case "prev-question": markInteraction(); moveQuestion(-1); return;
      case "next-question": markInteraction(); moveQuestion(1); return;
      case "jump-question": markInteraction(); checkpointCurrent(); {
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
  function updateThemeIconOnly() {
    const icon = document.getElementById("theme-icon"); if (icon) icon.textContent = vault.preferences.theme === "dark" ? "☀" : "☾";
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
    let answer = value("qf-answer").trim(); const explanation = value("qf-explanation").trim();
    if (!(QUESTION_TYPES as string[]).includes(type)) { toast("请选择题型"); return; }
    if (!id) { toast("题号不能为空"); return; }
    if (!stem) { toast("题干不能为空"); return; }
    if (!answer) { toast("答案或参考解答不能为空"); return; }
    if (bank.questions.some((q) => q.uid !== dialogContext?.uid && q.deletedAt === undefined && q.id === id)) { toast(`题号 Q${id} 已存在，请用不同题号`); return; }
    const rawChoices = value("qf-choices").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const parsedChoices = rawChoices.map((line) => {
      const m = line.match(/^([A-Za-z])[\.\、\:：\)]?\s+(.+)$/); return m ? { letter: m[1].toUpperCase(), text: m[2] } : null;
    });
    if (parsedChoices.some((c) => c === null)) { toast("选项每行应以字母加空格或点号开头，例如 A. 先进先出"); return; }
    let choices = parsedChoices.filter((c): c is { letter: string; text: string } => !!c);
    if (choices.some((c, i) => choices.findIndex((x) => x.letter === c.letter) !== i)) { toast("选项字母不能重复"); return; }
    if (type === "truefalse") { choices = choices.length >= 2 ? choices : [{ letter: "A", text: "正确" }, { letter: "B", text: "错误" }]; if (answer === "正确") answer = "A"; if (answer === "错误") answer = "B"; }
    if (["single", "multi", "code"].includes(type) && choices.length < 2) { toast("选择题至少需要两个选项"); return; }
    if (["single", "multi", "truefalse", "code"].includes(type)) {
      answer = answer.toUpperCase().replace(/[^A-Z]/g, "");
      if (!answer || [...answer].some((letter) => !choices.some((c) => c.letter === letter))) { toast("答案应为已有选项的字母"); return; }
      if (type === "single" || type === "truefalse" || type === "code") answer = answer[0];
    }
    const diffText = value("qf-difficulty").trim(); const diffNum = Number(diffText);
    const meta: QuestionMetadata = {};
    const tags = [...new Set(value("qf-tags").split(/[,，\s]+/).map((v) => v.trim()).filter(Boolean))];
    if (tags.length) meta.tags = tags;
    if (diffText) { if (!Number.isInteger(diffNum) || diffNum < 1 || diffNum > 5) { toast("难度应为 1–5 的整数或留空"); return; } meta.difficulty = diffNum; }
    const chapter = value("qf-chapter").trim(); if (chapter) meta.chapter = chapter;
    const core: Question = { id, type, stem, choices: ["fill", "programming", "codefill"].includes(type) ? [] : choices, answer, explanation };
    if (Object.keys(meta).length) core.meta = meta;
    const now = Date.now();
    if (dialogContext.uid) {
      const existing = bank.questions.find((q) => q.uid === dialogContext?.uid); if (!existing) return;
      Object.assign(existing, core, { meta: core.meta, fingerprint: fingerprintFor(core), updatedAt: now });
    } else {
      bank.questions.push({ ...core, uid: newId("q"), fingerprint: fingerprintFor(core), fingerprintVersion: 1, createdAt: now, updatedAt: now });
    }
    bank.updatedAt = now; dialog = null; dialogContext = null; changed(0); render(); toast("题目结构已保存，内容指纹已重建");
  }
  function fingerprintFor(q: Question): string { return fingerprintQuestion(q); }

  function updateDraftInput(target: HTMLElement) {
    const draft = currentDraft(); const q = draft ? orderForDraft(vault, draft)[draft.currentIndex] : undefined; if (!draft || !q || draft.paused) return;
    const ans = ensureAnswer(q.uid); const now = Date.now();
    if (target.id === "fill-answer") ans.value = (target as HTMLInputElement | HTMLTextAreaElement).value;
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
    if (field === "title" && titleContext) titleContext.textContent = `/ ${bank.title}`;
  }
  function handleInput(event: Event) {
    const target = event.target as HTMLElement | null; if (!target) return;
    if (view === "study" && (target.id === "fill-answer" || target.dataset.blank)) updateDraftInput(target);
    else if (view === "editor" && target.dataset.bankField) applyBankField(target as HTMLInputElement | HTMLTextAreaElement);
    else if (target.dataset.reviewField === "notes") {
      const rec = vault.mastery[target.dataset.uid ?? ""]; if (rec) { rec.notes = (target as HTMLTextAreaElement).value; rec.updatedAt = new Date().toISOString(); changed(650); }
    }
  }
  function handleChange(event: Event) {
    const target = event.target as HTMLElement | null; if (!target) return;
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
    if (event.key === "Escape" && (dialog || confirm)) { event.preventDefault(); closeDialog(); render(); return; }
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (dialog || confirm) return;
    const pausedDraft = view === "study" ? currentDraft() : undefined;
    if (pausedDraft?.paused) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === "Enter") {
      if (view === "study") { event.preventDefault(); confirmAndAdvance(); }
      return;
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
      toast("当前快照损坏，写入保持锁定；关闭不会覆盖原文件"); return true;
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
    window.addEventListener("beforeunload", (event) => {
      if (storageBlocked) return;
      checkpointCurrent();
      if (saveTimer !== null || saveStatus !== "saved") { event.preventDefault(); event.returnValue = ""; }
    });
  }

  async function init() {
    root.innerHTML = `<section class="empty-panel loading-panel"><div class="empty-mark">AQ</div><h3>正在校验学习数据…</h3><p class="muted">本地快照 · SHA-256 · 版本化结构</p></section>`;
    try { await initDesktopChrome(); } catch { /* 普通浏览器预览没有原生窗口装饰 */ }
    const loaded = await loadVaultState(Date.now());
    vault = loaded.vault; storageBlocked = loaded.source === "blocked"; loadWarning = loaded.warning ?? "";
    if (storageBlocked) saveStatus = "error";
    reviewPage = 0; historyPage = 0;
    const active = activeBanks(vault);
    const remembered = vault.preferences.lastBankUid && active.some((b) => b.uid === vault.preferences.lastBankUid) ? vault.preferences.lastBankUid : active[0]?.uid ?? null;
    chooseBank(remembered);
    const drafts = active.filter((b) => vault.activeDrafts[b.uid]);
    const resume = drafts.find((b) => b.uid === remembered) ?? drafts[0];
    if (resume) { chooseBank(resume.uid); view = "study"; } else view = "home";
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
