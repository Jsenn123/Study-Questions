/**
 * 在线刷题 —— Markdown 渲染工具
 *
 * 题库里的 Markdown 是受限的轻量语法（见 md/FORMAT.md）：
 * 围栏代码块、行内代码、粗体、斜体、无序列表、表格、段落。
 * 这里刻意自实现而不用第三方 Markdown 库，以便精确控制题面里的
 * 多空占位符、选项行以及 HTML 转义策略（标签一律按纯文本显示）。
 */

export interface HighlightApi {
  highlightElement(element: HTMLElement): void;
}

export interface FencedCode {
  code: string;
  lang: string;
}

/** HTML 文本转义（覆盖 & < > " 四个字符，故同样可安全用于双引号属性值）。 */
export function escapeHtml(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 拼接到 HTML 属性时使用的别名，方便调用处标明场景。 */
export const escapeAttr = escapeHtml;

/**
 * 统一换行符：Windows 下编辑或粘贴的题库常带 CRLF，而解析与渲染用的正则
 * 都以 \n 为界（代码围栏后的换行、表格行尾、段落之间的空行）。
 * 混入 \r 会使这些匹配失败，因此在解析与渲染前统一归一到 \n。
 */
export function normalizeNewlines(value: string | null | undefined): string {
  return value ? value.replace(/\r\n?/g, "\n") : "";
}

/** 代码块的 HTML：转义后交给 highlight.js 着色（语言白名单只保留安全字符）。 */
export function codeBlockHtml(code: string | undefined, lang: string | undefined): string {
  const safeLang = (lang || "plaintext").replace(/[^\w+#.-]/g, "") || "plaintext";
  const escaped = (code || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<pre><code class="language-${escapeAttr(safeLang)}">${escaped}</code></pre>`;
}

/**
 * 拆出「整段就是一个围栏代码块」的文本（编程题的参考答案即此形式）；
 * 不是围栏形式时原样返回，语言留空。
 */
export function splitFencedCode(text: string | null | undefined): FencedCode {
  const raw = text || "";
  const match = normalizeNewlines(raw)
    .trim()
    .match(/^```([\w+#.-]*)[ \t]*\n([\s\S]*?)```$/);
  return match ? { code: match[2] ?? "", lang: match[1] ?? "" } : { code: raw, lang: "" };
}

/**
 * 将题干等 Markdown 文本压成干净的单行摘要，供复习列表、结果页与编辑器预览使用。
 * 去掉代码块、表格竖线、强调符号与多余空白，避免把裸语法直接展示给用户。
 */
export function plainTextPreview(text: string | null | undefined, maxLen = 120): string {
  if (!text) return "";
  let out = normalizeNewlines(text);
  out = out.replace(/```[\w+#.-]*\n[\s\S]*?```/g, " [代码] ");
  out = out.replace(/`([^`]+)`/g, "$1");
  out = out.replace(/^\s*\|[-\s|:]+\|\s*$/gm, " ");
  out = out.replace(/\|/g, " ");
  out = out.replace(/\*\*(.+?)\*\*/g, "$1");
  out = out.replace(/\*([^*]+)\*/g, "$1");
  out = out.replace(/^#{1,6}\s+/gm, "");
  out = out.replace(/^[-*+]\s+/gm, "");
  out = out.replace(/\s+/g, " ").trim();
  return out.length > maxLen ? `${out.slice(0, maxLen)}…` : out;
}

/**
 * 轻量 Markdown 渲染。
 * 处理顺序：代码块 → 整体 HTML 转义 → 行内格式 / 列表 → 表格 → 段落 → 还原占位符。
 * 代码块与表格先抽出为 %%CODEBLOCK_n%% / %%TABLE_n%% 占位符，
 * 避免其内部内容被后续的行内替换与分段逻辑破坏。
 */
export function renderMd(text: string | null | undefined): string {
  if (!text) return "";
  let result = normalizeNewlines(text);

  // 步骤 1：抽出代码块，替换为占位符（前后补空行使其独立成段）
  const codeBlocks: string[] = [];
  result = result.replace(/```([\w+#.-]*)\n([\s\S]*?)```/g, (_match, lang: string, code: string) => {
    const index = codeBlocks.length;
    codeBlocks.push(codeBlockHtml(code, lang));
    return `\n\n%%CODEBLOCK_${index}%%\n\n`;
  });

  // 步骤 1.5：代码块之外的正文整体转义，此后只在纯文本上拼装 HTML。
  // 题库里写的标签本来就是题目内容（如 <div>、#include <stdio.h>），
  // 不转义会被浏览器当成真实元素，同时也堵住题面注入脚本的口子。
  result = escapeHtml(result);

  // 步骤 2：先抽出行内代码为占位符，避免其内部的 * / ** / - 被误解析为排版语法
  const inlineCodes: string[] = [];
  result = result.replace(/`([^`]+)`/g, (_match, code: string) => {
    const index = inlineCodes.length;
    inlineCodes.push(`<code>${code}</code>`);
    return `%%INLINECODE_${index}%%`;
  });
  result = result.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  // 先保护 ASCII 字母数字之间的 *（如 a*b、2*a），避免被误判为斜体标记
  result = result.replace(/([a-zA-Z0-9])\*([a-zA-Z0-9])/g, "$1%%STAR%%$2");
  result = result.replace(/\*(.+?)\*/g, "<em>$1</em>");
  result = result.replace(/%%STAR%%/g, "*");
  result = result.replace(/^- (.+)/gm, "<li>$1</li>");
  // 只吃掉列表项「之间」的换行，末尾那个留给分段逻辑
  result = result.replace(/(?:<li>.*<\/li>\n)*<li>.*<\/li>/g, "<ul>$&</ul>");

  // 步骤 3：抽出 Markdown 表格，替换为占位符
  // 表格各行（包括最后一行）都以换行结尾才便于逐行匹配；补一个换行不会改变最终输出。
  if (!result.endsWith("\n")) result += "\n";
  const tableBlocks: string[] = [];
  result = result.replace(
    /((?:^\|.+\|\n)+(?:^\|[-\s|:]+?\|\n)(?:^\|.+\|\n)*)/gm,
    (match) => {
      const rows = match.trim().split("\n");
      if (rows.length < 2) return match;
      const parseRow = (row: string): string[] => {
        const parts = row.split("|");
        // 去掉首尾外框管道符产生的空单元格，保留中间的空单元格
        if (parts[0]?.trim() === "") parts.shift();
        if (parts.length && parts[parts.length - 1]?.trim() === "") parts.pop();
        return parts;
      };
      let html = '<table class="md-table"><thead><tr>';
      for (const cell of parseRow(rows[0] ?? "")) html += `<th>${cell.trim()}</th>`;
      html += "</tr></thead><tbody>";
      for (let r = 2; r < rows.length; r++) {
        html += "<tr>";
        for (const cell of parseRow(rows[r] ?? "")) html += `<td>${cell.trim()}</td>`;
        html += "</tr>";
      }
      html += "</tbody></table>";
      const index = tableBlocks.length;
      tableBlocks.push(html);
      return `\n\n%%TABLE_${index}%%\n\n`;
    },
  );

  // 步骤 4：按空行分段包裹 <p>（占位符与列表块本身已是块级元素，跳过包裹）
  result = result
    .split("\n\n")
    .map((para) => {
      const trimmed = para.trim();
      if (!trimmed) return "";
      const isBlock =
        trimmed.startsWith("%%CODEBLOCK_") ||
        trimmed.startsWith("%%TABLE_") ||
        trimmed.startsWith("<ul>") ||
        trimmed.startsWith("<li>");
      if (isBlock) return trimmed;
      return `<p>${trimmed.replace(/\n/g, "<br>")}</p>`;
    })
    .join("\n");

  // 步骤 5：还原代码块与表格占位符（先匹配被 <p> 包裹的形式，再匹配裸占位符）
  for (let i = 0; i < codeBlocks.length; i++) {
    const block = codeBlocks[i] ?? "";
    result = result.replace(`<p>%%CODEBLOCK_${i}%%</p>`, block);
    result = result.replace(`%%CODEBLOCK_${i}%%`, block);
  }
  for (let j = 0; j < tableBlocks.length; j++) {
    const block = tableBlocks[j] ?? "";
    result = result.replace(`<p>%%TABLE_${j}%%</p>`, block);
    result = result.replace(`%%TABLE_${j}%%`, block);
  }
  for (let k = 0; k < inlineCodes.length; k++) {
    const code = inlineCodes[k] ?? "";
    result = result.replace(`%%INLINECODE_${k}%%`, code);
  }
  return result;
}

function getHljs(): HighlightApi | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { hljs?: HighlightApi }).hljs;
}

const LANGUAGE_FILES: Record<string, string> = {
  java: "java", python: "python", py: "python", javascript: "javascript", js: "javascript",
  cpp: "cpp", "c++": "cpp", cxx: "cpp", go: "go", rust: "rust", rs: "rust", c: "c",
  csharp: "csharp", "c#": "csharp", cs: "csharp", sql: "sql", typescript: "typescript", ts: "typescript",
  php: "php", ruby: "ruby", rb: "ruby", swift: "swift", kotlin: "kotlin", kt: "kotlin",
  scala: "scala", r: "r", bash: "bash", sh: "bash", shell: "bash", css: "css", json: "json",
  xml: "xml", html: "xml", yaml: "yaml", yml: "yaml", markdown: "markdown", md: "markdown",
};
const languageLoads = new Map<string, Promise<void>>();

function loadLanguage(file: string): Promise<void> {
  const existing = languageLoads.get(file);
  if (existing) return existing;
  const pending = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `/lib/highlightjs/${file}.min.js`;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`无法加载 ${file} 代码高亮语言包`));
    document.head.appendChild(script);
  });
  languageLoads.set(file, pending);
  pending.catch(() => languageLoads.delete(file));
  return pending;
}

/** 仅加载容器中实际出现的本地语言包；语言包失败时保留已转义的纯文本代码。 */
export function highlightCode(container: ParentNode): void {
  const hljs = getHljs();
  if (!hljs) return;
  container.querySelectorAll<HTMLElement>("pre code").forEach((block) => {
    if (block.dataset.highlighted === "yes" || block.dataset.highlightPending === "yes") return;
    const languageClass = [...block.classList].find((name) => name.startsWith("language-"));
    const language = languageClass?.slice("language-".length).toLowerCase() ?? "";
    const file = LANGUAGE_FILES[language];
    const apply = () => {
      if (!block.isConnected) return;
      try { hljs.highlightElement(block); block.dataset.highlighted = "yes"; }
      catch { /* 未知语言或高亮失败时保留纯文本。 */ }
    };
    if (!file) { apply(); return; }
    block.dataset.highlightPending = "yes";
    void loadLanguage(file).then(apply).catch(() => {}).finally(() => { delete block.dataset.highlightPending; });
  });
}
