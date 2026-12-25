"""720 题可复现浏览器基准：不读真实数据，不依赖历史截图或测试产物。

用法（在仓库根目录构建 dist/ 后）：python e2e/benchmark.py [--output report.json]
数据是当前构建的实测值，不是跨设备通用性能承诺；计时取 3 次中位数。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import sys
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright
from run import DIST, browser_path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
KEY = "studyQuestions.vault.v1"
NOW = 1797870000000
BANK = "bank-stress-720"
CODE = "```python\ndef solve(items):\n    return [x * 2 for x in items if x > 0]\n```"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def envelope(doc: dict) -> str:
    payload = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    wrap = {
        "format": "study-questions-vault", "version": 1,
        "savedAt": "2026-12-22T00:00:00.000Z",
        "checksum": hashlib.sha256(payload.encode()).hexdigest(), "payload": payload,
    }
    return json.dumps(wrap, ensure_ascii=False, separators=(",", ":"))


def fixtures(n: int = 720) -> tuple[str, str]:
    """合法 v1 快照：学习夹具含活动草稿，结果夹具含一条 n 题完成记录。"""
    questions, order, answers = [], [], {}
    for i in range(n):
        uid = f"q-stress-{i:04d}"
        stem = f"第 {i + 1} 题：给定输入序列，以下哪种描述与函数行为一致？\n\n请阅读下面的代码，比较逐项结果与边界处理。\n\n{CODE}"
        explanation = f"逐项遍历保持原顺序，过滤非正数并映射为两倍。\n\n{CODE}"
        questions.append({
            "id": str(i + 1), "type": "single", "stem": stem,
            "choices": [
                {"letter": "A", "text": "保留所有输入并原样输出"},
                {"letter": "B", "text": "仅保留正数并映射为两倍"},
                {"letter": "C", "text": "对所有元素求和"},
                {"letter": "D", "text": "删除偶数"},
            ],
            "answer": "B", "explanation": explanation, "uid": uid,
            "fingerprint": f"v1:stress-{i:04d}", "fingerprintVersion": 1,
            "createdAt": NOW, "updatedAt": NOW,
        })
        order.append(uid)
        answers[uid] = {
            "value": "B" if i % 6 else "A", "revealed": False,
            "referenceViewed": False, "selfAssessment": "pending", "correct": None, "updatedAt": NOW,
        }
    bank = {"uid": BANK, "title": f"压力测试题库 · {n} 题", "questions": questions, "createdAt": NOW, "updatedAt": NOW}
    preferences = {
        "theme": "light", "lastView": "study", "lastBankUid": BANK,
        "savedQuizMode": "batch", "reviewPageSize": 8,
        "editor": {"theme": "light", "fontSize": 14, "tabSize": 2, "wordWrap": True, "lineNumbers": True, "autoSave": True},
        "training": {},
    }
    base = {
        "schemaVersion": 1, "revision": 1, "updatedAt": "2026-12-22T00:00:00Z",
        "banks": [bank], "stars": {}, "mastery": {}, "history": [],
        "activeDrafts": {}, "undoDrafts": {}, "versions": {}, "preferences": preferences,
    }
    draft = {
        "id": "draft-stress", "bankUid": BANK, "mode": "batch", "order": order,
        "currentIndex": 0, "answers": answers, "startedAt": NOW, "elapsedBaseMs": 0,
        "elapsedRunningSince": NOW, "studyAccumulatedMs": 0, "studyTickAt": NOW,
        "lastInteractionAt": NOW, "paused": False, "pausedAt": None,
        "source": "normal", "updatedAt": NOW,
    }
    study = dict(base, activeDrafts={BANK: draft})
    rows = []
    for i, q in enumerate(questions):
        rows.append({
            "questionUid": q["uid"], "number": q["id"], "type": "single", "stem": q["stem"],
            "choices": q["choices"], "userAnswer": "B" if i % 6 else "A", "correctAnswer": "B",
            "explanation": q["explanation"], "revealed": True, "correct": bool(i % 6),
            "referenceViewed": False, "selfAssessment": "pending",
        })
    record = {
        "id": "record-stress", "bankUid": BANK, "bankTitle": bank["title"], "mode": "instant",
        "source": "normal", "startedAt": NOW, "finishedAt": NOW + 60000, "reason": "finished",
        "objectiveTotal": n, "objectiveAnswered": n, "objectiveCorrect": n - n // 6,
        "programmingTotal": 0, "programmingPending": 0, "programmingReview": 0,
        "programmingMastered": 0, "elapsedMs": 60000, "studyMs": 50000, "answers": rows,
    }
    result = dict(base, activeDrafts={}, history=[record], preferences=dict(preferences, lastView="history"))
    return envelope(study), envelope(result)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--questions", type=int, default=720, help="压力夹具题量（至少 12）")
    parser.add_argument("--output", type=Path, help="可选：同时写入 UTF-8 JSON 报告")
    args = parser.parse_args()
    if args.questions < 12:
        parser.error("--questions 至少为 12")
    if not (DIST / "index.html").is_file():
        raise SystemExit("缺少构建产物：先在仓库根目录执行 npm run build")
    study_fixture, result_fixture = fixtures(args.questions)
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(DIST)))
    Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}/"
    errors: list[str] = []
    report: dict = {"questions": args.questions, "browser": browser_path() or "playwright-bundled"}
    try:
        with sync_playwright() as p:
            path = browser_path()
            browser = p.chromium.launch(headless=True, executable_path=path) if path else p.chromium.launch(headless=True)
            try:
                def fresh(fixture: str, viewport: dict):
                    ctx = browser.new_context(viewport=viewport)
                    # 只在此隔离上下文、每次导航 app 启动前注入测试数据。
                    ctx.add_init_script(f"localStorage.setItem({json.dumps(KEY)}, {json.dumps(fixture)});")
                    page = ctx.new_page()
                    page.on("pageerror", lambda e: errors.append(str(e)))
                    return ctx, page

                ctx, page = fresh(study_fixture, {"width": 1280, "height": 800})
                cdp = ctx.new_cdp_session(page)
                loads = []
                for _ in range(3):
                    t0 = time.perf_counter()
                    page.goto(base, wait_until="load")
                    page.wait_for_selector(".study-shell .question-card")
                    loads.append(round((time.perf_counter() - t0) * 1000, 1))
                selectors = ['.study-side', '.study-toolbar', '.study-footer', '.study-main', '.q-navigator', '.side-progress']
                page.evaluate("""(selectors) => {
                    window.__refs = selectors.map(s => document.querySelector(s));
                    if (window.__refs.some(el => !el)) throw new Error('学习界面区域选择器未匹配：' + selectors);
                }""", selectors)
                sync_ms = page.evaluate("""() => {
                    const b = document.querySelector('[data-action=select-option][data-letter=B]');
                    const t = performance.now(); b.click(); return performance.now() - t;
                }""")
                same = page.evaluate("""(selectors) => window.__refs.every((el, i) =>
                    el === document.querySelector(selectors[i]))""", selectors)
                report["study"] = {
                    "load_ms_runs": loads, "load_ms_median": statistics.median(loads),
                    "dom_elements": page.locator("*").count(), "q_dots": page.locator(".q-dot").count(),
                    "heap_mb": round(cdp.send("Runtime.getHeapUsage")["usedSize"] / 1048576, 1),
                    "option_refresh_sync_ms": round(sync_ms, 2),
                    "unchanged_regions_same_dom": same,
                    "selected_aria_pressed": page.locator('[data-action="select-option"][data-letter="B"]').get_attribute("aria-pressed"),
                    "progress": " ".join(page.locator(".side-progress").inner_text().split()),
                }
                assert same and report["study"]["selected_aria_pressed"] == "true"
                assert report["study"]["q_dots"] == 21
                assert f"进度 {args.questions} / {args.questions} 已作答" in report["study"]["progress"], report["study"]
                ctx.close()

                ctx, page = fresh(result_fixture, {"width": 1440, "height": 950})
                cdp = ctx.new_cdp_session(page)
                loads = []
                for _ in range(3):
                    t0 = time.perf_counter()
                    page.goto(base, wait_until="load")
                    page.wait_for_selector("#app .view")
                    loads.append(round((time.perf_counter() - t0) * 1000, 1))
                page.locator('[data-action="nav"][data-view="history"]').click()
                page.wait_for_selector(".history-row")
                open_ms = page.evaluate("""() => {
                    const t = performance.now(); document.querySelector('.history-row').click(); return performance.now() - t;
                }""")
                page.wait_for_selector(".result-hero h1")
                report["result"] = {
                    "vault_load_ms_runs": loads, "vault_load_ms_median": statistics.median(loads),
                    "first_open_sync_ms": round(open_ms, 1),
                    "dom_elements_collapsed": page.locator("*").count(),
                    "mounted_answer_summaries": page.locator(".result-answer").count(),
                    "mounted_detail_bodies": page.locator(".result-answer-body").count(),
                    "rendered_code_blocks": page.locator(".result-answers .hljs").count(),
                    "pager_text": page.locator(".result-pager span").inner_text(),
                    "heap_mb": round(cdp.send("Runtime.getHeapUsage")["usedSize"] / 1048576, 1),
                }
                expand_ms = page.evaluate("""() => {
                    const t = performance.now(); document.querySelector('.result-answer-toggle').click(); return performance.now() - t;
                }""")
                page.wait_for_selector(".result-answer-body pre")
                report["result"].update({
                    "expand_first_sync_ms": round(expand_ms, 1),
                    "mounted_detail_bodies_after_expand": page.locator(".result-answer-body").count(),
                    "highlighted_code_blocks_after_expand": page.locator(".result-answer-body .hljs").count(),
                    "syntax_token_spans_after_expand": page.locator(".result-answer-body .hljs span[class^='hljs-']").count(),
                    "syntax_colors_distinct": page.evaluate("""() => {
                        const code = document.querySelector('.result-answer-body .hljs');
                        const keyword = code?.querySelector('.hljs-keyword');
                        return !!keyword && getComputedStyle(keyword).color !== getComputedStyle(code).color;
                    }"""),
                    "expanded_toggle_retained": page.locator(".result-answer-toggle").first.get_attribute("aria-expanded"),
                    "focus_retained_on_toggle": page.evaluate("document.activeElement?.classList.contains('result-answer-toggle')"),
                })
                assert report["result"]["mounted_answer_summaries"] == 6
                assert report["result"]["mounted_detail_bodies"] == 0
                assert report["result"]["expanded_toggle_retained"] == "true"
                assert report["result"]["highlighted_code_blocks_after_expand"] > 0
                assert report["result"]["syntax_token_spans_after_expand"] > 0
                assert report["result"]["syntax_colors_distinct"] is True
                ctx.close()
            finally:
                browser.close()
        report["page_errors"] = errors
        assert not errors, errors
        text = json.dumps(report, ensure_ascii=False, indent=2)
        print(text)
        if args.output:
            args.output.write_text(text + "\n", encoding="utf-8")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
