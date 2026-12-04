// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";

const mocks = vi.hoisted(() => ({
  isTauri: true,
  relaunchMock: vi.fn(),
  renderCalls: [] as Array<{ value: string; barHeight: number; showText: boolean }>,
}));

vi.mock("../src/utils/PlatformConstants", () => ({
  get IS_TAURI() {
    return mocks.isTauri;
  },
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: mocks.relaunchMock,
}));

vi.mock("../src/utils/barcode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/utils/barcode")>();
  return {
    ...actual,
    renderBarcodeSvg: vi.fn((value: string, _fmt, params) => {
      mocks.renderCalls.push({
        value,
        barHeight: params.barHeight,
        showText: params.showText,
      });
      return {
        svg: `<svg width="500" height="${params.barHeight}" data-show-text="${params.showText}"></svg>`,
        value,
        format: "CODE128" as const,
        svgWidthPx: 500,
        svgHeightPx: params.barHeight,
      };
    }),
  };
});

import PrintModal from "../src/components/PrintModal.vue";
import UpdateModal from "../src/components/UpdateModal.vue";
import { PRINT_CONFIG_STORAGE_KEY } from "../src/utils/backup";

describe("PrintModal component DOM & gate tests", () => {
  beforeEach(() => {
    mocks.renderCalls = [];
    localStorage.clear();
    // 设为 roll-40x30 使 500px 宽长条码触发 critical 可扫性门禁
    localStorage.setItem(
      PRINT_CONFIG_STORAGE_KEY,
      JSON.stringify({
        selectedPresetId: "roll-40x30",
        batchQty: 1,
        config: {
          presetId: "roll-40x30",
          category: "roll",
          widthMm: 40,
          heightMm: 30,
          paddingMm: 1.5,
          showCodeText: true,
        },
      })
    );
  });

  afterEach(() => {
    document.body.innerHTML = "";
    document.head.querySelectorAll("#dynamic-barcode-print-style").forEach((el) => el.remove());
    vi.restoreAllMocks();
  });

  it("blocks Teleport portal and dynamic style until critical scannability is confirmed, and preserves barHeightPx", async () => {
    const wrapper = mount(PrintModal, {
      attachTo: document.body,
      props: {
        isOpen: true,
        items: [
          {
            id: "item-1",
            name: "超长测试品",
            value: "SKU-LONG-TEST-00001",
            format: "CODE128",
            svg: "<svg></svg>",
            createdAt: "2026-12-04",
            barWidthPx: 2,
            barHeightPx: 140,
          },
        ],
        selectedIds: new Set(["item-1"]),
        initialScope: "all",
        settingsRevision: 0,
      },
    });

    await nextTick();

    // 1. 验证沿用条目的 barHeightPx=140 而非写死 88
    expect(mocks.renderCalls.some((c) => c.barHeight === 140)).toBe(true);

    // 2. critical 未确认前：即使弹窗打开，#print-portal（防 Ctrl+P）和打印样式都不应挂载
    expect(document.body.querySelector("#print-portal")).toBeNull();
    expect(document.head.querySelector("#dynamic-barcode-print-style")).toBeNull();
    const printBtn = wrapper.find(".print-modal-footer .button-primary");
    expect((printBtn.element as HTMLButtonElement).disabled).toBe(true);

    // 3. 勾选确认风险后：#print-portal 挂载到 body 外部（脱离 overlay），样式注入 head
    const confirmCheckbox = wrapper.find(".print-alert-error input[type='checkbox']");
    expect(confirmCheckbox.exists()).toBe(true);
    await confirmCheckbox.setValue(true);
    await nextTick();

    const portal = document.body.querySelector("#print-portal");
    expect(portal).not.toBeNull();
    expect(portal?.parentElement).toBe(document.body);
    expect(document.head.querySelector("#dynamic-barcode-print-style")).not.toBeNull();
    expect((printBtn.element as HTMLButtonElement).disabled).toBe(false);

    // 4. 触发打印并随后卸载，验证 afterprint 监听已正确注销不残留样式
    const printSpy = vi.fn();
    vi.stubGlobal("print", printSpy);
    await printBtn.trigger("click");
    await nextTick();
    expect(printSpy).toHaveBeenCalledTimes(1);

    wrapper.unmount();
    expect(document.head.querySelector("#dynamic-barcode-print-style")).toBeNull();
    window.dispatchEvent(new Event("afterprint"));
    await nextTick();
    expect(document.head.querySelector("#dynamic-barcode-print-style")).toBeNull();

    vi.unstubAllGlobals();
  });
});

describe("UpdateModal component DOM & cancellation tests", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses indeterminate progress for unknown total size, separates stop-waiting alert, and locks concurrent retry", async () => {
    mocks.isTauri = true;
    mocks.relaunchMock.mockClear();

    let emitEvent!: (e: DownloadEvent) => void;
    let resolveDownload!: () => void;
    const downloadSpy = vi.fn(
      (cb: (e: DownloadEvent) => void) =>
        new Promise<void>((resolve) => {
          emitEvent = cb;
          resolveDownload = resolve;
        })
    );

    const fakeUpdate = {
      version: "0.1.4",
      currentVersion: "0.1.3",
      date: "2026-12-04",
      body: "修复说明",
      downloadAndInstall: downloadSpy,
    } as unknown as Update;

    const wrapper = mount(UpdateModal, {
      props: {
        isOpen: true,
        currentVersion: "0.1.3",
        checking: false,
        checkError: "",
        autoCheckUpdate: true,
        updateResult: {
          status: "available",
          update: fakeUpdate,
          version: "0.1.4",
          currentVersion: "0.1.3",
          body: "修复说明",
        },
      },
    });

    // 1. 点击「立即更新并重启」
    const installBtn = wrapper.find(".modal-footer .button-primary");
    await installBtn.trigger("click");
    await nextTick();
    expect(downloadSpy).toHaveBeenCalledTimes(1);

    // 触发无 contentLength 的进度事件，应渲染 indeterminate 进度条（非写死 35%）
    emitEvent({ event: "Started", data: {} });
    emitEvent({ event: "Progress", data: { chunkLength: 2048 } });
    await nextTick();

    const fill = wrapper.find(".progress-bar-fill");
    expect(fill.classes()).toContain("is-indeterminate");
    expect(wrapper.find(".progress-info").text()).toContain("2.0 KB");
    expect(wrapper.find(".progress-info").text()).toContain("传输中");

    // 2. 点击「停止等待」
    const stopBtn = wrapper.findAll(".modal-footer button").find((b) => b.text().includes("停止等待"));
    expect(stopBtn).toBeDefined();
    await stopBtn!.trigger("click");
    await nextTick();

    // 应显示「已停止等待更新」警告框，而非「安装完成」
    const warnBox = wrapper.find(".print-alert-warn");
    expect(warnBox.exists()).toBe(true);
    expect(warnBox.text()).toContain("已停止等待更新");
    expect(wrapper.text()).not.toContain("安装完成");

    // 主按钮应锁定不可并发重开
    expect((installBtn.element as HTMLButtonElement).disabled).toBe(true);
    expect(installBtn.text()).toContain("已停止等待");

    // 3. 即使底层 download 随后 resolve，也绝不调用 relaunch
    resolveDownload();
    await nextTick();
    await Promise.resolve();
    expect(mocks.relaunchMock).not.toHaveBeenCalled();

    // 4. 自动检查开关切换能正常 emit
    const autoCheckInput = wrapper.find("input[type='checkbox']");
    await autoCheckInput.setValue(false);
    expect(wrapper.emitted("toggleAutoCheck")).toEqual([[false]]);

    wrapper.unmount();
  });
});
