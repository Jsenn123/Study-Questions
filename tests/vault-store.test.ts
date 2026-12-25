import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/desktop", () => ({
  isTauriRuntime: vi.fn(() => true),
  readNativeVault: vi.fn(),
  writeNativeVault: vi.fn(),
}));

import { readNativeVault, writeNativeVault } from "../src/desktop";
import { blankVault } from "../src/vault";
import { encodeVault, loadVaultState, saveVaultState } from "../src/vault-store";

const NOW = new Date(2026, 5, 1, 9, 0, 0).getTime();
const read = vi.mocked(readNativeVault);
const write = vi.mocked(writeNativeVault);

beforeEach(() => {
  read.mockReset();
  write.mockReset();
});

function files(primary: string | null, backup: string | null, extra: Record<string, unknown> = {}) {
  return { primary, backup, primaryPresent: primary !== null, backupPresent: backup !== null, issue: null, ...extra };
}

describe("原生学习快照的读取降级", () => {
  it("主快照校验通过时不加载备份", async () => {
    const expected = blankVault(NOW);
    const primary = await encodeVault(expected, NOW);
    read.mockResolvedValue(files(primary, "not-used"));
    const loaded = await loadVaultState(NOW);
    expect(loaded.source).toBe("native");
    expect(loaded.vault.revision).toBe(expected.revision);
    expect(loaded.warning).toBeUndefined();
  });

  it("主快照校验失败时读取有效备份并明确警告", async () => {
    const expected = blankVault(NOW);
    const backup = await encodeVault(expected, NOW + 1);
    read.mockResolvedValue(files("{\"format\":\"study-questions-vault\",\"checksum\":\"broken\"}", backup));
    const loaded = await loadVaultState(NOW);
    expect(loaded.source).toBe("native-backup");
    expect(loaded.vault.revision).toBe(expected.revision);
    expect(loaded.warning).toContain("主快照校验失败");
    expect(loaded.warning).toContain("上一版备份");
  });

  it("主快照不可读但备份有效时说明原读取问题", async () => {
    const backup = await encodeVault(blankVault(NOW), NOW + 1);
    read.mockResolvedValue(files(null, backup, { primaryPresent: true, issue: "快照不是有效的 UTF-8 文本" }));
    const loaded = await loadVaultState(NOW);
    expect(loaded.source).toBe("native-backup");
    expect(loaded.warning).toContain("UTF-8");
    expect(loaded.warning).toContain("已从上一版可用快照恢复");
  });

  it("存在损坏文件且没有有效备份时锁定自动保存，绝不静默当成空库", async () => {
    read.mockResolvedValue(files(null, null, { primaryPresent: true, issue: "快照超过 128 MB 上限" }));
    const loaded = await loadVaultState(NOW);
    expect(loaded.source).toBe("blocked");
    expect(loaded.warning).toContain("128 MB");
    expect(loaded.warning).toContain("保护原数据");
  });

  it("主备均为损坏文本时保持阻断状态", async () => {
    read.mockResolvedValue(files("{broken", "{also-broken"));
    const loaded = await loadVaultState(NOW);
    expect(loaded.source).toBe("blocked");
    expect(loaded.warning).toBeTruthy();
  });

  it("原生读取异常时阻断而非覆盖", async () => {
    read.mockRejectedValue(new Error("IPC 不可用"));
    const loaded = await loadVaultState(NOW);
    expect(loaded.source).toBe("blocked");
    expect(loaded.warning).toContain("IPC 不可用");
  });

  it("主备均不存在才返回空库", async () => {
    read.mockResolvedValue(files(null, null));
    const loaded = await loadVaultState(NOW);
    expect(loaded.source).toBe("empty");
    expect(loaded.warning).toBeUndefined();
  });

  it("写入失败不报告保存成功，写入成功才返回 ok", async () => {
    const vault = blankVault(NOW);
    write.mockRejectedValueOnce(new Error("磁盘已满"));
    const failed = await saveVaultState(vault, NOW);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("磁盘已满");
    write.mockResolvedValueOnce(undefined);
    const saved = await saveVaultState(vault, NOW);
    expect(saved).toEqual({ ok: true });
  });
});
