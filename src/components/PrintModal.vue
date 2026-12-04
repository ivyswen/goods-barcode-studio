<script setup lang="ts">
import { ref, reactive, computed, watch, nextTick, onBeforeUnmount } from "vue";
import type { BarcodeExportItem } from "../utils/exporter";
import { renderBarcodeSvg, type ResolvedBarcodeFormat } from "../utils/barcode";
import {
  PRINT_CONFIG_STORAGE_KEY,
  DEFAULT_PRINT_CONFIG,
  sanitizePrintSettings,
} from "../utils/backup";
import {
  type PrintOptions,
  type PrintItemConfig,
  type SheetType,
  LABEL_PRESETS,
  PAPER_DIMENSIONS,
  PRINT_LIMITS,
  MAX_PRINT_LABELS,
  evaluatePrintGate,
  flattenPrintItems,
  paginatePrintItems,
  validateSheetLayout,
  checkLabelScannability,
  generatePrintStyle,
} from "../utils/printer";

const props = defineProps<{
  isOpen: boolean;
  items: BarcodeExportItem[];
  selectedIds: Set<string>;
  initialScope: "all" | "selected";
  settingsRevision: number;
}>();

const emit = defineEmits<{
  (e: "close"): void;
}>();

const printScope = ref<"all" | "selected">("all");
const selectedPresetId = ref<string>(DEFAULT_PRINT_CONFIG.presetId);
const batchQty = ref<number>(1);
const previewPage = ref<number>(1);
const previewZoom = ref<number>(1);
const saveFeedbackText = ref<string>("");
const isSyncingFromStorage = ref<boolean>(false);
const confirmCriticalScannability = ref<boolean>(false);

const config = reactive<PrintOptions>({ ...DEFAULT_PRINT_CONFIG });
const itemEntries = ref<PrintItemConfig[]>([]);

function loadSavedConfig(): void {
  isSyncingFromStorage.value = true;
  try {
    const raw = localStorage.getItem(PRINT_CONFIG_STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    const sanitized = sanitizePrintSettings(parsed);
    Object.assign(config, sanitized.config);
    selectedPresetId.value = sanitized.selectedPresetId;
    batchQty.value = sanitized.batchQty;
  } catch (err) {
    console.error("加载打印持久化参数失败:", err);
  } finally {
    nextTick(() => {
      isSyncingFromStorage.value = false;
    });
  }
}

function saveConfigToStorage(): void {
  if (isSyncingFromStorage.value) return;
  try {
    const payload = {
      config: { ...config },
      selectedPresetId: selectedPresetId.value,
      batchQty: batchQty.value,
    };
    localStorage.setItem(PRINT_CONFIG_STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.error("保存打印持久化参数失败:", err);
  }
}

function resetToDefault(): void {
  Object.assign(config, DEFAULT_PRINT_CONFIG);
  selectedPresetId.value = DEFAULT_PRINT_CONFIG.presetId;
  batchQty.value = 1;
  saveConfigToStorage();
  saveFeedbackText.value = "已恢复默认";
  setTimeout(() => {
    saveFeedbackText.value = "";
  }, 2000);
}

loadSavedConfig();

watch(
  [config, selectedPresetId, batchQty],
  () => {
    saveConfigToStorage();
  },
  { deep: true }
);

watch(
  () => props.settingsRevision,
  () => {
    loadSavedConfig();
  }
);

function syncEntriesForScope(scope: "all" | "selected"): void {
  const scopeItems =
    scope === "selected" && props.selectedIds.size > 0
      ? props.items.filter((it) => props.selectedIds.has(it.id))
      : props.items;

  itemEntries.value = scopeItems.map((item) => {
    const existing = itemEntries.value.find((e) => e.item.id === item.id);
    return {
      item,
      quantity: existing ? clampQuantity(existing.quantity) : 1,
      price: existing?.price ?? "",
    };
  });
  previewPage.value = 1;
}

watch(
  () => props.isOpen,
  (open) => {
    if (open) {
      loadSavedConfig();
      const targetScope: "all" | "selected" =
        props.initialScope === "selected" && props.selectedIds.size > 0 ? "selected" : "all";
      printScope.value = targetScope;
      syncEntriesForScope(targetScope);
    } else {
      removeDynamicPrintStyle();
    }
  },
  { immediate: true }
);

function clampQuantity(qty: number): number {
  if (!Number.isFinite(qty)) return 0;
  return Math.min(999, Math.max(0, Math.floor(qty)));
}

function handleScopeChange(scope: "all" | "selected"): void {
  printScope.value = scope;
  syncEntriesForScope(scope);
}

function applyPreset(presetId: string): void {
  selectedPresetId.value = presetId;
  const preset = LABEL_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;

  config.presetId = preset.id;
  config.category = preset.category;
  config.sheetType = preset.sheetType ?? "A4";
  config.paperWidthMm = preset.paperWidthMm ?? PAPER_DIMENSIONS.A4.widthMm;
  config.paperHeightMm = preset.paperHeightMm ?? PAPER_DIMENSIONS.A4.heightMm;
  config.widthMm = preset.widthMm;
  config.heightMm = preset.heightMm;
  config.cols = preset.cols ?? 1;
  config.rows = preset.rows ?? 1;
  config.gapHorizontalMm = preset.gapHorizontalMm ?? 0;
  config.gapVerticalMm = preset.gapVerticalMm ?? 0;
  config.paddingMm = preset.labelPaddingMm ?? 2;
  config.pageMarginTopMm = preset.pageMarginTopMm ?? 0;
  config.pageMarginLeftMm = preset.pageMarginLeftMm ?? 0;
  previewPage.value = 1;
}

function handleSheetTypeChange(sheetType: SheetType): void {
  config.sheetType = sheetType;
  if (sheetType === "A4") {
    config.paperWidthMm = PAPER_DIMENSIONS.A4.widthMm;
    config.paperHeightMm = PAPER_DIMENSIONS.A4.heightMm;
  } else if (sheetType === "A5") {
    config.paperWidthMm = PAPER_DIMENSIONS.A5.widthMm;
    config.paperHeightMm = PAPER_DIMENSIONS.A5.heightMm;
  }
  previewPage.value = 1;
}

function applyBatchQty(): void {
  const qty = Math.min(999, Math.max(1, Math.floor(batchQty.value || 1)));
  batchQty.value = qty;
  itemEntries.value.forEach((e) => {
    e.quantity = qty;
  });
}

// 动态按 showCodeText 重新生成打印 SVG，避免冻结快照导致开关无效
interface RenderedLabelSvg {
  svg: string;
  svgWidthPx: number;
  svgHeightPx: number;
  barWidthPx: number;
}

const renderedSvgResult = computed<{ map: Map<string, RenderedLabelSvg>; failedNames: string[] }>(() => {
  const map = new Map<string, RenderedLabelSvg>();
  const failedNames: string[] = [];
  for (const entry of itemEntries.value) {
    const item = entry.item;
    if (map.has(item.id)) continue;

    const barWidth = item.barWidthPx ?? 2;
    const barHeight = item.barHeightPx ?? 88;
    try {
      const built = renderBarcodeSvg(
        item.value,
        item.format as ResolvedBarcodeFormat,
        {
          barWidth,
          barHeight,
          lineColor: item.lineColor ?? "#111827",
          backgroundColor: item.backgroundColor ?? "#ffffff",
          showText: config.showCodeText,
        }
      );
      map.set(item.id, {
        svg: built.svg,
        svgWidthPx: built.svgWidthPx,
        svgHeightPx: built.svgHeightPx,
        barWidthPx: barWidth,
      });
    } catch {
      failedNames.push(item.name);
      map.set(item.id, {
        svg: item.svg,
        svgWidthPx: item.svgWidthPx ?? 240,
        svgHeightPx: item.svgHeightPx ?? 100,
        barWidthPx: barWidth,
      });
    }
  }
  return { map, failedNames };
});

const renderedSvgMap = computed<Map<string, RenderedLabelSvg>>(() => renderedSvgResult.value.map);
const rerenderFailedNames = computed<string[]>(() => renderedSvgResult.value.failedNames);

function getLabelSvg(item: BarcodeExportItem): string {
  return renderedSvgMap.value.get(item.id)?.svg ?? item.svg;
}

const layoutValidation = computed(() => validateSheetLayout(config));

const scannabilityIssues = computed(() => {
  const checkTargets = itemEntries.value
    .filter((entry) => entry.quantity > 0)
    .map((entry) => {
      const rendered = renderedSvgMap.value.get(entry.item.id);
      return {
        id: entry.item.id,
        name: entry.item.name,
        value: entry.item.value,
        svgWidthPx: rendered?.svgWidthPx ?? entry.item.svgWidthPx ?? 240,
        svgHeightPx: rendered?.svgHeightPx ?? entry.item.svgHeightPx ?? 100,
        barWidthPx: rendered?.barWidthPx ?? entry.item.barWidthPx ?? 2,
      };
    });
  return checkLabelScannability(checkTargets, config);
});

const criticalScannabilityIssues = computed(() =>
  scannabilityIssues.value.filter((i) => i.severity === "critical")
);

const cautionScannabilityIssues = computed(() =>
  scannabilityIssues.value.filter((i) => i.severity === "caution")
);

watch(criticalScannabilityIssues, () => {
  confirmCriticalScannability.value = false;
});

const totalLabelsCount = computed<number>(() => {
  return itemEntries.value.reduce((acc, entry) => acc + clampQuantity(entry.quantity), 0);
});

const isOverPrintLimit = computed<boolean>(() => totalLabelsCount.value > MAX_PRINT_LABELS);

const flattenedLabels = computed(() => {
  if (isOverPrintLimit.value) return [];
  return flattenPrintItems(itemEntries.value);
});

const safeCols = computed<number>(() =>
  Math.min(PRINT_LIMITS.cols.max, Math.max(PRINT_LIMITS.cols.min, Math.floor(config.cols || PRINT_LIMITS.cols.fallback)))
);
const safeRows = computed<number>(() =>
  Math.min(PRINT_LIMITS.rows.max, Math.max(PRINT_LIMITS.rows.min, Math.floor(config.rows || PRINT_LIMITS.rows.fallback)))
);

const itemsPerPage = computed<number>(() => {
  if (config.category === "roll") return 1;
  return Math.max(1, safeCols.value * safeRows.value);
});

const pages = computed(() => {
  return paginatePrintItems(flattenedLabels.value, itemsPerPage.value);
});

const totalPages = computed<number>(() => {
  if (totalLabelsCount.value === 0) return 1;
  return Math.max(1, Math.ceil(totalLabelsCount.value / itemsPerPage.value));
});

const currentPageItems = computed(() => {
  const pageIndex = Math.min(Math.max(0, previewPage.value - 1), pages.value.length - 1);
  return pages.value[pageIndex] || [];
});

watch(totalPages, (maxPage) => {
  if (previewPage.value > maxPage) {
    previewPage.value = maxPage;
  }
});

function prevPage(): void {
  if (previewPage.value > 1) previewPage.value -= 1;
}

function nextPage(): void {
  if (previewPage.value < totalPages.value) previewPage.value += 1;
}

const PRINT_STYLE_ID = "dynamic-barcode-print-style";

function handleAfterPrint(): void {
  syncDynamicPrintStyle();
}

function removeDynamicPrintStyle(): void {
  const existing = document.getElementById(PRINT_STYLE_ID);
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
  window.removeEventListener("afterprint", handleAfterPrint);
}

onBeforeUnmount(() => {
  removeDynamicPrintStyle();
});

const canExecutePrint = computed<boolean>(() =>
  evaluatePrintGate({
    isOpen: props.isOpen,
    totalLabelsCount: totalLabelsCount.value,
    layoutValid: layoutValidation.value.valid,
    isOverPrintLimit: isOverPrintLimit.value,
    criticalIssuesCount: criticalScannabilityIssues.value.length,
    confirmCriticalScannability: confirmCriticalScannability.value,
  })
);

function syncDynamicPrintStyle(): void {
  if (!canExecutePrint.value) {
    removeDynamicPrintStyle();
    return;
  }
  let styleEl = document.getElementById(PRINT_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = PRINT_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = generatePrintStyle(config);
}

watch(
  [() => props.isOpen, canExecutePrint, config],
  () => {
    syncDynamicPrintStyle();
  },
  { deep: true, immediate: true }
);

async function handlePrint(): Promise<void> {
  if (!canExecutePrint.value) return;

  syncDynamicPrintStyle();
  window.removeEventListener("afterprint", handleAfterPrint);
  window.addEventListener("afterprint", handleAfterPrint, { once: true });

  await nextTick();
  window.print();
}
</script>

<template>
  <div v-if="isOpen" class="print-modal-overlay" @click.self="emit('close')">
    <div class="print-modal-card">
      <!-- 头部 -->
      <header class="print-modal-header">
        <div class="header-title-block">
          <p class="eyebrow">BARCODE BATCH PRINTING ENGINE</p>
          <h2>批量打印与标签排版</h2>
        </div>
        <div class="header-right-actions">
          <span class="auto-save-indicator" title="所有排版及纸张尺寸修改均自动即时保存">
            <i class="auto-save-dot"></i> {{ saveFeedbackText || "设置已自动保存" }}
          </span>
          <span class="paper-stat-badge">
            共 <b>{{ totalLabelsCount }}</b> 张标签 · 折合 <b>{{ totalPages }}</b> 页纸张
          </span>
          <button class="modal-close-btn" @click="emit('close')">×</button>
        </div>
      </header>

      <!-- 主体三栏布局 -->
      <div class="print-modal-body">
        <!-- 左侧：规格与排版设置 -->
        <aside class="print-sidebar">
          <!-- 范围选择 -->
          <div class="config-group">
            <div class="group-header-with-action">
              <label class="group-title">打印范围</label>
              <button type="button" class="btn-micro" title="重置为初始默认打印参数" @click="resetToDefault">
                重置默认
              </button>
            </div>
            <div class="pill-segmented">
              <button
                type="button"
                :class="{ active: printScope === 'all' }"
                @click="handleScopeChange('all')"
              >
                全部条码 ({{ items.length }})
              </button>
              <button
                type="button"
                :class="{ active: printScope === 'selected', disabled: selectedIds.size === 0 }"
                :disabled="selectedIds.size === 0"
                @click="handleScopeChange('selected')"
              >
                已勾选 ({{ selectedIds.size }})
              </button>
            </div>
          </div>

          <!-- 纸张规格预设 -->
          <div class="config-group">
            <label class="group-title">纸张与排版规格</label>
            <select
              class="preset-select"
              v-model="selectedPresetId"
              @change="applyPreset(selectedPresetId)"
            >
              <optgroup label="热敏卷筒标签纸 (单标连续打印)">
                <option
                  v-for="p in LABEL_PRESETS.filter((x) => x.category === 'roll' && x.id !== 'custom')"
                  :key="p.id"
                  :value="p.id"
                >
                  {{ p.name }}
                </option>
              </optgroup>
              <optgroup label="A4 / A5 平张拼版纸 (多行多列网格)">
                <option
                  v-for="p in LABEL_PRESETS.filter((x) => x.category === 'sheet')"
                  :key="p.id"
                  :value="p.id"
                >
                  {{ p.name }}
                </option>
              </optgroup>
              <optgroup label="自定义">
                <option value="custom">自定义规格 (mm)...</option>
              </optgroup>
            </select>

            <div v-if="selectedPresetId === 'custom'" class="pill-segmented" style="margin-top: 8px;">
              <button type="button" :class="{ active: config.category === 'roll' }" @click="config.category = 'roll'">
                卷筒单标
              </button>
              <button type="button" :class="{ active: config.category === 'sheet' }" @click="config.category = 'sheet'">
                平张拼版
              </button>
            </div>
          </div>

          <!-- 自定义尺寸调节 -->
          <div class="config-group" v-if="selectedPresetId === 'custom' || config.category === 'sheet'">
            <div v-if="config.category === 'sheet'" style="margin-bottom: 10px;">
              <label class="group-title">底纸尺寸</label>
              <select
                class="preset-select"
                :value="config.sheetType"
                @change="handleSheetTypeChange(($event.target as HTMLSelectElement).value as SheetType)"
              >
                <option value="A4">A4 (210 × 297 mm)</option>
                <option value="A5">A5 (148 × 210 mm)</option>
                <option value="custom">自定义底纸 (mm)</option>
              </select>
            </div>

            <div class="dimension-grid">
              <template v-if="config.category === 'sheet' && config.sheetType === 'custom'">
                <label class="dim-field">
                  <span>纸宽(mm)</span>
                  <input v-model.number="config.paperWidthMm" type="number" :min="PRINT_LIMITS.paperWidthMm.min" :max="PRINT_LIMITS.paperWidthMm.max" step="1" />
                </label>
                <label class="dim-field">
                  <span>纸高(mm)</span>
                  <input v-model.number="config.paperHeightMm" type="number" :min="PRINT_LIMITS.paperHeightMm.min" :max="PRINT_LIMITS.paperHeightMm.max" step="1" />
                </label>
              </template>
              <label class="dim-field">
                <span>标签宽(mm)</span>
                <input v-model.number="config.widthMm" type="number" :min="PRINT_LIMITS.widthMm.min" :max="PRINT_LIMITS.widthMm.max" step="0.5" />
              </label>
              <label class="dim-field">
                <span>标签高(mm)</span>
                <input v-model.number="config.heightMm" type="number" :min="PRINT_LIMITS.heightMm.min" :max="PRINT_LIMITS.heightMm.max" step="0.5" />
              </label>
              <template v-if="config.category === 'sheet'">
                <label class="dim-field">
                  <span>拼版列数</span>
                  <input v-model.number="config.cols" type="number" :min="PRINT_LIMITS.cols.min" :max="PRINT_LIMITS.cols.max" step="1" />
                </label>
                <label class="dim-field">
                  <span>拼版行数</span>
                  <input v-model.number="config.rows" type="number" :min="PRINT_LIMITS.rows.min" :max="PRINT_LIMITS.rows.max" step="1" />
                </label>
                <label class="dim-field">
                  <span>水平间隙(mm)</span>
                  <input v-model.number="config.gapHorizontalMm" type="number" :min="PRINT_LIMITS.gapHorizontalMm.min" :max="PRINT_LIMITS.gapHorizontalMm.max" step="0.5" />
                </label>
                <label class="dim-field">
                  <span>垂直间隙(mm)</span>
                  <input v-model.number="config.gapVerticalMm" type="number" :min="PRINT_LIMITS.gapVerticalMm.min" :max="PRINT_LIMITS.gapVerticalMm.max" step="0.5" />
                </label>
                <label class="dim-field">
                  <span>上边距(mm)</span>
                  <input v-model.number="config.pageMarginTopMm" type="number" :min="PRINT_LIMITS.pageMarginTopMm.min" :max="PRINT_LIMITS.pageMarginTopMm.max" step="0.5" />
                </label>
                <label class="dim-field">
                  <span>左边距(mm)</span>
                  <input v-model.number="config.pageMarginLeftMm" type="number" :min="PRINT_LIMITS.pageMarginLeftMm.min" :max="PRINT_LIMITS.pageMarginLeftMm.max" step="0.5" />
                </label>
              </template>
            </div>
          </div>

          <!-- 排版与可扫性校验提示 -->
          <div v-if="!layoutValidation.valid" class="print-alert print-alert-error">
            <strong>排版超出纸张边界</strong>
            <ul>
              <li v-for="(err, idx) in layoutValidation.errors" :key="idx">{{ err }}</li>
            </ul>
          </div>
          <div v-else-if="layoutValidation.warnings.length" class="print-alert print-alert-warn">
            <p v-for="(warn, idx) in layoutValidation.warnings" :key="idx">{{ warn }}</p>
          </div>

          <div v-if="criticalScannabilityIssues.length" class="print-alert print-alert-error">
            <strong>条码过窄警告（存在不可扫风险）</strong>
            <p>以下条码窄条宽度（X尺寸）小于 0.19mm，打印后扫码枪极可能无法识别：</p>
            <ul>
              <li v-for="issue in criticalScannabilityIssues.slice(0, 4)" :key="issue.itemId">
                {{ issue.itemName }}（X尺寸 ≈ {{ issue.xDimMm.toFixed(2) }}mm）
              </li>
              <li v-if="criticalScannabilityIssues.length > 4">另有 {{ criticalScannabilityIssues.length - 4 }} 项同理…</li>
            </ul>
            <label class="compact-switch" style="margin-top: 8px; font-weight: 600;">
              <input type="checkbox" v-model="confirmCriticalScannability" />
              <span>我已知晓扫码风险，仍坚持打印</span>
            </label>
          </div>

          <div v-if="cautionScannabilityIssues.length" class="print-alert print-alert-warn">
            <strong>条码缩印可扫性提示</strong>
            <p>以下条码在当前标签尺寸下窄条宽度偏紧凑（&lt; 0.25mm），建议实测扫码效果：</p>
            <ul>
              <li v-for="issue in cautionScannabilityIssues.slice(0, 4)" :key="issue.itemId">
                {{ issue.itemName }}（X尺寸 ≈ {{ issue.xDimMm.toFixed(2) }}mm）
              </li>
              <li v-if="cautionScannabilityIssues.length > 4">另有 {{ cautionScannabilityIssues.length - 4 }} 项同理…</li>
            </ul>
          </div>

          <div v-if="rerenderFailedNames.length" class="print-alert print-alert-warn">
            <strong>部分条码动态重渲染失败</strong>
            <p>
              以下条码已回退至初始生成快照，“人工可读数字条码”开关可能未对其生效：{{ rerenderFailedNames.slice(0, 3).join("、") }}{{ rerenderFailedNames.length > 3 ? ` 等 ${rerenderFailedNames.length} 项` : "" }}。
            </p>
          </div>

          <div v-if="isOverPrintLimit" class="print-alert print-alert-error">
            <strong>超出单次打印上限</strong>
            <p>当前总标签数为 {{ totalLabelsCount }} 张，超过单次 {{ MAX_PRINT_LABELS }} 张保护上限。请减少份数或分批打印，以防 WebView 内存卡顿。</p>
          </div>

          <!-- 标签内容开关 -->
          <div class="config-group">
            <label class="group-title">标签显示内容</label>
            <div class="switch-list">
              <label class="compact-switch">
                <input type="checkbox" v-model="config.showName" />
                <span>商品名称</span>
              </label>
              <label class="compact-switch">
                <input type="checkbox" v-model="config.showCodeText" />
                <span>人工可读数字条码 <small style="color: #6b7280;">(仅影响打印)</small></span>
              </label>
              <label class="compact-switch">
                <input type="checkbox" v-model="config.showPrice" />
                <span>零售价格 (¥)</span>
              </label>
              <label class="compact-switch">
                <input type="checkbox" v-model="config.showCustomNote" />
                <span>自定义副标题/备注</span>
              </label>
            </div>

            <div v-if="config.showCustomNote" class="custom-note-input">
              <input v-model="config.customNoteText" type="text" maxlength="100" placeholder="例如：合格证、限时特惠、特级" />
            </div>
          </div>

          <!-- 布局细调 -->
          <div class="config-group">
            <label class="group-title">排版细节</label>
            <div class="slider-row">
              <span>条码高度占比 <b>{{ config.barcodeHeightRatio }}%</b></span>
              <input v-model.number="config.barcodeHeightRatio" type="range" min="25" max="75" step="5" />
            </div>
            <div class="slider-row">
              <span>文本对齐方式</span>
              <select v-model="config.textAlign" class="mini-select">
                <option value="center">居中对齐</option>
                <option value="left">左对齐</option>
              </select>
            </div>
            <div class="slider-row">
              <span>边框虚线辅助</span>
              <select v-model="config.borderStyle" class="mini-select">
                <option value="none">无边框 (正常印刷)</option>
                <option value="dashed">浅色虚线 (便于手剪裁切)</option>
                <option value="solid">细实线</option>
              </select>
            </div>
          </div>

          <!-- 商品份数设置清单 -->
          <div class="config-group fill-group">
            <div class="group-header-with-action">
              <label class="group-title">商品打印份数</label>
              <div class="batch-qty-tool">
                <span>统设:</span>
                <input v-model.number="batchQty" type="number" min="1" max="999" class="qty-input-mini" />
                <button type="button" class="btn-micro" @click="applyBatchQty">应用</button>
              </div>
            </div>

            <div class="item-qty-scroll">
              <table class="qty-table">
                <thead>
                  <tr>
                    <th>商品品名</th>
                    <th v-if="config.showPrice" width="60">价格</th>
                    <th width="85">份数</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="entry in itemEntries" :key="entry.item.id">
                    <td class="name-cell" :title="entry.item.name">
                      <b>{{ entry.item.name }}</b>
                      <small>{{ entry.item.value }}</small>
                    </td>
                    <td v-if="config.showPrice">
                      <input
                        v-model="entry.price"
                        type="text"
                        placeholder="¥0.00"
                        class="table-input"
                      />
                    </td>
                    <td>
                      <div class="qty-stepper">
                        <button
                          type="button"
                          @click="entry.quantity = clampQuantity(entry.quantity - 1)"
                        >
                          -
                        </button>
                        <input
                          :value="entry.quantity"
                          type="number"
                          min="0"
                          max="999"
                          @input="entry.quantity = clampQuantity(Number(($event.target as HTMLInputElement).value))"
                        />
                        <button type="button" @click="entry.quantity = clampQuantity(entry.quantity + 1)">+</button>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </aside>

        <!-- 右侧：所见即所得即时打印预览区 -->
        <main class="print-preview-workspace">
          <!-- 预览工具栏 -->
          <div class="preview-toolbar">
            <div class="page-nav">
              <button
                class="btn-nav"
                :disabled="previewPage <= 1"
                @click="prevPage"
                title="上一页"
              >
                ◀
              </button>
              <span class="page-indicator">
                第 <b>{{ previewPage }}</b> / {{ totalPages }} 页
              </span>
              <button
                class="btn-nav"
                :disabled="previewPage >= totalPages"
                @click="nextPage"
                title="下一页"
              >
                ▶
              </button>
            </div>

            <div class="zoom-controls">
              <span>缩放:</span>
              <button
                type="button"
                :class="{ active: previewZoom === 0.75 }"
                @click="previewZoom = 0.75"
              >
                75%
              </button>
              <button
                type="button"
                :class="{ active: previewZoom === 1 }"
                @click="previewZoom = 1"
              >
                100%
              </button>
              <button
                type="button"
                :class="{ active: previewZoom === 1.25 }"
                @click="previewZoom = 1.25"
              >
                125%
              </button>
            </div>
          </div>

          <!-- 模拟纸张画布 -->
          <div class="preview-stage-container">
            <div
              class="virtual-paper"
              :class="config.category === 'roll' ? 'paper-roll' : 'paper-sheet'"
              :style="{
                transform: `scale(${previewZoom})`,
                transformOrigin: 'top center',
                width: config.category === 'roll' ? `${config.widthMm}mm` : `${config.paperWidthMm}mm`,
                minHeight: config.category === 'roll' ? `${config.heightMm}mm` : `${config.paperHeightMm}mm`,
                paddingTop: config.category === 'sheet' ? `${config.pageMarginTopMm}mm` : '0',
                paddingLeft: config.category === 'sheet' ? `${config.pageMarginLeftMm}mm` : '0',
                paddingRight: config.category === 'sheet' ? `${config.pageMarginLeftMm}mm` : '0',
              }"
            >
              <div
                class="virtual-grid"
                :style="{
                  display: 'grid',
                  gridTemplateColumns:
                    config.category === 'roll'
                      ? '1fr'
                      : `repeat(${safeCols}, ${config.widthMm}mm)`,
                  gridAutoRows: `${config.heightMm}mm`,
                  columnGap: `${config.gapHorizontalMm}mm`,
                  rowGap: `${config.gapVerticalMm}mm`,
                }"
              >
                <div
                  v-for="(label, idx) in currentPageItems"
                  :key="idx"
                  class="virtual-label"
                  :class="[`border-${config.borderStyle}`, `align-${config.textAlign}`]"
                  :style="{
                    width: `${config.widthMm}mm`,
                    height: `${config.heightMm}mm`,
                    padding: `${config.paddingMm}mm`,
                  }"
                >
                  <div class="label-header" v-if="config.showName || config.showCustomNote">
                    <span v-if="config.showCustomNote" class="label-badge">{{ config.customNoteText }}</span>
                    <strong v-if="config.showName" class="label-name">{{ label.item.name }}</strong>
                  </div>

                  <div
                    class="label-barcode-box"
                    :style="{ height: `${config.barcodeHeightRatio}%` }"
                    v-html="getLabelSvg(label.item)"
                  ></div>

                  <div class="label-footer" v-if="config.showPrice && label.price">
                    <span class="label-price">{{ label.price.startsWith('¥') ? label.price : `¥${label.price}` }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </main>
      </div>

      <!-- 底部操作栏 -->
      <footer class="print-modal-footer">
        <button class="button button-secondary" @click="emit('close')">关闭</button>
        <button
          class="button button-primary"
          :disabled="!canExecutePrint"
          :title="criticalScannabilityIssues.length > 0 && !confirmCriticalScannability ? '请先在左侧确认过窄条码的扫码风险' : ''"
          @click="handlePrint"
        >
          <span>🖨️</span> 立即调用系统打印 ({{ totalLabelsCount }} 张标签 / {{ totalPages }} 页) →
        </button>
      </footer>
    </div>
  </div>

  <!-- 通过 Teleport 挂载到 body，避免处于 @media print 隐藏的 overlay 内部导致打印空白；仅在通过全部门禁后挂载以防 Ctrl+P 绕过 -->
  <Teleport to="body">
    <div v-if="canExecutePrint" id="print-portal" class="print-portal-dom">
      <div
        v-for="(page, pIdx) in pages"
        :key="pIdx"
        class="print-page"
      >
        <div
          v-for="(label, lIdx) in page"
          :key="lIdx"
          class="print-label-cell"
          :class="[`border-${config.borderStyle}`, `align-${config.textAlign}`]"
          :style="{
            width: `${config.widthMm}mm`,
            height: `${config.heightMm}mm`,
            padding: `${config.paddingMm}mm`,
          }"
        >
          <div class="label-header" v-if="config.showName || config.showCustomNote">
            <span v-if="config.showCustomNote" class="label-badge">{{ config.customNoteText }}</span>
            <strong v-if="config.showName" class="label-name">{{ label.item.name }}</strong>
          </div>

          <div
            class="label-barcode-box"
            :style="{ height: `${config.barcodeHeightRatio}%` }"
            v-html="getLabelSvg(label.item)"
          ></div>

          <div class="label-footer" v-if="config.showPrice && label.price">
            <span class="label-price">{{ label.price.startsWith('¥') ? label.price : `¥${label.price}` }}</span>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
