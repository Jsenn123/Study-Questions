import { describe, expect, it } from "vitest";
import type { AnswerState, StoredQuestion } from "../src/vault";
import { studyNavigatorCell, studyNavigatorStatus } from "../src/study-navigator";

type Answer = Pick<AnswerState, "value" | "revealed" | "correct" | "referenceViewed">;
const question = (type: string): Pick<StoredQuestion, "type"> => ({ type });
const answer = (overrides: Partial<Answer> = {}): Answer => ({
  value: "B", revealed: true, correct: false, referenceViewed: false, ...overrides,
});

describe("答题卡结果状态", () => {
  it("揭示后的客观错题显示红色与错误图标，即使已经切到别的题", () => {
    const cell = studyNavigatorCell(7, false, question("single"), answer());
    expect(cell).toEqual({ status: "wrong", className: "status-wrong", icon: "×", label: "第 8 题，回答错误" });
  });

  it("当前题保留结果颜色：答错是红色、答对是绿色，同时标记 current", () => {
    expect(studyNavigatorCell(0, true, question("single"), answer())).toMatchObject({
      status: "wrong", className: "current status-wrong", icon: "×",
    });
    expect(studyNavigatorCell(0, true, question("truefalse"), answer({ value: "A", correct: true }))).toMatchObject({
      status: "correct", className: "current status-correct", icon: "✓",
    });
  });

  it("揭示后的客观答对题显示绿色；多选题全部选对同样成立", () => {
    const single = studyNavigatorCell(1, false, question("single"), answer({ value: "A", correct: true }));
    const multi = studyNavigatorCell(2, false, question("multi"), answer({ value: "AC", correct: true }));
    expect(single).toEqual({ status: "correct", className: "status-correct", icon: "✓", label: "第 2 题，回答正确" });
    expect(multi.status).toBe("correct");
    expect(multi.icon).toBe("✓");
  });

  it("揭示后的客观题缺少布尔判定时保持中性，不冒用红色", () => {
    expect(studyNavigatorStatus(question("fill"), answer({ value: "答案", correct: null }))).toBe("answered");
    expect(studyNavigatorStatus(question("codefill"), answer({ value: "[\"A\"]", correct: null }))).toBe("answered");
  });

  it("整套交卷前只表示已填写，不提前报错或报对", () => {
    const pendingWrong = studyNavigatorCell(4, false, question("single"), answer({ revealed: false }));
    const pendingMulti = studyNavigatorCell(5, false, question("multi"), answer({ value: "AB", revealed: false, correct: null }));
    expect(pendingWrong).toMatchObject({ status: "answered", className: "status-answered", icon: "•" });
    expect(pendingMulti).toMatchObject({ status: "answered", className: "status-answered", icon: "•" });
  });

  it("未填写和空答案不计已答；填写后即使未揭示也有已填写标记", () => {
    expect(studyNavigatorCell(8, false, question("fill"), undefined)).toEqual({
      status: "empty", className: "status-empty", icon: "", label: "第 9 题，未作答",
    });
    expect(studyNavigatorStatus(question("fill"), answer({ value: "", revealed: false, correct: null }))).toBe("empty");
    expect(studyNavigatorStatus(question("fill"), answer({ value: "LIFO", revealed: false, correct: null }))).toBe("answered");
  });

  it("编程题自评或看参考后使用中性回顾标识，不被误报为答错或答对", () => {
    const reviewed = studyNavigatorCell(10, false, question("programming"), answer({ revealed: false, correct: null, referenceViewed: true }));
    expect(reviewed).toEqual({ status: "reviewed", className: "status-reviewed", icon: "↻", label: "第 11 题，已自评或已看参考" });
    expect(studyNavigatorStatus(question("programming"), answer({ revealed: true, correct: null }))).toBe("reviewed");
    expect(studyNavigatorStatus(question("programming"), answer({ revealed: false, correct: false }))).toBe("answered");
  });
});
