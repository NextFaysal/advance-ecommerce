/**
 * W7 pilot — B2B wholesale quantity tiers.
 * B2B full-ready programme, 2026-12-11 (audit Medium #8 + Low:
 * price-list search/pagination).
 *
 * Real-DB, real-domain-function pilot. It REFUSES to run unless
 * DATABASE_URL's database name is exactly `b2b_w7_pilot`. Never
 * point it at production/bice or the dev `advance_ecommerce` DB.
 *
 *   sudo pg_ctlcluster 16 main start
 *   sudo -u postgres dropdb --if-exists b2b_w7_pilot
 *   sudo -u postgres createdb b2b_w7_pilot
 *   cd ~/workspace/advance-ecommerce
 *   set -a; . apps/web/.env.local; set +a
 *   SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\\?|$)#\\1b2b_w7_pilot\\2#')
 *   (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *      PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *      npx --yes prisma@5.22.0 migrate deploy)
 *   cd apps/web
 *   env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *     ./node_modules/.bin/tsx scripts/b2b-tiers-pilot.ts
 *
 * Journey asserted (read back from DB / domain functions):
 *   tiers doc written -> portal price list shows effective breaks
 *   (override hides breaks; group-dominated breaks filtered);
 *   RFQ below/at/above a tier snapshots group/tier/tier prices into
 *   the quotation row; duplicate rows combine BEFORE pricing
 *   (60+40 reaches the 50+ tier at the combined quantity);
 *   override beats a deeper tier; group discount wins when it is
 *   lower than the global tier (lowest-of); global tier wins when
 *   deeper; no-group buyer gets tier/catalogue; retail catalogue
 *   price in the DB is untouched; price-list search + pagination
 *   beyond the old 100 cap semantics (25/page over 32 products);
 *   schema/reference validation rejects minQty 1, non-decreasing
 *   prices, non-increasing global discount, tier above catalogue,
 *   unknown variant; corrupt doc parses to no tiers.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  b2bTiersDocSchema,
  listB2bPortalPriceList,
  parseB2bTiersDoc,
  resolveB2bVariantPrice,
  readB2bGroupsDoc,
  readB2bTiersDoc,
  validateB2bTiersDocReferences,
  writeB2bGroupsDoc,
  writeB2bTiersDoc,
} from "../src/b2b/group-pricing";
import { createB2bQuotationRequest } from "../src/b2b/requests";
import { getB2bProfileByPhone } from "../src/b2b/portal";

const dbName = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
})();
if (dbName !== "b2b_w7_pilot") {
  console.error(`REFUSING to run: DATABASE_URL database is "${dbName}", not "b2b_w7_pilot".`);
  process.exit(2);
}

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${label}: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`,
  );
}

const GROUP_PHONE = "+8801712345678";
const PLAIN_PHONE = "+8801812345678";

async function main() {
  // --- Seed catalogue: A (tiered), B (override+tier), 30 fillers
  const category = await prisma.category.create({
    data: { slug: "w7-pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
  });
  async function makeProduct(slug: string, titleEn: string, sku: string, pricePoisha: number) {
    const product = await prisma.product.create({
      data: {
        slug, titleBn: titleEn, titleEn,
        descriptionBn: "পাইলট", descriptionEn: "Pilot", categoryId: category.id,
        status: "ACTIVE", tags: [], weightGrams: 500,
        variants: {
          create: { attributes: {}, sku, pricePoisha, stock: 100_000, isActive: true },
        },
      },
      include: { variants: true },
    });
    return { product, variant: product.variants[0] as (typeof product.variants)[number] };
  }
  const a = await makeProduct("w7-pilot-a", "Pilot A", "W7-A", 100_000);
  const b = await makeProduct("w7-pilot-b", "Pilot B", "W7-B", 50_000);
  const fillers = [];
  for (let i = 1; i <= 30; i += 1) {
    const n = String(i).padStart(2, "0");
    fillers.push(await makeProduct(`w7-filler-${n}`, `Filler ${n}`, `W7-F${n}`, 20_000));
  }
  const filler = fillers[0] as (typeof fillers)[number];

  async function makeBuyer(phone: string, name: string) {
    await prisma.customer.create({ data: { name, phone } });
    const b2b = await prisma.b2bCustomer.create({
      data: {
        companyName: `${name} Traders`, contactName: name, phone,
        creditLimitPoisha: 100_000_000, paymentTermsDays: 30, status: "APPROVED",
      },
    });
    const profile = await getB2bProfileByPhone(phone);
    if (!profile) throw new Error(`profile missing for ${phone}`);
    return { b2b, profile };
  }
  const groupBuyer = await makeBuyer(GROUP_PHONE, "Group Buyer");
  const plainBuyer = await makeBuyer(PLAIN_PHONE, "Plain Buyer");

  // --- Price book: group 10% + override on B; tiers on A and B;
  //     global 5% @20+, 15% @100+.
  await writeB2bGroupsDoc(
    {
      groups: [{ id: "wholesale", name: "Wholesale", discountBps: 1_000 }],
      assignments: { [groupBuyer.b2b.id]: "wholesale" },
      overrides: { wholesale: { [b.variant.id]: 40_000 } },
    },
    "w7-pilot",
  );
  await writeB2bTiersDoc(
    {
      variantTiers: {
        [a.variant.id]: [
          { minQty: 10, unitPricePoisha: 85_000 },
          { minQty: 50, unitPricePoisha: 80_000 },
        ],
        [b.variant.id]: [
          { minQty: 10, unitPricePoisha: 42_000 },
          { minQty: 50, unitPricePoisha: 38_000 },
        ],
      },
      globalTiers: [
        { minQty: 20, discountBps: 500 },
        { minQty: 100, discountBps: 1_500 },
      ],
    },
    "w7-pilot",
  );

  // --- Resolver matrix (pure, docs read back from DB)
  const groupsDoc = await readB2bGroupsDoc();
  const tiersDoc = await readB2bTiersDoc();
  const resolve = (buyerId: string, variant: { id: string; pricePoisha: number }, qty: number) =>
    resolveB2bVariantPrice(groupsDoc, buyerId, variant, { quantity: qty, tiersDoc });
  const va = { id: a.variant.id, pricePoisha: 100_000 };
  const vb = { id: b.variant.id, pricePoisha: 50_000 };
  const vf = { id: filler.variant.id, pricePoisha: 20_000 };

  check("group buyer A qty5 = group discount", resolve(groupBuyer.b2b.id, va, 5).effectivePricePoisha, 90_000);
  check("group buyer A qty5 source", resolve(groupBuyer.b2b.id, va, 5).pricingSource, "group_discount");
  check("group buyer A qty10 = tier (beats group)", resolve(groupBuyer.b2b.id, va, 10).effectivePricePoisha, 85_000);
  check("group buyer A qty10 source", resolve(groupBuyer.b2b.id, va, 10).pricingSource, "quantity_tier");
  check("group buyer A qty10 tier break", resolve(groupBuyer.b2b.id, va, 10).tierApplied?.minQty, 10);
  check("group buyer A qty50 = deeper tier", resolve(groupBuyer.b2b.id, va, 50).effectivePricePoisha, 80_000);
  check("group buyer A qty100 = variant tier beats global 15%", resolve(groupBuyer.b2b.id, va, 100).effectivePricePoisha, 80_000);
  check("group buyer B qty60 = override beats deeper tier 38000", resolve(groupBuyer.b2b.id, vb, 60).effectivePricePoisha, 40_000);
  check("group buyer B qty60 source", resolve(groupBuyer.b2b.id, vb, 60).pricingSource, "override");
  check("group buyer filler qty20 = group 10% beats global 5% (lowest-of)", resolve(groupBuyer.b2b.id, vf, 20).effectivePricePoisha, 18_000);
  check("group buyer filler qty20 source", resolve(groupBuyer.b2b.id, vf, 20).pricingSource, "group_discount");
  check("group buyer filler qty100 = global 15% beats group", resolve(groupBuyer.b2b.id, vf, 100).effectivePricePoisha, 17_000);
  check("group buyer filler qty100 tier scope", resolve(groupBuyer.b2b.id, vf, 100).tierApplied?.scope, "global");
  check("plain buyer A qty9 = catalogue", resolve(plainBuyer.b2b.id, va, 9).effectivePricePoisha, 100_000);
  check("plain buyer A qty10 = tier", resolve(plainBuyer.b2b.id, va, 10).effectivePricePoisha, 85_000);
  check("plain buyer A qty1 = catalogue (tiers start at 2+)", resolve(plainBuyer.b2b.id, va, 1).pricingSource, "catalogue");

  // --- Portal price list: breaks, search, pagination
  const list = await listB2bPortalPriceList(groupBuyer.b2b.id, { page: 1, pageSize: 25 });
  check("price list totalProducts", list.totalProducts, 32);
  check("price list totalPages @25", list.totalPages, 2);
  check("price list page1 size", list.products.length, 25);
  const page2 = await listB2bPortalPriceList(groupBuyer.b2b.id, { page: 2, pageSize: 25 });
  check("price list page2 size", page2.products.length, 7);
  check("price list page clamps beyond end",
    (await listB2bPortalPriceList(groupBuyer.b2b.id, { page: 99, pageSize: 25 })).page, 2);
  const searched = await listB2bPortalPriceList(groupBuyer.b2b.id, { search: "Filler 07" });
  check("search by title total", searched.totalProducts, 1);
  check("search by title sku", searched.products[0]?.sku, "W7-F07");
  const searchedSku = await listB2bPortalPriceList(groupBuyer.b2b.id, { search: "w7-a" });
  check("search by SKU (case-insensitive) total", searchedSku.totalProducts, 1);
  const aRow = searchedSku.products[0];
  check("A base price = group discount", aRow?.effectivePricePoisha, 90_000);
  check("A breaks = effective drops only", aRow?.tierBreaks, [
    { minQty: 10, unitPricePoisha: 85_000 },
    { minQty: 50, unitPricePoisha: 80_000 },
  ]);
  const bRow = (await listB2bPortalPriceList(groupBuyer.b2b.id, { search: "W7-B" })).products[0];
  check("B base price = override", bRow?.effectivePricePoisha, 40_000);
  check("B breaks hidden under override", bRow?.tierBreaks, []);
  const fillerRow = (await listB2bPortalPriceList(groupBuyer.b2b.id, { search: "W7-F01" })).products[0];
  check("filler breaks = global tier that beats group", fillerRow?.tierBreaks, [
    { minQty: 100, unitPricePoisha: 17_000 },
  ]);

  // --- RFQ snapshots: below / at / above tier + duplicate combine
  async function rfq(buyer: typeof groupBuyer, inputs: { rowNumber: number; sku: string; quantity: number }[]) {
    const customer = await prisma.customer.findFirstOrThrow({ where: { phone: buyer.profile.phone } });
    const result = await createB2bQuotationRequest({
      customerId: customer.id, profile: buyer.profile, inputs, channel: "PORTAL_FORM",
    });
    if (!result.ok) throw new Error(`RFQ failed: ${result.code} ${result.message}`);
    const row = await prisma.quotation.findUniqueOrThrow({ where: { id: result.quotation.id } });
    return { result, items: row.itemsJson as { sku: string; quantity: number; unitPricePoisha: number }[] };
  }
  const below = await rfq(groupBuyer, [{ rowNumber: 1, sku: "W7-A", quantity: 9 }]);
  check("RFQ qty9 snapshot = group price", below.items[0]?.unitPricePoisha, 90_000);
  const at = await rfq(groupBuyer, [{ rowNumber: 1, sku: "W7-A", quantity: 10 }]);
  check("RFQ qty10 snapshot = tier price", at.items[0]?.unitPricePoisha, 85_000);
  check("RFQ qty10 row source", at.result.resolution.rows[0]?.pricingSource, "quantity_tier");
  check("RFQ qty10 row tierMinQty", at.result.resolution.rows[0]?.tierMinQty, 10);
  const combined = await rfq(groupBuyer, [
    { rowNumber: 1, sku: "W7-A", quantity: 60 },
    { rowNumber: 2, sku: "W7-A", quantity: 40 },
  ]);
  check("RFQ duplicate rows combine to one line", combined.items.length, 1);
  check("RFQ combined quantity", combined.items[0]?.quantity, 100);
  check("RFQ combined snapshot = 50+ tier", combined.items[0]?.unitPricePoisha, 80_000);
  check("RFQ combined total", combined.result.quotation.totalPoisha, 8_000_000);
  const overrideRfq = await rfq(groupBuyer, [{ rowNumber: 1, sku: "W7-B", quantity: 60 }]);
  check("RFQ override snapshot beats tier", overrideRfq.items[0]?.unitPricePoisha, 40_000);
  const plainRfq = await rfq(plainBuyer, [{ rowNumber: 1, sku: "W7-A", quantity: 10 }]);
  check("RFQ plain buyer tier snapshot", plainRfq.items[0]?.unitPricePoisha, 85_000);

  // --- Retail catalogue untouched
  const variantAfter = await prisma.productVariant.findUniqueOrThrow({ where: { id: a.variant.id } });
  check("retail catalogue price unchanged in DB", variantAfter.pricePoisha, 100_000);

  // --- Validation
  check("schema rejects minQty 1",
    b2bTiersDocSchema.safeParse({ variantTiers: { x: [{ minQty: 1, unitPricePoisha: 100 }] }, globalTiers: [] }).success, false);
  check("schema rejects non-decreasing tier price",
    b2bTiersDocSchema.safeParse({ variantTiers: { x: [{ minQty: 10, unitPricePoisha: 100 }, { minQty: 20, unitPricePoisha: 100 }] }, globalTiers: [] }).success, false);
  check("schema rejects non-ascending minQty",
    b2bTiersDocSchema.safeParse({ variantTiers: { x: [{ minQty: 20, unitPricePoisha: 100 }, { minQty: 10, unitPricePoisha: 90 }] }, globalTiers: [] }).success, false);
  check("schema rejects non-increasing global discount",
    b2bTiersDocSchema.safeParse({ variantTiers: {}, globalTiers: [{ minQty: 10, discountBps: 500 }, { minQty: 20, discountBps: 500 }] }).success, false);
  check("schema rejects zero tier price",
    b2bTiersDocSchema.safeParse({ variantTiers: { x: [{ minQty: 10, unitPricePoisha: 0 }] }, globalTiers: [] }).success, false);
  const refProblems = await validateB2bTiersDocReferences({
    variantTiers: {
      [a.variant.id]: [{ minQty: 10, unitPricePoisha: 100_001 }],
      "no-such-variant": [{ minQty: 10, unitPricePoisha: 100 }],
    },
    globalTiers: [],
  });
  check("reference validation catches tier>catalogue + unknown variant", refProblems.length, 2);
  check("corrupt doc parses to empty tiers", parseB2bTiersDoc("{not json"), {
    variantTiers: {}, globalTiers: [],
  });

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
