/**
 * /vendor-shop/[slug] — public vendor shop page (Phase 4).
 *
 * Gate: module.multi_vendor (the marketplace switch). OFF, unknown
 * slug, or a PENDING/REJECTED vendor = real 404. A SUSPENDED vendor
 * renders an honest paused notice with NO products and noindex.
 * An ACTIVE vendor shows logo/monogram, name, bilingual description,
 * member-since + locality, and a grid of ONLY its APPROVED listings
 * whose catalog product is ACTIVE/live (src/vendors/public-presence).
 * Phone/email/address/payout/commission never render here.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatBdt } from "@/checkout/pricing";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, localePath, pick, type Locale } from "@/i18n/locale";
import { buildItemListJsonLd, serializeJsonLd, siteBaseUrl } from "@/seo/json-ld";
import { truncateMetaDescription } from "@/seo/store";
import { BrandMark } from "@/themes/brand-mark";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { DigitText } from "@/components/ui/numerals";
import {
  getPublicVendorShop,
  type PublicVendorShopProduct,
} from "@/vendors/public-presence";

export const dynamic = "force-dynamic";

const STRINGS = {
  bn: {
    notFoundTitle: "দোকান পাওয়া যায়নি",
    metaFallback: "{name}-এর সব পণ্য একসাথে দেখুন।",
    home: "হোম",
    memberSince: "{date} থেকে সদস্য",
    productCount: "{count}টি পণ্য",
    productsTitle: "এই দোকানের পণ্য",
    empty: "এই দোকানে এখন কোনো পণ্য পাওয়া যাচ্ছে না। পরে আবার দেখুন।",
    pausedTitle: "দোকানটি সাময়িকভাবে বন্ধ আছে",
    pausedBody:
      "{name} এই মুহূর্তে বিক্রি করছে না। দোকানটি আবার চালু হলে এখানেই পণ্য দেখতে পাবেন।",
    browseStore: "স্টোরের সব পণ্য দেখুন",
    soldBy: "বিক্রেতা: {name}",
    outOfStock: "স্টক শেষ",
    priceOnRequest: "দামের জন্য যোগাযোগ করুন",
  },
  en: {
    notFoundTitle: "Shop not found",
    metaFallback: "Shop all products from {name} in one place.",
    home: "Home",
    memberSince: "Member since {date}",
    productCount: "{count} products",
    productsTitle: "Products from this shop",
    empty: "This shop has no products available right now. Please check back later.",
    pausedTitle: "This shop is temporarily paused",
    pausedBody:
      "{name} is not selling at the moment. When the shop reopens, its products will appear here.",
    browseStore: "Browse all store products",
    soldBy: "Sold by {name}",
    outOfStock: "Out of stock",
    priceOnRequest: "Contact for price",
  },
} satisfies Record<Locale, Record<string, string>>;

function descriptionFor(
  locale: Locale,
  shop: { descriptionBn: string | null; descriptionEn: string | null },
): string {
  const primary = locale === "en" ? shop.descriptionEn : shop.descriptionBn;
  const fallback = locale === "en" ? shop.descriptionBn : shop.descriptionEn;
  return (primary ?? "").trim() || (fallback ?? "").trim();
}

export async function generateMetadata({
  params,
}: {
  params: { slug: string };
}): Promise<Metadata> {
  const locale = await getRequestLocale();
  const s = pick(locale, STRINGS);
  const result = await getPublicVendorShop(decodeURIComponent(params.slug));
  if (result.state === "not_found") {
    return { title: s.notFoundTitle, robots: { index: false, follow: false } };
  }
  if (result.state === "paused") {
    return {
      title: result.name,
      robots: { index: false, follow: false },
    };
  }
  const { shop } = result;
  const description =
    truncateMetaDescription(descriptionFor(locale, shop)) ||
    interpolate(s.metaFallback, { name: shop.name });
  const canonical = `/vendor-shop/${shop.slug}`;
  return {
    title: shop.name,
    description,
    alternates: { canonical },
    openGraph: {
      title: shop.name,
      description,
      type: "website",
      url: canonical,
      locale: locale === "en" ? "en_US" : "bn_BD",
      ...(shop.logoUrl ? { images: [{ url: shop.logoUrl, alt: shop.name }] } : {}),
    },
    twitter: {
      card: shop.logoUrl ? "summary_large_image" : "summary",
      title: shop.name,
      description,
      ...(shop.logoUrl ? { images: [shop.logoUrl] } : {}),
    },
  };
}

function ProductCard({
  product,
  locale,
  shopName,
}: {
  product: PublicVendorShopProduct;
  locale: Locale;
  shopName: string;
}) {
  const s = pick(locale, STRINGS);
  const title = locale === "en" ? product.titleEn || product.titleBn : product.titleBn;
  return (
    <article className="group min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-card transition hover:shadow-lg">
      <Link href={localePath(locale, `/product/${product.slug}`)} className="block">
        <span className="relative block aspect-square overflow-hidden bg-bg-app">
          {product.imageUrl ? (
            // Vendor/catalog image URLs are merchant data (any host);
            // plain img mirrors BrandMark's logo handling.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={product.imageUrl}
              alt={title}
              loading="lazy"
              className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center p-4 text-center font-display text-lg font-bold text-text-muted">
              {title}
            </span>
          )}
          {!product.inStock ? (
            <span className="absolute left-2 top-2 rounded-full bg-text-main/80 px-2.5 py-1 text-[11px] font-semibold text-bg-app">
              {s.outOfStock}
            </span>
          ) : null}
        </span>
        <span className="block p-3 sm:p-4">
          <span className="line-clamp-2 min-h-10 text-sm font-medium leading-5 text-text-main">
            {title}
          </span>
          <span className="mt-1 block truncate text-xs text-text-muted">
            {interpolate(s.soldBy, { name: shopName })}
          </span>
          <span className="mt-2 flex flex-wrap items-baseline gap-x-2">
            {product.priceOnRequest || product.pricePoisha === null ? (
              <span className="text-sm font-semibold text-text-main">
                {s.priceOnRequest}
              </span>
            ) : (
              <>
                <span className="text-base font-bold text-text-main">
                  <DigitText text={formatBdt(product.pricePoisha)} />
                </span>
                {product.compareAtPoisha !== null ? (
                  <span className="text-xs text-text-muted line-through">
                    <DigitText text={formatBdt(product.compareAtPoisha)} />
                  </span>
                ) : null}
              </>
            )}
          </span>
        </span>
      </Link>
    </article>
  );
}

export default async function VendorShopPage({
  params,
}: {
  params: { slug: string };
}) {
  const locale = await getRequestLocale();
  const s = pick(locale, STRINGS);
  const result = await getPublicVendorShop(decodeURIComponent(params.slug));
  if (result.state === "not_found") notFound();

  if (result.state === "paused") {
    return (
      <main className="mx-auto min-w-0 max-w-3xl px-4 py-10 sm:px-6 lg:py-14">
        <div className="rounded-3xl border border-border bg-card p-6 text-center shadow-card sm:p-10">
          <div className="flex justify-center">
            <BrandMark
              name={result.name}
              logoUrl={result.logoUrl}
              className="h-20 w-20 rounded-2xl text-2xl"
              imgClassName="p-2"
            />
          </div>
          <h1 className="mt-4 break-words font-display text-h1 text-text-main [overflow-wrap:anywhere]">
            {result.name}
          </h1>
          <p role="status" className="mt-2 text-base font-semibold text-text-main">
            {s.pausedTitle}
          </p>
          <p className="mx-auto mt-2 max-w-md text-sm leading-7 text-text-muted">
            {interpolate(s.pausedBody, { name: result.name })}
          </p>
          <Link
            href="/shop"
            className="brand-gradient mt-6 inline-flex min-h-11 items-center rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
          >
            {s.browseStore}
          </Link>
        </div>
      </main>
    );
  }

  const { shop } = result;
  const description = descriptionFor(locale, shop);
  const memberSince = new Date(shop.memberSince).toLocaleDateString(
    locale === "en" ? "en-GB" : "bn-BD",
    { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dhaka" },
  );
  const locality = [shop.district, shop.division].filter(Boolean).join(", ");
  const baseUrl = siteBaseUrl();
  const shopUrl = `${baseUrl}/vendor-shop/${shop.slug}`;
  const jsonLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Store",
        name: shop.name,
        url: shopUrl,
        ...(shop.logoUrl ? { logo: shop.logoUrl, image: shop.logoUrl } : {}),
        ...(description ? { description } : {}),
        ...(locality
          ? {
              address: {
                "@type": "PostalAddress",
                addressLocality: shop.district ?? undefined,
                addressRegion: shop.division ?? undefined,
                addressCountry: "BD",
              },
            }
          : {}),
      },
      buildItemListJsonLd(
        shop.products.map((p) => ({
          name: locale === "en" ? p.titleEn || p.titleBn : p.titleBn,
          url: `${baseUrl}${localePath(locale, `/product/${p.slug}`)}`,
        })),
      ),
    ],
  };

  return (
    <main className="mx-auto min-w-0 max-w-[1440px] px-4 py-6 sm:px-6 lg:py-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <Breadcrumbs
        items={[
          { label: s.home, href: localePath(locale, "/") },
          { label: shop.name },
        ]}
      />
      <div className="mt-5 flex flex-wrap items-center gap-4 sm:gap-5">
        <BrandMark
          name={shop.name}
          logoUrl={shop.logoUrl}
          className="h-20 w-20 rounded-2xl text-2xl sm:h-24 sm:w-24 sm:text-3xl"
          imgClassName="p-2"
        />
        <div className="min-w-0">
          <h1 className="break-words font-display text-h1 text-text-main [overflow-wrap:anywhere]">
            {shop.name}
          </h1>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm font-medium text-text-muted">
            <span>
              <DigitText
                text={interpolate(s.productCount, { count: shop.products.length })}
              />
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <DigitText text={interpolate(s.memberSince, { date: memberSince })} />
            </span>
            {locality ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{locality}</span>
              </>
            ) : null}
          </p>
        </div>
      </div>
      {description ? (
        <p className="mt-4 max-w-3xl whitespace-pre-line text-sm leading-7 text-text-muted">
          {description}
        </p>
      ) : null}

      <h2 className="mt-8 font-display text-lg font-bold text-text-main">
        {s.productsTitle}
      </h2>
      {shop.products.length > 0 ? (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4 xl:gap-5">
          {shop.products.map((p) => (
            <ProductCard key={p.productId} product={p} locale={locale} shopName={shop.name} />
          ))}
        </div>
      ) : (
        <p className="mt-4 rounded-2xl border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-text-muted">
          {s.empty}
        </p>
      )}
    </main>
  );
}
