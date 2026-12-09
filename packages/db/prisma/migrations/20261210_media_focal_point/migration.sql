-- Media wave M1: focal point on MediaAsset — focalX/focalY are 0..1
-- fractions of the image's own width/height marking the subject
-- centre. Storefront surfaces that crop with object-cover render
-- object-position from these; both NULL = no focal point (centre).
-- Hand-written to the MediaAsset change ONLY (the house pattern —
-- see 20261209180453_media_assets for why migrate-dev output is
-- trimmed by hand).

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN "focalX" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN "focalY" DOUBLE PRECISION;
