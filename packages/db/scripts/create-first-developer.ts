/**
 * Create the first Developer staff user — run ONCE locally, never in seed.
 *
 * The Developer role is the ONLY role holding the developer-only
 * `feature_flags.activate` permission (module activation on client
 * Lite installs — see src/lib/rbac.ts, DEVELOPER_ONLY_PERMISSIONS).
 * A Developer account can never be invited through the staff API by a
 * non-holder, so the FIRST one on an install is created here, by the
 * platform developer (Nazmul) with server access — the same trust
 * level as create-first-owner.ts. It can be run locally (usage
 * below) OR via the CREATE_DEVELOPER=1 gate in scripts/bootstrap.mjs
 * on a sanctioned deploy (e.g. Vercel), where the build supplies the
 * FIRST_DEVELOPER_* env — turn that gate off and remove the env
 * after the deploy that creates the account.
 *
 * Usage (local only, password from env, never commit it, never pass it in chat):
 *   FIRST_DEVELOPER_EMAIL=dev@example.com FIRST_DEVELOPER_PHONE=+8801XXXXXXXXX \
 *   FIRST_DEVELOPER_PASSWORD=<12+ chars> \
 *   pnpm --filter @advance-ecommerce/db exec tsx scripts/create-first-developer.ts
 *
 * The password is hashed with the same scrypt format as src/lib/auth.ts
 * (hashPassword in apps/web) — this script duplicates that format on purpose
 * so packages/db does not depend on apps/web. If the auth hashing changes,
 * update both places together.
 * Requires a generated Prisma client and a reachable DATABASE_URL in
 * .env.local (local only). It refuses to run if a Developer already exists.
 */
import { randomBytes, scryptSync } from "node:crypto";
import { PrismaClient } from "@prisma/client";

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

async function main(): Promise<void> {
  const email = process.env["FIRST_DEVELOPER_EMAIL"];
  const phone = process.env["FIRST_DEVELOPER_PHONE"];
  const password = process.env["FIRST_DEVELOPER_PASSWORD"];
  const name = process.env["FIRST_DEVELOPER_NAME"] ?? "Developer";
  if (!password || password.length < 12 || (!email && !phone)) {
    throw new Error("Set FIRST_DEVELOPER_PASSWORD (12+ chars) and FIRST_DEVELOPER_EMAIL or FIRST_DEVELOPER_PHONE in local env.");
  }
  const prisma = new PrismaClient();
  try {
    const developerRole = await prisma.role.findUnique({ where: { name: "Developer" } });
    if (!developerRole) throw new Error("Developer role not found — run the seed first.");
    const existingDeveloper = await prisma.user.findFirst({ where: { roleId: developerRole.id, deletedAt: null } });
    if (existingDeveloper) throw new Error("A Developer already exists — refusing to create another from this script.");
    const user = await prisma.user.create({
      data: {
        email: email?.toLowerCase() ?? null,
        phone: phone ?? null,
        name,
        passwordHash: hashPassword(password),
        roleId: developerRole.id,
        isActive: true,
      },
      select: { id: true, email: true, phone: true },
    });
    // Never print the password or its hash.
    console.log(`First Developer created: id=${user.id} email=${user.email ?? "-"} phone=${user.phone ?? "-"}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Failed to create first Developer.");
  process.exit(1);
});
