/**
 * 条形码编码校验、制式识别、批量解析与 SVG 渲染纯函数工具
 */
import JsBarcode from "jsbarcode";
import type { BarcodeExportItem } from "./exporter";

export type BarcodeFormat = "auto" | "CODE128" | "EAN13" | "EAN8" | "UPC";
export type ResolvedBarcodeFormat = Exclude<BarcodeFormat, "auto">;
export type TwelveDigitMode = "ask" | "UPC" | "EAN13";

export interface BarcodeRenderParams {
  barWidth: number;
  barHeight: number;
  lineColor: string;
  backgroundColor: string;
  showText: boolean;
}

export interface BarcodeItem extends BarcodeExportItem {
  format: ResolvedBarcodeFormat;
  renderParams: BarcodeRenderParams;
}

export interface ParsedRow {
  name: string;
  value: string;
  line: number;
  extraColumnsCount: number;
}

export interface BatchParseResult {
  rows: ParsedRow[];
  extraColumnLines: number[];
}

export type AutoFormatDetection =
  | { status: "resolved"; format: ResolvedBarcodeFormat }
  | {
      status: "ambiguous_12";
      compact: string;
      upcValid: boolean;
      ean13Preview: string;
    };

export interface SvgBuildResult {
  svg: string;
  value: string;
  format: ResolvedBarcodeFormat;
  svgWidthPx: number;
  svgHeightPx: number;
}

export class AmbiguousTwelveDigitError extends Error {
  public readonly compact: string;

  constructor(compact: string) {
    super(`检测到 12 位数字编码 ${compact}，请先确认按 UPC-A（12位完整码）还是 EAN-13（12位本体自动补校验位）识别。`);
    this.name = "AmbiguousTwelveDigitError";
    this.compact = compact;
  }
}

/**
 * 计算 GS1 Modulo-10 (3/1 交替加权) 校验位
 */
export function checksum(value: string): number {
  let sum = 0;
  for (let index = value.length - 1, position = 1; index >= 0; index -= 1, position += 1) {
    sum += Number(value[index]) * (position % 2 === 1 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * 检查紧凑数字字符串末位是否满足 Modulo-10 校验位
 */
export function isValidRetailChecksum(compact: string): boolean {
  if (!/^\d{2,}$/.test(compact)) return false;
  return checksum(compact.slice(0, -1)) === Number(compact[compact.length - 1]);
}

/**
 * 校验并补全零售条码（EAN-13 / EAN-8 / UPC-A）
 */
export function normalizeRetailValue(value: string, format: ResolvedBarcodeFormat): string {
  if (format === "CODE128") {
    const trimmed = value.trim();
    if (!trimmed) throw new Error("请输入条形码内容。");
    return trimmed;
  }

  const compact = value.replace(/\s|-/g, "");
  const expectedLength = format === "EAN13" ? 13 : format === "EAN8" ? 8 : 12;
  const bodyLength = expectedLength - 1;

  if (!/^\d+$/.test(compact)) throw new Error(`${format} 仅支持数字。`);
  if (compact.length === bodyLength) return `${compact}${checksum(compact)}`;
  if (compact.length !== expectedLength) {
    throw new Error(`${format} 需要 ${bodyLength} 位数据（自动补校验位）或完整 ${expectedLength} 位编码。`);
  }
  if (!isValidRetailChecksum(compact)) {
    throw new Error(`${format} 的校验位不正确。请核对输入，或仅输入前 ${bodyLength} 位数据。`);
  }
  return compact;
}

/**
 * 智能探测条码制式（对 12 位纯数字返回待消歧状态）
 */
export function detectAutoFormat(value: string): AutoFormatDetection {
  const compact = value.replace(/\s|-/g, "");
  if (/^\d{13}$/.test(compact)) {
    return { status: "resolved", format: "EAN13" };
  }
  if (/^\d{12}$/.test(compact)) {
    return {
      status: "ambiguous_12",
      compact,
      upcValid: isValidRetailChecksum(compact),
      ean13Preview: `${compact}${checksum(compact)}`,
    };
  }
  if (/^\d{11}$/.test(compact)) {
    return { status: "resolved", format: "UPC" };
  }
  if (/^\d{7,8}$/.test(compact)) {
    return { status: "resolved", format: "EAN8" };
  }
  return { status: "resolved", format: "CODE128" };
}

/**
 * 解析最终条码制式
 */
export function resolveFormat(
  value: string,
  requested: BarcodeFormat,
  twelveDigitPreference?: "UPC" | "EAN13"
): ResolvedBarcodeFormat {
  if (requested !== "auto") return requested;
  const detection = detectAutoFormat(value);
  if (detection.status === "resolved") return detection.format;
  if (twelveDigitPreference === "UPC" || twelveDigitPreference === "EAN13") {
    return twelveDigitPreference;
  }
  throw new AmbiguousTwelveDigitError(detection.compact);
}

/**
 * 将 SVG 尺寸属性解析为像素值
 */
export function parseSvgDimensions(svgElement: SVGSVGElement): { width: number; height: number } {
  let width = parseFloat(svgElement.getAttribute("width") || "0");
  let height = parseFloat(svgElement.getAttribute("height") || "0");
  if (!width || !height) {
    const viewBox = svgElement.getAttribute("viewBox");
    if (viewBox) {
      const parts = viewBox.split(/[\s,]+/).map(Number);
      if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3])) {
        width = parts[2];
        height = parts[3];
      }
    }
  }
  return {
    width: width > 0 ? width : 300,
    height: height > 0 ? height : 120,
  };
}

/**
 * 生成条码 SVG 字符串（需在浏览器/DOM 环境下调用）
 */
export function renderBarcodeSvg(
  value: string,
  requestedFormat: BarcodeFormat,
  params: BarcodeRenderParams,
  twelveDigitPreference?: "UPC" | "EAN13"
): SvgBuildResult {
  if (!value.trim()) throw new Error("请输入条形码内容。");
  const format = resolveFormat(value, requestedFormat, twelveDigitPreference);
  const normalized = normalizeRetailValue(value, format);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");

  const quietZone = Math.max(12, Math.round(params.barWidth * 10));

  JsBarcode(svg, normalized, {
    format,
    width: Number(params.barWidth),
    height: Number(params.barHeight),
    displayValue: params.showText,
    lineColor: params.lineColor,
    background: params.backgroundColor,
    margin: quietZone,
    font: "monospace",
    fontSize: 16,
    textMargin: 3,
    flat: format === "CODE128",
  });

  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `商品条形码 ${normalized}`);
  const dims = parseSvgDimensions(svg);

  return {
    svg: new XMLSerializer().serializeToString(svg),
    value: normalized,
    format,
    svgWidthPx: dims.width,
    svgHeightPx: dims.height,
  };
}

/**
 * 在引号外检测首选分隔符（优先级：Tab > 逗号 > 分号）
 */
function detectDelimiterOutsideQuotes(line: string): "\t" | "," | ";" | null {
  let inQuotes = false;
  let hasComma = false;
  let hasSemicolon = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes) {
      if (ch === "\t") return "\t";
      if (ch === ",") hasComma = true;
      if (ch === ";") hasSemicolon = true;
    }
  }

  if (hasComma) return ",";
  if (hasSemicolon) return ";";
  return null;
}

/**
 * 支持引号转义的单行字段切分
 */
export function splitDelimitedLine(line: string): string[] {
  const delimiter = detectDelimiterOutsideQuotes(line);
  if (!delimiter) {
    return [stripWrappingQuotes(line.trim())];
  }

  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function stripWrappingQuotes(cell: string): string {
  if (cell.length >= 2 && cell.startsWith('"') && cell.endsWith('"')) {
    return cell.slice(1, -1).replace(/""/g, '"').trim();
  }
  return cell;
}

/**
 * 解析批量输入文本（支持引号、多分隔符、首条有效行表头识别与多余列提示）
 */
export function parseBatchText(source: string): BatchParseResult {
  const rows: ParsedRow[] = [];
  const extraColumnLines: number[] = [];
  let checkedHeader = false;

  const rawLines = source.split(/\r?\n/);
  for (let index = 0; index < rawLines.length; index++) {
    const line = rawLines[index].trim();
    if (!line || line.startsWith("#")) continue;

    const cells = splitDelimitedLine(line);
    const first = cells[0] ?? "";
    const second = cells.length >= 2 ? (cells[1] ?? "") : undefined;

    if (!checkedHeader) {
      checkedHeader = true;
      const isHeader =
        cells.length >= 2 &&
        /^(商品名称|品名|名称|name|product)$/i.test(first) &&
        /^(条码|条形码|编码|code|barcode)$/i.test(second ?? "");
      if (isHeader) continue;
    }

    const extraColumnsCount = Math.max(0, cells.length - 2);
    if (extraColumnsCount > 0) {
      extraColumnLines.push(index + 1);
    }

    rows.push({
      name: cells.length >= 2 ? (first || `商品-${rows.length + 1}`) : `商品-${rows.length + 1}`,
      value: cells.length >= 2 ? (second ?? "") : first,
      line: index + 1,
      extraColumnsCount,
    });
  }

  return { rows, extraColumnLines };
}
