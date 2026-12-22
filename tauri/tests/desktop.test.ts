import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type CloseCallback = (event: { preventDefault: () => void }) => unknown;

const native = vi.hoisted(() => ({
  callback: null as CloseCallback | null,
  destroy: vi.fn(),
  close: vi.fn(),
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    close: native.close,
    destroy: native.destroy,
    onCloseRequested: async (callback: CloseCallback) => {
      native.callback = callback;
      return native.unlisten;
    },
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

import { onCloseRequested } from "../src/desktop";

describe("原生窗口关闭握手 v1.0.1", () => {
  beforeEach(() => {
    native.callback = null;
    native.destroy.mockReset();
    native.close.mockReset();
    native.unlisten.mockReset();
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("保存成功后销毁已经确认关闭的窗口，不再发起一次会被拦截的 close", async () => {
    const handler = vi.fn(async () => true);
    const unregister = await onCloseRequested(handler);
    const event = { preventDefault: vi.fn() };

    await native.callback!(event);

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
    expect(native.destroy).toHaveBeenCalledOnce();
    expect(native.close).not.toHaveBeenCalled();
    unregister();
    expect(native.unlisten).toHaveBeenCalledOnce();
  });

  it("保存失败时保持窗口，不销毁且允许下一次关闭重试", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(true);
    await onCloseRequested(handler);
    const event = { preventDefault: vi.fn() };

    await native.callback!(event);
    expect(native.destroy).not.toHaveBeenCalled();
    expect(native.close).not.toHaveBeenCalled();

    await native.callback!(event);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(native.destroy).toHaveBeenCalledOnce();
  });

  it("保存确认未通过时不销毁窗口", async () => {
    const handler = vi.fn(async () => false);
    await onCloseRequested(handler);
    await native.callback!({ preventDefault: vi.fn() });
    expect(handler).toHaveBeenCalledOnce();
    expect(native.destroy).not.toHaveBeenCalled();
  });

  it("异步保存期间的重复关闭请求只执行一次保存，落盘后只销毁一次", async () => {
    let finish!: (ok: boolean) => void;
    const handler = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    await onCloseRequested(handler);
    const event = { preventDefault: vi.fn() };

    const first = native.callback!(event) as Promise<void>;
    await Promise.resolve();
    const second = native.callback!(event) as Promise<void>;

    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledOnce();
    expect(native.destroy).not.toHaveBeenCalled();

    finish(true);
    await Promise.all([first, second]);
    expect(native.destroy).toHaveBeenCalledOnce();
  });
});
