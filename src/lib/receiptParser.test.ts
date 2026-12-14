import { describe, it, expect, vi, beforeEach } from "vitest";
import { FunctionsHttpError } from "@supabase/supabase-js";

const invokeMock = vi.fn();
vi.mock("../supabaseClient", () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invokeMock(...args) } },
}));

const prepareMock = vi.fn();
vi.mock("./receiptImage", () => ({
  prepareReceiptImage: (...args: unknown[]) => prepareMock(...args),
}));

import { parseReceiptImage, toParsedReceiptResult, todayIso } from "./receiptParser";

const validResponse = {
  merchant: "Wendy's",
  purchaseDate: "2024-03-05",
  items: [
    { name: "Baconator", quantity: 1, totalCents: 850 },
    { name: "Fries", quantity: 2, totalCents: 650 },
  ],
  extraRows: [{ label: "Sales Tax", amountCents: 145 }],
  totalCents: 1645,
};

describe("parseReceiptImage", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    prepareMock.mockReset();
    prepareMock.mockImplementation(async (f: File) => f);
  });

  it("uploads the prepared image to scan-receipt as multipart form data", async () => {
    const original = new File(["heic"], "IMG_1.HEIC", { type: "image/heic" });
    const prepared = new File(["jpg"], "IMG_1.jpg", { type: "image/jpeg" });
    prepareMock.mockResolvedValue(prepared);
    invokeMock.mockResolvedValue({ data: validResponse, error: null });

    const result = await parseReceiptImage(original);

    expect(prepareMock).toHaveBeenCalledWith(original);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [name, options] = invokeMock.mock.calls[0];
    expect(name).toBe("scan-receipt");
    const body = (options as { body: FormData }).body;
    expect(body).toBeInstanceOf(FormData);
    const sent = body.get("file") as File;
    expect(sent.name).toBe("IMG_1.jpg");
    expect(sent.type).toBe("image/jpeg");
    expect(result).toEqual(validResponse);
  });

  it("defaults a missing purchase date to today so the split can be submitted", async () => {
    invokeMock.mockResolvedValue({ data: { ...validResponse, purchaseDate: null }, error: null });

    const result = await parseReceiptImage(new File(["x"], "r.jpg", { type: "image/jpeg" }));

    expect(result.purchaseDate).toBe(todayIso());
    expect(result.purchaseDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("todayIso uses the local calendar day", () => {
    expect(todayIso(new Date(2024, 0, 5, 23, 59))).toBe("2024-01-05");
  });

  it("surfaces the function's own safe error message", async () => {
    const response = new Response(JSON.stringify({ error: "You've reached today's receipt scan limit. Try again tomorrow." }), {
      status: 429,
    });
    invokeMock.mockResolvedValue({ data: null, error: new FunctionsHttpError(response) });

    await expect(parseReceiptImage(new File(["x"], "r.jpg", { type: "image/jpeg" }))).rejects.toThrow(/scan limit/);
  });

  it("falls back to a generic message for network/relay errors", async () => {
    invokeMock.mockResolvedValue({ data: null, error: new Error("Failed to send a request to the Edge Function") });

    await expect(parseReceiptImage(new File(["x"], "r.jpg", { type: "image/jpeg" }))).rejects.toThrow(
      "Couldn't scan this receipt. Please try again."
    );
  });

  it("propagates image-preparation errors without calling the function", async () => {
    prepareMock.mockRejectedValue(new Error("Couldn't open this HEIC photo. Try exporting it as a JPG."));

    await expect(parseReceiptImage(new File(["x"], "r.heic"))).rejects.toThrow(/HEIC/);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("toParsedReceiptResult", () => {
  it("accepts a valid response unchanged", () => {
    expect(toParsedReceiptResult(validResponse)).toEqual(validResponse);
  });

  it("drops malformed items/rows and normalizes merchant/date", () => {
    const result = toParsedReceiptResult({
      merchant: "  ",
      purchaseDate: "March 5",
      items: [
        { name: "Ok", quantity: 1, totalCents: 100 },
        { name: "", quantity: 1, totalCents: 100 },
        { name: "Fraction", quantity: 1, totalCents: 1.5 },
        { name: "Zero", quantity: 1, totalCents: 0 },
        { name: "NoQty", quantity: 0, totalCents: 100 },
        null,
      ],
      extraRows: [{ label: "Tax", amountCents: 10 }, { label: "Bad", amountCents: "10" }],
      totalCents: 110,
    });
    expect(result).toEqual({
      merchant: null,
      purchaseDate: null,
      items: [{ name: "Ok", quantity: 1, totalCents: 100 }],
      extraRows: [{ label: "Tax", amountCents: 10 }],
      totalCents: 110,
    });
  });

  it.each([null, "x", {}, { items: [], extraRows: [] }, { items: [], extraRows: [], totalCents: 1.2 }])(
    "rejects a malformed response: %j",
    (data) => {
      expect(() => toParsedReceiptResult(data)).toThrow("Couldn't scan this receipt. Please try again.");
    }
  );
});
