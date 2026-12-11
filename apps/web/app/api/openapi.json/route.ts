import { NextResponse } from "next/server";
import { buildOpenApiDocument } from "@/platform/openapi";
import { getBusinessIdentity } from "@/identity/business-identity";

// Public OpenAPI 3.1 document — Agent 37.
// Built from the route registry in src/platform/openapi.ts. Contains
// summaries and the auth model only — no secrets or internal notes.
export async function GET() {
  const identity = await getBusinessIdentity().catch(() => null);
  return NextResponse.json(buildOpenApiDocument(identity?.storeName ?? ""), {
    headers: { "Cache-Control": "public, max-age=300, stale-while-revalidate=600" },
  });
}
