import { NextResponse } from "next/server";
import { buildOpenApiDocument } from "@/platform/openapi";
import { getBusinessIdentity } from "@/identity/business-identity";

// Public OpenAPI 3.1 document — Agent 37.
// Built from the route registry in src/platform/openapi.ts. Contains
// summaries and the auth model only — no secrets or internal notes.
// W4 (2026-12-19): public + partner operations ONLY — the admin
// surface is filtered out by buildOpenApiDocument's default; the
// full spec (includeAdmin) is for internal checks, not this route.
export async function GET() {
  const identity = await getBusinessIdentity().catch(() => null);
  return NextResponse.json(buildOpenApiDocument(identity?.storeName ?? ""), {
    headers: { "Cache-Control": "public, max-age=300, stale-while-revalidate=600" },
  });
}
