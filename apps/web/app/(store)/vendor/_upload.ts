/**
 * Vendor media upload client (Phase 4): ticket -> direct PUT to
 * storage -> confirm, against /api/v1/public/vendor/media.
 * purpose "kyc" uploads PRIVATE (returned url is the authenticated
 * download route, never a bucket URL); product/logo are public.
 */
import type { Locale } from "@/i18n/locale";
import { apiErrorMessage } from "./_strings";

export interface UploadedAsset {
  id: string;
  url: string;
  filename: string;
  visibility: string;
}

export async function uploadVendorFile(
  purpose: "product" | "logo" | "kyc",
  file: File,
  locale: Locale,
): Promise<UploadedAsset> {
  const fail = (body: unknown) => {
    throw new Error(
      apiErrorMessage(body, locale, locale === "en" ? "Upload failed." : "আপলোড করা যায়নি।"),
    );
  };
  const ticketRes = await fetch("/api/v1/public/vendor/media", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      purpose,
      filename: file.name,
      contentType: file.type,
      sizeBytes: file.size,
    }),
  });
  const ticketBody = (await ticketRes.json().catch(() => ({}))) as {
    data?: { uploadUrl: string; storageKey: string; confirmUrl: string };
  };
  if (!ticketRes.ok || !ticketBody.data) fail(ticketBody);

  const put = await fetch(ticketBody.data!.uploadUrl, {
    method: "PUT",
    headers: { "content-type": file.type },
    body: file,
  });
  if (!put.ok) {
    throw new Error(
      locale === "en"
        ? "Upload to storage failed — try again."
        : "স্টোরেজে আপলোড ব্যর্থ হয়েছে — আবার চেষ্টা করুন।",
    );
  }

  let width: number | undefined;
  let height: number | undefined;
  if (file.type.startsWith("image/")) {
    try {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      bitmap.close();
    } catch {
      /* dimensions are a hint only */
    }
  }

  const confirmRes = await fetch("/api/v1/public/vendor/media", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      purpose,
      storageKey: ticketBody.data!.storageKey,
      url: ticketBody.data!.confirmUrl,
      filename: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      width,
      height,
    }),
  });
  const confirmBody = (await confirmRes.json().catch(() => ({}))) as {
    data?: { asset: UploadedAsset };
  };
  if (!confirmRes.ok || !confirmBody.data) fail(confirmBody);
  return confirmBody.data!.asset;
}
