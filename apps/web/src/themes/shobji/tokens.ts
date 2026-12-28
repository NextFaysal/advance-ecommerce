/**
 * Shobji theme — hand-authored token set (doc 27 theme T-B).
 *
 * NOT generator output: every value here is authored directly for
 * this package and converted hex → "H S% L%" triplet, then
 * hard-coded. Colour tokens follow the platform catalogue format
 * (src/lib/themes.ts THEME_TOKEN_META): HSL triplets for `hsl`
 * tokens, "R G B" triplets for the `--c-*` RGB tokens, full strings
 * for gradients/shadows/fonts.
 *
 * Palette (this package's own design values for a sidebar grocery
 * layout):
 * - Primary purple  #7438A8 — actions, prices, the sidebar accents,
 *   the floating cart tab, the account button.
 * - Deep purple     #5B2A86 — pressed/hover partner of the primary;
 *   Buy Now on the PDP.
 * - Lavender        #EFEAF9 — hero panel + soft listing surface.
 * - Gold            #E9B949 — accent (badges, small highlights).
 * - White           #FFFFFF — page background.
 * - Text            #241B2E (deep plum-charcoal).
 *
 * Dark map is a full authored delta (wave E6a, 2026-12-29): deep
 * plum-charcoal surfaces (the lavender identity after dark), the
 * purple primary brightened so prices read on dark cards, gold
 * accent unchanged. The manifest declares `supportsDark: true`
 * (registry.ts). NOTE: these are STARTER tokens — a catalog
 * instance copies them at creation (Admin > Appearance > Themes),
 * so an existing instance keeps its stored tokens until
 * edited/re-added there.
 *
 * Font tokens reference the shared brand stacks defined once in
 * app/globals.css (--font-brand-sans / --font-brand-display, perf
 * wave item 5); the resolved stacks are the platform allowlist's
 * Hind Siliguri-led stacks (THEME_FONT_STACKS in src/lib/themes.ts),
 * since this is a Bangla-first grocery layout.
 */
import type { ThemeTokens } from "@/lib/themes";

/** Signature hexes for the few places a token class cannot land
 *  the exact colour (the lavender surface token already covers
 *  most; these cover the deep-purple Buy Now and the gold chip).
 *  Everything else in the package uses token utilities. */
export const SHOBJI_COLORS = {
  primary: "#7438A8",
  primaryDeep: "#5B2A86",
  lavender: "#EFEAF9",
  gold: "#E9B949",
  savingGreen: "#219A62",
  whatsappGreen: "#1FA855",
  callPlum: "#3E2A5C",
} as const;

export const SHOBJI_TOKENS: ThemeTokens = {
  light: {
    /* Brand Colors */
    "--primary": "272 50% 44%", // #7438A8
    "--primary-foreground": "0 0% 100%",
    "--accent": "42 78% 60%", // #E9B949 gold
    "--accent-foreground": "272 45% 18%", // deep plum on gold

    /* Backgrounds */
    "--background": "0 0% 100%", // white
    "--foreground": "268 26% 14%", // #241B2E
    "--card": "0 0% 100%",
    "--card-foreground": "268 26% 14%",
    "--muted": "263 44% 96%", // #F5F2FA pale lavender-grey
    "--muted-foreground": "261 12% 45%", // #6E6480
    "--popover": "0 0% 100%",
    "--popover-foreground": "268 26% 14%",

    /* UI Elements */
    "--secondary": "260 56% 95%", // #EFEAF9 lavender
    "--secondary-foreground": "266 52% 24%", // #3A1E5E
    "--border": "261 38% 90%", // #E3DCF0
    "--input": "261 32% 85%", // #D5CBE8
    "--ring": "272 50% 44%", // primary purple

    /* Semantic */
    "--destructive": "4 69% 52%", // #D93B30
    "--destructive-foreground": "0 0% 100%",
    "--success": "152 65% 37%", // #219A62
    "--warning": "36 90% 46%", // #DE8A0C
    "--info": "221 83% 53%", // #2563EB

    /* Surfaces (RGB triplets) */
    "--c-surface": "255 255 255",
    "--c-surface-2": "239 234 249", // #EFEAF9 lavender
    "--c-bg-app": "255 255 255",
    "--c-text-main": "36 27 46", // #241B2E
    "--c-text-muted": "110 100 128", // #6E6480
    "--c-text-subtle": "110 100 128" /* contrast wave: subtle raised to muted for >=4.5:1 */, // #948BA6
    /* Brand/semantic RGB tokens (wave E6a, 2026-12-29): these were
       missing, so `brand-ink`/`brand-soft`/semantic-soft surfaces
       fell back to the platform indigo ramp. Values follow this
       palette (primary purple, lavender, saving green, gold). */
    "--c-surface-raised": "255 255 255",
    "--c-border-strong": "213 203 232", // #D5CBE8 = --input
    "--c-brand": "116 56 168", // #7438A8 = --primary
    "--c-brand-soft": "239 234 249", // #EFEAF9 = --secondary
    "--c-success": "33 154 98", // #219A62
    "--c-success-soft": "227 245 236",
    "--c-warning": "222 138 12", // #DE8A0C
    "--c-warning-soft": "253 243 224",
    "--c-danger": "217 59 48", // #D93B30
    "--c-danger-soft": "253 236 234",
    "--c-info": "37 99 235", // #2563EB = --info
    "--c-info-soft": "235 241 254",
    "--c-chart-1": "116 56 168",
    "--c-chart-2": "233 185 73",
    "--c-chart-3": "33 154 98",
    "--c-chart-4": "91 42 134", // #5B2A86 deep purple
    "--c-chart-5": "217 59 48",

    /* Gradients & Radius */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, color-mix(in srgb, hsl(var(--primary)) 68%, white) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #efeaf9 0%, #ffffff 100%)",
    // ~8px at the platform's radius scale (rounded-md === var(--radius)):
    // this layout's cards and panels are softly rounded.
    "--radius": "0.5rem",

    /* Shadows — soft and plum-tinted, in the family of the text
       colour rather than a neutral grey. */
    "--shadow-card":
      "0 1px 3px rgba(36, 27, 46, 0.05), 0 6px 16px -10px rgba(36, 27, 46, 0.10)",
    "--shadow-lift":
      "0 2px 6px rgba(36, 27, 46, 0.06), 0 14px 28px -12px rgba(36, 27, 46, 0.16)",
    "--shadow-pop":
      "0 6px 16px rgba(36, 27, 46, 0.10), 0 24px 48px -16px rgba(36, 27, 46, 0.22)",
    "--shadow-glow":
      "0 0 0 1px rgba(116, 56, 168, 0.22), 0 10px 28px -8px rgba(116, 56, 168, 0.45)",

    /* Typography — the shared brand stacks by reference (perf wave
       item 5): the literal stacks live once in app/globals.css as
       --font-brand-sans / --font-brand-display; the resolved values
       are the allowlist's Hind Siliguri-led stacks, unchanged. */
    "--font-sans": "var(--font-brand-sans)",
    "--font-display": "var(--font-brand-display)",
  },
  /* Real dark delta (supportsDark: true, wave E6a 2026-12-29):
     deep plum-charcoal surfaces (the lavender identity after
     dark), purple primary brightened so prices read on dark
     cards, gold accent unchanged. Contrast verified numerically:
     foreground 16.0:1 on background / 14.7:1 on card,
     muted-foreground 9.3:1 on card, subtle 7.3:1 on card,
     primary 5.7:1 on card, on-primary 6.0:1. Keys omitted
     (radius, fonts) inherit light via merge. */
  dark: {
    /* Brand Colors */
    "--primary": "268 70% 70%", // #B07FE8 brightened purple
    // Deep plum on bright purple (6.0:1) instead of white:
    "--primary-foreground": "265 55% 13%", // #1E0F33
    "--accent": "42 78% 60%", // #E9B949 gold (unchanged)
    "--accent-foreground": "265 50% 18%", // #2A1745 deep plum on gold

    /* Backgrounds */
    "--background": "264 32% 9%", // #16101F deep plum-charcoal
    "--foreground": "264 60% 95%", // #F1EBFA lavender-white text
    "--card": "261 36% 14%", // #201731
    "--card-foreground": "264 60% 95%",
    "--muted": "261 35% 18%", // #291E3E
    "--muted-foreground": "261 34% 80%", // #C6BADD (9.3:1 on card)
    "--popover": "261 36% 14%", // #201731
    "--popover-foreground": "264 60% 95%",

    /* UI Elements */
    "--secondary": "264 39% 22%", // #33224D deep lavender
    "--secondary-foreground": "264 60% 95%", // lavender-white on secondary
    "--border": "263 34% 26%", // #3D2C59
    "--input": "262 30% 32%", // #4A3869
    "--ring": "268 70% 70%", // primary purple

    /* Semantic — brightened so they read as text on dark cards */
    "--destructive": "5 83% 65%", // #F06A5E (5.6:1 on card)
    "--destructive-foreground": "0 0% 100%",
    "--success": "157 57% 49%", // #35C48D
    "--warning": "37 91% 55%", // #F5A623
    "--info": "219 86% 72%", // #7AA5F5

    /* Surfaces (RGB triplets) */
    "--c-surface": "32 23 49", // #201731 = card
    "--c-surface-2": "41 30 62", // #291E3E = muted
    "--c-bg-app": "22 16 31", // #16101F = background
    "--c-text-main": "241 235 250", // #F1EBFA
    "--c-text-muted": "198 186 221", // #C6BADD
    "--c-text-subtle": "178 162 204", // #B2A2CC (7.3:1 on card)
    "--c-surface-raised": "41 30 62", // #291E3E one step above card
    "--c-border-strong": "74 56 105", // #4A3869 = --input
    "--c-brand": "176 127 232", // #B07FE8 = --primary
    "--c-brand-soft": "51 34 77", // #33224D = --secondary
    "--c-success": "53 196 141", // #35C48D
    "--c-success-soft": "18 53 40", // #123528
    "--c-warning": "245 166 35", // #F5A623
    "--c-warning-soft": "58 42 18", // #3A2A12
    "--c-danger": "240 106 94", // #F06A5E
    "--c-danger-soft": "61 29 26", // #3D1D1A
    "--c-info": "122 165 245", // #7AA5F5
    "--c-info-soft": "28 42 69", // #1C2A45
    "--c-chart-1": "176 127 232",
    "--c-chart-2": "233 185 73",
    "--c-chart-3": "53 196 141",
    "--c-chart-4": "122 165 245", // lifted blue (deep purple vanishes on dark)
    "--c-chart-5": "240 106 94",

    /* Gradients — CTA gradient holds; soft gradient goes
       plum-dark so hero fallbacks stay dark. */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, color-mix(in srgb, hsl(var(--primary)) 68%, white) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #33224d 0%, #16101f 100%)",

    /* Shadows — true-black depth on dark surfaces. */
    "--shadow-card":
      "0 1px 3px rgba(0, 0, 0, 0.4), 0 6px 16px -10px rgba(0, 0, 0, 0.5)",
    "--shadow-lift":
      "0 2px 6px rgba(0, 0, 0, 0.45), 0 14px 28px -12px rgba(0, 0, 0, 0.55)",
    "--shadow-pop":
      "0 6px 16px rgba(0, 0, 0, 0.5), 0 24px 48px -16px rgba(0, 0, 0, 0.6)",
    "--shadow-glow":
      "0 0 0 1px rgba(176, 127, 232, 0.3), 0 10px 28px -8px rgba(176, 127, 232, 0.4)",
  },
};
