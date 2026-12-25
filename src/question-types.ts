/**
 * 唯一题型能力注册表。
 * 解析、判分、展示、统计、编辑与筛选都从这里取能力，不再各自维护题型名单。
 * 旧七类 ID / 顺序 / 语义保持不变；六类主观题共用 longText + self 能力。
 */
export type GradingMode = "objective" | "self" | "unknown";
export type InputMode = "single" | "multi" | "truefalse" | "fill" | "codefill" | "code" | "longText" | "unknown";

export interface QuestionTypeMeta {
  /** 规范 ID，写入数据与 Markdown。 */
  id: string;
  /** 展示名。 */
  label: string;
  /** 可接受的别名（比较前统一转小写并去掉空白）。 */
  aliases: string[];
  input: InputMode;
  grading: GradingMode;
  /** 稳定展示顺序，从 0 开始。 */
  order: number;
  /** 是否为六类主观题。 */
  subjective: boolean;
}

const OLD_TYPES: QuestionTypeMeta[] = [
  { id: "single", label: "单选", aliases: ["单选", "单选题", "single"], input: "single", grading: "objective", order: 0, subjective: false },
  { id: "multi", label: "多选", aliases: ["多选", "多选题", "multi"], input: "multi", grading: "objective", order: 1, subjective: false },
  { id: "truefalse", label: "判断", aliases: ["判断", "判断题", "truefalse"], input: "truefalse", grading: "objective", order: 2, subjective: false },
  { id: "fill", label: "填空", aliases: ["填空", "填空题", "fill", "blank"], input: "fill", grading: "objective", order: 3, subjective: false },
  { id: "code", label: "代码选择", aliases: ["代码", "代码选择", "代码选择题", "code", "codechoice"], input: "code", grading: "objective", order: 4, subjective: false },
  { id: "codefill", label: "代码填空", aliases: ["代码填空", "代码填空题", "codefill"], input: "codefill", grading: "objective", order: 5, subjective: false },
  { id: "programming", label: "编程", aliases: ["编程", "编程题", "programming"], input: "code", grading: "self", order: 6, subjective: false },
];

const SUBJECTIVE_TYPES: QuestionTypeMeta[] = [
  { id: "short_answer", label: "简答题", aliases: ["简答", "简答题", "short_answer"], input: "longText", grading: "self", order: 7, subjective: true },
  { id: "essay", label: "论述题", aliases: ["论述", "论述题", "essay"], input: "longText", grading: "self", order: 8, subjective: true },
  { id: "application", label: "应用题", aliases: ["应用", "应用题", "application"], input: "longText", grading: "self", order: 9, subjective: true },
  { id: "calculation", label: "计算题", aliases: ["计算", "计算题", "calculation"], input: "longText", grading: "self", order: 10, subjective: true },
  { id: "case_analysis", label: "案例分析题", aliases: ["案例分析", "案例分析题", "case_analysis"], input: "longText", grading: "self", order: 11, subjective: true },
  { id: "term_explanation", label: "术语解释题", aliases: ["术语解释", "名词解释", "术语解释题", "term_explanation"], input: "longText", grading: "self", order: 12, subjective: true },
];

export const QUESTION_TYPE_DEFS: readonly QuestionTypeMeta[] = [...OLD_TYPES, ...SUBJECTIVE_TYPES];

/** 规范化比较键：去首尾空白、去掉内部空白、转小写。 */
export function normalizeTypeLabel(raw: string | null | undefined): string {
  return String(raw ?? "").trim().toLowerCase().replace(/\s+/g, "");
}

const ALIAS_INDEX = new Map<string, QuestionTypeMeta>();
for (const def of QUESTION_TYPE_DEFS) {
  for (const alias of [def.id, def.label, ...def.aliases]) {
    const key = normalizeTypeLabel(alias);
    if (ALIAS_INDEX.has(key) && ALIAS_INDEX.get(key)!.id !== def.id) {
      throw new Error(`题型别名冲突：「${alias}」同时指向 ${ALIAS_INDEX.get(key)!.id} 与 ${def.id}`);
    }
    ALIAS_INDEX.set(key, def);
  }
}

/** 未知标签的保守元信息：只读展示，不进入任何判分或选择题分支。 */
export function unknownTypeMeta(rawType: string): QuestionTypeMeta {
  return { id: rawType, label: rawType || "未知题型", aliases: [], input: "unknown", grading: "unknown", order: Number.MAX_SAFE_INTEGER, subjective: false };
}

export function resolveQuestionType(raw: string | null | undefined): string | null {
  return ALIAS_INDEX.get(normalizeTypeLabel(raw))?.id ?? null;
}

export function questionTypeMeta(type: string | null | undefined): QuestionTypeMeta {
  const def = ALIAS_INDEX.get(normalizeTypeLabel(type));
  if (def) return def;
  // Vault 里可能保存旧版本写入的未知字符串；其 ID 与展示名一致即可。
  return QUESTION_TYPE_DEFS.find((d) => d.id === type) ?? unknownTypeMeta(String(type ?? ""));
}

export function isKnownQuestionType(type: string | null | undefined): boolean {
  return questionTypeMeta(type).grading !== "unknown";
}

export function isSubjectiveType(type: string | null | undefined): boolean {
  return questionTypeMeta(type).subjective;
}

export function isObjectiveType(type: string | null | undefined): boolean {
  return questionTypeMeta(type).grading === "objective";
}

export function isSelfGradedType(type: string | null | undefined): boolean {
  return questionTypeMeta(type).grading === "self";
}

/** 旧名称导出，供既有调用方与测试继续使用；键包含全部中英文别名。 */
export const TYPE_MAP: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const def of QUESTION_TYPE_DEFS) {
    map[def.id] = def.id;
    map[def.label] = def.id;
    for (const alias of def.aliases) map[alias] = def.id;
  }
  return map;
})();

export const TYPE_CN: Record<string, string> = Object.fromEntries(
  QUESTION_TYPE_DEFS.map((d) => [d.id, d.label]),
);

export const TYPE_ORDER: string[] = QUESTION_TYPE_DEFS.map((d) => d.id);

/** 兼容旧的 KnownQuestionType 语义（现在包含六类主观题）。 */
export const KNOWN_TYPE_IDS = TYPE_ORDER;
