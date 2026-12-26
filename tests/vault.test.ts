import { describe, expect, it } from "vitest";
import { parseBankDetailed, serializeBank } from "../src/bank";
import { localDateKey } from "../src/review";
import {
  blankVault, checkpointDraft, clearBankVersions, clearHistory, cloneVault, createEmptyAnswer, deleteBankVersion, deleteHistoryRecord, deleteHistoryRecords, elapsedMs, exportReviewPaper,
  finishDraft, fingerprintQuestion, migrateLegacy, normalizeVault, previewImport,
  purgeBank, recordObjectiveResult, recordProgrammingAssessment, restoreBank, restoreUndoDraft, selectTrainingQuestions,
  startDraft, studyMs, togglePause, touchDraft, trashBank, type CompletionRecord, type StoredBank, type Vault,
} from "../src/vault";

const T0 = new Date(2026, 5, 1, 9, 0, 0).getTime();
const T1 = new Date(2026, 5, 3, 9, 0, 0).getTime();
const TWO_QUESTIONS = [
  "---", "source: 测试", "tags: [数据结构, 基础]", "description: 往返测试", "---", "",
  "# 数据结构", "",
  "## Q1 [单选] {tags=栈,高频 difficulty=2}", "后进先出的是？", "", "A. 栈", "B. 队列", "", "**答案：** A", "", "**解析：** 栈是 LIFO。", "", "---", "",
  "## Q2 [编程] {tags=栈}", "实现一个栈。", "", "**答案：**", "```python", "class Stack: pass", "```", "",
].join("\n");
const THREE_QUESTIONS = [
  "# 训练", "",
  "## Q1 [单选] {tags=栈,高频 difficulty=2}", "栈？", "", "A. 是", "B. 否", "", "**答案：** A", "", "---", "",
  "## Q2 [单选] {tags=栈,基础 difficulty=3}", "队列？", "", "A. 是", "B. 否", "", "**答案：** A", "", "---", "",
  "## Q3 [单选] {tags=树 difficulty=2}", "树？", "", "A. 是", "B. 否", "", "**答案：** A", "", "---", "",
  "## Q4 [单选] {tags=栈,基础 difficulty=2}", "栈顶？", "", "A. 是", "B. 否", "", "**答案：** A", "", "---", "",
].join("\n");

function fixture(source = TWO_QUESTIONS) {
  const parsed = parseBankDetailed(source);
  const preview = previewImport(blankVault(T0), parsed.bank, parsed.diagnostics, { now: T0 });
  const vault = preview.next;
  return { parsed, vault, bank: vault.banks[0]! };
}

describe("版本化导入与题目身份", () => {
  it("首次导入保留标签、难度与稳定身份；相同导入全部未变", () => {
    const { parsed, vault, bank } = fixture();
    expect(parsed.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(parsed.bank.metadata).toMatchObject({ source: "测试", tags: ["数据结构", "基础"], description: "往返测试" });
    expect(bank.questions).toHaveLength(2);
    expect(bank.questions[0]).toMatchObject({ id: "1", type: "single", meta: { difficulty: 2, tags: ["栈", "高频"] } });
    expect(new Set(bank.questions.map((q) => q.uid)).size).toBe(2);
    const again = previewImport(vault, parsed.bank, parsed.diagnostics, { targetBankUid: bank.uid, linkCandidates: true, now: T1 });
    expect(again.changes).toMatchObject({ added: [], modified: [], removed: [], unchanged: ["Q1", "Q2"] });
    expect(again.next.banks[0].questions.map((q) => q.uid)).toEqual(bank.questions.map((q) => q.uid));
  });

  it("内容指纹忽略行尾与换行风格，区分题型、选项文本和选项顺序", () => {
    const q = { type: "single" as const, stem: "  A 命题  \r\n第二行 ", choices: [{ letter: "a", text: "甲  " }, { letter: "B", text: "乙" }] };
    const normalized = { ...q, stem: "A 命题\n第二行", choices: [{ letter: "A", text: "甲" }, { letter: "B", text: "乙" }] };
    expect(fingerprintQuestion(q)).toBe(fingerprintQuestion(normalized));
    expect(fingerprintQuestion({ ...normalized, type: "multi" })).not.toBe(fingerprintQuestion(normalized));
    expect(fingerprintQuestion({ ...normalized, choices: [...normalized.choices].reverse() })).not.toBe(fingerprintQuestion(normalized));
  });

  it("预览不修改原快照；覆盖前自动留版本且最多十二份", () => {
    const { vault, bank } = fixture();
    const before = JSON.stringify(vault);
    let current = vault;
    for (let i = 0; i < 14; i += 1) {
      const nextSource = `# 数据结构\n\n## Q1 [单选]\n第 ${i} 版题干\nA. 甲\nB. 乙\n\n**答案：** A\n`;
      const parsed = parseBankDetailed(nextSource);
      current = previewImport(current, parsed.bank, parsed.diagnostics, { targetBankUid: bank.uid, linkCandidates: true, now: T0 + i }).next;
    }
    expect(JSON.stringify(vault)).toBe(before);
    expect(vault.versions[bank.uid]).toBeUndefined();
    expect(current.versions[bank.uid]).toHaveLength(12);
    const active = current.banks[0]!.questions.filter((q) => q.deletedAt === undefined);
    expect(active).toHaveLength(1);
    expect(active[0]!.id).toBe("1");
  });

  it("缺题以软删暂挂并可再次接回；禁用重关联时同号不同内容保留为新题", () => {
    const { parsed, vault, bank } = fixture();
    const removed = previewImport(vault, parsed.bank, parsed.diagnostics, { targetBankUid: bank.uid, linkCandidates: true, now: T1 });
    expect(bank.questions).toHaveLength(2);
    const shrunk = parsed.bank.questions[0]!;
    const partial = previewImport(vault, { title: parsed.bank.title, questions: [shrunk] }, [], { targetBankUid: bank.uid, linkCandidates: true, now: T1 });
    expect(partial.changes.removed).toEqual(["Q2"]);
    expect(partial.next.banks[0].questions).toHaveLength(2);
    expect(partial.next.banks[0].questions[1]!.deletedAt).toBe(T1);
    expect(removed.changes.unchanged).toEqual(["Q1", "Q2"]);
    const partialBack = previewImport(vault, { title: parsed.bank.title, questions: [] }, [], { targetBankUid: bank.uid, now: T1 });
    expect(partialBack.changes.removed).toEqual(["Q1", "Q2"]);
  });

  it("内容变化但同题号的唯一候选保留 uid；显式元数据 id 可直接接回软删题", () => {
    const { vault, bank } = fixture();
    const changed = parseBankDetailed("# 数据结构\n\n## Q1 [单选]\n完全不同的一道题\nA. 甲\nB. 乙\n\n**答案：** A\n").bank;
    const merged = previewImport(vault, changed, [], { targetBankUid: bank.uid, linkCandidates: false, now: T1 });
    expect(merged.next.banks[0].questions).toHaveLength(3);
    expect(merged.changes.added).toContain("Q1");
    expect(merged.changes.removed).toEqual(["Q1", "Q2"]);
    const uid = bank.questions[0]!.uid;
    const originalAsExport = { ...changed, questions: [{ ...changed.questions[0]!, meta: { id: uid } }] };
    const back = previewImport(merged.next, originalAsExport, [], { targetBankUid: bank.uid, now: T1 + 10 });
    expect(back.changes.added).toContain("Q1");
    expect(back.next.banks[0].questions.find((q) => q.uid === uid)?.deletedAt).toBeUndefined();
    const relink = previewImport(vault, changed, [], { targetBankUid: bank.uid, linkCandidates: true, now: T1 + 10 });
    expect(relink.changes.modifiedByRelink).toContain("Q1");
    expect(relink.changes.modified).toContain("Q1");
    expect(relink.next.banks[0].questions.find((q) => q.id === "1")?.uid).toBe(uid);
  });

  it("回收站软删可恢复，不破坏稳定身份", () => {
    const { vault, bank } = fixture();
    expect(trashBank(vault, bank.uid, T1)).toBe(true);
    expect(vault.banks[0]!.deletedAt).toBe(T1);
    expect(restoreBank(vault, bank.uid, T1 + 1)).toBe(true);
    expect(vault.banks[0]!.deletedAt).toBeUndefined();
    expect(vault.versions[bank.uid]).toHaveLength(1);
  });

  it("彻底删除回收站题库会清除题库、版本、草稿、偏好、收藏与掌握档案，但保留独立完成记录", () => {
    const { vault, bank } = fixture();
    const [first, second] = bank.questions;
    vault.stars[first!.uid] = true;
    recordObjectiveResult(vault, bank, first!, false, T0);
    recordProgrammingAssessment(vault, bank, second!, "review", T0);
    const finished = startDraft(vault, bank.uid, "instant", bank.questions.map((q) => q.uid), T0);
    vault.activeDrafts[bank.uid] = finished;
    const record = finishDraft(vault, finished, "finished", T0 + 1_000, true, true)!;
    const active = startDraft(vault, bank.uid, "batch", [first!.uid], T0 + 2_000);
    vault.activeDrafts[bank.uid] = active;
    vault.preferences.training[bank.uid] = { tags: [], questionTypes: ["single"], difficulty: 2, shuffle: false, seed: 7, onlyUnseen: false, onlyWrong: false, onlyStarred: false, count: 1 };

    expect(purgeBank(vault, bank.uid)).toBe(false);
    expect(trashBank(vault, bank.uid, T1)).toBe(true);
    expect(purgeBank(vault, bank.uid)).toBe(true);

    expect(vault.banks.some((b) => b.uid === bank.uid)).toBe(false);
    expect(vault.versions[bank.uid]).toBeUndefined();
    expect(vault.activeDrafts[bank.uid]).toBeUndefined();
    expect(vault.undoDrafts[bank.uid]).toBeUndefined();
    expect(vault.preferences.training[bank.uid]).toBeUndefined();
    for (const q of bank.questions) {
      expect(vault.stars[q.uid]).toBeUndefined();
      expect(vault.mastery[q.uid]).toBeUndefined();
    }
    expect(vault.history).toHaveLength(1);
    expect(vault.history[0]!.id).toBe(record.id);
    expect(purgeBank(vault, bank.uid)).toBe(false);
  });

  it("完成记录支持单条删除与全部清空，版本历史支持单删与清空，重复操作保持幂等", () => {
    const { vault, bank } = fixture();
    for (const step of [0, 1]) {
      const draft = startDraft(vault, bank.uid, "batch", bank.questions.map((q) => q.uid), T0 + step);
      vault.activeDrafts[bank.uid] = draft;
      finishDraft(vault, draft, "finished", T0 + step + 100, true, true);
    }
    const [kept, removed] = vault.history;
    expect(deleteHistoryRecord(vault, "missing")).toBe(false);
    expect(deleteHistoryRecord(vault, removed!.id)).toBe(true);
    expect(vault.history.map((r) => r.id)).toEqual([kept!.id]);
    expect(clearHistory(vault)).toBe(1);
    expect(vault.history).toEqual([]);
    expect(clearHistory(vault)).toBe(0);
    expect(deleteHistoryRecord(vault, kept!.id)).toBe(false);

    const version = { savedAt: T1, bank: cloneVault(vault).banks[0]!, reason: "测试版本" };
    vault.versions[bank.uid] = [version, { ...version, savedAt: T1 + 1 }, { ...version, savedAt: T1 + 2 }];
    expect(deleteBankVersion(vault, bank.uid, -1)).toBe(false);
    expect(deleteBankVersion(vault, bank.uid, 3)).toBe(false);
    expect(deleteBankVersion(vault, bank.uid, 1)).toBe(true);
    expect(vault.versions[bank.uid]!.map((v) => v.savedAt)).toEqual([T1, T1 + 2]);
    expect(clearBankVersions(vault, bank.uid)).toBe(2);
    expect(vault.versions[bank.uid]).toBeUndefined();
    expect(clearBankVersions(vault, bank.uid)).toBe(0);
  });

  it("完成记录可按 ID 批量删除，忽略缺失与重复 ID，并保留掌握档案、收藏和题库", () => {
    const { vault, bank } = fixture();
    const first = bank.questions[0]!;
    vault.stars[first.uid] = true;
    recordObjectiveResult(vault, bank, first, false, T0);
    for (const step of [0, 1, 2, 3]) {
      const draft = startDraft(vault, bank.uid, "batch", bank.questions.map((q) => q.uid), T0 + step);
      vault.activeDrafts[bank.uid] = draft;
      finishDraft(vault, draft, "finished", T0 + step + 100, true, true);
    }
    const ids = vault.history.map((record) => record.id);
    const stars = JSON.stringify(vault.stars);
    const mastery = JSON.stringify(vault.mastery);
    const bankCount = vault.banks.length;

    expect(deleteHistoryRecords(vault, [])).toBe(0);
    expect(deleteHistoryRecords(vault, new Set([ids[0]!, ids[2]!, "missing", ids[0]!]))).toBe(2);
    expect(vault.history.map((record) => record.id)).toEqual([ids[1], ids[3]]);
    expect(deleteHistoryRecords(vault, [ids[1]!, ids[3]!])).toBe(2);
    expect(vault.history).toEqual([]);
    expect(deleteHistoryRecords(vault, ids)).toBe(0);
    expect(JSON.stringify(vault.stars)).toBe(stars);
    expect(JSON.stringify(vault.mastery)).toBe(mastery);
    expect(vault.banks).toHaveLength(bankCount);
  });

  it("旧数据迁移分配稳定身份并保留错题收藏，不将编程题自动记为错题", () => {
    const { parsed } = fixture();
    const migrated = migrateLegacy([parsed.bank], { "数据结构": { wrong: ["1", "2"], starred: ["2"] } }, T0);
    const bank = migrated.banks[0]!;
    expect(bank.questions[0]!.uid).toBeTruthy();
    expect(migrated.stars[bank.questions[1]!.uid]).toBe(true);
    expect(Object.values(migrated.mastery).map((m) => m.questionUid)).toEqual([bank.questions[0]!.uid]);
    expect(migrated.mastery[bank.questions[0]!.uid]!.wrongCount).toBe(1);
  });
});

describe("学习草稿、计时与完成归档", () => {
  const ordered = (vault: Vault) => vault.banks[0]!.questions.map((q) => q.uid);
  function started(source = TWO_QUESTIONS) {
    const f = fixture(source);
    const draft = startDraft(f.vault, f.bank.uid, "batch", ordered(f.vault), T0);
    f.vault.activeDrafts[f.bank.uid] = draft;
    return { ...f, draft };
  }

  it("同题库重开轮换草稿，旧草稿保留且可恢复交换；轮换不丢答案", () => {
    const { vault, bank, draft } = started();
    vault.activeDrafts[bank.uid]!.currentIndex = 1;
    vault.activeDrafts[bank.uid]!.answers["q1"] = { ...createEmptyAnswer(T0), value: "A" };
    const second = startDraft(vault, bank.uid, "instant", ordered(vault), T1);
    vault.activeDrafts[bank.uid] = second;
    const old = vault.undoDrafts[bank.uid]!;
    expect(old.id).toBe(draft.id);
    expect(old.currentIndex).toBe(1);
    const restored = restoreUndoDraft(vault, bank.uid);
    expect(restored?.id).toBe(draft.id);
    expect(vault.undoDrafts[bank.uid]!.id).toBe(second.id);
    expect(vault.activeDrafts[bank.uid]!.answers["q1"]!.value).toBe("A");
  });

  it("暂停排除暂停区间计时，专注学习时间不累计后台/长时间挂机", () => {
    const { draft } = started();
    touchDraft(draft, T0);
    togglePause(draft, T0 + 30_000, true);
    expect(elapsedMs(draft, T0 + 90_000)).toBe(30_000);
    expect(draft.studyAccumulatedMs).toBe(30_000);
    togglePause(draft, T0 + 120_000);
    expect(elapsedMs(draft, T0 + 150_000)).toBe(60_000);
    checkpointDraft(draft, T0 + 180_000, true);
    expect(studyMs(draft, T0 + 180_000, false)).toBe(90_000);
    touchDraft(draft, T0 + 180_000);
    checkpointDraft(draft, T0 + 600_000, true);
    expect(draft.studyAccumulatedMs).toBe(30_000 + 60_000 + 5 * 60_000);
  });

  it("后台结算保留此前时长但不计后台区间；重回前台从交互时刻继续", () => {
    const { draft } = started();
    touchDraft(draft, T0);
    checkpointDraft(draft, T0 + 20_000, true);
    expect(studyMs(draft, T0 + 40_000, false)).toBe(20_000);
    checkpointDraft(draft, T0 + 50_000, false);
    expect(draft.studyAccumulatedMs).toBe(20_000);
    expect(draft.studyTickAt).toBe(T0 + 50_000);
    touchDraft(draft, T0 + 80_000);
    checkpointDraft(draft, T0 + 100_000, true);
    expect(draft.studyAccumulatedMs).toBe(40_000);
  });

  it("客观题判分记录错误次数/下一日复习，编程题只由显式自评进入调度", () => {
    const { vault, bank } = started();
    const [single, code] = bank.questions;
    recordObjectiveResult(vault, bank, single!, false, T0);
    let mastery = vault.mastery[single!.uid]!;
    expect(mastery).toMatchObject({ wrongCount: 1, state: "review", nextReviewDate: localDateKey(T0 + 86_400_000) });
    recordObjectiveResult(vault, bank, code!, true, T0);
    expect(vault.mastery[code!.uid]).toBeUndefined();
    recordProgrammingAssessment(vault, bank, code!, "review", T0);
    mastery = vault.mastery[code!.uid]!;
    expect(mastery).toMatchObject({ state: "review", wrongCount: 0, correctStreak: 0 });
  });

  it("整套交卷冻结完成记录，重复结束不新增历史；客观题有据可查，编程题待自评不伪造对错", () => {
    const { vault, bank, draft } = started();
    const [single, code] = bank.questions;
    const answer = draft.answers[single!.uid] = { ...createEmptyAnswer(T0), value: "A", revealed: true, selfAssessment: "mastered" };
    draft.answers[code!.uid] = { ...createEmptyAnswer(T0), value: "class Stack: pass", revealed: true };
    draft.currentIndex = 1; touchDraft(draft, T0);
    const record = finishDraft(vault, draft, "finished", T0 + 40_000, true, true)!;
    expect(vault.history).toHaveLength(1);
    expect(vault.activeDrafts[bank.uid]).toBeUndefined();
    expect(vault.undoDrafts[bank.uid]!.id).toBe(draft.id);
    expect(record.answers).toHaveLength(2);
    expect(record.answers.find((a) => a.questionUid === single!.uid)).toMatchObject({ correct: true, userAnswer: "A" });
    expect(record.answers.find((a) => a.questionUid === code!.uid)).toMatchObject({ selfAssessment: "pending" });
    expect(vault.mastery[code!.uid]).toBeUndefined();
    expect(vault.mastery[single!.uid]!.wrongCount).toBe(0);
    expect(answer.revealed).toBe(true);
    expect(finishDraft(vault, draft, "ended", T1, true, true)).toBeNull();
    expect(vault.history).toHaveLength(1);
  });
});

describe("专项训练筛选与复习卷", () => {
  function trainingVault() {
    const { vault, bank } = fixture(THREE_QUESTIONS);
    vault.stars[bank.questions[1]!.uid] = true;
    vault.history.push({ id: "h", bankUid: bank.uid, bankTitle: bank.title, startedAt: T0, completedAt: T0 + 1000, elapsedMs: 1000, studyMs: 1000, reason: "finished", answers: [{ questionUid: bank.questions[0]!.uid, userAnswer: "A", correct: true, selfAssessment: "pending" }] } as unknown as CompletionRecord);
    return { vault, bank };
  }
  it("同字段标签取并集，难度与标签取交集，仅未作答按历史记录筛选", () => {
    const { vault, bank } = trainingVault();
    const base = { tags: ["栈", "树"], difficulty: 2, shuffle: false, seed: 42, onlyUnseen: false, onlyWrong: false, onlyStarred: false, count: null };
    expect(selectTrainingQuestions(vault, bank, base).map((q) => q.id)).toEqual(["1", "3", "4"]);
    expect(selectTrainingQuestions(vault, bank, { ...base, difficulty: 3 }).map((q) => q.id)).toEqual(["2"]);
    expect(selectTrainingQuestions(vault, bank, { ...base, onlyUnseen: true }).map((q) => q.id)).toEqual(["3", "4"]);
    expect(selectTrainingQuestions(vault, bank, { ...base, tags: [], difficulty: null, onlyStarred: true }).map((q) => q.id)).toEqual(["2"]);
  });
  it("同一种子打乱可复现，不同种子不同；题量与收藏/错题档案过滤生效", () => {
    const { vault, bank } = trainingVault();
    recordObjectiveResult(vault, bank, bank.questions[2]!, false, T0);
    const config = { tags: [], difficulty: null, shuffle: true, seed: 1234, onlyUnseen: false, onlyWrong: false, onlyStarred: false, count: 3 };
    const first = selectTrainingQuestions(vault, bank, config).map((q) => q.uid);
    expect(first).toHaveLength(3);
    expect(selectTrainingQuestions(vault, bank, config).map((q) => q.uid)).toEqual(first);
    expect(selectTrainingQuestions(vault, bank, { ...config, seed: 98, count: 4 }).map((q) => q.uid)).not.toEqual(selectTrainingQuestions(vault, bank, { ...config, count: 4 }).map((q) => q.uid));
    expect(selectTrainingQuestions(vault, bank, { ...config, onlyWrong: true }).map((q) => q.id)).toEqual(["3"]);
    expect(selectTrainingQuestions(vault, bank, { ...config, onlyStarred: true, onlyWrong: true })).toEqual([]);
    expect(selectTrainingQuestions(vault, bank, { ...config, count: 0 })).toEqual([]);
  });
  it("复习卷输出可重新解析为题库并携带来源元数据", () => {
    const { vault, bank } = trainingVault();
    const paper = parseBankDetailed(exportReviewPaper(vault, bank.uid, "starred")).bank;
    expect(paper.metadata?.source).toBe("Study-Questions 复习卷");
    expect(paper.metadata?.description).toContain(bank.uid);
    const reparsed = parseBankDetailed(serializeBank(paper));
    expect(reparsed.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(reparsed.bank.questions).toHaveLength(1);
    expect(reparsed.bank.questions[0]!.stem).toBe(bank.questions[1]!.stem);
    expect(reparsed.bank.questions[0]!.meta?.id).toBe(bank.questions[1]!.uid);
  });
});

describe("快照结构校验", () => {
  it("丢弃克隆修改不影响原数据；正常快照可往返且缺失偏好用默认补齐", () => {
    const { vault, bank } = fixture();
    const original = JSON.stringify(vault);
    const copy = cloneVault(vault); copy.banks[0]!.questions[0]!.stem = "改动";
    expect(JSON.stringify(vault)).toBe(original);
    expect(normalizeVault({ ...cloneVault(vault), preferences: { theme: "dark" } }).preferences.editor.autoIndent).toBe(true);
    expect(bank.questions[0]!.stem).not.toBe(copy.banks[0]!.questions[0]!.stem);
  });
  it("拒绝未知版本、缺数组与缺稳定身份的数据", () => {
    const { vault } = fixture();
    expect(() => normalizeVault({ ...vault, schemaVersion: 99 })).toThrow(/版本/);
    expect(() => normalizeVault({ ...vault, banks: null })).toThrow(/必要字段/);
    const broken = cloneVault(vault); delete (broken.banks[0]!.questions[0] as Partial<StoredBank["questions"][number]>).uid;
    expect(() => normalizeVault(broken)).toThrow(/身份/);
  });
});
