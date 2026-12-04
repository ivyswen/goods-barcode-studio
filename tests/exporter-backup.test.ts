import { describe, expect, it } from "vitest";
import {
  buildBatchExportFiles,
  escapeCsvCell,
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

  it("orchestrates batch SVG export with collision disambiguation and manifests without duplicate blobs", async () => {
    const result = await buildBatchExportFiles(
      [
        {
          id: "1",
          name: "测试商品",
          value: "6921234567890",
          format: "EAN13",
          svg: "<svg width=\"100\" height=\"50\"></svg>",
          createdAt: "2026-01-01",
        },
        {
          id: "2",
          name: "测试商品",
          value: "6921234567890",
          format: "EAN13",
          svg: "<svg width=\"100\" height=\"50\"></svg>",
          createdAt: "2026-01-01",
        },
      ],
      {
        format: "svg",
        scale: 2,
        namingPattern: "name-code",
        includeCsv: true,
        includeJson: true,
        backgroundColor: "#ffffff",
      }
    );

    expect(result.renamedCount).toBe(1);
    expect(result.files.map((f) => f.fileName)).toEqual([
      "测试商品_6921234567890.svg",
      "测试商品_6921234567890_2.svg",
      "商品条形码清单.csv",
      "清单数据.json",
    ]);
    expect(result.files[0].blob).toBeUndefined();
    expect(result.manifestEntries.length).toBe(2);
  });
});

describe("backup schema validation & migration", () => {
  it("rejects arbitrary JSON lacking app/version, incompatible major version, or valid sections", () => {
    expect(() => parseAndValidateBackup("{}")).toThrow();
    expect(() => parseAndValidateBackup('{"foo":"bar"}')).toThrow();
    expect(() => parseAndValidateBackup(JSON.stringify({ app: "other", version: "0.1.2", uiSettings: {} }))).toThrow();
    expect(() => parseAndValidateBackup(JSON.stringify({ app: APP_ID, version: "0.1.2" }))).toThrow();
    expect(() =>
      parseAndValidateBackup(JSON.stringify({ app: APP_ID, version: "1.0.0", uiSettings: {} }))
    ).toThrow(/主版本号/);
  });

  it("sanitizes injected colors/numbers, migrates legacy gapMm, and reports adjusted count", () => {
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
          gapMm: 3.5,
          cols: 3,
          rows: 7,
        },
      },
    });

    const parsed = parseAndValidateBackup(raw);
    expect(parsed.uiSettings?.selectedFormat).toBe("auto");
    expect(parsed.uiSettings?.barWidth).toBe(4);
    expect(parsed.uiSettings?.lineColor).toBe("#111827");
    expect(parsed.uiSettings?.autoCheckUpdate).toBe(false);
    expect(parsed.uiSettings?.exportConfig.scale).toBe(2);
    expect(parsed.printSettings?.batchQty).toBe(999);
    expect(parsed.printSettings?.config.gapHorizontalMm).toBe(3.5);
    expect(parsed.printSettings?.config.gapVerticalMm).toBe(3.5);
    expect(parsed.adjustedCount).toBeGreaterThanOrEqual(5);
    expect(parsed.adjustedFields).toContain("uiSettings.selectedFormat");
  });
});
