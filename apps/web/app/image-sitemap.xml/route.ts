/**
 * /image-sitemap.xml — product image sitemap (SEO wave 2 follow-up,
 * 2026-12-06). Next's MetadataRoute.Sitemap cannot emit the Google
 * image extension, so this is a plain route handler producing the
 * XML by hand: one <url> per locale-prefixed PDP URL (mirroring
 * sitemap.ts's /bn + /en product entries) carrying every gallery
 * image of the product as an <image:image> entry, so Google Images
 * can discover and index the catalogue's product photography.
 *
 * The product query mirrors sitemap.ts's EXACTLY — the PDP live
 * gate (ACTIVE + not deleted + publishAt null-or-past) — so a
 * product is never advertised here before its page exists. Capped
 * at 5000 products (the sitemap protocol's 50k-URL ceiling leaves
 * ample headroom at 2 URLs per product). Like sitemap.ts, a DB
 * failure degrades to an empty urlset instead of a 500: a broken
 * sitemap response is worse for crawling than an empty one.
 */
import { prisma } from "@advance-ecommerce/db";
import { localePath, type Locale } from "@/i18n/locale";

export const dynamic = "force-dynamic";

const MAX_PRODUCTS = 5000;
const LOCALES: readonly Locale[] = ["bn", "en"];

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function GET(): Promise<Response> {
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const urls: string[] = [];

  try {
    const now = new Date();
    const products = await prisma.product.findMany({
      // The PDP live gate, mirrored exactly (same predicate as
      // sitemap.ts's product query).
      where: {
        status: "ACTIVE",
        deletedAt: null,
        OR: [{ publishAt: null }, { publishAt: { lte: now } }],
      },
      select: {
        slug: true,
        images: { select: { url: true }, orderBy: { sortOrder: "asc" } },
      },
      orderBy: { updatedAt: "desc" },
      take: MAX_PRODUCTS,
    });
    for (const product of products) {
      if (product.images.length === 0) continue;
      const imagesXml = product.images
        .map((image) => {
          const loc = image.url.startsWith("http") ? image.url : `${baseUrl}${image.url}`;
          return `<image:image><image:loc>${xmlEscape(loc)}</image:loc></image:image>`;
        })
        .join("");
      for (const locale of LOCALES) {
        const pageUrl = `${baseUrl}${localePath(locale, `/product/${product.slug}`)}`;
        urls.push(`<url><loc>${xmlEscape(pageUrl)}</loc>${imagesXml}</url>`);
      }
    }
  } catch {
    // DB not ready — empty urlset, same honest-degrade pattern as
    // sitemap.ts's per-section catches.
  }

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" ` +
    `xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">` +
    urls.join("") +
    `</urlset>`;

  return new Response(xml, {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
}
