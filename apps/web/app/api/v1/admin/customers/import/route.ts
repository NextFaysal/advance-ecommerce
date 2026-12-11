/**
 * POST /api/v1/admin/customers/import — customer CSV import
 * (CRM W2, customers.import). Body: JSON { csv, mode } or
 * multipart form (file + mode), following the existing importer
 * pattern (CSV text in, preview first). mode "dry-run" (default)
 * returns the preview — willCreate/willUpdate/duplicatesInFile/
 * invalid with per-row reasons — and writes nothing. mode "commit"
 * upserts by normalized phone and is audit-logged with the real
 * counts. See src/customers/import.ts for columns + rules.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAudit } from "@/lib/audit";
import { requestMeta } from "@/customers/admin-core";
import { adminErr, requireCustomerAdmin } from "@/customers/admin-guard";
import {
  commitCustomerImport,
  dryRunCustomerImport,
  IMPORT_ROW_CAP,
} from "@/customers/import";

const bodySchema = z.object({
  csv: z.string().min(1).max(20_000_000),
  mode: z.enum(["dry-run", "commit"]).default("dry-run"),
  fileName: z.string().max(255).optional(),
});

export async function POST(req: Request) {
  const auth = await requireCustomerAdmin("customers.import");
  if ("error" in auth) return auth.error;

  let payload: unknown;
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    const csv =
      file && typeof file === "object" && "text" in file
        ? await (file as File).text()
        : typeof form?.get("csv") === "string"
          ? (form.get("csv") as string)
          : "";
    payload = {
      csv,
      mode: form?.get("mode") === "commit" ? "commit" : "dry-run",
      fileName:
        file && typeof file === "object" && "name" in file
          ? (file as File).name
          : undefined,
    };
  } else {
    payload = await req.json().catch(() => null);
  }

  const parsed = bodySchema.safeParse(payload);
  if (!parsed.success) {
    return adminErr("VALIDATION_ERROR", "Send { csv: string, mode: 'dry-run' | 'commit' }.", 400);
  }
  const { csv, mode, fileName } = parsed.data;

  if (mode === "dry-run") {
    const result = await dryRunCustomerImport(csv);
    if (!result.ok) return adminErr("IMPORT_INVALID", result.error, 422);
    return NextResponse.json({
      data: { mode, ...result.analysis },
      meta: { totalInFile: result.totalInFile, rowCap: IMPORT_ROW_CAP },
    });
  }

  const result = await commitCustomerImport(csv);
  if (!result.ok) return adminErr("IMPORT_INVALID", result.error, 422);
  await writeAudit({
    actorId: auth.session.user.id,
    action: "customers.import",
    entityType: "Customer",
    entityId: null,
    afterJson: {
      fileName: fileName ?? null,
      totalRows: result.result.totalRows,
      created: result.result.created,
      updated: result.result.updated,
      duplicatesInFile: result.result.duplicatesInFile,
      invalid: result.result.invalid,
      addressesCreated: result.result.addressesCreated,
    },
    ...requestMeta(req),
  });
  return NextResponse.json({
    data: { mode, ...result.result },
    meta: { totalInFile: result.totalInFile, rowCap: IMPORT_ROW_CAP },
  });
}
