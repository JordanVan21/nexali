import { describe, it, expect } from "vitest";
import {
  NoReceiptDataError,
  cleanText,
  parseAnalyzeExpense,
  parseMoneyToCents,
  parseQuantity,
  parseReceiptDate,
  type TextractExpenseField,
} from "./textractExpense";

function field(type: string, value: string, extra: Partial<TextractExpenseField> & { confidence?: number } = {}): TextractExpenseField {
  const { confidence, ...rest } = extra;
  return { Type: { Text: type }, ValueDetection: { Text: value, Confidence: confidence ?? 99 }, ...rest };
}

function line(fields: TextractExpenseField[]) {
  return { LineItemExpenseFields: fields };
}

describe("parseMoneyToCents", () => {
  it.each([
    ["$12.50", 1250],
    ["12.5", 1250],
    ["12", 1200],
    ["$1,234.56", 123456],
    [".99", 99],
    ["USD 4.00", 400],
    ["12,50", 1250],
    ["-3.00", -300],
    ["$-3.00", -300],
    ["3.00-", -300],
    ["(3.00)", -300],
  ])("%s -> %i", (raw, cents) => {
    expect(parseMoneyToCents(raw)).toBe(cents);
  });

  it.each(["", "abc", "1.234", "12.5.0", "$", undefined, null])("rejects %s", (raw) => {
    expect(parseMoneyToCents(raw as string)).toBeNull();
  });
});

describe("parseQuantity", () => {
  it("parses numbers and defaults to 1", () => {
    expect(parseQuantity("2")).toBe(2);
    expect(parseQuantity("3 @")).toBe(3);
    expect(parseQuantity("1.0")).toBe(1);
    expect(parseQuantity("0.42 lb")).toBe(1);
    expect(parseQuantity("")).toBe(1);
    expect(parseQuantity(null)).toBe(1);
    expect(parseQuantity("100000")).toBe(1);
  });
});

describe("parseReceiptDate", () => {
  it.each([
    ["2024-03-05", "2024-03-05"],
    ["2024/3/5", "2024-03-05"],
    ["03/05/2024", "2024-03-05"],
    ["3/5/24", "2024-03-05"],
    ["25/12/2024", "2024-12-25"],
    ["Mar 5, 2024", "2024-03-05"],
    ["March 5th 2024", "2024-03-05"],
    ["5 Mar 2024", "2024-03-05"],
    ["05-MAR-24", "2024-03-05"],
    ["Date: 12/31/2023 14:05", "2023-12-31"],
  ])("%s -> %s", (raw, iso) => {
    expect(parseReceiptDate(raw)).toBe(iso);
  });

  it.each(["", "not a date", "02/30/2024", "13/13/2024", "1/1/1899", null])("rejects %s", (raw) => {
    expect(parseReceiptDate(raw as string)).toBeNull();
  });
});

describe("cleanText", () => {
  it("collapses whitespace and caps length", () => {
    expect(cleanText("  BACON\nATOR  ")).toBe("BACON ATOR");
    expect(cleanText("x".repeat(500))).toHaveLength(120);
  });
});

describe("parseAnalyzeExpense", () => {
  it("maps a full receipt to the ParsedReceiptResult shape", () => {
    const result = parseAnalyzeExpense({
      ExpenseDocuments: [
        {
          SummaryFields: [
            field("VENDOR_NAME", "Wendy's"),
            field("INVOICE_RECEIPT_DATE", "03/05/2024"),
            field("SUBTOTAL", "$17.75"),
            field("TAX", "$1.45", { LabelDetection: { Text: "Sales Tax" } }),
            field("TOTAL", "$19.20"),
          ],
          LineItemGroups: [
            {
              LineItems: [
                line([field("ITEM", "Baconator"), field("PRICE", "8.50")]),
                line([field("ITEM", "Fries"), field("QUANTITY", "2"), field("PRICE", "6.50")]),
                line([field("ITEM", "Frosty"), field("PRICE", "2.75")]),
              ],
            },
          ],
        },
      ],
    });

    expect(result).toEqual({
      merchant: "Wendy's",
      purchaseDate: "2024-03-05",
      items: [
        { name: "Baconator", quantity: 1, totalCents: 850 },
        { name: "Fries", quantity: 2, totalCents: 650 },
        { name: "Frosty", quantity: 1, totalCents: 275 },
      ],
      extraRows: [{ label: "Sales Tax", amountCents: 145 }],
      totalCents: 1920,
    });
  });

  it("reports tip, service charge and discounts as extra rows, not items", () => {
    const result = parseAnalyzeExpense({
      ExpenseDocuments: [
        {
          SummaryFields: [
            field("TAX", "1.00"),
            field("TAX", "1.00"), // exact duplicate is dropped
            field("TAX", "0.50", { LabelDetection: { Text: "City Tax" } }),
            field("GRATUITY", "2.00"),
            field("SERVICE_CHARGE", "1.25"),
            field("DISCOUNT", "3.00"),
            field("TOTAL", "21.75"),
          ],
          LineItemGroups: [
            {
              LineItems: [
                line([field("ITEM", "Latte"), field("PRICE", "10.00")]),
                line([field("ITEM", "Coupon"), field("PRICE", "-1.00")]),
                line([field("ITEM", "Croissant"), field("PRICE", "10.00")]),
              ],
            },
          ],
        },
      ],
    });

    expect(result.items.map((i) => i.name)).toEqual(["Latte", "Croissant"]);
    expect(result.extraRows).toEqual([
      { label: "Tax", amountCents: 100 },
      { label: "City Tax", amountCents: 50 },
      { label: "Tip", amountCents: 200 },
      { label: "Service charge", amountCents: 125 },
      { label: "Discount", amountCents: -300 },
      { label: "Coupon", amountCents: -100 },
    ]);
    expect(result.totalCents).toBe(2175);
  });

  it("uses unit price x quantity when the line total is missing", () => {
    const result = parseAnalyzeExpense({
      ExpenseDocuments: [
        {
          SummaryFields: [],
          LineItemGroups: [{ LineItems: [line([field("ITEM", "Eggs"), field("QUANTITY", "3"), field("UNIT_PRICE", "2.00")])] }],
        },
      ],
    });
    expect(result.items).toEqual([{ name: "Eggs", quantity: 3, totalCents: 600 }]);
  });

  it("skips unnamed, unpriced and zero-priced lines", () => {
    const result = parseAnalyzeExpense({
      ExpenseDocuments: [
        {
          LineItemGroups: [
            {
              LineItems: [
                line([field("PRICE", "1.00")]),
                line([field("ITEM", "No price")]),
                line([field("ITEM", "Free bag"), field("PRICE", "0.00")]),
                line([field("ITEM", "Bad price"), field("PRICE", "N/A")]),
                line([field("ITEM", "Milk"), field("PRICE", "4.50")]),
              ],
            },
          ],
        },
      ],
    });
    expect(result.items).toEqual([{ name: "Milk", quantity: 1, totalCents: 450 }]);
  });

  it("picks the highest-confidence TOTAL, then AMOUNT_PAID, then the computed sum", () => {
    const doc = (summary: TextractExpenseField[]) => ({
      ExpenseDocuments: [
        { SummaryFields: summary, LineItemGroups: [{ LineItems: [line([field("ITEM", "A"), field("PRICE", "5.00")])] }] },
      ],
    });

    expect(
      parseAnalyzeExpense(doc([field("TOTAL", "9.99", { confidence: 40 }), field("TOTAL", "5.40", { confidence: 95 })])).totalCents
    ).toBe(540);
    expect(parseAnalyzeExpense(doc([field("AMOUNT_PAID", "6.00")])).totalCents).toBe(600);
    expect(parseAnalyzeExpense(doc([field("TAX", "0.40")])).totalCents).toBe(540);
  });

  it("falls back to a NAME field in the VENDOR group for the merchant", () => {
    const result = parseAnalyzeExpense({
      ExpenseDocuments: [
        {
          SummaryFields: [field("NAME", "Corner Coffee", { GroupProperties: [{ Types: ["VENDOR"] }] }), field("TOTAL", "5.00")],
          LineItemGroups: [],
        },
      ],
    });
    expect(result.merchant).toBe("Corner Coffee");
    expect(result.purchaseDate).toBeNull();
  });

  it("chooses the document with the most line items", () => {
    const result = parseAnalyzeExpense({
      ExpenseDocuments: [
        { SummaryFields: [field("VENDOR_NAME", "Small"), field("TOTAL", "1.00")], LineItemGroups: [] },
        {
          SummaryFields: [field("VENDOR_NAME", "Big")],
          LineItemGroups: [{ LineItems: [line([field("ITEM", "X"), field("PRICE", "1.00")])] }],
        },
      ],
    });
    expect(result.merchant).toBe("Big");
  });

  it("throws NoReceiptDataError when nothing usable was found", () => {
    expect(() => parseAnalyzeExpense({ ExpenseDocuments: [] })).toThrow(NoReceiptDataError);
    expect(() => parseAnalyzeExpense({})).toThrow(NoReceiptDataError);
    expect(() =>
      parseAnalyzeExpense({ ExpenseDocuments: [{ SummaryFields: [field("VENDOR_NAME", "Only a name")], LineItemGroups: [] }] })
    ).toThrow(NoReceiptDataError);
  });
});
