import { describe, expect, it } from "vitest";
import { formatByteSize, shouldNotifyUpdate, withTimeout } from "../src/utils/updater";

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
