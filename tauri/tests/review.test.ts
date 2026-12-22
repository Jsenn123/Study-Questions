import { describe, expect, it } from "vitest";
import {
  REVIEW_INTERVALS, addLocalDays, applyObjectiveOutcome, applyProgrammingAssessment, dueRecords,
  includeInReview, isDue, localDateKey, type MasteryRecord,
} from "../src/review";

// 本地正午构造，避免测试运行机时区导致日期偏移。
const day = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h, 0, 0).getTime();

describe("自然日复习调度", () => {
  it("使用本地日历日期，月初、年末跨日不依赖 UTC", () => {
    expect(localDateKey(day(2026, 3, 1, 0))).toBe("2026-03-01");
    expect(addLocalDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addLocalDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addLocalDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("首次答对后间隔依次 1、3、7 天，第四次进入掌握并 14 天后回访", () => {
    let rec: MasteryRecord | null = null;
    let now = day(2026, 6, 1);
    for (let i = 0; i < 3; i += 1) {
      rec = applyObjectiveOutcome(rec, "q", "bank", true, now);
      expect(rec.state).toBe("review");
      expect(rec.correctStreak).toBe(i + 1);
      expect(rec.nextReviewDate).toBe(addLocalDays(localDateKey(now), REVIEW_INTERVALS[i]));
      const [y, m, d] = rec.nextReviewDate.split("-").map(Number);
      now = day(y!, m!, d!);
    }
    rec = applyObjectiveOutcome(rec, "q", "bank", true, now);
    expect(rec.state).toBe("mastered");
    expect(rec.correctStreak).toBe(4);
    expect(rec.nextReviewDate).toBe("2026-06-26");
  });

  it("答错归入复习、错误次数累计并清零连胜", () => {
    let rec = applyObjectiveOutcome(null, "q", "bank", true, day(2026, 6, 1));
    rec = applyObjectiveOutcome(rec, "q", "bank", true, day(2026, 6, 2));
    rec = applyObjectiveOutcome(rec, "q", "bank", false, day(2026, 6, 3));
    expect(rec).toMatchObject({ state: "review", wrongCount: 1, correctStreak: 0, nextReviewDate: "2026-06-04" });
    rec = applyObjectiveOutcome(rec, "q", "bank", false, day(2026, 6, 4));
    expect(rec).toMatchObject({ wrongCount: 2, correctStreak: 0, nextReviewDate: "2026-06-05" });
  });

  it("已掌握题再答对只延后 14 天维护，不增加连胜，也不清空历史笔记", () => {
    const base = { ...applyObjectiveOutcome(null, "q", "bank", true, day(2026, 6, 1)), state: "mastered" as const, correctStreak: 4, nextReviewDate: "2026-06-15", notes: "边界看漏", errorCause: "审题错误" as const };
    const rec = applyObjectiveOutcome(base, "q", "bank", true, day(2026, 6, 10));
    expect(rec).toMatchObject({ state: "mastered", correctStreak: 4, nextReviewDate: "2026-06-24", notes: "边界看漏", errorCause: "审题错误" });
    expect(rec.lastAnsweredAt).toBe(day(2026, 6, 10));
  });

  it("已掌握的题目答错后降回复习，仍保留累计错误次数", () => {
    const base = { ...applyObjectiveOutcome(null, "q", "bank", false, day(2026, 6, 1)), state: "mastered" as const, correctStreak: 4 };
    const rec = applyObjectiveOutcome(base, "q", "bank", false, day(2026, 6, 10));
    expect(rec).toMatchObject({ state: "review", correctStreak: 0, wrongCount: 2, nextReviewDate: "2026-06-11" });
  });

  it("编程题自评与客观题独立：待复习次日，已掌握十四天，不因自评伪造正确次数", () => {
    const reviewed = applyProgrammingAssessment(null, "code", "bank", "review", day(2026, 6, 1));
    expect(reviewed).toMatchObject({ state: "review", correctStreak: 0, wrongCount: 0, nextReviewDate: "2026-06-02" });
    const mastered = applyProgrammingAssessment(reviewed, "code", "bank", "mastered", day(2026, 6, 2));
    expect(mastered).toMatchObject({ state: "mastered", correctStreak: 1, wrongCount: 0, nextReviewDate: "2026-06-16" });
  });

  it("显式加入复习当天到期，due 只返回到期条目并稳定去重排序", () => {
    const a = includeInReview(null, "a", "bank-b", day(2026, 6, 10));
    const b = applyObjectiveOutcome(null, "b", "bank-a", true, day(2026, 6, 8));
    const later = applyObjectiveOutcome(null, "c", "bank-a", true, day(2026, 6, 10));
    const duplicate = includeInReview(null, "a", "bank-b", day(2026, 6, 10));
    expect(isDue(a, day(2026, 6, 10))).toBe(true);
    expect(isDue(later, day(2026, 6, 10))).toBe(false);
    const due = dueRecords([later, duplicate, b, a], day(2026, 6, 10));
    expect(due.map((r) => r.questionUid)).toEqual(["b", "a"]);
    expect(due.find((r) => r.questionUid === "a")).toMatchObject({ bankUid: "bank-b" });
  });
});
