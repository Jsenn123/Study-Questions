/**
 * 在线刷题 —— 共享类型定义
 *
 * 数据模型与早期本地 Markdown 题库格式保持兼容，字段名一一对应：
 * 题库 { title, questions }，题目 { id, type, stem, choices, answer, explanation }。
 */

/** 内部已知的七种题型（界面、筛选、统计都按这个顺序展示）。 */
export const KNOWN_TYPES = [
  "single",
  "multi",
  "truefalse",
  "fill",
  "code",
  "codefill",
  "programming",
] as const;

export type KnownQuestionType = (typeof KNOWN_TYPES)[number];

/**
 * 题库里出现的题型标识。解析时无法识别的标签会原样保留，
 * 渲染层走选择题分支并显示原始标签（与原版一致），因此这里允许任意字符串。
 */
export type QuestionType = KnownQuestionType | (string & {});

export interface Choice {
  /** 选项字母，如 "A"。 */
  letter: string;
  /** 选项正文（可能包含行内 Markdown）。 */
  text: string;
}

/** 可选的题库元数据；旧题库没有该字段，解析/导出保持向后兼容。 */
export interface BankMetadata {
  source?: string;
  version?: string;
  tags?: string[];
  description?: string;
}

/** 可选的题目元数据。id 是显式题目 ID，优先于内容指纹用于跨版本关联。 */
export interface QuestionMetadata {
  id?: string;
  tags?: string[];
  difficulty?: number;
  chapter?: string;
}

export interface Question {
  /** 题库中的题号（不含 Q 前缀），字符串形式，错题本按它归档。 */
  id: string;
  type: QuestionType;
  stem: string;
  choices: Choice[];
  answer: string;
  explanation: string;
  /** 仅在 Markdown 显式携带元数据时出现。 */
  meta?: QuestionMetadata;
}

export interface Bank {
  title: string;
  questions: Question[];
  /** 仅在 Markdown 显式携带元数据时出现。 */
  metadata?: BankMetadata;
}

/** 刷题模式：即时（每题作答后揭示）| 考试（交卷后统一揭示）。 */
export type QuizMode = "instant" | "batch";

export type ViewName = "home" | "quiz" | "result";

export type Theme = "light" | "dark";

export type ReviewFilter = "all" | "correct" | "wrong" | "skipped";

/** 单个题库的错题与收藏记录；以题号字符串存储，与数组下标无关。 */
export interface MistakeRecord {
  wrong: string[];
  starred: string[];
}

/** 错题本整体结构：{ [题库标题]: { wrong: string[], starred: string[] } }。 */
export type MistakeData = Record<string, MistakeRecord>;
