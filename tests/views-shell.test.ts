import { describe, expect, it } from "vitest";
import { ABOUT } from "../src/about";
import { escapeAttr, escapeHtml } from "../src/markdown";
import { blankVault } from "../src/vault";
import { renderHomeView } from "../src/views/home";
import { renderConfirmOverlay, renderKeyboardHelpOverlay } from "../src/views/overlays";
import { renderAboutView, renderSettingsView } from "../src/views/settings";

describe("页面壳视图", () => {
  it("首页空状态由题库数据渲染，包含示例题库与主要导入入口", () => {
    const html = renderHomeView({
      vault: blankVault(0), warning: "", dueAllCount: () => 0, dueForBank: () => [],
      esc: escapeHtml, attr: escapeAttr, formatDuration: () => "00:00", stamp: () => "日期",
    });
    expect(html).toContain("从第一套题开始");
    expect(html).toContain('data-action="load-sample"');
    expect(html).toContain('data-action="import-markdown"');
    expect(html).not.toContain("quiz-mode-picker");
  });

  it("设置、关于与确认弹窗会转义动态文字", () => {
    const vault = blankVault(0);
    const settings = renderSettingsView({ warning: "", vault, dataSize: 2048, storageBlocked: false, saveStatus: "saved", saveError: "", about: ABOUT, esc: escapeHtml });
    expect(settings).toContain("2.0 KB");
    expect(settings).toContain('value="2"');
    expect(settings).toContain("还没有导出过完整备份");
    const about = renderAboutView({ ...ABOUT, title: "<title>" as typeof ABOUT.title }, escapeHtml);
    expect(about).toContain("&lt;title&gt;");
    const confirm = renderConfirmOverlay({ title: "<确认>", html: "正文", confirmLabel: "继续" }, escapeHtml, escapeAttr);
    expect(confirm).toContain("&lt;确认&gt;");
    const readonlyConfirm = renderConfirmOverlay({ title: "版本历史", html: "列表", confirmLabel: "关闭", dismissOnly: true }, escapeHtml, escapeAttr);
    expect(readonlyConfirm).not.toContain("取消 / 返回");
    expect(renderKeyboardHelpOverlay("study")).toContain("Ctrl");
  });
});
