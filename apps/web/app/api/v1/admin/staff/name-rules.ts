/**
 * Staff display-name rules — pure, dependency-free so they can be
 * unit-checked without Prisma/Next (see the rename routes).
 *
 * A name is display-only (it grants nothing), but it is rendered in
 * the admin shell, the staff list and the audit log's actor column,
 * so it is validated like any other staff-supplied label: trimmed,
 * 1..80 characters, no control characters and no bidi-override
 * characters (those can make one staff member's name visually
 * impersonate another's in lists/audit rows).
 */

export const STAFF_NAME_MAX_LENGTH = 80;

// C0/C1 controls + DEL, plus bidi embedding/override/isolate marks.
const FORBIDDEN_NAME_CHARS = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

export type StaffNameParse = { ok: true; name: string } | { ok: false; message: string };

export function parseStaffName(input: unknown): StaffNameParse {
  if (typeof input !== "string") {
    return { ok: false, message: "Name is required." };
  }
  const name = input.trim();
  if (name.length === 0) {
    return { ok: false, message: "Name must not be empty." };
  }
  if ([...name].length > STAFF_NAME_MAX_LENGTH) {
    return { ok: false, message: `Name must be at most ${STAFF_NAME_MAX_LENGTH} characters.` };
  }
  if (FORBIDDEN_NAME_CHARS.test(name)) {
    return { ok: false, message: "Name must not contain control characters." };
  }
  return { ok: true, name };
}

/**
 * Caller-ceiling for renaming ANOTHER staff member (mirrors the
 * invite + role-edit guards, RBAC audit H-1): the target role's
 * permission set must be a subset of the caller's. Returns the
 * offending keys (empty = allowed). Consequences, by construction:
 * a delegated staff.manage holder cannot rename an Owner or a
 * Developer (their roles hold permissions the caller lacks — a
 * Developer target additionally requires feature_flags.activate),
 * and an Owner cannot rename a Developer. Renaming YOURSELF never
 * goes through this check.
 */
export function renameCeilingViolation(
  callerPermissions: readonly string[],
  targetRolePermissions: readonly string[],
): string[] {
  const held = new Set(callerPermissions);
  return targetRolePermissions.filter((key) => !held.has(key));
}
