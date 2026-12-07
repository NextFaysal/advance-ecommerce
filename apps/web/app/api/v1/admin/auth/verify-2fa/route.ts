import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createSession, verifyPending2fa, verifyTotp } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { z } from "zod";

// POST /api/v1/admin/auth/verify-2fa — contract used by app/admin/login/page.tsx
// Body: { code: "123456" }. Pending user comes ONLY from the httpOnly
// admin_pending_2fa cookie set by the login handler, never from the body.
// The cookie value is HMAC-signed: verifyPending2fa checks the signature
// and expiry first, and a tampered/expired/legacy-unsigned value fails
// closed with the same generic error as a bad code.
const bodySchema = z.object({ code: z.string().regex(/^\d{6}$/) });

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  const pendingUserId = verifyPending2fa(cookies().get("admin_pending_2fa")?.value);
  if (!parsed.success || !pendingUserId) {
    return NextResponse.json(
      { error: { code: "INVALID_CODE", message: "Invalid code. Please try again." } },
      { status: 401 },
    );
  }
  // Rate limit (audit F1a, 2026-12-07): this route previously had NO
  // limiter, so a stolen password bought unlimited TOTP guesses for
  // the pending cookie's 10-minute life. Same shared limiter and
  // budget as the login route (5 attempts per 15 minutes), keyed per
  // IP + pending account; like login, every attempt counts at check
  // time. verifyTotp's per-user step claim is the second layer: even
  // a guessed code can only ever be spent once.
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const rate = await checkRateLimit(`verify-2fa:${ip}:${pendingUserId}`, 5, 900_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Too many attempts. Please try again later." } },
      { status: 429 },
    );
  }
  const ok = await verifyTotp(pendingUserId, parsed.data.code);
  if (!ok) {
    return NextResponse.json(
      { error: { code: "INVALID_CODE", message: "Invalid code. Please try again." } },
      { status: 401 },
    );
  }
  const { token } = await createSession({ userId: pendingUserId });
  const res = NextResponse.json({ data: { status: "ok" } });
  res.cookies.set("admin_session", token, {
    httpOnly: true,
    // Path must be "/": the guards read this cookie on /api/v1/admin/*
    // routes, and browsers never send a Path=/admin cookie to /api/*.
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60,
  });
  // Clear the pending cookie after successful 2FA.
  res.cookies.set("admin_pending_2fa", "", {
    httpOnly: true,
    path: "/api/v1/admin/auth/verify-2fa",
    maxAge: 0,
  });
  return res;
}
