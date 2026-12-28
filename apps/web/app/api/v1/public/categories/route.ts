import { NextResponse } from "next/server";
import { handleServiceError } from "@/catalog/api";
import { getPublicCategoryTree } from "@/catalog/category-tree";
import { catalogCacheHeaders } from "@/lib/http-cache";

// Speed wave: no build-time prerendering; the CDN may cache the
// response (wave I1: 60s fresh + 300s SWR, was 300+900 — category
// renames/new categories reach the header menu within ~1 minute).

// GET /api/v1/public/categories — public category TREE (Wave 13-2).
// The response keeps every field the flat list always carried
// (slug, name{bn,en}, imageUrl, productCount) on every node, and adds
// `children` (nested sub-categories, recursively) plus the wave-13
// SEO fields (seoTitle / seoDescription, each { bn, en } or null).
// `data` is the array of ROOT categories in the same order as before.
export async function GET() {
  try {
    const categories = await getPublicCategoryTree();
    return NextResponse.json({ data: categories }, { headers: catalogCacheHeaders(60, 300) });
  } catch (error) {
    return handleServiceError(error);
  }
}
