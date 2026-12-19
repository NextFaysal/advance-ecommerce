/**
 * Reset (or create) the Owner staff user's login — recovery path for a
 * lost first-owner password. Run ONLY inside the gated Vercel bootstrap
 * (RESET_OWNER=1) or locally by the operator.
 *
 * Reads FIRST_OWNER_EMAIL + FIRST_OWNER_PASSWORD from env (the NEW
 * values). If an Owner exists, its email + password hash are replaced,
 * any login lockout is cleared, and ALL of the Owner's existing staff
 * sessions are revoked — a password reset that left already-issued
 * sessions alive (they live up to 7 days) would not actually lock out
 * whoever holds them. If no Owner exists, one is created (same
 * behaviour as create-first-owner.ts). Password hashing uses the
 * exact scrypt format of src/lib/auth.ts (duplicated on purpose, same
 * as create-first-owner.ts). Never prints the email, password, or hash.
 *
 * ONE-SHOT GUARD (same contract as create-first-developer.ts's
 * already-exists refusal): a successful run stamps a marker row in the
 * Setting table (key below — the same table/pattern the web app uses
 * for internal state, e.g. portal.token_versions). If this script runs
 * again while the marker exists, it REFUSES and exits non-zero, which
 * fails the bootstrap build loudly: leaving RESET_OWNER=1 set would
 * otherwise re-reset the Owner password to whatever FIRST_OWNER_*
 * currently holds on EVERY redeploy. After the successful deploy,
 * unset RESET_OWNER and remove FIRST_OWNER_*. For a genuine future
 * recovery reset, delete the marker Setting row first.
 */
import { randomBytes, scryptSync } from "node:crypto";
import { PrismaClient } from "@prisma/client";

/** Setting-table key stamped after a successful Owner reset. */
const OWNER_RESET_MARKER_KEY = "bootstrap.owner_reset";

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

async function main(): Promise<void> {
  const email = process.env["FIRST_OWNER_EMAIL"]?.toLowerCase();
  const password = process.env["FIRST_OWNER_PASSWORD"];
  if (!email || !password || password.length < 12) {
    throw new Error("Set FIRST_OWNER_EMAIL and FIRST_OWNER_PASSWORD (12+ chars) in env.");
  }
  const prisma = new PrismaClient();
  try {
    // Loud guard: a completed reset must never silently re-run just
    // because the gate was left on (see header). Checked BEFORE any
    // write, so a refused run changes nothing.
    const marker = await prisma.setting.findUnique({ where: { key: OWNER_RESET_MARKER_KEY } });
    // Genuine recovery (operator lost the password again and cannot
    // reach the DB to delete the marker): RESET_OWNER_FORCE=1 is a
    // second, deliberate env switch that bypasses the one-shot guard
    // for this run only. Both gates must be turned back off after.
    const force = process.env["RESET_OWNER_FORCE"] === "1";
    if (marker && !force) {
      throw new Error(
        `RESET_OWNER has already completed on this install (Setting "${OWNER_RESET_MARKER_KEY}" is set) — refusing to reset the Owner again. ` +
          "Unset RESET_OWNER and remove FIRST_OWNER_EMAIL / FIRST_OWNER_PASSWORD from the environment, then redeploy. " +
          `For a genuine recovery reset, set RESET_OWNER_FORCE=1 as well (or delete the Setting row "${OWNER_RESET_MARKER_KEY}"), redeploy once, then unset both gates.`,
      );
    }
    if (marker && force) {
      console.log("[bootstrap] RESET_OWNER_FORCE=1 — bypassing one-shot marker for recovery reset");
    }
    const ownerRole = await prisma.role.findUnique({ where: { name: "Owner" } });
    if (!ownerRole) throw new Error("Owner role not found — run the seed first.");
    const existing = await prisma.user.findFirst({
      where: { roleId: ownerRole.id, deletedAt: null },
      select: { id: true },
    });
    if (existing) {
      await prisma.user.update({
        where: { id: existing.id },
        data: {
          email,
          passwordHash: hashPassword(password),
          isActive: true,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });
      // Revoke ALL existing sessions for this Owner (same write as
      // revokeAllSessions in apps/web/src/lib/auth.ts — soft revoke
      // via revokedAt, which validateSessionToken already refuses).
      // Duplicated here because packages/db does not depend on
      // apps/web; keep the semantics in step with that helper.
      const revoked = await prisma.session.updateMany({
        where: { userId: existing.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      console.log(
        `Owner login reset: id=${existing.id} (email+password replaced, lockout cleared, ${revoked.count} session(s) revoked)`,
      );
    } else {
      const user = await prisma.user.create({
        data: {
          email,
          name: "Owner",
          passwordHash: hashPassword(password),
          roleId: ownerRole.id,
          isActive: true,
        },
        select: { id: true },
      });
      console.log(`Owner created (none existed): id=${user.id}`);
    }
    // Stamp the one-shot marker only AFTER the reset/create succeeded,
    // so a failed run never blocks a legitimate retry.
    await prisma.setting.upsert({
      where: { key: OWNER_RESET_MARKER_KEY },
      create: {
        key: OWNER_RESET_MARKER_KEY,
        value: new Date().toISOString(),
        valueEncrypted: false,
        isPublic: false,
        category: "general",
        description:
          "Bootstrap marker: a RESET_OWNER Owner reset completed at the stored ISO time. Delete this row to allow a future recovery reset.",
      },
      update: { value: new Date().toISOString() },
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Failed to reset Owner.");
  process.exit(1);
});
