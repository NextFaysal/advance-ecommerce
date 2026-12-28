/**
 * Boighor theme — hand-authored token set (doc 27 T-C).
 *
 * NOT generator output: every value here is authored directly from
 * the package's own palette and converted hex → "H S% L%" triplet
 * programmatically, then hard-coded. Colour tokens follow the
 * platform catalogue format (src/lib/themes.ts THEME_TOKEN_META):
 * HSL triplets for `hsl` tokens, "R G B" triplets for the `--c-*`
 * RGB tokens, full strings for gradients/shadows/fonts.
 *
 * Palette (our design values for a books-catalogue layout):
 * - Primary blue    #1668B4 — prices, primary actions, links.
 * - Utility blue    #0B4F8C — the top utility bar (see BOIGHOR_COLORS).
 * - Pale blue       #EAF2FB — facet row, listing/muted surface.
 * - Page grey-blue  #F4F6F8 — page background.
 * - Offer red       #D93A36 — discount badge, sale accents.
 * - Text            #1F2D3A.
 *
 * Dark map is a full authored delta (wave E6a, 2026-12-29): deep
 * ink-blue surfaces (the page grey-blue identity after dark), the
 * primary blue brightened so prices/links read on dark cards,
 * amber accent unchanged. The manifest declares
 * `supportsDark: true` (registry.ts). NOTE: these are STARTER
 * tokens — a catalog instance copies them at creation (Admin >
 * Appearance > Themes), so an existing instance keeps its stored
 * tokens until edited/re-added there.
 *
 * Font tokens reference the shared brand stacks defined once in
 * app/globals.css (--font-brand-sans / --font-brand-display, perf
 * wave item 5); the resolved stacks are the platform allowlist's
 * Hind Siliguri-led stacks (THEME_FONT_STACKS in src/lib/themes.ts),
 * since this is a Bangla-first catalogue layout.
 */
import type { ThemeTokens } from "@/lib/themes";

/** Signature hexes for the few places a token class cannot land the
 *  exact colour (the blue utility bar, the red discount disc, the
 *  WhatsApp/Call buttons). Everything else in the package uses
 *  token utilities. */
export const BOIGHOR_COLORS = {
  primary: "#1668B4",
  utilityBlue: "#0B4F8C",
  paleBlue: "#EAF2FB",
  pageBg: "#F4F6F8",
  saleRed: "#D93A36",
  whatsappGreen: "#1FA855",
  callNavy: "#1E3A8A",
} as const;

export const BOIGHOR_TOKENS: ThemeTokens = {
  light: {
    /* Brand Colors */
    "--primary": "209 78% 40%", // #1668B4
    "--primary-foreground": "0 0% 100%",
    "--accent": "37 91% 55%", // #F5A623 warm amber (badges, highlights)
    "--accent-foreground": "209 76% 18%", // deep blue on amber

    /* Backgrounds */
    "--background": "210 22% 96%", // #F4F6F8
    "--foreground": "210 30% 17%", // #1F2D3A
    "--card": "0 0% 100%",
    "--card-foreground": "210 30% 17%",
    "--muted": "212 68% 95%", // #EAF2FB pale blue
    "--muted-foreground": "210 16% 42%", // #5A6B7A
    "--popover": "0 0% 100%",
    "--popover-foreground": "210 30% 17%",

    /* UI Elements */
    "--secondary": "212 60% 93%", // #DCEBF8 deeper pale blue tint
    "--secondary-foreground": "209 78% 30%",
    "--border": "212 30% 88%", // #D8E2EC
    "--input": "212 28% 80%", // #B9CBDD
    "--ring": "209 78% 40%", // primary blue

    /* Semantic */
    "--destructive": "2 68% 53%", // #D93A36
    "--destructive-foreground": "0 0% 100%",
    "--success": "152 55% 38%", // stock green
    "--warning": "37 90% 48%", // #E8930C
    "--info": "209 78% 40%", // #1668B4

    /* Surfaces (RGB triplets) */
    "--c-surface": "255 255 255",
    "--c-surface-2": "234 242 251", // #EAF2FB
    "--c-bg-app": "244 246 248", // #F4F6F8
    "--c-text-main": "31 45 58", // #1F2D3A
    "--c-text-muted": "90 107 122", // #5A6B7A
    "--c-text-subtle": "90 107 122" /* contrast wave: subtle raised to muted for >=4.5:1 */, // #7A8896
    /* Brand/semantic RGB tokens (wave E6a, 2026-12-29): these were
       missing, so `brand-ink`/`brand-soft`/semantic-soft surfaces
       fell back to the platform indigo ramp. Values follow this
       palette (primary blue, pale blue, offer red, amber). */
    "--c-surface-raised": "255 255 255",
    "--c-border-strong": "185 203 221", // #B9CBDD = --input
    "--c-brand": "22 104 180", // #1668B4 = --primary
    "--c-brand-soft": "220 235 248", // #DCEBF8 = --secondary
    "--c-success": "43 150 104", // stock green = --success
    "--c-success-soft": "227 245 236",
    "--c-warning": "232 147 12", // #E8930C
    "--c-warning-soft": "253 243 224",
    "--c-danger": "217 58 54", // #D93A36
    "--c-danger-soft": "253 236 234",
    "--c-info": "22 104 180", // #1668B4 = --info
    "--c-info-soft": "234 242 251", // #EAF2FB pale blue
    "--c-chart-1": "22 104 180",
    "--c-chart-2": "245 166 35",
    "--c-chart-3": "43 150 104",
    "--c-chart-4": "11 79 140", // #0B4F8C utility blue
    "--c-chart-5": "217 58 54",

    /* Gradients & Radius */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, color-mix(in srgb, hsl(var(--primary)) 68%, white) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #eaf2fb 0%, #f4f6f8 100%)",
    // 0.5rem at the platform's radius scale: this catalogue layout's
    // cards and buttons are medium-radius rectangles.
    "--radius": "0.5rem",

    /* Shadows — soft and flat, tinted with the text colour. */
    "--shadow-card":
      "0 1px 2px rgba(31, 45, 58, 0.05), 0 4px 12px -8px rgba(31, 45, 58, 0.08)",
    "--shadow-lift":
      "0 2px 4px rgba(31, 45, 58, 0.06), 0 10px 20px -10px rgba(31, 45, 58, 0.14)",
    "--shadow-pop":
      "0 4px 12px rgba(31, 45, 58, 0.08), 0 20px 40px -12px rgba(31, 45, 58, 0.2)",
    "--shadow-glow":
      "0 0 0 1px rgba(22, 104, 180, 0.22), 0 10px 28px -8px rgba(22, 104, 180, 0.45)",

    /* Typography — the shared brand stacks by reference (perf wave
       item 5): the literal stacks live once in app/globals.css as
       --font-brand-sans / --font-brand-display; the resolved values
       are the allowlist's Hind Siliguri-led stacks, unchanged. */
    "--font-sans": "var(--font-brand-sans)",
    "--font-display": "var(--font-brand-display)",
  },
  /* Real dark delta (supportsDark: true, wave E6a 2026-12-29):
     deep ink-blue surfaces (the page grey-blue identity after
     dark), primary blue brightened so prices/links read on dark
     cards, amber accent unchanged. Contrast verified
     numerically: foreground 15.9:1 on background / 14.2:1 on
     card, muted-foreground 8.8:1 on card, subtle 7.0:1 on card,
     primary 6.1:1 on card, on-primary 6.6:1. Keys omitted
     (radius, fonts) inherit light via merge. */
  dark: {
    /* Brand Colors */
    "--primary": "207 77% 61%", // #4DA3E8 brightened blue
    // Deep ink-blue on bright blue (6.6:1) instead of white:
    "--primary-foreground": "212 72% 10%", // #07182B
    "--accent": "37 91% 55%", // #F5A623 warm amber (unchanged)
    "--accent-foreground": "209 73% 16%", // #0B2A47 deep blue on amber

    /* Backgrounds */
    "--background": "212 44% 8%", // #0C151F deep ink-blue
    "--foreground": "210 44% 94%", // #E8EFF6 pale ink-white text
    "--card": "210 41% 13%", // #13202D
    "--card-foreground": "210 44% 94%",
    "--muted": "209 40% 16%", // #192A3A
    "--muted-foreground": "207 29% 75%", // #ABC0D1 (8.8:1 on card)
    "--popover": "210 41% 13%", // #13202D
    "--popover-foreground": "210 44% 94%",

    /* UI Elements */
    "--secondary": "211 48% 21%", // #1C3550 deep pale-blue
    "--secondary-foreground": "210 44% 94%", // ink-white on secondary
    "--border": "210 34% 23%", // #263A4E
    "--input": "209 32% 28%", // #31495F
    "--ring": "207 77% 61%", // primary blue

    /* Semantic — brightened so they read as text on dark cards */
    "--destructive": "4 85% 62%", // #F0564A (4.8:1 on card)
    "--destructive-foreground": "0 0% 100%",
    "--success": "153 60% 53%", // #3ECF8E
    "--warning": "37 91% 55%", // #F5A623
    "--info": "207 77% 61%", // #4DA3E8 = --primary

    /* Surfaces (RGB triplets) */
    "--c-surface": "19 32 45", // #13202D = card
    "--c-surface-2": "25 42 58", // #192A3A = muted
    "--c-bg-app": "12 21 31", // #0C151F = background
    "--c-text-main": "232 239 246", // #E8EFF6
    "--c-text-muted": "171 192 209", // #ABC0D1
    "--c-text-subtle": "149 171 189", // #95ABBD (7.0:1 on card)
    "--c-surface-raised": "25 42 58", // #192A3A one step above card
    "--c-border-strong": "49 73 95", // #31495F = --input
    "--c-brand": "77 163 232", // #4DA3E8 = --primary
    "--c-brand-soft": "28 53 80", // #1C3550 = --secondary
    "--c-success": "62 207 142", // #3ECF8E
    "--c-success-soft": "20 53 42", // #14352A
    "--c-warning": "245 166 35", // #F5A623
    "--c-warning-soft": "58 42 18", // #3A2A12
    "--c-danger": "240 86 74", // #F0564A
    "--c-danger-soft": "61 29 26", // #3D1D1A
    "--c-info": "77 163 232", // #4DA3E8
    "--c-info-soft": "24 45 72", // #182D48
    "--c-chart-1": "77 163 232",
    "--c-chart-2": "245 166 35",
    "--c-chart-3": "62 207 142",
    "--c-chart-4": "122 165 245", // lifted blue (utility blue vanishes on dark)
    "--c-chart-5": "240 86 74",

    /* Gradients — CTA gradient holds; soft gradient goes
       ink-dark so hero fallbacks stay dark. */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, color-mix(in srgb, hsl(var(--primary)) 68%, white) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #1c3550 0%, #0c151f 100%)",

    /* Shadows — true-black depth on dark surfaces. */
    "--shadow-card":
      "0 1px 2px rgba(0, 0, 0, 0.4), 0 4px 12px -8px rgba(0, 0, 0, 0.5)",
    "--shadow-lift":
      "0 2px 6px rgba(0, 0, 0, 0.45), 0 14px 28px -12px rgba(0, 0, 0, 0.55)",
    "--shadow-pop":
      "0 6px 16px rgba(0, 0, 0, 0.5), 0 24px 48px -12px rgba(0, 0, 0, 0.6)",
    "--shadow-glow":
      "0 0 0 1px rgba(77, 163, 232, 0.3), 0 10px 28px -8px rgba(77, 163, 232, 0.4)",
  },
};
