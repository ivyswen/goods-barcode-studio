import { describe, expect, it } from "vitest";
import {
  LABEL_PRESETS,
  PAPER_DIMENSIONS,
  PRINT_LIMITS,
  checkLabelScannability,
  evaluatePrintGate,
  generatePrintStyle,
  paginatePrintItems,
  validateSheetLayout,
  type PrintOptions,
} from "../src/utils/printer";
import { DEFAULT_PRINT_CONFIG } from "../src/utils/backup";

function makeSheetOptions(presetId: string): PrintOptions {
  const preset = LABEL_PRESETS.find((p) => p.id === presetId)!;
  return {
    ...DEFAULT_PRINT_CONFIG,
    presetId: preset.id,
    category: preset.category,
    sheetType: preset.sheetType ?? "A4",
    paperWidthMm: preset.paperWidthMm ?? PAPER_DIMENSIONS.A4.widthMm,
    paperHeightMm: preset.paperHeightMm ?? PAPER_DIMENSIONS.A4.heightMm,
    widthMm: preset.widthMm,
    heightMm: preset.heightMm,
    cols: preset.cols ?? 1,
    rows: preset.rows ?? 1,
    gapHorizontalMm: preset.gapHorizontalMm ?? 0,
    gapVerticalMm: preset.gapVerticalMm ?? 0,
    paddingMm: preset.labelPaddingMm ?? 2,
    pageMarginTopMm: preset.pageMarginTopMm ?? 0,
    pageMarginLeftMm: preset.pageMarginLeftMm ?? 0,
  };
}

describe("sheet presets and layout validation", () => {
  it("validates A4-21 with separate horizontal/vertical gaps (2.5mm / 0mm)", () => {
    const opts = makeSheetOptions("a4-21-3x7");
    expect(opts.gapHorizontalMm).toBe(2.5);
    expect(opts.gapVerticalMm).toBe(0);

    const validation = validateSheetLayout(opts);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.requiredHeightMm).toBeCloseTo(296.9, 1);
    expect(validation.requiredWidthMm).toBeCloseTo(209.9, 1);
  });

  it("validates independent explicit sheet geometry without reading dimensions from presets", () => {
    const customA4: PrintOptions = {
      ...DEFAULT_PRINT_CONFIG,
      presetId: "custom",
      category: "sheet",
      sheetType: "A4",
      paperWidthMm: 210,
      paperHeightMm: 297,
      widthMm: 60,
      heightMm: 40,
      cols: 3,
      rows: 6,
      gapHorizontalMm: 5,
      gapVerticalMm: 4,
      pageMarginTopMm: 10,
      pageMarginLeftMm: 8,
      paddingMm: 2,
    };
    const res = validateSheetLayout(customA4);
    expect(res.valid).toBe(true);
    // 8*2 + 3*60 + 2*5 = 206 <= 210; 10*2 + 6*40 + 5*4 = 280 <= 297
    expect(res.requiredWidthMm).toBe(206);
    expect(res.requiredHeightMm).toBe(280);
  });

  it("validates all built-in sheet presets against independent ISO paper dimensions", () => {
    const isoBounds: Record<"A4" | "A5", { w: number; h: number }> = {
      A4: { w: 210, h: 297 },
      A5: { w: 148, h: 210 },
    };
    for (const preset of LABEL_PRESETS.filter((p) => p.category === "sheet")) {
      const opts = makeSheetOptions(preset.id);
      const expectedPaper = isoBounds[opts.sheetType as "A4" | "A5"];
      expect(opts.paperWidthMm).toBe(expectedPaper.w);
      expect(opts.paperHeightMm).toBe(expectedPaper.h);
      const validation = validateSheetLayout(opts);
      expect(validation.valid).toBe(true);
    }
  });

  it("rejects sheet layouts exceeding PRINT_LIMITS so validation matches CSS generation", () => {
    const opts = makeSheetOptions("a4-24-3x8");
    opts.paperWidthMm = 500;
    opts.widthMm = 10;
    opts.cols = PRINT_LIMITS.cols.max + 5;
    const validation = validateSheetLayout(opts);
    expect(validation.valid).toBe(false);
    expect(validation.errors.some((e) => e.includes("拼版列数"))).toBe(true);
  });

  it("rejects sheet layouts that exceed paper dimensions", () => {
    const opts = makeSheetOptions("a4-21-3x7");
    opts.gapVerticalMm = 2.5; // 296.9 + 15 = 311.9 > 297
    const validation = validateSheetLayout(opts);
    expect(validation.valid).toBe(false);
    expect(validation.errors.length).toBeGreaterThan(0);
  });
});

describe("print CSS generation & pagination", () => {
  it("generates separate column-gap/row-gap, uses dynamic paper dimensions, and skips trailing page break", () => {
    const a5Opts = makeSheetOptions("a5-8-2x4");
    const css = generatePrintStyle(a5Opts);

    expect(css).toContain("size: 148mm 210mm;");
    expect(css).toContain("column-gap: 6mm;");
    expect(css).toContain("row-gap: 4mm;");
    expect(css).toContain(".print-page:last-child");
    expect(css).toContain("break-after: auto !important;");
  });

  it("safely handles invalid or zero page capacities in paginatePrintItems", () => {
    expect(paginatePrintItems([], 5)).toEqual([]);
    expect(paginatePrintItems([1, 2, 3], 0)).toEqual([]);
    expect(paginatePrintItems([1, 2, 3], -2)).toEqual([]);
    expect(paginatePrintItems([1, 2, 3, 4, 5], 2.9)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe("scannability verification", () => {
  it("flags overly narrow X-dimension barcodes on small labels while passing adequately sized ones", () => {
    const roll40 = makeSheetOptions("roll-40x30");
    const criticalIssues = checkLabelScannability(
      [
        {
          id: "long-code",
          name: "超长物料码",
          value: "SKU-WAREHOUSE-2026-LONG-00012345",
          svgWidthPx: 500,
          svgHeightPx: 112,
          barWidthPx: 2,
        },
      ],
      roll40
    );
    expect(criticalIssues.some((i) => i.itemId === "long-code" && i.severity === "critical")).toBe(true);

    const roll60 = makeSheetOptions("roll-60x40");
    const okIssues = checkLabelScannability(
      [
        {
          id: "short-ean",
          name: "短编码",
          value: "6921234567890",
          svgWidthPx: 210,
          svgHeightPx: 112,
          barWidthPx: 2,
        },
      ],
      roll60
    );
    expect(okIssues).toEqual([]);
  });

  it("enforces print gate across modal open state, label count, layout validity, limits, and critical confirmation", () => {
    const base = {
      isOpen: true,
      totalLabelsCount: 5,
      layoutValid: true,
      isOverPrintLimit: false,
      criticalIssuesCount: 0,
      confirmCriticalScannability: false,
    };

    expect(evaluatePrintGate(base)).toBe(true);
    expect(evaluatePrintGate({ ...base, isOpen: false })).toBe(false);
    expect(evaluatePrintGate({ ...base, totalLabelsCount: 0 })).toBe(false);
    expect(evaluatePrintGate({ ...base, layoutValid: false })).toBe(false);
    expect(evaluatePrintGate({ ...base, isOverPrintLimit: true })).toBe(false);
    expect(evaluatePrintGate({ ...base, criticalIssuesCount: 1, confirmCriticalScannability: false })).toBe(false);
    expect(evaluatePrintGate({ ...base, criticalIssuesCount: 1, confirmCriticalScannability: true })).toBe(true);
  });
});
