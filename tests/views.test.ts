import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseBank } from "../src/bank";
import {
  renderAnswerFeedback, renderCodeFill, renderExplanationBox, renderFill,
  renderOptions, renderProgramming, renderQuestionCard, renderTrueFalse,
} from "../src/question-views";
import type { Question } from "../src/types";

const sampleText = readFileSync(fileURLToPath(new URL("../md/sample.md", import.meta.url)), "utf8");
const bank = parseBank(sampleText);
const [q1, q2, q3, q4, q5, q6, q7, q8, q9] = bank.questions as Question[];

describe("题目卡片与选项状态", () => {
  it("未揭示时只高亮选择，不展示答案或解析", () => {
    const html = renderQuestionCard(q1!, "A", false, { mode: "batch", starred: false, number: 2 });
    expect(html).toContain('class="question-type-tag single">单选</span>');
    expect(html).toContain('class="question-orig-id is-different">原 Q1</span>');
    expect(html).toContain("option-item selected");
    expect(html).not.toContain("correct\">");
    expect(html).not.toContain("explanation-box");
    expect(html.match(/data-action="select-option"/g)).toHaveLength(4);
  });
  it("揭示后标注正确答案、误选与解析", () => {
    const html = renderQuestionCard(q1!, "A", true, { mode: "instant", starred: true, uid: "stable" });
    expect(html).toContain("option-item disabled correct");
    expect(html).toContain("option-item disabled wrong");
    expect(html).toContain("回答错误 · 你的答案：A · 正确答案：B");
    expect(html).toContain("explanation-box");
    expect(html).toContain('data-uid="stable"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("★");
  });
  it("多选即时模式仅在已有选择时提供确认，批量模式不提供", () => {
    expect(renderQuestionCard(q2!, "AC", true, { mode: "instant", starred: false })).not.toContain("confirm-multi");
    expect(renderOptions(q2!, "", false, "instant")).not.toContain("confirm-multi");
    expect(renderOptions(q2!, "AC", false, "instant")).toContain("确认选择（2 项）");
    expect(renderQuestionCard(q2!, "AC", true, { mode: "instant", starred: false })).toContain("回答错误");
    expect(renderQuestionCard(q2!, "AC", false, { mode: "batch", starred: false })).not.toContain("confirm-multi");
  });
  it("同题号顺序时弱化显示 Q1，不重复加「原」前缀", () => {
    const html = renderQuestionCard(q1!, "", false, { mode: "instant", starred: false, number: 1 });
    expect(html).toContain('class="question-orig-id">Q1</span>');
    expect(html).not.toContain("原 Q1");
  });
  it("用户控制的文本作 HTML 转义", () => {
    const q: Question = { ...q1!, stem: "<img src=x onerror=alert(1)>", choices: [{ letter: "A", text: "<script>x</script>" }] };
    const html = renderQuestionCard(q, "", false, { mode: "instant", starred: false });
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>x");
  });
});

describe("判断、填空与代码作答", () => {
  it("判断题揭示后区分正确项与误选项", () => {
    const html = renderTrueFalse(q3!, "B", true);
    expect(html.match(/data-action="select-option"/g)).toHaveLength(2);
    expect(html).toContain("tf-btn disabled correct");
    expect(html).toContain("tf-btn disabled wrong");
  });
  it("单空填空只在即时反馈显示提交，揭示后用标准写法判分", () => {
    expect(renderFill(q4!, "dict()", false, "instant")).toContain("确认提交");
    expect(renderFill(q4!, "dict()", false, "batch")).not.toContain("submit-fill");
    const html = renderFill(q4!, "dict()", true, "instant");
    expect(html).toContain("fill-input correct");
    expect(html).toContain("disabled");
  });
  it("多空填空使用独立输入并逐空保存 JSON 字符串", () => {
    const html = renderFill(q5!, '["GET","","DELETE"]', false, "instant");
    expect(html.match(/data-blank="/g)).toHaveLength(3);
    expect(html).toContain('value="GET"');
    expect(html).toContain('value="DELETE"');
    expect(html).toContain("确认提交");
    expect(renderFill(q5!, "", false, "batch")).not.toContain("submit-fill");
    const unordered = renderFill(q6!, '["快速排序","堆排序","快速排序"]', true, "instant");
    expect(unordered).toMatch(/correct" data-blank="1"/);
    expect(unordered).toMatch(/correct" data-blank="2"/);
    expect(unordered).toMatch(/wrong" data-blank="3"/);
  });
  it("填空属性值和代码 textarea 内容转义，不能闭合标签注入", () => {
    expect(renderFill(q4!, '"><img src=x onerror=alert(1)>', false, "instant")).not.toContain('value=""><img');
    const html = renderCodeFill(q8!, "</textarea><script>alert(1)</script>", false, "instant");
    expect(html).toContain("&lt;/textarea&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("</textarea><script>");
    expect(html).toContain("确认提交");
  });
});

describe("编程题自评与反馈", () => {
  it("提交前不泄露参考解答，揭示后保留自己的代码并提供自评", () => {
    const before = renderProgramming(q9!, "const answer = 42 < 100;", false, "instant");
    const revealed = renderProgramming(q9!, "const answer = 42 < 100;", true, "instant");
    expect(before).not.toContain("ref-solution");
    expect(before).toContain("&lt; 100");
    expect(revealed).toContain('id="fill-answer"');
    expect(revealed).toContain("disabled>");
    expect(revealed).not.toContain('data-action="submit-fill"');
    const card = renderQuestionCard(q9!, "const answer = 42 < 100;", true, { mode: "instant", starred: false, selfAssessment: "mastered" });
    expect(card).toContain("ref-solution");
    expect(card).toContain('data-action="assess-programming" data-kind="mastered" aria-pressed="true"');
    expect(card).toContain('data-kind="review" aria-pressed="false"');
    expect(card).not.toContain("answer-label");
    expect(card).toContain("&lt; 100");
  });
  it("反馈转义动态内容，解析为空时省略", () => {
    const q: Question = { ...q4!, answer: "<b>答案</b>", explanation: "" };
    const html = renderAnswerFeedback(q, "<script>x</script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;答案&lt;/b&gt;");
    expect(html).not.toContain("<script>");
    expect(renderExplanationBox(q)).toBe("");
  });
  it("代码选择题保留围栏语言标记并正常判分", () => {
    const card = renderQuestionCard(q7!, "B", true, { mode: "instant", starred: false });
    expect(card).toContain('language-java');
    expect(card).toContain("question-type-tag code");
    expect(card).toContain("回答正确");
  });
});
