/**
 * 条码导出与格式转换工具库
 */

export type SingleExportFormat = "svg" | "png" | "jpeg" | "webp";
export type ExportFormat = SingleExportFormat | "both"; // both = svg + png
export type ImageScale = 1 | 2 | 4;
export type NamingPattern = "index-name-code" | "name-code" | "code" | "name";
export type ExportTarget = "zip" | "folder";

export const CSV_MANIFEST_FILENAME = "商品条形码清单.csv";
export const JSON_MANIFEST_FILENAME = "清单数据.json";

export interface BarcodeExportItem {
  id: string;
  name: string;
  value: string;
  format: string;
  svg: string;
  createdAt: string;
  svgWidthPx?: number;
  svgHeightPx?: number;
  barWidthPx?: number;
  barHeightPx?: number;
  lineColor?: string;
  backgroundColor?: string;
  showText?: boolean;
}

export interface ExportFileResult {
  fileName: string;
  folder?: string;
  bytes: Uint8Array;
  blob?: Blob;
  mimeType: string;
}

export interface ManifestEntry {
  index: number;
  name: string;
  value: string;
  format: string;
  fileName: string;
}

export interface BatchExportOptions {
  format: ExportFormat;
  scale: ImageScale;
  namingPattern: NamingPattern;
  includeCsv: boolean;
  includeJson: boolean;
  backgroundColor: string;
  onProgress?: (current: number, total: number, message: string) => void;
}

export interface BatchStreamResult {
  manifestEntries: ManifestEntry[];
  renamedCount: number;
  totalFilesWritten: number;
}

export interface BatchFolderOps {
  baseDir: string;
  ensureDir: (dirPath: string) => Promise<void>;
  writeFile: (filePath: string, bytes: Uint8Array) => Promise<void>;
}

const WINDOWS_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

/**
 * 净化文件名，去除跨平台非法字符、控制字符、尾随点号及 Windows 保留设备名
 */
export function sanitizeFileName(name: string, fallback: string = "barcode"): string {
  const withoutControls = (name || "")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim();

  let clean = withoutControls
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, "_")
    .replace(/-+/g, "-")
    .replace(/_+/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "");

  if (clean === "." || clean === "..") {
    clean = "";
  }

  clean = clean.slice(0, 80).replace(/[.\s]+$/g, "");

  if (!clean) {
    return fallback;
  }

  if (WINDOWS_RESERVED_NAME_RE.test(clean)) {
    return `_${clean}`.slice(0, 80);
  }

  return clean;
}

/**
 * 根据命名规则生成文件名主体（不含扩展名）
 */
export function formatFileNameBody(item: { name: string; value: string }, index: number, pattern: NamingPattern): string {
  const indexPrefix = String(index + 1).padStart(3, "0");
  const cleanName = sanitizeFileName(item.name, "商品");
  const cleanCode = sanitizeFileName(item.value, "条码");

  let body: string;
  switch (pattern) {
    case "index-name-code":
      body = `${indexPrefix}_${cleanName}_${cleanCode}`;
      break;
    case "name-code":
      body = `${cleanName}_${cleanCode}`;
      break;
    case "code":
      body = cleanCode;
      break;
    case "name":
      body = cleanName;
      break;
    default:
      body = `${indexPrefix}_${cleanName}_${cleanCode}`;
      break;
  }

  return body.slice(0, 80).replace(/[.\s]+$/g, "") || "barcode";
}

/**
 * 为批量导出分配大小写不敏感的唯一文件名主体，防止重名静默覆盖
 */
export function resolveUniqueBaseName(
  desiredBody: string,
  extensions: string[],
  usedKeys: Set<string>,
  folders?: Array<string | undefined>
): { baseName: string; renamed: boolean } {
  const folderList = folders && folders.length > 0 ? folders : [undefined];

  const hasCollision = (candidateBase: string): boolean => {
    for (let i = 0; i < extensions.length; i++) {
      const ext = extensions[i];
      const folder = folderList[i] ?? folderList[0];
      const key = `${folder ? `${folder}/` : ""}${candidateBase}.${ext}`.toLowerCase();
      if (usedKeys.has(key)) return true;
    }
    return false;
  };

  const register = (chosenBase: string): void => {
    for (let i = 0; i < extensions.length; i++) {
      const ext = extensions[i];
      const folder = folderList[i] ?? folderList[0];
      const key = `${folder ? `${folder}/` : ""}${chosenBase}.${ext}`.toLowerCase();
      usedKeys.add(key);
    }
  };

  if (!hasCollision(desiredBody)) {
    register(desiredBody);
    return { baseName: desiredBody, renamed: false };
  }

  let counter = 2;
  while (true) {
    const suffix = `_${counter}`;
    const trimmedBody = desiredBody.slice(0, Math.max(1, 80 - suffix.length));
    const candidate = `${trimmedBody}${suffix}`;
    if (!hasCollision(candidate)) {
      register(candidate);
      return { baseName: candidate, renamed: true };
    }
    counter += 1;
  }
}

/**
 * 将 SVG 解析并绘制到 HTML5 Canvas
 */
export async function renderSvgToCanvas(
  svgString: string,
  scale: number = 2,
  backgroundColor: string = "#ffffff"
): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(svgString, "image/svg+xml");
      const svgEl = doc.querySelector("svg");
      if (!svgEl) {
        return reject(new Error("无效的 SVG 内容"));
      }

      let width = parseFloat(svgEl.getAttribute("width") || "0");
      let height = parseFloat(svgEl.getAttribute("height") || "0");

      if (!width || !height) {
        const viewBox = svgEl.getAttribute("viewBox");
        if (viewBox) {
          const parts = viewBox.split(/[\s,]+/).map(Number);
          if (parts.length === 4) {
            width = parts[2];
            height = parts[3];
          }
        }
      }

      if (!width || !height) {
        width = 300;
        height = 120;
      }

      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));

      const svgBlob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(svgBlob);
      const img = new Image();

      img.onload = () => {
        URL.revokeObjectURL(url);
        const canvas = document.createElement("canvas");
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          return reject(new Error("Canvas 渲染上下文创建失败"));
        }

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";

        if (backgroundColor && backgroundColor !== "transparent") {
          ctx.fillStyle = backgroundColor;
          ctx.fillRect(0, 0, targetWidth, targetHeight);
        }

        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
        resolve(canvas);
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("SVG 渲染到图像失败"));
      };

      img.src = url;
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * 将 Canvas 转为指定格式的 Blob 与 Uint8Array
 */
export async function canvasToBytes(
  canvas: HTMLCanvasElement,
  format: "png" | "jpeg" | "webp",
  quality: number = 0.95
): Promise<{ bytes: Uint8Array; blob: Blob; mimeType: string }> {
  const mimeType = format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png";

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        try {
          if (!blob) {
            reject(new Error(`无法生成 ${format.toUpperCase()} 图像数据`));
            return;
          }
          const arrayBuffer = await blob.arrayBuffer();
          resolve({
            bytes: new Uint8Array(arrayBuffer),
            blob,
            mimeType,
          });
        } catch (err) {
          reject(err);
        }
      },
      mimeType,
      quality
    );
  });
}

/**
 * 转换单个条码 SVG 为目标格式文件数据
 */
export async function convertBarcode(
  item: BarcodeExportItem,
  format: SingleExportFormat,
  scale: ImageScale = 2,
  backgroundColor: string = "#ffffff"
): Promise<{ bytes: Uint8Array; blob: Blob; mimeType: string; extension: string }> {
  if (format === "svg") {
    const encoder = new TextEncoder();
    const bytes = encoder.encode(item.svg);
    const blob = new Blob([bytes], { type: "image/svg+xml;charset=utf-8" });
    return {
      bytes,
      blob,
      mimeType: "image/svg+xml",
      extension: "svg",
    };
  }

  const bg = format === "jpeg" ? (backgroundColor || "#ffffff") : backgroundColor;
  const canvas = await renderSvgToCanvas(item.svg, scale, bg);
  const result = await canvasToBytes(canvas, format);
  const extension = format === "jpeg" ? "jpg" : format;

  return {
    bytes: result.bytes,
    blob: result.blob,
    mimeType: result.mimeType,
    extension,
  };
}

/**
 * 对 CSV 单元格进行转义与公式注入防护
 */
export function escapeCsvCell(raw: string, alwaysPrefixTab: boolean = false): string {
  const normalized = (raw ?? "").replace(/\r?\n/g, " ");
  const hasFormulaRisk = /^[=+\-@\t\r]/.test(normalized.trimStart());
  const safePrefix = alwaysPrefixTab || hasFormulaRisk ? `\t${normalized}` : normalized;
  return `"${safePrefix.replace(/"/g, '""')}"`;
}

/**
 * 生成带 UTF-8 BOM 的 CSV 清单，确保在 Excel / WPS 中打开不乱码并防止公式注入与科学计数法
 */
export function generateCsvManifest(entries: ManifestEntry[]): Uint8Array {
  const header = ["序号", "商品名称", "条形码内容", "条形码制式", "输出文件名称"];
  const rows = entries.map((entry) => [
    String(entry.index),
    escapeCsvCell(entry.name),
    escapeCsvCell(entry.value, true),
    escapeCsvCell(entry.format),
    escapeCsvCell(entry.fileName),
  ]);

  const csvContent = [header.join(","), ...rows.map((r) => r.join(","))].join("\r\n");
  const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
  const encoded = new TextEncoder().encode(csvContent);
  const result = new Uint8Array(bom.length + encoded.length);
  result.set(bom, 0);
  result.set(encoded, bom.length);
  return result;
}

/**
 * 生成结构化 JSON 清单
 */
export function generateJsonManifest(entries: ManifestEntry[]): Uint8Array {
  const data = {
    generator: "条码工坊 (Goods Barcode Studio)",
    exportedAt: new Date().toISOString(),
    totalCount: entries.length,
    items: entries,
  };
  return new TextEncoder().encode(JSON.stringify(data, null, 2));
}

export interface BatchBuildResult {
  files: ExportFileResult[];
  manifestEntries: ManifestEntry[];
  renamedCount: number;
}

type BatchFileVisitor = (file: {
  fileName: string;
  folder?: string;
  bytes: Uint8Array;
  mimeType: string;
  writtenIndex: number;
  totalFilesExpected: number;
}) => Promise<void>;

/**
 * 统一批量导出流水线（逐条转换、防重名、主线程让出与清单生成）
 */
async function runBatchExportPipeline(
  items: BarcodeExportItem[],
  options: BatchExportOptions,
  onFile: BatchFileVisitor
): Promise<BatchStreamResult> {
  const isBoth = options.format === "both";
  const formatsToExport: SingleExportFormat[] = isBoth ? ["svg", "png"] : [options.format as SingleExportFormat];
  const extensions = formatsToExport.map((fmt) => (fmt === "jpeg" ? "jpg" : fmt));
  const folders = isBoth ? ["svg", "png"] : [undefined];

  const totalFilesExpected =
    items.length * formatsToExport.length + (options.includeCsv ? 1 : 0) + (options.includeJson ? 1 : 0);

  const usedKeys = new Set<string>();
  const manifestEntries: ManifestEntry[] = [];
  let renamedCount = 0;
  let writtenFiles = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const desiredBody = formatFileNameBody(item, i, options.namingPattern);
    const { baseName, renamed } = resolveUniqueBaseName(desiredBody, extensions, usedKeys, folders);
    if (renamed) renamedCount += 1;

    for (let fIdx = 0; fIdx < formatsToExport.length; fIdx++) {
      const fmt = formatsToExport[fIdx];
      const bg = item.backgroundColor ?? options.backgroundColor;
      const converted = await convertBarcode(item, fmt, options.scale, bg);
      const fileName = `${baseName}.${converted.extension}`;
      const folder = folders[fIdx];

      writtenFiles += 1;
      options.onProgress?.(writtenFiles, totalFilesExpected, `正在处理 (${writtenFiles}/${totalFilesExpected})：${fileName}...`);

      await onFile({
        fileName,
        folder,
        bytes: converted.bytes,
        mimeType: converted.mimeType,
        writtenIndex: writtenFiles,
        totalFilesExpected,
      });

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

  if (options.includeCsv) {
    writtenFiles += 1;
    options.onProgress?.(writtenFiles, totalFilesExpected, "正在生成 Excel 清单文件 (CSV)...");
    const csvBytes = generateCsvManifest(manifestEntries);
    await onFile({
      fileName: CSV_MANIFEST_FILENAME,
      bytes: csvBytes,
      mimeType: "text/csv",
      writtenIndex: writtenFiles,
      totalFilesExpected,
    });
  }

  if (options.includeJson) {
    writtenFiles += 1;
    options.onProgress?.(writtenFiles, totalFilesExpected, "正在生成 JSON 数据文件...");
    const jsonBytes = generateJsonManifest(manifestEntries);
    await onFile({
      fileName: JSON_MANIFEST_FILENAME,
      bytes: jsonBytes,
      mimeType: "application/json",
      writtenIndex: writtenFiles,
      totalFilesExpected,
    });
  }

  return { manifestEntries, renamedCount, totalFilesWritten: writtenFiles };
}

/**
 * 批量编排转换导出文件与清单（内存收集版，供轻量场景或测试复用）
 */
export async function buildBatchExportFiles(
  items: BarcodeExportItem[],
  options: BatchExportOptions
): Promise<BatchBuildResult> {
  const files: ExportFileResult[] = [];
  const summary = await runBatchExportPipeline(items, options, async (file) => {
    files.push({
      fileName: file.fileName,
      folder: file.folder,
      bytes: file.bytes,
      mimeType: file.mimeType,
    });
  });

  return {
    files,
    manifestEntries: summary.manifestEntries,
    renamedCount: summary.renamedCount,
  };
}

/**
 * 流式逐条转换并直接写入本地目标文件夹（单套编排，含失败位置精确定位）
 */
export async function exportBatchToFolder(
  items: BarcodeExportItem[],
  options: BatchExportOptions,
  folderOps: BatchFolderOps
): Promise<BatchStreamResult> {
  const cleanDir = folderOps.baseDir.replace(/[\\/]+$/, "");
  const createdSubDirs = new Set<string>();

  return runBatchExportPipeline(items, options, async (file) => {
    const targetPath = file.folder ? `${cleanDir}/${file.folder}/${file.fileName}` : `${cleanDir}/${file.fileName}`;
    try {
      if (file.folder) {
        const subDirPath = `${cleanDir}/${file.folder}`;
        if (!createdSubDirs.has(subDirPath)) {
          await folderOps.ensureDir(subDirPath);
          createdSubDirs.add(subDirPath);
        }
      }
      await folderOps.writeFile(targetPath, file.bytes);
    } catch (writeErr) {
      const detail = writeErr instanceof Error ? writeErr.message : "写入失败";
      throw new Error(
        `已在第 ${file.writtenIndex}/${file.totalFilesExpected} 个文件（${file.fileName}）处写入中断（前 ${file.writtenIndex - 1} 个文件已写入目标目录）：${detail}`
      );
    }
  });
}

/**
 * 流式逐条转换并直接喂入 ZIP 归档，避免全量中间数组内存驻留
 */
export async function buildBatchZipBytes(
  items: BarcodeExportItem[],
  options: BatchExportOptions & { onZipProgress?: (percent: number, message: string) => void }
): Promise<{ zipBytes: Uint8Array; manifestEntries: ManifestEntry[]; renamedCount: number }> {
  const { default: JSZip } = await import("jszip");
  const archive = new JSZip();

  const summary = await runBatchExportPipeline(items, options, async (file) => {
    if (file.folder) {
      archive.folder(file.folder)?.file(file.fileName, file.bytes);
    } else {
      archive.file(file.fileName, file.bytes);
    }
  });

  const zipBytes = await archive.generateAsync(
    { type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } },
    (meta) => {
      options.onZipProgress?.(meta.percent, `正在压缩打包 (${meta.percent.toFixed(0)}%)...`);
    }
  );

  return {
    zipBytes,
    manifestEntries: summary.manifestEntries,
    renamedCount: summary.renamedCount,
  };
}

/**
 * 浏览器端触发文件下载（延迟释放 ObjectURL 避免大文件下载中断）
 */
export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * 复制图像到系统剪贴板 (PNG 格式)
 */
export async function copyImageToClipboard(svgString: string, scale: number = 2, backgroundColor: string = "#ffffff"): Promise<void> {
  const canvas = await renderSvgToCanvas(svgString, scale, backgroundColor);
  const { blob } = await canvasToBytes(canvas, "png");
  if (!navigator.clipboard || !navigator.clipboard.write) {
    throw new Error("当前环境不支持直接写入剪贴板图像");
  }
  await navigator.clipboard.write([
    new ClipboardItem({
      "image/png": blob,
    }),
  ]);
}

/**
 * 复制文本内容到剪贴板
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
  } else {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
  }
}
