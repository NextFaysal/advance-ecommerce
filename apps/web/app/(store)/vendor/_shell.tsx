/** Vendor portal shell: header + section nav (44px targets, responsive). */
import Link from "next/link";
import { pick, type Locale } from "@/i18n/locale";
import { VENDOR_STRINGS, cardClass } from "./_strings";
import VendorLogoutButton from "./logout-button";

const NAV = [
  { href: "/vendor", key: "dashboard" },
  { href: "/vendor/products", key: "products" },
  { href: "/vendor/orders", key: "orders" },
  { href: "/vendor/returns", key: "returns" },
  { href: "/vendor/payouts", key: "payouts" },
  { href: "/vendor/kyc", key: "kyc" },
  { href: "/vendor/profile", key: "profile" },
] as const;

export function VendorLockedCard({ locale }: { locale: Locale }) {
  const s = pick(locale, VENDOR_STRINGS);
  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <div className={cardClass}>
        <h1 className="font-display text-xl font-bold text-text-main">{s.portal}</h1>
        <p role="status" className="mt-3 text-sm leading-7 text-text-muted">
          🔒 {s.locked}
        </p>
      </div>
    </main>
  );
}

export function VendorShell({
  locale,
  active,
  shopName,
  children,
}: {
  locale: Locale;
  active: (typeof NAV)[number]["key"];
  shopName: string;
  children: React.ReactNode;
}) {
  const s = pick(locale, VENDOR_STRINGS);
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:py-10">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">{s.portal}</p>
          <h1 className="truncate font-display text-2xl font-bold text-text-main">{shopName}</h1>
        </div>
        <VendorLogoutButton />
      </header>
      <nav aria-label={s.portal} className="-mx-4 overflow-x-auto px-4">
        <ul className="flex gap-2">
          {NAV.map((item) => (
            <li key={item.key} className="shrink-0">
              <Link
                href={item.href}
                aria-current={active === item.key ? "page" : undefined}
                className={`inline-flex min-h-[44px] items-center rounded-xl px-4 py-2 text-sm font-medium transition ${
                  active === item.key
                    ? "bg-brand-600 text-white"
                    : "border border-border text-text-main hover:bg-brand-50 dark:hover:bg-brand-950"
                }`}
              >
                {s[item.key]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {children}
    </main>
  );
}
