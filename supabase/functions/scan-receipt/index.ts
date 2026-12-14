/// <reference lib="deno.ns" />
/**
 * scan-receipt: receipt image -> structured receipt data via AWS Textract
 * AnalyzeExpense.
 *
 * Adapted from the receipt-scanner project's AWS pipeline (S3 presigned
 * upload -> GuardDuty -> Lambda -> Textract -> WebSocket push). In Nexali
 * the same Textract call runs synchronously inside one authenticated Edge
 * Function instead, so no S3 bucket, API Gateway or WebSocket is needed:
 *
 *   browser --(multipart image, user JWT)--> scan-receipt --(Bytes)--> Textract
 *           <------------- ParsedReceiptResult JSON ----------------
 *
 * The image is held in memory only for this request and never stored.
 *
 * Required secrets (`supabase secrets set ...`):
 *   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY  -- an IAM user/role allowed
 *                                                only textract:AnalyzeExpense
 *   AWS_REGION                                 -- e.g. us-west-2 (default us-east-1)
 *   ALLOWED_ORIGINS                            -- same as delete-user
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { AwsClient } from "npm:aws4fetch@1.0.20";
import { NoReceiptDataError, parseAnalyzeExpense } from "../_shared/textractExpense.ts";

const EXTRA_ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
const ALLOWED_ORIGINS = [...EXTRA_ALLOWED_ORIGINS, ...DEV_ORIGINS];

/** Textract's synchronous API accepts larger files, but the client already downscales receipts well below this. */
const MAX_BYTES = 5 * 1024 * 1024;

function corsHeaders(origin: string | null): HeadersInit {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
    Vary: "Origin",
  };
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function json(status: number, body: unknown, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin) },
  });
}

/** Safe, generic client-facing message; the real detail is logged server-side only. */
function safeError(status: number, message: string, origin: string | null, logDetail?: unknown) {
  if (logDetail !== undefined) console.error(`[scan-receipt] ${message}:`, logDetail);
  return json(status, { error: message }, origin);
}

/** Only JPEG and PNG are accepted -- checked by magic bytes, not the client-declared type. */
function sniffImageType(bytes: Uint8Array): "jpeg" | "png" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "png";
  }
  return null;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Textract errors that mean "this image can't be read", as opposed to a server/config problem. */
const UNREADABLE_DOCUMENT_ERRORS = [
  "UnsupportedDocumentException",
  "BadDocumentException",
  "DocumentTooLargeException",
  "InvalidParameterException",
];
const THROTTLING_ERRORS = ["ThrottlingException", "ProvisionedThroughputExceededException", "LimitExceededException"];

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") {
    return safeError(405, "Method not allowed", origin);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const awsAccessKeyId = Deno.env.get("AWS_ACCESS_KEY_ID");
    const awsSecretAccessKey = Deno.env.get("AWS_SECRET_ACCESS_KEY");
    const awsRegion = Deno.env.get("AWS_REGION") ?? "us-east-1";

    // 1) Verify the caller from their own JWT.
    const authHeader = req.headers.get("Authorization") ?? "";
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: authData, error: authErr } = await userClient.auth.getUser();
    if (authErr || !authData?.user) {
      return safeError(401, "Unauthorized", origin, authErr?.message);
    }

    if (!awsAccessKeyId || !awsSecretAccessKey) {
      return safeError(503, "Receipt scanning isn't configured yet.", origin, "missing AWS credentials");
    }

    // 2) Validate the upload before spending quota or calling Textract.
    let file: File | null = null;
    try {
      const form = await req.formData();
      const value = form.get("file");
      file = value instanceof File ? value : null;
    } catch (e) {
      return safeError(400, "Upload a receipt image.", origin, e);
    }
    if (!file || file.size === 0) {
      return safeError(400, "Upload a receipt image.", origin);
    }
    if (file.size > MAX_BYTES) {
      return safeError(413, "This image is too large. Try a smaller photo.", origin);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!sniffImageType(bytes)) {
      return safeError(415, "Only JPG and PNG receipt images can be scanned.", origin);
    }

    // 3) Per-user daily quota (atomic, enforced in SQL; identity from auth.uid()).
    const { data: quota, error: quotaErr } = await userClient.rpc("consume_receipt_scan_quota");
    if (quotaErr) {
      return safeError(500, "Couldn't scan this receipt. Please try again.", origin, quotaErr.message);
    }
    if (!quota?.allowed) {
      return safeError(429, "You've reached today's receipt scan limit. Try again tomorrow.", origin);
    }

    // 4) Textract AnalyzeExpense (synchronous, document bytes inline).
    const aws = new AwsClient({
      accessKeyId: awsAccessKeyId,
      secretAccessKey: awsSecretAccessKey,
      region: awsRegion,
      service: "textract",
      retries: 2,
    });
    const textractRes = await aws.fetch(`https://textract.${awsRegion}.amazonaws.com/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "Textract.AnalyzeExpense",
      },
      body: JSON.stringify({ Document: { Bytes: toBase64(bytes) } }),
    });

    if (!textractRes.ok) {
      const errBody = await textractRes.text();
      const errType = (textractRes.headers.get("x-amzn-ErrorType") ?? errBody).toString();
      if (UNREADABLE_DOCUMENT_ERRORS.some((t) => errType.includes(t))) {
        return safeError(422, "Couldn't read this receipt image. Try a clearer photo.", origin, errType);
      }
      if (THROTTLING_ERRORS.some((t) => errType.includes(t))) {
        return safeError(503, "Receipt scanning is busy right now. Please try again in a moment.", origin, errType);
      }
      return safeError(502, "Couldn't scan this receipt. Please try again.", origin, `${textractRes.status} ${errBody}`);
    }

    // 5) Parse into Nexali's ParsedReceiptResult shape.
    try {
      const receipt = parseAnalyzeExpense(await textractRes.json());
      return json(200, receipt, origin);
    } catch (e) {
      if (e instanceof NoReceiptDataError) {
        return safeError(422, "No receipt details were found in this image. Try a clearer photo.", origin);
      }
      throw e;
    }
  } catch (e) {
    return safeError(500, "Couldn't scan this receipt. Please try again.", origin, e);
  }
});
