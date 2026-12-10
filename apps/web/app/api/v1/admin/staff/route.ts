import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeBdPhone } from "@advance-ecommerce/validators";
import { guardError, requireAdmin } from "@/reports/guard";
import { hashPassword } from "@/lib/auth";
import {
  createStaffInvite,
  findStaffMemberByEmail,
  findStaffMemberByPhone,
  listRoleCatalogue,
  listRoleNames,
  listStaffMembers,
} from "./store";
import { createStaffInviteToken, staffInviteLink } from "./invite-token";
import { recordDemoAudit } from "../audit-log/store";

// Staff API — Agent 39, DB-backed since the Prisma persistence swap.
// GET: staff.view. POST (invite): staff.manage.
// Persistence: the User/Role tables via Prisma (see ./store.ts for the
// status derivation). POST creates an INACTIVE user with an unusable
// random password hash plus a one-time invite token (only its SHA-256
// hash is stored); the response returns the invite link ONCE so the
// inviter can share it manually. ADV-3: when the invite has an email
// address, the same link is ALSO enqueued as an invite email on the
// email-send queue (src/email/send.ts) — queued is not delivered;
// delivery needs the worker + a configured email transport, and the
// outcome rides in invite.email. The invitee accepts at
// /admin/accept-invite, sets their own password, and only then can
// log in. Resend/revoke live under ./[id]/resend-invite and
// ./[id]/revoke-invite.
// An Owner can NEVER be created through this API: the first Owner is
// created only by packages/db/scripts/create-first-owner.ts (run once,
// local env), and any invite with role "Owner" is rejected with 422.
// Likewise, a "Developer" invite (the only role holding the
// developer-only feature_flags.activate permission) can only be
// issued by someone who already holds that permission (403) — a
// client's Owner cannot mint one and thereby gain module activation.
// Caller-ceiling (RBAC audit H-1, 2026-12-10): the invite guard is
// permission-SET-based, not name-based. After role validation, the
// target role's permission keys are loaded from the role catalogue
// and the invite is rejected with 403 PERMISSION_CEILING when the
// target role holds ANY permission the caller does not hold. This
// subsumes the name-based Developer check above (a role carrying
// feature_flags.activate — built-in, renamed or custom — requires
// the caller to hold it), and stops a delegated staff.manage holder
// from minting a second, higher-privileged account via invite +
// accept-invite.
// The FIRST Developer account on an install is created by the
// platform developer himself at install time via
// packages/db/scripts/create-first-developer.ts (run once, local
// env — the same trust level as the first-Owner CLI above); after
// that, a Developer holder can invite further Developer accounts
// here.

const listQuerySchema = z.object({
  status: z.enum(["ACTIVE", "INVITED", "SUSPENDED"]).optional(),
  role: z.string().trim().min(1).optional(),
  q: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(req: Request) {
  const guard = await requireAdmin("staff.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const url = new URL(req.url);
  const parsed = listQuerySchema.safeParse(Object.fromEntries(url.searchParams.entries()));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid staff query.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const { status, role, q, page, pageSize } = parsed.data;
  const needle = q?.toLowerCase();
  const [members, roles] = await Promise.all([listStaffMembers(), listRoleCatalogue()]);
  const filtered = members.filter((m) => {
    if (status && m.status !== status) return false;
    if (role && m.role !== role) return false;
    if (needle && !`${m.name} ${m.email}`.toLowerCase().includes(needle)) return false;
    return true;
  });
  const rows = filtered.slice((page - 1) * pageSize, page * pageSize);

  return NextResponse.json({
    data: { staff: rows, total: filtered.length, roles },
    meta: {
      page,
      pageSize,
      persistence: "database",
      source: "User/Role tables via Prisma",
      note: "Status is derived (schema has no status column): active → ACTIVE, inactive with a live invite token (or never logged in) → INVITED, inactive after a login → SUSPENDED. invitedBy/inviteExpiresAt come from the User invite columns.",
    },
  });
}

const inviteSchema = z
  .object({
    name: z.string().trim().min(1),
    // Email OR phone (at least one): the invitee logs in with whichever
    // identifier the invite was issued for.
    email: z.string().trim().email().optional(),
    phone: z.string().trim().min(1).optional(),
    role: z.string().trim().min(1),
    reason: z.string().trim().min(1).optional(),
  })
  .refine((v) => v.email !== undefined || v.phone !== undefined, {
    message: "email or phone is required",
  });

export async function POST(req: Request) {
  const guard = await requireAdmin("staff.manage");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const body = await req.json().catch(() => null);
  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid invite payload.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const { name, email, phone, role, reason } = parsed.data;

  const normalizedPhone = phone !== undefined ? normalizeBdPhone(phone) : null;
  if (phone !== undefined && normalizedPhone === null) {
    return NextResponse.json(
      { error: { code: "INVALID_PHONE", message: "Invalid Bangladesh phone number." } },
      { status: 400 },
    );
  }

  if (role === "Owner") {
    return NextResponse.json(
      {
        error: {
          code: "OWNER_VIA_API_FORBIDDEN",
          message:
            "An Owner cannot be created via the API. The first Owner is created only by packages/db/scripts/create-first-owner.ts.",
        },
      },
      { status: 422 },
    );
  }
  if (role === "Developer" && !guard.permissions.includes("feature_flags.activate")) {
    return NextResponse.json(
      {
        error: {
          code: "DEVELOPER_ROLE_RESERVED",
          message:
            "A Developer account can only be created by the platform Developer (feature_flags.activate permission required).",
        },
      },
      { status: 403 },
    );
  }
  const roleNames = await listRoleNames();
  if (!roleNames.includes(role)) {
    return NextResponse.json(
      { error: { code: "INVALID_ROLE", message: `Unknown role: ${role}`, details: { roles: roleNames } } },
      { status: 422 },
    );
  }
  // Caller-ceiling (audit H-1): the target role's permission SET must
  // be a subset of the caller's own permissions. Set-based, so a
  // renamed/custom role carrying a permission the caller lacks (e.g.
  // feature_flags.activate) is caught exactly like the built-ins.
  const catalogue = await listRoleCatalogue();
  const targetRole = catalogue.find((r) => r.name === role);
  const beyondCeiling = (targetRole?.permissions ?? []).filter((k) => !guard.permissions.includes(k));
  if (beyondCeiling.length > 0) {
    return NextResponse.json(
      {
        error: {
          code: "PERMISSION_CEILING",
          message: `You cannot invite a staff member into role "${role}" — it holds permission(s) you do not hold yourself: ${beyondCeiling.join(", ")}`,
          details: { offending: beyondCeiling },
        },
      },
      { status: 403 },
    );
  }
  const emailLower = email?.toLowerCase() ?? null;
  if (emailLower !== null && (await findStaffMemberByEmail(emailLower)) !== null) {
    return NextResponse.json(
      { error: { code: "DUPLICATE_EMAIL", message: "A staff record with this email already exists." } },
      { status: 409 },
    );
  }
  if (normalizedPhone !== null && (await findStaffMemberByPhone(normalizedPhone)) !== null) {
    return NextResponse.json(
      { error: { code: "DUPLICATE_PHONE", message: "A staff record with this phone already exists." } },
      { status: 409 },
    );
  }

  const { token, tokenHash, expiresAt } = createStaffInviteToken();
  const member = await createStaffInvite({
    name,
    email: emailLower,
    phone: normalizedPhone,
    roleName: role,
    // Unusable credential: a hash of random bytes nobody knows. The
    // invitee replaces it with their own password when accepting the
    // invite — this value must never be treated as a login password.
    passwordHash: hashPassword(randomBytes(32).toString("hex")),
    inviteTokenHash: tokenHash,
    inviteExpiresAt: expiresAt,
    invitedById: guard.userId,
  });

  await recordDemoAudit({
    actorId: guard.userId,
    action: "staff.invite",
    entityType: "User",
    entityId: member.id,
    afterJson: { email: member.email, phone: member.phone, role: member.role, status: member.status },
    reason: reason ?? "Staff invite created.",
    ip: req.headers.get("x-forwarded-for"),
    userAgent: req.headers.get("user-agent"),
  });

  const inviteLink = staffInviteLink(new URL(req.url).origin, token);

  // ADV-3: email the invite when an address exists. The raw link
  // rides on the queued job (only its hash is stored); the outcome is
  // reported exactly — "queued" is not "delivered" (delivery needs
  // the worker process + a configured transport). A failure here
  // never fails the invite: the manual link below remains valid.
  let inviteEmail: { status: string; reason?: string } = {
    status: "not_queued",
    reason: "phone-only-invite",
  };
  if (emailLower !== null) {
    try {
      const emailModule = await import("@/email/send");
      const result = await emailModule.enqueueStaffInviteEmail({
        userId: member.id,
        toEmail: emailLower,
        inviteeName: name,
        roleName: role,
        inviteLink,
        expiresAtIso: expiresAt.toISOString(),
      });
      inviteEmail =
        result.email === "queued"
          ? { status: "queued" }
          : { status: "not_queued", reason: result.reason };
    } catch {
      inviteEmail = { status: "not_queued", reason: "queue-unavailable" };
    }
  }

  return NextResponse.json(
    {
      data: {
        member,
        invite: {
          status: "created",
          delivered: false,
          channel: "manual_link",
          // Shown ONCE — only the token's hash is stored, so this link
          // can never be reconstructed. The inviter shares it manually.
          link: inviteLink,
          expiresAt: expiresAt.toISOString(),
          // ADV-3: the queued-email outcome for the same link
          // (absent reason on "queued"; phone-only invites report
          // reason "phone-only-invite").
          email: inviteEmail,
        },
      },
      meta: {
        persistence: "database",
        note: "Invite recorded as an inactive User row with a hashed one-time token (72h). The link is shown only in this response; when an email address was provided, the same link was also queued for email delivery (invite.email) — queued is not delivered.",
      },
    },
    { status: 201 },
  );
}
