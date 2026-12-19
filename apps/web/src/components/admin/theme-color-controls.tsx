"use client";

/**
 * Merchant-friendly colour controls for the theme editor
 * (full dynamic colour, 2026-12-19).
 *
 * The token catalogue stores HSL triplets ("27 91% 54%") and RGB
 * triplets ("255 251 245") — exact, but not something a merchant
 * should have to type. These controls put a native colour picker
 * (plus a hex readout) in front of the same tokens:
 *
 *   - TokenColorPicker: one picker bound to one hsl/rgb token,
 *     used beside every colour token in the detailed editor.
 *   - QuickColorsPanel: the six colours a merchant actually asks
 *     for (primary, navigation bar, accent, background, success/
 *     saving, sale/destructive) as large pickers at the top of the
 *     editor. Changing primary/accent also refreshes the ring and
 *     brand gradient, and background also refreshes the RGB app
 *     background, so one pick recolours every surface that follows
 *     that colour instead of leaving stale companions behind.
 *
 * Tokens remain the single source of truth — these controls only
 * edit the same light-token map the detailed section edits.
 */
import { THEME_TOKEN_META, type ThemeTokens, type TokenType } from "@/lib/themes";
import { fmtHsl, hexToHsl, hslToHex } from "@/lib/theme-palette-generator";

/** Parse an hsl/rgb token value to a #rrggbb hex for <input type=color>. */
export function tokenToHex(
  value: string | undefined,
  type: TokenType,
  fallbackValue?: string,
): string {
  const raw = (value ?? "").trim() || (fallbackValue ?? "").trim();
  if (type === "hsl") {
    const m = raw.match(/^(-?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/);
    if (m) return hslToHex(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  if (type === "rgb") {
    const m = raw.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})$/);
    if (m) {
      return `#${m
        .slice(1)
        .map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0"))
        .join("")}`;
    }
  }
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase();
  return "#000000";
}

/** Convert a picked hex back into the token's stored format. */
export function hexToToken(hex: string, type: TokenType): string {
  if (type === "rgb") {
    const n = parseInt(hex.replace(/^#/, ""), 16);
    return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
  }
  const [h, s, l] = hexToHsl(hex);
  return fmtHsl(h, s, l);
}

/**
 * The 3-swatch gallery preview, derived from the tokens being saved
 * (primary / navigation / background) so the theme list always
 * shows the colours the storefront will actually wear.
 */
export function previewFromTokens(tokens: ThemeTokens): string[] {
  const light = tokens.light;
  return [
    tokenToHex(light["--primary"], "hsl", THEME_TOKEN_META["--primary"]?.lightDefault),
    tokenToHex(light["--nav"], "hsl", THEME_TOKEN_META["--nav"]?.lightDefault),
    tokenToHex(light["--background"], "hsl", THEME_TOKEN_META["--background"]?.lightDefault),
  ];
}

export function TokenColorPicker({
  value,
  type,
  fallbackValue,
  label,
  onChange,
}: {
  value: string | undefined;
  type: TokenType;
  fallbackValue?: string;
  label: string;
  onChange: (tokenValue: string) => void;
}) {
  return (
    <input
      type="color"
      aria-label={label}
      title={label}
      value={tokenToHex(value, type, fallbackValue)}
      onChange={(e) => onChange(hexToToken(e.target.value, type))}
      className="h-9 w-11 shrink-0 cursor-pointer rounded-lg border border-border bg-card p-0.5"
    />
  );
}

export interface QuickColorLabels {
  title: string;
  desc: string;
  primary: string;
  nav: string;
  accent: string;
  background: string;
  success: string;
  destructive: string;
}

export function QuickColorsPanel({
  tokens,
  onTokensChange,
  labels,
}: {
  tokens: ThemeTokens;
  onTokensChange: (tokens: ThemeTokens) => void;
  labels: QuickColorLabels;
}) {
  const light = tokens.light;

  function patchLight(patch: Record<string, string>) {
    onTokensChange({ ...tokens, light: { ...light, ...patch } });
  }

  function hexOf(key: string): string {
    return tokenToHex(light[key], "hsl", THEME_TOKEN_META[key]?.lightDefault);
  }

  function gradient(primaryHex: string, accentHex: string): string {
    return `linear-gradient(135deg, ${primaryHex} 0%, ${accentHex} 100%)`;
  }

  const fields: Array<{
    key: string;
    label: string;
    apply: (hex: string) => void;
  }> = [
    {
      key: "--primary",
      label: labels.primary,
      apply: (hex) =>
        patchLight({
          "--primary": hexToToken(hex, "hsl"),
          "--ring": hexToToken(hex, "hsl"),
          "--brand-gradient": gradient(hex, hexOf("--accent")),
        }),
    },
    {
      key: "--nav",
      label: labels.nav,
      apply: (hex) => patchLight({ "--nav": hexToToken(hex, "hsl") }),
    },
    {
      key: "--accent",
      label: labels.accent,
      apply: (hex) =>
        patchLight({
          "--accent": hexToToken(hex, "hsl"),
          "--brand-gradient": gradient(hexOf("--primary"), hex),
        }),
    },
    {
      key: "--background",
      label: labels.background,
      apply: (hex) =>
        patchLight({
          "--background": hexToToken(hex, "hsl"),
          "--c-bg-app": hexToToken(hex, "rgb"),
        }),
    },
    {
      key: "--success",
      label: labels.success,
      apply: (hex) => patchLight({ "--success": hexToToken(hex, "hsl") }),
    },
    {
      key: "--destructive",
      label: labels.destructive,
      apply: (hex) => patchLight({ "--destructive": hexToToken(hex, "hsl") }),
    },
  ];

  return (
    <div className="rounded-3xl border border-border/60 bg-card p-5 shadow-card">
      <h2 className="text-sm font-bold text-text-main">{labels.title}</h2>
      <p className="mt-1 text-xs leading-5 text-text-muted">{labels.desc}</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {fields.map((field) => {
          const hex = hexOf(field.key);
          return (
            <label
              key={field.key}
              className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-2xl border border-border/60 bg-background px-3 py-2 transition hover:border-primary/50"
            >
              <input
                type="color"
                aria-label={field.label}
                value={hex}
                onChange={(e) => field.apply(e.target.value)}
                className="h-11 w-14 shrink-0 cursor-pointer rounded-lg border border-border bg-card p-0.5"
              />
              <span className="min-w-0">
                <span className="block truncate text-xs font-bold text-text-main">
                  {field.label}
                </span>
                <span className="block font-mono text-[11px] uppercase text-text-muted">
                  {hex}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
