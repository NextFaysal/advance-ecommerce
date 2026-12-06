-- Perf wave (2026-12-06): trigram indexes for the catalog list
-- search. The product list `where` matches titles with
-- `contains` (ILIKE '%term%') on "titleBn" / "titleEn" — a leading
-- wildcard can never use a b-tree index, so every admin/public list
-- search seq-scanned the Product table. pg_trgm GIN indexes make
-- those contains matches index-assisted. Raw SQL only: Prisma has
-- no schema representation for expression/operator-class indexes,
-- so schema.prisma is deliberately unchanged (same approach as any
-- hand-written migration; `prisma migrate deploy` applies it as-is).
-- Hand-written and reviewed — no live DB was available on the build
-- VM to generate it via `prisma migrate dev` (same situation as
-- 20261206_perf_list_indexes); verify with `migrate status` on the
-- next environment with a database.

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateIndex
CREATE INDEX "Product_titleBn_trgm_idx" ON "Product" USING gin ("titleBn" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Product_titleEn_trgm_idx" ON "Product" USING gin ("titleEn" gin_trgm_ops);
