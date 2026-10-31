import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { validateSessionToken } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { getIntegrationConfigWithSecrets, getIntegrationStatus, getSetting } from "@/lib/settings";
import { SMS_PROVIDERS, type SmsProviderName } from "@/integrations/sms";
import {
  buildConfiguredSmsProvider,
  diagnoseSmsProvider,
  type SmsSettingsReader,
} from "@/integrations/sms-resolver";
import { SmsProviderError } from "@/integrations/sms-providers";
import { probeBkashConnection, type BkashSettingsReader } from "@/integrations/bkash/resolver";
import { diagnosePaymentProviderFromSettings } from "@/payments/live-gateways";
import {
  probeSteadfastConnection,
  type SteadfastSettingsReader,
} from "@/integrations/steadfast-resolver";
import {
  probePathaoConnection,
  type PathaoSettingsReader,
} from "@/integrations/pathao-resolver";
import { probeRedxConnection, type RedxSettingsReader } from "@/integrations/redx-resolver";
import {
  probePaperflyConnection,
  type PaperflySettingsReader,
} from "@/integrations/paperfly-resolver";
import {
  probeEcourierConnection,
  type EcourierSettingsReader,
} from "@/integrations/ecourier-resolver";
import { EMAIL_PROVIDERS } from "@/integrations/email";
import { resolveEmailProbe } from "@/email/config";
import { verifySmtpConnection } from "@/integrations/email-smtp";

// POST /api/v1/admin/settings/test — contract in src/integrations/sandbox/SETTINGS-API-CONTRACT.md
// Sandbox: succeeds without any credential, reported as sandbox (simulated, no real provider call).
// Live: requires a configured credential reference; real provider test is NOT faked —
// if configured, returns 503 until the real adapter test is implemented in the provider slice.
// bKash (ADV-4): the real adapter EXISTS, so the payment/bkash branch is a REAL
// grant-token probe against the mode-selected bKash environment (token discarded).
// Nagad / SSLCommerz (Wave 1C): the real adapters exist but expose NO
// lightweight read-only probe (Nagad has no balance/health call;
// SSLCommerz verification needs a real transaction id). Their branch
// therefore diagnoses the saved Settings only: incomplete -> 422
// naming the missing payment.<provider>.* fields; complete -> 503
// saying no probe exists and nothing was faked — it must run BEFORE
// the generic sandbox pass below, which would otherwise fake a pass.
// SMS (ADV-2): the real adapters EXIST, so the sms branch in POST is a REAL balance
// probe against the named provider (never the fallback): unconfigured -> 422 with
// the missing pieces named, provider rejection -> 502 with the provider's code.
// Steadfast (ADV-5): the real adapter EXISTS, so the courier/steadfast branch is a
// REAL balance probe against the live API: unconfigured -> 422 naming the missing
// courier.steadfast.* fields, provider rejection -> 502 with the provider's code.
// Pathao / RedX (ADV-5 remainder): the real adapters EXIST too, so their
// courier branches are REAL probes (Pathao: OAuth token grant + stores list;
// RedX: delivery-area list): unconfigured -> 422 naming the missing
// courier.<provider>.* fields, provider rejection -> 502 with the provider's code.
// Paperfly / eCourier (ADV-5 completion): the real adapters EXIST too, so
// their courier branches are REAL probes (Paperfly: credential-header
// tracking probe for a non-existent reference — reachability + header
// acceptance only, placement NOT tested; eCourier: assigned-package list):
// unconfigured -> 422 naming the missing courier.<provider>.* fields,
// provider rejection -> 502 with the provider's code.
// Email (notifications wave): the transport tested is the SAVED
// email.provider setting (the body only names the category). Resend
// has no cheap read-only probe, so its branch is a PRESENCE check
// only (api_key + from_address set) and the message says no network
// verification was performed. SMTP is a REAL greeting+auth verify()
// against the saved settings — it sends nothing: unconfigured -> 422
// naming the missing email.smtp.* fields, provider rejection -> 502
// with the nodemailer error code only.
// No credential value is ever returned or logged.
const bodySchema = z.object({
  category: z.enum(["payment", "courier", "sms", "email"]),
  // Required for every category EXCEPT email: the email probe reads
  // the provider from the saved email.provider setting, so the body
  // names only the category there.
  provider: z.string().min(1).max(50).optional(),
});

const PROVIDERS: Record<string, readonly string[]> = {
  payment: ["cod", "bkash", "nagad", "rocket", "upay", "sslcommerz", "aamarpay", "shurjopay", "stripe", "paypal"],
  courier: ["steadfast", "pathao", "redx", "paperfly", "ecourier"],
  sms: [...SMS_PROVIDERS],
  email: [...EMAIL_PROVIDERS],
};

/** ADV-2 real balance probe for one SMS provider (see header). */
async function testSmsProvider(provider: SmsProviderName) {
  const reader: SmsSettingsReader = {
    getSetting: (key) => getSetting(key),
    getProviderSecrets: (name) => getIntegrationConfigWithSecrets("sms", name),
  };
  const diagnosis = await diagnoseSmsProvider(reader, provider);
  if (!diagnosis.configured) {
    const reasons: string[] = [];
    if (!diagnosis.enabled) reasons.push(`sms.${provider}.enabled is not "true"`);
    if (diagnosis.missingFields.length > 0) {
      reasons.push(`missing credential field(s): ${diagnosis.missingFields.join(", ")}`);
    }
    return NextResponse.json(
      { error: { code: "SMS_NOT_CONFIGURED", message: `${provider} is not configured — ${reasons.join("; ")}.` } },
      { status: 422 },
    );
  }
  const gateway = await buildConfiguredSmsProvider(reader, provider);
  if (gateway === null) {
    return NextResponse.json(
      { error: { code: "SMS_NOT_CONFIGURED", message: `${provider} could not be built from Settings.` } },
      { status: 422 },
    );
  }
  try {
    const balance = await gateway.getBalance();
    return NextResponse.json({
      data: {
        ok: true,
        status: "connected",
        provider,
        balancePoisha: balance.balancePoisha,
        currency: balance.currency,
        message: `${provider} balance check succeeded (real provider call).`,
      },
    });
  } catch (e) {
    if (e instanceof SmsProviderError) {
      return NextResponse.json(
        { error: { code: "SMS_PROVIDER_ERROR", message: e.message, details: { providerCode: e.code } } },
        { status: 502 },
      );
    }
    return NextResponse.json(
      { error: { code: "SMS_PROVIDER_ERROR", message: `${provider} balance check failed unexpectedly.` } },
      { status: 502 },
    );
  }
}

/** ADV-5 real balance probe for Steadfast (see header pattern). */
async function testSteadfastCourier() {
  const reader: SteadfastSettingsReader = {
    getSetting: (key) => getSetting(key),
    getProviderSecrets: (name) => getIntegrationConfigWithSecrets("courier", name),
  };
  const probe = await probeSteadfastConnection(reader);
  if (!probe.ok) {
    const status = probe.code === "STEADFAST_NOT_CONFIGURED" ? 422 : 502;
    return NextResponse.json(
      {
        error: {
          code: probe.code,
          message: probe.message,
          details: { missingFields: probe.missingFields },
        },
      },
      { status },
    );
  }
  return NextResponse.json({
    data: {
      ok: true,
      status: "connected",
      provider: "steadfast",
      balancePoisha: probe.balancePoisha,
      currency: probe.currency,
      message: probe.message,
    },
  });
}

/** ADV-5 real token + stores probe for Pathao (see header pattern). */
async function testPathaoCourier() {
  const reader: PathaoSettingsReader = {
    getSetting: (key) => getSetting(key),
    getProviderSecrets: (name) => getIntegrationConfigWithSecrets("courier", name),
  };
  const probe = await probePathaoConnection(reader);
  if (!probe.ok) {
    const status = probe.code === "PATHAO_NOT_CONFIGURED" ? 422 : 502;
    return NextResponse.json(
      {
        error: {
          code: probe.code,
          message: probe.message,
          details: { missingFields: probe.missingFields },
        },
      },
      { status },
    );
  }
  return NextResponse.json({
    data: {
      ok: true,
      status: "connected",
      provider: "pathao",
      storeCount: probe.storeCount,
      message: probe.message,
    },
  });
}

/** ADV-5 real delivery-area probe for RedX (see header pattern). */
async function testRedxCourier() {
  const reader: RedxSettingsReader = {
    getSetting: (key) => getSetting(key),
    getProviderSecrets: (name) => getIntegrationConfigWithSecrets("courier", name),
  };
  const probe = await probeRedxConnection(reader);
  if (!probe.ok) {
    const status = probe.code === "REDX_NOT_CONFIGURED" ? 422 : 502;
    return NextResponse.json(
      {
        error: {
          code: probe.code,
          message: probe.message,
          details: { missingFields: probe.missingFields },
        },
      },
      { status },
    );
  }
  return NextResponse.json({
    data: {
      ok: true,
      status: "connected",
      provider: "redx",
      areaCount: probe.areaCount,
      message: probe.message,
    },
  });
}

/** ADV-5 completion: Paperfly credential-header probe (see header). */
async function testPaperflyCourier() {
  const reader: PaperflySettingsReader = {
    getSetting: (key) => getSetting(key),
    getProviderSecrets: (name) => getIntegrationConfigWithSecrets("courier", name),
  };
  const probe = await probePaperflyConnection(reader);
  if (!probe.ok) {
    const status = probe.code === "PAPERFLY_NOT_CONFIGURED" ? 422 : 502;
    return NextResponse.json(
      {
        error: {
          code: probe.code,
          message: probe.message,
          details: { missingFields: probe.missingFields },
        },
      },
      { status },
    );
  }
  return NextResponse.json({
    data: {
      ok: true,
      status: "connected",
      provider: "paperfly",
      referenceChecked: probe.referenceChecked,
      message: probe.message,
    },
  });
}

/** ADV-5 completion: real assigned-package probe for eCourier. */
async function testEcourierCourier() {
  const reader: EcourierSettingsReader = {
    getSetting: (key) => getSetting(key),
    getProviderSecrets: (name) => getIntegrationConfigWithSecrets("courier", name),
  };
  const probe = await probeEcourierConnection(reader);
  if (!probe.ok) {
    const status = probe.code === "ECOURIER_NOT_CONFIGURED" ? 422 : 502;
    return NextResponse.json(
      {
        error: {
          code: probe.code,
          message: probe.message,
          details: { missingFields: probe.missingFields },
        },
      },
      { status },
    );
  }
  return NextResponse.json({
    data: {
      ok: true,
      status: "connected",
      provider: "ecourier",
      packageCount: probe.packageCount,
      message: probe.message,
    },
  });
}

/** Notifications wave: email transport probe (see header). */
async function testEmailProvider() {
  const probe = await resolveEmailProbe();
  if (probe.providerName === "resend") {
    // Presence check only — Resend offers no read-only probe call,
    // so a pass here means the credential and sender exist, NOT that
    // a send was verified. The message says so plainly.
    const missingFields: string[] = [];
    if (!probe.resendApiKeySet) missingFields.push("email.resend.api_key");
    if (!probe.fromAddressSet) missingFields.push("email.from_address");
    if (missingFields.length > 0) {
      return NextResponse.json(
        {
          error: {
            code: "EMAIL_NOT_CONFIGURED",
            message: `resend is not configured — missing field(s): ${missingFields.join(", ")}.`,
            details: { missingFields },
          },
        },
        { status: 422 },
      );
    }
    return NextResponse.json({
      data: {
        ok: true,
        status: "configured",
        provider: "resend",
        message:
          "Resend API key and from address are set (presence check only — no network verification was performed for Resend).",
      },
    });
  }
  if (probe.providerName === "smtp" && probe.smtp !== null) {
    const missingFields = [...probe.smtpMissingFields];
    if (!probe.fromAddressSet) missingFields.push("email.from_address");
    if (missingFields.length > 0) {
      return NextResponse.json(
        {
          error: {
            code: "EMAIL_NOT_CONFIGURED",
            message: `smtp is not configured — missing field(s): ${missingFields.join(", ")}.`,
            details: { missingFields },
          },
        },
        { status: 422 },
      );
    }
    try {
      await verifySmtpConnection(probe.smtp);
      return NextResponse.json({
        data: {
          ok: true,
          status: "connected",
          provider: "smtp",
          message:
            "SMTP connection verified against the saved settings (greeting + auth succeeded; no email was sent).",
        },
      });
    } catch (e) {
      const providerCode =
        e instanceof Error && e.message.startsWith("SMTP_VERIFY_FAILED:")
          ? e.message.slice("SMTP_VERIFY_FAILED:".length)
          : "unknown";
      return NextResponse.json(
        {
          error: {
            code: "EMAIL_PROVIDER_ERROR",
            message: "SMTP connection check failed.",
            details: { providerCode },
          },
        },
        { status: 502 },
      );
    }
  }
  return NextResponse.json(
    {
      error: {
        code: "EMAIL_NOT_CONFIGURED",
        message: `Unknown email provider "${probe.providerName}" (email.provider setting).`,
      },
    },
    { status: 422 },
  );
}

export async function POST(req: Request) {
  const token = cookies().get("admin_session")?.value;
  if (!token) {
    return NextResponse.json({ error: { code: "UNAUTHENTICATED", message: "Login required." } }, { status: 401 });
  }
  const session = await validateSessionToken(token).catch(() => null);
  if (!session) {
    return NextResponse.json({ error: { code: "DB_NOT_READY", message: "Session validation unavailable (Prisma pending)." } }, { status: 503 });
  }
  if (!hasPermission(session.user.permissions, "settings.integrations")) {
    return NextResponse.json({ error: { code: "FORBIDDEN", message: "settings.integrations permission required." } }, { status: 403 });
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (
    !parsed.success ||
    (parsed.data.category !== "email" &&
      !(PROVIDERS[parsed.data.category] as readonly string[]).includes(parsed.data.provider ?? ""))
  ) {
    return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Unknown category/provider." } }, { status: 400 });
  }
  const { category } = parsed.data;
  const provider = parsed.data.provider ?? "";
  if (category === "email") {
    // Notifications wave: the email probe reads the SAVED settings
    // (provider choice included) — it must run BEFORE the generic
    // mode logic below, which would read a non-existent
    // email.<provider>.mode key, default to "sandbox" and fake a pass.
    try {
      return await testEmailProvider();
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: "Email settings could not be read (Settings store unavailable)." } },
        { status: 503 },
      );
    }
  }
  if (category === "sms") {
    // ADV-2: real balance probe — must run BEFORE the generic mode
    // logic below, which would otherwise read a non-existent
    // sms.<provider>.mode key, default to "sandbox" and fake a pass.
    try {
      return await testSmsProvider(provider as SmsProviderName);
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: "SMS settings could not be read (Settings store unavailable)." } },
        { status: 503 },
      );
    }
  }
  if (category === "payment" && provider === "bkash") {
    // ADV-4: the real bKash adapter EXISTS, so this is a REAL probe —
    // a grant-token call against the environment the saved mode picks
    // (bKash sandbox host for sandbox creds, production for live).
    // Unconfigured -> 422 naming the missing Settings fields (names
    // only); provider rejection -> 502 with the provider code. The
    // token is discarded inside the probe; no credential or token
    // value is ever returned.
    const reader: BkashSettingsReader = {
      getSetting: (key) => getSetting(key),
      getProviderSecrets: (name) => getIntegrationConfigWithSecrets("payment", name),
    };
    try {
      const probe = await probeBkashConnection(reader);
      if (!probe.ok) {
        const status = probe.code === "BKASH_NOT_CONFIGURED" ? 422 : 502;
        return NextResponse.json(
          { error: { code: probe.code, message: probe.message, details: { missingFields: probe.missingFields, mode: probe.mode } } },
          { status },
        );
      }
      return NextResponse.json({
        data: {
          ok: true,
          status: "connected",
          provider,
          mode: probe.mode,
          message: `bKash token grant succeeded against the ${probe.environment} environment (real provider call; token discarded).`,
        },
      });
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: "bKash settings could not be read (Settings store unavailable)." } },
        { status: 503 },
      );
    }
  }
  if (category === "payment" && (provider === "nagad" || provider === "sslcommerz")) {
    // Wave 1C: diagnosis-only branch (see header). Never a fake pass:
    // incomplete credentials -> 422 with the missing Settings field
    // names; complete credentials -> 503, because neither gateway has
    // a lightweight connection probe — the first real checkout is the
    // live test.
    const label = provider === "nagad" ? "Nagad" : "SSLCommerz";
    try {
      const diagnosis = await diagnosePaymentProviderFromSettings(provider);
      if (!diagnosis.configured) {
        const missing: string[] = [];
        if (!diagnosis.enabled) missing.push(`payment.${provider}.enabled`);
        for (const field of diagnosis.missingFields) missing.push(`payment.${provider}.${field}`);
        return NextResponse.json(
          {
            error: {
              code: "PAYMENT_NOT_CONFIGURED",
              message: `${label} is not fully configured in Settings — missing: ${missing.join(", ") || "none"}.`,
              details: { missingFields: diagnosis.missingFields, enabled: diagnosis.enabled, mode: diagnosis.mode },
            },
          },
          { status: 422 },
        );
      }
      return NextResponse.json(
        {
          error: {
            code: "LIVE_TEST_NOT_IMPLEMENTED",
            message: `${label} credentials are complete in Settings, but this gateway has no lightweight connection probe — the first real checkout is the live test. No test was faked.`,
          },
        },
        { status: 503 },
      );
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: `${label} settings could not be read (Settings store unavailable).` } },
        { status: 503 },
      );
    }
  }
  if (category === "courier" && provider === "steadfast") {
    // ADV-5: the real Steadfast adapter EXISTS, so this is a REAL
    // balance probe against the live API — never the generic sandbox
    // pass below. Unconfigured -> 422 naming the missing Settings
    // fields (names only); provider rejection -> 502 with its code.
    try {
      return await testSteadfastCourier();
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: "Steadfast settings could not be read (Settings store unavailable)." } },
        { status: 503 },
      );
    }
  }
  if (category === "courier" && provider === "pathao") {
    // ADV-5 remainder: the real Pathao adapter EXISTS, so this is a
    // REAL token-grant + stores probe — never the generic sandbox
    // pass below. Unconfigured -> 422 naming the missing Settings
    // fields (names only); provider rejection -> 502 with its code.
    try {
      return await testPathaoCourier();
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: "Pathao settings could not be read (Settings store unavailable)." } },
        { status: 503 },
      );
    }
  }
  if (category === "courier" && provider === "redx") {
    // ADV-5 remainder: the real RedX adapter EXISTS, so this is a
    // REAL delivery-area probe — never the generic sandbox pass below.
    // Unconfigured -> 422 naming the missing Settings fields (names
    // only); provider rejection -> 502 with its code.
    try {
      return await testRedxCourier();
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: "RedX settings could not be read (Settings store unavailable)." } },
        { status: 503 },
      );
    }
  }
  if (category === "courier" && provider === "paperfly") {
    // ADV-5 completion: the real Paperfly adapter EXISTS, so this is
    // a REAL credential-header probe (tracking read for a reference
    // that cannot exist) — never the generic sandbox pass below.
    // Unconfigured -> 422 naming the missing Settings fields (names
    // only); provider rejection -> 502 with its code.
    try {
      return await testPaperflyCourier();
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: "Paperfly settings could not be read (Settings store unavailable)." } },
        { status: 503 },
      );
    }
  }
  if (category === "courier" && provider === "ecourier") {
    // ADV-5 completion: the real eCourier adapter EXISTS, so this is
    // a REAL assigned-package probe — never the generic sandbox pass
    // below. Unconfigured -> 422 naming the missing Settings fields
    // (names only); provider rejection -> 502 with its code.
    try {
      return await testEcourierCourier();
    } catch {
      return NextResponse.json(
        { error: { code: "DB_NOT_READY", message: "eCourier settings could not be read (Settings store unavailable)." } },
        { status: 503 },
      );
    }
  }
  let mode = "sandbox";
  try {
    mode = (await getSetting(`${category}.${provider}.mode`)) ?? "sandbox";
  } catch {
    mode = "sandbox";
  }
  if (mode !== "live") {
    return NextResponse.json({ data: { ok: true, status: "configured", message: "Sandbox test passed (simulated, no real provider call)." } });
  }
  let configured = false;
  try {
    const status = await getIntegrationStatus(category, [provider]);
    configured = status[0]?.configured ?? false;
  } catch {
    configured = false;
  }
  if (!configured) {
    return NextResponse.json({ error: { code: "LIVE_NOT_CONFIGURED", message: "Live mode requires a verified credential in Admin Settings." } }, { status: 422 });
  }
  return NextResponse.json(
    { error: { code: "LIVE_TEST_NOT_IMPLEMENTED", message: "Live provider test will run when the real adapter is implemented. No test was faked." } },
    { status: 503 },
  );
}
