/**
 * /admin/login — server shell around the client login form.
 * Exists so the brand panel renders the MERCHANT's identity
 * (store name + logo from Business Identity) server-side on first
 * paint — the form itself stays a client island in login-form.tsx.
 * Identity resolution is fail-soft: an unset store name shows the
 * neutral localized fallback, never the platform's name.
 */
import { getBusinessIdentity } from "@/identity/business-identity";
import AdminLoginForm from "./login-form";

export const dynamic = "force-dynamic";

export default async function AdminLoginPage() {
  const identity = await getBusinessIdentity().catch(() => null);
  return (
    <AdminLoginForm
      brand={{
        storeName: identity?.storeName ?? "",
        logoUrl: identity?.logoUrl ?? "",
      }}
    />
  );
}
