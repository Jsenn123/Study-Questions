"""离线浏览器回归：真实加载 tauri/dist，覆盖七题型、编程自评、键盘焦点、分页与懒渲染。

前置：在 tauri/ 运行 npm run build；安装 Python 版 Playwright。默认使用本机 Chrome/Edge，
也可用 STUDY_E2E_BROWSER 指定浏览器可执行文件。测试自有临时 HTTP 服务，不连接真实学习数据。
"""
from __future__ import annotations

import os
import sys
import traceback
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import Browser, Page, sync_playwright

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DIST = ROOT / "tauri" / "dist"
SAMPLE = ROOT / "md" / "sample.md"


def package_version() -> str:
    return "v" + json.loads((HERE.parent / "package.json").read_text(encoding="utf-8"))["version"]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def browser_path() -> str | None:
    if os.environ.get("STUDY_E2E_BROWSER"):
        return os.environ["STUDY_E2E_BROWSER"]
    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
    ]
    return next((p for p in candidates if Path(p).is_file()), None)


def open_fixture(page: Page, base: str) -> None:
    page.goto(base, wait_until="networkidle")
    with page.expect_file_chooser() as chooser:
        page.locator('[data-action="import-markdown"]').first.click()
    chooser.value.set_files(str(SAMPLE))
    page.wait_for_selector('[role="dialog"]')
    assert "9 道导入题" in page.locator('[role="dialog"]').inner_text()
    page.locator('[data-action="confirm-import"]').click()
    page.wait_for_timeout(250)
    assert page.locator('[data-action="start-bank"]').count() >= 1


def smoke(browser: Browser, base: str) -> None:
    context = browser.new_context(viewport={"width": 1440, "height": 960}, accept_downloads=True)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    open_fixture(page, base)

    def action(name: str, nth: int = 0) -> None:
        page.locator(f'[data-action="{name}"]').nth(nth).click()
        page.wait_for_timeout(70)

    def answer(label: str) -> None:
        actual = page.locator(".answer-label").inner_text()
        assert label in actual, actual

    def next_question() -> None:
        action("next-question")

    page.locator('[data-action="start-bank"]').click()
    page.wait_for_selector(".study-shell")
    # 选择/判断。
    page.locator('[data-action="select-option"][data-letter="B"]').click()
    answer("回答正确")
    next_question()
    for letter in "ACD":
        page.locator(f'[data-action="select-option"][data-letter="{letter}"]').click()
    action("confirm-multi")
    answer("回答正确")
    next_question()
    page.locator('[data-action="select-option"][data-letter="A"]').click()
    answer("回答正确")
    next_question()
    # 单空、有序多空、乱序多空与备选写法。
    page.locator("#fill-answer").fill("{}")
    action("submit-fill")
    answer("回答正确")
    next_question()
    for i, value in enumerate(["GET", "POST", "DELETE"], 1):
        page.locator(f'input[data-blank="{i}"]').fill(value)
    action("submit-fill")
    answer("回答正确")
    next_question()
    for i, value in enumerate(["堆排序", "quicksort", "归并排序"], 1):
        page.locator(f'input[data-blank="{i}"]').fill(value)
    action("submit-fill")
    answer("回答正确")
    next_question()
    # 代码选择、代码填空、编程自评。
    page.locator('[data-action="select-option"][data-letter="B"]').click()
    answer("回答正确")
    next_question()
    page.locator("#fill-answer").fill("f.read()")
    action("submit-fill")
    answer("回答正确")
    next_question()
    editor = page.locator("textarea.code-editor")
    assert editor.count() == 1
    editor.fill("def is_palindrome(s):\n    return True")
    action("submit-fill")
    assert page.locator('[data-action="assess-programming"]').count() == 2
    assert page.locator(".explanation-box").count() >= 1
    page.locator('[data-action="assess-programming"][data-kind="mastered"]').click()
    page.wait_for_timeout(100)
    action("finish-open")
    action("confirm-accept")
    page.wait_for_selector(".view-result")
    report = page.locator(".view-result").inner_text()
    assert "100" in page.locator(".result-score").inner_text(), report
    assert "编程自评" in report, report
    # 刷新后题库与完成记录保留，不误恢复为未提交草稿。
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(250)
    assert "示例题库" in page.locator("body").inner_text()
    assert not errors, errors
    context.close()
    print("PASS smoke: 7 题型 / 即时判分 / 编程自评 / 交卷 / 持久化")


def keyboard(browser: Browser, base: str) -> None:
    context = browser.new_context(viewport={"width": 1280, "height": 600})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    open_fixture(page, base)
    page.locator('[data-action="start-bank"]').first.click()
    page.wait_for_selector(".study-shell")
    page.wait_for_timeout(150)

    def current() -> str:
        return page.locator(".study-toolbar").inner_text()

    def active(selector: str) -> bool:
        return bool(page.evaluate("s => !!document.activeElement?.matches(s)", selector))

    def live() -> str:
        return page.locator("#sr-live").inner_text()

    # 选择只更新题卡，未变化区域 DOM 身份、滚动位置、真实焦点保留；只播报一次。
    page.evaluate("window.__side=document.querySelector('.study-side');window.__toolbar=document.querySelector('.study-toolbar');window.scrollTo(0,80)")
    scroll_before = page.evaluate("window.scrollY")
    page.evaluate("document.querySelector('[data-action=select-option][data-letter=B]').click()")
    page.wait_for_timeout(60)
    assert page.evaluate("window.__side===document.querySelector('.study-side')")
    assert page.evaluate("window.__toolbar===document.querySelector('.study-toolbar')")
    assert "回答正确" in page.locator(".answer-label").inner_text()
    assert active(".answer-label")
    assert abs(page.evaluate("window.scrollY") - scroll_before) <= 1
    assert live() == "回答正确，已揭示答案与解析", live()

    # 切题不重复播报；方向键移动题位，焦点落到题目起点。
    page.locator("#sr-live").evaluate("el => { el.textContent = ''; }")
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(60)
    assert "2 / 9" in current()
    assert page.evaluate("window.__side===document.querySelector('.study-side')")
    assert active(".question-stem")
    assert live() == ""

    # 多选字母切换保留焦点、ARIA selected 状态；Ctrl+Enter 提交并前进。
    for letter in ["a", "c", "d"]:
        page.keyboard.press(letter)
        page.wait_for_timeout(25)
    assert page.locator('[data-action="select-option"][data-letter="A"]').get_attribute("aria-pressed") == "true"
    assert active('[data-action="select-option"][data-letter="D"]')
    assert live() == "已选择 A、C、D"
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(60)
    assert "3 / 9" in current()
    assert active(".question-stem")
    assert "回答正确" in live()

    page.keyboard.press("Shift+F")
    page.wait_for_timeout(40)
    assert page.locator('[data-action="toggle-star"]').get_attribute("aria-pressed") == "true"
    assert active('[data-action="toggle-star"]')
    assert "已收藏当前题目" in live()
    page.keyboard.press("a")
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(50)
    assert "4 / 9" in current()

    # 文本输入区方向键/字母属于原生编辑，不作为全局快捷键。
    page.locator("#fill-answer").focus()
    page.keyboard.type("{}")
    page.keyboard.press("ArrowLeft")
    page.keyboard.type("x")
    assert page.locator("#fill-answer").input_value() == "{x}"
    assert "4 / 9" in current()
    page.keyboard.press("Backspace")
    assert page.locator("#fill-answer").input_value() == "{}"
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(60)
    assert "5 / 9" in current()
    assert active(".question-stem")

    for i, value in enumerate(["GET", "POST", "DELETE"], 1):
        page.locator(f'input[data-blank="{i}"]').fill(value)
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(45)
    assert "6 / 9" in current()
    for i, value in enumerate(["quicksort", "归并排序", "堆排序"], 1):
        page.locator(f'input[data-blank="{i}"]').fill(value)
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(45)
    assert "7 / 9" in current()
    page.keyboard.press("b")
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(50)
    assert "8 / 9" in current()

    # 文本域替换选区；自动保存去抖不重建编辑器，也不丢选区。
    editor = page.locator("#fill-answer")
    editor.fill("f.read()")
    editor.evaluate("el => { el.focus(); el.setSelectionRange(2, 5); }")
    page.keyboard.type("X")
    assert editor.input_value() == "f.Xd()"
    assert "8 / 9" in current()
    editor.fill("f.read()")
    editor.evaluate("el => { el.focus(); el.setSelectionRange(1, 4); window.__editor=el; }")
    page.wait_for_timeout(850)
    assert page.evaluate("window.__editor===document.querySelector('#fill-answer')")
    assert editor.evaluate("el => [el.selectionStart,el.selectionEnd]") == [1, 4]
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(55)
    assert "9 / 9" in current()
    assert active(".question-stem")

    # 编程作答支持原生撤销；最后一题 Ctrl+Enter 为交卷确认，而非静默交卷。
    editor = page.locator("#fill-answer")
    answer = "def is_palindrome(s):\n    return s == s[::-1]"
    editor.fill(answer)
    editor.focus()
    page.keyboard.press("Control+z")
    assert editor.input_value() != answer
    assert "9 / 9" in current()
    editor.fill(answer)
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(60)
    assert page.locator('[role="dialog"]').count() == 1
    assert "本轮共 9 题" in page.locator('[role="dialog"]').inner_text()

    # 结果标题接管焦点；首屏只挂 6 条摘要，不渲染详情或代码高亮。
    page.locator('[data-action="confirm-accept"]').click()
    page.wait_for_selector(".view-result")
    page.wait_for_timeout(80)
    assert active(".result-hero h1")
    assert page.locator(".result-answer-toggle").count() == 6
    assert page.locator(".result-answer-body").count() == 0
    assert page.locator(".result-answers .hljs").count() == 0
    assert page.locator(".result-answer-toggle").first.get_attribute("aria-expanded") == "false"

    first = page.locator(".result-answer-toggle").first
    first.click()
    page.wait_for_timeout(50)
    first = page.locator(".result-answer-toggle").first
    assert first.get_attribute("aria-expanded") == "true"
    assert active('[data-action="toggle-result-answer"][data-index="0"]')
    assert page.locator(".result-answer-body").count() == 1
    assert "回答正确" in page.locator(".result-answer-body .answer-label").inner_text()
    first.click()
    page.wait_for_timeout(40)
    assert first.get_attribute("aria-expanded") == "false"
    assert page.locator(".result-answer-body").count() == 0

    page.locator('[data-action="toggle-all-results"]').click()
    page.wait_for_timeout(60)
    assert page.locator(".result-answer-body").count() == 6
    assert active('[data-action="toggle-all-results"]')
    page.locator('[data-action="result-page"][data-page="1"]').click()
    page.wait_for_timeout(70)
    assert page.locator(".result-answer-toggle").count() == 9
    assert active('[data-action="toggle-result-answer"][data-index="6"]')
    assert page.locator(".result-answer-body").count() == 6
    new_row = page.locator('.result-answer-toggle[data-index="6"]')
    assert new_row.get_attribute("aria-expanded") == "false"
    new_row.click()
    page.wait_for_timeout(50)
    assert active('[data-action="toggle-result-answer"][data-index="6"]')
    assert page.locator(".result-answer-body").count() == 7
    assert page.locator(".result-answer-body pre").count() > 0
    page.locator('[data-action="result-page"][data-page="0"]').click()
    page.wait_for_timeout(50)
    assert page.locator(".result-answer-toggle").count() == 6
    assert active('[data-action="toggle-result-answer"][data-index="0"]')
    assert page.locator(".result-answer-body").count() == 6
    assert not errors, errors
    context.close()
    print("PASS keyboard: DOM 驻留 / 单选多选与输入隔离 / 焦点 / 单选播报 / 懒渲染 / 分页与展开缓存")


def regressions(browser: Browser, base: str) -> None:
    """v1.0.1：模式入口、暂停冻结与草稿隔离、题目区域焦点环回归。"""
    context = browser.new_context(viewport={"width": 1440, "height": 960})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    open_fixture(page, base)

    def seconds(text: str) -> int:
        parts = [int(part) for part in text.strip().split(":")]
        assert len(parts) in (2, 3), text
        return sum(value * (60 ** (len(parts) - 1 - i)) for i, value in enumerate(parts))

    def no_focus_ring(selector: str) -> None:
        state = page.evaluate(
            """selector => {
                const el = document.querySelector(selector);
                if (!el) return null;
                const style = getComputedStyle(el);
                return { focused: document.activeElement === el, outline: style.outlineStyle, width: style.outlineWidth };
            }""",
            selector,
        )
        assert state and state["focused"], (selector, state)
        # outline-width 可保留主题刻度；outline-style: none 才表示浏览器不绘制焦点环。
        assert state["outline"] == "none", (selector, state)

    # 答题模式与「开始刷题 / 专项训练」并列在题库卡片操作区；设置中不再重复出现。
    picker = page.locator(".bank-actions .quiz-mode-picker")
    assert picker.count() == 1 and picker.is_visible()
    assert picker.locator('[data-action="set-quiz-mode"]').count() == 2
    assert picker.get_attribute("role") == "group"
    assert picker.locator('[data-mode="instant"]').get_attribute("aria-pressed") == "true"
    page.locator('.app-nav [data-view="settings"]').click()
    page.wait_for_selector(".settings-card")
    assert page.locator('[data-setting="savedQuizMode"]').count() == 0
    assert "默认答题模式" not in page.locator("main").inner_text()
    page.locator('.app-nav [data-view="home"]').click()
    page.wait_for_selector(".bank-card")
    page.locator('[data-action="set-quiz-mode"][data-mode="batch"]').click()
    assert page.locator('[data-action="set-quiz-mode"][data-mode="batch"]').get_attribute("aria-pressed") == "true"
    assert page.locator('[data-action="set-quiz-mode"][data-mode="instant"]').get_attribute("aria-pressed") == "false"
    page.wait_for_function("document.querySelector('#save-status')?.classList.contains('saved')")
    page.reload(wait_until="networkidle")
    page.wait_for_selector(".quiz-mode-picker")
    assert page.locator('[data-action="set-quiz-mode"][data-mode="batch"]').get_attribute("aria-pressed") == "true"

    page.locator('[data-action="start-bank"]').click()
    page.wait_for_selector(".study-shell")
    assert "整套交卷" in page.locator(".study-side .eyebrow").inner_text()
    assert "先完成整套" in page.locator(".study-toolbar").inner_text()
    page.locator('[data-action="select-option"][data-letter="B"]').click()
    assert page.locator('[data-action="select-option"][data-letter="B"]').get_attribute("aria-pressed") == "true"
    assert page.locator(".answer-label").count() == 0
    assert "1 / 9 已作答" in page.locator(".side-progress").inner_text()

    # 暂停即锁定题卡与导航；所有全局作答/切换快捷键、Ctrl+Enter 与收藏均失效。
    page.wait_for_timeout(1150)
    page.locator('.side-actions [data-action="toggle-pause"]').click()
    page.wait_for_selector(".paused-panel")
    assert page.locator(".question-card, .options-list, .study-submit, #fill-answer").count() == 0
    assert "作答与切题均已冻结" in page.locator(".study-shortcuts").inner_text()
    assert "1 / 9 题" in page.locator(".study-toolbar").inner_text()
    assert "草稿已暂停" in page.locator(".study-toolbar").inner_text()
    assert page.locator(".q-navigator button:not(:disabled)").count() == 0
    assert page.locator('[data-action="prev-question"]').is_disabled()
    assert page.locator('[data-action="next-question"]').is_disabled()
    frozen = page.locator("#study-timer").inner_text()
    frozen_study = page.locator("#study-study-timer").inner_text()
    page.wait_for_timeout(1250)
    assert page.locator("#study-timer").inner_text() == frozen
    assert page.locator("#study-study-timer").inner_text() == frozen_study
    for key in ["a", "b", "1", "ArrowRight", "ArrowLeft", "Control+Enter", "Shift+F"]:
        page.keyboard.press(key)
        page.wait_for_timeout(35)
        assert page.locator(".paused-panel").count() == 1, key
        assert page.locator(".question-card, [role='dialog']").count() == 0, key
        assert "1 / 9 题" in page.locator(".study-toolbar").inner_text(), key
    assert page.locator("#study-timer").inner_text() == frozen

    # 离开再刷新仍保留暂停与整套模式；之后改默认模式只影响下一轮。
    page.locator(".study-side .text-back").click()
    page.wait_for_selector(".resume-strip")
    assert "已暂停" in page.locator(".resume-strip").inner_text()
    assert "整套交卷" in page.locator(".resume-strip").inner_text()
    assert "1/9" in page.locator(".resume-strip").inner_text()
    page.locator('[data-action="set-quiz-mode"][data-mode="instant"]').click()
    assert "整套交卷" in page.locator(".resume-strip").inner_text()
    page.wait_for_function("document.querySelector('#save-status')?.classList.contains('saved')")
    page.reload(wait_until="networkidle")
    # 应用会直接恢复暂停中的学习现场，无需重新点击进入。
    page.wait_for_selector(".paused-panel")
    assert "整套交卷" in page.locator(".study-side .eyebrow").inner_text()
    assert "草稿已暂停" in page.locator(".study-toolbar").inner_text()
    page.locator(".study-side .text-back").click()
    page.wait_for_selector(".resume-strip")
    assert "已暂停" in page.locator(".resume-strip").inner_text()
    assert "整套交卷" in page.locator(".resume-strip").inner_text()
    assert page.locator('[data-action="set-quiz-mode"][data-mode="instant"]').get_attribute("aria-pressed") == "true"
    assert page.locator(".quiz-mode-picker").get_attribute("aria-label") == "新一轮答题模式"
    page.locator('[data-action="resume-bank"]').click()
    page.wait_for_selector(".paused-panel")
    assert "整套交卷" in page.locator(".study-side .eyebrow").inner_text()

    # 恢复后原答案仍在，计时从冻结处继续，键盘和鼠标都能继续作答。
    page.locator(".paused-resume").click()
    page.wait_for_selector(".question-card")
    assert page.locator(".paused-panel").count() == 0
    assert page.locator('[data-action="select-option"][data-letter="B"]').get_attribute("aria-pressed") == "true"
    no_focus_ring(".question-stem")
    page.wait_for_timeout(1350)
    assert seconds(page.locator("#study-timer").inner_text()) > seconds(frozen)
    page.keyboard.press("a")
    assert page.locator('[data-action="select-option"][data-letter="A"]').get_attribute("aria-pressed") == "true"
    assert page.locator('[data-action="select-option"][data-letter="B"]').get_attribute("aria-pressed") == "false"
    assert page.locator(".answer-label").count() == 0
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(70)
    assert "2 / 9 题" in page.locator(".study-toolbar").inner_text()
    no_focus_ring(".question-stem")
    page.locator('[data-action="next-question"]').click()
    page.wait_for_timeout(70)
    assert "3 / 9 题" in page.locator(".study-toolbar").inner_text()
    no_focus_ring(".question-stem")
    assert page.evaluate("window.getSelection().toString()") == ""

    # 结束整套旧轮次后，新一轮沿用刚才选择的即时反馈，不再受旧草稿模式牵制。
    page.locator('[data-action="finish-open"]').click()
    page.locator('[data-action="confirm-accept"]').click()
    page.wait_for_selector(".view-result")
    page.locator('.app-nav [data-view="home"]').click()
    page.wait_for_selector(".bank-card")
    assert page.locator('[data-action="set-quiz-mode"][data-mode="instant"]').get_attribute("aria-pressed") == "true"
    assert page.locator(".resume-strip").count() == 0
    page.locator('[data-action="start-bank"]').click()
    page.wait_for_selector(".study-shell")
    assert "即时反馈" in page.locator(".study-side .eyebrow").inner_text()
    page.locator('[data-action="select-option"][data-letter="B"]').click()
    page.wait_for_selector(".answer-label")
    assert "回答正确" in page.locator(".answer-label").inner_text()
    no_focus_ring(".answer-label")
    assert page.evaluate("window.getSelection().toString()") == ""
    page.locator('[data-action="next-question"]').click()
    page.wait_for_timeout(70)
    assert "2 / 9 题" in page.locator(".study-toolbar").inner_text()
    no_focus_ring(".question-stem")
    assert page.locator(".answer-label").count() == 0
    assert page.evaluate("window.getSelection().toString()") == ""
    assert not errors, errors
    context.close()
    print("PASS regressions: 模式入口与持久化 / 暂停冻结与恢复 / 草稿模式隔离 / 焦点无描边")


def training_mode(browser: Browser, base: str) -> None:
    """专项训练必须读取首页当前选择的模式，而不是固定即时反馈。"""
    context = browser.new_context(viewport={"width": 1280, "height": 760})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    open_fixture(page, base)
    page.locator('[data-action="set-quiz-mode"][data-mode="batch"]').click()
    page.locator('[data-action="training-bank"]').click()
    page.wait_for_selector('[role="dialog"]')
    page.locator('[data-action="start-training"]').click()
    page.wait_for_selector(".study-shell")
    assert "专项训练" in page.locator(".study-side .eyebrow").inner_text()
    assert "整套交卷" in page.locator(".study-side .eyebrow").inner_text()
    assert "先完成整套" in page.locator(".study-toolbar").inner_text()
    assert not errors, errors
    context.close()
    print("PASS training_mode: 首页选择整套交卷后，专项训练同样生效")


def navigator_and_about(browser: Browser, base: str) -> None:
    """回归：错题答题卡实际着色，及设置里的关于弹层、版本与复制地址。"""
    context = browser.new_context(
        viewport={"width": 1280, "height": 760},
        permissions=["clipboard-read", "clipboard-write"],
    )
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    open_fixture(page, base)

    def styles(index: int) -> dict[str, dict[str, str]]:
        return page.evaluate(
            """index => {
                const el = document.querySelector(`.q-dot[data-index="${index}"]`);
                const dot = getComputedStyle(el);
                const probe = document.createElement("span");
                document.body.appendChild(probe);
                const token = (prop, name) => {
                    probe.style.cssText = "";
                    probe.style[prop] = `var(${name})`;
                    return getComputedStyle(probe)[prop];
                };
                const result = {
                    actual: { bg: dot.backgroundColor, border: dot.borderColor, color: dot.color },
                    success: {
                        bg: token("backgroundColor", "--success-light"),
                        border: token("borderColor", "--success"),
                        softBorder: token("borderColor", "--success-border"),
                        color: token("color", "--success-soft-text"),
                    },
                    danger: {
                        bg: token("backgroundColor", "--danger-light"),
                        border: token("borderColor", "--danger"),
                        softBorder: token("borderColor", "--danger-border"),
                        color: token("color", "--danger-soft-text"),
                    },
                };
                probe.remove();
                return result;
            }""",
            index,
        )

    def dot(index: int):
        return page.locator(f'.q-dot[data-index="{index}"]')

    # 即时反馈：当前错题是红色；翻到下一题后，已揭示的错题依然是红色。
    page.locator('[data-action="start-bank"]').click()
    page.wait_for_selector(".study-shell")
    page.locator('[data-action="select-option"][data-letter="A"]').click()
    page.wait_for_selector(".answer-label.wrong")
    assert "回答错误" in page.locator(".answer-label").inner_text()
    assert dot(0).get_attribute("class") == "q-dot current status-wrong"
    assert dot(0).locator("i").inner_text() == "×"
    assert dot(0).get_attribute("aria-label") == "第 1 题，回答错误"
    colors = styles(0)
    assert colors["actual"] == {
        "bg": colors["danger"]["bg"], "border": colors["danger"]["border"], "color": colors["danger"]["color"],
    }, colors
    page.locator('[data-action="next-question"]').click()
    page.wait_for_timeout(70)
    assert dot(0).get_attribute("class") == "q-dot status-wrong"
    colors = styles(0)
    assert colors["actual"] == {
        "bg": colors["danger"]["bg"], "border": colors["danger"]["softBorder"], "color": colors["danger"]["color"],
    }, colors
    assert "current" not in (dot(0).get_attribute("class") or "")
    assert dot(0).locator("i").inner_text() == "×"

    # 多选确认前仅表示已填写；确认答错后立刻变红，正确单选的当前与离场状态都是绿色。
    page.locator('[data-action="select-option"][data-letter="A"]').click()
    assert dot(1).get_attribute("data-status") == "answered"
    page.locator('[data-action="confirm-multi"]').click()
    page.wait_for_selector(".answer-label.wrong")
    assert dot(1).get_attribute("class") == "q-dot current status-wrong"
    assert dot(1).locator("i").inner_text() == "×"
    colors = styles(1)
    assert colors["actual"] == {
        "bg": colors["danger"]["bg"], "border": colors["danger"]["border"], "color": colors["danger"]["color"],
    }, colors
    page.locator('[data-action="next-question"]').click()
    page.wait_for_timeout(70)
    page.locator('[data-action="select-option"][data-letter="A"]').click()
    page.wait_for_selector(".answer-label.correct")
    assert dot(2).get_attribute("class") == "q-dot current status-correct"
    assert dot(2).locator("i").inner_text() == "✓"
    colors = styles(2)
    assert colors["actual"] == {
        "bg": colors["success"]["bg"], "border": colors["success"]["border"], "color": colors["success"]["color"],
    }, colors
    page.locator('[data-action="next-question"]').click()
    page.wait_for_timeout(70)
    assert dot(2).get_attribute("class") == "q-dot status-correct"
    colors = styles(2)
    assert colors["actual"] == {
        "bg": colors["success"]["bg"], "border": colors["success"]["softBorder"], "color": colors["success"]["color"],
    }, colors
    # 三题颜色同时正确：错、错、对，且当前题（第 4 题）未答时为中性。
    assert [dot(i).get_attribute("data-status") for i in range(4)] == ["wrong", "wrong", "correct", "empty"]
    assert dot(3).get_attribute("class") == "q-dot current status-empty"

    # 设置页底部的关于入口，以及弹层中的介绍、版本、GitHub 地址与操作。
    page.locator('.app-nav [data-view="settings"]').click()
    page.wait_for_selector(".settings-about-entry")
    entry = page.locator('[data-action="open-about"]')
    assert entry.is_visible()
    assert "关于" in entry.inner_text()
    assert package_version() in page.locator(".about-entry-version").inner_text()
    entry.click()
    page.wait_for_selector('.about-card[role="dialog"]')
    assert page.evaluate("document.activeElement?.classList.contains('about-card')")
    dialog = page.locator(".about-card")
    body = dialog.inner_text()
    for text in ["在线刷题", "完整刷题流程", "错题有迹可循", "数据留在本机", "GitHub"]:
        assert text in body, text
    assert page.locator("#about-version").inner_text() == package_version()
    link = page.locator("#about-repository-link")
    assert link.get_attribute("href") == "https://github.com/Jsenn123/Study-Questions"
    assert link.get_attribute("target") == "_blank"
    assert "noopener" in (link.get_attribute("rel") or "")
    assert link.inner_text().strip().startswith("https://github.com/Jsenn123/Study-Questions")
    page.locator('[data-action="copy-repository-url"]').click()
    page.wait_for_selector(".toast")
    assert "已复制" in page.locator(".toast").inner_text()
    assert page.evaluate("navigator.clipboard.readText()") == "https://github.com/Jsenn123/Study-Questions"
    page.keyboard.press("Escape")
    page.wait_for_timeout(70)
    assert page.locator(".about-card").count() == 0
    assert page.evaluate("document.activeElement?.dataset.action") == "open-about"
    entry.click()
    page.wait_for_selector(".about-card")
    page.locator('.about-card .modal-x').click()
    page.wait_for_timeout(70)
    assert page.locator(".about-card").count() == 0
    assert page.evaluate("document.activeElement?.dataset.action") == "open-about"
    entry.click()
    page.wait_for_selector(".about-card")
    page.locator('.about-actions [data-action="close-dialog"]').click()
    page.wait_for_timeout(70)
    assert page.locator(".about-card").count() == 0
    assert page.evaluate("document.activeElement?.dataset.action") == "open-about"
    assert not errors, errors
    context.close()
    print("PASS navigator_and_about: 当前/离场错题红色与对题绿色 / 关于介绍、版本、GitHub / 复制 / 焦点恢复")


def main() -> None:
    if not (DIST / "index.html").is_file():
        raise SystemExit("缺少构建产物：先在 tauri/ 执行 npm run build")
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(DIST)))
    Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}/"
    try:
        with sync_playwright() as p:
            executable = browser_path()
            browser = p.chromium.launch(headless=True, executable_path=executable) if executable else p.chromium.launch(headless=True)
            try:
                smoke(browser, base)
                keyboard(browser, base)
                regressions(browser, base)
                training_mode(browser, base)
                navigator_and_about(browser, base)
            finally:
                browser.close()
    except Exception:
        traceback.print_exc()
        raise SystemExit(1) from None
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
