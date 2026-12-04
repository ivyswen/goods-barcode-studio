<script setup lang="ts">
import { computed, ref, shallowRef, reactive, watch, onMounted, onBeforeUnmount, nextTick } from "vue";
import { save, open } from "@tauri-apps/plugin-dialog";
import { writeFile, readTextFile, mkdir } from "@tauri-apps/plugin-fs";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import "./styles.css";
import PrintModal from "./components/PrintModal.vue";
import UpdateModal from "./components/UpdateModal.vue";
import { IS_TAURI } from "./utils/PlatformConstants";
import {
  checkForAppUpdate,
  setSkippedUpdateVersion,
  type UpdateCheckResult,
} from "./utils/updater";
import {
  type BarcodeFormat,
  type TwelveDigitMode,
  type BarcodeRenderParams,
  type BarcodeItem,
  type ParsedRow,
  detectAutoFormat,
  renderBarcodeSvg,
  parseBatchText,
} from "./utils/barcode";
import {
  UI_STORAGE_KEY,
  PRINT_CONFIG_STORAGE_KEY,
  APP_ID,
  APP_VERSION,
  DEFAULT_UI_SETTINGS,
  sanitizeUiSettings,
  sanitizePrintSettings,
  parseAndValidateBackup,
} from "./utils/backup";
import {
  CSV_MANIFEST_FILENAME,
  JSON_MANIFEST_FILENAME,
  type ExportFormat,
  type SingleExportFormat,
  type ImageScale,
  type NamingPattern,
  type ExportTarget,
  type ManifestEntry,
  formatFileNameBody,
  resolveUniqueBaseName,
  convertBarcode,
  buildBatchExportFiles,
  generateCsvManifest,
  generateJsonManifest,
  triggerBrowserDownload,
  copyImageToClipboard,
  copyTextToClipboard,
} from "./utils/exporter";

const formatOptions: Array<{ value: BarcodeFormat; label: string; note: string }> = [
  { value: "auto", label: "智能识别", note: "13位→EAN-13，11位→UPC-A，7-8位→EAN-8，12位按策略消歧，其余 Code 128" },
  { value: "CODE128", label: "Code 128", note: "适用于 SKU、订单号与字母数字混合编码" },
  { value: "EAN13", label: "EAN-13", note: "13 位商品条码，含或自动计算校验位" },
  { value: "EAN8", label: "EAN-8", note: "8 位紧凑商品条码，含或自动计算校验位" },
  { value: "UPC", label: "UPC-A", note: "12 位北美零售商品条码，含或自动计算校验位" },
];

// 表单设置
const productName = ref<string>(DEFAULT_UI_SETTINGS.productName);
const barcodeValue = ref<string>(DEFAULT_UI_SETTINGS.barcodeValue);
const selectedFormat = ref<BarcodeFormat>(DEFAULT_UI_SETTINGS.selectedFormat);
const twelveDigitMode = ref<TwelveDigitMode>(DEFAULT_UI_SETTINGS.twelveDigitMode);
const barWidth = ref<number>(DEFAULT_UI_SETTINGS.barWidth);
const barHeight = ref<number>(DEFAULT_UI_SETTINGS.barHeight);
const lineColor = ref<string>(DEFAULT_UI_SETTINGS.lineColor);
const backgroundColor = ref<string>(DEFAULT_UI_SETTINGS.backgroundColor);
const showText = ref<boolean>(DEFAULT_UI_SETTINGS.showText);
const autoCheckUpdate = ref<boolean>(DEFAULT_UI_SETTINGS.autoCheckUpdate);
const batchText = ref<string>("");

// 列表与选择状态
const items = ref<BarcodeItem[]>([]);
const activeId = ref<string | null>(null);
const selectedIds = ref<Set<string>>(new Set());
const status = ref<string>("准备就绪。输入商品信息后即可生成条形码。");
const statusKind = ref<"neutral" | "success" | "error">("neutral");
const busy = ref<boolean>(false);

// 批量解析详细日志
const batchErrors = ref<string[]>([]);
const batchNotice = ref<string>("");

// 12位数字消歧弹窗状态
interface TwelveDigitPromptState {
  mode: "single" | "batch";
  sampleCodes: string[];
  upcValidSample?: boolean;
  ean13PreviewSample?: string;
  upcValidCount?: number;
  upcInvalidCount?: number;
  count: number;
  pendingRows?: ParsedRow[];
  extraColumnLines?: number[];
}
const pendingTwelveDigitPrompt = ref<TwelveDigitPromptState | null>(null);
const rememberTwelveDigitChoice = ref<boolean>(false);

// 批量导出配置弹窗状态
const isExportModalOpen = ref<boolean>(false);
const exportScope = ref<"all" | "selected">("all");
const exportConfig = reactive({
  format: DEFAULT_UI_SETTINGS.exportConfig.format as ExportFormat,
  scale: DEFAULT_UI_SETTINGS.exportConfig.scale as ImageScale,
  target: DEFAULT_UI_SETTINGS.exportConfig.target as ExportTarget,
  namingPattern: DEFAULT_UI_SETTINGS.exportConfig.namingPattern as NamingPattern,
  includeCsv: DEFAULT_UI_SETTINGS.exportConfig.includeCsv,
  includeJson: DEFAULT_UI_SETTINGS.exportConfig.includeJson,
});

// 批量打印弹窗状态
const isPrintModalOpen = ref<boolean>(false);
const printModalInitialScope = ref<"all" | "selected">("all");
const printSettingsRevision = ref<number>(0);

// 自动更新状态
const isUpdateModalOpen = ref<boolean>(false);
const isCheckingUpdate = ref<boolean>(false);
const updateCheckError = ref<string>("");
const availableUpdateResult = shallowRef<UpdateCheckResult | null>(null);
let startupUpdateTimer: ReturnType<typeof setTimeout> | null = null;
let updateCheckSeq = 0;

// 导出进度状态
const isExporting = ref<boolean>(false);
const exportProgress = reactive({
  current: 0,
  total: 0,
  percent: 0,
  message: "",
});

// 下拉与隐藏文件选择
const showSingleDropdown = ref<boolean>(false);
const showSettingsDropdown = ref<boolean>(false);
const backupFileInput = ref<HTMLInputElement | null>(null);

function loadSavedUiSettings(): void {
  try {
    const raw = localStorage.getItem(UI_STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    const sanitized = sanitizeUiSettings(parsed);
    selectedFormat.value = sanitized.selectedFormat;
    twelveDigitMode.value = sanitized.twelveDigitMode;
    barWidth.value = sanitized.barWidth;
    barHeight.value = sanitized.barHeight;
    lineColor.value = sanitized.lineColor;
    backgroundColor.value = sanitized.backgroundColor;
    showText.value = sanitized.showText;
    autoCheckUpdate.value = sanitized.autoCheckUpdate;
    productName.value = sanitized.productName;
    barcodeValue.value = sanitized.barcodeValue;
    Object.assign(exportConfig, sanitized.exportConfig);
    if (!IS_TAURI && exportConfig.target === "folder") {
      exportConfig.target = "zip";
    }
  } catch (err) {
    console.error("加载UI设置失败:", err);
  }
}

function saveUiSettings(): void {
  try {
    const payload = {
      selectedFormat: selectedFormat.value,
      twelveDigitMode: twelveDigitMode.value,
      barWidth: barWidth.value,
      barHeight: barHeight.value,
      lineColor: lineColor.value,
      backgroundColor: backgroundColor.value,
      showText: showText.value,
      autoCheckUpdate: autoCheckUpdate.value,
      productName: productName.value,
      barcodeValue: barcodeValue.value,
      exportConfig: { ...exportConfig },
    };
    localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.error("保存UI设置失败:", err);
  }
}

watch(
  [selectedFormat, twelveDigitMode, barWidth, barHeight, lineColor, backgroundColor, showText, autoCheckUpdate, productName, barcodeValue, exportConfig],
  () => {
    saveUiSettings();
  },
  { deep: true }
);

loadSavedUiSettings();

function handleWindowClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  if (!target?.closest(".dropdown-wrap")) {
    showSettingsDropdown.value = false;
    showSingleDropdown.value = false;
  }
}

onMounted(async () => {
  window.addEventListener("click", handleWindowClick);

  if (IS_TAURI) {
    try {
      const appWindow = getCurrentWebviewWindow();
      await nextTick();
      requestAnimationFrame(() => {
        requestAnimationFrame(async () => {
          await appWindow.show();
          await appWindow.setFocus();
        });
      });
    } catch (e) {
      console.warn("Tauri 窗口显示异常:", e);
    }

    // 仅在用户允许自动检查更新时，启动后延迟静默检查 GitHub Releases
    if (autoCheckUpdate.value) {
      startupUpdateTimer = setTimeout(() => {
        void runSilentUpdateCheck();
      }, 1500);
    }
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("click", handleWindowClick);
  if (startupUpdateTimer) {
    clearTimeout(startupUpdateTimer);
    startupUpdateTimer = null;
  }
});

async function runSilentUpdateCheck(): Promise<void> {
  const seq = ++updateCheckSeq;
  try {
    const res = await checkForAppUpdate(false);
    if (seq === updateCheckSeq && res.status === "available") {
      availableUpdateResult.value = res;
    }
  } catch {
    // 启动静默检查失败时不打扰用户
  }
}

async function openUpdateModalAndCheck(): Promise<void> {
  showSettingsDropdown.value = false;
  isUpdateModalOpen.value = true;
  await triggerManualUpdateCheck();
}

async function triggerManualUpdateCheck(): Promise<void> {
  const seq = ++updateCheckSeq;
  isCheckingUpdate.value = true;
  updateCheckError.value = "";
  try {
    const res = await checkForAppUpdate(true);
    if (seq === updateCheckSeq) {
      availableUpdateResult.value = res;
    }
  } catch (err) {
    if (seq === updateCheckSeq) {
      updateCheckError.value = err instanceof Error ? err.message : "连接 GitHub 检查更新失败。";
    }
  } finally {
    if (seq === updateCheckSeq) {
      isCheckingUpdate.value = false;
    }
  }
}

function handleSkipUpdateVersion(version: string): void {
  setSkippedUpdateVersion(version);
  availableUpdateResult.value = null;
  isUpdateModalOpen.value = false;
  setStatus(`已跳过版本 v${version} 的更新提醒。`, "neutral");
}

async function exportFullBackupConfig(): Promise<void> {
  showSettingsDropdown.value = false;
  try {
    saveUiSettings();

    let savedUi: unknown = {};
    try {
      savedUi = JSON.parse(localStorage.getItem(UI_STORAGE_KEY) || "{}");
    } catch {
      savedUi = {};
    }

    let savedPrint: unknown = {};
    try {
      savedPrint = JSON.parse(localStorage.getItem(PRINT_CONFIG_STORAGE_KEY) || "{}");
    } catch {
      savedPrint = {};
    }

    const backupData = {
      app: APP_ID,
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      uiSettings: sanitizeUiSettings(savedUi),
      printSettings: sanitizePrintSettings(savedPrint),
    };

    const jsonStr = JSON.stringify(backupData, null, 2);
    const fileName = `条码工坊_配置备份_${new Date().toISOString().slice(0, 10)}.json`;
    const payload = new TextEncoder().encode(jsonStr);

    if (IS_TAURI) {
      const path = await save({
        defaultPath: fileName,
        filters: [{ name: "JSON 配置文件", extensions: ["json"] }],
      });
      if (!path) return;
      await writeFile(path, payload);
      setStatus(`已成功导出配置文件：${fileName}。在新电脑上导入该文件即可无缝恢复所有参数。`, "success");
    } else {
      triggerBrowserDownload(new Blob([payload], { type: "application/json" }), fileName);
      setStatus("已下载配置文件备份包！换电脑时导入该文件即可无缝恢复所有参数。", "success");
    }
  } catch (error) {
    console.error("导出配置备份异常:", error);
    setStatus(error instanceof Error ? `备份导出失败：${error.message}` : "导出配置失败", "error");
  }
}

function applyBackupJson(jsonText: string): void {
  try {
    const validated = parseAndValidateBackup(jsonText);

    if (validated.uiSettings) {
      localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(validated.uiSettings));
      loadSavedUiSettings();
    }
    if (validated.printSettings) {
      localStorage.setItem(PRINT_CONFIG_STORAGE_KEY, JSON.stringify(validated.printSettings));
      printSettingsRevision.value += 1;
    }

    if (validated.adjustedCount > 0) {
      setStatus(
        `已导入配置！其中 ${validated.adjustedCount} 项不兼容或超界字段已自动修正为安全默认值。`,
        "success"
      );
    } else {
      setStatus("已通过校验并成功导入配置！生成参数、导出偏好与打印模板已同步更新。", "success");
    }
  } catch (err) {
    console.error("导入配置失败:", err);
    setStatus(err instanceof Error ? `导入失败：${err.message}` : "导入失败：所选文件不是有效的条码工坊备份配置。", "error");
  }
}

async function triggerImportConfig(): Promise<void> {
  showSettingsDropdown.value = false;
  if (IS_TAURI) {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "JSON 配置文件", extensions: ["json"] }],
        title: "选择条码工坊配置备份文件",
      });
      if (!selected || typeof selected !== "string") return;
      const text = await readTextFile(selected);
      applyBackupJson(text);
      return;
    } catch (err) {
      console.warn("Tauri open dialog 失败，降级到文件选择器:", err);
    }
  }
  backupFileInput.value?.click();
}

function handleImportConfigFile(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    const text = typeof e.target?.result === "string" ? e.target.result : "";
    applyBackupJson(text);
  };
  reader.onerror = () => {
    setStatus("读取备份文件失败，请检查文件权限或重试。", "error");
  };
  reader.readAsText(file);
  input.value = "";
}

// 计算属性
const activeItem = computed<BarcodeItem | null>(
  () => items.value.find((item) => item.id === activeId.value) ?? items.value[0] ?? null
);
const currentFormatNote = computed<string>(
  () => formatOptions.find((item) => item.value === selectedFormat.value)?.note ?? ""
);

const activeItemStyleDiffers = computed<boolean>(() => {
  const cur = activeItem.value;
  if (!cur) return false;
  const p = cur.renderParams;
  return (
    p.barWidth !== Number(barWidth.value) ||
    p.barHeight !== Number(barHeight.value) ||
    p.lineColor !== lineColor.value ||
    p.backgroundColor !== backgroundColor.value ||
    p.showText !== showText.value
  );
});

const isAllSelected = computed<boolean>(
  () => items.value.length > 0 && selectedIds.value.size === items.value.length
);

const isSomeSelected = computed<boolean>(
  () => selectedIds.value.size > 0 && selectedIds.value.size < items.value.length
);

const selectedCount = computed<number>(() => selectedIds.value.size);

const exportTargetItems = computed<BarcodeItem[]>(() => {
  if (exportScope.value === "selected" && selectedIds.value.size > 0) {
    return items.value.filter((it) => selectedIds.value.has(it.id));
  }
  return items.value;
});

const previewSampleFileName = computed<string>(() => {
  const sample = exportTargetItems.value[0] || { name: "经典咖啡豆 250g", value: "6921234567890" };
  const base = formatFileNameBody(sample, 0, exportConfig.namingPattern);
  if (exportConfig.format === "both") {
    return `svg/${base}.svg 与 png/${base}.png`;
  }
  const ext = exportConfig.format === "jpeg" ? "jpg" : exportConfig.format;
  return `${base}.${ext}`;
});

function currentRenderParams(): BarcodeRenderParams {
  return {
    barWidth: Number(barWidth.value),
    barHeight: Number(barHeight.value),
    lineColor: lineColor.value,
    backgroundColor: backgroundColor.value,
    showText: showText.value,
  };
}

function createItem(
  name: string,
  value: string,
  twelveDigitPreference?: "UPC" | "EAN13"
): BarcodeItem {
  const params = currentRenderParams();
  const built = renderBarcodeSvg(value, selectedFormat.value, params, twelveDigitPreference);
  return {
    id: crypto.randomUUID(),
    name: name.trim() || built.value,
    value: built.value,
    format: built.format,
    svg: built.svg,
    svgWidthPx: built.svgWidthPx,
    svgHeightPx: built.svgHeightPx,
    barWidthPx: params.barWidth,
    barHeightPx: params.barHeight,
    lineColor: params.lineColor,
    backgroundColor: params.backgroundColor,
    showText: params.showText,
    renderParams: params,
    createdAt: new Date().toLocaleString("zh-CN", { hour12: false }),
  };
}

function applyStyleToActiveItem(): void {
  const cur = activeItem.value;
  if (!cur) return;
  try {
    const params = currentRenderParams();
    const built = renderBarcodeSvg(cur.value, cur.format, params);
    cur.svg = built.svg;
    cur.svgWidthPx = built.svgWidthPx;
    cur.svgHeightPx = built.svgHeightPx;
    cur.barWidthPx = params.barWidth;
    cur.barHeightPx = params.barHeight;
    cur.lineColor = params.lineColor;
    cur.backgroundColor = params.backgroundColor;
    cur.showText = params.showText;
    cur.renderParams = params;
    setStatus(`已将当前样式更新到“${cur.name}”。`, "success");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "样式应用失败。", "error");
  }
}

function setStatus(message: string, kind: "neutral" | "success" | "error" = "neutral"): void {
  status.value = message;
  statusKind.value = kind;
}

function executeSingleGeneration(twelveDigitPreference?: "UPC" | "EAN13"): void {
  try {
    const item = createItem(productName.value, barcodeValue.value, twelveDigitPreference);
    items.value.unshift(item);
    activeId.value = item.id;
    selectedIds.value.add(item.id);
    setStatus(`已生成 ${item.format} 条形码：${item.value}。`, "success");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "条形码生成失败。", "error");
  }
}

function generateSingle(): void {
  if (!barcodeValue.value.trim()) {
    setStatus("请输入条形码内容。", "error");
    return;
  }

  if (selectedFormat.value === "auto") {
    const detection = detectAutoFormat(barcodeValue.value);
    if (detection.status === "ambiguous_12") {
      if (twelveDigitMode.value === "ask") {
        rememberTwelveDigitChoice.value = false;
        pendingTwelveDigitPrompt.value = {
          mode: "single",
          sampleCodes: [detection.compact],
          upcValidSample: detection.upcValid,
          ean13PreviewSample: detection.ean13Preview,
          count: 1,
        };
        return;
      }
      executeSingleGeneration(twelveDigitMode.value);
      return;
    }
  }

  executeSingleGeneration();
}

async function executeBatchGeneration(
  rows: ParsedRow[],
  extraColumnLines: number[],
  twelveDigitPreference?: "UPC" | "EAN13" | "SMART"
): Promise<void> {
  busy.value = true;
  batchErrors.value = [];
  batchNotice.value = extraColumnLines.length
    ? `注意：第 ${extraColumnLines.join("、")} 行超过 2 列，已忽略第 3 列起的多余字段；若品名含逗号请用英文双引号 "..." 包裹。`
    : "";

  try {
    const created: BarcodeItem[] = [];
    const errors: string[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        let rowPref: "UPC" | "EAN13" | undefined;
        if (twelveDigitPreference === "SMART") {
          const det = detectAutoFormat(row.value);
          if (det.status === "ambiguous_12") {
            rowPref = det.upcValid ? "UPC" : "EAN13";
          }
        } else {
          rowPref = twelveDigitPreference;
        }
        created.push(createItem(row.name, row.value, rowPref));
      } catch (error) {
        errors.push(`第 ${row.line} 行（${row.name}）：${error instanceof Error ? error.message : "生成失败"}`);
      }
      if (i > 0 && i % 25 === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }

    if (created.length) {
      items.value.unshift(...created);
      activeId.value = created[0].id;
      created.forEach((c) => selectedIds.value.add(c.id));
    }

    batchErrors.value = errors;
    setStatus(
      errors.length
        ? `已生成 ${created.length} 个，失败 ${errors.length} 个（详见批量区错误清单）。`
        : `已成功批量生成 ${created.length} 个条形码，已自动勾选。`,
      errors.length ? "error" : "success"
    );
  } finally {
    busy.value = false;
  }
}

async function generateBatch(): Promise<void> {
  const parsed = parseBatchText(batchText.value);
  if (parsed.rows.length === 0) {
    batchErrors.value = [];
    batchNotice.value = "";
    setStatus("请先粘贴批量数据。每行可使用“商品名称,条码”的格式。", "error");
    return;
  }
  if (parsed.rows.length > 500) {
    setStatus("为确保桌面应用响应稳定，单次最多生成 500 个条形码。", "error");
    return;
  }

  if (selectedFormat.value === "auto") {
    const ambiguousSamples: Array<{ compact: string; upcValid: boolean; ean13Preview: string }> = [];
    for (const row of parsed.rows) {
      const det = detectAutoFormat(row.value);
      if (det.status === "ambiguous_12") {
        ambiguousSamples.push({
          compact: det.compact,
          upcValid: det.upcValid,
          ean13Preview: det.ean13Preview,
        });
      }
    }

    if (ambiguousSamples.length > 0 && twelveDigitMode.value === "ask") {
      const upcValidCount = ambiguousSamples.filter((s) => s.upcValid).length;
      const upcInvalidCount = ambiguousSamples.length - upcValidCount;
      rememberTwelveDigitChoice.value = false;
      pendingTwelveDigitPrompt.value = {
        mode: "batch",
        sampleCodes: ambiguousSamples.slice(0, 3).map((s) => s.compact),
        upcValidSample: ambiguousSamples[0].upcValid,
        ean13PreviewSample: ambiguousSamples[0].ean13Preview,
        upcValidCount,
        upcInvalidCount,
        count: ambiguousSamples.length,
        pendingRows: parsed.rows,
        extraColumnLines: parsed.extraColumnLines,
      };
      return;
    }

    await executeBatchGeneration(
      parsed.rows,
      parsed.extraColumnLines,
      twelveDigitMode.value === "ask" ? undefined : twelveDigitMode.value
    );
    return;
  }

  await executeBatchGeneration(parsed.rows, parsed.extraColumnLines);
}

async function resolveTwelveDigitPrompt(choice: "UPC" | "EAN13" | "SMART"): Promise<void> {
  const prompt = pendingTwelveDigitPrompt.value;
  pendingTwelveDigitPrompt.value = null;
  if (!prompt) return;

  if (rememberTwelveDigitChoice.value && (choice === "UPC" || choice === "EAN13")) {
    twelveDigitMode.value = choice;
  }

  if (prompt.mode === "single") {
    executeSingleGeneration(choice === "SMART" ? "UPC" : choice);
  } else if (prompt.pendingRows) {
    await executeBatchGeneration(prompt.pendingRows, prompt.extraColumnLines ?? [], choice);
  }
}

function fillExample(): void {
  batchText.value = [
    "商品名称,条码",
    "经典咖啡豆 250g,6921234567890",
    "冷萃咖啡液,6921234567906",
    "会员礼盒,SKU-GIFT-2026-01",
    "天然苏打水,6921234567913",
  ].join("\n");
  batchErrors.value = [];
  batchNotice.value = "";
  setStatus("已填充示例数据。可直接点击“批量生成”。", "neutral");
}

// 选择管理
function toggleSelect(id: string): void {
  if (selectedIds.value.has(id)) {
    selectedIds.value.delete(id);
  } else {
    selectedIds.value.add(id);
  }
}

function toggleSelectAll(): void {
  if (isAllSelected.value) {
    selectedIds.value.clear();
  } else {
    selectedIds.value = new Set(items.value.map((i) => i.id));
  }
}

function deleteSelected(): void {
  if (!selectedIds.value.size) return;
  const count = selectedIds.value.size;
  items.value = items.value.filter((i) => !selectedIds.value.has(i.id));
  selectedIds.value.clear();
  if (activeId.value && !items.value.some((i) => i.id === activeId.value)) {
    activeId.value = items.value[0]?.id ?? null;
  }
  setStatus(`已删除选中的 ${count} 个条码。`, "neutral");
}

function removeItem(id: string): void {
  const index = items.value.findIndex((item) => item.id === id);
  if (index < 0) return;
  const [removed] = items.value.splice(index, 1);
  selectedIds.value.delete(id);
  if (activeId.value === id) activeId.value = items.value[0]?.id ?? null;
  setStatus(`已移除“${removed.name}”。`, "neutral");
}

function clearItems(): void {
  items.value = [];
  selectedIds.value.clear();
  activeId.value = null;
  setStatus("已清空本次生成结果。", "neutral");
}

async function exportSingleItem(
  item: BarcodeItem,
  format: SingleExportFormat,
  scale: ImageScale = 2
): Promise<void> {
  showSingleDropdown.value = false;
  try {
    busy.value = true;
    const bodyName = formatFileNameBody(item, 0, "name-code");
    const converted = await convertBarcode(item, format, scale, item.renderParams.backgroundColor);
    const fileName = `${bodyName}.${converted.extension}`;

    if (IS_TAURI) {
      const filterName = `${format.toUpperCase()} 图像文件`;
      const path = await save({
        defaultPath: fileName,
        filters: [{ name: filterName, extensions: [converted.extension] }],
      });
      if (!path) return;
      await writeFile(path, converted.bytes);
      setStatus(`已成功保存：${fileName}。`, "success");
    } else {
      triggerBrowserDownload(converted.blob, fileName);
      setStatus(`已成功下载：${fileName}。`, "success");
    }
  } catch (error) {
    setStatus(error instanceof Error ? `导出失败：${error.message}` : "导出失败。", "error");
  } finally {
    busy.value = false;
  }
}

async function handleCopyImage(item: BarcodeItem): Promise<void> {
  try {
    busy.value = true;
    await copyImageToClipboard(item.svg, 2, item.renderParams.backgroundColor);
    setStatus("已将高清 PNG 条码复制到剪贴板！可直接在聊天软件或文档中粘贴。", "success");
  } catch (error) {
    setStatus(error instanceof Error ? `复制失败：${error.message}` : "复制失败", "error");
  } finally {
    busy.value = false;
  }
}

async function handleCopySvg(item: BarcodeItem): Promise<void> {
  try {
    await copyTextToClipboard(item.svg);
    setStatus("已复制 SVG 源码到剪贴板。", "success");
  } catch {
    setStatus("复制失败。", "error");
  }
}

async function handleCopyCode(item: BarcodeItem): Promise<void> {
  try {
    await copyTextToClipboard(item.value);
    setStatus(`已复制条码值：${item.value}`, "success");
  } catch {
    setStatus("复制失败。", "error");
  }
}

function openExportModal(scope: "all" | "selected" = "all"): void {
  if (!items.value.length) {
    setStatus("暂无生成的条码可供导出。", "error");
    return;
  }
  exportScope.value = scope === "selected" && selectedIds.value.size > 0 ? "selected" : "all";
  isExportModalOpen.value = true;
}

function openPrintModal(scope: "all" | "selected" = "all"): void {
  if (!items.value.length) {
    setStatus("暂无生成的条码可供打印。", "error");
    return;
  }
  printModalInitialScope.value = scope === "selected" && selectedIds.value.size > 0 ? "selected" : "all";
  isPrintModalOpen.value = true;
}

async function executeBatchExport(): Promise<void> {
  const targetList = exportTargetItems.value;
  if (!targetList.length) {
    setStatus("没有需要导出的条码。", "error");
    return;
  }

  isExporting.value = true;
  exportProgress.current = 0;
  exportProgress.total = targetList.length;
  exportProgress.percent = 0;
  exportProgress.message = "正在准备导出目标...";

  try {
    if (exportConfig.target === "folder" && IS_TAURI) {
      exportProgress.message = "正在选择目标保存文件夹...";
      const selectedDir = await open({
        directory: true,
        multiple: false,
        title: "选择批量条码保存文件夹",
      });

      if (!selectedDir || typeof selectedDir !== "string") {
        return;
      }

      const cleanDir = selectedDir.replace(/[\\/]+$/, "");
      const isBoth = exportConfig.format === "both";
      const formatsToExport: SingleExportFormat[] = isBoth
        ? ["svg", "png"]
        : [exportConfig.format as SingleExportFormat];
      const extensions = formatsToExport.map((fmt) => (fmt === "jpeg" ? "jpg" : fmt));
      const folders = isBoth ? ["svg", "png"] : [undefined];
      const usedKeys = new Set<string>();
      const manifestEntries: ManifestEntry[] = [];
      const createdSubDirs = new Set<string>();
      let renamedCount = 0;

      const totalFilesExpected =
        targetList.length * formatsToExport.length +
        (exportConfig.includeCsv ? 1 : 0) +
        (exportConfig.includeJson ? 1 : 0);
      let writtenFiles = 0;

      for (let i = 0; i < targetList.length; i++) {
        const item = targetList[i];
        const desiredBody = formatFileNameBody(item, i, exportConfig.namingPattern);
        const { baseName, renamed } = resolveUniqueBaseName(desiredBody, extensions, usedKeys, folders);
        if (renamed) renamedCount += 1;

        for (let fIdx = 0; fIdx < formatsToExport.length; fIdx++) {
          const fmt = formatsToExport[fIdx];
          const converted = await convertBarcode(item, fmt, exportConfig.scale, backgroundColor.value);
          const fileName = `${baseName}.${converted.extension}`;
          const folder = folders[fIdx];

          exportProgress.current = i + 1;
          exportProgress.percent = Math.round(((writtenFiles + 1) / Math.max(1, totalFilesExpected)) * 100);
          exportProgress.message = `正在转换并写入 (${writtenFiles + 1}/${totalFilesExpected})：${fileName}...`;

          try {
            if (folder) {
              const subDirPath = `${cleanDir}/${folder}`;
              if (!createdSubDirs.has(subDirPath)) {
                await mkdir(subDirPath, { recursive: true });
                createdSubDirs.add(subDirPath);
              }
              await writeFile(`${subDirPath}/${fileName}`, converted.bytes);
            } else {
              await writeFile(`${cleanDir}/${fileName}`, converted.bytes);
            }
          } catch (writeErr) {
            const detail = writeErr instanceof Error ? writeErr.message : "写入失败";
            throw new Error(
              `已在第 ${writtenFiles + 1}/${totalFilesExpected} 个文件（${fileName}）处写入中断（前 ${writtenFiles} 个文件已写入目标目录）：${detail}`
            );
          }

          writtenFiles += 1;
          if (fIdx === 0) {
            manifestEntries.push({
              index: i + 1,
              name: item.name,
              value: item.value,
              format: item.format,
              fileName: isBoth ? `svg/${fileName}` : fileName,
            });
          }
        }

        if (i > 0 && i % 15 === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }

      if (exportConfig.includeCsv) {
        exportProgress.message = `正在写入清单 (${writtenFiles + 1}/${totalFilesExpected})：${CSV_MANIFEST_FILENAME}...`;
        exportProgress.percent = Math.round(((writtenFiles + 1) / Math.max(1, totalFilesExpected)) * 100);
        try {
          await writeFile(`${cleanDir}/${CSV_MANIFEST_FILENAME}`, generateCsvManifest(manifestEntries));
          writtenFiles += 1;
        } catch (writeErr) {
          const detail = writeErr instanceof Error ? writeErr.message : "写入失败";
          throw new Error(
            `已在第 ${writtenFiles + 1}/${totalFilesExpected} 个文件（${CSV_MANIFEST_FILENAME}）处写入中断（前 ${writtenFiles} 个文件已写入目标目录）：${detail}`
          );
        }
      }

      if (exportConfig.includeJson) {
        exportProgress.message = `正在写入清单 (${writtenFiles + 1}/${totalFilesExpected})：${JSON_MANIFEST_FILENAME}...`;
        exportProgress.percent = 100;
        try {
          await writeFile(`${cleanDir}/${JSON_MANIFEST_FILENAME}`, generateJsonManifest(manifestEntries));
          writtenFiles += 1;
        } catch (writeErr) {
          const detail = writeErr instanceof Error ? writeErr.message : "写入失败";
          throw new Error(
            `已在第 ${writtenFiles + 1}/${totalFilesExpected} 个文件（${JSON_MANIFEST_FILENAME}）处写入中断（前 ${writtenFiles} 个文件已写入目标目录）：${detail}`
          );
        }
      }

      const renameNote =
        renamedCount > 0 ? `（${renamedCount} 个重名项已自动添加序号防覆盖）` : "";
      setStatus(`批量导出成功！已将 ${targetList.length} 个条码保存至文件夹：${selectedDir}${renameNote}`, "success");
    } else {
      const zipFileName = `商品条码_${exportConfig.format.toUpperCase()}_${new Date().toISOString().slice(0, 10)}.zip`;
      let savePath: string | null = null;
      if (IS_TAURI) {
        exportProgress.message = "正在选择 ZIP 保存位置...";
        savePath = await save({
          defaultPath: zipFileName,
          filters: [{ name: "ZIP 压缩包", extensions: ["zip"] }],
        });
        if (!savePath) {
          return;
        }
      }

      const built = await buildBatchExportFiles(targetList, {
        format: exportConfig.format,
        scale: exportConfig.scale,
        namingPattern: exportConfig.namingPattern,
        includeCsv: exportConfig.includeCsv,
        includeJson: exportConfig.includeJson,
        backgroundColor: backgroundColor.value,
        onProgress: (current, total, message) => {
          exportProgress.current = current;
          exportProgress.total = total;
          exportProgress.percent = Math.round((current / Math.max(1, total)) * 85);
          exportProgress.message = message;
        },
      });

      const renameNote =
        built.renamedCount > 0 ? `（${built.renamedCount} 个重名项已自动添加序号防覆盖）` : "";

      exportProgress.message = "正在打包生成 ZIP 压缩文件...";
      const { default: JSZip } = await import("jszip");
      const archive = new JSZip();

      built.files.forEach((file) => {
        if (file.folder) {
          archive.folder(file.folder)?.file(file.fileName, file.bytes);
        } else {
          archive.file(file.fileName, file.bytes);
        }
      });

      const zipBytes = await archive.generateAsync(
        { type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } },
        (meta) => {
          exportProgress.percent = 85 + Math.round(meta.percent * 0.15);
          exportProgress.message = `正在压缩打包 (${meta.percent.toFixed(0)}%)...`;
        }
      );

      if (IS_TAURI && savePath) {
        await writeFile(savePath, zipBytes);
        setStatus(`已成功导出 ${targetList.length} 个条形码的 ZIP 压缩包！${renameNote}`, "success");
      } else {
        triggerBrowserDownload(new Blob([zipBytes], { type: "application/zip" }), zipFileName);
        setStatus(`已下载 ${targetList.length} 个条形码的 ZIP 压缩包！${renameNote}`, "success");
      }
    }

    isExportModalOpen.value = false;
  } catch (error) {
    setStatus(error instanceof Error ? `批量导出失败：${error.message}` : "批量导出发生错误。", "error");
  } finally {
    isExporting.value = false;
  }
}
</script>

<template>
  <main class="app-shell">
    <header class="topbar">
      <div class="brand" aria-label="条码工坊">
        <div class="brand-mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
        <div>
          <p class="eyebrow">PRODUCT IDENTIFICATION LAB</p>
          <h1>条码工坊</h1>
        </div>
      </div>
      <div class="topbar-actions">
        <span class="desktop-badge">{{ IS_TAURI ? "桌面专业版" : "浏览器环境" }}</span>

        <button
          v-if="availableUpdateResult?.status === 'available' && availableUpdateResult.version"
          class="update-pill-btn"
          @click="isUpdateModalOpen = true"
          title="点击查看新版本详情并更新"
        >
          🆕 发现新版本 v{{ availableUpdateResult.version }}
        </button>

        <div class="dropdown-wrap">
          <button
            class="button button-secondary"
            @click="showSettingsDropdown = !showSettingsDropdown"
            title="软件更新与配置备份迁移"
          >
            <span>⚙️</span> 设置/备份 ▾
          </button>
          <div v-if="showSettingsDropdown" class="dropdown-menu" style="right: 0; left: auto; min-width: 240px;">
            <button @click="openUpdateModalAndCheck">🔄 检查软件更新 (v{{ APP_VERSION }})</button>
            <button v-if="IS_TAURI" @click="autoCheckUpdate = !autoCheckUpdate">
              {{ autoCheckUpdate ? "🔔 启动时自动检查更新：已开启" : "🔕 启动时自动检查更新：已关闭" }}
            </button>
            <hr />
            <button @click="exportFullBackupConfig">💾 导出配置备份包 (.json)</button>
            <button @click="triggerImportConfig">📂 导入配置备份包 (换电脑)</button>
          </div>
        </div>
        <input
          ref="backupFileInput"
          type="file"
          accept=".json"
          style="display: none"
          @change="handleImportConfigFile"
        />

        <button
          class="button button-secondary"
          :disabled="!items.length || busy"
          @click="openPrintModal(selectedIds.size > 0 ? 'selected' : 'all')"
        >
          <span>🖨️</span> 批量打印 {{ selectedIds.size > 0 ? `(${selectedIds.size})` : items.length ? `(${items.length})` : '' }}
        </button>
        <button
          class="button button-primary"
          :disabled="!items.length || busy"
          @click="openExportModal(selectedIds.size > 0 ? 'selected' : 'all')"
        >
          <span>📦</span> 批量导出 / 下载 {{ selectedIds.size > 0 ? `(${selectedIds.size} 项)` : items.length ? `(${items.length})` : '' }}
        </button>
      </div>
    </header>

    <section class="intro">
      <div>
        <p class="eyebrow">BARCODE VECTOR & HD BITMAP STUDIO</p>
        <h2>为每一件商品，建立清晰的身份。</h2>
        <p>
          支持单条精细设计与单次最多 500 条批量生成。支持 <strong>SVG 无损矢量</strong>、<strong>PNG 高清/超清位图</strong>、<strong>JPG</strong>、<strong>WebP</strong>、<strong>CSV Excel 清单</strong> 多格式批量导出，以及 <strong>热敏标签/平张拼版批量打印</strong>。
        </p>
      </div>
      <dl class="quick-stats">
        <div>
          <dt>支持制式</dt>
          <dd>Code 128 · EAN · UPC</dd>
        </div>
        <div>
          <dt>导出与打印</dt>
          <dd>SVG / PNG / CSV / 批量打印</dd>
        </div>
      </dl>
    </section>

    <section class="workspace" aria-label="条形码生成工作区">
      <aside class="control-panel">
        <div class="panel-heading">
          <span>01</span>
          <div>
            <h3>生成设置</h3>
            <p>定义条码内容、规格与样式。</p>
          </div>
        </div>
        <div class="form-grid">
          <label class="field field-full">
            <span>商品名称</span>
            <input v-model="productName" type="text" maxlength="100" placeholder="例如：经典咖啡豆 250g" />
          </label>
          <label class="field field-full">
            <span>条码内容</span>
            <input
              v-model="barcodeValue"
              type="text"
              maxlength="120"
              placeholder="例如：6921234567890 或 SKU-001"
              @keyup.enter="generateSingle"
            />
          </label>
          <label class="field field-full">
            <span>条码制式</span>
            <select v-model="selectedFormat">
              <option v-for="option in formatOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
            <small>{{ currentFormatNote }}</small>
          </label>
          <label v-if="selectedFormat === 'auto'" class="field field-full">
            <span>12 位纯数字识别策略</span>
            <select v-model="twelveDigitMode">
              <option value="ask">每次询问（区分 12 位 UPC-A 与 EAN-13 本体，防误判）</option>
              <option value="UPC">优先按 UPC-A（12位完整商品条码）</option>
              <option value="EAN13">优先按 EAN-13（12位本体自动补第13位校验位）</option>
            </select>
          </label>
          <label class="field">
            <span>线条宽度 <b>{{ barWidth }}px</b></span>
            <input v-model.number="barWidth" type="range" min="1" max="4" step="0.5" />
          </label>
          <label class="field">
            <span>条码高度 <b>{{ barHeight }}px</b></span>
            <input v-model.number="barHeight" type="range" min="50" max="160" step="2" />
          </label>
          <label class="field color-field">
            <span>线条颜色</span>
            <input v-model="lineColor" type="color" />
            <code>{{ lineColor }}</code>
          </label>
          <label class="field color-field">
            <span>背景颜色</span>
            <input v-model="backgroundColor" type="color" />
            <code>{{ backgroundColor }}</code>
          </label>
          <label class="switch-row field-full">
            <input v-model="showText" type="checkbox" />
            <span class="switch" aria-hidden="true"></span>
            <span>
              <b>显示可读数字</b>
              <small>在条码下方保留人工可读的数字编码。</small>
            </span>
          </label>
        </div>
        <button class="button button-primary button-wide" @click="generateSingle">
          生成条形码 <span>→</span>
        </button>
        <button
          v-if="activeItemStyleDiffers"
          class="button button-secondary button-wide"
          style="margin-top: 10px;"
          @click="applyStyleToActiveItem"
        >
          将当前样式应用到预览条码
        </button>
      </aside>

      <section class="preview-panel">
        <div class="panel-heading">
          <span>02</span>
          <div>
            <h3>即时预览</h3>
            <p>{{ activeItem ? `${activeItem.format} · ${activeItem.createdAt}` : "生成后将在这里显示" }}</p>
          </div>
        </div>
        <div class="barcode-stage" :class="{ 'is-empty': !activeItem }">
          <template v-if="activeItem">
            <div class="stage-label">{{ activeItem.name }}</div>
            <div class="barcode-art" v-html="activeItem.svg"></div>
            <div class="stage-meta">
              <span>{{ activeItem.value }}</span>
              <span>{{ activeItem.format }}</span>
            </div>
          </template>
          <template v-else>
            <div class="empty-mark"><i></i><i></i><i></i><i></i><i></i></div>
            <h4>等待生成</h4>
            <p>填写左侧商品信息，生成的条码将在此处即时预览。</p>
          </template>
        </div>

        <div class="preview-actions">
          <div class="action-btn-group" v-if="activeItem">
            <button
              class="button button-primary"
              :disabled="busy"
              @click="selectedIds.clear(); selectedIds.add(activeItem.id); openPrintModal('selected')"
            >
              🖨️ 打印标签
            </button>
            <button class="button button-secondary" :disabled="busy" @click="exportSingleItem(activeItem, 'svg')">
              导出 SVG
            </button>
            <button class="button button-secondary" :disabled="busy" @click="exportSingleItem(activeItem, 'png', 2)">
              导出 PNG (高清)
            </button>
            <div class="dropdown-wrap">
              <button class="button button-secondary dropdown-toggle" @click="showSingleDropdown = !showSingleDropdown">
                更多 ▾
              </button>
              <div v-if="showSingleDropdown" class="dropdown-menu">
                <button @click="exportSingleItem(activeItem, 'png', 4)">PNG 4x (超清位图 · 400% 倍率)</button>
                <button @click="exportSingleItem(activeItem, 'jpeg')">JPG 标准位图</button>
                <button @click="exportSingleItem(activeItem, 'webp')">WebP 网页格式</button>
                <hr />
                <button @click="handleCopyImage(activeItem)">📋 复制图片到剪贴板</button>
                <button @click="handleCopySvg(activeItem)">📄 复制 SVG 源码</button>
                <button @click="handleCopyCode(activeItem)">🔢 复制条码数值</button>
              </div>
            </div>
          </div>
          <button class="text-button" :disabled="!activeItem" @click="activeId = null">取消选择</button>
        </div>
      </section>
    </section>

    <!-- 批量生成区域 -->
    <section class="batch-section">
      <div class="batch-copy">
        <div class="panel-heading">
          <span>03</span>
          <div>
            <h3>批量生成</h3>
            <p>粘贴商品列表，一键批量创建条形码。</p>
          </div>
        </div>
        <p>
          每行一条记录，可使用 <strong>商品名称,条码</strong>、制表符或分号分隔（品名含逗号可用双引号包裹）；首条非空行可包含“商品名称,条码”表头。
        </p>
        <div class="batch-tips">
          <span>最多 500 条</span>
          <span>自动校验 EAN / UPC</span>
          <span>支持多格式导出与批量打印</span>
        </div>
      </div>
      <div class="batch-input-wrap">
        <textarea
          v-model="batchText"
          rows="7"
          placeholder="商品名称,条码&#10;经典咖啡豆 250g,6921234567890&#10;冷萃咖啡液,6921234567906&#10;会员礼盒,SKU-GIFT-2026-01"
        ></textarea>
        <div class="batch-actions">
          <button class="text-button" @click="fillExample">填充示例</button>
          <button class="button button-primary" :disabled="busy" @click="generateBatch">批量生成 <span>→</span></button>
        </div>
        <div v-if="batchNotice" class="batch-feedback batch-feedback-warn">
          {{ batchNotice }}
        </div>
        <div v-if="batchErrors.length" class="batch-feedback batch-feedback-error">
          <strong>以下 {{ batchErrors.length }} 条记录生成失败：</strong>
          <ul>
            <li v-for="(err, idx) in batchErrors" :key="idx">{{ err }}</li>
          </ul>
        </div>
      </div>
    </section>

    <!-- 结果列表管理区域 -->
    <section class="results-section">
      <div class="results-header">
        <div class="results-title-row">
          <p class="eyebrow">GENERATED LIBRARY</p>
          <div class="title-with-badge">
            <h3>本次生成库 <span>{{ items.length }}</span></h3>
            <span v-if="selectedCount > 0" class="selected-pill">已勾选 {{ selectedCount }} 项</span>
          </div>
        </div>

        <div class="results-toolbar" v-if="items.length">
          <label class="select-all-label">
            <input
              type="checkbox"
              :checked="isAllSelected"
              :indeterminate="isSomeSelected"
              @change="toggleSelectAll"
            />
            <span>全选</span>
          </label>

          <button
            class="button button-secondary button-sm"
            :disabled="busy"
            @click="openPrintModal(selectedCount > 0 ? 'selected' : 'all')"
          >
            🖨️ 批量打印 {{ selectedCount > 0 ? `(${selectedCount})` : `全部 (${items.length})` }}
          </button>

          <button
            class="button button-primary button-sm"
            :disabled="busy"
            @click="openExportModal(selectedCount > 0 ? 'selected' : 'all')"
          >
            📦 批量导出 {{ selectedCount > 0 ? `(${selectedCount})` : `全部 (${items.length})` }}
          </button>

          <button
            v-if="selectedCount > 0"
            class="button button-secondary button-sm danger-text"
            @click="deleteSelected"
          >
            批量删除 ({{ selectedCount }})
          </button>

          <button class="text-button danger" @click="clearItems">清空所有</button>
        </div>
      </div>

      <div v-if="items.length" class="result-grid">
        <article
          v-for="item in items"
          :key="item.id"
          class="result-card"
          :class="{ active: item.id === activeItem?.id, selected: selectedIds.has(item.id) }"
          @click="activeId = item.id"
        >
          <div class="card-select" @click.stop>
            <input
              type="checkbox"
              :checked="selectedIds.has(item.id)"
              @change="toggleSelect(item.id)"
              :title="selectedIds.has(item.id) ? '取消勾选' : '勾选加入批量操作'"
            />
          </div>

          <div class="result-art" v-html="item.svg"></div>
          <div class="result-details">
            <h4>{{ item.name }}</h4>
            <p>{{ item.value }} · {{ item.format }}</p>
          </div>
          <div class="card-actions">
            <button class="icon-button" title="打印该标签" @click.stop="selectedIds.clear(); selectedIds.add(item.id); openPrintModal('selected')">🖨️</button>
            <button class="icon-button" title="导出 SVG" @click.stop="exportSingleItem(item, 'svg')">SVG</button>
            <button class="icon-button" title="导出 PNG 高清图" @click.stop="exportSingleItem(item, 'png', 2)">PNG</button>
            <button class="icon-button danger-icon" title="移除该项" @click.stop="removeItem(item.id)">×</button>
          </div>
        </article>
      </div>
      <div v-else class="library-empty">
        尚未生成条形码。单个生成或批量生成后的结果将保存在这里，支持随时多格式批量导出与排版打印。
      </div>
    </section>

    <!-- 底部状态栏 -->
    <footer class="statusbar" :class="`status-${statusKind}`">
      <span class="status-dot"></span>
      <p>{{ status }}</p>
      <span>本地计算 · 多格式矢量/高清输出 · 毫米级批量打印</span>
    </footer>

    <!-- 12位数字智能识别消歧弹窗 -->
    <div v-if="pendingTwelveDigitPrompt" class="modal-overlay" @click.self="pendingTwelveDigitPrompt = null">
      <div class="modal-card disambiguate-modal-card">
        <div class="modal-header">
          <div>
            <p class="eyebrow">12-DIGIT FORMAT DISAMBIGUATION</p>
            <h3>确认 12 位数字条码制式</h3>
          </div>
          <button class="modal-close" @click="pendingTwelveDigitPrompt = null">×</button>
        </div>
        <div class="modal-body">
          <p class="disambiguate-desc">
            <template v-if="pendingTwelveDigitPrompt.mode === 'single'">
              检测到您输入了 12 位纯数字 <code>{{ pendingTwelveDigitPrompt.sampleCodes[0] }}</code>。
              为避免将完整 12 位 UPC-A 静默改写为 EAN-13，请选择它的实际编码规范：
            </template>
            <template v-else>
              批量数据中包含 {{ pendingTwelveDigitPrompt.count }} 条 12 位纯数字（如
              <code>{{ pendingTwelveDigitPrompt.sampleCodes.join("、") }}</code>），其中
              <strong>{{ pendingTwelveDigitPrompt.upcValidCount ?? 0 }}</strong> 条末位符合 UPC-A 校验、
              <strong>{{ pendingTwelveDigitPrompt.upcInvalidCount ?? 0 }}</strong> 条不符合 UPC-A 校验（更可能为 EAN-13 本体）：
            </template>
          </p>

          <div class="disambiguate-options">
            <button
              v-if="pendingTwelveDigitPrompt.mode === 'batch' && (pendingTwelveDigitPrompt.upcValidCount ?? 0) > 0 && (pendingTwelveDigitPrompt.upcInvalidCount ?? 0) > 0"
              type="button"
              class="disambiguate-choice"
              @click="resolveTwelveDigitPrompt('SMART')"
            >
              <strong>智能分流（推荐 · 按末位校验自动区分）</strong>
              <span>校验符合 UPC-A 的 {{ pendingTwelveDigitPrompt.upcValidCount }} 条保持 12 位 UPC-A，其余 {{ pendingTwelveDigitPrompt.upcInvalidCount }} 条按 EAN-13 自动补齐第 13 位校验码</span>
            </button>

            <button type="button" class="disambiguate-choice" @click="resolveTwelveDigitPrompt('UPC')">
              <strong>{{ pendingTwelveDigitPrompt.mode === 'batch' ? '全部按 UPC-A（12 位完整商品条码）' : 'UPC-A（12 位完整商品条码）' }}</strong>
              <span>保持 12 位长度，直接校验第 12 位校验码</span>
              <small :class="pendingTwelveDigitPrompt.upcValidSample ? 'tag-valid' : 'tag-warn'">
                {{
                  pendingTwelveDigitPrompt.mode === "batch"
                    ? `共 ${pendingTwelveDigitPrompt.upcValidCount ?? 0}/${pendingTwelveDigitPrompt.count} 条符合 UPC-A 校验`
                    : pendingTwelveDigitPrompt.upcValidSample
                      ? `示例末位校验通过（${pendingTwelveDigitPrompt.sampleCodes[0]}）`
                      : `示例末位不符合 UPC-A 校验（若为 EAN-13 本体请选下方）`
                }}
              </small>
            </button>

            <button type="button" class="disambiguate-choice" @click="resolveTwelveDigitPrompt('EAN13')">
              <strong>{{ pendingTwelveDigitPrompt.mode === 'batch' ? '全部按 EAN-13（12 位本体 · 自动补第 13 位校验码）' : 'EAN-13（12 位本体 · 自动补第 13 位校验码）' }}</strong>
              <span>按 GS1 EAN-13 前 12 位数据计算并补齐第 13 位校验位</span>
              <small class="tag-info">
                示例补全结果 → {{ pendingTwelveDigitPrompt.ean13PreviewSample }}
              </small>
            </button>
          </div>

          <label class="checkbox-label" style="margin-top: 14px;">
            <input type="checkbox" v-model="rememberTwelveDigitChoice" />
            <span>记住此次选择（后续可在“生成设置 → 12 位纯数字识别策略”随时更改）</span>
          </label>
        </div>
      </div>
    </div>

    <!-- 批量导出模态弹窗 -->
    <div v-if="isExportModalOpen" class="modal-overlay" @click.self="!isExporting && (isExportModalOpen = false)">
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <p class="eyebrow">BATCH EXPORT OPTIONS</p>
            <h3>批量导出条形码</h3>
          </div>
          <button class="modal-close" :disabled="isExporting" @click="isExportModalOpen = false">×</button>
        </div>

        <div class="modal-body">
          <!-- 导出范围 -->
          <div class="modal-section">
            <label class="section-title">导出范围</label>
            <div class="pill-group">
              <label class="pill-option" :class="{ active: exportScope === 'all' }">
                <input type="radio" value="all" v-model="exportScope" />
                <span>全部条码 ({{ items.length }} 个)</span>
              </label>
              <label
                class="pill-option"
                :class="{ active: exportScope === 'selected', disabled: selectedCount === 0 }"
              >
                <input type="radio" value="selected" v-model="exportScope" :disabled="selectedCount === 0" />
                <span>已勾选条码 ({{ selectedCount }} 个)</span>
              </label>
            </div>
          </div>

          <!-- 导出格式 -->
          <div class="modal-section">
            <label class="section-title">导出格式</label>
            <div class="format-grid">
              <label class="format-card" :class="{ active: exportConfig.format === 'svg' }">
                <input type="radio" value="svg" v-model="exportConfig.format" />
                <div class="format-tag">SVG</div>
                <div class="format-info">
                  <strong>矢量图 (.svg)</strong>
                  <span>无限放大不失真 · 包装印刷设计首选</span>
                </div>
              </label>

              <label class="format-card" :class="{ active: exportConfig.format === 'png' }">
                <input type="radio" value="png" v-model="exportConfig.format" />
                <div class="format-tag">PNG</div>
                <div class="format-info">
                  <strong>高清位图 (.png)</strong>
                  <span>高分辨率 · 直插 Excel/Word/标签打印机</span>
                </div>
              </label>

              <label class="format-card" :class="{ active: exportConfig.format === 'jpeg' }">
                <input type="radio" value="jpeg" v-model="exportConfig.format" />
                <div class="format-tag">JPG</div>
                <div class="format-info">
                  <strong>标准图片 (.jpg)</strong>
                  <span>通用压缩位图 · 兼容所有通用图片查看器</span>
                </div>
              </label>

              <label class="format-card" :class="{ active: exportConfig.format === 'webp' }">
                <input type="radio" value="webp" v-model="exportConfig.format" />
                <div class="format-tag">WebP</div>
                <div class="format-info">
                  <strong>轻量图片 (.webp)</strong>
                  <span>极高压缩率 · 适合网页及移动端展示</span>
                </div>
              </label>

              <label class="format-card" :class="{ active: exportConfig.format === 'both' }">
                <input type="radio" value="both" v-model="exportConfig.format" />
                <div class="format-tag">ALL</div>
                <div class="format-info">
                  <strong>SVG + PNG 双格式合集</strong>
                  <span>自动建立分类子目录 · 一站式完整归档</span>
                </div>
              </label>
            </div>
          </div>

          <!-- 分辨率倍率 (针对位图格式) -->
          <div class="modal-section" v-if="exportConfig.format !== 'svg'">
            <label class="section-title">位图清晰度 / 像素倍率</label>
            <div class="pill-group">
              <label class="pill-option" :class="{ active: exportConfig.scale === 1 }">
                <input type="radio" :value="1" v-model="exportConfig.scale" />
                <span>1x 标准 (100% 像素)</span>
              </label>
              <label class="pill-option" :class="{ active: exportConfig.scale === 2 }">
                <input type="radio" :value="2" v-model="exportConfig.scale" />
                <span>2x 高清 (推荐 · 200% 像素)</span>
              </label>
              <label class="pill-option" :class="{ active: exportConfig.scale === 4 }">
                <input type="radio" :value="4" v-model="exportConfig.scale" />
                <span>4x 超清 (400% 倍率 · 物理排版请用 SVG/打印)</span>
              </label>
            </div>
          </div>

          <!-- 保存目标模式 (ZIP 压缩包 vs 本地文件夹) -->
          <div class="modal-section">
            <label class="section-title">保存方式</label>
            <div class="pill-group">
              <label class="pill-option" :class="{ active: exportConfig.target === 'zip' }">
                <input type="radio" value="zip" v-model="exportConfig.target" />
                <span>🗜️ 打包为 ZIP 压缩包 (推荐)</span>
              </label>
              <label
                class="pill-option"
                :class="{ active: exportConfig.target === 'folder', disabled: !IS_TAURI }"
                :title="IS_TAURI ? '直接写入指定本地文件夹' : '仅在桌面客户端支持'"
              >
                <input type="radio" value="folder" v-model="exportConfig.target" :disabled="!IS_TAURI" />
                <span>📁 直接导出至本地文件夹 {{ !IS_TAURI ? '(仅桌面版)' : '' }}</span>
              </label>
            </div>
          </div>

          <!-- 命名规则 -->
          <div class="modal-section">
            <label class="section-title">文件命名规则</label>
            <select v-model="exportConfig.namingPattern" class="naming-select">
              <option value="index-name-code">001_商品名称_条码 (推荐 · 有序防重)</option>
              <option value="name-code">商品名称_条码</option>
              <option value="code">仅条形码数值</option>
              <option value="name">仅商品名称</option>
            </select>
            <div class="sample-preview">
              <span>文件命名示例：</span>
              <code>{{ previewSampleFileName }}</code>
            </div>
          </div>

          <!-- 附加清单文件 -->
          <div class="modal-section">
            <label class="section-title">附加数据清单</label>
            <div class="checkbox-row">
              <label class="checkbox-label">
                <input type="checkbox" v-model="exportConfig.includeCsv" />
                <span>生成 Excel 兼容清单 (CSV UTF-8 BOM，包含条码、商品名、制式)</span>
              </label>
              <label class="checkbox-label">
                <input type="checkbox" v-model="exportConfig.includeJson" />
                <span>生成 JSON 结构化数据清单</span>
              </label>
            </div>
          </div>

          <!-- 进度指示 -->
          <div v-if="isExporting" class="export-progress-wrap">
            <div class="progress-bar-bg">
              <div class="progress-bar-fill" :style="{ width: `${exportProgress.percent}%` }"></div>
            </div>
            <div class="progress-info">
              <span>{{ exportProgress.message }}</span>
              <b>{{ exportProgress.percent }}%</b>
            </div>
          </div>
        </div>

        <div class="modal-footer">
          <button class="button button-secondary" :disabled="isExporting" @click="isExportModalOpen = false">
            取消
          </button>
          <button class="button button-primary" :disabled="isExporting || exportTargetItems.length === 0" @click="executeBatchExport">
            {{ isExporting ? "正在导出中…" : `开始批量导出 (${exportTargetItems.length} 项) →` }}
          </button>
        </div>
      </div>
    </div>

    <!-- 批量打印与标签排版工作台模态框 -->
    <PrintModal
      :is-open="isPrintModalOpen"
      :items="items"
      :selected-ids="selectedIds"
      :initial-scope="printModalInitialScope"
      :settings-revision="printSettingsRevision"
      @close="isPrintModalOpen = false"
    />

    <!-- GitHub 自动更新弹窗 -->
    <UpdateModal
      :is-open="isUpdateModalOpen"
      :current-version="APP_VERSION"
      :checking="isCheckingUpdate"
      :check-error="updateCheckError"
      :update-result="availableUpdateResult"
      :auto-check-update="autoCheckUpdate"
      @close="isUpdateModalOpen = false"
      @recheck="triggerManualUpdateCheck"
      @skip-version="handleSkipUpdateVersion"
      @toggle-auto-check="autoCheckUpdate = $event"
    />
  </main>
</template>
