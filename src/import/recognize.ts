/**
 * 通用资料导入 —— 格式适配 + 确定性识别（纯 TypeScript，可用 Vitest 单测）。
 *
 * 输出只是候选与证据：调用方必须经过人工校对与 validateCandidate 才能写入题库。
 */
import { questionTypeMeta, resolveQuestionType, QUESTION_TYPE_DEFS } from "../question-types";
import { sha256Hex } from "./sha256";
import {
  newCandidate,
  type CandidateIssue, type CandidatePart, type CandidateQuestion, type SourceBlock,
  type SourceDocument, type SourceFormat, type SourceSpan,
} from "./model";
import type { RubricCriterion } from "../types";

const MAX_SOURCE_CHARS = 2_000_000;
const MAX_SOURCE_LINES = 40_000;
const MAX_TABLE_ROWS = 5_000;

export interface SourceInput {
  text: string;
  title?: string;
  format?: SourceFormat;
  role?: SourceDocument["role"];
}

function detectFormat(text: string, title: string, hint?: SourceFormat): SourceFormat {
  if (hint && hint !== "unknown") return hint;
  const ext = /\.([a-z0-9]+)$/i.exec(title)?.[1]?.toLowerCase() ?? "";
  if (ext === "md" || ext === "markdown") return "md";
  if (ext === "txt") return "txt";
  if (ext === "csv") return "csv";
  if (ext === "tsv" || ext === "tab") return "tsv";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "json") return "json";
  const trimmed = text.trim();
  if (/^<!doctype html|^<html[\s>]|^<(?:div|p|table|body|article|section)[\s>]/i.test(trimmed)) return "html";
  if (/^[\[{]/.test(trimmed)) { try { JSON.parse(trimmed); return "json"; } catch { /* 继续按分隔符判断 */ } }
  const firstLines = text.split(/\r?\n/).slice(0, 8);
  const tabbed = firstLines.filter((l) => l.includes("\t")).length;
  if (tabbed >= 2) return "tsv";
  const comma = firstLines.filter((l) => l.includes(",")).length;
  if (comma >= 3 && looksDelimited(firstLines, ",")) return "csv";
  return "txt";
}

function looksDelimited(lines: string[], delimiter: string): boolean {
  const counts = lines.filter((l) => l.trim()).slice(0, 5).map((line) => splitDelimitedRow(line, delimiter).length);
  return counts.length >= 2 && counts[0] > 1 && counts.every((n) => n === counts[0]);
}

/** RFC 4180 风格分隔符拆分：引号中的分隔符、换行与双引号转义都保留。返回带起始行号的记录。 */
export function parseDelimited(text: string, delimiter: string): { cells: string[]; line: number }[] {
  const records: { cells: string[]; line: number }[] = [];
  let row: string[] = []; let field = ""; let quoted = false; let line = 1; let recordLine = 1; let fieldStarted = false;
  const src = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const pushRecord = () => { row.push(field); field = ""; fieldStarted = false; if (row.some((c) => c.trim() !== "")) records.push({ cells: row, line: recordLine }); row = []; };
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false; }
      else { field += ch; if (ch === "\n") line += 1; }
      continue;
    }
    if (ch === '"' && !fieldStarted) { quoted = true; fieldStarted = true; continue; }
    if (ch === delimiter) { row.push(field); field = ""; fieldStarted = false; continue; }
    if (ch === "\n") { pushRecord(); line += 1; recordLine = line; continue; }
    field += ch; fieldStarted = true;
  }
  if (field !== "" || row.length) pushRecord();
  return records;
}

function splitDelimitedRow(line: string, delimiter: string): string[] {
  return parseDelimited(line, delimiter)[0]?.cells ?? [line];
}

/** HTML 只做文本化：移除脚本/样式与嵌入对象，块级标签转换行，不执行也不加载任何活动内容。 */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|iframe|object|embed|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/section|\/article)\b[^>]*>/gi, "\n")
    .replace(/<\/(?:td|th)\s*>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function documentFromSource(input: SourceInput): SourceDocument {
  const warnings: string[] = [];
  let text = (input.text ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (text.length > MAX_SOURCE_CHARS) { warnings.push(`原文超过 ${MAX_SOURCE_CHARS.toLocaleString()} 字符，已截断；请分卷导入。`); text = text.slice(0, MAX_SOURCE_CHARS); }
  if (text.includes("\u0000")) { warnings.push("检测到 NUL 字符，可能不是纯文本文件；已移除控制字符。"); text = text.replace(/\u0000/g, ""); }
  const title = (input.title || "粘贴的资料").trim() || "粘贴的资料";
  const format = detectFormat(text, title, input.format);
  const sourceId = `src-${sha256Hex(text).slice(0, 12)}`;
  const doc: SourceDocument = { sourceId, title, format, sha256: sha256Hex(text), blocks: [], warnings, role: input.role };
  let lines = text.split("\n");
  if (lines.length > MAX_SOURCE_LINES) { warnings.push(`原文超过 ${MAX_SOURCE_LINES.toLocaleString()} 行，仅保留前 ${MAX_SOURCE_LINES.toLocaleString()} 行。`); lines = lines.slice(0, MAX_SOURCE_LINES); }
  if (format === "html") {
    const plain = htmlToPlainText(text);
    lines = plain.split("\n");
    warnings.push("HTML 仅保留可见文本，样式、脚本、外链与图片不会导入。");
  }
  if (format === "csv" || format === "tsv") {
    const delimiter = format === "tsv" ? "\t" : ",";
    const parsed = parseDelimited(text.slice(0, MAX_SOURCE_CHARS), delimiter);
    let records = parsed;
    if (records.length > MAX_TABLE_ROWS) { records = records.slice(0, MAX_TABLE_ROWS); warnings.push(`表格超过 ${MAX_TABLE_ROWS} 行，仅保留前 ${MAX_TABLE_ROWS} 行。`); }
    const rows = records.map((r) => r.cells.map((c) => c.replace(/\u0000/g, "")));
    doc.blocks.push({
      id: "t1", kind: "table", rows, headers: rows[0] ?? [],
      locator: { table: 1, row: 1, column: 1 }, lineStart: records[0]?.line ?? 1, lineEnd: (records[records.length - 1]?.line ?? 1),
      warnings: records.length > 1 ? ["引号内换行已保留在单元格中"] : undefined,
    });
    return doc;
  }
  if (format === "json") {
    try {
      const value: unknown = JSON.parse(text);
      if (Array.isArray(value) && value.length > 0 && value.every((item) => item && typeof item === "object" && !Array.isArray(item))) {
        const headers = [...new Set(value.flatMap((item) => Object.keys(item as Record<string, unknown>)))];
        const rows = [headers, ...value.slice(0, MAX_TABLE_ROWS).map((item) => headers.map((h) => cellToString((item as Record<string, unknown>)[h])))];
        if (value.length > MAX_TABLE_ROWS) warnings.push(`JSON 记录超过 ${MAX_TABLE_ROWS} 行，已截断。`);
        doc.blocks.push({ id: "t1", kind: "table", rows, headers, locator: { table: 1, row: 1, column: 1 }, warnings: ["JSON 对象数组按表格列处理，不自动套用题型结构"] });
        return doc;
      }
      warnings.push("JSON 不是对象数组：保留原文，不自动当作题目。");
      doc.blocks.push({ id: "j1", kind: "code", text, locator: { rangeStart: 0, rangeEnd: text.length }, lineStart: 1, lineEnd: lines.length });
      return doc;
    } catch { warnings.push("JSON 解析失败：已按纯文本保留原文。"); doc.format = "txt"; }
  }
  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    if (!raw.trim()) return;
    const heading = /^(#{1,6})\s+(.+)$/.exec(raw);
    const id = `l${lineNo}`;
    if (heading) {
      doc.blocks.push({ id, kind: "heading", text: heading[2].trim(), level: heading[1].length, locator: { paragraph: doc.blocks.length + 1, line: lineNo }, lineStart: lineNo, lineEnd: lineNo });
    } else {
      const textLine = raw.replace(/\u0000/g, "");
      doc.blocks.push({ id, kind: /^\s*(?:[-*+•]|\d+[.)])\s+/.test(textLine) ? "list-item" : "paragraph", text: textLine, locator: { paragraph: doc.blocks.length + 1, line: lineNo }, lineStart: lineNo, lineEnd: lineNo });
    }
  });
  return doc;
}

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

const QUESTION_START = /^\s*(?:【?\s*第?\s*(\d{1,4})\s*题\s*[.．、:：)）]?\s*|第?\s*(\d{1,4})\s*[、．.)）]\s+|Q\s*(\d{1,4})\s*[.．、:：)）]?\s+)(.*)$/i;
// 只有无冒号的独立标题（可带 Markdown 标题或中文序号）才是整卷答案大节；
// “参考答案：”是单题答案开头，不能把后面所有题当成答案卷。
const ANSWER_SECTION = /^\s*(?:(?:#{1,6}\s*|[一二三四五六七八九十]+[、.．]\s*)(?:参考答案|答案(?:与解析|及解析|部分)?|评分标准)\s*[:：]?|(?:参考答案|答案(?:与解析|及解析|部分)?|评分标准))\s*$/;
const SECTION_HEADING = /^\s*(?:#{1,6}\s*)?(?:[一二三四五六七八九十]+[、.．]|第[一二三四五六七八九十\d]+[部分章节])\s*(.*)$/;
const ANSWER_MARKER = /^\s*(?:\*\*)?(参考答案|答案|参考解答|评分标准|解析)(?:\*\*)?\s*[:：]\s*(.*)$/;
const TYPE_NEXT_TO_ID = new Map<string, string>();
for (const def of QUESTION_TYPE_DEFS) for (const alias of [def.id, def.label, ...def.aliases]) TYPE_NEXT_TO_ID.set(alias.toLowerCase().replace(/\s+/g, ""), def.id);

function resolveAlias(raw: string | undefined | null): string {
  const cleaned = String(raw ?? "").trim().replace(/^【|】$/g, "").replace(/^\[|\]$/g, "");
  if (!cleaned) return "";
  const direct = resolveQuestionType(cleaned);
  if (direct) return direct;
  const lookup = cleaned.toLowerCase().replace(/\s+/g, "");
  if (TYPE_NEXT_TO_ID.has(lookup)) return TYPE_NEXT_TO_ID.get(lookup)!;
  // 表头“题型”里常见“单选题（只有一个正确选项）”
  for (const def of QUESTION_TYPE_DEFS) {
    if (def.aliases.some((a) => a.length >= 2 && lookup.startsWith(a.toLowerCase()))) return def.id;
  }
  return "";
}

interface ParsedLine { raw: string; line: number; blockId: string; text: string; kind: SourceBlock["kind"] }

function flattenLines(doc: SourceDocument): ParsedLine[] {
  const out: ParsedLine[] = [];
  for (const block of doc.blocks) {
    if (block.kind === "table" || block.kind === "code") continue;
    const line = block.locator && "line" in block.locator && block.locator.line ? block.locator.line : (block.lineStart ?? 0);
    out.push({ raw: block.text ?? "", line, blockId: block.id, text: block.text ?? "", kind: block.kind });
  }
  return out;
}

function cleanInlineMd(line: string): string {
  return line.replace(/^\s*[*_]{1,3}(.*?)[*_]{1,3}\s*$/g, "$1").replace(/\*\*(.*?)\*\*/g, "$1").trim();
}

function explicitType(line: string): { type: string; raw?: string } | null {
  const label = /[【\[]\s*(单选题?|多选题?|判断题?|填空题?|代码选择题?|代码填空题?|编程题?|简答题?|论述题?|应用题?|计算题?|案例分析题?|术语解释题?|名词解释题?|单项选择|多项选择|名词解释|short_answer|essay|application|calculation|case_analysis|term_explanation|single|multi|truefalse|fill|codefill|programming)\s*[】\]]/i.exec(line);
  if (label) return { type: resolveAlias(label[1]) || label[1], raw: label[1] };
  const typed = /(?:题型|类型)\s*[:：]\s*([A-Za-z_\u4e00-\u9fa5]{2,16})/.exec(line);
  if (typed) { const id = resolveAlias(typed[1]); if (id) return { type: id, raw: typed[1] }; }
  const lead = /^\s*(?:【|\[)?(单项选择|多项选择|单选题?|多选题?|判断题?|填空题?|简答题?|论述题?|应用题?|计算题?|案例分析题?|术语解释题?|名词解释题?)(?:】|\])?\s*[：:]?\s*/.exec(line);
  if (lead) return { type: resolveAlias(lead[1]) || lead[1], raw: lead[1] };
  return null;
}

function stripTypeAndScore(stem: string): { stem: string; maxScore?: number } {
  let out = stem.trim(); let maxScore: number | undefined;
  out = out.replace(/[（(]\s*(?:共|满分|总分)?\s*(\d+(?:\.\d+)?)\s*分\s*[)）]\s*[:：]?\s*$/, (_m, n: string) => { maxScore = Number(n); return ""; }).trim();
  out = out.replace(/^[【\[]\s*[^【】\[\]]{1,10}题?\s*[】\]]\s*/, "").trim();
  out = out.replace(/^(?:题型|类型)\s*[:：]\s*\S+\s*/, "").trim();
  return { stem: out, ...(maxScore !== undefined ? { maxScore } : {}) };
}

function guessType(stem: string, choices: string[], explicit: string, answer: string): { type: string; guessed: boolean } {
  if (explicit) return { type: explicit, guessed: false };
  if (choices.length >= 2) {
    const letters = /^[A-Ha-h]{1,8}$/.test(answer.trim()) ? answer.trim().toUpperCase() : "";
    if (/\b多选|多项选择|至少两/.test(stem) || new Set(letters).size > 1) return { type: "multi", guessed: true };
    return { type: "single", guessed: true };
  }
  if (/^\s*(?:对|错|正确|错误|T|F|√|×)\s*$/i.test(answer) && /判断/.test(stem)) return { type: "truefalse", guessed: true };
  const text = stem;
  const rules: [RegExp, string][] = [
    [/案例|案情|材料分析|结合.{0,8}材料|根据.{0,8}材料(?:分析|回答)/, "case_analysis"],
    [/计算|求解|求得|列式|^\s*已知.{0,20}求/, "calculation"],
    [/名词解释|术语|什么是|何谓|解释.{0,8}(?:概念|术语)/, "term_explanation"],
    [/论述|试述|试论|阐述|评述|比较.{0,10}异同|谈谈.{0,10}理解/, "essay"],
    [/简述|简答|简要|列举|为什么|为何|如何|怎样|说明.{0,8}(?:原因|理由|过程)|有何(?:区别|联系|意义)/, "short_answer"],
    [/应用|设计.{0,8}方案|结合实际|提出.{0,8}(?:措施|建议|对策)/, "application"],
  ];
  const matched = rules.filter(([re]) => re.test(text)).map(([, id]) => id);
  // 按注册顺序选最具体的那个；案例/计算优先于泛化的“简述”。
  const priority = ["case_analysis", "calculation", "term_explanation", "essay", "application", "short_answer"];
  const id = priority.find((p) => matched.includes(p));
  return id ? { type: id, guessed: true } : { type: "", guessed: false };
}

function choiceTextsFromLines(lines: string[]): { choices: string[]; foundStart: boolean } {
  const choices: string[] = [];
  for (const line of lines) {
    const m = /^\s*([A-H])[.、．:：)）]\s*(.*)$/.exec(cleanInlineMd(line));
    if (m) { if (m[1] === String.fromCharCode(65 + choices.length)) choices.push(m[2].trim()); else if (!choices.length) choices.push(m[2].trim()); }
  }
  return { choices, foundStart: choices.length >= 2 };
}

/** 把同一行内的“题干 A. … B. … C. …”拆成题干与选项；必须从 A 起连续出现至少两项。 */
function splitInlineChoices(line: string): { stem: string; options: string[] } | null {
  const matches = [...line.matchAll(/(?:^|[\s；;])([A-H])[.、．:：)）]\s*/g)];
  const picked: RegExpMatchArray[] = [];
  for (const m of matches) if ((m[1] ?? "").charCodeAt(0) === 65 + picked.length) picked.push(m);
  if (picked.length < 2) return null;
  const stem = line.slice(0, picked[0].index).trim();
  const options = picked.map((m, i) => line.slice((m.index ?? 0) + m[0].length, i + 1 < picked.length ? picked[i + 1].index : line.length).trim());
  return { stem, options };
}

function parseRubricLines(lines: string[]): { rubric: RubricCriterion[]; consumed: Set<number> } {
  const rubric: RubricCriterion[] = []; const consumed = new Set<number>(); let active = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]; const trimmed = cleanInlineMd(line);
    if (/^(?:评分要点|给分点|采分点|评分标准)\s*[:：]?/.test(trimmed)) { active = true; consumed.add(i); const rest = trimmed.replace(/^(?:评分要点|给分点|采分点|评分标准)\s*[:：]?\s*/, ""); if (rest) { const parsed = parseCriterion(rest, rubric.length + 1); if (parsed) rubric.push(parsed); } continue; }
    if (!active) continue;
    if (/^(?:[-*•·]|\(?\d{1,2}[)）.、]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/.test(trimmed) && trimmed) { consumed.add(i); const parsed = parseCriterion(trimmed, rubric.length + 1); if (parsed) rubric.push(parsed); continue; }
    if (!trimmed) { if (rubric.length) active = false; continue; }
    active = false;
  }
  return { rubric, consumed };
}

function parseCriterion(raw: string, index: number): RubricCriterion | null {
  const text = cleanInlineMd(raw).replace(/^(?:[-*•·]|\(?\d{1,2}[)）.、]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/, "").trim();
  if (!text) return null;
  let criterion = text; let points: number | undefined; let note: string | undefined;
  const noteMatch = /\s*(?:[；;]|备注[:：])\s*备注?\s*[:：]?\s*(.+)$/.exec(criterion);
  if (noteMatch) { note = noteMatch[1].trim(); criterion = criterion.slice(0, noteMatch.index).trim(); }
  const pts = /[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[)）]\s*$|[;；]\s*(\d+(?:\.\d+)?)\s*分\s*$|\s+(\d+(?:\.\d+)?)\s*分\s*$/.exec(criterion);
  if (pts) { points = Number(pts[1] ?? pts[2] ?? pts[3]); criterion = criterion.slice(0, pts.index).trim(); }
  if (!criterion) return null;
  return { id: `r${index}`, criterion, ...(points !== undefined ? { points } : {}), ...(note ? { note } : {}) };
}

function spanOfLines(lines: ParsedLine[], role: "questions" | "answers" = "questions"): SourceSpan {
  const first = lines[0]; const last = lines[lines.length - 1];
  if (!first) return { blockId: "", start: 0, end: 0, role };
  return {
    blockId: first.blockId, start: 0, end: first.text.length,
    role, lineStart: first.line, lineEnd: last?.line ?? first.line,
  };
}

interface Segment { label: string; header: string; headerLine: ParsedLine; lines: ParsedLine[]; scope: string }

function splitSegments(lines: ParsedLine[]): { segments: Segment[]; unattached: { blockId: string; text: string; reason: string }[] } {
  const segments: Segment[] = []; const unattached: { blockId: string; text: string; reason: string }[] = [];
  let current: Segment | null = null; let scope = ""; let preamble: ParsedLine[] = [];
  const flushPreamble = () => {
    const text = preamble.map((l) => l.text).filter((t) => t.trim()).join("\n").trim();
    if (text && !ANSWER_SECTION.test(text) && !SECTION_HEADING.test(text)) unattached.push({ blockId: preamble[0]?.blockId ?? "l1", text, reason: "题目前的公共内容，尚未归属到任何题目" });
    preamble = [];
  };
  for (const line of lines) {
    const raw = line.text;
    if (current && ANSWER_SECTION.test(cleanInlineMd(raw))) { segments.push(current); current = null; }
    const clean = cleanInlineMd(raw);
    const isSection = (/^(?:#{1,6}\s*)?[一二三四五六七八九十]+[、.．]/.test(raw) || /^#{1,6}\s+\S/.test(raw)) && !QUESTION_START.test(raw) && !ANSWER_SECTION.test(clean);
    if (isSection) { flushPreamble(); if (current) { segments.push(current); current = null; } scope = clean; continue; }
    if (!current && /^(?:#{1,6}\s*)?[一二三四五六七八九十]+[、.．]/.test(raw) && !QUESTION_START.test(raw)) { flushPreamble(); scope = clean; preamble.push(line); continue; }
    const qm = QUESTION_START.exec(raw);
    if (qm && !/^[（(]\s*\d/.test(raw)) {
      flushPreamble();
      if (current) segments.push(current);
      const label = (qm[1] ?? qm[2] ?? qm[3] ?? "").replace(/^0+(?=\d)/, "");
      current = { label, header: qm[4] ?? "", headerLine: line, lines: [], scope };
      continue;
    }
    if (current) current.lines.push(line); else preamble.push(line);
  }
  if (current) segments.push(current);
  flushPreamble();
  return { segments, unattached };
}

interface AnswerRecord { number: string; scope: string; lines: string[]; line: number; blockId: string }

function parseAnswerSheet(doc: SourceDocument): { records: AnswerRecord[]; warnings: string[] } {
  const lines = flattenLines(doc); const records: AnswerRecord[] = []; const warnings: string[] = [];
  let scope = ""; let current: AnswerRecord | null = null;
  for (const line of lines) {
    const raw = line.text; const clean = cleanInlineMd(raw);
    if (/^(?:#{1,6}\s*)?[一二三四五六七八九十]+[、.．]/.test(raw) && !QUESTION_START.test(raw)) { scope = clean; continue; }
    if (ANSWER_SECTION.test(clean)) continue;
    const qm = QUESTION_START.exec(raw);
    if (qm && !/^[（(]\s*\d/.test(raw)) {
      if (current) records.push(current);
      const label = (qm[1] ?? qm[2] ?? qm[3] ?? "").replace(/^0+(?=\d)/, "");
      current = { number: label, scope, lines: qm[4] ? [qm[4]] : [], line: line.line, blockId: line.blockId };
    } else if (current) current.lines.push(raw);
  }
  if (current) records.push(current);
  if (records.length === 0 && lines.some((l) => l.text.trim())) warnings.push("答案卷中没有识别到编号条目（如“1. …”或“第1题”）。");
  return { records, warnings };
}

function buildAnswerEvidence(record: AnswerRecord): SourceSpan {
  return { blockId: record.blockId, start: 0, end: 0, role: "answers", lineStart: record.line, lineEnd: record.line + record.lines.length };
}

/** 重新评估一个候选的字段级问题与状态；保留配对阶段产生的结构性 issue。 */
export function evaluateCandidate(c: CandidateQuestion): void {
  const retained = c.issues.filter((i) => ["duplicate-number", "answer-conflict", "unmatched-answer", "answer-sheet", "table-header", "guessed-type"].includes(i.code));
  const issues: CandidateIssue[] = [...retained];
  const add = (code: string, message: string, severity: CandidateIssue["severity"], field?: string) => issues.push({ code, message, severity, ...(field ? { field } : {}) });
  const typeMeta = questionTypeMeta(c.type);
  if (!c.stem.trim()) add("missing-stem", "题干为空，必须填写", "error", "stem");
  if (!c.type) add("missing-type", "未能识别题型，请在编辑区选择", "error", "type");
  else if (typeMeta.grading === "unknown") add("unknown-type", `题型「${c.type}」不在注册表中，请选择规范题型`, "error", "type");
  if (c.type && ["single", "multi", "truefalse", "code"].includes(c.type)) {
    if (c.choices.length < 2) add("choices-shortage", "选择题至少需要两个选项", "error", "choices");
    const answer = c.answer.trim().toUpperCase();
    if (c.answerPresence !== "declared_none") {
      if (!answer) add("missing-answer", "未找到答案，可补填或显式标记“本题无参考答案”", "warning", "answer");
      else if (!["truefalse"].includes(c.type) && !/^[A-H]{1,8}$/.test(answer)) add("answer-format", "选择题答案应为选项字母（如 A 或 AB）", "error", "answer");
      else if (c.type === "single" && answer.length !== 1) add("answer-format", "单选题答案只能有一个选项字母", "error", "answer");
      else if (c.type === "code" && answer.length !== 1) add("answer-format", "代码选择题答案只能有一个选项字母", "error", "answer");
      else if (answer.replace(/[^A-Z]/g, "").split("").some((l) => !c.choices[l.charCodeAt(0) - 65])) add("answer-out-of-range", "答案字母超出了现有选项范围", "error", "answer");
    }
  }
  if (typeMeta.grading === "self" && typeMeta.input !== "longText") {
    if (c.answerPresence !== "declared_none" && !c.answer.trim()) add("missing-answer", "未找到参考解答，可补填或标记“本题无参考答案”", "warning", "answer");
  }
  if (typeMeta.subjective && c.choices.length > 0) add("choices-ignored", "主观题不使用选项，提交时会忽略", "info", "choices");
  const partIds = new Set<string>();
  for (const part of c.parts ?? []) {
    if (partIds.has(part.id)) add("duplicate-part-id", `小问编号 ${part.id} 重复`, "error", "parts");
    partIds.add(part.id);
    if (!part.prompt.trim()) add("empty-part", "存在题干为空的小问", "error", "parts");
    if (part.points !== undefined && (!Number.isFinite(part.points) || part.points <= 0)) add("bad-part-points", "小问分值应为正数", "error", "parts");
  }
  if (c.maxScore !== undefined && (!Number.isFinite(c.maxScore) || c.maxScore <= 0)) add("bad-max-score", "满分应为正数", "error", "maxScore");
  if (c.maxScore !== undefined && c.parts?.some((p) => p.points !== undefined)) {
    const sum = (c.parts ?? []).reduce((acc, p) => acc + (p.points ?? 0), 0);
    if (sum > c.maxScore + 1e-9) add("points-exceed", `各小问分值合计 ${sum} 超过满分 ${c.maxScore}`, "error", "parts");
  }
  for (const rubric of [...(c.rubric ?? []), ...(c.parts ?? []).flatMap((p) => p.rubric ?? [])]) {
    if (!rubric.criterion.trim()) add("empty-rubric", "评分要点内容为空", "error", "rubric");
    if (rubric.points !== undefined && (!Number.isFinite(rubric.points) || rubric.points <= 0)) add("bad-rubric-points", "评分要点分值应为正数", "error", "rubric");
  }
  if (issues.some((i) => i.severity === "error")) { c.status = "blocked"; c.issues = issues; return; }
  if (issues.some((i) => i.severity === "warning" || i.code === "guessed-type" || i.code === "choices-ignored") || c.answerPresence === "not_found") {
    if (c.confirmed && !issues.some((i) => i.severity === "warning" && i.code !== "guessed-type")) { c.status = "ready"; c.issues = issues; return; }
    c.status = "needs_review"; c.issues = issues; return;
  }
  if (c.status === "ignored") { c.issues = issues; return; }
  c.issues = issues;
  c.status = "ready";
}

function makeId(seed: string): string {
  return `c-${sha256Hex(seed).slice(0, 10)}`;
}

function cleanJoining(lines: string[]): string {
  return lines.map((l) => cleanInlineMd(l)).filter((l) => l.trim() !== "").join("\n").trim();
}

const PART_RE = /^(\s*[（(]\s*(\d{1,2})\s*[)）]|\s*([①②③④⑤⑥⑦⑧⑨⑩]))\s*(.*)$/;

/** 把未携带标签的答案文本按题号配对。题内自带答案优先于答案卷。 */
function applyAnswerSheet(candidates: CandidateQuestion[], records: AnswerRecord[]): void {
  const exact = new Map<string, AnswerRecord[]>(); const byNumber = new Map<string, AnswerRecord[]>();
  for (const rec of records) {
    const key = `${rec.scope}::${rec.number}`;
    exact.set(key, [...(exact.get(key) ?? []), rec]);
    byNumber.set(rec.number, [...(byNumber.get(rec.number) ?? []), rec]);
  }
  for (const c of candidates) {
    const scope = (c as CandidateQuestion & { _scope?: string })._scope ?? "";
    const key = `${scope}::${c.number}`;
    const scoped = exact.get(key) ?? [];
    const pool = scoped.length ? scoped : (byNumber.get(c.number) ?? []);
    if (pool.length > 1) {
      c.issues.push({ code: "answer-conflict", message: `答案卷中题号 ${c.number} 出现 ${pool.length} 次${scoped.length > 1 ? "（同一分节）" : "（跨分节）"}，存在冲突；请手动指定或忽略多余条目`, severity: "error", field: "answer" });
      evaluateCandidate(c);
      continue;
    }
    const rec = pool[0]; if (!rec) continue;
    if (c.answerPresence === "found" || c.answerPresence === "declared_none" || (c.type && questionTypeMeta(c.type).grading === "self" && c.answer.trim())) continue;
    const parsed = parseAnswerLines(rec.lines);
    c.answer = parsed.answer; c.explanation = parsed.explanation || c.explanation;
    if (c.type === "truefalse") c.answer = c.answer.replace(/^(?:正确|对|是|T|TRUE|√)$/i, "A").replace(/^(?:错误|错|否|F|FALSE|×)$/i, "B");
    if (["single", "multi", "truefalse", "code"].includes(c.type)) c.answer = c.answer.replace(/[,\s，、;；]+/g, "").toUpperCase();
    if (parsed.answer || parsed.explanation) {
      c.answerPresence = "found"; c.answerEvidence = [buildAnswerEvidence(rec)];
      if (parsed.declaredNone) c.answerPresence = "declared_none";
      c.issues = c.issues.filter((i) => i.code !== "missing-answer");
    }
    evaluateCandidate(c);
  }
}

function parseAnswerLines(lines: string[]): { answer: string; explanation: string; declaredNone: boolean; parts: Record<string, string> } {
  let explanation = ""; const answerLines: string[] = []; let inExplanation = false;
  for (const raw of lines) {
    const clean = cleanInlineMd(raw);
    if (/^(?:解析|分析|说明)\s*[:：]/.test(clean)) { inExplanation = true; explanation += (explanation ? "\n" : "") + clean.replace(/^(?:解析|分析|说明)\s*[:：]\s*/, ""); continue; }
    if (inExplanation) { explanation += (explanation ? "\n" : "") + clean; continue; }
    answerLines.push(clean.replace(/^(?:参考)?答案\s*[:：]\s*/, ""));
  }
  const answer = cleanJoining(answerLines);
  return { answer, explanation: explanation.trim(), declaredNone: /^(?:本题)?(?:无)?(?:参考答案|答案)?\s*(?:暂无|无|未提供|略)\s*[。.]?$/.test(answer) || /^本题(?:未提供|没有|无)参考答案/.test(answer), parts: {} };
}

function parseQuestionSegment(seg: Segment, seed: string, scope: string): CandidateQuestion {
  const issues: CandidateIssue[] = [];
  const headerClean = cleanInlineMd(seg.header);
  const headerType = explicitType(headerClean);
  const bodyLines = seg.lines.map((l) => l.text);
  // 找到“答案/解析/评分标准”独立起点；裸答案标点优于正文中的普通编号。
  let answerStart = -1; const inlineAnswer: string[] = [];
  for (let i = 0; i < bodyLines.length; i += 1) {
    const clean = cleanInlineMd(bodyLines[i]);
    if (ANSWER_SECTION.test(clean)) { answerStart = i; // 该行若是顶层答案段的开始，本段到它为止
      // 若后面还有编号条目，它们会在外部被切分成答案记录；这里只把其后的非编号行视作本题答案。
      answerStart = i; break;
    }
    const m = ANSWER_MARKER.exec(clean);
    if (m) { answerStart = i; inlineAnswer.push(m[2]); break; }
    if (/^(?:\*\*)?(?:参考答案|答案|参考解答|评分标准|解析)(?:\*\*)?\s*[:：]?\s*$/.test(clean)) { answerStart = i; break; }
  }
  let questionPartLines = answerStart >= 0 ? bodyLines.slice(0, answerStart) : bodyLines;
  let answerPartLines: string[] = [];
  if (answerStart >= 0) {
    const after = bodyLines.slice(answerStart + 1);
    // 遇到下一个题号（理论上已在外部切开）或明显的下一大题时不吞并。
    answerPartLines = [...inlineAnswer, ...after];
  }
  // 解析题干与选项
  const combinedHeader = headerClean;
  const typeFromHeader = headerType?.type ?? "";
  let stemLines: string[] = [];
  let choiceLines: string[] = [];
  let materialLines: string[] = [];
  let inMaterial = false; let inChoices = false;
  const firstStem = stripTypeAndScore(combinedHeader);
  const firstInline = splitInlineChoices(firstStem.stem);
  if (firstInline) { firstStem.stem = firstInline.stem; choiceLines.push(...firstInline.options); }
  stemLines.push(firstStem.stem);
  let maxScore = firstStem.maxScore;
  for (const raw of questionPartLines) {
    const clean = cleanInlineMd(raw);
    if (!clean) { if (inMaterial) materialLines.push(""); continue; }
    const mat = /^(?:【\s*(?:公共)?材料\s*】|(?:公共)?材料\s*[:：]|背景(?:资料|材料)?\s*[:：]|阅读材料\s*[:：])\s*(.*)$/.exec(clean);
    if (mat) { inMaterial = true; inChoices = false; materialLines.push(mat[1]); continue; }
    if (/^[A-H][.、．:：)）]\s+/.test(clean)) { inChoices = true; inMaterial = false; choiceLines.push(clean); stemLines.push(clean); continue; }
    if (inMaterial) { materialLines.push(raw.replace(/^[\s]*(?:>|[-*•]\s)/, "")); continue; }
    const inline = !inMaterial ? splitInlineChoices(clean) : null;
    if (inline) { inChoices = true; stemLines.push(inline.stem); choiceLines.push(...inline.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`)); continue; }
    stemLines.push(raw);
    if (inChoices && /^\s*[A-H]/.test(clean)) choiceLines.push(clean);
    const score = /[（(]\s*(?:共|满分|总分)?\s*(\d+(?:\.\d+)?)\s*分\s*[)）]\s*$/.exec(clean);
    if (score && !PART_RE.test(clean)) maxScore = maxScore ?? Number(score[1]);
  }
  // 选项随题干保留，但候选题干里移除选项行。
  const stemOnly = stemLines.filter((l) => !/^[A-H][.、．:：)）]\s+/.test(cleanInlineMd(l)));
  const choiceInfo = choiceTextsFromLines(choiceLines.length ? choiceLines : stemOnly);
  let choices = choiceLines.length && choiceLines[0] && !/^\s*[A-H][.、．:：)）]/.test(choiceLines[0]) ? choiceLines : choiceInfo.choices;
  if (choiceInfo.foundStart) stemOnly.splice(0, stemOnly.length, ...stemOnly.filter((l) => !/^[A-H][.、．:：)）]\s+/.test(cleanInlineMd(l))));
  // 小问拆分：先看题干中（1）/①编号；仅当有 2 个以上或明确题型为主观时视为小问。
  const parts: { id: string; prompt: string; points?: number; reference?: string; rubric?: RubricCriterion[] }[] = [];
  let stemPrefix: string[] = []; let partIndex = -1;
  const partPrompts: string[][] = [];
  for (const raw of stemOnly) {
    const clean = cleanInlineMd(raw);
    const pm = PART_RE.exec(clean);
    if (pm && (questionPartLines.length > 0)) { partIndex += 1; let prompt = pm[4].trim(); let points: number | undefined; const pts = /[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[)）]\s*$/.exec(prompt); if (pts) { points = Number(pts[1]); prompt = prompt.slice(0, pts.index).trim(); } partPrompts.push([prompt]); parts.push({ id: `p${partIndex + 1}`, prompt, ...(points !== undefined ? { points } : {}) }); continue; }
    if (partIndex >= 0) { if (clean.trim()) { partPrompts[partIndex].push(clean); parts[partIndex].prompt = partPrompts[partIndex].join("\n"); } }
    else stemPrefix.push(raw);
  }
  if (parts.length < 2) {
    // 只有一个“小问”时仍可保留为结构化 part（用户可校对），但正文不再重复。
    if (parts.length === 1) stemPrefix = [...stemPrefix]; else { parts.length = 0; stemPrefix = [...stemOnly]; }
  }
  // 若没有明确小问编号，恢复完整 stemOnly（含选项行已被去掉）
  const stem = parts.length > 0 ? stemPrefix.map((l) => cleanInlineMd(l)).filter(Boolean).join("\n").trim() : stemPrefix.map((l) => cleanInlineMd(l)).filter(Boolean).join("\n").trim();
  // 若题干识别出多个小问但没有材料标记，首行前的背景段落保持题干；不擅自猜材料。
  let material = cleanJoining(materialLines);
  // 选项小问干扰：如果 stem 以两小问为主，题干可能仅为空，需要回填第一行。
  const finalStem = stem || firstStem.stem;
  // 解析答案区
  const answerParsed = parseAnswerLines(answerPartLines);
  let answer = answerParsed.answer; let explanation = answerParsed.explanation;
  // 若答案带有（1）小问编号且存在 parts，分配到各小问。
  if (parts.length > 0 && answer) {
    const lines = answer.split("\n"); const partAnswers: string[][] = []; let currentIdx = -1; const main: string[] = [];
    for (const line of lines) { const pm = PART_RE.exec(cleanInlineMd(line)); if (pm) { currentIdx = parts.findIndex((_, i) => i === Number(pm[2] ?? parseInt(pm[3] ?? "", 10)) - 1); if (currentIdx >= 0 && currentIdx < parts.length) { partAnswers[currentIdx] = [cleanInlineMd(line).replace(PART_RE, "$4").trim()]; continue; } } if (currentIdx >= 0 && currentIdx < parts.length) partAnswers[currentIdx].push(cleanInlineMd(line)); else main.push(cleanInlineMd(line)); }
    const anyPart = partAnswers.some((p) => p?.length);
    if (anyPart) { partAnswers.forEach((p, i) => { if (p?.length) parts[i].reference = p.join("\n").trim(); }); answer = main.join("\n").trim(); }
  }
  const rubricParsed = parseRubricLines(answerPartLines);
  if (rubricParsed.rubric.length) {
    // 从答案/解析文本中去掉评分要点行，避免重复。
    const filtered = answerPartLines.filter((_, i) => !rubricParsed.consumed.has(i));
    const reparsed = parseAnswerLines(filtered);
    answer = reparsed.answer; explanation = reparsed.explanation || explanation;
  }
  // 若解析只是“评分要点”被当成答案，不把评分要点当参考答案。
  if (!answer && rubricParsed.rubric.length) { /* answer can be empty; rubric is reference basis */ }
  // 对选择题把文字答案映射为字母
  if (choices.length >= 2 && answer) {
    const upper = answer.trim().replace(/[,\s，、;；]+/g, "").toUpperCase();
    if (/^[A-H]{1,8}$/.test(upper)) answer = upper;
    else if (["正确", "对", "T", "√"].includes(upper)) answer = "A";
    else if (["错误", "错", "F", "×"].includes(upper)) answer = "B";
    else { const idx = choices.findIndex((c) => cleanInlineMd(c) === cleanInlineMd(answer)); if (idx >= 0) answer = String.fromCharCode(65 + idx); }
  }
  // 题型：题干头显式 > 正文开头的显式标签 > 猜测
  const bodyExplicit = explicitType(questionPartLines[0] ?? "");
  const scopeLabel = scope.replace(/^(?:#{1,6}\s*)?[一二三四五六七八九十]+[、.．]\s*/, "").replace(/[（(].*$/, "").trim();
  const scopeType = resolveAlias(scopeLabel) || (/^选择题(?:[（(].*)?$/.test(scopeLabel) ? "single" : "");
  const explicit = typeFromHeader || bodyExplicit?.type || scopeType || "";
  const guessedInfo = guessType(finalStem + "\n" + choices.join(" "), choices, explicit, answer);
  let type = guessedInfo.type;
  // 如果题干/题型标签写的是多选，以它为准；若答案多个字母但标签 single，给出 warning。
  if (explicit && /多选|multiple|multi/.test(typeFromHeader + (bodyExplicit?.raw ?? ""))) type = "multi";
  if (type === "single" && /^[A-H]{2,}$/.test(answer.trim())) type = "multi";
  if (type === "truefalse" && choices.length === 0) choices = ["正确", "错误"];
  if (type === "truefalse" && choices.length >= 2 && answer) {
    const upper = answer.trim().toUpperCase();
    if (["正确", "对", "是", "T", "TRUE", "√"].includes(upper)) answer = "A";
    else if (["错误", "错", "否", "F", "FALSE", "×"].includes(upper)) answer = "B";
  }
  const declaredNone = answerParsed.declaredNone;
  // 对主观题，空答案不是 found；若 rubric 或无参考答案声明则另行判断。
  const hasPartReference = parts.some((p) => !!p.reference?.trim());
  const answerTextForPresence = answer || (rubricParsed.rubric.length ? rubricParsed.rubric.map((r) => `- ${r.criterion}${r.points !== undefined ? `（${r.points}分）` : ""}`).join("\n") : "");
  const answerPresence: CandidateQuestion["answerPresence"] = declaredNone ? "declared_none" : (answer || answerTextForPresence || hasPartReference ? "found" : "not_found");
  if (maxScore === undefined) {
    const partPoints = parts.filter((p) => p.points !== undefined).map((p) => p.points as number);
    if (parts.length > 0 && partPoints.length === parts.length) maxScore = partPoints.reduce((a, b) => a + b, 0);
    else if (rubricParsed.rubric.length > 0 && rubricParsed.rubric.every((r) => r.points !== undefined)) maxScore = rubricParsed.rubric.reduce((a, r) => a + (r.points ?? 0), 0);
  }
  if (guessedInfo.guessed) issues.push({ code: "guessed-type", message: `题型为根据题干/选项推测（${questionTypeMeta(type).label || type}），请核对`, severity: "info", field: "type" });
  if (!explicit && !guessedInfo.guessed) issues.push({ code: "missing-type", message: "未发现题型标签或可靠线索，请选择题型", severity: "error", field: "type" });
  if (answerPresence === "not_found") issues.push({ code: "missing-answer", message: "未找到参考答案，可补填或在候选上标记“本题无参考答案”", severity: "warning", field: "answer" });
  const spans: SourceSpan[] = [{ ...spanOfLines([seg.headerLine, ...seg.lines], "questions") }];
  const candidate = newCandidate({
    id: makeId(`${seed}:${seg.label}:${seg.header}`), number: seg.label, type,
    stem: finalStem, ...(material ? { material } : {}), ...(parts.length ? { parts } : {}),
    ...(maxScore !== undefined ? { maxScore } : {}), ...(rubricParsed.rubric.length ? { rubric: rubricParsed.rubric } : {}),
    choices, answer: answerTextForPresence && !answer ? answerTextForPresence : answer, ...(explanation ? { explanation } : {}),
    answerPresence, ...(answerPartLines.length && answerPresence === "found" ? { answerEvidence: [spanOfLines([seg.headerLine, ...seg.lines].slice(1), "questions")] } : {}),
    sourceSpans: spans, status: "needs_review", issues,
    original: { type, stem: finalStem, choices: [...choices], answer: answer || answerTextForPresence },
    ...(scope ? { chapter: scope.replace(/^#+\s*/, "") } : {}),
  });
  (candidate as CandidateQuestion & { _scope?: string })._scope = scope;
  return candidate;
}

const HEADER_SYNONYMS: Record<string, string[]> = {
  number: ["题号", "编号", "序号", "id", "number", "no"],
  stem: ["题目", "题干", "问题", "提问", "stem", "question", "内容"],
  type: ["题型", "类型", "type"],
  answer: ["答案", "参考答案", "answer", "正确答案"],
  explanation: ["解析", "答案解析", "说明", "解释", "explanation", "analysis"],
  choices: ["选项", "备选项", "choices", "options", "option"],
  material: ["材料", "背景", "阅读材料", "背景资料", "material"],
  parts: ["小问", "子问题", "分问", "parts", "subquestions"],
  rubric: ["评分要点", "要点", "评分标准", "采分点", "rubric", "scoring"],
  maxScore: ["分值", "满分", "总分", "score", "maxScore", "points"],
  tags: ["标签", "分类", "知识点", "tags"],
  difficulty: ["难度", "difficulty"],
};
const normHeader = (h: string): string => h.toLowerCase().replace(/[\s（）()：:]/g, "").replace(/[*_]/g, "");
function mapHeader(raw: string): string | null {
  const n = normHeader(raw);
  for (const [field, synonyms] of Object.entries(HEADER_SYNONYMS)) if (synonyms.some((s) => normHeader(s) === n)) return field;
  for (const [field, synonyms] of Object.entries(HEADER_SYNONYMS)) if (synonyms.some((s) => s.length >= 2 && n.includes(normHeader(s)))) return field;
  return null;
}

function parseChoiceCell(raw: string): string[] {
  const cleaned = raw.replace(/\r\n/g, "\n").trim(); if (!cleaned) return [];
  const byLines = cleaned.split("\n").map((l) => l.trim()).filter(Boolean);
  if (cleaned.includes("|")) return cleaned.split("|").map((s) => s.trim().replace(/^[A-H][.、．:：)）]\s*/, "")).filter(Boolean);
  const prefixed = byLines.map((l) => /^[A-H][.、．:：)）]\s*(.*)$/.exec(l)?.[1] ?? null);
  if (prefixed.filter((p) => p !== null).length >= 2) return prefixed.filter((p): p is string => p !== null);
  // 同一行“A. 栈 B. 队列 C. 树”按字母边界拆
  const inline = [...cleaned.matchAll(/(?:^|\s|[；;])[A-H][.、．:：)）]\s*(.*?)(?=(?:\s+[A-H][.、．:：)）])|$)/g)].map((m) => m[1].trim()).filter(Boolean);
  if (inline.length >= 2 && /^[A-H][.、．:：)）]/.test(cleaned)) return inline;
  if (prefixed.some((p) => p !== null)) return prefixed.filter((p): p is string => p !== null);
  if (cleaned.includes("\n")) return byLines;
  return [];
}

function parsePartsCell(raw: string): { parts: CandidatePart[]; } {
  const text = raw.replace(/\r\n/g, "\n").trim(); if (!text) return { parts: [] };
  if (text.startsWith("[")) { try { const arr = JSON.parse(text) as unknown; if (Array.isArray(arr) && arr.every((p) => p && typeof p === "object" && "prompt" in p)) return { parts: arr.map((p, i) => { const o = p as Record<string, unknown>; return { id: typeof o.id === "string" ? o.id : `p${i + 1}`, prompt: String(o.prompt ?? ""), ...(typeof o.reference === "string" ? { reference: o.reference } : {}), ...(typeof o.points === "number" ? { points: o.points } : {}), ...(Array.isArray(o.rubric) ? { rubric: o.rubric as RubricCriterion[] } : {}) }; }) }; } catch { /* 按行解析 */ } }
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean); const parts: CandidatePart[] = [];
  for (const line of lines) {
    const pm = /^(?:[（(]\s*(\d{1,2})\s*[)）]|[①②③④⑤⑥⑦⑧⑨⑩]|(?:小问|part)\s*\d+\s*[:：]?|p\d+\s*[:：])\s*(.+)$/i.exec(line);
    if (!pm) { if (parts.length) parts[parts.length - 1].prompt += `\n${line}`; continue; }
    let body = cleanInlineMd(pm[2]); let reference: string | undefined;
    const arrow = body.indexOf("=>"); if (arrow >= 0) { reference = body.slice(arrow + 2).trim(); body = body.slice(0, arrow).trim(); }
    let points: number | undefined; const pts = /[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[)）]\s*$/.exec(body); if (pts) { points = Number(pts[1]); body = body.slice(0, pts.index).trim(); }
    parts.push({ id: `p${parts.length + 1}`, prompt: body, ...(reference ? { reference } : {}), ...(points !== undefined ? { points } : {}) });
  }
  return { parts };
}

function parseRubricCell(raw: string): RubricCriterion[] {
  const text = raw.replace(/\r\n/g, "\n").trim(); if (!text) return [];
  return text.split("\n").map((line) => line.trim()).filter(Boolean).map((line, i) => parseCriterion(line, i + 1)).filter((r): r is RubricCriterion => !!r);
}

function recognizeTable(doc: SourceDocument, seed: string, issues: CandidateIssue[], unattached: { blockId: string; text: string; reason: string }[]): CandidateQuestion[] {
  const candidates: CandidateQuestion[] = [];
  for (const block of doc.blocks.filter((b) => b.kind === "table")) {
    const rows = block.rows ?? []; if (rows.length === 0) continue;
    if (rows.length === 1) { issues.push({ code: "table-header-only", message: "表格只有表头，没有数据行", severity: "warning" }); continue; }
    const header = rows[0].map((h) => h.trim());
    const mapping = header.map(mapHeader);
    if (!mapping.includes("stem") && !mapping.includes("number")) {
      issues.push({ code: "table-header", message: "表格缺少“题目/题干”列，已保留为未归属表格", severity: "error" });
      unattached.push({ blockId: block.id, text: rows.map((r) => r.join(" | ")).join("\n"), reason: "未映射到题目字段的表格" });
      continue;
    }
    const unknown = header.filter((h, i) => !mapping[i] && h.trim());
    if (unknown.length) issues.push({ code: "unknown-columns", message: `表格含未知列：${unknown.join("、")}；已保留在候选的额外字段中`, severity: "info" });
    const col = (field: string): number => mapping.indexOf(field);
    const emptyStemCount = { n: 0 };
    const seen = new Map<string, CandidateQuestion>();
    for (let r = 1; r < rows.length; r += 1) {
      const cells = rows[r]; const value = (f: string): string => { const i = col(f); return i >= 0 ? (cells[i] ?? "").trim() : ""; };
      if (cells.every((c) => !c.trim())) continue;
      const number = value("number").replace(/^Q/i, "").replace(/^0+(?=\d)/, ""); const stem = value("stem").trim();
      if (!stem) { emptyStemCount.n += 1; unattached.push({ blockId: block.id, text: cells.join(" | "), reason: `表格第 ${r + 1} 行缺少题干` }); continue; }
      const rawType = value("type"); const explicit = resolveAlias(rawType) || (rawType ? rawType : "");
      const rawChoices = parseChoiceCell(value("choices"));
      let choices = rawChoices;
      let rawAnswer = value("answer").trim();
      // 无选项列时，尝试从题干末尾/A.行识别
      if (choices.length === 0) { const embedded = rawChoicesFromStem(stem); if (embedded.choices.length >= 2) choices = embedded.choices; }
      let type = explicit && questionTypeMeta(explicit).grading !== "unknown" ? explicit : "";
      if (rawType && !explicit) issues.push({ code: "unknown-type", message: `表格第 ${r + 1} 行题型「${rawType}」未知，请选择规范题型`, severity: "error", field: "type" });
      const guessedInfo = guessType(stem, choices, type, rawAnswer);
      type = guessedInfo.type;
      if (rawType && !explicit) type = rawType;
      if (type === "truefalse" && choices.length === 0) choices = ["正确", "错误"];
      if (type === "truefalse") {
        if (/^(?:对|正确|是|T|TRUE|√)$/i.test(rawAnswer)) rawAnswer = "A";
        else if (/^(?:错|错误|否|F|FALSE|×)$/i.test(rawAnswer)) rawAnswer = "B";
      }
      if (choices.length >= 2 && rawAnswer) {
        const upper = rawAnswer.replace(/[,\s，、;；]+/g, "").toUpperCase();
        if (/^[A-H]{1,8}$/.test(upper)) rawAnswer = upper;
        else { const idx = choices.findIndex((c) => cleanInlineMd(c) === cleanInlineMd(rawAnswer)); if (idx >= 0) rawAnswer = String.fromCharCode(65 + idx); }
      }
      const material = value("material"); const partsInfo = parsePartsCell(value("parts")); const rubric = parseRubricCell(value("rubric"));
      let maxScore: number | undefined; const ms = value("maxScore"); if (ms) { const num = Number(ms.replace(/[^\d.]/g, "")); if (Number.isFinite(num) && num > 0) maxScore = num; }
      const tags = value("tags").split(/[,，、\s;；]+/).map((t) => t.trim()).filter(Boolean);
      const diffRaw = value("difficulty"); let difficulty: number | undefined;
      if (diffRaw) { const d = Number(diffRaw); if (Number.isInteger(d) && d >= 1 && d <= 5) difficulty = d; }
      const extra: Record<string, string> = {}; header.forEach((h, i) => { if (!mapping[i] && h.trim() && (cells[i] ?? "").trim()) extra[h.trim()] = cells[i]; });
      const answerPresence: CandidateQuestion["answerPresence"] = /^(?:无|暂无|未提供|本题无参考答案|\/|—|-)$/.test(rawAnswer) ? "declared_none" : rawAnswer ? "found" : "not_found";
      const cIssues: CandidateIssue[] = [];
      if (guessedInfo.guessed) cIssues.push({ code: "guessed-type", message: `题型为推测（${questionTypeMeta(type).label || type}），请核对`, severity: "info", field: "type" });
      if (!explicit && !guessedInfo.guessed) cIssues.push({ code: "missing-type", message: `表格第 ${r + 1} 行缺少题型`, severity: "error", field: "type" });
      const span: SourceSpan = { blockId: block.id, start: 0, end: stem.length, locator: { table: 1, row: r + 1 }, lineStart: block.lineStart, lineEnd: block.lineEnd };
      const candidate = newCandidate({ id: makeId(`${seed}:table:${r}:${number}:${stem}`), number: number || String(r), type, stem, ...(material ? { material } : {}), ...(partsInfo.parts.length ? { parts: partsInfo.parts } : {}), ...(maxScore !== undefined ? { maxScore } : {}), ...(rubric.length ? { rubric } : {}), choices, answer: rawAnswer, ...(value("explanation") ? { explanation: value("explanation") } : {}), answerPresence, ...(rawAnswer ? { answerEvidence: [span] } : {}), sourceSpans: [span], status: "needs_review", issues: cIssues, original: { type, stem, choices: [...choices], answer: rawAnswer }, ...(tags.length ? { tags } : {}), ...(difficulty !== undefined ? { difficulty } : {}), ...(Object.keys(extra).length ? { extra } : {}) });
      if (number) { const first = seen.get(number); if (first) { const issue: CandidateIssue = { code: "duplicate-number", message: `题号 ${number} 在表格中重复出现，需拆分合并或改号`, severity: "error", field: "number" }; candidate.issues.push(issue); first.issues.push({ ...issue }); } else seen.set(number, candidate); }
      candidates.push(candidate);
    }
    if (emptyStemCount.n) issues.push({ code: "empty-stem-rows", message: `表格有 ${emptyStemCount.n} 行缺少题干，已放入未归属内容`, severity: "warning" });
  }
  return candidates;
}

function rawChoicesFromStem(stem: string): { choices: string[]; cleanStem?: string } {
  const choices = choiceTextsFromLines(stem.split("\n")).choices;
  return { choices };
}

/**
 * 识别一个来源文档（题目卷/普通资料）；可选传入已单独提取的答案卷。
 * 返回候选、未归属块与全局 issues；不修改输入。
 */
export function recognizeDocument(doc: SourceDocument, options: { answerSheet?: SourceDocument; idSeed?: string } = {}): { candidates: CandidateQuestion[]; unattached: { blockId: string; text: string; reason: string }[]; issues: CandidateIssue[] } {
  const issues: CandidateIssue[] = []; const unattached: { blockId: string; text: string; reason: string }[] = [];
  const seed = options.idSeed ?? doc.sourceId;
  if (!doc.blocks.length) { issues.push({ code: "empty-source", message: "资料为空，未识别到任何内容", severity: "warning" }); return { candidates: [], unattached, issues }; }
  if (doc.format === "json" && doc.blocks.every((b) => b.kind !== "table")) { issues.push({ code: "no-questions", message: "未识别到题目：JSON 结构不是题目表格，原文已保留", severity: "info" }); return { candidates: [], unattached: doc.blocks.map((b) => ({ blockId: b.id, text: b.text ?? "", reason: "非表格 JSON 原文" })), issues }; }
  if (doc.warnings.some((w) => /不是纯文本|截断|解析失败/.test(w))) issues.push({ code: "source-warning", message: doc.warnings.join("；"), severity: "info" });
  if (doc.blocks.some((b) => b.kind === "table")) {
    const tableCandidates = recognizeTable(doc, seed, issues, unattached);
    for (const c of tableCandidates) evaluateCandidate(c);
    detectDuplicates(tableCandidates);
    for (const c of tableCandidates) delete (c as CandidateQuestion & { _scope?: string })._scope;
    return { candidates: tableCandidates, unattached, issues };
  }
  const lines = flattenLines(doc);
  // 同一份资料末尾的“参考答案/答案解析”大节：整段移到答案侧，按题号与题干配对。
  const answerSectionIndex = lines.findIndex((l) => ANSWER_SECTION.test(cleanInlineMd(l.text)));
  const mainLines = answerSectionIndex >= 0 ? lines.slice(0, answerSectionIndex) : lines;
  const trailingAnswerLines = answerSectionIndex >= 0 ? lines.slice(answerSectionIndex + 1) : [];
  const split = splitSegments(mainLines);
  if (split.segments.length === 0) {
    issues.push({ code: "no-questions", message: "没有发现带编号的题目；原文已保留，可从选中段落或整段创建候选", severity: "info" });
    for (const block of doc.blocks) unattached.push({ blockId: block.id, text: block.text ?? "", reason: "未识别到题号的原文" });
    return { candidates: [], unattached, issues };
  }
  unattached.push(...split.unattached);
  const candidates: CandidateQuestion[] = [];
  for (const seg of split.segments) {
    const scope = seg.scope.replace(/^#+\s*/, "").trim();
    const c = parseQuestionSegment(seg, seed, scope);
    candidates.push(c);
  }
  // 重复题号：同一作用域（或没有标题作用域时整卷）内重复 → blocked。
  detectDuplicates(candidates);
  const parsedAnswers: { records: AnswerRecord[]; warnings: string[] }[] = [];
  if (options.answerSheet) parsedAnswers.push(parseAnswerSheet(options.answerSheet));
  if (trailingAnswerLines.length) {
    let current: AnswerRecord | null = null; const records: AnswerRecord[] = []; let scope = "";
    for (const line of trailingAnswerLines) {
      const raw = line.text; const clean = cleanInlineMd(raw);
      if (/^(?:#{1,6}\s*)?[一二三四五六七八九十]+[、.．]/.test(raw) && !QUESTION_START.test(raw)) { scope = clean; continue; }
      const qm = QUESTION_START.exec(raw);
      if (qm) { if (current) records.push(current); current = { number: (qm[1] ?? qm[2] ?? qm[3] ?? "").replace(/^0+(?=\d)/, ""), scope, lines: qm[4] ? [cleanInlineMd(qm[4])] : [], line: line.line, blockId: line.blockId }; }
      else if (current) current.lines.push(raw);
      else if (clean) unattached.push({ blockId: line.blockId, text: raw, reason: "答案大节开头未归属的说明" });
    }
    if (current) records.push(current);
    parsedAnswers.push({ records, warnings: [] });
  }
  for (const parsed of parsedAnswers) {
    for (const w of parsed.warnings) issues.push({ code: "answer-sheet", message: w, severity: "warning" });
    applyAnswerSheet(candidates, parsed.records);
    const used = new Set<string>(); for (const c of candidates) for (const ev of c.answerEvidence ?? []) if (ev.role === "answers" && ev.blockId) used.add(`${ev.blockId}:${ev.lineStart}`);
    for (const rec of parsed.records) if (!used.has(`${rec.blockId}:${rec.line}`)) unattached.push({ blockId: rec.blockId, text: rec.lines.join("\n"), reason: `答案卷条目 ${rec.number} 未匹配到题目` });
  }
  for (const c of candidates) { evaluateCandidate(c); delete (c as CandidateQuestion & { _scope?: string })._scope; }
  return { candidates, unattached, issues };
}

function detectDuplicates(candidates: CandidateQuestion[]): void {
  const seen = new Map<string, CandidateQuestion>();
  for (const c of candidates) {
    if (!c.number) continue;
    const key = `${c.chapter ?? ""}::${c.number}`;
    const first = seen.get(key);
    if (first) {
      const issue: CandidateIssue = { code: "duplicate-number", message: `题号 ${c.number} 重复出现，请改号或合并被切碎的题目`, severity: "error", field: "number" };
      c.issues.push({ ...issue }); first.issues.push({ ...issue });
    } else seen.set(key, c);
  }
}

/** 题目卷 + 答案卷两个来源的便捷入口。 */
export function recognizeSources(inputs: { questions: SourceDocument; answers?: SourceDocument }): ReturnType<typeof recognizeDocument> {
  return recognizeDocument(inputs.questions, { answerSheet: inputs.answers });
}

export function candidateQuestionTypes(): { id: string; label: string }[] {
  return QUESTION_TYPE_DEFS.map((d) => ({ id: d.id, label: d.label }));
}

export function formatLabel(format: SourceFormat, title: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(title)?.[1]?.toUpperCase();
  return { paste: "粘贴文本", txt: ext || "TXT", md: "Markdown", csv: "CSV 表格", tsv: "TSV 表格", html: "HTML 文本", json: "JSON 表格", unknown: "文本" }[format];
}
