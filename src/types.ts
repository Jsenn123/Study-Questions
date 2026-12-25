/**
 * 在线刷题 —— 共享类型定义
 *
 * 数据模型与早期本地 Markdown 题库格式保持兼容，字段名一一对应：
 * 题库 { title, questions }，题目 { id, type, stem, choices, answer, explanation }。
 */

/** 注册表中的规范题型 ID（展示顺序见 question-types.ts）。 */
export const KNOWN_TYPES = [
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
] as const;

export type KnownQuestionType = (typeof KNOWN_TYPES)[number];

/**
 * 题库里出现的题型标识。解析时无法识别的标签会原样保留并交给
 * question-types.ts 的 unknown 能力处理：只读存档，不进入自动判分。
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
  /** 显式声明“原文无参考答案”。旧题缺省视为已有参考答案。 */
  referenceStatus?: "missing";
  /** 六类主观题的结构化内容：公共材料、评分要点、多小问。 */
  subjective?: SubjectiveContent;
}

/** 一条可勾选的评分要点（只作为自评依据，不冒充系统判分）。 */
export interface RubricCriterion {
  id: string;
  criterion: string;
  /** 可选分值；不填则只勾选不计分。 */
  points?: number;
  note?: string;
}

/** 主观题的一个小问。 */
export interface SubjectivePart {
  id: string;
  prompt: string;
  /** 该小问的参考答案/得分依据。 */
  reference?: string;
  explanation?: string;
  points?: number;
  rubric?: RubricCriterion[];
}

/** 六类主观题共享的结构化内容。 */
export interface SubjectiveContent {
  version: 1;
  /** 案例/背景/共同条件，公共内容只存一份。 */
  material?: string;
  rubric?: RubricCriterion[];
  maxScore?: number;
  parts?: SubjectivePart[];
}

export type SubjectiveSelfAssessment = "pending" | "review" | "mastered";

/** 主观题作答状态（字段均可选，旧数据零迁移）。 */
export interface SubjectiveAnswerFields {
  /** 每个小问独立草稿；单区题使用键 "main"。 */
  parts?: Record<string, string>;
  /** 单区题/整题要点勾选。 */
  rubricChecks?: Record<string, boolean>;
  /** 多小问各自的要点勾选。 */
  partRubricChecks?: Record<string, Record<string, boolean>>;
  /** 多小问阶段性自评。 */
  partAssessments?: Record<string, SubjectiveSelfAssessment>;
  /** 只由带分值勾选项导出的参考自评分。 */
  selfScore?: number;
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
