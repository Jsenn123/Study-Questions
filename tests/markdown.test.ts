import { describe, expect, it } from "vitest";
import {
  codeBlockHtml,
  escapeAttr,
  escapeHtml,
  normalizeNewlines,
  renderMd,
  splitFencedCode,
} from "../src/markdown";

describe("escapeHtml / escapeAttr", () => {
  it("转义 & < > \" 四个字符", () => {
    expect(escapeHtml('<img src=x onerror="alert(1)"> & more')).toBe(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; more",
    );
    expect(escapeAttr(`a"b'c`)).toBe("a&quot;b'c");
    expect(escapeHtml("")).toBe("");
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });
});

describe("normalizeNewlines", () => {
  it("CRLF 与单独 CR 统一为 LF", () => {
    expect(normalizeNewlines("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
    expect(normalizeNewlines(null)).toBe("");
    expect(normalizeNewlines(undefined)).toBe("");
  });
});

describe("codeBlockHtml / splitFencedCode", () => {
  it("代码块内容转义并限制语言名白名单", () => {
    expect(codeBlockHtml('if (a < b && c > d) "x";', "cpp")).toBe(
      '<pre><code class="language-cpp">if (a &lt; b &amp;&amp; c &gt; d) "x";</code></pre>',
    );
    expect(codeBlockHtml("x", 'js" onmouseover="evil')).toBe(
      '<pre><code class="language-jsonmouseoverevil">x</code></pre>',
    );
    expect(codeBlockHtml("x", "")).toBe('<pre><code class="language-plaintext">x</code></pre>');
  });

  it("整段围栏代码拆出语言与代码体，兼容 CRLF", () => {
    expect(splitFencedCode("```python\r\ndef f():\r\n    return 1\r\n```")).toEqual({
      lang: "python",
      code: "def f():\n    return 1\n",
    });
    expect(splitFencedCode("plain code")).toEqual({ lang: "", code: "plain code" });
    expect(splitFencedCode("```c++\nint main(){}\n```")).toEqual({
      lang: "c++",
      code: "int main(){}\n",
    });
    expect(splitFencedCode(null)).toEqual({ lang: "", code: "" });
  });
});

describe("renderMd", () => {
  it("空输入返回空串", () => {
    expect(renderMd("")).toBe("");
    expect(renderMd(null)).toBe("");
    expect(renderMd(undefined)).toBe("");
  });

  it("原始 HTML 一律转义，脚本标签不会进入输出", () => {
    const html = renderMd('<img src=x onerror="alert(1)"> <script>alert(2)</script>');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
  });

  it("段落与单换行", () => {
    expect(renderMd("第一行\r\n第二行\r\n\r\n第二段")).toBe(
      "<p>第一行<br>第二行</p>\n<p>第二段</p>",
    );
  });

  it("围栏代码块独立成块且内容被转义（不被 Markdown 行内规则破坏）", () => {
    const src = '阅读代码：\n\n```java\nif (a < b && c > d) { System.out.println("**raw**"); }\n```\n\n输出？';
    const html = renderMd(src);
    expect(html).toContain('<pre><code class="language-java">');
    expect(html).toContain("if (a &lt; b &amp;&amp; c &gt; d)");
    // 代码块正文按文本节点输出，只需转义 & < >；引号和星号原样保留
    expect(html).toContain('"**raw**"');
    expect(html).not.toContain("<strong>raw</strong>");
    expect(html).not.toContain("<p>%%CODEBLOCK");
    expect(html).toContain("<p>阅读代码：</p>");
    expect(html).toContain("<p>输出？</p>");
  });

  it("行内代码、粗体、斜体与乘号保护", () => {
    expect(renderMd("`a < b` 与 **重点** 和 *提示*")).toBe(
      "<p><code>a &lt; b</code> 与 <strong>重点</strong> 和 <em>提示</em></p>",
    );
    expect(renderMd("表达式 a*b + 2*a 保持不变")).toBe("<p>表达式 a*b + 2*a 保持不变</p>");
    expect(renderMd("a*b*c")).not.toContain("<em>");
  });

  it("无序列表合成一个 ul", () => {
    expect(renderMd("- 甲\n- 乙\n- 丙")).toBe("<ul><li>甲</li>\n<li>乙</li>\n<li>丙</li></ul>");
    expect(renderMd("说明：\n- 甲\n- 乙")).toContain("<li>甲</li>");
  });

  it("Markdown 表格渲染为 table.md-table", () => {
    const src = [
      "| 状态码 | 含义 | 分类 |",
      "|--------|------|------|",
      "| 200 | 请求成功 | 成功 |",
      "| 404 | 资源不存在 | 客户端错误 |",
    ].join("\n");
    const html = renderMd(src);
    expect(html).toContain('<table class="md-table"><thead><tr><th>状态码</th><th>含义</th><th>分类</th></tr></thead><tbody>');
    expect(html).toContain("<tr><td>200</td><td>请求成功</td><td>成功</td></tr>");
    expect(html).toContain("<tr><td>404</td><td>资源不存在</td><td>客户端错误</td></tr>");
    expect(html).toContain("</tbody></table>");
    expect(html).not.toContain("<p>|");
  });

  it("表格单元格里的 HTML 被转义且没有多余空单元格", () => {
    const html = renderMd("| 表达式 | 结果 |\n|---|---|\n| `<b>a</b>` | a < b |\n");
    expect(html).toContain("<td><code>&lt;b&gt;a&lt;/b&gt;</code></td>");
    expect(html).toContain("<td>a &lt; b</td>");
    expect(html).not.toContain("<th></th>");
    expect(html).not.toContain("<td></td>");
  });

  it("代码块与表格可以同时出现且各自还原", () => {
    const src = "```js\nlet a = 1;\n```\n\n| 列 |\n|---|\n| 值 |\n\n```js\nlet b = 2;\n```";
    const html = renderMd(src);
    expect(html.match(/<pre><code/g)).toHaveLength(2);
    expect(html).toContain("let a = 1;");
    expect(html).toContain("let b = 2;");
    expect(html).toContain('<table class="md-table">');
    expect(html).not.toContain("%%CODEBLOCK");
    expect(html).not.toContain("%%TABLE");
  });

  it("支持含符号的语言围栏，且行内代码内部不被粗体/斜体误解析", () => {
    const cpp = renderMd("```c++\nint main() {}\n```");
    expect(cpp).toContain('<pre><code class="language-c++">');
    const csharp = renderMd("```c#\nvar x = 1;\n```");
    expect(csharp).toContain('<pre><code class="language-c#">');
    const inline = renderMd("`a**b**c` 与 `*raw*`");
    expect(inline).toBe("<p><code>a**b**c</code> 与 <code>*raw*</code></p>");
  });
});
