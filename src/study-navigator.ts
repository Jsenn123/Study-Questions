import type { AnswerState, StoredQuestion } from "./vault";
import { questionTypeMeta } from "./question-types";
import { hasSubjectiveWork } from "./subjective";

/** 答题卡题号的颜色只表达作答结果，不把“当前题”或“已看参考”误当成答对。 */
export type StudyNavigatorStatus = "correct" | "wrong" | "reviewed" | "answered" | "empty";

export interface StudyNavigatorCell {
  status: StudyNavigatorStatus;
  className: string;
  icon: string;
  label: string;
}

type NavigatorQuestion = Pick<StoredQuestion, "type"> & Partial<Pick<StoredQuestion, "stem" | "answer" | "explanation" | "subjective" | "referenceStatus">>;
type NavigatorAnswer = Pick<AnswerState, "value" | "revealed" | "correct" | "referenceViewed"> & Partial<Pick<AnswerState, "subjective" | "selfAssessment">>;

const PRESENTATION: Record<StudyNavigatorStatus, { icon: string; state: string }> = {
  correct: { icon: "✓", state: "回答正确" },
  wrong: { icon: "×", state: "回答错误" },
  reviewed: { icon: "↻", state: "已自评或已看参考" },
  answered: { icon: "•", state: "已填写" },
  empty: { icon: "", state: "未作答" },
};

function hasWork(question: NavigatorQuestion, answer: NavigatorAnswer | undefined): boolean {
  if (!answer) return false;
  if (questionTypeMeta(question.type).input === "longText") {
    return hasSubjectiveWork(question as Pick<StoredQuestion, "stem" | "answer" | "explanation" | "subjective">, { ...(answer.subjective ?? {}), value: answer.value ?? "" });
  }
  return !!answer.value;
}

export function studyNavigatorStatus(
  question: NavigatorQuestion,
  answer: NavigatorAnswer | undefined,
): StudyNavigatorStatus {
  const meta = questionTypeMeta(question.type);
  const answered = hasWork(question, answer);
  // 整套交卷前的临时填写、未揭示的即时题以及仅选中未提交的多选题都不是错题。
  const outcomeVisible = !!answer && (answer.revealed || answer.referenceViewed);
  if (outcomeVisible) {
    if (meta.grading === "self" || meta.grading === "unknown") return "reviewed";
    if (meta.grading === "objective" && (question.referenceStatus === "missing" || (typeof question.answer === "string" && !question.answer.trim()))) return "reviewed";
    if (answer.correct === true) return "correct";
    if (answer.correct === false) return "wrong";
    return answered ? "answered" : "empty";
  }
  return answered ? "answered" : "empty";
}

/** 初次渲染和局部刷新共用同一份状态到 DOM 的映射，避免切题后颜色回到旧值。 */
export function studyNavigatorCell(
  index: number,
  current: boolean,
  question: NavigatorQuestion,
  answer: NavigatorAnswer | undefined,
): StudyNavigatorCell {
  const status = studyNavigatorStatus(question, answer);
  return {
    status,
    className: `${current ? "current " : ""}status-${status}`,
    icon: PRESENTATION[status].icon,
    label: `第 ${index + 1} 题，${PRESENTATION[status].state}`,
  };
}
