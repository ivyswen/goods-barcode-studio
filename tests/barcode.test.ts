import { describe, expect, it } from "vitest";
import {
  AmbiguousTwelveDigitError,
  checksum,
  detectAutoFormat,
  isValidRetailChecksum,
  normalizeRetailValue,
  parseBatchText,
  resolveFormat,
} from "../src/utils/barcode";

describe("barcode checksum & retail normalization", () => {
  it("computes Modulo-10 check digits accurately for EAN-13, EAN-8, and UPC-A", () => {
    // 692123456789 -> 0
    expect(checksum("692123456789")).toBe(0);
    // 692123456790 -> 6
    expect(checksum("692123456790")).toBe(6);
    // Standard UPC-A 01234567890 -> 5
    expect(checksum("01234567890")).toBe(5);
    // Standard EAN-8 9638507 -> 4
    expect(checksum("9638507")).toBe(4);
  });

  it("validates and completes EAN-13, EAN-8, and UPC-A values", () => {
    expect(normalizeRetailValue("692123456789", "EAN13")).toBe("6921234567890");
    expect(normalizeRetailValue("6921234567890", "EAN13")).toBe("6921234567890");
    expect(normalizeRetailValue("01234567890", "UPC")).toBe("012345678905");
    expect(normalizeRetailValue("012345678905", "UPC")).toBe("012345678905");
    expect(normalizeRetailValue("9638507", "EAN8")).toBe("96385074");
    expect(normalizeRetailValue("96385074", "EAN8")).toBe("96385074");
    expect(isValidRetailChecksum("012345678905")).toBe(true);
    expect(isValidRetailChecksum("012345678900")).toBe(false);
  });

  it("rejects invalid retail codes and invalid check digits", () => {
    expect(() => normalizeRetailValue("6921234567891", "EAN13")).toThrow();
    expect(() => normalizeRetailValue("012345678909", "UPC")).toThrow();
    expect(() => normalizeRetailValue("12345", "EAN8")).toThrow();
    expect(() => normalizeRetailValue("ABC123456789", "EAN13")).toThrow();
    expect(() => normalizeRetailValue("   ", "CODE128")).toThrow();
  });
});

describe("auto format detection & 12-digit disambiguation", () => {
  it("routes 13 digits to EAN13, 11 digits to UPC, 7-8 digits to EAN8, and others to CODE128", () => {
    expect(resolveFormat("6921234567890", "auto")).toBe("EAN13");
    expect(resolveFormat("01234567890", "auto")).toBe("UPC");
    expect(resolveFormat("96385074", "auto")).toBe("EAN8");
    expect(resolveFormat("9638507", "auto")).toBe("EAN8");
    expect(resolveFormat("SKU-2026-01", "auto")).toBe("CODE128");
    expect(resolveFormat("123456", "auto")).toBe("CODE128");
  });

  it("flags 12-digit numeric input as ambiguous in auto mode unless preference is supplied", () => {
    const upcDetection = detectAutoFormat("012345678905");
    expect(upcDetection.status).toBe("ambiguous_12");
    if (upcDetection.status === "ambiguous_12") {
      expect(upcDetection.upcValid).toBe(true);
      expect(upcDetection.ean13Preview).toBe("0123456789050");
    }

    expect(() => resolveFormat("012345678905", "auto")).toThrow(AmbiguousTwelveDigitError);
    expect(resolveFormat("012345678905", "auto", "UPC")).toBe("UPC");
    expect(resolveFormat("692123456789", "auto", "EAN13")).toBe("EAN13");
  });
});

describe("parseBatchText", () => {
  it("handles leading comments/blank lines before header and quoted commas", () => {
    const input = [
      "",
      "# 注释行",
      "商品名称,条码",
      '"手冲咖啡豆, 250g",6921234567890',
      '"礼盒 ""旗舰版""";SKU-GIFT-01',
      "纯文本行\tSKU-TAB-02",
      "6921234567906",
    ].join("\n");

    const parsed = parseBatchText(input);
    expect(parsed.extraColumnLines).toEqual([]);
    expect(parsed.rows).toEqual([
      { name: "手冲咖啡豆, 250g", value: "6921234567890", line: 4, extraColumnsCount: 0 },
      { name: '礼盒 "旗舰版"', value: "SKU-GIFT-01", line: 5, extraColumnsCount: 0 },
      { name: "纯文本行", value: "SKU-TAB-02", line: 6, extraColumnsCount: 0 },
      { name: "商品-4", value: "6921234567906", line: 7, extraColumnsCount: 0 },
    ]);
  });

  it("records line numbers with extra columns instead of silently ignoring without warning", () => {
    const input = ["商品A,6921234567890,多余备注", "商品B,6921234567906"].join("\n");
    const parsed = parseBatchText(input);
    expect(parsed.extraColumnLines).toEqual([1]);
    expect(parsed.rows[0].extraColumnsCount).toBe(1);
    expect(parsed.rows[0].value).toBe("6921234567890");
  });
});
