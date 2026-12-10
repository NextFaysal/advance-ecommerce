-- Media wave M9: visibility on MediaAsset — "public" (default; the
-- row's url is the direct bucket URL, exactly how every existing
-- row behaves) or "private" (object stored under the `private/`
-- prefix; the row's url is the authenticated app route
-- /api/v1/media/private/<id>, which authorizes per request and
-- redirects to a short-lived presigned GET).
-- Hand-written to the MediaAsset change ONLY (the house pattern —
-- see 20261209180453_media_assets for why migrate-dev output is
-- trimmed by hand).

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'public';

-- CreateIndex
CREATE INDEX "MediaAsset_visibility_idx" ON "MediaAsset"("visibility");
