/**
 * Pure parser: AWS Textract AnalyzeExpense response -> Nexali's
 * ParsedReceiptResult shape (src/lib/receiptParser.ts).
 *
 * Ported from the receipt-scanner project's Python Lambda
 * (Backend/lambda_s3_textract.py: parse_summaryfields /
 * parse_lineitemgroups) and extended for what Split Expenses needs:
 * integer cents instead of raw strings, quantities, an ISO purchase date,
 * and tax/tip/fee/discount rows reported separately from splittable items.
 *
 * No Deno or browser APIs here -- imported by the scan-receipt Edge
 * Function and unit-tested directly by Vitest.
 */

// ---- Minimal Textract response types (only the fields read here) ----

type TextractText = { Text?: string; Confidence?: number };

export type TextractExpenseField = {
  Type?: TextractText;
  LabelDetection?: TextractText;
  ValueDetection?: TextractText;
  GroupProperties?: { Types?: string[] }[];
};

export type TextractExpenseDocument = {
  SummaryFields?: TextractExpenseField[];
  LineItemGroups?: { LineItems?: { LineItemExpenseFields?: TextractExpenseField[] }[] }[];
};

export type TextractAnalyzeExpenseResponse = {
  ExpenseDocuments?: TextractExpenseDocument[];
};

// ---- Output shape (must match src/lib/receiptParser.ts ParsedReceiptResult) ----

export type ScannedReceiptItem = { name: string; quantity: number; totalCents: number };
export type ScannedReceiptExtraRow = { label: string; amountCents: number };
export type ScannedReceipt = {
  merchant: string | null;
  purchaseDate: string | null;
  items: ScannedReceiptItem[];
  extraRows: ScannedReceiptExtraRow[];
  totalCents: number;
};

export class NoReceiptDataError extends Error {
  constructor() {
    super("No receipt data found in image.");
    this.name = "NoReceiptDataError";
  }
}

const MAX_NAME_LENGTH = 120;
const MAX_ITEMS = 200;

// ---- Value parsers ----

/**
 * "$1,234.50" -> 123450, "3.00-" / "(3.00)" / "-3.00" -> -300.
 * Returns null for anything that isn't an unambiguous money amount.
 */
export function parseMoneyToCents(raw: string | undefined | null): number | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s) return null;

  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  // "-$3.00", "$-3.00" (minus before the first digit) or "3.00-" (trailing minus).
  if (/^[^\d]*[-−]/.test(s) || /-\s*$/.test(s)) {
    negative = true;
  }

  // Drop currency symbols/codes, signs and spaces; keep digits, '.' and ','.
  s = s.replace(/[^\d.,]/g, "");
  // Thousands separators: "1,234.50" -> "1234.50". A lone "12,50" is ambiguous
  // across locales, so a comma followed by exactly 2 trailing digits with no
  // '.' is treated as a decimal comma.
  if (!s.includes(".") && /^\d+,\d{2}$/.test(s)) {
    s = s.replace(",", ".");
  } else {
    s = s.replace(/,/g, "");
  }

  if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  if (!Number.isFinite(cents)) return null;
  return negative ? -cents : cents;
}

export function parseQuantity(raw: string | undefined | null): number {
  if (typeof raw !== "string") return 1;
  const match = raw.replace(/,/g, "").match(/\d+(\.\d+)?/);
  if (!match) return 1;
  const n = Math.round(parseFloat(match[0]));
  return Number.isFinite(n) && n >= 1 && n <= 999 ? n : 1;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function isoDate(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Receipt date text -> ISO yyyy-mm-dd, or null. Numeric dates are read
 * month-first (US receipts) unless the first part can only be a day.
 */
export function parseReceiptDate(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();

  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);

  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    const a = +m[1];
    const b = +m[2];
    const y = +m[3];
    if (m[3].length === 3) return null;
    return a > 12 && b <= 12 ? isoDate(y, b, a) : isoDate(y, a, b);
  }

  // "jan 5, 2024" / "january 5 2024"
  m = s.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2,4})/);
  if (m && MONTHS[m[1]]) return isoDate(+m[3], MONTHS[m[1]], +m[2]);

  // "5 jan 2024" / "05-jan-24"
  m = s.match(/(\d{1,2})[\s-]+([a-z]{3})[a-z]*\.?[\s,-]+(\d{2,4})/);
  if (m && MONTHS[m[2]]) return isoDate(+m[3], MONTHS[m[2]], +m[1]);

  return null;
}

export function cleanText(raw: string | undefined | null): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
}

// ---- Field helpers ----

function fieldType(f: TextractExpenseField): string {
  return f.Type?.Text ?? "";
}

function fieldValue(f: TextractExpenseField): string {
  return f.ValueDetection?.Text ?? "";
}

function confidence(f: TextractExpenseField): number {
  return f.ValueDetection?.Confidence ?? 0;
}

function hasGroup(f: TextractExpenseField, group: string): boolean {
  return (f.GroupProperties ?? []).some((g) => (g.Types ?? []).includes(group));
}

/** Highest-confidence field of the given type with a parseable money value. */
function bestMoney(fields: TextractExpenseField[], type: string): number | null {
  let best: { cents: number; conf: number } | null = null;
  for (const f of fields) {
    if (fieldType(f) !== type) continue;
    const cents = parseMoneyToCents(fieldValue(f));
    if (cents === null) continue;
    if (!best || confidence(f) > best.conf) best = { cents, conf: confidence(f) };
  }
  return best ? best.cents : null;
}

/** Summary-field types reported as non-splittable extra rows, in display order. */
const EXTRA_ROW_TYPES: { type: string; label: string; sign: 1 | -1 }[] = [
  { type: "TAX", label: "Tax", sign: 1 },
  { type: "GRATUITY", label: "Tip", sign: 1 },
  { type: "SERVICE_CHARGE", label: "Service charge", sign: 1 },
  { type: "DISCOUNT", label: "Discount", sign: -1 },
];

function parseExtraRows(fields: TextractExpenseField[]): ScannedReceiptExtraRow[] {
  const rows: ScannedReceiptExtraRow[] = [];
  for (const { type, label, sign } of EXTRA_ROW_TYPES) {
    // A receipt can print several tax lines (e.g. state + city); keep each,
    // but drop exact duplicates Textract sometimes reports twice.
    const seen = new Set<string>();
    for (const f of fields) {
      if (fieldType(f) !== type) continue;
      const cents = parseMoneyToCents(fieldValue(f));
      if (cents === null || cents === 0) continue;
      const printedLabel = cleanText(f.LabelDetection?.Text);
      const key = `${printedLabel}|${cents}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ label: printedLabel || label, amountCents: sign * Math.abs(cents) });
    }
  }
  return rows;
}

function parseMerchant(fields: TextractExpenseField[]): string | null {
  const vendorName = fields.find((f) => fieldType(f) === "VENDOR_NAME" && cleanText(fieldValue(f)));
  if (vendorName) return cleanText(fieldValue(vendorName));
  const vendorGroupName = fields.find(
    (f) => fieldType(f) === "NAME" && hasGroup(f, "VENDOR") && cleanText(fieldValue(f))
  );
  return vendorGroupName ? cleanText(fieldValue(vendorGroupName)) : null;
}

function parseDate(fields: TextractExpenseField[]): string | null {
  for (const f of fields) {
    if (fieldType(f) !== "INVOICE_RECEIPT_DATE") continue;
    const iso = parseReceiptDate(fieldValue(f));
    if (iso) return iso;
  }
  return null;
}

type ParsedLines = { items: ScannedReceiptItem[]; negativeRows: ScannedReceiptExtraRow[] };

function parseLineItems(doc: TextractExpenseDocument): ParsedLines {
  const items: ScannedReceiptItem[] = [];
  const negativeRows: ScannedReceiptExtraRow[] = [];

  for (const group of doc.LineItemGroups ?? []) {
    for (const line of group.LineItems ?? []) {
      let name = "";
      let price: number | null = null;
      let unitPrice: number | null = null;
      let quantityRaw: string | null = null;

      for (const f of line.LineItemExpenseFields ?? []) {
        switch (fieldType(f)) {
          case "ITEM":
            name = cleanText(fieldValue(f));
            break;
          case "PRICE":
            price = parseMoneyToCents(fieldValue(f));
            break;
          case "UNIT_PRICE":
            unitPrice = parseMoneyToCents(fieldValue(f));
            break;
          case "QUANTITY":
            quantityRaw = fieldValue(f);
            break;
        }
      }

      const quantity = parseQuantity(quantityRaw);
      // PRICE is the line total; fall back to unit price x quantity.
      const total = price ?? (unitPrice !== null ? unitPrice * quantity : null);
      if (!name || total === null || total === 0) continue;

      if (total < 0) {
        // Coupons/discount lines printed among the items aren't splittable items.
        negativeRows.push({ label: name, amountCents: total });
      } else if (items.length < MAX_ITEMS) {
        items.push({ name, quantity, totalCents: total });
      }
    }
  }
  return { items, negativeRows };
}

function parseDocument(doc: TextractExpenseDocument): ScannedReceipt {
  const fields = doc.SummaryFields ?? [];
  const { items, negativeRows } = parseLineItems(doc);
  const extraRows = [...parseExtraRows(fields), ...negativeRows];

  const computed =
    items.reduce((s, i) => s + i.totalCents, 0) + extraRows.reduce((s, r) => s + r.amountCents, 0);
  const printedTotal = bestMoney(fields, "TOTAL") ?? bestMoney(fields, "AMOUNT_PAID") ?? bestMoney(fields, "AMOUNT_DUE");

  return {
    merchant: parseMerchant(fields),
    purchaseDate: parseDate(fields),
    items,
    extraRows,
    totalCents: printedTotal !== null && printedTotal > 0 ? printedTotal : Math.max(computed, 0),
  };
}

/**
 * One uploaded image -> one receipt. If Textract finds several expense
 * documents, the one with the most line items wins (matching the Split
 * Expenses UI, which shows one receipt card per uploaded image).
 *
 * @throws NoReceiptDataError when no document yields any line item or total.
 */
export function parseAnalyzeExpense(response: TextractAnalyzeExpenseResponse): ScannedReceipt {
  const docs = Array.isArray(response?.ExpenseDocuments) ? response.ExpenseDocuments : [];
  let best: ScannedReceipt | null = null;
  for (const doc of docs) {
    const parsed = parseDocument(doc);
    if (!best || parsed.items.length > best.items.length) best = parsed;
  }
  if (!best || (best.items.length === 0 && best.totalCents === 0)) {
    throw new NoReceiptDataError();
  }
  return best;
}
