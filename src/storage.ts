/**
 * 在线刷题 —— localStorage 持久化封装
 *
 * 键名与数据格式兼容早期本地题库，浏览器回退与 Tauri 版共用同一套 WebView
 * 存储：quizTheme / quizView / quizBanks / quizMistakes。
 * 所有读取都容错：存储被禁用或内容损坏时回退为空/默认值。
 */
import type { Bank, MistakeData, MistakeRecord, Theme, ViewName } from "./types";

export const STORAGE_KEYS = {
  theme: "quizTheme",
  view: "quizView",
  banks: "quizBanks",
  mistakes: "quizMistakes",
} as const;

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 存储不可用（隐私模式、配额已满）时静默降级，界面继续工作
  }
}

// ---- 主题 ----
export function loadTheme(): Theme {
  return readRaw(STORAGE_KEYS.theme) === "dark" ? "dark" : "light";
}

export function saveTheme(theme: Theme): void {
  writeRaw(STORAGE_KEYS.theme, theme);
}

// ---- 上次所在视图（只恢复视图名；答题进度不持久化） ----
export function loadSavedView(): ViewName {
  const v = readRaw(STORAGE_KEYS.view);
  return v === "quiz" || v === "result" ? v : "home";
}

export function saveView(view: ViewName): void {
  writeRaw(STORAGE_KEYS.view, view);
}

// ---- 题库列表 ----
export function loadBanks(): Bank[] {
  const raw = readRaw(STORAGE_KEYS.banks);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Bank[]) : [];
  } catch {
    return [];
  }
}

export function saveBanksList(banks: Bank[]): void {
  writeRaw(STORAGE_KEYS.banks, JSON.stringify(banks));
}

/** 按标题在已保存的题库列表中查找；找不到返回 null。 */
export function findSavedBank(title: string): Bank | null {
  return loadBanks().find((b) => b.title === title) ?? null;
}

/** 写入（或按标题覆盖）一个题库。 */
export function upsertBank(bank: Bank): void {
  const banks = loadBanks();
  const idx = banks.findIndex((b) => b.title === bank.title);
  if (idx >= 0) banks[idx] = bank;
  else banks.push(bank);
  saveBanksList(banks);
}

/** 按标题删除题库，返回是否原先存在。 */
export function removeBank(title: string): void {
  saveBanksList(loadBanks().filter((b) => b.title !== title));
}

// ---- 错题本 / 收藏 ----
// 结构：{ [题库标题]: { wrong: [q.id...], starred: [q.id...] } }
export function loadMistakes(): MistakeData {
  const raw = readRaw(STORAGE_KEYS.mistakes);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as MistakeData;
  } catch {
    return {};
  }
}

export function saveMistakes(data: MistakeData): void {
  writeRaw(STORAGE_KEYS.mistakes, JSON.stringify(data));
}

/**
 * 取某题库的记录。数据被外部改坏（字段缺失 / 不是数组）时在内存里补成空数组，
 * 让调用方少写判空；补出来的空对象不写回存储，故纯读取路径不产生副作用。
 */
export function bankMistakes(data: MistakeData, title: string): MistakeRecord {
  let rec = data[title];
  if (!rec || typeof rec !== "object") {
    rec = { wrong: [], starred: [] };
    data[title] = rec;
  }
  if (!Array.isArray(rec.wrong)) rec.wrong = [];
  if (!Array.isArray(rec.starred)) rec.starred = [];
  return rec;
}

/** 抹掉某题库的错题与收藏（删除题库或同名覆盖导入时调用）。 */
export function clearMistakesFor(title: string): void {
  const data = loadMistakes();
  delete data[title];
  saveMistakes(data);
}
