// @sentry/nextjs is CommonJS — a named ESM import throws at config
// load, so take withSentryConfig off the default export. NOTE (wave
// O3): in @sentry/nextjs v11 the helper is NOT exported from the
// package root at all — it lives on the ./config subpath. The root
// import silently yielded `undefined`, which would have crashed the
// first build that actually set a DSN; verified against the installed
// 11.23.0 exports.
import sentryNextjsConfig from "@sentry/nextjs/config";
const { withSentryConfig } = sentryNextjsConfig;

// @next/bundle-analyzer is CommonJS too (Optimization wave O3). It is
// applied ONLY when ANALYZE=true is in the build env (see the export
// at the bottom) — otherwise this import is inert and normal builds
// are byte-for-byte the config they were before.
import bundleAnalyzer from "@next/bundle-analyzer";
const withBundleAnalyzer = bundleAnalyzer({ enabled: true });

// Perf wave (2026-12-06): the merchant storage public base
// (STORAGE_PUBLIC_URL — the same env src/catalog/media-server.ts
// resolves) as an image remotePattern, added ONLY when the env is
// set and parses as a URL: merchant-uploaded product photos live
// there, and without the pattern next/image refuses to optimise
// them. No hardcoded host guesses — unset env, no pattern.
const storagePublicPattern = (() => {
  const raw = process.env.STORAGE_PUBLIC_URL;
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return {
      protocol: parsed.protocol.replace(":", ""),
      hostname: parsed.hostname,
      pathname: "/**",
    };
  } catch {
    return null;
  }
})();

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // W4 (2026-12-19): never advertise the framework.
  poweredByHeader: false,
  transpilePackages: ["@advance-ecommerce/db", "@advance-ecommerce/validators"],
  // instrumentation.ts (server-start DB wiring for feature flags +
  // coupon snapshot) needs the hook enabled on Next 14.
  experimental: {
    instrumentationHook: true,
    serverComponentsExternalPackages: ["@prisma/client", ".prisma/client", "bullmq", "ioredis", "nodemailer"],
  },
  // Image optimization (speed wave batch 2): AVIF/WebP output for
  // next/image. Remote hosts: demo placeholder photos (picsum) plus the
  // object-storage hosts merchant uploads will live on later (R2 public
  // buckets, R2 S3-compatible endpoint, AWS S3).
  images: {
    formats: ["image/avif", "image/webp"],
    // Perf wave (2026-12-06): deviceSizes capped at 1920 — the
    // storefront never renders wider than the 1440px shell, so the
    // 2048/3840 optimizer variants were pure waste.
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    remotePatterns: [
      { protocol: "https", hostname: "picsum.photos" },
      { protocol: "https", hostname: "*.r2.dev" },
      { protocol: "https", hostname: "*.cloudflarestorage.com" },
      { protocol: "https", hostname: "*.amazonaws.com" },
      ...(storagePublicPattern ? [storagePublicPattern] : []),
    ],
  },
  // Static-asset cache headers (speed wave batch 2): generated PWA icons
  // are content-stable, so cache them immutably for a year; the manifest
  // changes rarely (1 day); the service worker itself must revalidate on
  // every load so updates ship promptly.
  async headers() {
    return [
      {
        // Security headers on every route (W4, 2026-12-19 — live
        // test found none of these). CSP is frame-ancestors ONLY:
        // a full script-src policy would break the inline bootstrap
        // scripts (locale/theme) and merchant tracking pixels.
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'self'",
          },
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(), geolocation=(), payment=(self), interest-cohort=()",
          },
        ],
      },
      {
        source: "/icons/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
      },
      {
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
      },
    ];
  },
};
// Bundle analyzer (wave O3): applied only for ANALYZE=true builds,
// inside the Sentry wrap so an analysed production build still gets
// the Sentry treatment when a DSN is set. With ANALYZE unset the
// exported config is exactly what it was before this wrapper existed.
const analysedConfig =
  process.env.ANALYZE === "true" ? withBundleAnalyzer(nextConfig) : nextConfig;

// Sentry (Wave D, 2026-12-06): the config is wrapped ONLY when a DSN
// is present in the build env — with neither SENTRY_DSN nor
// NEXT_PUBLIC_SENTRY_DSN set, the exported config is the plain object
// above and the Sentry webpack plugin never runs (the runtime configs
// in sentry.*.config.ts are env-gated no-ops the same way). When a DSN
// IS set, the wrap injects the browser config into the client bundle;
// source-map upload additionally needs SENTRY_AUTH_TOKEN (plus
// org/project plugin options) and is silently skipped without it.
export default process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN
  ? withSentryConfig(analysedConfig, { silent: true })
  : analysedConfig;
