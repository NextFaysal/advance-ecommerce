/**
 * Customer password set / change / OTP-reset — E1 (2026-12-10).
 *
 * Until this wave the credential EXISTED (Customer.passwordHash has
 * been in the schema since the customer-accounts migration, and
 * registration + password login in auth.ts already use it), but a
 * customer who arrived via OTP had no way to SET a password from
 * their account, a customer WITH a password had no way to CHANGE
 * it, and a forgotten password had no reset path at all. This
 * module is those three operations — nothing else about customer
 * auth changes: OTP login is untouched, and password login keeps
 * running through auth.ts authenticateCustomer.
 *
 * Everything is reused, nothing re-invented:
 *   - hashing: hashPassword / verifyPassword from src/lib/auth.ts
 *     (the same scrypt format staff passwords use);
 *   - policy: min 8 / max 128 chars — the exact bounds the
 *     registration schema in auth.ts already enforces;
 *   - OTP proof: verifyAuthOtp from ./otp (same OtpCode rows, same
 *     5-attempt durable cap, same consume-on-success semantics as
 *     OTP login — a reset code and a login code are the same
 *     challenge, purpose "customer_login", so the request endpoint
 *     and its resend cooldown / hourly cap are shared too);
 *   - sessions: CustomerSession rows — revocation is the
 *     revokedAt stamp validateCustomerSessionToken already honours.
 *
 * Change-password proof choice: an account WITH a password must
 * re-enter the current password (the account-deletion route's
 * proof model). An account WITHOUT one sets its first password on
 * the strength of the live session alone — that session was itself
 * minted by a verified channel (OTP / Google), the same trust the
 * deletion route places in the session for its email-confirm proof.
 *
 * Session handling on any successful set/change/reset: every OTHER
 * session is revoked (the current one survives a set/change; a
 * reset revokes ALL sessions and the reset route mints a fresh
 * one). API tokens (src/customer-auth/api-tokens.ts) are NOT
 * sessions and are deliberately left alone — they have their own
 * revocation surface in the account page.
 *
 * Never log or return a password or a hash: results carry only the
 * PublicCustomer shape, and the audit rows record that a password
 * was set/changed/reset plus a revocation count — sanitizeAuditJson
 * would redact credential keys anyway, and none are passed.
 */
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@advance-ecommerce/validators";
import { hashPassword, verifyPassword } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import {
  hashCustomerSessionToken,
  toPublicCustomer,
  type PublicCustomer,
} from "./auth";
import { verifyAuthOtp, type VerifyAuthOtpResult } from "./otp";

/* ------------------------------------------------------------------ */
/* Schemas — the password bounds are auth.ts's registration bounds.   */
/* ------------------------------------------------------------------ */

const newPasswordField = z
  .string()
  .min(8, "পাসওয়ার্ড অন্তত ৮ অক্ষরের হতে হবে")
  .max(128);

export const customerPasswordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(128).optional(),
  newPassword: newPasswordField,
});

export const customerPasswordResetSchema = z.object({
  phone: z
    .string()
    .refine((v) => normalizeBdPhone(v) !== null, {
      message: "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (01XXXXXXXXX)",
    })
    .transform((v) => normalizeBdPhone(v) as string),
  code: z.string().regex(/^\d{6}$/, "৬ সংখ্যার কোড দিন"),
  newPassword: newPasswordField,
});

export type CustomerPasswordChangeInput = z.infer<typeof customerPasswordChangeSchema>;
export type CustomerPasswordResetInput = z.infer<typeof customerPasswordResetSchema>;

/* ------------------------------------------------------------------ */
/* Session revocation                                                 */
/* ------------------------------------------------------------------ */

/**
 * Revoke live CustomerSession rows for a customer. With
 * `exceptTokenHash`, that one session (the caller's current one)
 * survives — the set/change path passes the hash of the token the
 * request arrived on; the reset path passes nothing and revokes
 * all. Returns how many sessions were revoked.
 */
export async function revokeCustomerSessions(
  customerId: string,
  exceptTokenHash?: string,
): Promise<number> {
  const result = await prisma.customerSession.updateMany({
    where: {
      customerId,
      revokedAt: null,
      ...(exceptTokenHash !== undefined ? { tokenHash: { not: exceptTokenHash } } : {}),
    },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

/* ------------------------------------------------------------------ */
/* Set / change (authenticated — the route owns the session guard)    */
/* ------------------------------------------------------------------ */

export type ChangeCustomerPasswordResult =
  | { status: "ok"; customer: PublicCustomer; otherSessionsRevoked: number }
  | { status: "failed" };

export async function changeCustomerPassword(input: {
  customerId: string;
  currentPassword?: string;
  newPassword: string;
  /** Raw token of the session making the change, when known. */
  currentSessionToken?: string | null;
  ip?: string;
  userAgent?: string;
}): Promise<ChangeCustomerPasswordResult> {
  const parsed = customerPasswordChangeSchema.safeParse({
    currentPassword: input.currentPassword,
    newPassword: input.newPassword,
  });
  if (!parsed.success) return { status: "failed" };

  const row = await prisma.customer.findUnique({ where: { id: input.customerId } });
  if (row === null || row.blocked || row.deletedAt !== null) return { status: "failed" };

  const firstSet = row.passwordHash === null;
  if (!firstSet) {
    // Changing an existing password requires proving the current
    // one — a hijacked session alone must not be enough to lock
    // the real owner out by rotating the credential.
    if (
      parsed.data.currentPassword === undefined ||
      !verifyPassword(parsed.data.currentPassword, row.passwordHash as string)
    ) {
      return { status: "failed" };
    }
  }

  const updated = await prisma.customer.update({
    where: { id: row.id },
    data: {
      passwordHash: hashPassword(parsed.data.newPassword),
      // A fresh credential also clears any login lockout the old
      // one accumulated — the owner just proved control.
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
  });

  const otherSessionsRevoked = await revokeCustomerSessions(
    row.id,
    input.currentSessionToken ? hashCustomerSessionToken(input.currentSessionToken) : undefined,
  );

  await writeAudit({
    // The AuditLog actor FK is staff-only (see privacy/anonymise.ts);
    // a customer acting on their own account records actorId null
    // with the customer as the entity, exactly like account deletion.
    actorId: null,
    action: firstSet ? "customers.password_set" : "customers.password_change",
    entityType: "Customer",
    entityId: row.id,
    afterJson: { passwordSet: true, otherSessionsRevoked },
    ip: input.ip,
    userAgent: input.userAgent,
  });

  return { status: "ok", customer: toPublicCustomer(updated), otherSessionsRevoked };
}

/* ------------------------------------------------------------------ */
/* Reset via OTP (unauthenticated — proof is the verified code)       */
/* ------------------------------------------------------------------ */

/** The failure half of VerifyAuthOtpResult — an "otp_error" result
 *  never carries a successful verification. */
export type VerifyAuthOtpFailure = Extract<VerifyAuthOtpResult, { ok: false }>;

export type ResetCustomerPasswordResult =
  | { status: "ok"; customer: PublicCustomer }
  | { status: "otp_error"; otp: VerifyAuthOtpFailure }
  | { status: "failed" };

/**
 * Verify the login-grade OTP for the phone and, on success, set the
 * password on the EXISTING Customer row for that phone. Works
 * whether the row already had a password (forgot-password reset)
 * or never had one (first set from the login surface). A missing /
 * blocked / soft-deleted row fails GENERICALLY — and only after the
 * code has been verified and consumed, exactly like OTP login's
 * blocked-account path, so the response never distinguishes "no
 * such account" from any other post-verification failure.
 *
 * On success ALL existing sessions are revoked; the route mints a
 * fresh session for the customer (they just proved phone control),
 * which also clears any password lockout — OTP proof outranks it.
 */
export async function resetCustomerPasswordWithOtp(input: {
  phone: string;
  code: string;
  newPassword: string;
  ip?: string;
  userAgent?: string;
}): Promise<ResetCustomerPasswordResult> {
  const verification = await verifyAuthOtp(input.phone, input.code);
  if (!verification.ok) return { status: "otp_error", otp: verification };

  const row = await prisma.customer.findUnique({ where: { phone: input.phone } });
  if (row === null || row.blocked || row.deletedAt !== null) return { status: "failed" };

  const hadPassword = row.passwordHash !== null;
  const updated = await prisma.customer.update({
    where: { id: row.id },
    data: {
      passwordHash: hashPassword(input.newPassword),
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
  });

  const sessionsRevoked = await revokeCustomerSessions(row.id);

  await writeAudit({
    actorId: null,
    action: "customers.password_reset",
    entityType: "Customer",
    entityId: row.id,
    afterJson: { passwordSet: true, hadPassword, sessionsRevoked },
    ip: input.ip,
    userAgent: input.userAgent,
  });

  return { status: "ok", customer: toPublicCustomer(updated) };
}
