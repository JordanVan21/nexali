/**
 * Prepares a receipt photo for the scan-receipt Edge Function, which (like
 * AWS Textract behind it) accepts only JPEG/PNG. Adapted from the
 * receipt-scanner project's Frontend/src/lib/image.ts:
 *
 * - HEIC/HEIF (iPhone photos) -> JPEG in the browser, via a lazily loaded
 *   heic2any so the converter is only downloaded when actually needed.
 * - Large photos are downscaled: receipts only need ~150 DPI text, and
 *   smaller uploads are faster and stay well under the function's size cap.
 * - Any other image type the browser can decode (WebP, GIF, ...) is
 *   re-encoded to JPEG.
 */

export const MAX_IMAGE_EDGE = 2500;
const MAX_UNTOUCHED_BYTES = 4 * 1024 * 1024;
const JPEG_QUALITY = 0.85;

export function isHeic(file: File): boolean {
  return /^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
}

export function fitWithin(width: number, height: number, maxEdge: number) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export function needsReencode(type: string, width: number, height: number, bytes: number): boolean {
  const supported = type === "image/jpeg" || type === "image/png";
  return !supported || Math.max(width, height) > MAX_IMAGE_EDGE || bytes > MAX_UNTOUCHED_BYTES;
}

export function jpegName(name: string): string {
  if (/\.jpe?g$/i.test(name)) return name;
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.jpg`;
}

async function heicToJpeg(file: File): Promise<File> {
  const { default: heic2any } = await import("heic2any");
  const converted = await heic2any({ blob: file, toType: "image/jpeg", quality: JPEG_QUALITY });
  const blob = Array.isArray(converted) ? converted[0] : converted;
  return new File([blob], jpegName(file.name), { type: "image/jpeg" });
}

async function reencode(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    if (!needsReencode(file.type, bitmap.width, bitmap.height, file.size)) return file;

    const { width, height } = fitWithin(bitmap.width, bitmap.height, MAX_IMAGE_EDGE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    return blob ? new File([blob], jpegName(file.name), { type: "image/jpeg" }) : file;
  } finally {
    bitmap.close();
  }
}

/**
 * Returns a JPEG/PNG File ready to upload. Throws a user-facing Error only
 * when the image can't be decoded at all (e.g. a HEIC that fails to convert).
 */
export async function prepareReceiptImage(file: File): Promise<File> {
  let prepared = file;
  if (isHeic(file)) {
    try {
      prepared = await heicToJpeg(file);
    } catch {
      throw new Error("Couldn't open this HEIC photo. Try exporting it as a JPG.");
    }
  }

  try {
    return await reencode(prepared);
  } catch {
    // The browser couldn't decode it; JPEG/PNG can still be sent as-is and
    // the server validates the bytes either way.
    if (prepared.type === "image/jpeg" || prepared.type === "image/png") return prepared;
    throw new Error("This image format isn't supported. Use a JPG or PNG photo.");
  }
}
