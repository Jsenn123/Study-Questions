import { describe, expect, it } from "vitest";
import { documentFromSource, evaluateCandidate, recognizeDocument, parseDelimited, htmlToPlainText } from "../src/import/recognize";
import { normalizeCandidates, candidateToQuestion } from "../src/import/normalize";
import { ImportWorkspace, type WorkspaceStorage } from "../src/import-workspace";
import { blankVault, findBank } from "../src/vault";
import { sha256Hex } from "../src/import/sha256";
import type { CandidateQuestion } from "../src/import/model";

const mixed = `# 计算机基础练习
一、选择题
1. 下列哪种结构适合实现函数调用栈？（ ） A. 栈 B. 队列 C. 树 D. 图
答案：A
2. 【多选题】下列属于线性结构的有（ ）。
A. 数组
B. 链表
C. 二叉树
D. 队列
答案：ABD
3. 【判断题】IP 地址是应用层协议。（ ）
参考答案：错误
二、简答题
4. 【简答题】简述进程与线程的区别。
参考答案：进程是资源分配的基本单位；线程是 CPU 调度的基本单位。
评分要点：
- 正确说明进程（2分）
- 正确说明线程（2分）
5. 【计算题】某程序有 6 页，分配到 3 个物理块。
（1）写出 FIFO 的核心思想。（4分）
（2）说明 Belady 异常。（6分）
参考答案：
（1）淘汰最早进入内存的页面。
（2）分配物理块增加时缺页次数反而增加的现象。
`;

function doc(text: string, title = "资料.txt") { return documentFromSource({ text, title }); }

describe("来源适配与哈希", () => {
  it("sha256 与已知向量一致", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("csv 支持引号内逗号、换行、转义引号", () => {
    const rows = parseDelimited('题号,题目,答案\n1,"含,逗号\n和换行",A\n2,"他说""好""",B\n', ",");
    expect(rows).toHaveLength(3);
    expect(rows[1].cells[1]).toBe("含,逗号\n和换行");
    expect(rows[2].cells[1]).toBe('他说"好"');
  });
  it("html 只留文本、不保留脚本", () => {
    const text = htmlToPlainText("<html><script>alert(1)</script><style>.x{}</style><body><p>第一段</p><div>第二段&amp;更多</div></body></html>");
    expect(text).not.toContain("alert");
    expect(text).toContain("第一段");
    expect(text).toContain("第二段&更多");
  });
  it("二进制 NUL 给出提示并清除控制字符", () => {
    const d = documentFromSource({ text: "1. 题目\u0000\n答案：A", title: "x.txt" });
    expect(d.warnings.join()).toContain("NUL");
    expect(d.blocks.some((b) => b.text?.includes("\u0000"))).toBe(false);
  });
  it("超长文本截断并提示", () => {
    const d = documentFromSource({ text: "x".repeat(2_000_010), title: "big.txt" });
    expect(d.warnings.some((w) => w.includes("截断"))).toBe(true);
  });
});

describe("文本题目识别", () => {
  const d = doc(mixed, "练习.md");
  const result = recognizeDocument(d);
  const byNo = (n: string) => result.candidates.find((c) => c.number === n)!;

  it("识别 5 道题并保留题号", () => {
    expect(result.candidates.map((c) => c.number)).toEqual(["1", "2", "3", "4", "5"]);
  });
  it("同一行选项拆分，单选/多选/判断", () => {
    const q1 = byNo("1"); expect(q1.type).toBe("single"); expect(q1.choices).toEqual(["栈", "队列", "树", "图"]); expect(q1.stem).not.toContain("A. 栈");
    const q2 = byNo("2"); expect(q2.type).toBe("multi"); expect(q2.answer).toBe("ABD"); expect(q2.choices).toHaveLength(4);
    const q3 = byNo("3"); expect(q3.type).toBe("truefalse"); expect(q3.answer).toBe("B"); expect(q3.choices).toEqual(["正确", "错误"]);
  });
  it("简答题：参考答案、评分要点与小问分值", () => {
    const q4 = byNo("4"); expect(q4.type).toBe("short_answer"); expect(q4.answer).toContain("资源分配"); expect(q4.rubric).toHaveLength(2); expect(q4.maxScore).toBe(4);
    const q5 = byNo("5"); expect(q5.type).toBe("calculation"); expect(q5.parts?.map((p) => p.id)).toEqual(["p1", "p2"]); expect(q5.parts?.[0].points).toBe(4); expect(q5.parts?.[1].reference).toContain("缺页次数反而增加"); expect(q5.status).toBe("ready");
  });
  it("候选题干不再混入题型标签与选项标记", () => {
    expect(byNo("2").stem).not.toContain("【多选题】");
    expect(byNo("4").stem).not.toContain("【简答题】");
  });
  it("原文证据带行号且角色为题目卷", () => {
    const q = byNo("1"); expect(q.sourceSpans.length).toBeGreaterThan(0); expect(q.sourceSpans[0].lineStart).toBeGreaterThan(0); expect(q.sourceSpans[0].role).toBe("questions");
  });
  it("规范化：选择题与主观题结构", () => {
    const norm = normalizeCandidates(result.candidates);
    expect(norm.errors).toEqual([]);
    expect(norm.questions).toHaveLength(5);
    const q4 = norm.questions.find((q) => q.id === "4")!;
    expect(q4.subjective?.version).toBe(1); expect(q4.subjective?.rubric).toHaveLength(2); expect(q4.subjective?.maxScore).toBe(4);
    expect(q4.referenceStatus).toBeUndefined();
    const q2 = norm.questions.find((q) => q.id === "2")!; expect(q2.choices.map((c) => c.letter)).toEqual(["A", "B", "C", "D"]); expect(q2.answer).toBe("ABD");
  });
});

describe("配对、缺失与冲突", () => {
  it("题干卷与独立答案卷按题号配对，大小写及解析", () => {
    const questions = documentFromSource({ text: "一、单选题\n1. 1+1=?\nA. 1\nB. 2\n2. 2+2=?\nA. 3\nB. 4\n", title: "题.md" });
    const answers = documentFromSource({ text: "一、单选题\n1. 答案：b\n解析：基础加法。\n2. 答案：B\n", title: "答.md", role: "answers" });
    const r = recognizeDocument(questions, { answerSheet: answers });
    expect(r.candidates.every((c) => c.answer === "B")).toBe(true);
    expect(r.candidates[0].explanation).toContain("基础加法");
    expect(r.candidates[0].answerEvidence?.[0].role).toBe("answers");
    expect(r.candidates.every((c) => c.status === "ready")).toBe(true);
  });
  it("文末参考答案大节也能配对", () => {
    const d = documentFromSource({ text: "1. 2+2=?\nA. 3\nB. 4\n2. 3+3=?\nA. 6\nB. 7\n## 参考答案\n1. B\n2. A\n", title: "卷.txt" });
    const r = recognizeDocument(d);
    expect(r.candidates.map((c) => c.answer)).toEqual(["B", "A"]);
  });
  it("答案卷同题号两次出现标为冲突且 blocked", () => {
    const questions = documentFromSource({ text: "1. 下列说法正确的是\nA. 甲\nB. 乙\n", title: "题.txt" });
    const answers = documentFromSource({ text: "1. A\n1. B\n", title: "答.txt", role: "answers" });
    const r = recognizeDocument(questions, { answerSheet: answers });
    expect(r.candidates[0].status).toBe("blocked");
    expect(r.candidates[0].issues.some((i) => i.code === "answer-conflict")).toBe(true);
    expect(normalizeCandidates(r.candidates).questions).toHaveLength(0);
  });
  it("答案卷多余条目进入 unattached 并提示未匹配", () => {
    const questions = documentFromSource({ text: "1. 1+1=?\nA. 1\nB. 2\n", title: "题.txt" });
    const answers = documentFromSource({ text: "1. B\n9. C\n", title: "答.txt", role: "answers" });
    const r = recognizeDocument(questions, { answerSheet: answers });
    expect(r.unattached.some((u) => u.reason.includes("未匹配"))).toBe(true);
  });
  it("缺少答案保持 needs_review，显式声明无参考答案后可 ready", () => {
    const d = doc("1. 【简答题】简述 TCP 三次握手。\n");
    const c = recognizeDocument(d).candidates[0];
    expect(c.answerPresence).toBe("not_found"); expect(c.status).toBe("needs_review");
    expect(normalizeCandidates([c]).questions).toHaveLength(0);
    c.answerPresence = "declared_none"; c.confirmed = true; evaluateCandidate(c);
    expect(c.status).toBe("ready"); expect(normalizeCandidates([c]).questions[0].referenceStatus).toBe("missing");
  });
  it("无题型线索标为 blocked，推测题型需确认", () => {
    const blocked = recognizeDocument(doc("1. 随便写一点没有线索的话。\n答案：略\n")).candidates[0];
    expect(blocked.type).toBe(""); expect(blocked.status).toBe("blocked");
    const guessed = recognizeDocument(doc("1. 以下哪种是排序算法？\nA. 冒泡\nB. 数组\n答案：A\n")).candidates[0];
    expect(guessed.type).toBe("single"); expect(guessed.issues.some((i) => i.code === "guessed-type")).toBe(true); expect(guessed.status).toBe("needs_review");
    expect(normalizeCandidates([guessed]).questions).toHaveLength(0);
    guessed.confirmed = true; evaluateCandidate(guessed);
    expect(guessed.status).toBe("ready");
  });
  it("题号重复标为 blocked", () => {
    const r = recognizeDocument(doc("1. 【判断题】A 对。\n参考答案：对\n1. 【判断题】B 错。\n参考答案：错\n"));
    expect(r.candidates.every((c) => c.status === "blocked" && c.issues.some((i) => i.code === "duplicate-number"))).toBe(true);
  });
  it("无题号资料不制造候选，原文全部待归属", () => {
    const r = recognizeDocument(doc("这是一篇普通的说明文字，没有任何题号。", "note.txt"));
    expect(r.candidates).toHaveLength(0); expect(r.issues.some((i) => i.code === "no-questions")).toBe(true); expect(r.unattached.length).toBeGreaterThan(0);
  });
});

describe("表格、JSON 与 HTML 导入", () => {
  it("CSV 表头映射、多选答案、小问与未知列提示", () => {
    const csv = "题号,题型,题干,选项,参考答案,难度,备注\n1,单选题,1+1=?,A. 1|B. 2|C. 3,B,2,送分\n2,多选题,选出偶数," + '"A. 2\nB. 3\nC. 4"'+ ',"A,C",,不要漏\n3,简答题,简述栈和队列区别,,参考答案略,,';
    const d = documentFromSource({ text: csv, title: "题库.csv" });
    expect(d.format).toBe("csv");
    const r = recognizeDocument(d);
    expect(r.issues.some((i) => i.code === "unknown-columns" && i.message.includes("备注"))).toBe(true);
    expect(r.candidates).toHaveLength(3);
    const [q1, q2, q3] = r.candidates;
    expect(q1.type).toBe("single"); expect(q1.answer).toBe("B"); expect(q1.choices).toEqual(["1", "2", "3"]); expect(q1.extra).toEqual({ 备注: "送分" });
    expect(q2.type).toBe("multi"); expect(q2.answer).toBe("AC"); expect(q2.original?.choices).toHaveLength(3);
    expect(q3.type).toBe("short_answer"); expect(q3.answerPresence).toBe("found"); expect(q3.status).toBe("ready");
    expect(normalizeCandidates(r.candidates).questions).toHaveLength(3);
  });
  it("TSV 与 JSON 对象数组都能识别", () => {
    const tsv = "题号\t题型\t题干\t选项\t答案\n1\t判断题\t天是蓝的\t\t对\n";
    const t = recognizeDocument(documentFromSource({ text: tsv, title: "q.tsv" })).candidates[0];
    expect(t.type).toBe("truefalse"); expect(t.answer).toBe("A"); expect(t.choices).toEqual(["正确", "错误"]); expect(t.status).toBe("ready");
    const json = JSON.stringify([{ 题号: "1", 题型: "单选题", 题干: "1+1=?", 选项: "A. 1|B. 2", 答案: "B" }]);
    const j = recognizeDocument(documentFromSource({ text: json, title: "q.json" })).candidates[0];
    expect(j.answer).toBe("B"); expect(j.status).toBe("ready");
  });
  it("表格缺题干列不产题，空行/空题干进入未归属", () => {
    expect(recognizeDocument(documentFromSource({ text: "编号,答案\n1,A\n", title: "x.csv" })).candidates).toHaveLength(0);
    const r = recognizeDocument(documentFromSource({ text: "题号,题干,题型,答案\n1,,判断题,对\n2,天是蓝的,判断题,对\n", title: "x.csv" }));
    expect(r.candidates).toHaveLength(1);
    expect(r.unattached.some((u) => u.reason.includes("缺少题干"))).toBe(true);
  });
  it("HTML 题型文本可识别", () => {
    const r = recognizeDocument(documentFromSource({ text: "<html><body><p>1. 【判断题】地球是圆的。</p><p>参考答案：对</p></body></html>", title: "page.html" }));
    expect(r.candidates).toHaveLength(1); expect(r.candidates[0].type).toBe("truefalse"); expect(r.candidates[0].answer).toBe("A");
  });
});

describe("校对与提交工作区", () => {
  function memoryStorage(): WorkspaceStorage & { data: string | null } {
    return { data: null, async load() { return this.data; }, async save(json: string) { this.data = json; } };
  }
  it("持久化失败会向调用方抛错，不再静默吞掉", async () => {
    const storage: WorkspaceStorage = { async load() { return null; }, async save() { throw new Error("磁盘已满"); } };
    const ws = await ImportWorkspace.open(storage, () => 1000);
    await expect(ws.newSession("测试")).rejects.toThrow("磁盘已满");
  });
  it("编辑、确认、忽略、撤销与持久化恢复", async () => {
    const storage = memoryStorage();
    const ws = await ImportWorkspace.open(storage, () => 1000);
    const s = await ws.newSession("测试");
    await ws.addSource(s.id, { text: "1. 【单选题】1+1=?\nA. 1\nB. 2\n答案：A\n2. 以下哪个是排序算法？\nA. 冒泡\nB. 数组\n答案：A\n", title: "x.md" });
    expect(s.candidates).toHaveLength(2);
    const guessed = s.candidates[1]; expect(guessed.status).toBe("needs_review");
    await ws.confirmCandidate(s.id, guessed.id);
    expect(s.candidates[1].status).toBe("ready");
    await ws.updateCandidate(s.id, s.candidates[0].id, { stem: "1+1 等于几？" });
    expect(s.candidates[0].stem).toBe("1+1 等于几？"); expect(s.candidates[0].editedFields).toContain("stem");
    const before = s.candidates[1].status;
    // 一次 update 自己压了一张历史，所以先更新后再 undo 会回到“更新前”而不是更早；这里验证 undo 恢复上一动作。
    await ws.undo(s.id); expect(s.candidates[0].stem).toContain("1+1=?");
    await ws.setCandidateStatus(s.id, guessed.id, "ignored"); expect(s.candidates.find((c) => c.id === guessed.id)!.status).toBe("ignored");
    await ws.undo(s.id); expect(s.candidates.find((c) => c.id === guessed.id)!.status).toBe(before);
    const reopened = await ImportWorkspace.open(storage, () => 2000);
    expect(reopened.active?.candidates).toHaveLength(2); expect(reopened.active?.documents).toHaveLength(1);
  });
  it("提交生成新题库，追加保留旧题，幂等保护阻止重复提交", async () => {
    const ws = new ImportWorkspace(null, () => 5000);
    const s = await ws.newSession("导入练习");
    await ws.addSource(s.id, { text: mixed, title: "练习.md" });
    const vault = blankVault(1000);
    const out = await ws.commit(s.id, vault, { now: 5000 });
    expect("nextVault" in out).toBe(true);
    if (!("nextVault" in out)) return;
    expect(out.nextVault.banks).toHaveLength(1); expect(out.changes.added).toHaveLength(5);
    const bank = findBank(out.nextVault, out.targetBankUid)!;
    expect(bank.questions.filter((q) => q.deletedAt === undefined)).toHaveLength(5);
    expect(bank.questions.some((q) => q.id.startsWith("IMP-"))).toBe(true);
    // 相同内容再次 commit 被幂等保护拦截
    const again = await ws.commit(s.id, out.nextVault, { now: 6000 });
    expect("error" in again && again.error.includes("已经提交过")).toBe(true);
    // 新会话追加到同一题库：题号生成不冲突且保留旧题
    const s2 = await ws.newSession("追加");
    await ws.addSource(s2.id, { text: "1. 【判断题】栈是后进先出。\n参考答案：对\n", title: "追加.md" });
    const add = await ws.commit(s2.id, out.nextVault, { bankUid: out.targetBankUid, now: 7000 });
    expect("nextVault" in add).toBe(true);
    if (!("nextVault" in add)) return;
    const bank2 = findBank(add.nextVault, out.targetBankUid)!;
    expect(bank2.questions.filter((q) => q.deletedAt === undefined)).toHaveLength(6);
    expect(new Set(bank2.questions.map((q) => q.id)).size).toBe(6);
  });
  it("候选编辑校验：单选题多字母字母越界都阻止提交", () => {
    const c: CandidateQuestion = {
      id: "x", number: "1", type: "single", stem: "题目", choices: ["a", "b"], answer: "AB", answerPresence: "found", sourceSpans: [], status: "needs_review", issues: [],
    };
    expect(candidateToQuestion(c).question).toBeUndefined();
    c.type = "multi"; expect(candidateToQuestion(c).question?.answer).toBe("AB");
    c.answer = "AZ"; expect(candidateToQuestion(c).question).toBeUndefined();
    c.type = "single"; c.answer = "AB"; c.choices = ["a", "b", "c", "d"]; expect(normalizeCandidates([c]).errors[0].message).toContain("一个选项");
  });
});
