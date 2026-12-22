import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  STORAGE_KEYS,
  bankMistakes,
  clearMistakesFor,
  findSavedBank,
  loadBanks,
  loadMistakes,
  loadSavedView,
  loadTheme,
  removeBank,
  saveBanksList,
  saveMistakes,
  saveTheme,
  saveView,
  upsertBank,
} from "../src/storage";
import type { Bank } from "../src/types";

class MemoryStorage {
  private data = new Map<string, string>();
  public failWrites = false;
  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.data.set(key, String(value));
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  clear(): void {
    this.data.clear();
  }
  seed(key: string, raw: string): void {
    this.data.set(key, raw);
  }
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal("localStorage", storage);
});

const bankA: Bank = {
  title: "题库甲",
  questions: [
    {
      id: "1",
      type: "single",
      stem: "1+1=?",
      choices: [
        { letter: "A", text: "1" },
        { letter: "B", text: "2" },
      ],
      answer: "B",
      explanation: "",
    },
  ],
};
const bankB: Bank = { ...bankA, title: "题库乙" };

describe("主题与视图", () => {
  it("默认浅色，可读写深色", () => {
    expect(loadTheme()).toBe("light");
    saveTheme("dark");
    expect(storage.getItem(STORAGE_KEYS.theme)).toBe("dark");
    expect(loadTheme()).toBe("dark");
    saveTheme("light");
    expect(loadTheme()).toBe("light");
  });

  it("非法主题值回退为浅色", () => {
    storage.seed(STORAGE_KEYS.theme, "purple");
    expect(loadTheme()).toBe("light");
  });

  it("只恢复合法视图名，默认 home", () => {
    expect(loadSavedView()).toBe("home");
    saveView("quiz");
    expect(loadSavedView()).toBe("quiz");
    saveView("result");
    expect(loadSavedView()).toBe("result");
    saveView("home");
    expect(loadSavedView()).toBe("home");
    storage.seed(STORAGE_KEYS.view, "settings");
    expect(loadSavedView()).toBe("home");
  });
});

describe("题库列表持久化", () => {
  it("空存储与损坏 JSON 回退为空数组", () => {
    expect(loadBanks()).toEqual([]);
    storage.seed(STORAGE_KEYS.banks, "{not json");
    expect(loadBanks()).toEqual([]);
    storage.seed(STORAGE_KEYS.banks, '{"title":"对象不是数组"}');
    expect(loadBanks()).toEqual([]);
  });

  it("写入、读取、按标题查找", () => {
    saveBanksList([bankA]);
    expect(loadBanks()).toEqual([bankA]);
    expect(findSavedBank("题库甲")).toEqual(bankA);
    expect(findSavedBank("不存在")).toBeNull();
  });

  it("同名 upsert 覆盖原条目且保持原位置，新标题追加", () => {
    saveBanksList([bankA, bankB]);
    const updated: Bank = { ...bankA, title: "题库甲", questions: [...bankA.questions, ...bankA.questions] };
    upsertBank(updated);
    expect(loadBanks()).toHaveLength(2);
    expect(loadBanks()[0]).toEqual(updated);
    expect(loadBanks()[1]!.title).toBe("题库乙");

    const bankC: Bank = { ...bankA, title: "题库丙" };
    upsertBank(bankC);
    expect(loadBanks().map((b) => b.title)).toEqual(["题库甲", "题库乙", "题库丙"]);
  });

  it("removeBank 只删除指定标题", () => {
    saveBanksList([bankA, bankB]);
    removeBank("题库甲");
    expect(loadBanks().map((b) => b.title)).toEqual(["题库乙"]);
    removeBank("不存在的题库");
    expect(loadBanks()).toHaveLength(1);
  });

  it("写入失败时静默降级而不抛出", () => {
    storage.failWrites = true;
    expect(() => saveTheme("dark")).not.toThrow();
    expect(() => saveBanksList([bankA])).not.toThrow();
    expect(loadBanks()).toEqual([]);
    expect(loadTheme()).toBe("light");
  });
});

describe("错题本与收藏", () => {
  it("空值与损坏内容回退为空对象", () => {
    expect(loadMistakes()).toEqual({});
    storage.seed(STORAGE_KEYS.mistakes, "not-json");
    expect(loadMistakes()).toEqual({});
    storage.seed(STORAGE_KEYS.mistakes, "[]");
    expect(loadMistakes()).toEqual({});
    storage.seed(STORAGE_KEYS.mistakes, '"str"');
    expect(loadMistakes()).toEqual({});
  });

  it("保存后可读取错题与收藏结构", () => {
    saveMistakes({ 题库甲: { wrong: ["1", "3"], starred: ["2"] } });
    expect(loadMistakes()).toEqual({ 题库甲: { wrong: ["1", "3"], starred: ["2"] } });
  });

  it("bankMistakes 自动补全缺失字段，并纠正非数组字段", () => {
    const data = { 题库甲: { wrong: "bad", starred: null } } as unknown as Record<
      string,
      { wrong: string[]; starred: string[] }
    >;
    const rec = bankMistakes(data as never, "题库甲");
    expect(rec).toEqual({ wrong: [], starred: [] });
    const missing = bankMistakes(data as never, "新题库");
    expect(missing).toEqual({ wrong: [], starred: [] });
  });

  it("clearMistakesFor 只清除指定题库记录", () => {
    saveMistakes({
      题库甲: { wrong: ["1"], starred: [] },
      题库乙: { wrong: [], starred: ["9"] },
    });
    clearMistakesFor("题库甲");
    expect(loadMistakes()).toEqual({ 题库乙: { wrong: [], starred: ["9"] } });
  });
});
