/** 代码编辑器纯逻辑：只返回新值/选区，不接触 DOM，便于撤销与草稿恢复测试。 */
export interface EditorSettings {
  lineNumbers: boolean;
  autoIndent: boolean;
  bracketPairs: boolean;
  currentLine: boolean;
  fontSize: number;
  wordWrap: boolean;
  tabSize: number;
}

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  lineNumbers: true, autoIndent: true, bracketPairs: true, currentLine: true,
  fontSize: 14, wordWrap: false, tabSize: 2,
};

export interface EditorEdit { value: string; start: number; end: number; }
/** 编辑快照只包含文本与选区，撤销栈不进入学习数据，也不会影响题目的稳定身份。 */
export interface EditorSnapshot { value: string; start: number; end: number; }
export interface EditorHistory { past: EditorSnapshot[]; future: EditorSnapshot[]; }
export const EDITOR_HISTORY_LIMIT = 100;
export function createEditorHistory(): EditorHistory { return { past: [], future: [] }; }
export function clearEditorHistory(history: EditorHistory): void { history.past = []; history.future = []; }
/** 新编辑使重做分支失效；历史满时丢弃最旧快照。 */
export function pushEditorHistory(history: EditorHistory, before: EditorSnapshot): void {
  const previous = history.past[history.past.length - 1];
  if (previous && previous.value === before.value) return;
  history.past.push({ ...before });
  if (history.past.length > EDITOR_HISTORY_LIMIT) history.past.shift();
  history.future = [];
}
export function undoEditorHistory(history: EditorHistory, current: EditorSnapshot): EditorSnapshot | null {
  const previous = history.past.pop();
  if (!previous) return null;
  history.future.push({ ...current });
  return previous;
}
export function redoEditorHistory(history: EditorHistory, current: EditorSnapshot): EditorSnapshot | null {
  const next = history.future.pop();
  if (!next) return null;
  history.past.push({ ...current });
  return next;
}
const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'", "`": "`" };
const OPENERS = "([{";
const CLOSERS = ")]}";

export function editorLineAt(value: string, cursor: number): number {
  return value.slice(0, Math.max(0, cursor)).split("\n").length - 1;
}

/**
 * 处理编辑器按键；返回 null 表示交给浏览器原生行为。
 * Tab 缩进多行/多空选区；Enter 保留缩进并在开括号后追加闭合；输入括号自动配对/跳过。
 */
export function applyEditorKey(value: string, selStart: number, selEnd: number, key: string, settings: EditorSettings): EditorEdit | null {
  const start = Math.max(0, Math.min(selStart, value.length));
  const end = Math.max(start, Math.min(selEnd, value.length));
  const indent = " ".repeat(settings.tabSize);
  if (key === "Shift+Tab") {
    if (start === end && !value.slice(start, end).includes("\n")) {
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const leading = value.slice(lineStart, start).match(/^[ \t]*/)?.[0] ?? "";
      const remove = leading.match(/^[ ]{1,}|^\t/)?.[0] ?? "";
      if (!remove) return { value, start, end };
      const next = value.slice(0, lineStart) + value.slice(lineStart + remove.length);
      const cursor = Math.max(lineStart, start - remove.length);
      return { value: next, start: cursor, end: cursor };
    }
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const block = value.slice(lineStart, end);
    const changed = block.split("\n").map((line) => {
      const leading = line.match(/^[ \t]*/)?.[0] ?? "";
      if (!leading) return line;
      const removeCount = leading.startsWith("\t") ? 1 : Math.min(leading.length, settings.tabSize);
      return line.slice(removeCount);
    }).join("\n");
    const removed = block.length - changed.length;
    if (removed === 0) return { value, start, end };
    return { value: value.slice(0, lineStart) + changed + value.slice(end), start: Math.max(lineStart, start - removed), end: Math.max(lineStart, end - removed) };
  }
  if (key === "Tab") {
    if (settings.autoIndent && value.slice(start, end).includes("\n")) {
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const block = value.slice(lineStart, end);
      const changed = block.replace(/^/gm, indent);
      return { value: value.slice(0, lineStart) + changed + value.slice(end), start: start + indent.length, end: end + changed.length };
    }
    return { value: value.slice(0, start) + indent + value.slice(end), start: start + indent.length, end: start + indent.length };
  }
  if (key === "Enter" && settings.autoIndent) {
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const before = value.slice(lineStart, start);
    const currentIndent = before.match(/^[ \t]*/)?.[0] ?? "";
    const previous = value.slice(Math.max(0, start - 1), start);
    const extra = OPENERS.includes(previous) && settings.bracketPairs ? indent : "";
    const next = value.slice(end, end + 1);
    const matching = OPENERS.includes(previous) && settings.bracketPairs && CLOSERS[OPENERS.indexOf(previous)] === next;
    const insertion = "\n" + currentIndent + extra + (matching ? "\n" + currentIndent : "");
    const cursor = start + 1 + currentIndent.length + extra.length;
    return { value: value.slice(0, start) + insertion + value.slice(end), start: cursor, end: cursor };
  }
  if (key === "Backspace" && start === end && settings.autoIndent && settings.bracketPairs) {
    const pair = value.slice(start - 1, start + 1);
    if ((["()", "[]", "{}"].includes(pair)) && start >= 1) {
      return { value: value.slice(0, start - 1) + value.slice(start + 1), start: start - 1, end: start - 1 };
    }
  }
  if (settings.bracketPairs && key.length === 1) {
    if (PAIRS[key]) {
      if (start !== end) return { value: value.slice(0, start) + key + value.slice(start, end) + PAIRS[key] + value.slice(end), start: start + 1, end: end + 1 };
      if (key === '"' || key === "'" || key === "`") {
        if (value[start] === key) return { value, start: start + 1, end: start + 1 };
      }
      const close = PAIRS[key];
      return { value: value.slice(0, start) + key + close + value.slice(end), start: start + 1, end: start + 1 };
    }
    if (CLOSERS.includes(key) && value[start] === key && start === end) return { value, start: start + 1, end: start + 1 };
  }
  return null;
}
