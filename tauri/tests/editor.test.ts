import { describe, expect, it } from "vitest";
import { DEFAULT_EDITOR_SETTINGS, EDITOR_HISTORY_LIMIT, applyEditorKey, createEditorHistory, editorLineAt, pushEditorHistory, redoEditorHistory, undoEditorHistory, type EditorSettings } from "../src/editor";

const on: EditorSettings = { ...DEFAULT_EDITOR_SETTINGS, tabSize: 2 };
const off: EditorSettings = { ...DEFAULT_EDITOR_SETTINGS, autoIndent: false, bracketPairs: false };

describe("代码编辑器纯逻辑", () => {
  it("从 CRLF/LF 文本正确计算零基光标行", () => {
    expect(editorLineAt("a\nb\n", 0)).toBe(0);
    expect(editorLineAt("a\nb\n", 2)).toBe(1);
    expect(editorLineAt("a\nb\n", 99)).toBe(2);
  });

  it("Tab 插入空格、保留选区后续内容；关闭自动缩进时仍可手动缩进", () => {
    expect(applyEditorKey("ac", 1, 1, "Tab", on)).toEqual({ value: "a  c", start: 3, end: 3 });
    expect(applyEditorKey("ac", 1, 1, "Tab", off)).toEqual({ value: "a  c", start: 3, end: 3 });
  });

  it("多行选区统一缩进并保持选中变形文本", () => {
    const edit = applyEditorKey("a\nb\nc", 2, 5, "Tab", on)!;
    expect(edit.value).toBe("a\n  b\n  c");
    expect(edit.value.slice(edit.start, edit.end)).toBe("b\n  c");
  });

  it("Enter 延续缩进，并在空括号之间创建中间行与闭合行", () => {
    expect(applyEditorKey("  foo", 5, 5, "Enter", on)).toMatchObject({ value: "  foo\n  ", start: 8, end: 8 });
    const between = applyEditorKey("if (x) {}", 8, 8, "Enter", on)!;
    expect(between.value).toBe("if (x) {\n  \n}");
    expect(between.start).toBe(11);
    expect(between.end).toBe(11);
    expect(applyEditorKey("if (x) {", 8, 8, "Enter", { ...on, bracketPairs: false })?.value).toBe("if (x) {\n");
  });

  it("Backspace 删除空括号对，不吞掉闭合符后仍有内容的括号", () => {
    expect(applyEditorKey("()", 1, 1, "Backspace", on)).toEqual({ value: "", start: 0, end: 0 });
    expect(applyEditorKey("(x)", 1, 1, "Backspace", on)).toBeNull();
    expect(applyEditorKey("()", 1, 1, "Backspace", { ...on, bracketPairs: false })).toBeNull();
  });

  it("自动配对选区并移动选区终点；行内引号不重复成对", () => {
    expect(applyEditorKey("abc", 0, 3, "(", on)).toEqual({ value: "(abc)", start: 1, end: 4 });
    expect(applyEditorKey("say \"hi\"", 4, 4, '"', on)).toEqual({ value: "say \"hi\"", start: 5, end: 5 });
    expect(applyEditorKey("say ", 4, 4, '"', on)).toEqual({ value: "say \"\"", start: 5, end: 5 });
  });

  it("跳过已输入的闭合引号/括号；普通字符返回 null 交回浏览器", () => {
    expect(applyEditorKey("()", 1, 1, ")", on)).toEqual({ value: "()", start: 2, end: 2 });
    expect(applyEditorKey("abc", 1, 1, "z", on)).toBeNull();
    expect(applyEditorKey("()", 1, 1, ")", off)).toBeNull();
  });

  it("反向或越界选区被规范化，不做越界插入", () => {
    expect(applyEditorKey("ab", 99, -4, "(", on)).toEqual({ value: "ab()", start: 3, end: 3 });
  });
});

describe("可配置编辑器的缩进与快照栈", () => {
  it("Shift+Tab 按 Tab 大小逐行减少缩进，无缩进文本保持原样", () => {
    const { value, start, end } = applyEditorKey("    a\n  b\nc", 0, 11, "Shift+Tab", { ...DEFAULT_EDITOR_SETTINGS, tabSize: 4 })!;
    expect(value).toBe("a\nb\nc");
    expect([start, end]).toEqual([0, 5]);
    expect(applyEditorKey("alpha", 3, 3, "Shift+Tab", DEFAULT_EDITOR_SETTINGS)?.value).toBe("alpha");
  });
  it("Tab 大小决定插入空格数，自动缩进与括号配对可以独立关闭", () => {
    const four = { ...DEFAULT_EDITOR_SETTINGS, tabSize: 4 };
    expect(applyEditorKey("x", 0, 0, "Tab", four)?.value).toBe("    x");
    expect(applyEditorKey("{", 1, 1, "Enter", off)).toBeNull();
    expect(applyEditorKey("a", 1, 1, "(", off)).toBeNull();
  });
  it("撤销可逐步前进与重做，新编辑丢弃旧重做分支，历史上限只保留最新快照", () => {
    const history = createEditorHistory();
    const one = { value: "a", start: 1, end: 1 };
    const two = { value: "ab", start: 2, end: 2 };
    pushEditorHistory(history, one);
    pushEditorHistory(history, one);
    expect(undoEditorHistory(history, two)).toEqual(one);
    expect(undoEditorHistory(history, one)).toBeNull();
    expect(redoEditorHistory(history, one)).toEqual(two);
    expect(undoEditorHistory(history, two)).toEqual(one);
    pushEditorHistory(history, { value: "a!", start: 2, end: 2 });
    expect(redoEditorHistory(history, { value: "a!", start: 2, end: 2 })).toBeNull();
    for (let i = 0; i < EDITOR_HISTORY_LIMIT + 20; i++) pushEditorHistory(history, { value: `v${i}`, start: 0, end: 0 });
    expect(history.past).toHaveLength(EDITOR_HISTORY_LIMIT);
    expect(history.past[0].value).toBe("v20");
  });
});
