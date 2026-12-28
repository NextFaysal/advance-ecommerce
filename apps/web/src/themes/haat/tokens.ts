/**
 * Haat theme — hand-authored token set (doc 27 theme T-A).
 *
 * NOT generator output: every value here is authored directly for
 * this package's marketplace palette and converted hex → "H S% L%"
 * triplet by hand, in the platform catalogue format (src/lib/themes.ts
 * THEME_TOKEN_META): HSL triplets for `hsl` tokens, "R G B" triplets
 * for the `--c-*` RGB tokens, full strings for gradients/shadows/fonts.
 *
 * Palette (this package's own design values for a dense,
 * search-led marketplace layout):
 * - Primary orange  #F26D21 — header, prices, primary actions.
 * - Deep orange     #D9550D — header utility strip, Buy Now.
 * - Amber           #FF9F1C — accent end of the brand gradient.
 * - Page grey       #F5F5F5 — app/listing background.
 * - Charcoal        #262626 — text, footer band.
 * - Discount green  #1E9E5A — success / savings accents.
 * - Sale red        #D92D20 — destructive.
 *
 * Dark map is a full authored delta (wave E6b, 2026-12-29):
 * warm charcoal surfaces (the page-grey/charcoal identity after
 * dark), orange primary brightened for dark cards. The manifest
 * declares `supportsDark: true` (registry.ts). NOTE: these are
 * STARTER tokens — a catalog instance copies them at creation
 * (Admin > Appearance > Themes), so an existing instance keeps
 * its stored tokens until edited/re-added there.
 *
 * Font tokens reference the shared brand stacks defined once in
 * app/globals.css (--font-brand-sans / --font-brand-display, perf
 * wave item 5); the resolved stacks are the platform allowlist's
 * Hind Siliguri-led stacks (THEME_FONT_STACKS in src/lib/themes.ts),
 * since this is a Bangla-first marketplace layout.
 */
import type { ThemeTokens } from "@/lib/themes";

/** Signature hexes for the few places a token class cannot land
 *  the exact colour (the solid-orange header tiers, the deep-orange
 *  Buy Now, badge chips). Everything else in the package uses token
 *  utilities. */
export const HAAT_COLORS = {
  primary: "#F26D21",
  deepOrange: "#D9550D",
  pageGrey: "#F5F5F5",
  charcoal: "#262626",
  discountGreen: "#1E9E5A",
  whatsappGreen: "#25B05C",
  callNavy: "#17456B",
} as const;

export const HAAT_TOKENS: ThemeTokens = {
  light: {
    /* Brand Colors */
    "--primary": "22 89% 54%", // #F26D21
    "--primary-foreground": "0 0% 100%",
    "--accent": "35 100% 55%", // #FF9F1C amber
    "--accent-foreground": "25 95% 25%", // deep orange-brown on amber

    /* Backgrounds */
    "--background": "0 0% 96%", // #F5F5F5 page grey
    "--foreground": "0 0% 15%", // #262626
    "--card": "0 0% 100%",
    "--card-foreground": "0 0% 15%",
    "--muted": "0 0% 93%", // #EDEDED
    "--muted-foreground": "0 0% 35%", // #595959
    "--popover": "0 0% 100%",
    "--popover-foreground": "0 0% 15%",

    /* UI Elements */
    "--secondary": "28 93% 95%", // #FEF0E4 pale orange tint
    "--secondary-foreground": "25 95% 25%",
    "--border": "30 18% 89%", // #E8E3DE warm light grey
    "--input": "30 13% 82%", // #D8D2CC
    "--ring": "22 89% 54%", // primary orange

    /* Semantic */
    "--destructive": "4 74% 49%", // #D92D20
    "--destructive-foreground": "0 0% 100%",
    "--success": "148 68% 37%", // #1E9E5A discount green
    "--warning": "37 90% 48%", // #E8930C
    "--info": "221 83% 53%", // #2563EB

    /* Surfaces (RGB triplets) */
    "--c-surface": "255 255 255",
    "--c-surface-2": "245 245 245", // #F5F5F5
    "--c-bg-app": "245 245 245", // #F5F5F5
    "--c-text-main": "38 38 38", // #262626
    "--c-text-muted": "89 89 89", // #595959
    "--c-text-subtle": "89 89 89" /* contrast wave: subtle raised to muted for >=4.5:1 */, // #737373
    /* Brand/semantic RGB tokens (wave E6b, 2026-12-29): these were
       missing, so `brand-ink`/`brand-soft`/semantic-soft surfaces
       fell back to the platform indigo ramp (same fix as Bazaar
       wave E2). Values follow this palette. */
    "--c-surface-raised": "255 255 255",
    "--c-border-strong": "216 210 204", // #D8D2CC = --input
    "--c-brand": "242 109 33", // #F26D21 = --primary
    "--c-brand-soft": "254 240 228", // #FEF0E4 = --secondary
    "--c-success": "30 158 90", // #1E9E5A
    "--c-success-soft": "230 247 238",
    "--c-warning": "232 147 12", // #E8930C
    "--c-warning-soft": "253 243 224",
    "--c-danger": "217 45 32", // #D92D20
    "--c-danger-soft": "253 236 234",
    "--c-info": "37 99 235", // #2563EB = --info
    "--c-info-soft": "235 241 254",
    "--c-chart-1": "242 109 33",
    "--c-chart-2": "255 159 28",
    "--c-chart-3": "30 158 90",
    "--c-chart-4": "38 38 38",
    "--c-chart-5": "217 45 32",

    /* Gradients & Radius */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, hsl(var(--accent)) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #fef3e8 0%, #ffffff 100%)",
    // ~4px at the platform's radius scale (rounded-md === var(--radius)):
    // the marketplace layout's cards/buttons are tight rectangles.
    "--radius": "0.25rem",

    /* Shadows — deliberately flat, tinted with the text colour. */
    "--shadow-card":
      "0 1px 2px rgba(38, 38, 38, 0.05), 0 2px 8px -6px rgba(38, 38, 38, 0.08)",
    "--shadow-lift":
      "0 2px 4px rgba(38, 38, 38, 0.06), 0 8px 16px -8px rgba(38, 38, 38, 0.14)",
    "--shadow-pop":
      "0 4px 10px rgba(38, 38, 38, 0.08), 0 16px 32px -10px rgba(38, 38, 38, 0.2)",

    /* Typography — the shared brand stacks by reference (perf wave
       item 5): the literal stacks live once in app/globals.css as
       --font-brand-sans / --font-brand-display; the resolved values
       are the allowlist's Hind Siliguri-led stacks, unchanged. */
    "--font-sans": "var(--font-brand-sans)",
    "--font-display": "var(--font-brand-display)",
  },
  /* Real dark delta (supportsDark: true, wave E6b 2026-12-29):
     warm charcoal surfaces, orange primary brightened so prices
     read on dark cards, amber accent unchanged. Contrast verified
     numerically: foreground 16.2:1 on background / 14.7:1 on
     card, muted-foreground 9.8:1 on card, subtle 7.4:1 on card,
     primary 6.3:1 on card, on-primary 6.7:1. Keys omitted
     (radius, fonts) inherit light via merge. */
  dark: {
    /* Brand Colors */
    "--primary": "22 94% 59%", // #F97B33 brightened orange
    // Deep brown on orange (6.7:1) instead of white (~2.6:1):
    "--primary-foreground": "26 100% 8%", // #2A1200
    "--accent": "35 100% 55%", // #FF9F1C amber (unchanged)
    "--accent-foreground": "30 100% 12%", // #3D1E00 on amber (7.4:1)

    /* Backgrounds */
    "--background": "36 12% 8%", // #171512 warm charcoal
    "--foreground": "38 35% 94%", // #F5F1EA warm off-white text
    "--card": "34 12% 12%", // #211E1A
    "--card-foreground": "38 35% 94%",
    "--muted": "33 12% 15%", // #2A2621
    "--muted-foreground": "37 19% 77%", // #CFC6B8 (9.8:1 on card)
    "--popover": "34 12% 12%", // #211E1A
    "--popover-foreground": "38 35% 94%",

    /* UI Elements */
    "--secondary": "24 47% 15%", // #3A2415 deep orange-brown tint
    "--secondary-foreground": "38 35% 94%", // off-white on secondary
    "--border": "33 13% 20%", // #3A342C
    "--input": "32 14% 25%", // #4A4238
    "--ring": "22 94% 59%", // primary orange

    /* Semantic — brightened so they read as text on dark cards */
    "--destructive": "5 100% 68%", // #FF6B5E (5.9:1 on card)
    "--destructive-foreground": "0 0% 100%",
    "--success": "153 60% 53%", // #3ECF8E discount green lifted
    "--warning": "37 91% 55%", // #F5A623
    "--info": "219 81% 69%", // #6E9BF0

    /* Surfaces (RGB triplets) */
    "--c-surface": "33 30 26", // #211E1A = card
    "--c-surface-2": "42 38 33", // #2A2621 = muted
    "--c-bg-app": "23 21 18", // #171512 = background
    "--c-text-main": "245 241 234", // #F5F1EA
    "--c-text-muted": "207 198 184", // #CFC6B8
    "--c-text-subtle": "184 172 156", // #B8AC9C (7.4:1 on card)
    "--c-surface-raised": "42 38 33", // #2A2621 one step above card
    "--c-border-strong": "74 66 56", // #4A4238 = --input
    "--c-brand": "249 123 51", // #F97B33 = --primary
    "--c-brand-soft": "58 36 21", // #3A2415 = --secondary
    "--c-success": "62 207 142", // #3ECF8E
    "--c-success-soft": "20 53 42", // #14352A
    "--c-warning": "245 166 35", // #F5A623
    "--c-warning-soft": "58 42 18", // #3A2A12
    "--c-danger": "255 107 94", // #FF6B5E
    "--c-danger-soft": "61 29 26", // #3D1D1A
    "--c-info": "110 155 240", // #6E9BF0
    "--c-info-soft": "28 42 69", // #1C2A45
    "--c-chart-1": "249 123 51",
    "--c-chart-2": "255 159 28",
    "--c-chart-3": "62 207 142",
    "--c-chart-4": "184 172 156", // lifted neutral (charcoal vanishes on dark)
    "--c-chart-5": "255 107 94",

    /* Gradients — CTA gradient holds; soft gradient goes warm-dark
       so hero fallbacks stay dark. */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, hsl(var(--accent)) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #3a2415 0%, #171512 100%)",

    /* Shadows — true-black depth on dark surfaces. */
    "--shadow-card":
      "0 1px 2px rgba(0, 0, 0, 0.4), 0 2px 8px -6px rgba(0, 0, 0, 0.5)",
    "--shadow-lift":
      "0 2px 4px rgba(0, 0, 0, 0.45), 0 10px 20px -10px rgba(0, 0, 0, 0.55)",
    "--shadow-pop":
      "0 4px 10px rgba(0, 0, 0, 0.5), 0 20px 40px -12px rgba(0, 0, 0, 0.6)",
    "--shadow-glow":
      "0 0 0 1px rgba(249, 123, 51, 0.3), 0 10px 28px -8px rgba(249, 123, 51, 0.4)",
  },
};
