/** 本地自然日复习调度：纯函数、时钟显式传入，便于跨时区和重启回归。 */
export type MasteryState = "review" | "mastered";
export type ErrorCause = "概念不清" | "审题错误" | "计算失误" | "记忆遗漏" | "";

export interface MasteryRecord {
  questionUid: string;
  bankUid: string;
  state: MasteryState;
  wrongCount: number;
  correctStreak: number;
  lastAnsweredAt: number;
  nextReviewDate: string;
  notes: string;
  errorCause: ErrorCause;
  updatedAt: string;
}

export const REVIEW_INTERVALS = [1, 3, 7, 14] as const;
export const ERROR_CAUSES: ErrorCause[] = ["", "概念不清", "审题错误", "计算失误", "记忆遗漏"];

/** 使用本地日历字段，而不是 UTC 的 toISOString，避免东八区凌晨错到前一天。 */
export function localDateKey(timestamp: number | Date): string {
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addLocalDays(dayKey: string, days: number): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  return localDateKey(new Date(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days, 12, 0, 0));
}

function baseRecord(existing: MasteryRecord | null, questionUid: string, bankUid: string, now: number): MasteryRecord {
  return existing ? { ...existing } : {
    questionUid, bankUid, state: "review", wrongCount: 0, correctStreak: 0,
    lastAnsweredAt: now, nextReviewDate: localDateKey(now), notes: "", errorCause: "", updatedAt: new Date(now).toISOString(),
  };
}

/** 六类客观题事件：错题次日；连续答对依次 1/3/7/14 天，第四次掌握后进入 14 天维护。 */
export function applyObjectiveOutcome(
  existing: MasteryRecord | null,
  questionUid: string,
  bankUid: string,
  correct: boolean,
  now: number,
): MasteryRecord {
  const rec = baseRecord(existing, questionUid, bankUid, now);
  const today = localDateKey(now);
  rec.lastAnsweredAt = now;
  rec.updatedAt = new Date(now).toISOString();
  if (!correct) {
    rec.state = "review";
    rec.wrongCount += 1;
    rec.correctStreak = 0;
    rec.nextReviewDate = addLocalDays(today, 1);
    return rec;
  }
  if (existing?.state === "mastered") {
    rec.state = "mastered";
    rec.nextReviewDate = addLocalDays(today, 14);
    return rec;
  }
  rec.correctStreak += 1;
  if (rec.correctStreak >= 4) {
    rec.state = "mastered";
    rec.nextReviewDate = addLocalDays(today, 14);
  } else {
    rec.state = "review";
    rec.nextReviewDate = addLocalDays(today, REVIEW_INTERVALS[rec.correctStreak - 1] ?? 14);
  }
  return rec;
}

/** 编程题只能显式自评；“仍需复习”每次从新的次日开始，待自评不调用本函数。 */
export function applyProgrammingAssessment(
  existing: MasteryRecord | null,
  questionUid: string,
  bankUid: string,
  outcome: "review" | "mastered",
  now: number,
): MasteryRecord {
  const rec = baseRecord(existing, questionUid, bankUid, now);
  rec.lastAnsweredAt = now;
  rec.updatedAt = new Date(now).toISOString();
  if (outcome === "mastered") {
    rec.state = "mastered";
    rec.correctStreak = Math.max(1, rec.correctStreak + 1);
    rec.nextReviewDate = addLocalDays(localDateKey(now), 14);
  } else {
    rec.state = "review";
    rec.correctStreak = 0;
    rec.nextReviewDate = addLocalDays(localDateKey(now), 1);
  }
  return rec;
}

/** 只在用户显式点击“加入复习”时调用；当天即到期。 */
export function includeInReview(existing: MasteryRecord | null, questionUid: string, bankUid: string, now: number): MasteryRecord {
  const rec = baseRecord(existing, questionUid, bankUid, now);
  rec.state = "review";
  rec.nextReviewDate = localDateKey(now);
  rec.updatedAt = new Date(now).toISOString();
  return rec;
}

export function isDue(record: MasteryRecord, now: number): boolean {
  return record.nextReviewDate <= localDateKey(now);
}

/** 逾期越久越靠前；同日本地日按 bankUid、questionUid 保证顺序确定且不重复。 */
export function dueRecords(records: Iterable<MasteryRecord>, now: number): MasteryRecord[] {
  const unique = new Map<string, MasteryRecord>();
  for (const rec of records) if (isDue(rec, now)) unique.set(rec.questionUid, rec);
  return [...unique.values()].sort((a, b) =>
    a.nextReviewDate.localeCompare(b.nextReviewDate)
    || a.bankUid.localeCompare(b.bankUid)
    || a.questionUid.localeCompare(b.questionUid));
}
