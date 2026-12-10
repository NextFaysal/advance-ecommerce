import { NextResponse } from "next/server";
import { z } from "zod";
import { hashPassword, revokeAllSessions, validateSessionToken } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { acceptStaffInvite, findPendingInviteByTokenHash } from "../../staff/store";
import { hashStaffInviteToken } from "../../staff/invite-token";
import { recordDemoAudit } from "../../audit-log/store";

// POST /api/v1/admin/auth/accept-invite — PUBLIC (the invite token IS the
// credential). The invitee sets their own name + password; the account
// activates and the token is burned (fields cleared), so the link can
// never be replayed. Every failure — unknown, expired, already used or
// revoked token — returns the SAME generic error: no enumeration of
// which case it was, and the raw token is never logged anywhere.
//
// Self-acceptance guard (wave C, permission alignment): the inviter
// receives the invite link at creation (and can share it manually),
// so without a check the inviter could accept their OWN invite and
// hold a second staff account. Two comparisons the existing schema
// supports (User.invitedById + the inviter's account email, both
// already recorded at creation):
//   1. The invite's email equals the INVITER's account email
//      (case-insensitive) — a self-addressed invite. (Creation already
//      rejects a duplicate email, so this is defence-in-depth for
//      rows whose emails drifted after creation.)
//   2. The request carries a valid admin_session cookie belonging to
//      the INVITER — i.e. the inviter, signed in, clicks their own
//      invite link.
// A blocked attempt returns the SAME generic failure (no enumeration)
// and is written to the AuditLog as staff.invite.accept_blocked.
// Residual risk, stated plainly: an inviter who invites a SECOND
// email address they personally control and accepts while signed out
// is indistinguishable from a genuine invitee with the data the
// schema holds — acceptance itself demands no proof of control of
// the invited email (the token is the only credential, and the
// inviter holds a copy of the link from creation). Closing that
// fully needs an acceptance-time email-ownership proof or an
// inviter-approval step (product decision, not done here).
const GENERIC_FAILURE = {
  error: {
    code: "INVITE_INVALID",
    message: "আমন্ত্রণ লিংকটি অবৈধ বা এর মেয়াদ শেষ হয়ে গেছে। নতুন লিংকের জন্য অ্যাডমিনের সাথে যোগাযোগ করুন।",
  },
} as const;

const acceptSchema = z.object({
  token: z.string().min(32).max(256),
  name: z.string().trim().min(1).max(120),
  // Same password policy as staff login (src/lib/auth.ts staffLoginSchema).
  password: z.string().min(8).max(128),
});

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const parsed = acceptSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "তথ্য সঠিক নয় — নাম ও কমপক্ষে ৮ অক্ষরের পাসওয়ার্ড দিন।" } },
      { status: 400 },
    );
  }

  // Throttle token guessing per IP via the shared Redis-backed
  // limiter (src/lib/rate-limit.ts) — same key shape and same budget
  // as the retired in-memory trio: 10 attempts per 15 minutes per
  // IP. Semantics delta (wave 52/54 migration pattern): the shared
  // limiter counts EVERY attempt at check time, where the trio
  // counted only unknown-token failures (recordLoginAttempt) — a
  // successful acceptance used to be free and now counts too.
  // Stricter, never weaker; the token itself (256-bit, hash-only at
  // rest, burned on use) remains the real credential.
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const rateKey = `accept-invite:${ip}`;
  const rate = await checkRateLimit(rateKey, 10, 900_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "অনেকবার চেষ্টা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।" } },
      { status: 429 },
    );
  }

  const invite = await findPendingInviteByTokenHash(hashStaffInviteToken(parsed.data.token));
  if (invite === null) {
    return NextResponse.json(GENERIC_FAILURE, { status: 400 });
  }

  // Self-acceptance guard (see header). Both checks fail closed with
  // the generic error; the block itself is audited under the
  // INVITER's id (the actor attempting the acceptance).
  let selfAccept = false;
  if (
    invite.invitedByEmail !== null &&
    invite.email !== null &&
    invite.invitedByEmail.trim().toLowerCase() === invite.email.trim().toLowerCase()
  ) {
    selfAccept = true;
  }
  if (!selfAccept && invite.invitedById !== null) {
    const cookieHeader = req.headers.get("cookie") ?? "";
    const sessionToken = cookieHeader
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("admin_session="))
      ?.slice("admin_session=".length);
    if (sessionToken) {
      const session = await validateSessionToken(decodeURIComponent(sessionToken)).catch(() => null);
      if (session !== null && session.user.id === invite.invitedById) {
        selfAccept = true;
      }
    }
  }
  if (selfAccept) {
    await recordDemoAudit({
      actorId: invite.invitedById ?? invite.id,
      action: "staff.invite.accept_blocked",
      entityType: "User",
      entityId: invite.id,
      afterJson: { email: invite.email, role: invite.role, blockedReason: "self_acceptance" },
      reason: "Invite acceptance blocked: the accepting identity matches the inviter.",
      ip: req.headers.get("x-forwarded-for"),
      userAgent: req.headers.get("user-agent"),
    }).catch(() => null);
    return NextResponse.json(GENERIC_FAILURE, { status: 400 });
  }

  await acceptStaffInvite({
    userId: invite.id,
    name: parsed.data.name,
    passwordHash: hashPassword(parsed.data.password),
  });

  // A password (re)set must end every pre-existing session for the
  // account (session-hygiene rule — the same revocation the Owner
  // reset script performs). A pending invite is inactive, so normally
  // no live sessions exist; this is defence in depth for any legacy
  // row that somehow holds one.
  await revokeAllSessions(invite.id);

  await recordDemoAudit({
    actorId: invite.id,
    action: "staff.invite.accept",
    entityType: "User",
    entityId: invite.id,
    afterJson: { email: invite.email, phone: invite.phone, role: invite.role, status: "ACTIVE" },
    reason: "Staff invite accepted; account activated.",
    ip: req.headers.get("x-forwarded-for"),
    userAgent: req.headers.get("user-agent"),
  });

  return NextResponse.json({
    data: { status: "accepted", loginPath: "/admin/login" },
    meta: { persistence: "database", note: "Invite token burned; the staff member can now log in at /admin/login." },
  });
}
