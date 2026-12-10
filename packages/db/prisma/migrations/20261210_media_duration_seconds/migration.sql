-- Media wave M7: video duration on MediaAsset — durationSeconds is
-- the video length in seconds, read client-side from the file's own
-- metadata at upload time (uploads never pass through the server, so
-- the value is client-supplied and unverified, like `hash`). NULL for
-- non-video assets and for videos whose metadata could not be read.
-- Hand-written to the MediaAsset change ONLY (the house pattern —
-- see 20261209180453_media_assets for why migrate-dev output is
-- trimmed by hand).

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN "durationSeconds" DOUBLE PRECISION;
