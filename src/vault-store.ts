/** 带 SHA-256 校验的快照适配器：Tauri 应用数据目录优先，浏览器 localStorage 降级。 */
import { isTauriRuntime, readNativeVault, writeNativeVault } from "./desktop";
import { loadBanks, loadMistakes } from "./storage";
import {
  blankVault, migrateLegacy, normalizeVault, VAULT_SCHEMA_VERSION,
} from "./vault";
import type { Vault, VaultEnvelope } from "./vault";

export const BROWSER_VAULT_KEY = "studyQuestions.vault.v1";
export const BROWSER_VAULT_BACKUP_KEY = "studyQuestions.vault.v1.bak";

export async function sha256Hex(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("当前运行环境缺少 WebCrypto，完整性校验不可用");
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface EnvelopePayload<Value> {
  value?: Value;
  error?: string;
}

export async function encodeVault(vault: Vault, now = Date.now()): Promise<string> {
  const payload = JSON.stringify(vault);
  const envelope: VaultEnvelope = {
    format: "study-questions-vault", version: 1, savedAt: new Date(now).toISOString(),
    checksum: await sha256Hex(payload), payload,
  };
  return JSON.stringify(envelope);
}

/** 先完整解码/校验/升级，再交给调用方决定是否替换当前状态。 */
export async function decodeVaultEnvelope(text: string): Promise<EnvelopePayload<Vault>> {
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== "object") return { error: "快照不是 JSON 对象" };
    const env = raw as Partial<VaultEnvelope>;
    if (env.format !== "study-questions-vault") return { error: "不是 Study-Questions 完整备份" };
    if (env.version !== 1) return { error: `不支持的备份版本：${String(env.version)}` };
    if (typeof env.payload !== "string" || !env.checksum) return { error: "备份缺少数据或校验信息" };
    const actual = await sha256Hex(env.payload);
    if (actual !== env.checksum) return { error: "备份校验失败：内容与 SHA-256 不一致" };
    const parsed: unknown = JSON.parse(env.payload);
    return { value: normalizeVault(parsed) };
  } catch (err) {
    return { error: `备份解码失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

export interface LoadResult {
  vault: Vault;
  source: "native" | "native-backup" | "browser" | "browser-backup" | "legacy" | "empty" | "blocked";
  warning?: string;
}

function readBrowser(key: string): string | null {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}

export async function loadVaultState(now = Date.now()): Promise<LoadResult> {
  let primary: string | null = null;
  let backup: string | null = null;
  let native = false;
  let nativeIssue: string | null | undefined;
  let nativeFilesPresent = false;
  try {
    if (isTauriRuntime()) {
      native = true;
      const files = await readNativeVault();
      primary = files.primary;
      backup = files.backup;
      nativeIssue = files.issue;
      nativeFilesPresent = Boolean(files.primaryPresent || files.backupPresent);
    } else if (typeof localStorage !== "undefined") {
      primary = readBrowser(BROWSER_VAULT_KEY);
      backup = readBrowser(BROWSER_VAULT_BACKUP_KEY);
    }
  } catch (err) {
    return { vault: blankVault(now), source: "blocked", warning: `读取学习数据失败：${err instanceof Error ? err.message : String(err)}` };
  }
  if (primary) {
    const decoded = await decodeVaultEnvelope(primary);
    if (decoded.value) return { vault: decoded.value, source: native ? "native" : "browser" };
    if (backup && backup !== primary) {
      const fallback = await decodeVaultEnvelope(backup);
      if (fallback.value) {
        return {
          vault: fallback.value, source: native ? "native-backup" : "browser-backup",
          warning: `主快照校验失败（${decoded.error}），已只读载入上一版备份；请导出确认后再保存。`,
        };
      }
    }
    // 关键：不拿空 vault 覆盖损坏文件，阻止自动保存直到用户导入有效完整备份。
    return { vault: blankVault(now), source: "blocked", warning: decoded.error ?? "学习数据损坏" };
  }
  if (backup) {
    const decoded = await decodeVaultEnvelope(backup);
    if (decoded.value) {
      const reason = nativeIssue ? `主快照不可读取（${nativeIssue}）；` : "";
      return { vault: decoded.value, source: native ? "native-backup" : "browser-backup", warning: `${reason}已从上一版可用快照恢复。` };
    }
  }
  if (native) {
    if (nativeFilesPresent || primary || backup) {
      const reason = nativeIssue ? `：${nativeIssue}` : "";
      return { vault: blankVault(now), source: "blocked", warning: `检测到无法读取的学习快照${reason}。为保护原数据已锁定自动保存；请从有效完整备份恢复。` };
    }
    return { vault: blankVault(now), source: "empty" };
  }
  try {
    const banks = loadBanks();
    const mistakes = loadMistakes();
    if (banks.length > 0) {
      return { vault: migrateLegacy(banks, mistakes, now), source: "legacy", warning: "已把旧版题库、错题与收藏迁移到版本化数据，首次保存后生效。" };
    }
  } catch {
    // 旧数据不可读时按空数据启动；旧键原样保留，不进行破坏性清理。
  }
  return { vault: blankVault(now), source: "empty" };
}

export interface SaveResult { ok: boolean; error?: string; }

/** 只有原生 invoke 或 localStorage.setItem 成功返回后才报告已保存。 */
export async function saveVaultState(vault: Vault, now = Date.now()): Promise<SaveResult> {
  try {
    const encoded = await encodeVault(vault, now);
    if (isTauriRuntime()) {
      await writeNativeVault(encoded);
      return { ok: true };
    }
    if (typeof localStorage === "undefined") return { ok: false, error: "当前环境没有可用的持久化存储" };
    const previous = localStorage.getItem(BROWSER_VAULT_KEY);
    if (previous) localStorage.setItem(BROWSER_VAULT_BACKUP_KEY, previous);
    localStorage.setItem(BROWSER_VAULT_KEY, encoded);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 保存前验证备份可完整解码且格式版本受支持。 */
export async function validateBackupBeforeRestore(text: string): Promise<EnvelopePayload<Vault>> {
  const result = await decodeVaultEnvelope(text);
  if (!result.value) return result;
  if (result.value.schemaVersion !== VAULT_SCHEMA_VERSION) return { error: "升级自检失败：结构版本不匹配" };
  return result;
}
