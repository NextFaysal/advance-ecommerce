/**
 * /robots.txt — public storefront crawlable; admin + API surfaces
 * are not for crawlers. Points at the ADV-17 sitemap plus the
 * product image sitemap (app/image-sitemap.xml/route.ts).
 */
import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/admin",
          "/api/",
          "/pay/",
          "/sandbox/",
          // SEO wave (2026-12-06): transactional / per-visitor /
          // role surfaces — nothing here is indexable content.
          "/cart",
          "/checkout",
          "/account",
          "/track",
          "/f/",
          "/owner",
          "/rider",
          "/warehouse",
          "/reseller",
          "/vendor",
        ],
      },
    ],
    sitemap: [`${baseUrl}/sitemap.xml`, `${baseUrl}/image-sitemap.xml`],
  };
}
