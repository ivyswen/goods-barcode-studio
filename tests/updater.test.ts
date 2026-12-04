import { describe, expect, it, vi } from "vitest";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";

const mocks = vi.hoisted(() => ({
  isTauri: true,
  checkMock: vi.fn(),
  relaunchMock: vi.fn(),
}));

vi.mock("../src/utils/PlatformConstants", () => ({
  get IS_TAURI() {
    return mocks.isTauri;
  },
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: mocks.checkMock,
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: mocks.relaunchMock,
}));

import {
  UpdateCanceledError,
  checkForAppUpdate,
  downloadAndInstallAppUpdate,
  formatByteSize,
  shouldNotifyUpdate,
  withTimeout,
} from "../src/utils/updater";
import { formatReleaseNotes, verifyMinisignSignature } from "../scripts/verify-updater-sig.mjs";

describe("updater helpers", () => {
  it("respects skipped version unless manual recheck includes skipped versions", () => {
    expect(shouldNotifyUpdate("0.2.0", null, false)).toBe(true);
    expect(shouldNotifyUpdate("0.2.0", "0.2.0", false)).toBe(false);
    expect(shouldNotifyUpdate("0.2.0", "0.2.0", true)).toBe(true);
    expect(shouldNotifyUpdate("0.2.1", "0.2.0", false)).toBe(true);
    expect(shouldNotifyUpdate("", null, true)).toBe(false);
  });

  it("formats download byte sizes cleanly", () => {
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(5 * 1024 * 1024)).toBe("5.00 MB");
  });

  it("resolves fast promises and rejects timed-out update checks", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 100, "timeout")).resolves.toBe("ok");
    await expect(
      withTimeout(new Promise(() => {}), 20, "检查更新超时")
    ).rejects.toThrow("检查更新超时");
  });
});

describe("updater state machine & flows", () => {
  it("routes checkForAppUpdate across unsupported, up-to-date, skipped, and available", async () => {
    mocks.isTauri = false;
    expect((await checkForAppUpdate()).status).toBe("unsupported");

    mocks.isTauri = true;
    mocks.checkMock.mockResolvedValueOnce(null);
    expect((await checkForAppUpdate()).status).toBe("up-to-date");

    const fakeUpdate = {
      version: "0.2.0",
      currentVersion: "0.1.3",
      date: "2026-12-04",
      body: "notes",
      downloadAndInstall: vi.fn(),
    } as unknown as Update;

    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => "0.2.0"),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });

    mocks.checkMock.mockResolvedValueOnce(fakeUpdate);
    expect((await checkForAppUpdate(false)).status).toBe("skipped");

    mocks.checkMock.mockResolvedValueOnce(fakeUpdate);
    expect((await checkForAppUpdate(true)).status).toBe("available");

    vi.unstubAllGlobals();
  });

  it("reports download progress and returns warning instead of error when relaunch fails", async () => {
    const events: string[] = [];
    mocks.relaunchMock.mockRejectedValueOnce(new Error("relaunch blocked"));

    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });

    const fakeUpdate = {
      downloadAndInstall: async (cb: (e: DownloadEvent) => void) => {
        cb({ event: "Started", data: { contentLength: 100 } });
        cb({ event: "Progress", data: { chunkLength: 50 } });
        cb({ event: "Finished" });
      },
    } as unknown as Update;

    const res = await downloadAndInstallAppUpdate(fakeUpdate, (p) => {
      events.push(`${p.phase}:${p.percent}`);
    });

    expect(events).toEqual(["started:0", "downloading:50", "installing:100"]);
    expect(res.relaunched).toBe(false);
    expect(res.warning).toContain("手动关闭并重新打开");

    vi.unstubAllGlobals();
  });

  it("never calls relaunch or clears skipped version if underlying download settles after AbortSignal cancellation or stall timeout", async () => {
    mocks.relaunchMock.mockClear();
    const removeItemMock = vi.fn();
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: removeItemMock,
    });

    // 1) 取消后底层 promise 随后 resolve，仍不可触发 relaunch / clearSkipped
    let resolveDeferred!: () => void;
    let emitLateFinish!: (e: DownloadEvent) => void;
    const deferredUpdate = {
      downloadAndInstall: (cb: (e: DownloadEvent) => void) => {
        emitLateFinish = cb;
        return new Promise<void>((resolve) => {
          resolveDeferred = resolve;
        });
      },
    } as unknown as Update;

    const ac = new AbortController();
    const progressCalls: string[] = [];
    const pending = downloadAndInstallAppUpdate(
      deferredUpdate,
      (p) => progressCalls.push(p.phase),
      { stallTimeoutMs: 5000, signal: ac.signal }
    );
    ac.abort();
    await expect(pending).rejects.toBeInstanceOf(UpdateCanceledError);

    emitLateFinish({ event: "Finished" });
    resolveDeferred();
    await Promise.resolve();
    await Promise.resolve();
    expect(progressCalls).toEqual([]);
    expect(mocks.relaunchMock).not.toHaveBeenCalled();
    expect(removeItemMock).not.toHaveBeenCalled();

    // 2) 看门狗超时后底层 promise 随后 resolve，同样不可触发 relaunch
    let resolveStalled!: () => void;
    const stalledUpdate = {
      downloadAndInstall: () =>
        new Promise<void>((resolve) => {
          resolveStalled = resolve;
        }),
    } as unknown as Update;

    await expect(
      downloadAndInstallAppUpdate(stalledUpdate, undefined, { stallTimeoutMs: 20 })
    ).rejects.toThrow(/下载更新超时/);

    resolveStalled();
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.relaunchMock).not.toHaveBeenCalled();
    expect(removeItemMock).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});

describe("CI minisign verifier & release notes formatter", () => {
  it("verifies valid ED (blake2b512) minisign signatures and rejects mismatched keyIds or tampered payloads", () => {
    const pubB64 =
      "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IFRFU1QKUldRQkFnTUVCUVlIQ0ZkRHAvM3hMVzNrTDZ1aTdhdjQ3czdncGpiTzBFSHBtajQ1VXc4Wjg0bW0K";
    const sigB64 =
      "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZwpSVVFCQWdNRUJRWUhDUHFKQjd0QnZDcC9CN01FTXBMY2dPKzI0Y3VnR0RFNzd2MXhtdVV0YlVzRDgvMDhRNkttL05sRldXNXNrWElzS3JQQU9NTzFXUllidkQ3T25xSWhvQU09CnRydXN0ZWQgY29tbWVudDogdHMKQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE9PQo=";
    const wrongSigB64 =
      "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZwpSVVQvLy8vLy8vLy8vL3FKQjd0QnZDcC9CN01FTXBMY2dPKzI0Y3VnR0RFNzd2MXhtdVV0YlVzRDgvMDhRNkttL05sRldXNXNrWElzS3JQQU9NTzFXUllidkQ3T25xSWhvQU09Cg==";

    const encoder = new TextEncoder();
    const data = encoder.encode("installer-binary-content");

    const verified = verifyMinisignSignature(pubB64, sigB64, data);
    expect(verified.ok).toBe(true);
    expect(verified.alg).toBe("ED");
    expect(verified.keyIdHex).toBe("0102030405060708");

    expect(() => verifyMinisignSignature(pubB64, sigB64, encoder.encode("tampered"))).toThrow(/FAILED/);
    expect(() => verifyMinisignSignature(pubB64, wrongSigB64, data)).toThrow(/key ID mismatch/);
  });

  it("filters internal commit prefixes and formats user-facing release notes", () => {
    const notes = formatReleaseNotes(
      [
        "chore(updater): 更新签名公钥",
        "ci(workflow): 修复 CI 配置",
        "feat(print): 增加可扫性确认门禁",
        "fix(export): 统一文件夹与 ZIP 导出流水线",
      ].join("\n"),
      "0.1.3",
      { commit: "1077257", pubkeyId: "C3F04C0C05872A2D" }
    );

    expect(notes).not.toContain("chore");
    expect(notes).not.toContain("ci(workflow)");
    expect(notes).toContain("- 增加可扫性确认门禁");
    expect(notes).toContain("- 统一文件夹与 ZIP 导出流水线");
    expect(notes).toContain("构建提交：1077257 · 验签公钥：C3F04C0C05872A2D");

    expect(formatReleaseNotes("chore: internal\nci: bump", "0.1.3")).toContain("体验优化与稳定性提升");
  });
});
