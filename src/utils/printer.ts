/**
 * 条码批量打印与标签排版工具
 */
import type { BarcodeExportItem } from "./exporter";

export type SheetType = "A4" | "A5" | "custom";

export const PAPER_DIMENSIONS: Record<"A4" | "A5", { widthMm: number; heightMm: number }> = {
  A4: { widthMm: 210, heightMm: 297 },
  A5: { widthMm: 148, heightMm: 210 },
};

export const MAX_PRINT_LABELS = 2000;

export interface LabelPreset {
  id: string;
  name: string;
  category: "roll" | "sheet"; // roll: 卷筒单标连续纸; sheet: A4/A5/平张拼版纸
  widthMm: number;            // 标签宽 (mm)
  heightMm: number;           // 标签高 (mm)
  sheetType?: SheetType;
  paperWidthMm?: number;
  paperHeightMm?: number;
  rows?: number;              // 拼版行数 (仅 sheet)
  cols?: number;              // 拼版列数 (仅 sheet)
  pageMarginTopMm?: number;   // 页面上边距
  pageMarginLeftMm?: number;  // 页面左边距
  gapHorizontalMm?: number;   // 标签水平间隙
  gapVerticalMm?: number;     // 标签垂直间隙
  labelPaddingMm?: number;    // 标签内边距
}

export interface PrintItemConfig {
  item: BarcodeExportItem;
  quantity: number;
  price?: string;
}

export interface PrintOptions {
  presetId: string;
  category: "roll" | "sheet";
  sheetType: SheetType;
  paperWidthMm: number;
  paperHeightMm: number;
  widthMm: number;
  heightMm: number;
  cols: number;
  rows: number;
  gapHorizontalMm: number;
  gapVerticalMm: number;
  paddingMm: number;
  pageMarginTopMm: number;
  pageMarginLeftMm: number;

  // 标签视觉与内容开关
  showName: boolean;
  showCodeText: boolean;
  showPrice: boolean;
  showCustomNote: boolean;
  customNoteText: string;
  textAlign: "center" | "left";
  barcodeHeightRatio: number; // 25 - 75 %
  borderStyle: "none" | "solid" | "dashed";
}

export interface SheetLayoutValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  requiredWidthMm: number;
  requiredHeightMm: number;
}

export interface ScannabilityIssue {
  itemId: string;
  itemName: string;
  value: string;
  xDimMm: number;
  severity: "critical" | "caution";
}

/**
 * 常用标准标签规格预设
 */
export const LABEL_PRESETS: LabelPreset[] = [
  // 卷筒热敏标签纸
  { id: "roll-40x30", name: "40 × 30 mm (常用热敏小标)", category: "roll", widthMm: 40, heightMm: 30, labelPaddingMm: 1.5 },
  { id: "roll-50x30", name: "50 × 30 mm (商品/服装通用标)", category: "roll", widthMm: 50, heightMm: 30, labelPaddingMm: 2 },
  { id: "roll-60x40", name: "60 × 40 mm (商超零售/食品标)", category: "roll", widthMm: 60, heightMm: 40, labelPaddingMm: 2 },
  { id: "roll-70x50", name: "70 × 50 mm (仓储货位/箱唛标)", category: "roll", widthMm: 70, heightMm: 50, labelPaddingMm: 2.5 },
  { id: "roll-80x50", name: "80 × 50 mm (大件商品/外箱标)", category: "roll", widthMm: 80, heightMm: 50, labelPaddingMm: 3 },
  { id: "roll-100x150", name: "100 × 150 mm (物流/快递面单)", category: "roll", widthMm: 100, heightMm: 150, labelPaddingMm: 4 },

  // A4 / A5 不干胶拼版纸
  {
    id: "a4-24-3x8",
    name: "A4 - 24联 (3列 × 8行 · 70×37mm)",
    category: "sheet",
    sheetType: "A4",
    paperWidthMm: 210,
    paperHeightMm: 297,
    widthMm: 70,
    heightMm: 37,
    cols: 3,
    rows: 8,
    pageMarginTopMm: 0.5,
    pageMarginLeftMm: 0,
    gapHorizontalMm: 0,
    gapVerticalMm: 0,
    labelPaddingMm: 2,
  },
  {
    id: "a4-21-3x7",
    name: "A4 - 21联 (3列 × 7行 · 63.5×38.1mm)",
    category: "sheet",
    sheetType: "A4",
    paperWidthMm: 210,
    paperHeightMm: 297,
    widthMm: 63.5,
    heightMm: 38.1,
    cols: 3,
    rows: 7,
    pageMarginTopMm: 15.1,
    pageMarginLeftMm: 7.2,
    gapHorizontalMm: 2.5,
    gapVerticalMm: 0,
    labelPaddingMm: 2,
  },
  {
    id: "a4-18-3x6",
    name: "A4 - 18联 (3列 × 6行 · 70×49.5mm)",
    category: "sheet",
    sheetType: "A4",
    paperWidthMm: 210,
    paperHeightMm: 297,
    widthMm: 70,
    heightMm: 49.5,
    cols: 3,
    rows: 6,
    pageMarginTopMm: 0,
    pageMarginLeftMm: 0,
    gapHorizontalMm: 0,
    gapVerticalMm: 0,
    labelPaddingMm: 2.5,
  },
  {
    id: "a4-12-2x6",
    name: "A4 - 12联 (2列 × 6行 · 105×48mm)",
    category: "sheet",
    sheetType: "A4",
    paperWidthMm: 210,
    paperHeightMm: 297,
    widthMm: 105,
    heightMm: 48,
    cols: 2,
    rows: 6,
    pageMarginTopMm: 4.5,
    pageMarginLeftMm: 0,
    gapHorizontalMm: 0,
    gapVerticalMm: 0,
    labelPaddingMm: 3,
  },
  {
    id: "a5-8-2x4",
    name: "A5 - 8联 (2列 × 4行 · 65×45mm)",
    category: "sheet",
    sheetType: "A5",
    paperWidthMm: 148,
    paperHeightMm: 210,
    widthMm: 65,
    heightMm: 45,
    cols: 2,
    rows: 4,
    pageMarginTopMm: 9,
    pageMarginLeftMm: 6,
    gapHorizontalMm: 6,
    gapVerticalMm: 4,
    labelPaddingMm: 2,
  },
  {
    id: "custom",
    name: "自定义规格...",
    category: "roll",
    sheetType: "A4",
    paperWidthMm: 210,
    paperHeightMm: 297,
    widthMm: 50,
    heightMm: 30,
    cols: 1,
    rows: 1,
    gapHorizontalMm: 0,
    gapVerticalMm: 0,
    labelPaddingMm: 2,
  },
];

function clampFinite(value: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * 校验打印排版规格是否超出纸张物理边界
 */
export function validateSheetLayout(opts: PrintOptions): SheetLayoutValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Number.isFinite(opts.widthMm) || opts.widthMm <= 0) {
    errors.push("标签宽度必须大于 0 mm。");
  }
  if (!Number.isFinite(opts.heightMm) || opts.heightMm <= 0) {
    errors.push("标签高度必须大于 0 mm。");
  }
  if (!Number.isFinite(opts.paddingMm) || opts.paddingMm < 0) {
    errors.push("标签内边距不能为负数。");
  } else if (opts.paddingMm * 2 >= opts.widthMm || opts.paddingMm * 2 >= opts.heightMm) {
    errors.push("标签内边距过大，已超出标签自身宽高。");
  }

  if (opts.category === "roll") {
    return {
      valid: errors.length === 0,
      errors,
      warnings,
      requiredWidthMm: opts.widthMm,
      requiredHeightMm: opts.heightMm,
    };
  }

  const cols = Math.floor(opts.cols);
  const rows = Math.floor(opts.rows);
  if (!Number.isFinite(opts.cols) || cols < 1 || cols !== opts.cols) {
    errors.push("拼版列数必须为大于等于 1 的整数。");
  }
  if (!Number.isFinite(opts.rows) || rows < 1 || rows !== opts.rows) {
    errors.push("拼版行数必须为大于等于 1 的整数。");
  }
  if (!Number.isFinite(opts.paperWidthMm) || opts.paperWidthMm <= 0 || !Number.isFinite(opts.paperHeightMm) || opts.paperHeightMm <= 0) {
    errors.push("纸张宽度和高度必须大于 0 mm。");
  }

  const safeCols = Math.max(1, cols || 1);
  const safeRows = Math.max(1, rows || 1);
  const gapH = Math.max(0, opts.gapHorizontalMm || 0);
  const gapV = Math.max(0, opts.gapVerticalMm || 0);
  const marginL = Math.max(0, opts.pageMarginLeftMm || 0);
  const marginT = Math.max(0, opts.pageMarginTopMm || 0);

  const requiredWidthMm = marginL * 2 + safeCols * opts.widthMm + Math.max(0, safeCols - 1) * gapH;
  const requiredHeightMm = marginT * 2 + safeRows * opts.heightMm + Math.max(0, safeRows - 1) * gapV;

  const tolerance = 0.25;
  if (requiredWidthMm > opts.paperWidthMm + tolerance) {
    errors.push(
      `横向总宽度 ${requiredWidthMm.toFixed(1)}mm 超出纸张宽度 ${opts.paperWidthMm}mm，最右列会被裁切。请减小标签宽度、列数、水平间隙或左边距。`
    );
  }
  if (requiredHeightMm > opts.paperHeightMm + tolerance) {
    errors.push(
      `纵向总高度 ${requiredHeightMm.toFixed(1)}mm 超出纸张高度 ${opts.paperHeightMm}mm，最下行会被裁切。请减小标签高度、行数、垂直间隙或上边距。`
    );
  }

  if (errors.length === 0 && (marginL < 3 || marginT < 3)) {
    warnings.push(
      "当前页边距小于 3mm：部分桌面激光/喷墨打印机存在硬件不可打印边距，可能裁切外缘；使用预切满版不干胶时请在打印弹窗选“无边距”或“实际大小(100%)”。"
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    requiredWidthMm,
    requiredHeightMm,
  };
}

/**
 * 按照商品配置的打印份数展开为扁平的打印单元列表
 */
export function flattenPrintItems(
  items: PrintItemConfig[]
): Array<{ item: BarcodeExportItem; price?: string; printIndex: number }> {
  const result: Array<{ item: BarcodeExportItem; price?: string; printIndex: number }> = [];
  let index = 1;

  for (const entry of items) {
    const count = Math.min(999, Math.max(0, Math.floor(entry.quantity || 0)));
    for (let i = 0; i < count; i++) {
      result.push({
        item: entry.item,
        price: entry.price,
        printIndex: index++,
      });
    }
  }

  return result;
}

/**
 * 将扁平列表按照每页容量分组为页面列表
 */
export function paginatePrintItems<T>(items: T[], itemsPerPage: number): T[][] {
  if (items.length === 0) return [];
  const perPage = Math.floor(itemsPerPage);
  if (!Number.isFinite(perPage) || perPage <= 0) return [];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += perPage) {
    pages.push(items.slice(i, i + perPage));
  }
  return pages;
}

/**
 * 评估标签缩印后的条码可扫性（最小窄条宽度 X-dimension）
 */
export function checkLabelScannability(
  items: Array<{
    id: string;
    name: string;
    value: string;
    svgWidthPx: number;
    svgHeightPx: number;
    barWidthPx: number;
  }>,
  opts: PrintOptions
): ScannabilityIssue[] {
  const availW = Math.max(1, opts.widthMm - opts.paddingMm * 2);
  const headerFooterReserve = (opts.showName || opts.showCustomNote ? 0.15 : 0) + (opts.showPrice ? 0.12 : 0);
  const effectiveRatio = Math.min(opts.barcodeHeightRatio / 100, 1 - headerFooterReserve);
  const availH = Math.max(1, (opts.heightMm - opts.paddingMm * 2) * effectiveRatio);

  const seen = new Set<string>();
  const issues: ScannabilityIssue[] = [];

  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);

    if (item.svgWidthPx <= 0 || item.svgHeightPx <= 0 || item.barWidthPx <= 0) continue;
    const aspect = item.svgWidthPx / item.svgHeightPx;
    const renderedWidthMm = Math.min(availW, availH * aspect);
    const xDimMm = renderedWidthMm * (item.barWidthPx / item.svgWidthPx);

    if (xDimMm < 0.19) {
      issues.push({
        itemId: item.id,
        itemName: item.name,
        value: item.value,
        xDimMm,
        severity: "critical",
      });
    } else if (xDimMm < 0.25) {
      issues.push({
        itemId: item.id,
        itemName: item.name,
        value: item.value,
        xDimMm,
        severity: "caution",
      });
    }
  }

  return issues;
}

/**
 * 动态生成针对系统打印的 CSS 规则（全部数值经过有限值与范围约束）
 */
export function generatePrintStyle(opts: PrintOptions): string {
  const widthMm = clampFinite(opts.widthMm, 50, 5, 500);
  const heightMm = clampFinite(opts.heightMm, 30, 5, 500);

  if (opts.category === "roll") {
    return `
      @page {
        size: ${widthMm}mm ${heightMm}mm;
        margin: 0;
      }
      body {
        margin: 0;
        padding: 0;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .print-page {
        width: ${widthMm}mm;
        height: ${heightMm}mm;
        page-break-after: always;
        break-after: page;
        page-break-inside: avoid;
        break-inside: avoid;
        box-sizing: border-box;
        overflow: hidden;
      }
      .print-page:last-child {
        page-break-after: auto !important;
        break-after: auto !important;
      }
    `;
  }

  const paperWidthMm = clampFinite(opts.paperWidthMm, 210, 50, 600);
  const paperHeightMm = clampFinite(opts.paperHeightMm, 297, 50, 600);
  const marginTopMm = clampFinite(opts.pageMarginTopMm, 0, 0, 100);
  const marginLeftMm = clampFinite(opts.pageMarginLeftMm, 0, 0, 100);
  const cols = Math.floor(clampFinite(opts.cols, 1, 1, 20));
  const rows = Math.floor(clampFinite(opts.rows, 1, 1, 30));
  const gapHorizontalMm = clampFinite(opts.gapHorizontalMm, 0, 0, 50);
  const gapVerticalMm = clampFinite(opts.gapVerticalMm, 0, 0, 50);

  return `
    @page {
      size: ${paperWidthMm}mm ${paperHeightMm}mm;
      margin: ${marginTopMm}mm ${marginLeftMm}mm;
    }
    body {
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .print-page {
      width: calc(${paperWidthMm}mm - ${marginLeftMm * 2}mm);
      height: calc(${paperHeightMm}mm - ${marginTopMm * 2}mm);
      page-break-after: always;
      break-after: page;
      page-break-inside: avoid;
      break-inside: avoid;
      box-sizing: border-box;
      overflow: hidden;
      display: grid;
      grid-template-columns: repeat(${cols}, ${widthMm}mm);
      grid-template-rows: repeat(${rows}, ${heightMm}mm);
      column-gap: ${gapHorizontalMm}mm;
      row-gap: ${gapVerticalMm}mm;
    }
    .print-page:last-child {
      page-break-after: auto !important;
      break-after: auto !important;
    }
  `;
}
