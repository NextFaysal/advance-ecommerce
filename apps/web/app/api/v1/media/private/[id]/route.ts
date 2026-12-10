import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { hasPermission } from "@/lib/rbac";
import {
  getMediaAssetRow,
  resolvePrivateMediaDownload,
  writeMediaAudit,
} from "@/media/service";
import { vendorHasDocumentForStorageKey } from "@/vendors/documents";
import {
  isVendorPortalEnabled,
  VENDOR_SESSION_COOKIE,
  verifyVendorSessionToken,
} from "@/vendors/portal-auth";

// GET /api/v1/media/private/[id] — the ONLY url a private
// MediaAsset ever exposes (wave M9). The object itself lives under
// the storage `private/` prefix; this route authorizes EVERY
// request server-side and then 302-redirects to a presigned GET
// valid for 10 minutes (PRIVATE_DOWNLOAD_EXPIRES_SECONDS). Nothing
// is authorized at pick/link time — a copied link is worthless
// without a live authorized session behind it.
//
// Who may download a given asset:
//   (a) Staff — an admin session holding media.view.
//   (b) Vendor-self — a vendor portal session whose vendor owns a
//       KYC document (VendorDocument) referencing THIS asset's
//       storageKey (the staff-uploaded KYC wiring, wave M9).
// Everyone else gets 401/403; a missing, trashed or non-private
// asset gets 404 (public assets are served by their bucket URL and
// never through here). Successful downloads are audit-logged
// (media.private_download).
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const asset = await getMediaAssetRow(params.id);
  if (!asset || asset.deletedAt !== null || asset.visibility !== "private") {
    return apiError("NOT_FOUND", "Media asset not found.", 404);
  }

  let actor: { kind: "staff" | "vendor"; id: string } | null = null;
  let hadStaffSession = false;

  const session = await requireAdminSession();
  if (!(session instanceof NextResponse)) {
    hadStaffSession = true;
    if (hasPermission(session.permissions, "media.view")) {
      actor = { kind: "staff", id: session.userId };
    }
  }

  if (!actor) {
    await ensureDbFeatureFlags().catch(() => {});
    if (isVendorPortalEnabled()) {
      const store = await cookies();
      const vendorId = await verifyVendorSessionToken(store.get(VENDOR_SESSION_COOKIE)?.value).catch(
        () => null,
      );
      if (vendorId && (await vendorHasDocumentForStorageKey(vendorId, asset.storageKey))) {
        actor = { kind: "vendor", id: vendorId };
      }
    }
  }

  if (!actor) {
    if (hadStaffSession) {
      return apiError("FORBIDDEN", "Missing permission: media.view", 403);
    }
    return session instanceof NextResponse
      ? session
      : apiError("UNAUTHORIZED", "Login required.", 401);
  }

  const variant = new URL(req.url).searchParams.get("variant");
  const resolved = await resolvePrivateMediaDownload(params.id, variant);
  if (!resolved.ok) {
    const status =
      resolved.code === "STORAGE_NOT_CONFIGURED" ? 503 : resolved.code === "NOT_PRIVATE" ? 404 : 404;
    return apiError(resolved.code, resolved.message, status);
  }

  await writeMediaAudit({
    actorId: actor.kind === "staff" ? actor.id : null,
    action: "media.private_download",
    entityId: asset.id,
    afterJson: {
      actorKind: actor.kind,
      ...(actor.kind === "vendor" ? { vendorId: actor.id } : {}),
      variant: variant ?? "original",
      filename: asset.filename,
      expiresInSeconds: resolved.expiresInSeconds,
    },
    ip: req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });

  return NextResponse.redirect(resolved.downloadUrl, { status: 302 });
}
