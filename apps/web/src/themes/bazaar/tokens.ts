/**
 * Bazaar theme — hand-authored token set (doc 24 §1 palette, doc 25
 * wave S4a).
 *
 * NOT generator output: the palette generator drifts hues (doc 24
 * audit §3), so every value here is authored directly from the
 * package's palette and converted hex → "H S% L%" triplet
 * programmatically, then hard-coded. Colour tokens follow the
 * platform catalogue format (src/lib/themes.ts THEME_TOKEN_META):
 * HSL triplets for `hsl` tokens, "R G B" triplets for the `--c-*`
 * RGB tokens, full strings for gradients/shadows/fonts.
 *
 * Palette (our design values for a grocery-store layout):
 * - Primary orange  #F5801F — prices, primary actions, badges.
 * - Deep green      #102E2A — the category nav bar, dark surfaces.
 * - Cream           #FFFBF5 — page background.
 * - Pale blue-grey  #F0F4F7 — muted/listing surface.
 * - Saving green    #2EBE7A — discount/savings accents.
 * - Sale red        #EE3B2E — destructive.
 * - Text            #1E2A32.
 *
 * Dark map is a full authored delta (wave E4, 2026-12-29): deep
 * warm charcoal-brown surfaces harmonising with the cream light
 * background, the same orange/green identity brightened for dark
 * cards. The manifest declares `supportsDark: true` (registry.ts).
 * NOTE: these are STARTER tokens — a catalog instance copies them
 * at creation (Admin > Appearance > Themes), so an existing
 * instance keeps its stored tokens until edited/re-added there.
 *
 * Font tokens reference the shared brand stacks defined once in
 * app/globals.css (--font-brand-sans / --font-brand-display, perf
 * wave item 5); the resolved stacks are the platform allowlist's
 * Hind Siliguri-led stacks (THEME_FONT_STACKS in src/lib/themes.ts),
 * since this is a Bangla-first grocery layout.
 */
import type { ThemeTokens } from "@/lib/themes";

export const BAZAAR_TOKENS: ThemeTokens = {
  light: {
    /* Brand Colors */
    "--primary": "27 91% 54%", // #F5801F
    "--primary-foreground": "0 0% 100%",
    "--accent": "39 100% 56%", // #FFB020 warm amber
    "--accent-foreground": "172 48% 12%", // #102E2A on amber
    // Navigation-bar surface: category bar, monogram, Buy Now.
    // A real catalogue token (merchant-editable in Admin), not a
    // hard-coded hex — full dynamic colour (2026-12-19).
    "--nav": "172 48% 12%", // #102E2A deep green
    "--nav-foreground": "0 0% 100%",

    /* Backgrounds */
    "--background": "36 100% 98%", // #FFFBF5 cream
    "--foreground": "204 25% 16%", // #1E2A32
    "--card": "0 0% 100%",
    "--card-foreground": "204 25% 16%",
    "--muted": "206 30% 95%", // #F0F4F7 pale blue-grey
    "--muted-foreground": "207 21% 35%", // #47586B (contrast wave: 7.3:1 on white)
    "--popover": "0 0% 100%",
    "--popover-foreground": "204 25% 16%",

    /* UI Elements */
    "--secondary": "32 87% 94%", // #FDF1E3 warm cream tint
    "--secondary-foreground": "172 48% 12%", // #102E2A
    "--border": "35 28% 88%", // #E9E2D8 warm light grey
    "--input": "35 27% 82%", // #DED4C6
    "--ring": "27 91% 54%", // primary orange

    /* Semantic */
    "--destructive": "4 85% 56%", // #EE3B2E
    "--destructive-foreground": "0 0% 100%",
    "--success": "152 61% 46%", // #2EBE7A saving green
    "--warning": "37 90% 48%", // #E8930C
    "--info": "221 83% 53%", // #2563EB

    /* Surfaces (RGB triplets) */
    "--c-surface": "255 255 255",
    "--c-surface-2": "240 244 247", // #F0F4F7
    "--c-bg-app": "255 251 245", // #FFFBF5
    "--c-text-main": "30 42 50", // #1E2A32
    "--c-text-muted": "71 88 107", // #47586B (contrast wave)
    "--c-text-subtle": "91 107 118", // #5B6B76 (contrast wave: was #7A8894 at 3.64:1, now 5.51:1)
    /* Brand/semantic RGB tokens (wave E2, 2026-12-29): these were
       missing, so `brand-ink`/`brand-soft`/semantic-soft surfaces
       fell back to the platform indigo ramp. Values follow this
       palette (primary orange, saving green, sale red, warm tints). */
    "--c-surface-raised": "255 255 255",
    "--c-border-strong": "222 212 198", // #DED4C6 = --input
    "--c-brand": "245 128 31", // #F5801F = --primary
    "--c-brand-soft": "253 241 227", // #FDF1E3 = --secondary
    "--c-success": "46 190 122", // #2EBE7A
    "--c-success-soft": "231 248 239",
    "--c-warning": "232 147 12", // #E8930C
    "--c-warning-soft": "253 243 224",
    "--c-danger": "238 59 46", // #EE3B2E
    "--c-danger-soft": "253 236 234",
    "--c-info": "37 99 235", // #2563EB = --info
    "--c-info-soft": "235 241 254",
    "--c-chart-1": "245 128 31",
    "--c-chart-2": "255 176 32",
    "--c-chart-3": "46 190 122",
    "--c-chart-4": "16 46 42",
    "--c-chart-5": "238 59 46",

    /* Gradients & Radius */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, hsl(var(--accent)) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #fdf1e3 0%, #fffbf5 100%)",
    // ~6px at the platform's radius scale (rounded-md === var(--radius)):
    // the reference layout's buttons are small-radius rectangles.
    "--radius": "0.375rem",

    /* Shadows — deliberately softer/flatter than Aurora's indigo set,
       tinted with the text colour instead of indigo. */
    "--shadow-card":
      "0 1px 2px rgba(30, 42, 50, 0.05), 0 4px 12px -8px rgba(30, 42, 50, 0.08)",
    "--shadow-lift":
      "0 2px 4px rgba(30, 42, 50, 0.06), 0 10px 20px -10px rgba(30, 42, 50, 0.14)",
    "--shadow-pop":
      "0 4px 12px rgba(30, 42, 50, 0.08), 0 20px 40px -12px rgba(30, 42, 50, 0.2)",
    "--shadow-glow":
      "0 0 0 1px rgba(245, 128, 31, 0.22), 0 10px 28px -8px rgba(245, 128, 31, 0.45)",

    /* Typography — the shared brand stacks by reference (perf wave
       item 5): the literal stacks live once in app/globals.css as
       --font-brand-sans / --font-brand-display; the resolved values
       are the allowlist's Hind Siliguri-led stacks, unchanged. */
    "--font-sans": "var(--font-brand-sans)",
    "--font-display": "var(--font-brand-display)",
  },
  /* Real dark delta (supportsDark: true, wave E4 2026-12-29):
     warm charcoal-brown surfaces (the cream identity after dark),
     orange primary brightened so prices read on dark cards, deep
     green nav lifted so the category bar stays visible against
     the page. Contrast verified numerically: foreground 15.9:1 on
     background / 14.6:1 on card, muted-foreground 9.0:1 on card,
     subtle 7.2:1 on card, primary 7.0:1 on card, white 8.0:1 on
     nav. Keys omitted (radius, fonts) inherit light via merge. */
  dark: {
    /* Brand Colors */
    "--primary": "28 93% 57%", // #F78B2D brightened orange
    // Deep brown on orange (7.5:1) instead of white (2.4:1):
    "--primary-foreground": "26 85% 7%", // #241203
    "--accent": "39 100% 56%", // #FFB020 warm amber (unchanged)
    "--accent-foreground": "172 48% 12%", // #102E2A on amber
    "--nav": "158 72% 21%", // #0F5C40 lifted deep green
    "--nav-foreground": "0 0% 100%",

    /* Backgrounds */
    "--background": "26 18% 8%", // #171310 warm charcoal-brown
    "--foreground": "36 38% 92%", // #F3EDE4 warm cream text
    "--card": "27 20% 11%", // #211B16
    "--card-foreground": "36 38% 92%",
    "--muted": "28 22% 14%", // #2A221B
    "--muted-foreground": "34 24% 72%", // #C9BAA6 (9.0:1 on card)
    "--popover": "27 20% 11%", // #211B16
    "--popover-foreground": "36 38% 92%",

    /* UI Elements */
    "--secondary": "32 41% 16%", // #3A2A18 warm brown tint
    "--secondary-foreground": "36 38% 92%", // cream on secondary
    "--border": "28 18% 20%", // #3D332A
    "--input": "28 19% 24%", // #4A3E33
    "--ring": "28 93% 57%", // primary orange

    /* Semantic — brightened so they read as text on dark cards */
    "--destructive": "4 85% 62%", // #F0564A (5.0:1 on card)
    "--destructive-foreground": "0 0% 100%",
    "--success": "153 60% 53%", // #3ECF8E
    "--warning": "37 91% 55%", // #F5A623
    "--info": "219 81% 69%", // #6E9BF0

    /* Surfaces (RGB triplets) */
    "--c-surface": "33 27 22", // #211B16 = card
    "--c-surface-2": "42 34 27", // #2A221B = muted
    "--c-bg-app": "23 19 16", // #171310 = background
    "--c-text-main": "243 237 228", // #F3EDE4
    "--c-text-muted": "201 186 166", // #C9BAA6
    "--c-text-subtle": "183 166 143", // #B7A68F (7.2:1 on card)
    "--c-surface-raised": "42 34 27", // #2A221B one step above card
    "--c-border-strong": "74 62 51", // #4A3E33 = --input
    "--c-brand": "247 139 45", // #F78B2D = --primary
    "--c-brand-soft": "58 42 24", // #3A2A18 = --secondary
    "--c-success": "62 207 142", // #3ECF8E
    "--c-success-soft": "20 53 42", // #14352A
    "--c-warning": "245 166 35", // #F5A623
    "--c-warning-soft": "58 42 18", // #3A2A12
    "--c-danger": "240 86 74", // #F0564A
    "--c-danger-soft": "61 29 26", // #3D1D1A
    "--c-info": "110 155 240", // #6E9BF0
    "--c-info-soft": "28 42 69", // #1C2A45
    "--c-chart-1": "247 139 45",
    "--c-chart-2": "255 176 32",
    "--c-chart-3": "62 207 142",
    "--c-chart-4": "31 163 122", // lifted green (deep green vanishes on dark)
    "--c-chart-5": "240 86 74",

    /* Gradients — CTA gradient holds; soft gradient goes warm-dark
       so hero fallbacks stay dark (was indigo-navy fallback). */
    "--brand-gradient": "linear-gradient(135deg, hsl(var(--primary)) 0%, hsl(var(--accent)) 100%)",
    "--brand-soft-gradient": "linear-gradient(135deg, #3a2a18 0%, #171310 100%)",

    /* Shadows — true-black depth on dark surfaces. */
    "--shadow-card":
      "0 1px 2px rgba(0, 0, 0, 0.4), 0 4px 12px -8px rgba(0, 0, 0, 0.5)",
    "--shadow-lift":
      "0 2px 6px rgba(0, 0, 0, 0.45), 0 14px 28px -12px rgba(0, 0, 0, 0.55)",
    "--shadow-pop":
      "0 6px 16px rgba(0, 0, 0, 0.5), 0 24px 48px -12px rgba(0, 0, 0, 0.6)",
    "--shadow-glow":
      "0 0 0 1px rgba(247, 139, 45, 0.3), 0 10px 28px -8px rgba(247, 139, 45, 0.4)",
  },
};
