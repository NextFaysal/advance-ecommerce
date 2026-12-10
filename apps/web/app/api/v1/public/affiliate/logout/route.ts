import { NextResponse } from "next/server";
import { AFFILIATE_SESSION_COOKIE } from "@/loyalty/affiliate-portal-auth";

// Affiliate portal logout (Phase 6) — clears the session cookie.
// The token is stateless; full revocation is a sessionVersion bump
// (admin SET_PIN / partner PIN change), which kills every token.
export const dynamic = "force-dynamic";

export async function POST() {
  const res = NextResponse.json({ data: { loggedOut: true } });
  res.cookies.set(AFFILIATE_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 0,
  });
  return res;
}
