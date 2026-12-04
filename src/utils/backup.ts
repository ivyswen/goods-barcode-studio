/**
 * 本地持久化存储键名、版本号与备份导入 Schema 校验工具
 */
import type { BarcodeFormat, TwelveDigitMode } from "./barcode";
import type { ExportFormat, ExportTarget, ImageScale, NamingPattern } from "./exporter";
import { LABEL_PRESETS, PAPER_DIMENSIONS, PRINT_LIMITS, type PrintOptions, type SheetType } from "./printer";

export const UI_STORAGE_KEY = "goods_barcode_ui_settings_v1";
export const PRINT_CONFIG_STORAGE_KEY = "goods_barcode_print_settings_v1";
export const APP_ID = "goods-barcode-studio";
export const APP_VERSION: string = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.0.0-dev";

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
  autoCheckUpdate: boolean;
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
  adjustedCount: number;
  adjustedFields: string[];
}

export const DEFAULT_UI_SETTINGS: UiSettingsPayload = {
  selectedFormat: "auto",
  twelveDigitMode: "ask",
  barWidth: 2,
  barHeight: 88,
  lineColor: "#111827",
  backgroundColor: "#ffffff",
  showText: true,
  autoCheckUpdate: true,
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

function readFiniteNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  integer = false,
  fieldKey?: string,
  adjusted?: string[]
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    if (value !== undefined && fieldKey && adjusted) adjusted.push(fieldKey);
    return fallback;
  }
  const clamped = Math.min(max, Math.max(min, value));
  const finalVal = integer ? Math.round(clamped) : clamped;
  if (finalVal !== value && fieldKey && adjusted) {
    adjusted.push(fieldKey);
  }
  return finalVal;
}

function readString(
  value: unknown,
  fallback: string,
  maxLen: number,
  fieldKey?: string,
  adjusted?: string[]
): string {
  if (typeof value !== "string") {
    if (value !== undefined && fieldKey && adjusted) adjusted.push(fieldKey);
    return fallback;
  }
  if (value.length > maxLen && fieldKey && adjusted) {
    adjusted.push(fieldKey);
  }
  return value.slice(0, maxLen);
}

function readHexColor(value: unknown, fallback: string, fieldKey?: string, adjusted?: string[]): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (HEX_COLOR_RE.test(trimmed)) {
      if (trimmed !== value && fieldKey && adjusted) adjusted.push(fieldKey);
      return trimmed;
    }
  }
  if (value !== undefined && fieldKey && adjusted) adjusted.push(fieldKey);
  return fallback;
}

function readBoolean(value: unknown, fallback: boolean, fieldKey?: string, adjusted?: string[]): boolean {
  if (typeof value === "boolean") return value;
  if (value !== undefined && fieldKey && adjusted) adjusted.push(fieldKey);
  return fallback;
}

function readEnumValue<T extends string>(
  value: unknown,
  allowed: Set<T>,
  fallback: T,
  fieldKey?: string,
  adjusted?: string[]
): T {
  if (typeof value === "string" && allowed.has(value as T)) {
    return value as T;
  }
  if (value !== undefined && fieldKey && adjusted) adjusted.push(fieldKey);
  return fallback;
}

/**
 * 清洗并规范化 UI 设置对象（附带修正字段统计）
 */
export function sanitizeUiSettingsWithStats(raw: unknown): { value: UiSettingsPayload; adjustedFields: string[] } {
  const d = DEFAULT_UI_SETTINGS;
  const adjusted: string[] = [];
  if (!isPlainObject(raw)) {
    if (raw !== undefined) adjusted.push("uiSettings");
    return { value: { ...d, exportConfig: { ...d.exportConfig } }, adjustedFields: adjusted };
  }

  const rawExport = isPlainObject(raw.exportConfig) ? raw.exportConfig : {};
  if (raw.exportConfig !== undefined && !isPlainObject(raw.exportConfig)) {
    adjusted.push("uiSettings.exportConfig");
  }
  const scaleRaw = rawExport.scale;
  let scale: ImageScale = d.exportConfig.scale;
  if (scaleRaw === 1 || scaleRaw === 2 || scaleRaw === 4) {
    scale = scaleRaw;
  } else if (scaleRaw !== undefined) {
    adjusted.push("uiSettings.exportConfig.scale");
  }

  const value: UiSettingsPayload = {
    selectedFormat: readEnumValue(raw.selectedFormat, BARCODE_FORMATS, d.selectedFormat, "uiSettings.selectedFormat", adjusted),
    twelveDigitMode: readEnumValue(raw.twelveDigitMode, TWELVE_DIGIT_MODES, d.twelveDigitMode, "uiSettings.twelveDigitMode", adjusted),
    barWidth: readFiniteNumber(raw.barWidth, d.barWidth, 1, 4, false, "uiSettings.barWidth", adjusted),
    barHeight: readFiniteNumber(raw.barHeight, d.barHeight, 50, 160, false, "uiSettings.barHeight", adjusted),
    lineColor: readHexColor(raw.lineColor, d.lineColor, "uiSettings.lineColor", adjusted),
    backgroundColor: readHexColor(raw.backgroundColor, d.backgroundColor, "uiSettings.backgroundColor", adjusted),
    showText: readBoolean(raw.showText, d.showText, "uiSettings.showText", adjusted),
    autoCheckUpdate: readBoolean(raw.autoCheckUpdate, d.autoCheckUpdate, "uiSettings.autoCheckUpdate", adjusted),
    productName: readString(raw.productName, d.productName, 100, "uiSettings.productName", adjusted),
    barcodeValue: readString(raw.barcodeValue, d.barcodeValue, 120, "uiSettings.barcodeValue", adjusted),
    exportConfig: {
      format: readEnumValue(rawExport.format, EXPORT_FORMATS, d.exportConfig.format, "uiSettings.exportConfig.format", adjusted),
      scale,
      target: readEnumValue(rawExport.target, EXPORT_TARGETS, d.exportConfig.target, "uiSettings.exportConfig.target", adjusted),
      namingPattern: readEnumValue(rawExport.namingPattern, NAMING_PATTERNS, d.exportConfig.namingPattern, "uiSettings.exportConfig.namingPattern", adjusted),
      includeCsv: readBoolean(rawExport.includeCsv, d.exportConfig.includeCsv, "uiSettings.exportConfig.includeCsv", adjusted),
      includeJson: readBoolean(rawExport.includeJson, d.exportConfig.includeJson, "uiSettings.exportConfig.includeJson", adjusted),
    },
  };

  return { value, adjustedFields: adjusted };
}

/**
 * 清洗并规范化 UI 设置对象
 */
export function sanitizeUiSettings(raw: unknown): UiSettingsPayload {
  return sanitizeUiSettingsWithStats(raw).value;
}

/**
 * 清洗并规范化打印排版设置（兼容旧版 gapMm 字段迁移，附带修正字段统计）
 */
export function sanitizePrintSettingsWithStats(raw: unknown): { value: PrintSettingsPayload; adjustedFields: string[] } {
  const d = DEFAULT_PRINT_CONFIG;
  const adjusted: string[] = [];
  if (!isPlainObject(raw)) {
    if (raw !== undefined) adjusted.push("printSettings");
    return {
      value: {
        config: { ...d },
        selectedPresetId: d.presetId,
        batchQty: 1,
      },
      adjustedFields: adjusted,
    };
  }

  const rawCfg = isPlainObject(raw.config) ? raw.config : {};
  if (raw.config !== undefined && !isPlainObject(raw.config)) {
    adjusted.push("printSettings.config");
  }

  let presetId = d.presetId;
  if (typeof raw.selectedPresetId === "string" && PRESET_IDS.has(raw.selectedPresetId)) {
    presetId = raw.selectedPresetId;
  } else if (typeof rawCfg.presetId === "string" && PRESET_IDS.has(rawCfg.presetId)) {
    presetId = rawCfg.presetId;
    if (raw.selectedPresetId !== undefined) adjusted.push("printSettings.selectedPresetId");
  } else if (raw.selectedPresetId !== undefined || rawCfg.presetId !== undefined) {
    adjusted.push("printSettings.selectedPresetId");
  }

  const preset = LABEL_PRESETS.find((p) => p.id === presetId);
  let category: "roll" | "sheet" = preset?.category ?? d.category;
  if (rawCfg.category === "roll" || rawCfg.category === "sheet") {
    category = rawCfg.category;
  } else if (rawCfg.category !== undefined) {
    adjusted.push("printSettings.config.category");
  }

  const sheetType = readEnumValue(
    rawCfg.sheetType,
    SHEET_TYPES,
    preset?.sheetType ?? d.sheetType,
    "printSettings.config.sheetType",
    adjusted
  );

  const paperBase = sheetType === "A5" ? PAPER_DIMENSIONS.A5 : PAPER_DIMENSIONS.A4;

  let paperWidthMm = paperBase.widthMm;
  if (sheetType === "custom") {
    paperWidthMm = readFiniteNumber(
      rawCfg.paperWidthMm,
      paperBase.widthMm,
      PRINT_LIMITS.paperWidthMm.min,
      PRINT_LIMITS.paperWidthMm.max,
      false,
      "printSettings.config.paperWidthMm",
      adjusted
    );
  } else if (rawCfg.paperWidthMm !== undefined && rawCfg.paperWidthMm !== paperBase.widthMm) {
    adjusted.push("printSettings.config.paperWidthMm");
  }

  let paperHeightMm = paperBase.heightMm;
  if (sheetType === "custom") {
    paperHeightMm = readFiniteNumber(
      rawCfg.paperHeightMm,
      paperBase.heightMm,
      PRINT_LIMITS.paperHeightMm.min,
      PRINT_LIMITS.paperHeightMm.max,
      false,
      "printSettings.config.paperHeightMm",
      adjusted
    );
  } else if (rawCfg.paperHeightMm !== undefined && rawCfg.paperHeightMm !== paperBase.heightMm) {
    adjusted.push("printSettings.config.paperHeightMm");
  }

  // 兼容旧版本单一 gapMm 字段
  const legacyGap = typeof rawCfg.gapMm === "number" && Number.isFinite(rawCfg.gapMm) ? rawCfg.gapMm : undefined;
  const gapHorizontalMm = readFiniteNumber(
    rawCfg.gapHorizontalMm ?? legacyGap,
    preset?.gapHorizontalMm ?? d.gapHorizontalMm,
    PRINT_LIMITS.gapHorizontalMm.min,
    PRINT_LIMITS.gapHorizontalMm.max,
    false,
    "printSettings.config.gapHorizontalMm",
    adjusted
  );
  const gapVerticalMm = readFiniteNumber(
    rawCfg.gapVerticalMm ?? legacyGap,
    preset?.gapVerticalMm ?? d.gapVerticalMm,
    PRINT_LIMITS.gapVerticalMm.min,
    PRINT_LIMITS.gapVerticalMm.max,
    false,
    "printSettings.config.gapVerticalMm",
    adjusted
  );

  const textAlign =
    rawCfg.textAlign === "left" || rawCfg.textAlign === "center"
      ? rawCfg.textAlign
      : (rawCfg.textAlign !== undefined && adjusted.push("printSettings.config.textAlign"), d.textAlign);

  const config: PrintOptions = {
    presetId,
    category,
    sheetType,
    paperWidthMm,
    paperHeightMm,
    widthMm: readFiniteNumber(rawCfg.widthMm, preset?.widthMm ?? d.widthMm, PRINT_LIMITS.widthMm.min, PRINT_LIMITS.widthMm.max, false, "printSettings.config.widthMm", adjusted),
    heightMm: readFiniteNumber(rawCfg.heightMm, preset?.heightMm ?? d.heightMm, PRINT_LIMITS.heightMm.min, PRINT_LIMITS.heightMm.max, false, "printSettings.config.heightMm", adjusted),
    cols: readFiniteNumber(rawCfg.cols, preset?.cols ?? d.cols, PRINT_LIMITS.cols.min, PRINT_LIMITS.cols.max, true, "printSettings.config.cols", adjusted),
    rows: readFiniteNumber(rawCfg.rows, preset?.rows ?? d.rows, PRINT_LIMITS.rows.min, PRINT_LIMITS.rows.max, true, "printSettings.config.rows", adjusted),
    gapHorizontalMm,
    gapVerticalMm,
    paddingMm: readFiniteNumber(rawCfg.paddingMm, preset?.labelPaddingMm ?? d.paddingMm, PRINT_LIMITS.paddingMm.min, PRINT_LIMITS.paddingMm.max, false, "printSettings.config.paddingMm", adjusted),
    pageMarginTopMm: readFiniteNumber(rawCfg.pageMarginTopMm, preset?.pageMarginTopMm ?? d.pageMarginTopMm, PRINT_LIMITS.pageMarginTopMm.min, PRINT_LIMITS.pageMarginTopMm.max, false, "printSettings.config.pageMarginTopMm", adjusted),
    pageMarginLeftMm: readFiniteNumber(rawCfg.pageMarginLeftMm, preset?.pageMarginLeftMm ?? d.pageMarginLeftMm, PRINT_LIMITS.pageMarginLeftMm.min, PRINT_LIMITS.pageMarginLeftMm.max, false, "printSettings.config.pageMarginLeftMm", adjusted),
    showName: readBoolean(rawCfg.showName, d.showName, "printSettings.config.showName", adjusted),
    showCodeText: readBoolean(rawCfg.showCodeText, d.showCodeText, "printSettings.config.showCodeText", adjusted),
    showPrice: readBoolean(rawCfg.showPrice, d.showPrice, "printSettings.config.showPrice", adjusted),
    showCustomNote: readBoolean(rawCfg.showCustomNote, d.showCustomNote, "printSettings.config.showCustomNote", adjusted),
    customNoteText: readString(rawCfg.customNoteText, d.customNoteText, 100, "printSettings.config.customNoteText", adjusted),
    textAlign,
    barcodeHeightRatio: readFiniteNumber(rawCfg.barcodeHeightRatio, d.barcodeHeightRatio, 25, 75, false, "printSettings.config.barcodeHeightRatio", adjusted),
    borderStyle: readEnumValue(rawCfg.borderStyle, BORDER_STYLES, d.borderStyle, "printSettings.config.borderStyle", adjusted),
  };

  return {
    value: {
      config,
      selectedPresetId: presetId,
      batchQty: readFiniteNumber(raw.batchQty, 1, 1, 999, true, "printSettings.batchQty", adjusted),
    },
    adjustedFields: adjusted,
  };
}

/**
 * 清洗并规范化打印排版设置
 */
export function sanitizePrintSettings(raw: unknown): PrintSettingsPayload {
  return sanitizePrintSettingsWithStats(raw).value;
}

const SUPPORTED_BACKUP_MAJOR = 0;

function isBackupVersionCompatible(backupVersion: string, currentVersion: string): boolean {
  const [bMajor, bMinor] = backupVersion.split(".").map(Number);
  if (bMajor > SUPPORTED_BACKUP_MAJOR) return false;
  if (/^\d+\.\d+\.\d+$/.test(currentVersion)) {
    const [cMajor, cMinor] = currentVersion.split(".").map(Number);
    if (bMajor > cMajor) return false;
    if (bMajor === cMajor && bMinor > cMinor) return false;
  }
  return true;
}

/**
 * 严格校验导入的配置备份 JSON，防止非本应用 JSON、不兼容版本、空段或字段注入污染本地状态
 */
export function parseAndValidateBackup(
  jsonText: string,
  currentVersion: string = APP_VERSION
): ValidatedBackup {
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

  if (!isBackupVersionCompatible(parsed.version, currentVersion)) {
    throw new Error(
      `备份文件版本（v${parsed.version}）高于当前软件兼容版本（v${currentVersion}），请先升级软件后再导入。`
    );
  }

  const rawUi = parsed.uiSettings;
  const rawPrint = parsed.printSettings;
  const hasUi = isPlainObject(rawUi);
  const hasPrint = isPlainObject(rawPrint);
  if (!hasUi && !hasPrint) {
    throw new Error("备份文件中未包含有效的界面设置或打印设置。");
  }
  if (hasUi && Object.keys(rawUi).length === 0) {
    throw new Error("备份文件中的界面设置（uiSettings）为空对象，已取消导入以防覆盖当前配置。");
  }
  if (hasPrint && Object.keys(rawPrint).length === 0) {
    throw new Error("备份文件中的打印设置（printSettings）为空对象，已取消导入以防覆盖当前配置。");
  }

  const adjustedFields: string[] = [];
  const result: ValidatedBackup = {
    adjustedCount: 0,
    adjustedFields,
  };

  if (hasUi) {
    const uiRes = sanitizeUiSettingsWithStats(rawUi);
    result.uiSettings = uiRes.value;
    adjustedFields.push(...uiRes.adjustedFields);
  }
  if (hasPrint) {
    const printRes = sanitizePrintSettingsWithStats(rawPrint);
    result.printSettings = printRes.value;
    adjustedFields.push(...printRes.adjustedFields);
  }

  result.adjustedCount = adjustedFields.length;
  return result;
}
