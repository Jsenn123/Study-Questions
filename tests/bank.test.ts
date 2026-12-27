import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  TYPE_CN,
  TYPE_MAP,
  TYPE_ORDER,
  bankStats,
  checkAnswer,
  countBlanks,
  matchUnorderedBlanks,
  normalizeChoiceLetters,
  parseBank,
  parseBankDetailed,
  parseQBlock,
  serializeBank,
} from "../src/bank";
import type { Bank, Question } from "../src/types";

const samplePath = fileURLToPath(new URL("../md/sample.md", import.meta.url));
const fullBankPath = fileURLToPath(new URL("../md/软件测试题库.md", import.meta.url));
const sampleText = readFileSync(samplePath, "utf8");
const fullBankText = readFileSync(fullBankPath, "utf8");

function makeQ(over: Partial<Question>): Question {
  return {
    id: "1",
    type: "fill",
    stem: "___ ___",
    choices: [],
    answer: "a || b",
    explanation: "",
    ...over,
  };
}

describe("parseBank / 示例题库", () => {
  const bank = parseBank(sampleText);

  it("解析标题与全部 15 道题", () => {
    expect(bank.title).toBe("示例题库");
    expect(bank.questions).toHaveLength(15);
    expect(bank.questions.map((q) => q.id)).toEqual(Array.from({ length: 15 }, (_, i) => String(i + 1)));
  });

  it("严格解析时示例题库没有错误或警告", () => {
    expect(parseBankDetailed(sampleText).diagnostics).toEqual([]);
  });

  it("识别全部 13 种题型及别名：旧 7 类顺序不变，六类主观题追加在后", () => {
    expect(bank.questions.map((q) => q.type)).toEqual([
      "single",
      "multi",
      "truefalse",
      "fill",
      "fill",
      "fill",
      "code",
      "codefill",
      "programming",
      "short_answer",
      "essay",
      "application",
      "calculation",
      "case_analysis",
      "term_explanation",
    ]);
    expect(TYPE_MAP["单选"]).toBe("single");
    expect(TYPE_MAP["代码选择"]).toBe("code");
    expect(TYPE_MAP["codechoice"]).toBe("code");
    expect(TYPE_MAP["codefill"]).toBe("codefill");
    expect(TYPE_MAP["code"]).toBe("code");
    expect(TYPE_CN.code).toBe("代码选择");
    expect(TYPE_MAP["短答"]).toBeUndefined();
    expect(TYPE_MAP["简答"]).toBe("short_answer");
    expect(TYPE_MAP["名词解释"]).toBe("term_explanation");
    expect(TYPE_MAP["案例"]).toBeUndefined();
    expect(TYPE_MAP["案例分析"]).toBe("case_analysis");
    expect(TYPE_ORDER).toEqual([
      "single",
      "multi",
      "truefalse",
      "fill",
      "code",
      "codefill",
      "programming",
      "short_answer",
      "essay",
      "application",
      "calculation",
      "case_analysis",
      "term_explanation",
    ]);
  });

  it("解析选择题选项、答案与解析", () => {
    const q1 = bank.questions[0]!;
    expect(q1.answer).toBe("B");
    expect(q1.choices).toEqual([
      { letter: "A", text: '`"null"`' },
      { letter: "B", text: '`"object"`' },
      { letter: "C", text: '`"undefined"`' },
      { letter: "D", text: "抛出 TypeError" },
    ]);
    expect(q1.stem).toBe("JavaScript 中 `typeof null` 的返回值是？");
    expect(q1.explanation).toContain("历史遗留问题");
    expect(q1.explanation).not.toContain("---");

    const q2 = bank.questions[1]!;
    expect(q2.type).toBe("multi");
    expect(q2.answer).toBe("ACD");
    expect(q2.choices).toHaveLength(4);
    expect(q2.explanation).toContain("| 301 | 永久重定向 | 重定向 |");
  });

  it("判断题未写选项时补默认的 正确 / 错误", () => {
    const q3 = bank.questions[2]!;
    expect(q3.type).toBe("truefalse");
    expect(q3.stem).toBe("Python 中的元组（tuple）是不可变类型。");
    expect(q3.choices).toEqual([
      { letter: "A", text: "正确" },
      { letter: "B", text: "错误" },
    ]);
    expect(q3.answer).toBe("A");
  });

  it("填空题保留题干全部正文与标准答案", () => {
    const q4 = bank.questions[3]!;
    expect(q4.stem).toContain("创建一个空字典可以写作 ___");
    expect(q4.answer).toBe("{}/dict()");
    expect(q4.choices).toEqual([]);

    const q6 = bank.questions[5]!;
    expect(q6.answer).toBe("快速排序/quicksort || 归并排序/mergesort || 堆排序/heapsort");
    expect(q6.stem).toContain("（填写顺序不限）");
  });

  it("代码选择题保留围栏代码与选项", () => {
    const q7 = bank.questions[6]!;
    expect(q7.type).toBe("code");
    expect(q7.stem).toContain("```java");
    expect(q7.stem).toContain("public class Main");
    expect(q7.stem).not.toContain("A. 30");
    expect(q7.choices.map((c) => c.letter)).toEqual(["A", "B", "C", "D"]);
    expect(q7.choices[1]).toEqual({ letter: "B", text: "1020" });
    expect(q7.answer).toBe("B");
  });

  it("代码填空题题干含代码围栏，答案为单行代码", () => {
    const q8 = bank.questions[7]!;
    expect(q8.type).toBe("codefill");
    expect(q8.stem).toContain("content = ____");
    expect(q8.answer).toBe("f.read()");
    expect(q8.explanation).toContain("readlines");
  });

  it("编程题答案是完整围栏代码块且解析完整保留", () => {
    const q9 = bank.questions[8]!;
    expect(q9.type).toBe("programming");
    expect(q9.answer.startsWith("```python")).toBe(true);
    expect(q9.answer).toContain("def is_palindrome(s):");
    expect(q9.answer.endsWith("```")).toBe(true);
    expect(q9.explanation).toContain("自评题型");
    expect(q9.stem).toContain("回文");
  });

  it("序列化后再解析与原对象完全一致", () => {
    const again = parseBank(serializeBank(bank));
    expect(again).toEqual(bank);
    expect(serializeBank(bank)).toContain("# 示例题库");
    expect(serializeBank(bank)).toContain("## Q7 [代码选择]");
    // 判断题默认选项不回写
    const tfSection = serializeBank(bank).split("## Q3 [判断]")[1]!.split("## Q4")[0]!;
    expect(tfSection).not.toContain("A. 正确");
    expect(tfSection).toContain("**答案：** A");
  });
});

describe("parseBank / 真实 188 题题库", () => {
  const bank = parseBank(fullBankText);

  it("题数与题型分布正确", () => {
    expect(bank.questions).toHaveLength(188);
    const counts: Record<string, number> = {};
    for (const q of bank.questions) counts[q.type] = (counts[q.type] || 0) + 1;
    expect(counts).toEqual({ single: 70, truefalse: 50, fill: 50, programming: 18 });
  });

  it("每题都有题面与标准答案", () => {
    for (const q of bank.questions) {
      expect(q.stem.length, `Q${q.id} stem`).toBeGreaterThan(0);
      expect(q.answer.length, `Q${q.id} answer`).toBeGreaterThan(0);
    }
  });

  it("整库序列化 → 再解析保持稳定", () => {
    const once = serializeBank(bank);
    const again = parseBank(once);
    expect(again).toEqual(bank);
    expect(serializeBank(again)).toBe(once);
  });
});

describe("parseQBlock 边界", () => {
  it("主观题在 JSON 未提供 stem 时读取结构块前的外层正文", () => {
    const parsed = parseBankDetailed(`# 主观题\n\n## Q1 [简答题]\n\n请解释事务隔离级别。\n\n\`\`\`study-subjective\n{"version":1,"answer":"隔离级别用于控制并发事务影响。"}\n\`\`\``);
    expect(parsed.bank.questions[0]?.stem).toBe("请解释事务隔离级别。");
    expect(parsed.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
  });

  it("主观题在外层正文与 JSON 都有 stem 时采用 JSON 并警告", () => {
    const parsed = parseBankDetailed(`# 主观题\n\n## Q1 [简答题]\n\n外层题干。\n\n\`\`\`study-subjective\n{"version":1,"stem":"块内题干","answer":"答案"}\n\`\`\``);
    expect(parsed.bank.questions[0]?.stem).toBe("块内题干");
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ severity: "warning", code: "duplicate-stem" }));
  });

  it("兼容 CRLF、全角标点选项与英文标记", () => {
    const md =
      "# 边界\r\n\r\n## Q01 [single]\r\n题干\r\nA．one\r\nB、two\r\n\r\n**Answer:** B\r\n\r\n**Explanation:**\r\n解析文本\r\n\r\n---\r\n";
    const q = parseQBlock(md.split("\r\n").slice(2).join("\r\n").split("---")[0]!);
    expect(q).not.toBeNull();
    expect(q!.type).toBe("single");
    expect(q!.id).toBe("01");
    expect(q!.choices).toEqual([
      { letter: "A", text: "one" },
      { letter: "B", text: "two" },
    ]);
    expect(q!.answer).toBe("B");
    expect(q!.explanation).toBe("解析文本");
  });

  it("判断题显式给出选项时沿用显式文案", () => {
    const q = parseQBlock("## Q1 [判断]\n下列说法正确吗？\nA. 对\nB. 错\n\n**答案：** A\n");
    expect(q!.choices).toEqual([
      { letter: "A", text: "对" },
      { letter: "B", text: "错" },
    ]);
    expect(q!.stem).toBe("下列说法正确吗？");
  });

  it("未知题型保留原标签与原内容，不猜测选项、不判分", () => {
    const parsed = parseBankDetailed("## Q1 [自定义]\n问题\nA. 甲\nB. 乙\n**答案：** A\n");
    const q = parsed.bank.questions[0]!;
    expect(q!.type).toBe("自定义");
    expect(q!.choices).toEqual([]);
    expect(q!.answer).toBe("A");
    expect(parsed.diagnostics.some((d) => d.code === "unknown-type")).toBe(true);
    expect(checkAnswer(q!, "A")).toBe(false);
  });

  it("标题缺失回退为未命名题库；无标题行不产生题目", () => {
    const bank: Bank = parseBank("没有标题也没有题目\n## 不是题");
    expect(bank.title).toBe("未命名题库");
    expect(bank.questions).toEqual([]);
    expect(parseQBlock("普通文本")).toBeNull();
    expect(parseQBlock("## Q1 没有方括号\n**答案：** A")).toBeNull();
  });

  it("题干里的原始 HTML 保持原样交给渲染层转义", () => {
    const q = parseQBlock("## Q1 [单选]\n<div>哪个是标签？</div>\nA. div\nB. span\n**答案：** A\n");
    expect(q!.stem).toBe("<div>哪个是标签？</div>");
    expect(q!.answer).toBe("A");
  });
});

describe("countBlanks", () => {
  it("统计普通空位", () => {
    expect(countBlanks("Http ___ 是 ___ 方法")).toBe(2);
    expect(countBlanks("content = ____")).toBe(1);
    expect(countBlanks("没有空位")).toBe(0);
    expect(countBlanks("__ 只有两个下划线不算")).toBe(0);
    // 每个连续 3 个及以上下划线都是一处空位
    expect(countBlanks("___a___ 与 ____")).toBe(3);
  });

  it("编号占位符 ___1___ 退化统计", () => {
    expect(countBlanks("___1___ 与 ___2___")).toBe(2);
    expect(countBlanks("___1___ 与 ___")).toBe(1);
    expect(countBlanks("____ 与 ___1___")).toBe(1);
  });
});

describe("checkAnswer", () => {
  const single = makeQ({ type: "single", stem: "?", answer: "B" });
  const multi = makeQ({ type: "multi", stem: "?", answer: "ACD" });
  const judge = makeQ({ type: "truefalse", stem: "?", answer: "A" });
  const singleFill = makeQ({ type: "fill", stem: "___", answer: "{} | dict()" });
  const ordered = makeQ({ type: "fill", stem: "___ ___ ___", answer: "GET | POST | DELETE" });
  const unordered = makeQ({
    type: "fill",
    stem: "___ ___ ___",
    answer: "快速排序/quicksort || 归并排序/mergesort || 堆排序/heapsort",
  });

  it("空答案一律判错", () => {
    for (const u of ["", null, undefined]) {
      expect(checkAnswer(single, u)).toBe(false);
      expect(checkAnswer(singleFill, u)).toBe(false);
      expect(checkAnswer(ordered, u)).toBe(false);
    }
  });

  it("单选与判断题忽略大小写和首尾空白", () => {
    expect(checkAnswer(single, " b ")).toBe(true);
    expect(checkAnswer(single, "A")).toBe(false);
    expect(checkAnswer(judge, "a")).toBe(true);
    expect(checkAnswer(judge, "B")).toBe(false);
  });

  it("多选只看字母集合、顺序无关", () => {
    expect(checkAnswer(multi, "d,c,a")).toBe(true);
    expect(checkAnswer(multi, "cad")).toBe(true);
    expect(normalizeChoiceLetters("d,c,a")).toBe("ACD");
    expect(checkAnswer(multi, "AC")).toBe(false);
    expect(checkAnswer(multi, "ACDD")).toBe(false);
    expect(checkAnswer(multi, "ABCD")).toBe(false);
  });

  it("单空填空支持 | 多写法且忽略大小写", () => {
    expect(checkAnswer(singleFill, "{}")).toBe(true);
    expect(checkAnswer(singleFill, "dict()")).toBe(true);
    expect(checkAnswer(singleFill, " DICT() ")).toBe(true);
    expect(checkAnswer(singleFill, "set()")).toBe(false);
  });

  it("单空填空的 / 备选答案逐项判对，同时保留其他空与错误输入", () => {
    const alternatives = makeQ({ type: "fill", stem: "___", answer: "O(n log n)/线性对数阶 | 登录/login" });
    for (const input of ["O(n log n)", "线性对数阶", " login ", "登录"]) {
      expect(checkAnswer(alternatives, input)).toBe(true);
    }
    expect(checkAnswer(alternatives, "O(n)")).toBe(false);
  });

  it("多空填空的每个空独立支持 / 备选答案，有序与乱序均生效", () => {
    const withOptions = makeQ({ type: "fill", stem: "___ ___", answer: "HTTPS/安全超文本传输协议 | 443/四四三" });
    expect(checkAnswer(withOptions, '["HTTPS","443"]')).toBe(true);
    expect(checkAnswer(withOptions, '["安全超文本传输协议","四四三"]')).toBe(true);
    expect(checkAnswer(withOptions, '["HTTPS","80"]')).toBe(false);
    expect(checkAnswer(withOptions, '["安全超文本传输协议"]')).toBe(false);

    const unorderedOptions = makeQ({ type: "fill", stem: "___ ___", answer: "快速排序/quicksort || 堆排序/heapsort" });
    expect(checkAnswer(unorderedOptions, '["heapsort","quicksort"]')).toBe(true);
    expect(checkAnswer(unorderedOptions, '["快速排序","heapsort"]')).toBe(true);
    expect(checkAnswer(unorderedOptions, '["快速排序","快速排序"]')).toBe(false);
  });

  it("多空按序：答案顺序必须与空位对应", () => {
    expect(checkAnswer(ordered, '["GET","POST","DELETE"]')).toBe(true);
    expect(checkAnswer(ordered, '["get", " post ", "delete"]')).toBe(true);
    expect(checkAnswer(ordered, '["POST","GET","DELETE"]')).toBe(false);
    expect(checkAnswer(ordered, '["GET","POST"]')).toBe(false);
    expect(checkAnswer(ordered, '["GET","POST","DELETE","EXTRA"]')).toBe(false);
    expect(checkAnswer(ordered, '["GET","POST","PUT"]')).toBe(false);
    expect(checkAnswer(ordered, '["GET","POST",null]')).toBe(false);
  });

  it("多空乱序：每个空位都可匹配，中英文/任意顺序均可", () => {
    expect(
      checkAnswer(unordered, '["heapsort","快速排序","MergeSort"]'),
    ).toBe(true);
    expect(
      checkAnswer(unordered, '["堆排序","归并排序","快速排序"]'),
    ).toBe(true);
    expect(
      checkAnswer(unordered, '["quicksort","mergesort","heapsort"]'),
    ).toBe(true);
    expect(
      checkAnswer(unordered, '["quicksort","quicksort","mergesort"]'),
    ).toBe(false);
    expect(
      checkAnswer(unordered, '["quicksort","mergesort"]'),
    ).toBe(false);
  });

  it("乱序判分允许重排配对：局部先到先得失败时仍能找到一一配对", () => {
    const q = makeQ({
      answer: "a/b || b",
      stem: "___ ___",
      explanation: "",
    });
    expect(checkAnswer(q, '["b","a"]')).toBe(true);
    expect(checkAnswer(q, '["a","b"]')).toBe(true);
    // 第 1 空接受 a 或 b，第 2 空接受 b，因此两个 b 是合法满分答案
    expect(checkAnswer(q, '["b","b"]')).toBe(true);
    expect(checkAnswer(q, '["a","a"]')).toBe(false);
    expect(checkAnswer(q, '["b","c"]')).toBe(false);
  });

  it("乱序多空：不同空位接受不同写法时，重复填写不能各自命中", () => {
    const q = makeQ({ answer: "x || y", stem: "___ ___" });
    expect(checkAnswer(q, '["x","y"]')).toBe(true);
    expect(checkAnswer(q, '["y","x"]')).toBe(true);
    expect(checkAnswer(q, '["x","x"]')).toBe(false);
    expect(checkAnswer(q, '["y","y"]')).toBe(false);
  });

  it("matchUnorderedBlanks 返回每个输入各自分到的答案槽，供逐空着色复用", () => {
    const accepted = [
      ["快速排序", "quicksort"],
      ["归并排序", "mergesort"],
      ["堆排序", "heapsort"],
    ];
    // 首个快速排序占第 1 槽；第二个快速排序无槽可分 -> -1；堆排序占第 3 槽
    expect(matchUnorderedBlanks(["快速排序", "快速排序", "堆排序"], accepted)).toEqual([0, -1, 2]);
    // 贪心先到先得会失败：b 要改配给第 2 槽，a 才能分到第 1 槽
    expect(matchUnorderedBlanks(["b", "a"], [["a", "b"], ["b"]])).toEqual([1, 0]);
    expect(matchUnorderedBlanks(["b", "b"], [["a", "b"], ["b"]])).toEqual([1, 0]);
    expect(matchUnorderedBlanks(["a", "a"], [["a", "b"], ["b"]])).toEqual([0, -1]);
  });

  it("以 [ 开头但 JSON 非法的多空答案判错", () => {
    expect(checkAnswer(ordered, "[GET, POST, DELETE]")).toBe(false);
    expect(checkAnswer(ordered, '{"0":"GET"}')).toBe(false);
    expect(checkAnswer(ordered, '["GET","POST","DELETE')).toBe(false);
  });

  it("代码填空忽略大小写判分，编程题交给用户自评", () => {
    const codefill = makeQ({ type: "codefill", stem: "____", answer: "f.read()" });
    expect(checkAnswer(codefill, " F.READ() ")).toBe(true);
    expect(checkAnswer(codefill, "f.readline()")).toBe(false);
    const programming = makeQ({
      type: "programming",
      stem: "写代码",
      answer: "```python\ndef f():\n    return 1\n```",
    });
    expect(checkAnswer(programming, "```python\ndef f():\n    return 1\n```")).toBe(false);
    expect(checkAnswer(programming, "```python\ndef f():\n    return 2\n```")).toBe(false);
  });

  it("未知题型不进入自动判分分支", () => {
    const custom = makeQ({ type: "custom", stem: "?", answer: "abc" });
    expect(checkAnswer(custom, "abc")).toBe(false);
    expect(checkAnswer(custom, " ABC ")).toBe(false);
    expect(checkAnswer(custom, "ab")).toBe(false);
  });
});

describe("bankStats", () => {
  it("输出总题数与按固定顺序的题型分布", () => {
    expect(bankStats(parseBank(sampleText))).toBe(
      "15 题 · 单选 1 · 多选 1 · 判断 1 · 填空 3 · 代码选择 1 · 代码填空 1 · 编程 1 · 简答题 1 · 论述题 1 · 应用题 1 · 计算题 1 · 案例分析题 1 · 术语解释题 1",
    );
    expect(bankStats(null)).toBe("0 题");
    expect(bankStats({ questions: [] })).toBe("0 题");
  });
});
