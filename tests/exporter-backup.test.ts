import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import {
  buildBatchZipBytes,
  escapeCsvCell,
  exportBatchToFolder,
  formatFileNameBody,
  generateCsvManifest,
  resolveUniqueBaseName,
  sanitizeFileName,
} from "../src/utils/exporter";
import { APP_ID, parseAndValidateBackup } from "../src/utils/backup";

describe("exporter filename sanitization, collision guard & CSV safety", () => {
  it("sanitizes illegal characters, control characters, trailing dots, and Windows reserved names", () => {
    expect(sanitizeFileName("CON")).toBe("_CON");
    expect(sanitizeFileName("nul.txt")).toBe("_nul.txt");
    expect(sanitizeFileName("商品/名称:测试*?.")).toBe("商品-名称-测试-");
    expect(sanitizeFileName("abc\x00\x1fdef...")).toBe("abcdef");
    expect(sanitizeFileName("..")).toBe("barcode");
  });

  it("disambiguates colliding filenames case-insensitively", () => {
    const used = new Set<string>();
    const r1 = resolveUniqueBaseName("咖啡豆", ["svg", "png"], used, ["svg", "png"]);
    const r2 = resolveUniqueBaseName("咖啡豆", ["svg", "png"], used, ["svg", "png"]);
    const r3 = resolveUniqueBaseName("咖啡豆", ["svg", "png"], used, ["svg", "png"]);

    expect(r1).toEqual({ baseName: "咖啡豆", renamed: false });
    expect(r2).toEqual({ baseName: "咖啡豆_2", renamed: true });
    expect(r3).toEqual({ baseName: "咖啡豆_3", renamed: true });

    const caseUsed = new Set<string>();
    expect(resolveUniqueBaseName("Sku", ["png"], caseUsed)).toEqual({ baseName: "Sku", renamed: false });
    expect(resolveUniqueBaseName("sku", ["png"], caseUsed)).toEqual({ baseName: "sku_2", renamed: true });
  });

  it("protects CSV manifest against formula injection on both name and value columns", () => {
    const bytes = generateCsvManifest([
      {
        index: 1,
        name: "=CMD('calc')",
        value: "0012345",
        format: "CODE128",
        fileName: "+evil.svg",
      },
    ]);
    // Skip 3-byte UTF-8 BOM
    expect(bytes[0]).toBe(0xef);
    expect(bytes[1]).toBe(0xbb);
    expect(bytes[2]).toBe(0xbf);
    const text = new TextDecoder().decode(bytes.slice(3));
    expect(text).toContain('"\t=CMD(\'calc\')"');
    expect(text).toContain('"\t0012345"');
    expect(text).toContain('"\t+evil.svg"');
    expect(escapeCsvCell(" =2+5")).toBe('"\t =2+5"');
  });

  it("caps combined filename body length at 80 characters", () => {
    const longBody = formatFileNameBody(
      { name: "超级无敌特别长的商品名称前缀".repeat(5), value: "CODE-1234567890-".repeat(5) },
      0,
      "index-name-code"
    );
    expect(longBody.length).toBeLessThanOrEqual(80);
  });

  it("writes dual-format folder exports with collision disambiguation and manifests listing both SVG and PNG", async () => {
    const written = new Map<string, Uint8Array>();
    const dirs: string[] = [];
    const items = [
      {
        id: "1",
        name: "品A",
        value: "6921234567890",
        format: "EAN13",
        svg: "<svg width=\"100\" height=\"50\"></svg>",
        createdAt: "2026-01-01",
      },
      {
        id: "2",
        name: "品A",
        value: "6921234567890",
        format: "EAN13",
        svg: "<svg width=\"100\" height=\"50\"></svg>",
        createdAt: "2026-01-01",
      },
    ];

    const summary = await exportBatchToFolder(
      items,
      {
        format: "both",
        scale: 2,
        namingPattern: "name-code",
        includeCsv: true,
        includeJson: true,
        backgroundColor: "#ffffff",
        convertFn: async (item, fmt) => {
          const bytes = new TextEncoder().encode(`${fmt}:${item.value}`);
          return {
            bytes,
            blob: new Blob([bytes]),
            mimeType: fmt === "svg" ? "image/svg+xml" : "image/png",
            extension: fmt === "jpeg" ? "jpg" : fmt,
          };
        },
      },
      {
        baseDir: "C:\\out\\",
        ensureDir: async (d) => {
          dirs.push(d);
        },
        writeFile: async (p, bytes) => {
          written.set(p, bytes);
        },
      }
    );

    expect(summary.renamedCount).toBe(1);
    expect(summary.manifestEntries[0].fileName).toBe("svg/品A_6921234567890.svg; png/品A_6921234567890.png");
    expect(summary.manifestEntries[1].fileName).toBe("svg/品A_6921234567890_2.svg; png/品A_6921234567890_2.png");
    expect(written.has("C:\\out/svg/品A_6921234567890.svg")).toBe(true);
    expect(written.has("C:\\out/png/品A_6921234567890_2.png")).toBe(true);
    expect(written.has("C:\\out/商品条形码清单.csv")).toBe(true);
    expect(written.has("C:\\out/清单数据.json")).toBe(true);
  });

  it("streams folder export via single pipeline and reports exact X/Y write failure", async () => {
    const written = new Map<string, Uint8Array>();
    const dirs: string[] = [];
    const items = [
      {
        id: "1",
        name: "品A",
        value: "6921234567890",
        format: "EAN13",
        svg: "<svg width=\"100\" height=\"50\"></svg>",
        createdAt: "2026-01-01",
      },
      {
        id: "2",
        name: "品B",
        value: "6921234567906",
        format: "EAN13",
        svg: "<svg width=\"100\" height=\"50\"></svg>",
        createdAt: "2026-01-01",
      },
    ];

    const okSummary = await exportBatchToFolder(
      items,
      {
        format: "svg",
        scale: 2,
        namingPattern: "name-code",
        includeCsv: true,
        includeJson: false,
        backgroundColor: "#ffffff",
      },
      {
        baseDir: "C:\\out\\",
        ensureDir: async (d) => {
          dirs.push(d);
        },
        writeFile: async (p, bytes) => {
          written.set(p, bytes);
        },
      }
    );

    expect(okSummary.totalFilesWritten).toBe(3);
    expect(written.has("C:\\out/品A_6921234567890.svg")).toBe(true);
    expect(written.has("C:\\out/品B_6921234567906.svg")).toBe(true);
    expect(written.has("C:\\out/商品条形码清单.csv")).toBe(true);

    let callCount = 0;
    await expect(
      exportBatchToFolder(
        items,
        {
          format: "svg",
          scale: 2,
          namingPattern: "name-code",
          includeCsv: true,
          includeJson: false,
          backgroundColor: "#ffffff",
        },
        {
          baseDir: "C:\\out",
          ensureDir: async () => {},
          writeFile: async () => {
            callCount += 1;
            if (callCount === 2) throw new Error("disk full");
          },
        }
      )
    ).rejects.toThrow(/第 2\/3 个文件.*前 1 个文件已写入.*disk full/);
  });

  it("streams SVG export directly into a valid ZIP archive", async () => {
    const zipResult = await buildBatchZipBytes(
      [
        {
          id: "1",
          name: "品A",
          value: "6921234567890",
          format: "EAN13",
          svg: "<svg width=\"100\" height=\"50\"></svg>",
          createdAt: "2026-01-01",
        },
      ],
      {
        format: "svg",
        scale: 2,
        namingPattern: "code",
        includeCsv: true,
        includeJson: true,
        backgroundColor: "#ffffff",
      }
    );

    const loaded = await JSZip.loadAsync(zipResult.zipBytes);
    expect(Object.keys(loaded.files).sort()).toEqual([
      "6921234567890.svg",
      "商品条形码清单.csv",
      "清单数据.json",
    ]);
  });
});

describe("backup schema validation & migration", () => {
  it("rejects arbitrary JSON lacking app/version, incompatible versions, empty sections, or invalid sections", () => {
    expect(() => parseAndValidateBackup("{}")).toThrow();
    expect(() => parseAndValidateBackup('{"foo":"bar"}')).toThrow();
    expect(() => parseAndValidateBackup(JSON.stringify({ app: "other", version: "0.1.3", uiSettings: { showText: true } }))).toThrow();
    expect(() => parseAndValidateBackup(JSON.stringify({ app: APP_ID, version: "0.1.3" }))).toThrow();
    expect(() =>
      parseAndValidateBackup(JSON.stringify({ app: APP_ID, version: "1.0.0", uiSettings: { showText: true } }), "0.1.3")
    ).toThrow(/高于当前软件兼容版本/);
    expect(() =>
      parseAndValidateBackup(JSON.stringify({ app: APP_ID, version: "0.2.0", uiSettings: { showText: true } }), "0.1.3")
    ).toThrow(/高于当前软件兼容版本/);
    expect(() =>
      parseAndValidateBackup(JSON.stringify({ app: APP_ID, version: "0.1.3", uiSettings: {} }), "0.1.3")
    ).toThrow(/空对象/);
    expect(() =>
      parseAndValidateBackup(JSON.stringify({ app: APP_ID, version: "0.1.3", printSettings: {} }), "0.1.3")
    ).toThrow(/空对象/);
  });

  it("allows same-minor different-patch versions and tracks hex whitespace or paper override adjustments", () => {
    const patchBackup = JSON.stringify({
      app: APP_ID,
      version: "0.1.99",
      uiSettings: { lineColor: " #112233 " },
    });
    const patchRes = parseAndValidateBackup(patchBackup, "0.1.3");
    expect(patchRes.uiSettings?.lineColor).toBe("#112233");
    expect(patchRes.adjustedFields).toContain("uiSettings.lineColor");

    const devRes = parseAndValidateBackup(
      JSON.stringify({ app: APP_ID, version: "0.9.0", uiSettings: { showText: false } }),
      "0.0.0-dev"
    );
    expect(devRes.uiSettings?.showText).toBe(false);

    const raw = JSON.stringify({
      app: APP_ID,
      version: "0.1.2",
      uiSettings: {
        selectedFormat: "INVALID_FORMAT",
        barWidth: 999,
        lineColor: "#000;background:url(evil)",
        autoCheckUpdate: false,
        exportConfig: { format: "png", scale: 99 },
      },
      printSettings: {
        selectedPresetId: "a4-21-3x7",
        batchQty: 50000,
        config: {
          category: "sheet",
          sheetType: "A4",
          paperWidthMm: 999,
          gapMm: 3.5,
          cols: 3,
          rows: 7,
        },
      },
    });

    const parsed = parseAndValidateBackup(raw, "0.1.3");
    expect(parsed.uiSettings?.selectedFormat).toBe("auto");
    expect(parsed.uiSettings?.barWidth).toBe(4);
    expect(parsed.uiSettings?.lineColor).toBe("#111827");
    expect(parsed.uiSettings?.autoCheckUpdate).toBe(false);
    expect(parsed.uiSettings?.exportConfig.scale).toBe(2);
    expect(parsed.printSettings?.batchQty).toBe(999);
    expect(parsed.printSettings?.config.paperWidthMm).toBe(210);
    expect(parsed.printSettings?.config.gapHorizontalMm).toBe(3.5);
    expect(parsed.printSettings?.config.gapVerticalMm).toBe(3.5);
    expect(parsed.adjustedCount).toBeGreaterThanOrEqual(6);
    expect(parsed.adjustedFields).toContain("uiSettings.selectedFormat");
    expect(parsed.adjustedFields).toContain("printSettings.config.paperWidthMm");
  });
});
