/**
 * 本地持久化存储键名、版本号与备份导入 Schema 校验工具
 */
import type { BarcodeFormat, TwelveDigitMode } from "./barcode";
import type { ExportFormat, ExportTarget, ImageScale, NamingPattern } from "./exporter";
import { LABEL_PRESETS, PAPER_DIMENSIONS, type PrintOptions, type SheetType } from "./printer";

export const UI_STORAGE_KEY = "goods_barcode_ui_settings_v1";
export const PRINT_CONFIG_STORAGE_KEY = "goods_barcode_print_settings_v1";
export const APP_ID = "goods-barcode-studio";
export const APP_VERSION: string = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.1.1";

export interface UiExportConfigPayload {
  format: ExportFormat;
  scale: ImageScale;
  target: ExportTarget;
  namingPattern: NamingPattern;
  includeCsv: boolean;
  includeJson: boolean;
}

export interface UiSettingsPayload {
  selectedFormat: BarcodeFormat;
  twelveDigitMode: TwelveDigitMode;
  barWidth: number;
  barHeight: number;
  lineColor: string;
  backgroundColor: string;
  showText: boolean;
  productName: string;
  barcodeValue: string;
  exportConfig: UiExportConfigPayload;
}

export interface PrintSettingsPayload {
  config: PrintOptions;
  selectedPresetId: string;
  batchQty: number;
}

export interface ValidatedBackup {
  uiSettings?: UiSettingsPayload;
  printSettings?: PrintSettingsPayload;
}

export const DEFAULT_UI_SETTINGS: UiSettingsPayload = {
  selectedFormat: "auto",
  twelveDigitMode: "ask",
  barWidth: 2,
  barHeight: 88,
  lineColor: "#111827",
  backgroundColor: "#ffffff",
  showText: true,
  productName: "经典咖啡豆 250g",
  barcodeValue: "6921234567890",
  exportConfig: {
    format: "png",
    scale: 2,
    target: "zip",
    namingPattern: "index-name-code",
    includeCsv: true,
    includeJson: false,
  },
};

export const DEFAULT_PRINT_CONFIG: PrintOptions = {
  presetId: "roll-50x30",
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
  paddingMm: 2,
  pageMarginTopMm: 0,
  pageMarginLeftMm: 0,
  showName: true,
  showCodeText: true,
  showPrice: false,
  showCustomNote: false,
  customNoteText: "合格证",
  textAlign: "center",
  barcodeHeightRatio: 50,
  borderStyle: "none",
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const BARCODE_FORMATS = new Set<BarcodeFormat>(["auto", "CODE128", "EAN13", "EAN8", "UPC"]);
const TWELVE_DIGIT_MODES = new Set<TwelveDigitMode>(["ask", "UPC", "EAN13"]);
const EXPORT_FORMATS = new Set<ExportFormat>(["svg", "png", "jpeg", "webp", "both"]);
const EXPORT_TARGETS = new Set<ExportTarget>(["zip", "folder"]);
const NAMING_PATTERNS = new Set<NamingPattern>(["index-name-code", "name-code", "code", "name"]);
const SHEET_TYPES = new Set<SheetType>(["A4", "A5", "custom"]);
const BORDER_STYLES = new Set<PrintOptions["borderStyle"]>(["none", "solid", "dashed"]);
const PRESET_IDS = new Set<string>(LABEL_PRESETS.map((p) => p.id));

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFiniteNumber(value: unknown, fallback: number, min: number, max: number, integer = false): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(max, Math.max(min, value));
  return integer ? Math.round(clamped) : clamped;
}

function readString(value: unknown, fallback: string, maxLen: number): string {
  if (typeof value !== "string") return fallback;
  return value.slice(0, maxLen);
}

function readHexColor(value: unknown, fallback: string): string {
  if (typeof value === "string" && HEX_COLOR_RE.test(value.trim())) {
    return value.trim();
  }
  return fallback;
}

/**
 * 清洗并规范化 UI 设置对象
 */
export function sanitizeUiSettings(raw: unknown): UiSettingsPayload {
  const d = DEFAULT_UI_SETTINGS;
  if (!isPlainObject(raw)) {
    return { ...d, exportConfig: { ...d.exportConfig } };
  }

  const rawExport = isPlainObject(raw.exportConfig) ? raw.exportConfig : {};
  const scaleRaw = rawExport.scale;
  const scale: ImageScale = scaleRaw === 1 || scaleRaw === 2 || scaleRaw === 4 ? scaleRaw : d.exportConfig.scale;

  return {
    selectedFormat:
      typeof raw.selectedFormat === "string" && BARCODE_FORMATS.has(raw.selectedFormat as BarcodeFormat)
        ? (raw.selectedFormat as BarcodeFormat)
        : d.selectedFormat,
    twelveDigitMode:
      typeof raw.twelveDigitMode === "string" && TWELVE_DIGIT_MODES.has(raw.twelveDigitMode as TwelveDigitMode)
        ? (raw.twelveDigitMode as TwelveDigitMode)
        : d.twelveDigitMode,
    barWidth: readFiniteNumber(raw.barWidth, d.barWidth, 1, 4),
    barHeight: readFiniteNumber(raw.barHeight, d.barHeight, 50, 160),
    lineColor: readHexColor(raw.lineColor, d.lineColor),
    backgroundColor: readHexColor(raw.backgroundColor, d.backgroundColor),
    showText: typeof raw.showText === "boolean" ? raw.showText : d.showText,
    productName: readString(raw.productName, d.productName, 100),
    barcodeValue: readString(raw.barcodeValue, d.barcodeValue, 120),
    exportConfig: {
      format:
        typeof rawExport.format === "string" && EXPORT_FORMATS.has(rawExport.format as ExportFormat)
          ? (rawExport.format as ExportFormat)
          : d.exportConfig.format,
      scale,
      target:
        typeof rawExport.target === "string" && EXPORT_TARGETS.has(rawExport.target as ExportTarget)
          ? (rawExport.target as ExportTarget)
          : d.exportConfig.target,
      namingPattern:
        typeof rawExport.namingPattern === "string" && NAMING_PATTERNS.has(rawExport.namingPattern as NamingPattern)
          ? (rawExport.namingPattern as NamingPattern)
          : d.exportConfig.namingPattern,
      includeCsv: typeof rawExport.includeCsv === "boolean" ? rawExport.includeCsv : d.exportConfig.includeCsv,
      includeJson: typeof rawExport.includeJson === "boolean" ? rawExport.includeJson : d.exportConfig.includeJson,
    },
  };
}

/**
 * 清洗并规范化打印排版设置（兼容旧版 gapMm 字段迁移）
 */
export function sanitizePrintSettings(raw: unknown): PrintSettingsPayload {
  const d = DEFAULT_PRINT_CONFIG;
  if (!isPlainObject(raw)) {
    return {
      config: { ...d },
      selectedPresetId: d.presetId,
      batchQty: 1,
    };
  }

  const rawCfg = isPlainObject(raw.config) ? raw.config : {};
  const presetId =
    typeof raw.selectedPresetId === "string" && PRESET_IDS.has(raw.selectedPresetId)
      ? raw.selectedPresetId
      : typeof rawCfg.presetId === "string" && PRESET_IDS.has(rawCfg.presetId)
        ? rawCfg.presetId
        : d.presetId;

  const preset = LABEL_PRESETS.find((p) => p.id === presetId);
  const category: "roll" | "sheet" =
    rawCfg.category === "roll" || rawCfg.category === "sheet" ? rawCfg.category : (preset?.category ?? d.category);

  const sheetType: SheetType =
    typeof rawCfg.sheetType === "string" && SHEET_TYPES.has(rawCfg.sheetType as SheetType)
      ? (rawCfg.sheetType as SheetType)
      : (preset?.sheetType ?? d.sheetType);

  const paperBase =
    sheetType === "A5" ? PAPER_DIMENSIONS.A5 : PAPER_DIMENSIONS.A4;

  const paperWidthMm =
    sheetType === "custom"
      ? readFiniteNumber(rawCfg.paperWidthMm, paperBase.widthMm, 50, 600)
      : paperBase.widthMm;
  const paperHeightMm =
    sheetType === "custom"
      ? readFiniteNumber(rawCfg.paperHeightMm, paperBase.heightMm, 50, 600)
      : paperBase.heightMm;

  // 兼容旧版本单一 gapMm 字段
  const legacyGap = typeof rawCfg.gapMm === "number" && Number.isFinite(rawCfg.gapMm) ? rawCfg.gapMm : undefined;
  const gapHorizontalMm = readFiniteNumber(
    rawCfg.gapHorizontalMm ?? legacyGap,
    preset?.gapHorizontalMm ?? d.gapHorizontalMm,
    0,
    50
  );
  const gapVerticalMm = readFiniteNumber(
    rawCfg.gapVerticalMm ?? legacyGap,
    preset?.gapVerticalMm ?? d.gapVerticalMm,
    0,
    50
  );

  const config: PrintOptions = {
    presetId,
    category,
    sheetType,
    paperWidthMm,
    paperHeightMm,
    widthMm: readFiniteNumber(rawCfg.widthMm, preset?.widthMm ?? d.widthMm, 5, 500),
    heightMm: readFiniteNumber(rawCfg.heightMm, preset?.heightMm ?? d.heightMm, 5, 500),
    cols: readFiniteNumber(rawCfg.cols, preset?.cols ?? d.cols, 1, 20, true),
    rows: readFiniteNumber(rawCfg.rows, preset?.rows ?? d.rows, 1, 30, true),
    gapHorizontalMm,
    gapVerticalMm,
    paddingMm: readFiniteNumber(rawCfg.paddingMm, preset?.labelPaddingMm ?? d.paddingMm, 0, 30),
    pageMarginTopMm: readFiniteNumber(rawCfg.pageMarginTopMm, preset?.pageMarginTopMm ?? d.pageMarginTopMm, 0, 100),
    pageMarginLeftMm: readFiniteNumber(rawCfg.pageMarginLeftMm, preset?.pageMarginLeftMm ?? d.pageMarginLeftMm, 0, 100),
    showName: typeof rawCfg.showName === "boolean" ? rawCfg.showName : d.showName,
    showCodeText: typeof rawCfg.showCodeText === "boolean" ? rawCfg.showCodeText : d.showCodeText,
    showPrice: typeof rawCfg.showPrice === "boolean" ? rawCfg.showPrice : d.showPrice,
    showCustomNote: typeof rawCfg.showCustomNote === "boolean" ? rawCfg.showCustomNote : d.showCustomNote,
    customNoteText: readString(rawCfg.customNoteText, d.customNoteText, 100),
    textAlign: rawCfg.textAlign === "left" || rawCfg.textAlign === "center" ? rawCfg.textAlign : d.textAlign,
    barcodeHeightRatio: readFiniteNumber(rawCfg.barcodeHeightRatio, d.barcodeHeightRatio, 25, 75),
    borderStyle:
      typeof rawCfg.borderStyle === "string" && BORDER_STYLES.has(rawCfg.borderStyle as PrintOptions["borderStyle"])
        ? (rawCfg.borderStyle as PrintOptions["borderStyle"])
        : d.borderStyle,
  };

  return {
    config,
    selectedPresetId: presetId,
    batchQty: readFiniteNumber(raw.batchQty, 1, 1, 999, true),
  };
}

/**
 * 严格校验导入的配置备份 JSON，防止非本应用 JSON 或字段注入污染本地状态
 */
export function parseAndValidateBackup(jsonText: string): ValidatedBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("文件内容不是有效的 JSON 格式。");
  }

  if (!isPlainObject(parsed)) {
    throw new Error("备份文件根结构必须为 JSON 对象。");
  }

  if (parsed.app !== APP_ID) {
    throw new Error(`备份文件标识不匹配（期望 "${APP_ID}"）。`);
  }

  if (typeof parsed.version !== "string" || !/^\d+\.\d+\.\d+$/.test(parsed.version)) {
    throw new Error("备份文件缺少有效的版本号字段。");
  }

  const hasUi = isPlainObject(parsed.uiSettings);
  const hasPrint = isPlainObject(parsed.printSettings);
  if (!hasUi && !hasPrint) {
    throw new Error("备份文件中未包含有效的界面设置或打印设置。");
  }

  const result: ValidatedBackup = {};
  if (hasUi) {
    result.uiSettings = sanitizeUiSettings(parsed.uiSettings);
  }
  if (hasPrint) {
    result.printSettings = sanitizePrintSettings(parsed.printSettings);
  }

  return result;
}
