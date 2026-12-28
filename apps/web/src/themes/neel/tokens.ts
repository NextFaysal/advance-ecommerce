/**
 * Neel theme — hand-authored token set (doc 27 T-E).
 *
 * NOT generator output: every value here is authored directly for
 * this package's blue marketplace palette and converted hex →
 * "H S% L%" triplet by hand. Colour tokens follow the platform
 * catalogue format (src/lib/themes.ts THEME_TOKEN_META): HSL
 * triplets for `hsl` tokens, "R G B" triplets for the `--c-*` RGB
 * tokens, full strings for gradients/shadows/fonts.
 *
 * Palette (this package's own design values):
 * - Primary blue   #1773B8 — prices' accents, primary actions,
 *   the header gradient's mid-stop.
 * - Deep blue      #0D5A8F — header gradient start.
 * - Bright blue    #2E97D6 — header gradient end.
 * - White          #FFFFFF — page background.
 * - Pale strip     #F2F6FA — top strip / muted surface.
 * - Warm orange    #F97A1F — accent: %-off badges, star tint,
 *   Buy Now — used sparingly against the blue.
 * - Text           #1B2A3A.
 *
 * Dark map is a full authored delta (wave E6b, 2026-12-29):
 * deep navy surfaces (the blue identity after dark), primary blue
 * brightened for dark cards, warm orange accent kept sparing.
 * The manifest declares `supportsDark: true` (registry.ts).
 * NOTE: these are STARTER tokens — a catalog instance copies
 * them at creation (Admin > Appearance > Themes), so an existing
 * instance keeps its stored tokens until edited/re-added there.
 *
 * Font tokens reference the shared brand stacks defined once in
 * app/globals.css (--font-brand-sans / --font-brand-display, perf
 * wave item 5); the resolved stacks are the platform allowlist's
 * Hind Siliguri-led stacks (THEME_FONT_STACKS in src/lib/themes.ts),
 * since this is a Bangla-first layout.
 */
import type { ThemeTokens } from "@/lib/themes";

/** Signature hexes for the places a token class cannot land the
 *  exact colour (the header gradient — no single token carries a
 *  three-stop gradient — and a few badge chips). Everything else
 *  in the package uses token utilities. */
export const NEEL_COLORS = {
  primary: "#1773B8",
  deepBlue: "#0D5A8F",
  brightBlue: "#2E97D6",
  strip: "#F2F6FA",
  accentOrange: "#F97A1F",
  starAmber: "#F59E0B",
  savingGreen: "#1F9D66",
  whatsappGreen: "#1FA855",
  callNavy: "#1E3A8A",
} as const;

/** The header's blue gradient (this package's signature surface). */
export const NEEL_HEADER_GRADIENT =
  "linear-gradient(90deg, #0D5A8F 0%, #1773B8 55%, #2E97D6 100%)";

export const NEEL_TOKENS: ThemeTokens = {
  light: {
    /* Brand Colors */
    "--primary": "206 78% 41%", // #1773B8
    "--primary-foreground": "0 0% 100%",
    "--accent": "26 95% 55%", // #F97A1F warm orange
    "--accent-foreground": "0 0% 100%",

    /* Backgrounds */
    "--background": "0 0% 100%", // white
    "--foreground": "211 36% 17%", // #1B2A3A
    "--card": "0 0% 100%",
    "--card-foreground": "211 36% 17%",
    "--muted": "210 38% 96%", // #F2F6FA pale blue-grey
    "--muted-foreground": "208 15% 42%", // #5A6B7B
    "--popover": "0 0% 100%",
    "--popover-foreground": "211 36% 17%",

    /* UI Elements */
    "--secondary": "210 56% 95%", // #EAF2FA pale blue tint
    "--secondary-foreground": "206 82% 30%", // #0E5A8C deep blue
    "--border": "210 30% 90%", // #DEE7EF
    "--input": "208 30% 84%", // #C9D8E4
    "--ring": "206 78% 41%", // primary blue

    /* Semantic */
    "--destructive": "0 72% 51%", // #DC2626
    "--destructive-foreground": "0 0% 100%",
    "--success": "155 67% 37%", // #1F9D66
    "--warning": "37 90% 48%", // #E8930C
    "--info": "206 78% 41%", // primary blue

    /* Surfaces (RGB triplets) */
    "--c-surface": "255 255 255",
    "--c-surface-2": "242 246 250", // #F2F6FA
    "--c-bg-app": "255 255 255",
    "--c-text-main": "27 42 58", // #1B2A3A
    "--c-text-muted": "90 107 123", // #5A6B7B
    "--c-text-subtle": "90 107 123" /* contrast wave: subtle raised to muted for >=4.5:1 */, // #7A8A9A
    /* Brand/semantic RGB tokens (wave E6b, 2026-12-29): these were
       missing, so `brand-ink`/`brand-soft`/semantic-soft surfaces
       fell back to the platform indigo ramp (same fix as Bazaar
       wave E2). Values follow this palette. */
    "--c-surface-raised": "255 255 255",
    "--c-border-strong": "201 216 228", // #C9D8E4 = --input
    "--c-brand": "23 115 184", // #1773B8 = --primary
    "--c-brand-soft": "234 242 250", // #EAF2FA = --secondary
    "--c-success": "31 157 102", // #1F9D66
    "--c-success-soft": "231 248 239",
    "--c-warning": "232 147 12", // #E8930C
    "--c-warning-soft": "253 243 224",
    "--c-danger": "220 38 38", // #DC2626
    "--c-danger-soft": "253 236 234",
    "--c-info": "23 115 184", // #1773B8 = --info
    "--c-info-soft": "234 242 250",
    "--c-chart-1": "23 115 184",
    "--c-chart-2": "249 122 31",
    "--c-chart-3": "31 157 102",
    "--c-chart-4": "13 90 143",
    "--c-chart-5": "220 38 38",

    /* Gradients & Radius */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, color-mix(in srgb, hsl(var(--primary)) 68%, white) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #EAF2FA 0%, #FFFFFF 100%)",
    // ~6px at the platform's radius scale (rounded-md === var(--radius)):
    // classic marketplace buttons are small-radius rectangles.
    "--radius": "0.375rem",

    /* Shadows — soft, tinted with the text colour. */
    "--shadow-card":
      "0 1px 2px rgba(27, 42, 58, 0.05), 0 4px 12px -8px rgba(27, 42, 58, 0.08)",
    "--shadow-lift":
      "0 2px 4px rgba(27, 42, 58, 0.06), 0 10px 20px -10px rgba(27, 42, 58, 0.14)",
    "--shadow-pop":
      "0 4px 12px rgba(27, 42, 58, 0.08), 0 20px 40px -12px rgba(27, 42, 58, 0.2)",

    /* Typography — the shared brand stacks by reference (perf wave
       item 5): the literal stacks live once in app/globals.css as
       --font-brand-sans / --font-brand-display; the resolved values
       are the allowlist's Hind Siliguri-led stacks, unchanged. */
    "--font-sans": "var(--font-brand-sans)",
    "--font-display": "var(--font-brand-display)",
  },
  /* Real dark delta (supportsDark: true, wave E6b 2026-12-29):
     deep navy surfaces, primary blue brightened so prices/actions
     read on dark cards, warm orange accent kept. Contrast verified
     numerically: foreground 16.1:1 on background / 14.4:1 on
     card, muted-foreground 10.0:1 on card, subtle 7.7:1 on card,
     primary 6.3:1 on card, on-primary 7.2:1. Keys omitted
     (radius, fonts) inherit light via merge. */
  dark: {
    /* Brand Colors */
    "--primary": "203 70% 59%", // #4FA8E0 brightened blue
    // Deep navy on bright blue (7.2:1) instead of white (~2.7:1):
    "--primary-foreground": "211 68% 7%", // #06121F
    "--accent": "25 96% 61%", // #FB8C3C warm orange lifted
    "--accent-foreground": "26 100% 8%", // #2A1200 on orange (7.5:1)

    /* Backgrounds */
    "--background": "211 49% 8%", // #0B1520 deep navy
    "--foreground": "206 53% 94%", // #E8F1F8 pale blue-white text
    "--card": "211 45% 13%", // #12202F
    "--card-foreground": "206 53% 94%",
    "--muted": "211 44% 17%", // #182A3D
    "--muted-foreground": "207 33% 79%", // #B9CCDC (10.0:1 on card)
    "--popover": "211 45% 13%", // #12202F
    "--popover-foreground": "206 53% 94%",

    /* UI Elements */
    "--secondary": "208 54% 19%", // #16324A deep blue tint
    "--secondary-foreground": "205 71% 91%", // #D6EAF8 (10.7:1 on secondary)
    "--border": "211 40% 23%", // #243D54
    "--input": "210 38% 30%", // #2F4E6B
    "--ring": "203 70% 59%", // primary blue

    /* Semantic — brightened so they read as text on dark cards */
    "--destructive": "0 84% 69%", // #F26D6D (5.6:1 on card)
    "--destructive-foreground": "0 0% 100%",
    "--success": "153 60% 53%", // #3ECF8E saving green lifted
    "--warning": "37 91% 55%", // #F5A623
    "--info": "203 70% 59%", // primary blue

    /* Surfaces (RGB triplets) */
    "--c-surface": "18 32 47", // #12202F = card
    "--c-surface-2": "24 42 61", // #182A3D = muted
    "--c-bg-app": "11 21 32", // #0B1520 = background
    "--c-text-main": "232 241 248", // #E8F1F8
    "--c-text-muted": "185 204 220", // #B9CCDC
    "--c-text-subtle": "157 180 199", // #9DB4C7 (7.7:1 on card)
    "--c-surface-raised": "24 42 61", // #182A3D one step above card
    "--c-border-strong": "47 78 107", // #2F4E6B = --input
    "--c-brand": "79 168 224", // #4FA8E0 = --primary
    "--c-brand-soft": "22 50 74", // #16324A = --secondary
    "--c-success": "62 207 142", // #3ECF8E
    "--c-success-soft": "20 53 42", // #14352A
    "--c-warning": "245 166 35", // #F5A623
    "--c-warning-soft": "58 42 18", // #3A2A12
    "--c-danger": "242 109 109", // #F26D6D
    "--c-danger-soft": "61 29 26", // #3D1D1A
    "--c-info": "79 168 224", // #4FA8E0 = --info
    "--c-info-soft": "22 50 74", // #16324A
    "--c-chart-1": "79 168 224",
    "--c-chart-2": "251 140 60",
    "--c-chart-3": "62 207 142",
    "--c-chart-4": "46 151 214", // #2E97D6 bright blue (deep blue vanishes on dark)
    "--c-chart-5": "242 109 109",

    /* Gradients — header/CTA gradient holds; soft gradient goes
       navy-dark so hero fallbacks stay dark. */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, color-mix(in srgb, hsl(var(--primary)) 68%, white) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #16324A 0%, #0B1520 100%)",

    /* Shadows — true-black depth on dark surfaces. */
    "--shadow-card":
      "0 1px 2px rgba(0, 0, 0, 0.4), 0 4px 12px -8px rgba(0, 0, 0, 0.5)",
    "--shadow-lift":
      "0 2px 6px rgba(0, 0, 0, 0.45), 0 14px 28px -12px rgba(0, 0, 0, 0.55)",
    "--shadow-pop":
      "0 6px 16px rgba(0, 0, 0, 0.5), 0 24px 48px -12px rgba(0, 0, 0, 0.6)",
    "--shadow-glow":
      "0 0 0 1px rgba(79, 168, 224, 0.3), 0 10px 28px -8px rgba(79, 168, 224, 0.4)",
  },
};
