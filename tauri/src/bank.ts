/** 题库领域逻辑：围栏感知解析、无损导出、判分与空位匹配（纯函数）。 */
import { escapeHtml, normalizeNewlines } from "./markdown";
import type {
  Bank,
  BankMetadata,
  Choice,
  KnownQuestionType,
  Question,
  QuestionMetadata,
  QuestionType,
} from "./types";

export const TYPE_MAP: Record<string, KnownQuestionType> = {
  单选: "single", 多选: "multi", 判断: "truefalse", 填空: "fill",
  代码: "code", 代码选择: "code", 代码填空: "codefill", 编程: "programming",
  single: "single", multi: "multi", truefalse: "truefalse", fill: "fill",
  code: "code", codechoice: "code", codefill: "codefill", programming: "programming",
};

export const TYPE_CN: Record<string, string> = {
  single: "单选", multi: "多选", truefalse: "判断", fill: "填空",
  code: "代码选择", codefill: "代码填空", programming: "编程",
};

export const TYPE_ORDER: KnownQuestionType[] = [
  "single", "multi", "truefalse", "fill", "code", "codefill", "programming",
];

export interface ParseDiagnostic {
  severity: "error" | "warning";
  code: string;
  message: string;
  line: number;
}

export interface ParsedBank {
  bank: Bank;
  diagnostics: ParseDiagnostic[];
}

interface Fence { ch: "`" | "~"; length: number; line: number; }
function fenceAt(line: string): Fence | null {
  const m = line.match(/^\s*(`{3,}|~{3,})/);
  if (!m?.[1]) return null;
  return { ch: m[1][0] as "`" | "~", length: m[1].length, line: 0 };
}

function closesFence(line: string, fence: Fence): boolean {
  const m = line.match(/^\s*(`{3,}|~{3,})\s*$/);
  return !!m?.[1] && m[1][0] === fence.ch && m[1].length >= fence.length;
}

/** 只在围栏外执行回调；未闭合围栏在 EOF 产生带起止行号的诊断。 */
function walkFenced(lines: string[], outside: (line: string, index: number) => void, diagnostics: ParseDiagnostic[]) {
  let open: Fence | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!open) {
      const candidate = fenceAt(line);
      if (candidate) {
        open = { ...candidate, line: i + 1 };
        continue;
      }
      outside(line, i);
    } else if (closesFence(line, open)) {
      open = null;
    }
  }
  if (open) {
    diagnostics.push({
      severity: "error", code: "unclosed-fence",
      message: `代码围栏从第 ${open.line} 行开启但到文件末尾仍未闭合`, line: open.line,
    });
  }
}

function splitList(value: string): string[] {
  return value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}

function parseFrontMatter(lines: string[]): { metadata?: BankMetadata; start: number } {
  if ((lines[0] ?? "").trim() !== "---") return { start: 0 };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if ((lines[i] ?? "").trim() === "---") { end = i; break; }
  }
  if (end < 0) return { start: 0 };
  const metadata: BankMetadata = {};
  for (let i = 1; i < end; i++) {
    const m = (lines[i] ?? "").match(/^\s*([A-Za-z][\w-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = (m[1] ?? "").toLowerCase();
    const value = (m[2] ?? "").trim().replace(/^"(.*)"$/, "$1");
    if (!value) continue;
    if (key === "source") metadata.source = value;
    else if (key === "version") metadata.version = value;
    else if (key === "description") metadata.description = value;
    else if (key === "tags") metadata.tags = splitList(value.replace(/^\[(.*)\]$/, "$1"));
  }
  return { metadata: Object.keys(metadata).length ? metadata : undefined, start: end + 1 };
}

function parseQuestionMetadata(raw: string | undefined): QuestionMetadata | undefined {
  if (!raw) return undefined;
  const meta: QuestionMetadata = {};
  const re = /(?:^|\s)(#?[A-Za-z][\w-]*)(?:=(?:"([^"]*)"|'([^']*)'|(\S+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const key = m[1] ?? "";
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (key === "#" || key === "#id") meta.id = value;
    else if (key === "id") meta.id = value;
    else if (key === "tags") meta.tags = splitList(value);
    else if (key === "difficulty") {
      const n = Number(value);
      if (Number.isFinite(n)) meta.difficulty = n;
    } else if (key === "chapter") meta.chapter = value;
  }
  return Object.keys(meta).length ? meta : undefined;
}

interface QuestionHeader {
  id: string;
  rawType: string;
  inlineId?: string;
  attrs?: string;
}

function parseHeader(line: string): QuestionHeader | null {
  const m = line.trim().match(/^##\s+Q(\d+)\s*\[(.+?)\]\s*(\{([^}]*)\})?\s*$/);
  if (!m) return null;
  const attrs = m[4]?.trim();
  let inlineId: string | undefined;
  let remaining = attrs;
  if (attrs?.startsWith("#")) {
    const end = attrs.search(/\s/);
    inlineId = end < 0 ? attrs.slice(1) : attrs.slice(1, end);
    remaining = end < 0 ? "" : attrs.slice(end + 1).trim();
  }
  return { id: m[1] ?? "", rawType: (m[2] ?? "").trim(), inlineId, attrs: remaining };
}

function parseStructuredQuestion(header: QuestionHeader, bodyLines: string[], diagnostics: ParseDiagnostic[], startLine: number): Question | null {
  const type: QuestionType = TYPE_MAP[header.rawType] ?? header.rawType;
  const answerLines: string[] = [];
  const explanationLines: string[] = [];
  const stemLines: string[] = [];
  let state: "stem" | "answer" | "explanation" = "stem";
  let open: Fence | null = null;
  let answerLine = 0;
  let answerCount = 0;

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i] ?? "";
    const lineNo = startLine + 1 + i;
    if (open) {
      (state === "stem" ? stemLines : state === "answer" ? answerLines : explanationLines).push(line);
      if (closesFence(line, open)) open = null;
      continue;
    }
    const f = fenceAt(line);
    if (f) {
      open = { ...f, line: lineNo };
      (state === "stem" ? stemLines : state === "answer" ? answerLines : explanationLines).push(line);
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) break;
    // 兼容旧转换器用 Markdown 表格包住答案/解析行：剥掉表格两侧的分隔符，
    // 保留内部的竖线（多空答案仍需要它）。只对承载标记的行生效。
    const trimmed = line.trim();
    const markerLine = trimmed.startsWith("|") && trimmed.endsWith("|") ? trimmed.slice(1, -1) : line;
    const answer = markerLine.match(/^\s*\*\*(?:答案|Answer)[：:]\*\*\s*(.*)$/i);
    if (answer) {
      state = "answer";
      answerCount++;
      answerLine = lineNo;
      if (answer[1]) {
        answerLines.push(answer[1]);
        const inlineFence = fenceAt(answer[1]);
        if (inlineFence) open = { ...inlineFence, line: lineNo };
      }
      if (answerCount > 1) diagnostics.push({ severity: "warning", code: "duplicate-answer", message: "同一题出现多个答案标记，已合并其内容", line: lineNo });
      continue;
    }
    const expl = markerLine.match(/^\s*\*\*(?:解析|Explanation)[：:]\*\*\s*(.*)$/i);
    if (expl) {
      state = "explanation";
      if (expl[1]) {
        explanationLines.push(expl[1]);
        const inlineFence = fenceAt(expl[1]);
        if (inlineFence) open = { ...inlineFence, line: lineNo };
      }
      continue;
    }
    (state === "stem" ? stemLines : state === "answer" ? answerLines : explanationLines).push(line);
  }

  const body = stemLines.join("\n").trim();
  const answer = answerLines.join("\n").replace(/^\n+|\n+$/g, "").trimEnd();
  const explanation = explanationLines.join("\n").replace(/^\n+|\n+$/g, "").trimEnd();
  let choices: Choice[] = [];
  let stem = body;
  if (type === "truefalse") {
    const tfOpts: Choice[] = [];
    for (const m of body.matchAll(/^([A-Z])[.．、]\s*(.+)$/gm)) tfOpts.push({ letter: m[1] ?? "", text: (m[2] ?? "").trim() });
    if (tfOpts.length >= 2) {
      const first = body.search(/^[A-Z][.．、]/m);
      stem = (first >= 0 ? body.substring(0, first) : body).trim();
      choices = tfOpts;
    } else {
      choices = [{ letter: "A", text: "正确" }, { letter: "B", text: "错误" }];
    }
  } else if (!["fill", "codefill", "programming"].includes(type)) {
    const opts: Choice[] = [];
    let firstIdx = -1;
    for (const m of body.matchAll(/^([A-Z])[.．、]\s*(.+)$/gm)) {
      if (firstIdx < 0) firstIdx = (m.index ?? 0);
      opts.push({ letter: m[1] ?? "", text: (m[2] ?? "").trim() });
    }
    if (opts.length) {
      stem = body.substring(0, firstIdx).trim();
      choices = opts;
    }
  }
  const meta = parseQuestionMetadata(header.attrs);
  if (header.inlineId) meta!.id = header.inlineId;
  if (!stem) diagnostics.push({ severity: "error", code: "empty-stem", message: `Q${header.id} 缺少题干`, line: startLine });
  if (!answer) diagnostics.push({ severity: "error", code: "missing-answer", message: `Q${header.id} 缺少答案`, line: startLine });
  if (!(type in TYPE_MAP) && !Object.values(TYPE_MAP).includes(type as KnownQuestionType)) {
    diagnostics.push({ severity: "warning", code: "unknown-type", message: `Q${header.id} 使用未知题型「${header.rawType}」，按选择题处理`, line: startLine });
  }
  if (["single", "multi", "code"].includes(type) && choices.length === 0) {
    diagnostics.push({ severity: "warning", code: "missing-options", message: `Q${header.id} 是选择题但未找到 A. / B. 选项`, line: startLine });
  }
  if (answerCount === 1 && answerLine > startLine) {
    // 保留该变量用于诊断定位，避免多行答案首行省略时误报。
  }
  const q: Question = { id: header.id, type, stem, choices, answer, explanation };
  if (meta) q.meta = meta;
  return q;
}

/** 带行号诊断的解析入口；旧 parseBank 与主流程都走同一状态机。 */
export function parseBankDetailed(mdText: string): ParsedBank {
  const diagnostics: ParseDiagnostic[] = [];
  if (mdText.includes("\r\n") && /(^|[^\r])\n/.test(mdText)) {
    diagnostics.push({ severity: "warning", code: "mixed-newlines", message: "文件混用 CRLF 与 LF 换行，已统一为 LF", line: 1 });
  }
  const text = normalizeNewlines(mdText);
  const lines = text.split("\n");
  const { metadata, start } = parseFrontMatter(lines);
  const bank: Bank = { title: "未命名题库", questions: [] };
  if (metadata) bank.metadata = metadata;
  const headers: { header: QuestionHeader; line: number; invalid?: string }[] = [];
  const bodyBefore: string[] = [];
  walkFenced(lines.slice(start), (line, i) => {
    const lineNo = start + i + 1;
    const header = parseHeader(line);
    if (header) headers.push({ header, line: lineNo });
    else if (/^##\s+Q\d+\s*\[/.test(line.trim())) headers.push({ header: { id: "", rawType: "" }, line: lineNo, invalid: line });
    else if (headers.length === 0) bodyBefore.push(line);
  }, diagnostics);
  const titleLine = bodyBefore.find((l) => /^# .+/.test(l));
  if (titleLine) bank.title = titleLine.slice(2).trim();
  for (const h of headers) {
    if (h.invalid !== undefined) {
      diagnostics.push({ severity: "error", code: "malformed-header", message: "题目标题格式不合法，应为 ## Q数字 [题型]", line: h.line });
    }
  }
  const validHeaders = headers.filter((h) => !h.invalid);
  const seenIds = new Set<string>();
  for (let i = 0; i < validHeaders.length; i++) {
    const current = validHeaders[i]!;
    const next = validHeaders[i + 1];
    const body = lines.slice(current.line, (next?.line ?? lines.length + 1) - 1);
    const localErrorCount = diagnostics.length;
    const q = parseStructuredQuestion(current.header, body, diagnostics, current.line);
    if (q) {
      if (seenIds.has(q.id)) diagnostics.push({ severity: "error", code: "duplicate-question-number", message: `重复题号 Q${q.id}`, line: current.line });
      seenIds.add(q.id);
      if (q.meta?.id) {
        const dup = bank.questions.some((x) => x.meta?.id === q.meta?.id);
        if (dup) diagnostics.push({ severity: "error", code: "duplicate-explicit-id", message: `重复显式题目 ID「${q.meta.id}」`, line: current.line });
      }
      if (diagnostics.length === localErrorCount) bank.questions.push(q);
      else {
        // 结构仍可展示，但主流程会因 error 诊断要求确认；warning 不阻止保留。
        bank.questions.push(q);
      }
    }
  }
  if (bank.questions.length === 0) diagnostics.push({ severity: "error", code: "no-questions", message: "未找到任何题目", line: 1 });
  diagnostics.sort((a, b) => a.line - b.line);
  return { bank, diagnostics };
}

export function parseBank(mdText: string): Bank {
  return parseBankDetailed(mdText).bank;
}

/** 兼容旧调用：解析一个题目块（也支持可选元数据）。 */
export function parseQBlock(block: string): Question | null {
  const lines = normalizeNewlines(block).split("\n");
  const header = lines[0] ? parseHeader(lines[0]) : null;
  if (!header) return null;
  const diagnostics: ParseDiagnostic[] = [];
  return parseStructuredQuestion(header, lines.slice(1), diagnostics, 1);
}

function bracketMeta(content: string): string {
  const tokens: string[] = [];
  if (content.includes(" ")) tokens.push(`"${content.replace(/"/g, "")}"`);
  return tokens[0] ?? content;
}

function serializeQuestionMetadata(meta: QuestionMetadata): string {
  const parts: string[] = [];
  if (meta.id) parts.push(`#${meta.id}`);
  if (meta.tags?.length) parts.push(`tags=${meta.tags.join(",")}`);
  if (meta.difficulty !== undefined) parts.push(`difficulty=${meta.difficulty}`);
  if (meta.chapter) parts.push(`chapter=${bracketMeta(meta.chapter)}`);
  return parts.length ? " {" + parts.join(" ") + "}" : "";
}

/** 序列化为可再次导入的 Markdown；仅在显式存在元数据时写扩展字段。 */
export function serializeBank(bank: Bank): string {
  let md = "";
  if (bank.metadata) {
    const m = bank.metadata;
    const fm: string[] = [];
    if (m.source) fm.push(`source: ${m.source}`);
    if (m.version) fm.push(`version: ${m.version}`);
    if (m.tags?.length) fm.push(`tags: [${m.tags.join(", ")}]`);
    if (m.description) fm.push(`description: ${m.description}`);
    if (fm.length) md += "---\n" + fm.join("\n") + "\n---\n\n";
  }
  md += "# " + bank.title + "\n\n";
  for (const q of bank.questions) {
    const typeCn = TYPE_CN[q.type] || q.type;
    md += "## Q" + q.id + " [" + typeCn + "]" + (q.meta ? serializeQuestionMetadata(q.meta) : "") + "\n" + q.stem + "\n\n";
    const isDefaultTf = q.type === "truefalse"
      && q.choices.length === 2 && q.choices[0]?.letter === "A" && q.choices[0]?.text === "正确"
      && q.choices[1]?.letter === "B" && q.choices[1]?.text === "错误";
    if (q.choices?.length && !isDefaultTf) {
      for (const c of q.choices) md += c.letter + ". " + c.text + "\n";
      md += "\n";
    }
    // 代码块/多行答案从标记下一行开始，避免把围栏起始行塞进同一行后
    // 被再次导入时误认成普通文本，进而把结束围栏当作新的起始围栏。
    const multilineAnswer = q.answer.includes("\n") || q.answer.trimStart().startsWith("```");
    md += multilineAnswer ? "**答案：**\n" + q.answer + "\n\n" : "**答案：** " + q.answer + "\n\n";
    if (q.explanation) md += "**解析：**\n" + q.explanation + "\n\n";
    md += "---\n\n";
  }
  return md;
}

export function normalizeChoiceLetters(value: string | null | undefined): string {
  return (value || "").toUpperCase().replace(/[^A-Z]/g, "").split("").sort().join("");
}

export function countBlanks(stem: string): number {
  const cleaned = stem.replace(/___\d+___/g, "");
  const blanks = cleaned.match(/_{3,}/g);
  if (blanks) return blanks.length;
  const legacy = stem.match(/___\d+___/g);
  return legacy ? legacy.length : 0;
}

export function acceptedForBlank(part: string): string[] {
  return part.split("/").map((s) => s.trim().toLowerCase());
}

export function matchUnorderedBlanks(userArr: string[], acceptedLists: string[][]): number[] {
  const slotToUser: number[] = new Array(acceptedLists.length).fill(-1);
  const normalized = userArr.map((v) => (v || "").trim().toLowerCase());
  const tryAssign = (userIdx: number, seen: boolean[]): boolean => {
    const val = normalized[userIdx] ?? "";
    for (let j = 0; j < acceptedLists.length; j++) {
      if (seen[j]) continue;
      if ((acceptedLists[j] ?? []).indexOf(val) === -1) continue;
      seen[j] = true;
      const prev = slotToUser[j] ?? -1;
      if (prev === -1 || tryAssign(prev, seen)) { slotToUser[j] = userIdx; return true; }
    }
    return false;
  };
  for (let i = 0; i < normalized.length; i++) tryAssign(i, new Array(acceptedLists.length).fill(false));
  const matched: number[] = new Array(userArr.length).fill(-1);
  for (let j = 0; j < slotToUser.length; j++) {
    const u = slotToUser[j] ?? -1;
    if (u !== -1) matched[u] = j;
  }
  return matched;
}

/** 客观题判分；编程题是参考自评题型，不进入自动判分。 */
export function checkAnswer(q: Question, userAns: string | null | undefined): boolean {
  if (!userAns || q.type === "programming") return false;
  const ua = userAns.trim();
  const ca = (q.answer || "").trim();
  if (q.type === "multi") return normalizeChoiceLetters(ua) === normalizeChoiceLetters(ca);
  if (q.type === "fill" || q.type === "codefill") {
    if (ua.charAt(0) === "[") {
      try {
        const parsed: unknown = JSON.parse(ua);
        if (!Array.isArray(parsed)) return false;
        const userArr = parsed.map((v) => (typeof v === "string" ? v : String(v ?? "")));
        const unordered = ca.indexOf("||") !== -1;
        const ansParts = (unordered ? ca.split("||") : ca.split("|")).map((s) => s.trim());
        if (userArr.length !== ansParts.length) return false;
        if (!unordered) {
          return userArr.every((val, i) => acceptedForBlank(ansParts[i] ?? "").indexOf((val || "").trim().toLowerCase()) !== -1);
        }
        return matchUnorderedBlanks(userArr, ansParts.map(acceptedForBlank)).every((idx) => idx >= 0);
      } catch { return false; }
    }
    return ca.split("|").map((s) => s.trim().toLowerCase()).indexOf(ua.toLowerCase()) !== -1;
  }
  return ua.toUpperCase() === ca.toUpperCase();
}

export function bankStats(bank: Pick<Bank, "questions"> | null | undefined): string {
  const questions = bank?.questions || [];
  const counts: Record<string, number> = {};
  for (const q of questions) counts[q.type] = (counts[q.type] || 0) + 1;
  const parts = [questions.length + " 题"];
  for (const t of TYPE_ORDER) if (counts[t]) parts.push((TYPE_CN[t] || t) + " " + counts[t]);
  return parts.join(" · ");
}

export const escapeForSummary = escapeHtml;
