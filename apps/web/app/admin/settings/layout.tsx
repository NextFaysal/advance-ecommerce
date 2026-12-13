import type { ReactNode } from "react";
import { SettingsNav } from "./settings-nav";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isFeatureEnabled } from "@/lib/feature-flags";

/**
 * Settings segment layout (doc 31, D6) — the uniform two-column
 * settings pattern: section rail on the left, the page's own panel
 * cards on the right. On phone the rail becomes a scrolling pill row
 * above the panels. Pages keep their own PageHeader and forms; this
 * layout only supplies the shared frame.
 *
 * Real EMI (W1): the EMI rail item is flag-gated (dynamic sidebar
 * rule — OFF hides it for everyone), so the layout resolves
 * module.emi server-side and passes it to the rail.
 */
export default async function SettingsLayout({ children }: { children: ReactNode }) {
  await ensureDbFeatureFlags().catch(() => {});
  const emiModuleOn = isFeatureEnabled("module.emi");
  return (
    <div className="items-start lg:grid lg:grid-cols-[250px_minmax(0,1fr)] lg:gap-8">
      <SettingsNav emiModuleOn={emiModuleOn} />
      <div className="mt-4 min-w-0 lg:mt-0">{children}</div>
    </div>
  );
}
