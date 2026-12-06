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
export default nextConfig;
