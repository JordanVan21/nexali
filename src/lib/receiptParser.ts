/**
 * Receipt image -> structured receipt data.
 *
 * Calls the scan-receipt Supabase Edge Function, which runs AWS Textract
 * AnalyzeExpense (ported from the receipt-scanner project's Lambda) and
 * returns this module's ParsedReceiptResult shape. Callers
 * (useSplitExpensesState.ts) depend only on parseReceiptImage()'s
 * signature and the types below.
 *
 * The image is resized/converted in the browser first (receiptImage.ts),
 * sent once, and never stored server-side.
 */
import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "../supabaseClient";
import { prepareReceiptImage } from "./receiptImage";

export type ParsedReceiptItem = {
  name: string;
  quantity: number;
  totalCents: number;
};

export type ParsedReceiptExtraRow = {
  label: string;
  amountCents: number;
};

export type ParsedReceiptResult = {
  merchant: string | null;
  /** ISO yyyy-mm-dd. parseReceiptImage() falls back to today when no date was detected; null only from toParsedReceiptResult(). */
  purchaseDate: string | null;
  items: ParsedReceiptItem[];
  extraRows: ParsedReceiptExtraRow[];
  /** The full receipt total (items + extraRows) as printed on the receipt. */
  totalCents: number;
};

const GENERIC_ERROR = "Couldn't scan this receipt. Please try again.";

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

/** Runtime check of the Edge Function's response; never trust its shape blindly. */
export function toParsedReceiptResult(data: unknown): ParsedReceiptResult {
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d !== "object" || !Array.isArray(d.items) || !Array.isArray(d.extraRows) || !isInt(d.totalCents)) {
    throw new Error(GENERIC_ERROR);
  }

  const items: ParsedReceiptItem[] = [];
  for (const raw of d.items as unknown[]) {
    const i = raw as Record<string, unknown>;
    if (i && typeof i.name === "string" && i.name.trim() && isInt(i.quantity) && i.quantity > 0 && isInt(i.totalCents) && i.totalCents > 0) {
      items.push({ name: i.name, quantity: i.quantity, totalCents: i.totalCents });
    }
  }

  const extraRows: ParsedReceiptExtraRow[] = [];
  for (const raw of d.extraRows as unknown[]) {
    const r = raw as Record<string, unknown>;
    if (r && typeof r.label === "string" && isInt(r.amountCents)) {
      extraRows.push({ label: r.label, amountCents: r.amountCents });
    }
  }

  return {
    merchant: typeof d.merchant === "string" && d.merchant.trim() ? d.merchant : null,
    purchaseDate: typeof d.purchaseDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.purchaseDate) ? d.purchaseDate : null,
    items,
    extraRows,
    totalCents: d.totalCents as number,
  };
}

/** The function's own { error } message is already user-safe; anything else gets a generic one. */
async function errorMessage(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    try {
      const body = await (error.context as Response).json();
      if (body && typeof body.error === "string" && body.error) return body.error;
    } catch {
      // fall through
    }
  }
  return GENERIC_ERROR;
}

export async function parseReceiptImage(file: File): Promise<ParsedReceiptResult> {
  const prepared = await prepareReceiptImage(file);

  const form = new FormData();
  form.append("file", prepared, prepared.name);

  const { data, error } = await supabase.functions.invoke("scan-receipt", { body: form });
  if (error) throw new Error(await errorMessage(error));

  const result = toParsedReceiptResult(data);
  // Split Expenses has no date input and submit_split_expense() requires a
  // receipt date, so a receipt whose printed date couldn't be read defaults
  // to today (the scan is usually done right after the purchase).
  return { ...result, purchaseDate: result.purchaseDate ?? todayIso() };
}

/** Today's date, ISO yyyy-mm-dd, in the browser's local calendar day. */
export function todayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
