"use client";

// Checkout — wired to the REAL cart and the REAL orders API.
// Cart source of truth: the guest cart in localStorage via
// src/cart/persistence (loadGuestCart / clearGuestCart) — the exact
// same store the cart page reads and AddToCartButton writes. There is
// no second cart: the old in-memory /api/v1/public/carts stub route was
// removed (wave 5) — the guest cart is the only storefront cart.
// Submit: POST /api/v1/public/orders with the validateCheckoutForm()
// output (the route parses the same checkoutFormSchema). The client
// sends NO prices — the server re-reads variant prices/stock from the
// DB; the totals below are a preview of the server's own pipeline
// (a coupon's discount is evaluated server-side only, so the preview
// carries 0 until the order returns).
//
// Address + shipping (doc 17 O2): division/district/upazila are
// cascade selects fed by GET /api/v1/public/geo, so the submitted
// values are canonical geo-dataset names by construction. The
// customer no longer picks a delivery zone — the zone is derived
// from the chosen district, and the preview charge comes from the
// shipping engine's pure calculator (src/checkout/shipping-core) at
// the built-in default rates. There is no public settings endpoint,
// so the preview is labelled আনুমানিক; the server's engine result
// (live Settings rates, real order weight) is authoritative.
//
// OD3 (doc 19): presentation only — the form sections are grouped
// into numbered visual steps (১ তথ্য → ২ ঠিকানা → ৩ ডেলিভারি →
// ৪ পেমেন্ট) under a slim progress header, the cart summary becomes
// a sticky right rail on desktop, delivery slots render as radio
// cards, and the gift toggle becomes a card. Every field name, the
// validateCheckoutForm() payload, the abandoned-capture debounce and
// the checkoutSessionKey flow are exactly as before; the mobile
// sticky bar's button is a form-associated submit for the SAME form
// (one submit path — see the bar's comment below).
//
// Address mode (2026-10-30): the field config also carries
// addressMode. "cascade" is everything above. "single" (the
// shipped default) collects NO cascade: the customer writes the
// whole address into one textarea (the addressLine field) and the
// submit sends division/district/upazila/union as empty strings —
// staff clarify by phone when an address is unclear. The page
// derives what renders from effectiveFields(fieldsConfig) — the
// same helper the public orders route enforces with — so the two
// can never disagree.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Cart } from "../../../src/cart/types";
import { cartItemDisplayName, cartSubtotalPoisha } from "../../../src/cart/types";
import { clearGuestCart, loadGuestCart } from "../../../src/cart/persistence";
import { readStoredResellerRef } from "../../../src/reseller/attribution";
import {
  readStoredAffiliateClickId,
  readStoredAffiliateCode,
} from "../../../src/loyalty/attribution";
import { readStoredReferralCode } from "../../../src/loyalty/referral-capture";
import { findStockProblems } from "../../../src/checkout/stock";
import { computePricing, formatBdt } from "../../../src/checkout/pricing";
import { lineTotalPoisha } from "../../../src/lib/quantity";
import {
  calculateShipping,
  DEFAULT_SHIPPING_RATES,
  zoneForDistrict,
  type ShippingZone,
} from "../../../src/checkout/shipping-core";
import {
  districtsOf,
  findDistrict,
  upazilasOf,
  type GeoTree,
} from "../../../src/checkout/geo-tree";
import { parseAddress } from "../../../src/bd/address-parser";
import { useDigitText } from "@/components/ui/numerals";
import {
  formatApiValidationDetails,
  newIdempotencyKey,
  normalizeBdPhone,
  validateCheckoutForm,
} from "../../../src/checkout";
import { BkashMark, CodMark, NagadMark, RocketMark, SslCommerzMark, UpayMark } from "@/components/brand-marks";
import RocketPaymentPanel from "./RocketPaymentPanel";
import LoyaltyPointsPanel, {
  fetchLoyaltyQuote,
  ReferralCodeField,
  type LoyaltySelection,
} from "./LoyaltyPointsPanel";
import StoreCreditPanel, { type StoreCreditSelection } from "./StoreCreditPanel";
import { Icon } from "@/components/ui/icon";
import OrderOtpPanel from "@/storefront-ux/order-otp-panel";
import { EmiCheckoutNote } from "@/marketing/components/EmiCheckoutNote";
import {
  EmiCheckoutPanel,
  type EmiPanelState,
} from "@/marketing/components/EmiCheckoutPanel";
import type { EmiSelection } from "@/marketing/components/emi-client";
import { EMI_STRINGS } from "@/marketing/emi-strings";
import { ExperimentConversionPing } from "@/marketing/components/ExperimentConversionPing";
import {
  PAYMENT_NOT_LIVE_MESSAGE_BN,
  PAYMENT_NOT_LIVE_MESSAGE_EN,
} from "../../../src/checkout/payment-methods";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, intlLocale, pick } from "@/i18n/locale";
import { CHECKOUT_STRINGS } from "@/checkout/strings";
import { shiftYmd, todayDhakaYmd } from "@/lib/dhaka-date";
import { useThemeView } from "@/themes/theme-view";
import { getCheckoutSkin } from "@/themes/skin-registry";
import { setBottomBarStack } from "@/storefront-ux/buy-bar-presence";
import {
  ABOVE_CHECKOUT_BAR_AURORA_FLUSH_MOBILE_CLASS,
  ABOVE_CHECKOUT_BAR_FLUSH_MOBILE_CLASS,
} from "@/storefront-ux/responsive";
import {
  coerceCheckoutFieldsConfig,
  DEFAULT_CHECKOUT_FIELDS_CONFIG,
  effectiveFields,
  effectiveRequired,
  effectiveVisible,
  fieldByKey,
  visibleFieldsForGroup,
  type CheckoutConditionContext,
  type CheckoutFieldDef,
  type CheckoutFieldsConfig,
} from "@/checkout/fields";

// Responsive pass (Design v3 §3): single-column flow at every width,
// 44px+ touch targets (h-12 fields, 52px payment tiles), numeric keypad
// hint on the phone field, and a sticky order-summary bar on small
// screens (real cart totals). Field names/values and validation are
// exactly as before.
//
// Wave S3b (doc 25): the three styling constants that used to live
// here (INPUT_CLASS / PAYMENT_TILE_CLASS / SLOT_CARD_CLASS) are now
// the CheckoutSkin — data, resolved inside the component from the
// active theme package via getCheckoutSkin() (Aurora's values are
// the verbatim strings, in src/themes/aurora/checkout-skin.ts).
// Only the SOURCE of the class strings changed; every usage below
// is untouched, and checkout logic/fields/validation/submit are
// exactly as before.
//
// Wave P4 (doc 32): the skin record deepened with five surface keys
// (SECTION_CARD_CLASS / SUMMARY_PANEL_CLASS / PRIMARY_CTA_CLASS /
// STICKY_BAR_CLASS / STICKY_CTA_CLASS) whose Aurora values are the
// surface strings that were hardcoded below until this wave — the
// same source-only move as S3b, so Aurora renders byte-identically
// and other packages can finally differentiate checkout's section
// cards, summary panel, CTA and sticky bar. Docs 28/29 surfaces
// (field config, conditions, validation, submit) untouched.

type PlacedOrder = {
  /** Order row id — the OTP endpoints are addressed by it. */
  id: string;
  orderNo: string;
  /** The phone as submitted (normalized) — the OTP endpoints bind by it. */
  phone: string;
  totalPoisha: number;
  paymentMethod: string;
  advanceRequired: boolean;
  /** meta.advance from the create response: the required amount and,
   *  when issuing succeeded, the one-time payment link (hash-only at
   *  rest — this confirmation is the ONLY place it can ever be shown). */
  advance: { requiredPoisha: number; linkUrl?: string } | null;
  requiresOtp: boolean;
  /** meta.otp.sms — whether the first OTP code's SMS was queued. */
  otpSms?: string;
  couponStatus?: string;
  /** meta.loyalty (programme Phase 1/3) — present only when points
   *  were requested: what actually redeemed, and why not / why less. */
  loyalty?: {
    requestedPoints: number;
    redeemedPoints: number;
    redeemPoisha: number;
    reason: string | null;
  };
  /** meta.storeCredit (CRM W7) — present only when credit was
   *  requested: what actually applied + remaining balance. */
  storeCredit?: {
    requestedPoisha: number;
    appliedPoisha: number;
    balanceAfterPoisha: number | null;
    reason: string | null;
  };
  /** meta.paymentInitiation — the hosted-payment initiation result
   *  for non-COD orders. "initiated" carries the hosted checkout URL;
   *  "not_configured" means the picked method has no working
   *  initiation path (adapter-less method, disabled in Settings, or
   *  a mode flipped ahead of its adapter) — the confirmation must
   *  say so plainly instead of silently promising a payment step. */
  paymentInitiation?: { status: string; url?: string };
  /** ADV-19: meta.pickupPoint — the resolved pickup point for a
   *  pickup order, shown on the confirmation so the customer knows
   *  exactly where to collect from. */
  pickupPoint?: { id: string; name: string; address: string; hours: string } | null;
  /** ADV-18: meta.giftCard — the gift-card outcome of THIS order.
   *  "applied" carries the exact amounts the server recorded;
   *  "rejected" carries the server's bn/en reason (the order still
   *  went through at full price); absent when no code was sent. */
  giftCard?:
    | { status: "applied"; appliedPoisha: number; codeLast4: string; remainingPoisha: number }
    | { status: "rejected"; reasonBn: string; reasonEn: string }
    | { status: "disabled" };
  /** ADV-18: meta.membershipTier — the tier benefit applied to this
   *  order (discount and/or free shipping), when the module is on. */
  membershipTier?: { tier: string | null; discountPoisha: number; freeShippingApplied: boolean };
  /** ADV-22: meta.pharmacyRx — present only when the order contains
   *  a prescription-required item. PENDING_REVIEW means a pharmacist
   *  must approve before the order can be confirmed. */
  pharmacyRx?: { reviewRequired: boolean; reviewStatus: string };
  /** ADV-22: meta.warrantyTerms — electronics warranty periods in
   *  this order (terms only; serials arrive at delivery and show on
   *  the account warranty card). Warranty starts at delivery. */
  warrantyTerms?: Array<{ categorySlug: string; months: number }>;
  /** ADV-23: meta.restaurant — present only when a kitchen ticket
   *  was created with this order (restaurant module on + a dine-in /
   *  takeaway choice submitted). The ticket starts QUEUED; its live
   *  state is watched on /track. */
  restaurant?: { fulfilmentType: "DINE_IN" | "TAKEAWAY"; tableLabel: string | null; kitchenStatus: string };
  /** ADV-23 vertical 2: meta.booking — present only when a
   *  ServiceBooking was created with this order (services module on
   *  + a date/slot picked at checkout). Starts BOOKED. */
  booking?: { date: string; slotStart: string; slotEnd: string; status: string };
  /** ADV-23 vertical 3: meta.rental — present only when a
   *  RentalBooking was created with this order (rental module on +
   *  a date range picked at checkout). Starts ACTIVE;
   *  depositPoisha is the frozen deposit already included in the
   *  order total, refunded manually on return. */
  rental?: { startDate: string; endDate: string; days: number; depositPoisha: number; status: string };
  /** Real EMI (W4): meta.emi — the frozen plan the server snapshot
   *  at create. Status is "pending" until gateway validation; bank
   *  conversion (5-7 working days, no callback) is never claimed. */
  emi?: {
    bankId: string;
    bankName: string;
    bankNameBn?: string | null;
    months: number;
    monthlyPoisha: number;
    interestPoisha: number;
    bearer: string;
    totalPayablePoisha: number;
    status: string;
  };
  /** ADV-23 vertical 5: meta.pod — present only when a custom
   *  print was frozen with this order (print-on-demand module on +
   *  print text entered at checkout). feePoisha is the total
   *  print fee already included in the order total. */
  pod?: { printText: string; printColor: string | null; feePoisha: number };
};

/* ------------------------------------------------------------------ */
/* Checkout bootstrap (perf wave, 2026-12-06)                          */
/*                                                                      */
/* ONE fetch of /api/v1/public/checkout-config now serves both the    */
/* fields document and the module enable-flags (meta.modules — the    */
/* route resolves them from the same flag sources as the individual  */
/* public config routes). The module effects below consult the flags  */
/* first: flag OFF → they adopt the exact disabled-state config the   */
/* module's own route returns when disabled, without fetching it;     */
/* flag ON → they fetch the detailed config as before; flags UNKNOWN  */
/* (bootstrap failed or an older cached payload carried no meta) →    */
/* they fall back to fetching their own config exactly as before, so  */
/* a bootstrap failure can never hide a live module section.          */
/* ------------------------------------------------------------------ */
interface CheckoutModuleFlags {
  restaurant: boolean;
  services: boolean;
  rental: boolean;
  pod: boolean;
  giftCards: boolean;
  loyalty: boolean;
  multiVendor: boolean;
}

interface CheckoutBootstrap {
  /** Raw checkout-config `data` (the fields document, un-coerced). */
  fieldsData: unknown;
  /** Module flags from meta.modules; null when the response carried none. */
  modules: CheckoutModuleFlags | null;
}

function fetchCheckoutBootstrap(): Promise<CheckoutBootstrap | null> {
  return fetch("/api/v1/public/checkout-config")
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error("checkout config fetch failed"))))
    .then((json: { data?: unknown; meta?: { modules?: Partial<CheckoutModuleFlags> } }) => {
      const m = json.meta?.modules;
      return {
        fieldsData: json.data,
        modules: m
          ? {
              restaurant: m.restaurant === true,
              services: m.services === true,
              rental: m.rental === true,
              pod: m.pod === true,
              giftCards: m.giftCards === true,
              loyalty: m.loyalty === true,
              multiVendor: m.multiVendor === true,
            }
          : null,
      };
    })
    .catch(() => null);
}

export default function CheckoutPage() {
  const digits = useDigitText();
  // Doc 30 (slice L3b): every static UI string on this page comes
  // from the slice dictionary (src/checkout/strings.ts) in the
  // visitor's resolved locale — `s` — or the shared COMMON_STRINGS
  // — `t`. Dynamic checkout-field labels are merchant config: the
  // page selects labelBn/labelEn by this same locale (fieldLabel).
  const { locale, t } = useLocale();
  const s = pick(locale, CHECKOUT_STRINGS);
  // Real EMI (W2) submit-guard copy — shared EMI dictionary.
  const emiS = pick(locale, EMI_STRINGS);
  const isBn = locale === "bn";
  // Format a stored YYYY-MM-DD (booking/rental dates) for display
  // in the active locale; unparseable values pass through as-is.
  const formatYmd = (ymd: string): string => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
    if (!m) return ymd;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime())
      ? ymd
      : d.toLocaleDateString(intlLocale(locale), {
          day: "numeric",
          month: "short",
          year: "numeric",
        });
  };
  // CheckoutSkin (S3b, deepened P4): the field/tile class constants
  // AND the surface constants (section cards, summary panel, CTAs,
  // sticky bar) come from the active theme package's skin (plain
  // data via the ThemeView context + the skin registry — no
  // component crosses the RSC boundary). The registry resolves every
  // key (Aurora fallback per key), so each constant below is a real
  // string under every package.
  const themeView = useThemeView();
  const skin = getCheckoutSkin(themeView.packageId);
  const INPUT_CLASS = skin.INPUT_CLASS;
  const PAYMENT_TILE_CLASS = skin.PAYMENT_TILE_CLASS;
  const SLOT_CARD_CLASS = skin.SLOT_CARD_CLASS;
  const SECTION_CARD_CLASS = skin.SECTION_CARD_CLASS;
  const SUMMARY_PANEL_CLASS = skin.SUMMARY_PANEL_CLASS;
  const PRIMARY_CTA_CLASS = skin.PRIMARY_CTA_CLASS;
  const STICKY_BAR_CLASS = skin.STICKY_BAR_CLASS;
  const STICKY_CTA_CLASS = skin.STICKY_CTA_CLASS;
  const [cart, setCart] = useState<Cart | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [placedOrder, setPlacedOrder] = useState<PlacedOrder | null>(null);
  // Publish the sticky order bar (rendered below only for a loaded,
  // non-empty, not-yet-placed checkout, lg:hidden in every skin) so
  // the consent banner stacks above it instead of covering the
  // order button on phones — same registry the PDP buy bar and the
  // cart bar use (buy-bar-presence.ts). Aurora's skin anchors the
  // bar at bottom-16, every other skin at bottom-0.
  const stickyBarShown =
    loaded && !placedOrder && !!cart && cart.items.length > 0;
  const shellIsAurora = themeView.packageId === "aurora";
  useEffect(() => {
    if (!stickyBarShown) return;
    setBottomBarStack(
      "checkout-bar",
      shellIsAurora
        ? ABOVE_CHECKOUT_BAR_AURORA_FLUSH_MOBILE_CLASS
        : ABOVE_CHECKOUT_BAR_FLUSH_MOBILE_CLASS,
    );
    return () => setBottomBarStack("checkout-bar", null);
  }, [stickyBarShown, shellIsAurora]);
  // Advance-link copy feedback on the confirmation screen.
  const [linkCopied, setLinkCopied] = useState(false);
  // Geo cascade (doc 17 O2): division/district/upazila are picked
  // from the canonical geo tree, so submitted values are dataset
  // names by construction. If the geo fetch fails, the form falls
  // back to free-text inputs under the same field names — checkout
  // never blocks on it.
  const [geoTree, setGeoTree] = useState<GeoTree | null>(null);
  const [geoFailed, setGeoFailed] = useState(false);
  const [division, setDivision] = useState("");
  const [district, setDistrict] = useState("");
  const [upazila, setUpazila] = useState("");
  // Delivery vs pickup is the only shipping choice left to the
  // customer; the zone itself is derived from the district.
  const [deliveryType, setDeliveryType] = useState<"delivery" | "pickup">("delivery");
  // Delivery slot + gift (doc 17 batch O9-2): slots come from
  // GET /api/v1/public/delivery-slots (Settings orders.delivery_slots,
  // BD defaults when unconfigured). A failed fetch simply hides the
  // slot picker — checkout never blocks on a display preference. The
  // server re-resolves the submitted id against the configured set.
  const [slots, setSlots] = useState<{ id: string; labelBn: string; labelEn: string }[]>([]);
  const [deliverySlotId, setDeliverySlotId] = useState("");
  // Pickup points (ADV-19, click & collect): from GET
  // /api/v1/public/pickup-points (Settings stores.pickup_points).
  // Empty until the merchant configures real points — pickup itself
  // stays available without a named point. The server re-resolves the
  // submitted id; a failed fetch simply hides the picker.
  const [pickupPoints, setPickupPoints] = useState<{ id: string; name: string; address: string; hours: string }[]>([]);
  const [pickupPointId, setPickupPointId] = useState("");
  // Restaurant fulfilment (ADV-23, wave 56): from GET
  // /api/v1/public/restaurant/config — rendered ONLY when the
  // restaurant module is enabled for this install. dineInEnabled in
  // that response is already EFFECTIVE (no tables configured = no
  // dine-in offered). A failed fetch hides the section — checkout
  // never blocks on it, and the server re-validates the submitted
  // selection anyway.
  const [restaurantConfig, setRestaurantConfig] = useState<{
    enabled: boolean;
    dineInEnabled: boolean;
    takeawayEnabled: boolean;
    tables: string[];
  } | null>(null);
  const [fulfilmentType, setFulfilmentType] = useState<"DINE_IN" | "TAKEAWAY" | "">("");
  const [tableLabel, setTableLabel] = useState("");
  // Shared bootstrap promise (perf wave): created lazily by the
  // first effect that needs it, so checkout-config is fetched ONCE
  // per page load and the fields effect + every module gate below
  // read the same result.
  const bootstrapRef = useRef<Promise<CheckoutBootstrap | null> | null>(null);
  const getBootstrap = useCallback(() => {
    bootstrapRef.current ??= fetchCheckoutBootstrap();
    return bootstrapRef.current;
  }, []);
  useEffect(() => {
    let cancelled = false;
    void getBootstrap().then((boot) => {
      if (cancelled) return;
      if (boot?.modules && !boot.modules.restaurant) {
        // Flag off (bootstrap): the config route's disabled response
        // maps to exactly this state — adopt it without fetching.
        setRestaurantConfig({ enabled: false, dineInEnabled: false, takeawayEnabled: false, tables: [] });
        return;
      }
      fetch("/api/v1/public/restaurant/config")
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("restaurant config fetch failed"))))
        .then(
          (json: {
            data?: { enabled?: boolean; dineInEnabled?: boolean; takeawayEnabled?: boolean; tables?: string[] };
          }) => {
            if (cancelled) return;
            const cfg = {
              enabled: json.data?.enabled === true,
              dineInEnabled: json.data?.dineInEnabled === true,
              takeawayEnabled: json.data?.takeawayEnabled === true,
              tables: Array.isArray(json.data?.tables) ? json.data.tables : [],
            };
            setRestaurantConfig(cfg);
            if (cfg.enabled) {
              // Pre-select the one sensible default: takeaway when it
              // is offered, else dine-in (whose table is picked below).
              setFulfilmentType(cfg.takeawayEnabled ? "TAKEAWAY" : "DINE_IN");
            }
          },
        )
        .catch(() => {
          // No restaurant section; the order flow is unaffected.
        });
    });
    return () => {
      cancelled = true;
    };
  }, [getBootstrap]);
  // Checkout fields (doc 28): the merchant-editable field config
  // from GET /api/v1/public/checkout-config — labels, placeholders,
  // visibility, required flags and order for Steps ১/২, plus up to
  // 5 custom text fields. State starts at DEFAULT_CHECKOUT_FIELDS_CONFIG
  // ("single" address mode — the shipped default), so a pending or
  // failed fetch renders the simple one-address-box form; a
  // successful fetch is passed through the shared coercion before
  // it is trusted, and a merchant who saved "cascade" mode gets
  // the cascade form as soon as it lands.
  const [fieldsConfig, setFieldsConfig] = useState<CheckoutFieldsConfig>(
    DEFAULT_CHECKOUT_FIELDS_CONFIG,
  );
  useEffect(() => {
    let cancelled = false;
    // Perf wave: reads the shared bootstrap promise instead of its
    // own fetch — same response, same coercion; a failed bootstrap
    // leaves the default config, exactly as a failed fetch did.
    void getBootstrap().then((boot) => {
      if (cancelled) return;
      if (boot?.fieldsData) setFieldsConfig(coerceCheckoutFieldsConfig(boot.fieldsData));
    });
    return () => {
      cancelled = true;
    };
  }, [getBootstrap]);
  // Address mode (2026-10-30): effectiveFields() is the ONE
  // derivation of what the config's addressMode shows — in
  // "single" mode the cascade (division/district/upazila) and
  // union defs come back invisible, so the cascade unit never
  // renders and no render/validation path below can demand them.
  // Every consumer in this page (Steps ১/২ rendering, the submit's
  // fieldAnswers collection, the cascade label lookups) reads
  // effectiveConfig, never the raw fieldsConfig — the same helper
  // the public orders route enforces with server-side.
  const effectiveConfig: CheckoutFieldsConfig = {
    ...fieldsConfig,
    fields: effectiveFields(fieldsConfig),
  };
  const singleAddress = fieldsConfig.addressMode === "single";
  // Service booking (ADV-23 vertical 2, wave 56): from GET
  // /api/v1/public/services/config — rendered ONLY when the services
  // module is enabled AND the cart contains a variant from the
  // merchant's bookable list (serviceVariantIds). The customer picks
  // a date + slot (from the availability API) and the choice rides
  // the create payload as `booking`; the server re-validates it
  // against services.config and enforces capacity inside the create
  // transaction — this picker is a convenience, never the authority.
  // A failed fetch hides the section; checkout never blocks on it.
  const [servicesConfig, setServicesConfig] = useState<{
    enabled: boolean;
    serviceVariantIds: string[];
    advanceDays: number;
  } | null>(null);
  const [bookingDate, setBookingDate] = useState("");
  const [bookingSlotStart, setBookingSlotStart] = useState("");
  const [bookingSlots, setBookingSlots] = useState<
    Array<{ start: string; end: string; available: boolean; past: boolean; bookedCount: number; capacity: number }>
  >([]);
  const [bookingDayReason, setBookingDayReason] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getBootstrap().then((boot) => {
      if (cancelled) return;
      if (boot?.modules && !boot.modules.services) {
        // Flag off (bootstrap): the config route's disabled response
        // maps to exactly this state — adopt it without fetching.
        setServicesConfig({ enabled: false, serviceVariantIds: [], advanceDays: 14 });
        return;
      }
      fetch("/api/v1/public/services/config")
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("services config fetch failed"))))
        .then(
          (json: {
            data?: { enabled?: boolean; serviceVariantIds?: string[]; advanceDays?: number };
          }) => {
            if (cancelled) return;
            setServicesConfig({
              enabled: json.data?.enabled === true,
              serviceVariantIds: Array.isArray(json.data?.serviceVariantIds)
                ? json.data.serviceVariantIds
                : [],
              advanceDays: typeof json.data?.advanceDays === "number" ? json.data.advanceDays : 14,
            });
          },
        )
        .catch(() => {
          // No booking section; the order flow is unaffected.
        });
    });
    return () => {
      cancelled = true;
    };
  }, [getBootstrap]);
  // The (single, v1) bookable line in this cart: the FIRST cart line
  // whose variant is on the merchant's list. Quantity must be
  // exactly 1 to book (the server enforces the same rule).
  const serviceLine = useMemo(() => {
    if (!servicesConfig?.enabled || !cart) return null;
    const ids = new Set(servicesConfig.serviceVariantIds);
    return cart.items.find((i) => ids.has(i.variantId)) ?? null;
  }, [servicesConfig, cart]);
  const serviceVariantId = serviceLine?.variantId ?? "";
  const serviceQty = serviceLine?.quantity ?? 0;
  // Default the date to today (Dhaka) when a bookable line appears.
  useEffect(() => {
    if (serviceLine && !bookingDate) setBookingDate(todayDhakaYmd());
  }, [serviceLine, bookingDate]);
  // Load the day's availability whenever the line/date changes.
  useEffect(() => {
    if (!serviceVariantId || serviceQty !== 1 || !bookingDate) {
      setBookingSlots([]);
      setBookingDayReason(null);
      return;
    }
    let cancelled = false;
    fetch(
      `/api/v1/public/services/availability?variantId=${encodeURIComponent(serviceVariantId)}&date=${encodeURIComponent(bookingDate)}`,
    )
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("availability fetch failed"))))
      .then(
        (json: {
          data?: {
            reason?: string | null;
            slots?: Array<{
              start: string;
              end: string;
              available: boolean;
              past: boolean;
              bookedCount: number;
              capacity: number;
            }>;
          };
        }) => {
          if (cancelled) return;
          setBookingSlots(Array.isArray(json.data?.slots) ? json.data.slots : []);
          setBookingDayReason(json.data?.reason ?? null);
          setBookingSlotStart("");
        },
      )
      .catch(() => {
        if (cancelled) return;
        setBookingSlots([]);
        setBookingDayReason(null);
      });
    return () => {
      cancelled = true;
    };
  }, [serviceVariantId, serviceQty, bookingDate]);
  // Rental (ADV-23 vertical 3, wave 56): from GET
  // /api/v1/public/rental/config — rendered ONLY when the rental
  // module is enabled AND the cart contains a variant from the
  // merchant's rental list (rentalVariantIds). The customer picks a
  // start/end date range; availability comes from the availability
  // API and the deposit (when configured) is previewed from the
  // config + the cart line's price. The choice rides the create
  // payload as `rental`; the server re-validates it against
  // rental.config, recomputes the deposit from the SERVER price and
  // counts overlapping rentals inside the create transaction —
  // this picker is a convenience, never the authority. A failed
  // fetch hides the section; checkout never blocks on it.
  const [rentalConfig, setRentalConfig] = useState<{
    enabled: boolean;
    rentalVariantIds: string[];
    maxRentalDays: number;
    depositMode: "none" | "fixed" | "percent";
    depositFixedPoisha: number;
    depositPercentBps: number;
  } | null>(null);
  const [rentalStart, setRentalStart] = useState("");
  const [rentalEnd, setRentalEnd] = useState("");
  const [rentalAvailability, setRentalAvailability] = useState<{
    availableUnits: number;
    totalUnits: number | null;
    reason: string | null;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getBootstrap().then((boot) => {
      if (cancelled) return;
      if (boot?.modules && !boot.modules.rental) {
        // Flag off (bootstrap): the config route's disabled response
        // maps to exactly this state — adopt it without fetching.
        setRentalConfig({
          enabled: false,
          rentalVariantIds: [],
          maxRentalDays: 30,
          depositMode: "none",
          depositFixedPoisha: 0,
          depositPercentBps: 0,
        });
        return;
      }
      fetch("/api/v1/public/rental/config")
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("rental config fetch failed"))))
        .then(
          (json: {
            data?: {
              enabled?: boolean;
              rentalVariantIds?: string[];
              maxRentalDays?: number;
              depositMode?: "none" | "fixed" | "percent";
              depositFixedPoisha?: number;
              depositPercentBps?: number;
            };
          }) => {
            if (cancelled) return;
            setRentalConfig({
              enabled: json.data?.enabled === true,
              rentalVariantIds: Array.isArray(json.data?.rentalVariantIds)
                ? json.data.rentalVariantIds
                : [],
              maxRentalDays: typeof json.data?.maxRentalDays === "number" ? json.data.maxRentalDays : 30,
              depositMode: json.data?.depositMode ?? "none",
              depositFixedPoisha:
                typeof json.data?.depositFixedPoisha === "number" ? json.data.depositFixedPoisha : 0,
              depositPercentBps:
                typeof json.data?.depositPercentBps === "number" ? json.data.depositPercentBps : 0,
            });
          },
        )
        .catch(() => {
          // No rental section; the order flow is unaffected.
        });
    });
    return () => {
      cancelled = true;
    };
  }, [getBootstrap]);
  // Print-on-demand (ADV-23 vertical 5, wave 56): from GET
  // /api/v1/public/pod/config — rendered ONLY when the POD module
  // is enabled AND the cart contains a variant from the merchant's
  // printable list (podVariantIds). The customer types the print
  // text and optionally picks a palette colour; the choice rides
  // the create payload as `pod` and is re-validated server-side
  // against pod.config (list, cap, palette) before being frozen
  // onto the order note — this section is a convenience, never
  // the authority. A failed fetch hides the section; checkout
  // never blocks on it. No image upload is offered in v1
  // (storage-gated) — the section is text + colour only.
  const [podConfig, setPodConfig] = useState<{
    enabled: boolean;
    podVariantIds: string[];
    printFeePoisha: number;
    textMaxChars: number;
    colors: string[];
  } | null>(null);
  const [podText, setPodText] = useState("");
  const [podColor, setPodColor] = useState("");
  useEffect(() => {
    let cancelled = false;
    void getBootstrap().then((boot) => {
      if (cancelled) return;
      if (boot?.modules && !boot.modules.pod) {
        // Flag off (bootstrap): the config route's disabled response
        // maps to exactly this state — adopt it without fetching.
        setPodConfig({ enabled: false, podVariantIds: [], printFeePoisha: 0, textMaxChars: 20, colors: [] });
        return;
      }
      fetch("/api/v1/public/pod/config")
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("pod config fetch failed"))))
        .then(
          (json: {
            data?: {
              enabled?: boolean;
              podVariantIds?: string[];
              printFeePoisha?: number;
              textMaxChars?: number;
              colors?: string[];
            };
          }) => {
            if (cancelled) return;
            setPodConfig({
              enabled: json.data?.enabled === true,
              podVariantIds: Array.isArray(json.data?.podVariantIds) ? json.data.podVariantIds : [],
              printFeePoisha:
                typeof json.data?.printFeePoisha === "number" ? json.data.printFeePoisha : 0,
              textMaxChars:
                typeof json.data?.textMaxChars === "number" ? json.data.textMaxChars : 20,
              colors: Array.isArray(json.data?.colors) ? json.data.colors : [],
            });
          },
        )
        .catch(() => {
          // No POD section; the order flow is unaffected.
        });
    });
    return () => {
      cancelled = true;
    };
  }, [getBootstrap]);
  // The (single, v1) rental line in this cart: the FIRST cart line
  // whose variant is on the merchant's rental list. Quantity must
  // be exactly 1 to rent (the server enforces the same rule).
  const rentalLine = useMemo(() => {
    if (!rentalConfig?.enabled || !cart) return null;
    const ids = new Set(rentalConfig.rentalVariantIds);
    return cart.items.find((i) => ids.has(i.variantId)) ?? null;
  }, [rentalConfig, cart]);
  const rentalQty = rentalLine?.quantity ?? 0;
  // The deposit this cart would carry, previewed from the config +
  // the cart line's price (display only — the server recomputes it
  // from the DB price and freezes it on the RentalBooking).
  const rentalDepositPreview = useMemo(() => {
    if (!rentalConfig?.enabled || !rentalLine) return 0;
    if (rentalConfig.depositMode === "fixed") return rentalConfig.depositFixedPoisha;
    if (rentalConfig.depositMode === "percent") {
      return Math.round((rentalLine.unitPricePoisha * rentalConfig.depositPercentBps) / 10000);
    }
    return 0;
  }, [rentalConfig, rentalLine]);
  // The (single, v1) POD line in this cart: the FIRST cart line
  // whose variant is on the merchant's printable list. Unlike a
  // rental its quantity may exceed 1 — the print fee is per item.
  const podLine = useMemo(() => {
    if (!podConfig?.enabled || !cart) return null;
    const ids = new Set(podConfig.podVariantIds);
    return cart.items.find((i) => ids.has(i.variantId)) ?? null;
  }, [podConfig, cart]);
  // The print fee this cart would carry once a text is entered,
  // previewed from the config (display only — the server
  // recomputes it from the same config and freezes it on the
  // order note).
  const podFeePreview = useMemo(() => {
    if (!podConfig?.enabled || !podLine || podText.trim() === "") return 0;
    return lineTotalPoisha(podConfig.printFeePoisha, podLine.quantity);
  }, [podConfig, podLine, podText]);
  // Default the range to today → today when a rental line appears.
  useEffect(() => {
    if (rentalLine && !rentalStart) {
      const today = todayDhakaYmd();
      setRentalStart(today);
      setRentalEnd(today);
    }
  }, [rentalLine, rentalStart]);
  // Load availability whenever the line/range changes.
  useEffect(() => {
    if (!rentalLine || rentalQty !== 1 || !rentalStart || !rentalEnd || rentalEnd < rentalStart) {
      setRentalAvailability(null);
      return;
    }
    let cancelled = false;
    fetch(
      `/api/v1/public/rental/availability?variantId=${encodeURIComponent(rentalLine.variantId)}&start=${encodeURIComponent(rentalStart)}&end=${encodeURIComponent(rentalEnd)}`,
    )
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("rental availability fetch failed"))))
      .then(
        (json: {
          data?: { availableUnits?: number; totalUnits?: number | null; reason?: string | null };
        }) => {
          if (cancelled) return;
          setRentalAvailability({
            availableUnits: typeof json.data?.availableUnits === "number" ? json.data.availableUnits : 0,
            totalUnits: typeof json.data?.totalUnits === "number" ? json.data.totalUnits : null,
            reason: json.data?.reason ?? null,
          });
        },
      )
      .catch(() => {
        if (cancelled) return;
        setRentalAvailability(null);
      });
    return () => {
      cancelled = true;
    };
  }, [rentalLine, rentalQty, rentalStart, rentalEnd]);
  // Gift cards (ADV-18): the code field renders ONLY when the module
  // is on — GET /api/v1/public/gift-cards/status returns {enabled}
  // and nothing else (no code is ever sent there; validation happens
  // inside the order attempt itself, rate-limited server-side). A
  // failed fetch hides the field — checkout never blocks on it.
  const [giftCardsEnabled, setGiftCardsEnabled] = useState(false);
  // Loyalty points (programme Phase 3): section renders ONLY when
  // module.loyalty is on (checkout-config meta.modules). The panel
  // quotes against the server; the selection it reports drives the
  // totals preview and the loyaltyPoints payload field. Phone +
  // coupon mirrors feed the quote (ownership check + post-coupon
  // cap base) as the customer types.
  const [loyaltyEnabled, setLoyaltyEnabled] = useState(false);
  // Per-vendor shipping (programme Phase 5): when module.multi_vendor
  // is on, the summary prices delivery from the server shipping
  // quote (per-seller parcels under PER_VENDOR) instead of the
  // local default-rate estimate, and shows the breakdown. Flag OFF
  // (or bootstrap unknown) keeps the exact pre-Phase-5 estimate —
  // the quote route re-checks flag + mode server-side either way.
  const [multiVendorEnabled, setMultiVendorEnabled] = useState(false);
  const [loyaltySelection, setLoyaltySelection] = useState<LoyaltySelection>({
    requestedPoints: 0,
    redeemPoisha: 0,
  });
  const handleLoyaltySelection = useCallback((selection: LoyaltySelection) => {
    setLoyaltySelection(selection);
  }, []);
  // Store credit (CRM W7): core tender, always rendered; the panel
  // server-quotes balance/ownership, selection drives preview +
  // storeCreditPoisha payload. Guest = labelled sign-in prompt.
  const [storeCreditSelection, setStoreCreditSelection] = useState<StoreCreditSelection>({
    requestedPoisha: 0,
    appliedPoisha: 0,
  });
  const handleStoreCreditSelection = useCallback((selection: StoreCreditSelection) => {
    setStoreCreditSelection(selection);
  }, []);
  const [phoneMirror, setPhoneMirror] = useState("");
  const [couponMirror, setCouponMirror] = useState("");
  // Referral code chosen in the panel (manual entry wins over the
  // captured ?referral= code; undefined = panel not rendered, fall
  // back to the stored code exactly as before).
  const [referralChoice, setReferralChoice] = useState<string | null | undefined>(undefined);
  const handleReferralChoice = useCallback((code: string | null) => {
    setReferralChoice(code);
  }, []);
  useEffect(() => {
    let cancelled = false;
    void getBootstrap().then((boot) => {
      if (cancelled) return;
      if (boot?.modules) {
        setLoyaltyEnabled(boot.modules.loyalty);
        setMultiVendorEnabled(boot.modules.multiVendor);
      } else {
        // Flags unknown (bootstrap failed): render the panel and let
        // the quote route's enabled flag decide — it hides itself
        // when the module is off, so a live programme is never
        // hidden by a bootstrap failure.
        setLoyaltyEnabled(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [getBootstrap]);
  useEffect(() => {
    let cancelled = false;
    void getBootstrap().then((boot) => {
      if (cancelled) return;
      if (boot?.modules) {
        // The bootstrap flag IS the status route's read (the route
        // resolves the same marketing_mechanics flag from the same
        // source) — no second fetch in either direction.
        if (boot.modules.giftCards) setGiftCardsEnabled(true);
        return;
      }
      // Flags unknown (bootstrap failed / no meta): the status fetch
      // runs exactly as before.
      fetch("/api/v1/public/gift-cards/status")
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("gift card status fetch failed"))))
        .then((json: { data?: { enabled?: boolean } }) => {
          if (cancelled) return;
          if (json.data?.enabled) setGiftCardsEnabled(true);
        })
        .catch(() => {
          // No gift-card field; the order flow is unaffected.
        });
    });
    return () => {
      cancelled = true;
    };
  }, [getBootstrap]);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/public/pickup-points")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("pickup points fetch failed"))))
      .then((json: { data?: { points?: { id: string; name: string; address: string; hours: string }[] } }) => {
        if (cancelled) return;
        if (Array.isArray(json.data?.points)) setPickupPoints(json.data.points);
      })
      .catch(() => {
        // No point picker; pickup ordering is unaffected.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [gift, setGift] = useState(false);
  const [giftMessage, setGiftMessage] = useState("");
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/public/delivery-slots")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("slots fetch failed"))))
      .then((json: { data?: { slots?: { id: string; labelBn: string; labelEn: string }[] } }) => {
        if (cancelled) return;
        if (Array.isArray(json.data?.slots)) setSlots(json.data.slots);
      })
      .catch(() => {
        // No slot picker; the order is unaffected.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // Payment methods (doc 22 ADV-4): the gateway tiles are NOT
  // hardcoded. GET /api/v1/public/payment-methods returns only the
  // methods that are enabled in Admin > Settings > Payments AND have
  // a working initiation path for their configured mode — the rule
  // lives in the capability map (src/checkout/payment-methods), so
  // adapter-less methods (AamarPay, ShurjoPay, Rocket, …) can never
  // be offered and dead-end a customer again. A failed fetch leaves
  // COD only — checkout never blocks on the method list.
  const [gatewayMethods, setGatewayMethods] = useState<{ method: string; label: string }[]>([]);
  // Doc 29: mirror of the picked payment method. The method radios
  // are uncontrolled (submit reads them from FormData); this state
  // exists only so field conditions can be evaluated live as the
  // customer switches methods. It is kept in sync by the form's
  // onChange (trackPaymentMethod below).
  const [paymentMethod, setPaymentMethod] = useState("cod");
  // Real EMI (W2): the panel (payment step) reports its selection +
  // state here. Selection rides the order-create body as
  // `emi: { bankId, months }` beside paymentMethod "sslcommerz";
  // the server re-validates it and any rejection surfaces in the
  // error list as-is (never a silent non-EMI downgrade). Null
  // selection + inactive panel = checkout exactly as before.
  const [emiSelection, setEmiSelection] = useState<EmiSelection | null>(null);
  const [emiPanelState, setEmiPanelState] = useState<EmiPanelState>({
    active: false,
    belowMin: false,
    minOrderPoisha: 0,
    complete: false,
  });
  const handleEmiSelection = useCallback(
    (selection: EmiSelection | null, state: EmiPanelState) => {
      setEmiSelection(selection);
      setEmiPanelState(state);
    },
    [],
  );
  // EMI runs on SSLCommerz's hosted page, so turning EMI on selects
  // that radio (click() fires the form onChange mirror above).
  const selectSslCommerz = useCallback(() => {
    const radio = formRef.current?.querySelector<HTMLInputElement>(
      'input[name="paymentMethod"][value="sslcommerz"]',
    );
    radio?.click();
  }, []);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/public/payment-methods")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("payment methods fetch failed"))))
      .then((json: { data?: { methods?: { method: string; label: string }[] } }) => {
        if (cancelled) return;
        if (Array.isArray(json.data?.methods)) setGatewayMethods(json.data.methods);
      })
      .catch(() => {
        // COD only; the order flow is unaffected.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // Paste-a-full-address helper: the parser's reading is offered as
  // a suggestion chip and applied ONLY on the customer's tap — the
  // form is never silently rewritten.
  const [pasteText, setPasteText] = useState("");
  const [suggestion, setSuggestion] = useState<{
    division: string;
    district: string;
    upazila: string;
  } | null>(null);
  // One key per checkout attempt; reused on retry, never regenerated on retry.
  const [idempotencyKey] = useState<string>(() => newIdempotencyKey());

  // Abandoned-checkout capture (wave 22, doc 17 batch O4): one session
  // key per browser checkout session, kept in sessionStorage so a
  // reload continues the SAME capture row server-side. The initial
  // value is a throwaway UUID; on mount the stored key is adopted (or
  // the fresh one stored), so the state always holds a valid UUID.
  const [checkoutSessionKey, setCheckoutSessionKey] = useState<string>(() => newIdempotencyKey());
  useEffect(() => {
    const STORAGE_KEY = "advance-ecommerce:checkout-session";
    try {
      const stored = window.sessionStorage.getItem(STORAGE_KEY);
      if (stored && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stored)) {
        setCheckoutSessionKey(stored);
      } else {
        window.sessionStorage.setItem(STORAGE_KEY, checkoutSessionKey);
      }
    } catch {
      // Storage unavailable (private mode): capture just uses the
      // in-memory key for this page view.
    }
    // Mount-only adoption by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const formRef = useRef<HTMLFormElement | null>(null);
  const captureTimerRef = useRef<number | null>(null);

  // Post a capture snapshot when the shopper has a VALID phone and a
  // non-empty cart. Fire-and-forget by design: the response is ignored
  // and a failure (offline, rate limit, closed session) must never
  // surface in the checkout UX. Prices are NOT sent — the server
  // snapshots the catalog itself.
  const fireCapture = useCallback(
    (keepalive = false) => {
      const formEl = formRef.current;
      if (!formEl || !cart || cart.items.length === 0) return;
      const data = new FormData(formEl);
      const phone = normalizeBdPhone(String(data.get("phone") ?? ""));
      if (!phone) return;
      const name = String(data.get("customerName") ?? "").trim();
      const union = String(data.get("union") ?? "").trim();
      const addressLine = String(data.get("addressLine") ?? "").trim();
      fetch("/api/v1/public/checkout/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionKey: checkoutSessionKey,
          phone,
          // Language wave L1: the visitor's active locale, stamped
          // on the capture's INCOMPLETE order (capture schema field).
          locale,
          ...(name ? { name } : {}),
          items: cart.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
          address: {
            ...(division ? { division } : {}),
            ...(district ? { district } : {}),
            ...(upazila ? { upazila } : {}),
            ...(union ? { union } : {}),
            ...(addressLine ? { addressLine } : {}),
          },
        }),
        keepalive,
      }).catch(() => {});
    },
    [cart, checkoutSessionKey, division, district, upazila, locale],
  );

  const scheduleCapture = useCallback(() => {
    if (captureTimerRef.current !== null) window.clearTimeout(captureTimerRef.current);
    captureTimerRef.current = window.setTimeout(() => fireCapture(false), 1200);
  }, [fireCapture]);

  // Doc 29: keep the payment-method mirror in sync with the
  // uncontrolled radios so field conditions re-evaluate live.
  const trackPaymentMethod = useCallback((e: React.FormEvent<HTMLFormElement>) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.name === "paymentMethod") {
      setPaymentMethod(t.value);
    } else if (t.name === "phone") {
      // Loyalty quote ownership mirror (Phase 3).
      setPhoneMirror(t.value);
    } else if (t.name === "couponCode") {
      // Loyalty cap is post-coupon — the quote needs the live code.
      setCouponMirror(t.value);
    }
  }, []);

  // pagehide is the last chance to capture when the shopper leaves
  // mid-form; keepalive lets the request outlive the page.
  useEffect(() => {
    const onPageHide = () => fireCapture(true);
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [fireCapture]);

  useEffect(
    () => () => {
      if (captureTimerRef.current !== null) window.clearTimeout(captureTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const guestCart = loadGuestCart();
    setCart(guestCart);
    // The coupon input is uncontrolled with this defaultValue — seed
    // the loyalty-quote mirror to match what submit will send.
    setCouponMirror(guestCart?.couponCode ?? "");
    setLoaded(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/public/geo")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("geo fetch failed"))))
      .then((json: { data?: GeoTree }) => {
        if (cancelled) return;
        if (Array.isArray(json.data)) setGeoTree(json.data);
        else setGeoFailed(true);
      })
      .catch(() => {
        if (!cancelled) setGeoFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Zone from the district alone (before any district is picked the
  // preview assumes Dhaka, the pre-O2 default — it is a preview only).
  const districtZone: ShippingZone = zoneForDistrict(district || "Dhaka");
  const submittedZone: ShippingZone = deliveryType === "pickup" ? "pickup" : districtZone;

  function onDivisionChange(value: string) {
    setDivision(value);
    setDistrict("");
    setUpazila("");
  }

  function onDistrictChange(value: string) {
    setDistrict(value);
    setUpazila("");
  }

  function onPasteChange(value: string) {
    setPasteText(value);
    if (!geoTree || value.trim().length < 8) {
      setSuggestion(null);
      return;
    }
    const parsed = parseAddress(value);
    if (!parsed.district) {
      setSuggestion(null);
      return;
    }
    const located = findDistrict(geoTree, parsed.district);
    if (!located) {
      setSuggestion(null);
      return;
    }
    const candidate = parsed.upazila ?? parsed.area;
    const upazilaPick =
      candidate && located.district.upazilas.some((u) => u.nameEn === candidate) ? candidate : "";
    const next = {
      division: located.division.nameEn,
      district: located.district.nameEn,
      upazila: upazilaPick,
    };
    setSuggestion(next.division !== division || next.district !== district ? next : null);
  }

  function applySuggestion() {
    if (!suggestion) return;
    setDivision(suggestion.division);
    setDistrict(suggestion.district);
    setUpazila(suggestion.upazila);
    setSuggestion(null);
  }

  // Label for the suggestion chip, from the tree's names in the
  // active locale (doc 30): nameBn + জেলা/উপজেলা in Bangla mode,
  // nameEn + District/Upazila in English mode.
  const suggestionLabel = (() => {
    if (!suggestion || !geoTree) return "";
    const located = findDistrict(geoTree, suggestion.district);
    if (!located) return suggestion.district;
    const parts = [
      `${isBn ? located.district.nameBn : located.district.nameEn} ${s.districtWord}`,
    ];
    const up = located.district.upazilas.find((u) => u.nameEn === suggestion.upazila);
    if (up) parts.push(`${isBn ? up.nameBn : up.nameEn} ${s.upazilaWord}`);
    return parts.join(", ");
  })();

  const items = useMemo(() => cart?.items ?? [], [cart]);
  // Prescription (ADV-22, pharmacy pack): when the cart contains an
  // Rx-required item, the prescription record fields render and are
  // submitted with the order. The check endpoint only drives the
  // form — the server re-derives the requirement from DB product
  // tags at submit and refuses an Rx order without a valid record.
  const [rxRequired, setRxRequired] = useState(false);
  useEffect(() => {
    if (items.length === 0) {
      setRxRequired(false);
      return;
    }
    let cancelled = false;
    fetch("/api/v1/public/pharmacy/rx-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variantIds: items.map((i) => i.variantId) }),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("rx check failed"))))
      .then((json: { data?: { required?: boolean } }) => {
        if (!cancelled) setRxRequired(json.data?.required === true);
      })
      .catch(() => {
        // Display helper only; the server gate still applies.
      });
    return () => {
      cancelled = true;
    };
  }, [items]);
  // Age gate (ADV-29): when the cart contains an item from an
  // age-restricted category (Settings catalog.age_restricted_categories),
  // the attestation checkbox renders and is submitted with the order.
  // The check endpoint only drives the form — the server re-derives
  // the requirement from DB category slugs at submit and refuses a
  // restricted order without the attestation. The attestation is a
  // self-declaration, NOT age/identity verification — the copy says so.
  const [ageGate, setAgeGate] = useState<{ required: boolean; minAge: number | null }>({
    required: false,
    minAge: null,
  });
  useEffect(() => {
    if (items.length === 0) {
      setAgeGate({ required: false, minAge: null });
      return;
    }
    let cancelled = false;
    fetch("/api/v1/public/catalog/age-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variantIds: items.map((i) => i.variantId) }),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("age check failed"))))
      .then((json: { data?: { required?: boolean; minAge?: number | null } }) => {
        if (!cancelled) {
          setAgeGate({
            required: json.data?.required === true,
            minAge: typeof json.data?.minAge === "number" ? json.data.minAge : null,
          });
        }
      })
      .catch(() => {
        // Display helper only; the server gate still applies.
      });
    return () => {
      cancelled = true;
    };
  }, [items]);
  const stockProblems = useMemo(() => findStockProblems(items), [items]);  const totalQuantity = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity, 0),
    [items],
  );
  // Preview via the shipping engine's pure calculator at the
  // built-in default rates (no public settings endpoint exists) and
  // with no weight data (the cart carries none) — labelled আনুমানিক
  // in the summary; the server's engine result is authoritative.
  const shippingPreview = useMemo(
    () =>
      calculateShipping(DEFAULT_SHIPPING_RATES, {
        district: district || undefined,
        shippingMethod: submittedZone,
        totalWeightGrams: 0,
        subtotalPoisha: cart ? cartSubtotalPoisha(cart) : 0,
      }),
    [cart, district, submittedZone],
  );
  // Phase 5 live quote: re-fetched (debounced) whenever the cart,
  // district or delivery/pickup choice changes. The stored quote is
  // keyed by the exact inputs it was quoted for — a stale quote for
  // a previous district/cart is never shown; the local estimate
  // covers the gap and any fetch failure. A partial quote (unknown
  // variants) is discarded the same way.
  const shippingQuoteSignature = `${district}|${submittedZone}|${items
    .map((i) => `${i.variantId}:${i.quantity}`)
    .join(",")}`;
  const [shippingQuote, setShippingQuote] = useState<{
    signature: string;
    shippingPoisha: number;
    perVendorApplied: boolean;
    parcels: {
      vendorId: string | null;
      vendorName: string | null;
      isHouse: boolean;
      shippingPoisha: number;
      freeShippingApplied: boolean;
    }[];
  } | null>(null);
  useEffect(() => {
    if (!multiVendorEnabled || items.length === 0) {
      setShippingQuote(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      fetch("/api/v1/public/checkout/shipping-quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
          district: district || undefined,
          shippingMethod: submittedZone,
        }),
      })
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("shipping quote failed"))))
        .then(
          (json: {
            data?: {
              shippingPoisha?: number;
              perVendorApplied?: boolean;
              parcels?: {
                vendorId: string | null;
                vendorName: string | null;
                isHouse: boolean;
                shippingPoisha: number;
                freeShippingApplied: boolean;
              }[];
              unknownVariantIds?: string[];
            };
          }) => {
            if (cancelled) return;
            const data = json.data;
            if (
              !data ||
              typeof data.shippingPoisha !== "number" ||
              !Array.isArray(data.parcels) ||
              (data.unknownVariantIds?.length ?? 0) > 0
            ) {
              setShippingQuote(null);
              return;
            }
            setShippingQuote({
              signature: shippingQuoteSignature,
              shippingPoisha: data.shippingPoisha,
              perVendorApplied: data.perVendorApplied === true,
              parcels: data.parcels,
            });
          },
        )
        .catch(() => {
          if (!cancelled) setShippingQuote(null);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [multiVendorEnabled, items, district, submittedZone, shippingQuoteSignature]);
  const liveShippingQuote =
    shippingQuote && shippingQuote.signature === shippingQuoteSignature ? shippingQuote : null;
  const pricing = useMemo(
    () =>
      computePricing({
        itemsSubtotalPoisha: cart ? cartSubtotalPoisha(cart) : 0,
        couponDiscountPoisha: 0,
        // Loyalty (Phase 3): the SERVER-quoted points discount joins
        // the preview (computePricing clamps it to the merchandise
        // remainder — shipping/COD/tax are never paid by points).
        // The coupon discount itself stays server-only (0 here), so
        // with a coupon the preview total is conservative; the quote
        // already applied the cap after the coupon.
        loyaltyDiscountPoisha: loyaltySelection.redeemPoisha,
        // Store credit (CRM W7): server-quoted tender joins the
        // preview at its post-tax stage (pipeline clamps to due).
        storeCreditAppliedPoisha: storeCreditSelection.appliedPoisha,
        // Phase 5: the live server quote (per-seller parcel sum
        // under PER_VENDOR) when fresh for this cart/district;
        // otherwise the local default-rate estimate.
        shippingPoisha: liveShippingQuote?.shippingPoisha ?? shippingPreview.shippingPoisha,
        codFeePoisha: 0,
        taxBps: 0,
        // ADV-23 rental (wave 56): the deposit preview joins the
        // summary total so the page never shows a smaller total
        // than the order will carry (server recomputes it exactly).
        rentalDepositPoisha: rentalLine && rentalQty === 1 ? rentalDepositPreview : 0,
        // ADV-23 vertical 5 (wave 56): the print-fee preview joins
        // the summary total the same way, once a print text has
        // been entered (no text = no customisation = no fee).
        printFeePoisha: podFeePreview,
      }),
    [cart, shippingPreview, liveShippingQuote, rentalLine, rentalQty, rentalDepositPreview, podFeePreview, loyaltySelection.redeemPoisha, storeCreditSelection.appliedPoisha],
  );

  // meta.loyalty / quote reason -> customer copy (Phase 3). Unknown
  // codes fall back to the cap wording rather than leaking a code.
  const loyaltyReasonText = (reason: string | null | undefined): string => {
    switch (reason) {
      case "LOGIN_REQUIRED":
        return s.loyaltyReasonLogin;
      case "PHONE_MISMATCH":
        return s.loyaltyReasonPhoneMismatch;
      case "BELOW_MIN":
        return s.loyaltyReasonBelowMin;
      case "NO_POINTS_AVAILABLE":
        return s.loyaltyReasonNoPoints;
      case "MODULE_OFF":
        return s.loyaltyReasonModuleOff;
      default:
        return s.loyaltyReasonCap;
    }
  };

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!cart || submitting) return;
    // Real EMI (W2): EMI toggled on but not submittable (total fell
    // below the minimum after store-credit/loyalty, or bank/tenure
    // incomplete) stops the order with the reason — the customer
    // turns EMI off explicitly; we never silently place a non-EMI
    // order under an EMI toggle. A coupon-driven drop below the
    // minimum is invisible to this preview (coupon is server-only)
    // and is rejected by the server, whose error surfaces below.
    if (emiPanelState.active && emiSelection === null) {
      setErrors([
        emiPanelState.belowMin
          ? digits(
              interpolate(emiS.errBelowMinSubmit, {
                min: formatBdt(emiPanelState.minOrderPoisha),
              }),
            )
          : emiS.errSelectBankTenure,
      ]);
      return;
    }
    // Service booking (ADV-23 vertical 2): a bookable service line
    // (quantity exactly 1) must carry a picked slot — without one
    // the order would silently be a plain purchase of what the
    // merchant sells as an appointment.
    if (serviceLine && serviceQty === 1 && !bookingSlotStart) {
      setErrors([s.errServiceSlot]);
      return;
    }
    // Rental (ADV-23 vertical 3): a rental line (quantity exactly
    // 1) must carry a valid date range — without one the order
    // would silently be a plain purchase of what the merchant
    // rents out. A range the availability API already reported as
    // fully booked is stopped here with the picker's own message;
    // the server recounts inside the create transaction either
    // way (a race still lands as a 409 in the error list).
    if (rentalLine && rentalQty === 1) {
      if (!rentalStart || !rentalEnd || rentalEnd < rentalStart) {
        setErrors([s.errRentalDates]);
        return;
      }
      if (rentalAvailability && rentalAvailability.availableUnits <= 0) {
        setErrors([s.rentalAllBooked]);
        return;
      }
    }
    // Print-on-demand (ADV-23 vertical 5): a printable line must
    // carry its print text — without one the order would silently
    // be a plain purchase of what the merchant sells as a custom
    // print. The cap is the merchant's config value; the server
    // re-checks it (after sanitising) either way.
    if (podLine) {
      if (podText.trim() === "") {
        setErrors([s.errPodText]);
        return;
      }
      if ([...podText.trim()].length > (podConfig?.textMaxChars ?? 20)) {
        setErrors([
          interpolate(s.errPodTooLong, { max: podConfig?.textMaxChars ?? 20 }),
        ]);
        return;
      }
    }
    const data = new FormData(e.currentTarget);
    // Checkout extra fields (doc 28): answers for the VISIBLE custom
    // fields ride the create body as fieldAnswers, keyed by field
    // key. Empty answers are omitted entirely; an empty REQUIRED
    // extra never reaches this line — its required attribute stops
    // the submit natively before the handler runs. Hidden built-ins
    // (email/union/note) need no handling here: an unrendered input
    // is absent from FormData, and the reads below already map that
    // to the same empty/absent values an untouched optional field
    // produces today.
    // Doc 29: extras are collected only when EFFECTIVELY visible
    // under the submitted context — a condition-hidden extra's typed
    // value (its input unmounts when the condition flips, but the
    // rule is enforced here too) must not ride the order. The
    // context is read from the submitted values themselves, the
    // same sources the server gate evaluates.
    const submitConditionCtx: CheckoutConditionContext = {
      paymentMethod: String(data.get("paymentMethod") ?? "") || undefined,
      shippingMethod: String(data.get("shippingMethod") ?? "") || undefined,
      division: String(data.get("division") ?? "") || undefined,
      cartTotalPoisha: cartSubtotalPoisha(cart),
    };
    const fieldAnswers: Record<string, string> = {};
    for (const def of visibleFieldsForGroup(effectiveConfig, "address")) {
      if (!def.extra) continue;
      if (!effectiveVisible(def, submitConditionCtx)) continue;
      const value = String(data.get(def.key) ?? "").trim();
      if (value) fieldAnswers[def.key] = value;
    }
    const affiliateCode = readStoredAffiliateCode() ?? undefined;
    const result = validateCheckoutForm({
      customerName: data.get("customerName"),
      phone: data.get("phone"),
      email: data.get("email") ?? "",
      address: {
        // Single address mode: the cascade inputs are not rendered
        // at all, so the values are sent as the empty strings the
        // mode contract specifies (the server gate reads them the
        // same way via effectiveFields — nothing is collected).
        division: singleAddress ? "" : data.get("division"),
        district: singleAddress ? "" : data.get("district"),
        upazila: singleAddress ? "" : data.get("upazila"),
        union: singleAddress ? "" : data.get("union") || undefined,
        addressLine: data.get("addressLine"),
      },
      note: data.get("note") ?? undefined,
      shippingMethod: data.get("shippingMethod"),
      paymentMethod: data.get("paymentMethod"),
      items: cart.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
      idempotencyKey,
      couponCode: data.get("couponCode") || undefined,
      // Gift card (ADV-18): submitted only when the module is on (the
      // field renders only then). The server validates the code
      // inside the order attempt — a rejected code never fails the
      // order; the outcome comes back in meta.giftCard.
      giftCardCode: giftCardsEnabled ? data.get("giftCardCode") || undefined : undefined,
      // Prescription record (ADV-22): submitted only when the cart
      // contains an Rx item (rxRequired). The attestation checkbox
      // maps to the schema's literal true — unticked fails client
      // validation with an error, and the server gate refuses anyway.
      prescription: rxRequired
        ? {
            prescriberName: String(data.get("rxPrescriberName") ?? ""),
            registrationNo: String(data.get("rxRegistrationNo") ?? ""),
            imageUrl: data.get("rxImageUrl") || undefined,
            attested: data.get("rxAttested") === "on",
          }
        : undefined,
      // Age attestation (ADV-29): submitted only when the cart
      // contains an age-restricted item (ageGate.required). The
      // checkbox maps to the schema's literal true — unticked fails
      // client validation with an error, and the server gate
      // refuses anyway (400 AGE_ATTESTATION_REQUIRED).
      ageAttestation: ageGate.required
        ? {
            confirmed: data.get("ageAttested") === "on",
          }
        : undefined,
      // Reseller attribution (wave 6): the ?ref= code the storefront
      // shell captured into localStorage, while it is inside the
      // 30-day window. The server resolves it (ACTIVE resellers
      // only); an expired/absent ref simply omits the field. The ref
      // is NOT cleared after ordering — repeat orders inside the
      // window attribute to the same reseller.
      resellerCode: readStoredResellerRef() ?? undefined,
      // Affiliate attribution (wave 3B): the ?aff= code the storefront
      // shell captured into localStorage, while inside its 30-day
      // window. The server resolves it (ACTIVE partners only); an
      // expired/absent code simply omits the field. Like the reseller
      // ref it is NOT cleared after ordering — repeat orders inside
      // the window attribute to the same partner.
      affiliateCode,
      // Affiliate click proof (programme Phase 1 payload): the
      // AffiliateClick id stored by the click-recording capture
      // (Phase 6), forwarded only when it belongs to the attributed
      // code. Nothing writes it yet, so today this omits cleanly and
      // code-only attribution runs exactly as before; the server
      // re-validates the click inside the create transaction.
      affiliateClickId: readStoredAffiliateClickId(affiliateCode ?? null) ?? undefined,
      // Loyalty points (programme Phase 3): the panel's requested
      // count. The server sizes/caps it authoritatively; the
      // pre-submit re-quote below stops the order if the quote moved,
      // so points are never silently lost or short-changed.
      loyaltyPoints:
        loyaltyEnabled && loyaltySelection.requestedPoints > 0
          ? loyaltySelection.requestedPoints
          : undefined,
      // Store credit (CRM W7): requested poisha; server re-sizes
      // against balance + amount due and debits in the create tx.
      storeCreditPoisha:
        storeCreditSelection.requestedPoisha > 0
          ? storeCreditSelection.requestedPoisha
          : undefined,
      // Loyalty referral (wave 4B): the ?referral= code the storefront
      // shell captured into localStorage, while inside its window.
      // The server binds this customer to the code's owner inside the
      // order-create transaction (first order carrying a valid code
      // binds exactly once); an expired/absent code simply omits the
      // field. Like the other codes it is NOT cleared after ordering.
      // Manual entry in the loyalty section wins over the captured
      // link code; with the module off (no panel) the stored code
      // rides exactly as before.
      referralCode:
        referralChoice !== undefined
          ? (referralChoice ?? undefined)
          : (readStoredReferralCode() ?? undefined),
      // Abandoned-checkout session key (wave 22): the server stamps
      // this session's capture RECOVERED when the order commits.
      checkoutSessionKey,
      // Delivery slot + gift (wave 27): the slot id is re-resolved
      // server-side against the configured set; the gift message is
      // sent only when the gift box is ticked ("" = gift, no message).
      deliverySlotId: deliverySlotId || undefined,
      // Pickup point (ADV-19): sent only for pickup orders; the server
      // resolves it against Settings stores.pickup_points and records
      // a match in the order's create-time note.
      pickupPointId: deliveryType === "pickup" ? pickupPointId || undefined : undefined,
      giftMessage: gift ? giftMessage : undefined,
      // Restaurant selection (ADV-23): sent only when the module is
      // enabled AND a fulfilment choice is active; the server
      // re-validates it against restaurant.config (a dine-in without
      // a table, or a table no longer configured, comes back as a
      // bilingual 400 in the error list — the order is not created).
      restaurant:
        restaurantConfig?.enabled && fulfilmentType
          ? {
              fulfilmentType,
              tableLabel: fulfilmentType === "DINE_IN" ? tableLabel || undefined : undefined,
            }
          : undefined,
      // Service booking (ADV-23 vertical 2): sent only when the
      // services module is on, the cart holds a bookable line of
      // quantity 1, and a slot was picked (enforced above). The
      // server re-validates it against services.config and counts
      // capacity inside the create transaction — a slot that filled
      // in the meantime comes back as a 409 in the error list.
      booking:
        servicesConfig?.enabled && serviceLine && serviceQty === 1 && bookingSlotStart
          ? { variantId: serviceLine.variantId, date: bookingDate, slotStart: bookingSlotStart }
          : undefined,
      // Rental (ADV-23 vertical 3): sent only when the rental
      // module is on, the cart holds a rental line of quantity 1,
      // and a valid range was picked (enforced above). The server
      // re-validates it against rental.config, recomputes the
      // deposit from the server price and counts overlapping
      // rentals inside the create transaction — a window that
      // filled in the meantime comes back as a 409 in the error
      // list.
      rental:
        rentalConfig?.enabled && rentalLine && rentalQty === 1 && rentalStart && rentalEnd
          ? { variantId: rentalLine.variantId, startDate: rentalStart, endDate: rentalEnd }
          : undefined,
      // Print-on-demand (ADV-23 vertical 5): sent only when the
      // POD module is on, the cart holds a printable line, and a
      // print text was entered (enforced above). The server
      // re-validates it against pod.config and freezes it onto
      // the order note — an unlisted variant, an over-cap text or
      // an off-palette colour comes back as a bilingual 400 in
      // the error list.
      pod:
        podConfig?.enabled && podLine && podText.trim() !== ""
          ? {
              variantId: podLine.variantId,
              printText: podText,
              printColor: podColor || undefined,
            }
          : undefined,
      // Address-mode-aware client validation (wave 4F): in single
      // mode the cascade fields above are "" BY DESIGN, so the
      // validator must use the single-address schema (the same one
      // the orders route parses with) — the strict cascade schema
      // rejected every single-mode submit before it reached the API.
    }, { addressMode: fieldsConfig.addressMode, locale });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors([]);
    setSubmitting(true);
    // Pre-submit loyalty re-quote (Phase 3): the panel quote can be
    // minutes old (balance spent elsewhere, coupon edited, flag
    // flipped). If the authoritative quote no longer matches what
    // the customer saw, STOP before creating the order and show the
    // new numbers — confirming again places the order at the shown
    // discount (or without points). Points are never silently lost.
    if (loyaltyEnabled && loyaltySelection.requestedPoints > 0) {
      const requote = await fetchLoyaltyQuote({
        phone: result.data.phone,
        items: cart.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
        couponCode: String(data.get("couponCode") ?? "").trim() || undefined,
        district: singleAddress ? undefined : district || undefined,
        shippingMethod: submittedZone,
        requestedPoints: loyaltySelection.requestedPoints,
      });
      if (!requote) {
        setErrors([s.loyaltyRequoteFailed]);
        setSubmitting(false);
        return;
      }
      const requotedPoints = requote.eligible ? (requote.quote?.points ?? 0) : 0;
      const requotedPoisha = requote.eligible ? (requote.quote?.redeemPoisha ?? 0) : 0;
      if (requotedPoints === 0) {
        setLoyaltySelection({ requestedPoints: 0, redeemPoisha: 0 });
        setErrors([
          interpolate(s.loyaltyRequoteRefused, {
            reason: loyaltyReasonText(requote.reason),
          }),
        ]);
        setSubmitting(false);
        return;
      }
      if (
        requotedPoints !== loyaltySelection.requestedPoints ||
        requotedPoisha !== loyaltySelection.redeemPoisha
      ) {
        setLoyaltySelection({
          requestedPoints: loyaltySelection.requestedPoints,
          redeemPoisha: requotedPoisha,
        });
        setErrors([
          interpolate(s.loyaltyRequoteChanged, {
            points: digits(String(requotedPoints)),
            amount: digits(formatBdt(requotedPoisha)),
          }),
        ]);
        setSubmitting(false);
        return;
      }
    }
    try {
      const res = await fetch("/api/v1/public/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...result.data,
          ...(Object.keys(fieldAnswers).length > 0 ? { fieldAnswers } : {}),
          // Language wave L1: the visitor's active locale rides
          // along so the order records the language it was placed
          // in (the route's schema accepts it; customer comms
          // resolve from Order.locale).
          locale,
          // CRM W4 opt-in: sent only when ticked; absent = no change.
          ...(data.get("marketingConsent") === "on"
            ? { marketingConsent: true }
            : {}),
          // Real EMI (W2): the chosen bank + tenure, only with the
          // SSLCommerz method it runs on. The server re-validates
          // against the real config (flag, toggle, bank, tenure,
          // minimum vs the authoritative total); a rejection comes
          // back as an error and is shown as-is below.
          ...(emiSelection !== null && result.data.paymentMethod === "sslcommerz"
            ? { emi: { bankId: emiSelection.bankId, months: emiSelection.months } }
            : {}),
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: {
          order?: {
            id?: string;
            orderNo?: string;
            totalPoisha?: number;
            paymentMethod?: string;
            advanceRequired?: boolean;
            requiresOtp?: boolean;
            couponStatus?: string;
          };
        };
        meta?: {
          advance?: { requiredPoisha?: number; linkUrl?: string };
          otp?: { required?: boolean; sms?: string };
          paymentInitiation?: { status?: string; url?: string; provider?: string };
          pickupPoint?: { id: string; name: string; address: string; hours: string };
          giftCard?: PlacedOrder["giftCard"];
          loyalty?: PlacedOrder["loyalty"];
          storeCredit?: PlacedOrder["storeCredit"];
          membershipTier?: PlacedOrder["membershipTier"];
          pharmacyRx?: PlacedOrder["pharmacyRx"];
          warrantyTerms?: PlacedOrder["warrantyTerms"];
          restaurant?: PlacedOrder["restaurant"];
          booking?: PlacedOrder["booking"];
          rental?: PlacedOrder["rental"];
          pod?: PlacedOrder["pod"];
          emi?: PlacedOrder["emi"];
        };
        error?: { code?: string; message?: string; details?: unknown };
      } | null;
      const order = json?.data?.order;
      if (res.ok && order?.orderNo) {
        // Order persisted server-side (201, or 200 on an idempotent
        // replay of the same key) — the cart is spent: clear it via the
        // cart system's own mechanism so the cart page agrees.
        clearGuestCart();
        setCart(null);
        setPlacedOrder({
          id: order.id ?? "",
          orderNo: order.orderNo,
          phone: result.data.phone,
          totalPoisha: order.totalPoisha ?? pricing.grandTotalPoisha,
          paymentMethod: order.paymentMethod ?? result.data.paymentMethod,
          advanceRequired: Boolean(order.advanceRequired),
          advance:
            typeof json?.meta?.advance?.requiredPoisha === "number"
              ? {
                  requiredPoisha: json.meta.advance.requiredPoisha,
                  ...(json.meta.advance.linkUrl ? { linkUrl: json.meta.advance.linkUrl } : {}),
                }
              : null,
          requiresOtp: Boolean(order.requiresOtp),
          ...(json?.meta?.otp?.sms ? { otpSms: json.meta.otp.sms } : {}),
          ...(json?.meta?.paymentInitiation?.status
            ? {
                paymentInitiation: {
                  status: json.meta.paymentInitiation.status,
                  ...(json.meta.paymentInitiation.url
                    ? { url: json.meta.paymentInitiation.url }
                    : {}),
                },
              }
            : {}),
          ...(json?.meta?.pickupPoint
            ? { pickupPoint: json.meta.pickupPoint }
            : {}),
          ...(json?.meta?.giftCard ? { giftCard: json.meta.giftCard } : {}),
          ...(json?.meta?.loyalty ? { loyalty: json.meta.loyalty } : {}),
          ...(json?.meta?.storeCredit ? { storeCredit: json.meta.storeCredit } : {}),
          ...(json?.meta?.membershipTier ? { membershipTier: json.meta.membershipTier } : {}),
          ...(json?.meta?.pharmacyRx ? { pharmacyRx: json.meta.pharmacyRx } : {}),
          ...(json?.meta?.warrantyTerms ? { warrantyTerms: json.meta.warrantyTerms } : {}),
          ...(json?.meta?.restaurant ? { restaurant: json.meta.restaurant } : {}),
          ...(json?.meta?.booking ? { booking: json.meta.booking } : {}),
          ...(json?.meta?.rental ? { rental: json.meta.rental } : {}),
          ...(json?.meta?.pod ? { pod: json.meta.pod } : {}),
          ...(json?.meta?.emi ? { emi: json.meta.emi } : {}),
          couponStatus: order.couponStatus,
        });
        return;
      }
      const apiError = json?.error;
      if (apiError?.code === "IDEMPOTENCY_CONFLICT") {
        // The key was claimed by an earlier failed attempt in this
        // session (the server keeps failed claims), so this key can
        // never succeed — a fresh page load mints a new key.
        setErrors([s.errIdempotency]);
      } else if (apiError?.code === "VALIDATION_ERROR" && Array.isArray(apiError.details)) {
        // Wave L5: details arrive as { path, code, message } objects —
        // re-localize by code in THIS page's active locale.
        setErrors(formatApiValidationDetails(apiError.details, locale));
      } else if (apiError?.message) {
        setErrors([apiError.message]);
      } else {
        setErrors([s.errOrderFailed]);
      }
    } catch {
      setErrors([s.errNetwork]);
    } finally {
      setSubmitting(false);
    }
  }

  // The sticky summary bar's button is a form-associated submit
  // (form="checkout-form") for THIS form — the same single submit
  // path as the in-form button: same onSubmit, same native + custom
  // validation, same idempotency key, same stock guard. There is no
  // second submit handler anywhere (OD3).

  // Checkout field rendering (doc 28): Steps ১/২ render from
  // effectiveConfig — the raw fieldsConfig passed through
  // effectiveFields() for its address mode. Labels render exactly
  // as the config carries them (the default labels are the
  // original form's); the required attribute comes from the def.
  // Under a "cascade" config the emitted fields, order and flags
  // are the original form's; under "single" the cascade + union
  // defs are invisible here, so only the address textarea collects
  // the address.
  // Doc 29: the live condition context — the picked payment method
  // (mirrored state), the shipping method exactly as the submit
  // sends it (submittedZone), the picked division, and the
  // merchandise subtotal in poisha (the same subtotal the summary
  // shows). visibleFieldsForGroup applies the STATIC visible flag;
  // effectiveVisible composes the field's conditions on top, so a
  // config with no conditions renders exactly as doc 28 did.
  const conditionCtx: CheckoutConditionContext = {
    paymentMethod,
    shippingMethod: submittedZone,
    division: division || undefined,
    cartTotalPoisha: cart ? cartSubtotalPoisha(cart) : 0,
  };
  const infoFieldDefs = visibleFieldsForGroup(effectiveConfig, "info").filter((def) =>
    effectiveVisible(def, conditionCtx),
  );
  const addressFieldDefs = visibleFieldsForGroup(effectiveConfig, "address").filter((def) =>
    effectiveVisible(def, conditionCtx),
  );
  const divisionDef = fieldByKey(effectiveConfig, "division");
  const districtDef = fieldByKey(effectiveConfig, "district");
  const upazilaDef = fieldByKey(effectiveConfig, "upazila");
  // Display label: the label TEXT is merchant config (doc 28) —
  // doc 30 only selects which configured variant renders: labelBn
  // in Bangla mode, labelEn in English mode (each falling back to
  // the other when the merchant left it empty). The original form
  // marked required fields with " *". Config labels don't carry
  // the marker, so append it for required fields (unless the
  // merchant typed one already). Doc 29: "required" here is the
  // EFFECTIVE required under the live context, so the marker
  // follows condition flips. (Cascade defs never carry conditions
  // — coercion strips them — so for them this is exactly the
  // static flag, as before.)
  const fieldLabel = (def?: CheckoutFieldDef): string => {
    if (!def) return "";
    const label = isBn ? def.labelBn || def.labelEn || "" : def.labelEn || def.labelBn || "";
    return label + (effectiveRequired(def, conditionCtx) && !label.includes("*") ? " *" : "");
  };
  // Doc 29: native validation attributes from the def's rules.
  // Length attributes apply to the free-text inputs; the HTML
  // pattern is set ONLY for the digits preset (bd_phone/email rely
  // on the input type + server enforcement — no loose patterns).
  const validationAttrs = (def: CheckoutFieldDef) => ({
    minLength: def.validation?.minLength,
    maxLength: def.validation?.maxLength,
    ...(def.validation?.pattern === "digits" ? { pattern: "[0-9]+" } : {}),
  });

  function renderInfoField(def: CheckoutFieldDef) {
    if (def.key === "customerName") {
      return (
        <label key={def.key} className="block">
          <span className="mb-1.5 block text-sm font-medium text-text-main">{fieldLabel(def)}</span>
          <input
            name="customerName"
            required={effectiveRequired(def, conditionCtx)}
            autoComplete="name"
            placeholder={def.placeholder || undefined}
            className={INPUT_CLASS}
          />
        </label>
      );
    }
    if (def.key === "phone") {
      return (
        <label key={def.key} className="block">
          <span className="mb-1.5 block text-sm font-medium text-text-main">{fieldLabel(def)}</span>
          <input
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder={def.placeholder || undefined}
            required={effectiveRequired(def, conditionCtx)}
            className={INPUT_CLASS}
          />
        </label>
      );
    }
    if (def.key === "email") {
      return (
        <label key={def.key} className="block sm:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-text-main">{fieldLabel(def)}</span>
          <input
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder={def.placeholder || undefined}
            required={effectiveRequired(def, conditionCtx)}
            {...validationAttrs(def)}
            className={INPUT_CLASS}
          />
        </label>
      );
    }
    return null;
  }

  // The address cascade as ONE block: the three selects (or the
  // geo-failure text inputs, or the loading placeholder) keep their
  // existing structure and logic verbatim — only the labels and the
  // required attributes come from the field defs.
  function renderCascade() {
    const divisionLabel = fieldLabel(divisionDef) || s.divisionFallback;
    const districtLabel = fieldLabel(districtDef) || s.districtFallback;
    const upazilaLabel = fieldLabel(upazilaDef) || s.upazilaFallback;
    if (geoTree) {
      return (
        <>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{divisionLabel}</span>
            <select
              name="division"
              required={divisionDef?.required ?? true}
              value={division}
              onChange={(e) => onDivisionChange(e.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">{s.chooseDivision}</option>
              {geoTree.map((d) => (
                <option key={d.nameEn} value={d.nameEn}>
                  {isBn ? d.nameBn : d.nameEn}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{districtLabel}</span>
            <select
              name="district"
              required={districtDef?.required ?? true}
              value={district}
              disabled={!division}
              onChange={(e) => onDistrictChange(e.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">{s.chooseDistrict}</option>
              {districtsOf(geoTree, division).map((d) => (
                <option key={d.nameEn} value={d.nameEn}>
                  {isBn ? d.nameBn : d.nameEn}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{upazilaLabel}</span>
            <select
              name="upazila"
              required={upazilaDef?.required ?? true}
              value={upazila}
              disabled={!district}
              onChange={(e) => setUpazila(e.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">{s.chooseUpazila}</option>
              {upazilasOf(geoTree, division, district).map((u) => (
                <option key={u.nameEn} value={u.nameEn}>
                  {isBn ? u.nameBn : u.nameEn}
                </option>
              ))}
            </select>
          </label>
        </>
      );
    }
    if (geoFailed) {
      return (
        <>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{divisionLabel}</span>
            <input name="division" required={divisionDef?.required ?? true} className={INPUT_CLASS} />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{districtLabel}</span>
            <input name="district" required={districtDef?.required ?? true} className={INPUT_CLASS} />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{upazilaLabel}</span>
            <input name="upazila" required={upazilaDef?.required ?? true} className={INPUT_CLASS} />
          </label>
        </>
      );
    }
    return (
      <label className="block">
        <span className="mb-1.5 block text-sm font-medium text-text-main">
          {divisionLabel} / {districtLabel} / {upazilaLabel}
        </span>
        <select disabled className={INPUT_CLASS}>
          <option>{s.geoLoading}</option>
        </select>
      </label>
    );
  }

  function renderAddressFields() {
    let cascadeRendered = false;
    return addressFieldDefs.map((def) => {
      if (def.key === "division" || def.key === "district" || def.key === "upazila") {
        // The cascade renders once, as a unit, at the position of
        // its first key in the group's order.
        if (cascadeRendered) return null;
        cascadeRendered = true;
        return <Fragment key="address-cascade">{renderCascade()}</Fragment>;
      }
      if (def.extra) {
        return (
          <label key={def.key} className="block sm:col-span-2">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{fieldLabel(def)}</span>
            <input
              name={def.key}
              placeholder={def.placeholder || undefined}
              required={effectiveRequired(def, conditionCtx)}
              {...validationAttrs(def)}
              className={INPUT_CLASS}
            />
          </label>
        );
      }
      if (def.key === "union") {
        return (
          <label key={def.key} className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{fieldLabel(def)}</span>
            <input
              name="union"
              placeholder={def.placeholder || undefined}
              required={effectiveRequired(def, conditionCtx)}
              {...validationAttrs(def)}
              className={INPUT_CLASS}
            />
          </label>
        );
      }
      if (def.key === "addressLine") {
        // Single address mode: this one box IS the whole address,
        // so it renders as a textarea with the mode's example
        // placeholder (a merchant-set placeholder still wins).
        // INPUT_CLASS pins h-12 for one-line inputs; the inline
        // height lets rows={3} govern the box instead. Cascade
        // mode keeps the original one-line input, untouched.
        if (singleAddress) {
          return (
            <label key={def.key} className="block sm:col-span-2">
              <span className="mb-1.5 block text-sm font-medium text-text-main">{fieldLabel(def)}</span>
              <textarea
                name="addressLine"
                required={effectiveRequired(def, conditionCtx)}
                autoComplete="street-address"
                rows={3}
                placeholder={def.placeholder || s.addressSinglePlaceholder}
                className={`${INPUT_CLASS} py-3`}
                style={{ height: "auto" }}
              />
            </label>
          );
        }
        return (
          <label key={def.key} className="block sm:col-span-2">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{fieldLabel(def)}</span>
            <input
              name="addressLine"
              required={effectiveRequired(def, conditionCtx)}
              autoComplete="street-address"
              placeholder={def.placeholder || undefined}
              className={INPUT_CLASS}
            />
          </label>
        );
      }
      if (def.key === "note") {
        return (
          <label key={def.key} className="block sm:col-span-2">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{fieldLabel(def)}</span>
            <input
              name="note"
              placeholder={def.placeholder || undefined}
              required={effectiveRequired(def, conditionCtx)}
              {...validationAttrs(def)}
              className={INPUT_CLASS}
            />
          </label>
        );
      }
      return null;
    });
  }

  if (!loaded) {
    return (
      <main className="mx-auto w-full max-w-[820px] px-4 pb-32 pt-6 sm:px-6 lg:pb-16 lg:pt-10" aria-busy="true">
        <div className="overflow-hidden rounded-[28px] border border-border bg-card p-6 shadow-card sm:p-8">
          <div className="h-9 w-56 max-w-full animate-pulse rounded-lg bg-surface-2" />
          <div className="mt-3 h-4 w-96 max-w-full animate-pulse rounded bg-surface-2" />
          <div className="mt-8 grid gap-4">
            <div className="h-[52px] animate-pulse rounded-2xl bg-surface-2" />
            <div className="h-[52px] animate-pulse rounded-2xl bg-surface-2" />
            <div className="h-[52px] animate-pulse rounded-2xl bg-surface-2" />
          </div>
          <p className="mt-6 text-sm text-text-muted">{s.cartLoading}</p>
        </div>
      </main>
    );
  }

  if (placedOrder) {
    return (
      <main className="mx-auto w-full max-w-[760px] px-4 pb-32 pt-6 sm:px-6 lg:pb-16 lg:pt-10">
        <section className="relative overflow-hidden rounded-[28px] border border-border bg-card p-6 text-center shadow-card sm:p-8" aria-label={s.orderSuccessAria}>
          <div aria-hidden="true" className="brand-gradient absolute inset-x-0 top-0 h-1.5" />
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 shadow-[0_0_0_10px_rgba(16,185,129,0.08)]">
            <Icon name="check" size={30} strokeWidth={2} />
          </span>
          <h1 className="font-display mt-4 text-h1">{s.orderSuccessTitle}</h1>
          <p className="mt-2 text-sm leading-6 text-text-muted">
            {s.orderSuccessThanks}
          </p>
          <dl className="mx-auto mt-5 max-w-sm space-y-2 rounded-xl bg-surface-2 px-4 py-3 text-left text-sm">
            <div className="flex justify-between">
              <dt className="text-text-muted">{s.orderNumber}</dt>
              <dd className="font-semibold tabular-nums">{placedOrder.orderNo}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-text-muted">{s.grandTotal}</dt>
              <dd className="font-semibold tabular-nums">{digits(formatBdt(placedOrder.totalPoisha))}</dd>
            </div>
            {placedOrder.restaurant ? (
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-text-muted">{s.kitchen}</dt>
                <dd className="text-right font-semibold">
                  {placedOrder.restaurant.fulfilmentType === "DINE_IN"
                    ? `${s.dineIn}${placedOrder.restaurant.tableLabel ? ` • ${s.tableWord}: ${placedOrder.restaurant.tableLabel}` : ""}`
                    : s.takeaway}{" "}
                  — {s.queuedWord}
                </dd>
              </div>
            ) : null}
            {placedOrder.booking ? (
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-text-muted">{s.bookingLabel}</dt>
                <dd className="text-right font-semibold">
                  {formatYmd(placedOrder.booking.date)} • {placedOrder.booking.slotStart} – {placedOrder.booking.slotEnd} — {s.bookedWord}
                </dd>
              </div>
            ) : null}
            {placedOrder.rental ? (
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-text-muted">{s.rentalLabel}</dt>
                <dd className="text-right font-semibold">
                  {formatYmd(placedOrder.rental.startDate)} → {formatYmd(placedOrder.rental.endDate)} ({interpolate(s.rentalDays, { days: placedOrder.rental.days })})
                  {placedOrder.rental.depositPoisha > 0
                    ? ` — ${interpolate(s.rentalDepositIncluded, { amount: digits(formatBdt(placedOrder.rental.depositPoisha)) })}`
                    : ""}
                </dd>
              </div>
            ) : null}
            {placedOrder.pod ? (
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-text-muted">{s.customPrintLabel}</dt>
                <dd className="text-right font-semibold">
                  «{placedOrder.pod.printText}»
                  {placedOrder.pod.printColor ? ` • ${interpolate(s.printColorPrefix, { color: placedOrder.pod.printColor })}` : ""}
                  {placedOrder.pod.feePoisha > 0
                    ? ` — ${interpolate(s.printFeeIncluded, { amount: digits(formatBdt(placedOrder.pod.feePoisha)) })}`
                    : ""}
                </dd>
              </div>
            ) : null}
            {placedOrder.pickupPoint ? (
              <>
                <div className="flex justify-between gap-3">
                  <dt className="shrink-0 text-text-muted">{s.pickupPointLabel}</dt>
                  <dd className="text-right font-semibold">{placedOrder.pickupPoint.name}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="shrink-0 text-text-muted">{t.address}</dt>
                  <dd className="text-right">{placedOrder.pickupPoint.address}</dd>
                </div>
                {placedOrder.pickupPoint.hours ? (
                  <div className="flex justify-between gap-3">
                    <dt className="shrink-0 text-text-muted">{s.openingHours}</dt>
                    <dd className="text-right">{placedOrder.pickupPoint.hours}</dd>
                  </div>
                ) : null}
              </>
            ) : null}
          </dl>
          {placedOrder.emi ? (
            <div className="mx-auto mt-4 max-w-sm rounded-xl bg-surface-2 px-4 py-3 text-left text-sm leading-6" role="status">
              <p className="font-semibold">{emiS.confirmTitle}</p>
              <p className="mt-1">
                {interpolate(emiS.confirmPlan, {
                  bank: isBn
                    ? placedOrder.emi.bankNameBn || placedOrder.emi.bankName
                    : placedOrder.emi.bankName,
                  monthly: digits(formatBdt(placedOrder.emi.monthlyPoisha)),
                  months: digits(String(placedOrder.emi.months)),
                })}
              </p>
              <p>
                {interpolate(emiS.confirmTotal, {
                  total: digits(formatBdt(placedOrder.emi.totalPayablePoisha)),
                })}
                {" — "}
                {placedOrder.emi.bearer === "customer" && placedOrder.emi.interestPoisha > 0
                  ? interpolate(emiS.confirmInterestIncluded, {
                      amount: digits(formatBdt(placedOrder.emi.interestPoisha)),
                    })
                  : emiS.confirmZeroInterest}
              </p>
              <p className="mt-1 text-text-muted">{emiS.confirmStatusPending}</p>
            </div>
          ) : null}
          {placedOrder.pharmacyRx?.reviewStatus === "PENDING_REVIEW" ? (
            <p className="mx-auto mt-4 max-w-sm rounded-xl bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200" role="status">
              {s.rxPendingReview}
            </p>
          ) : null}
          {placedOrder.warrantyTerms && placedOrder.warrantyTerms.length > 0 ? (
            <p className="mx-auto mt-4 max-w-sm rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
              {interpolate(s.warrantyNote, {
                periods: placedOrder.warrantyTerms
                  .map((w) => interpolate(s.warrantyMonths, { months: digits(String(w.months)) }))
                  .join(", "),
              })}
            </p>
          ) : null}
          {placedOrder.paymentMethod === "rocket" ? (
            // Rocket is a MANUAL method (ADV-4 remainder): no hosted
            // step exists — the panel shows the merchant number and
            // takes the customer's TrxID submission; staff verify it
            // in the review queue before the payment counts.
            <RocketPaymentPanel
              orderId={placedOrder.id}
              totalPoisha={placedOrder.totalPoisha}
              customerPhone={placedOrder.phone}
            />
          ) : placedOrder.paymentMethod === "cod" ? (
            <p className="mt-4 text-sm leading-6 text-text-muted">
              {interpolate(s.codPayOnDelivery, {
                amount: digits(formatBdt(placedOrder.totalPoisha)),
              })}
            </p>
          ) : placedOrder.paymentInitiation?.status === "initiated" && placedOrder.paymentInitiation.url ? (
            <div className="mt-4">
              <p className="text-sm leading-6 text-text-muted">
                {s.onlinePaymentReady}
              </p>
              <a
                href={placedOrder.paymentInitiation.url}
                className="brand-gradient mt-3 flex h-12 items-center justify-center rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
              >
                {s.payOnlineNow}
              </a>
            </div>
          ) : placedOrder.paymentInitiation?.status === "not_configured" ? (
            // The picked method has NO working initiation path (an
            // adapter-less method submitted from a stale page or a
            // direct API call, a disabled method, or a mode flipped
            // ahead of its adapter). Say so plainly in the visitor's
            // language (doc 30) — never a raw "not_configured" — and
            // be honest the order stands.
            <p role="status" className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
              {isBn ? PAYMENT_NOT_LIVE_MESSAGE_BN : PAYMENT_NOT_LIVE_MESSAGE_EN}
            </p>
          ) : placedOrder.paymentInitiation ? (
            <p role="status" className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
              {s.onlinePaymentUnavailable}
            </p>
          ) : (
            <p className="mt-4 text-sm leading-6 text-text-muted">
              {s.onlinePaymentFallback}
            </p>
          )}
          {placedOrder.advance?.linkUrl ? (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/60 px-4 py-4 text-left">
              <p className="text-sm font-bold text-text-main">
                {interpolate(s.advanceRequiredTitle, {
                  amount: digits(formatBdt(placedOrder.advance.requiredPoisha)),
                })}
              </p>
              <p className="mt-1 text-sm leading-6 text-text-muted">
                {interpolate(s.advanceLinkNote, {
                  amount: digits(formatBdt(placedOrder.advance.requiredPoisha)),
                })}
              </p>
              <a
                href={placedOrder.advance.linkUrl}
                className="brand-gradient mt-3 flex h-12 items-center justify-center rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
              >
                {s.payAdvanceNow}
              </a>
              <div className="mt-2.5 flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate rounded-lg bg-card px-3 py-2 text-xs text-text-muted" title={placedOrder.advance.linkUrl}>
                  {placedOrder.advance.linkUrl}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(placedOrder.advance?.linkUrl ?? "")
                      .then(() => setLinkCopied(true))
                      .catch(() => setLinkCopied(false));
                  }}
                  className="inline-flex h-11 shrink-0 items-center rounded-lg border border-border bg-card px-3 text-sm font-medium text-text-main transition hover:bg-surface-2"
                >
                  {linkCopied ? s.copied : s.copyLink}
                </button>
              </div>
            </div>
          ) : placedOrder.advanceRequired && !placedOrder.emi ? (
            <p role="status" className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
              {interpolate(s.advanceRequiredNoLink, {
                amountPart: placedOrder.advance
                  ? ` (${digits(formatBdt(placedOrder.advance.requiredPoisha))})`
                  : "",
              })}
            </p>
          ) : null}
          {placedOrder.requiresOtp ? (
            <OrderOtpPanel
              orderId={placedOrder.id}
              phone={placedOrder.phone}
              smsState={placedOrder.otpSms}
            />
          ) : null}
          {/* A/B conversion ping (ADV-18B): the server derives the
              visitor's variant from its cookie and verifies the
              order — this only reports that the order happened. */}
          <ExperimentConversionPing orderId={placedOrder.id} />
          {placedOrder.couponStatus === "applied" ? (
            <p className="mt-3 text-sm font-medium text-emerald-700">{s.couponApplied}</p>
          ) : null}
          {placedOrder.giftCard?.status === "applied" ? (
            <p className="mt-3 text-sm font-medium text-emerald-700">
              {interpolate(s.giftCardApplied, {
                last4: placedOrder.giftCard.codeLast4,
                applied: digits(formatBdt(placedOrder.giftCard.appliedPoisha)),
                remaining: digits(formatBdt(placedOrder.giftCard.remainingPoisha)),
              })}
            </p>
          ) : placedOrder.giftCard?.status === "rejected" ? (
            <p role="status" className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
              {interpolate(s.giftCardRejected, {
                reason: isBn ? placedOrder.giftCard.reasonBn : placedOrder.giftCard.reasonEn,
              })}
            </p>
          ) : null}
          {placedOrder.membershipTier &&
          (placedOrder.membershipTier.discountPoisha > 0 ||
            placedOrder.membershipTier.freeShippingApplied) ? (
            <p className="mt-3 text-sm font-medium text-emerald-700">
              {s.membershipApplied}
              {placedOrder.membershipTier.discountPoisha > 0
                ? ` — ${interpolate(s.membershipDiscountPart, { amount: digits(formatBdt(placedOrder.membershipTier.discountPoisha)) })}`
                : ""}
              {placedOrder.membershipTier.freeShippingApplied ? ` — ${s.membershipFreeShippingPart}` : ""}
              {isBn ? "।" : "."}
            </p>
          ) : null}
          {placedOrder.loyalty && placedOrder.loyalty.redeemedPoints > 0 ? (
            <p className="mt-3 text-sm font-medium text-emerald-700">
              {placedOrder.loyalty.redeemedPoints < placedOrder.loyalty.requestedPoints
                ? interpolate(s.loyaltyCappedApplied, {
                    requested: digits(String(placedOrder.loyalty.requestedPoints)),
                    points: digits(String(placedOrder.loyalty.redeemedPoints)),
                    amount: digits(formatBdt(placedOrder.loyalty.redeemPoisha)),
                  })
                : interpolate(s.loyaltyApplied, {
                    points: digits(String(placedOrder.loyalty.redeemedPoints)),
                    amount: digits(formatBdt(placedOrder.loyalty.redeemPoisha)),
                  })}
            </p>
          ) : placedOrder.loyalty ? (
            <p role="status" className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
              {interpolate(s.loyaltyRefused, {
                reason: loyaltyReasonText(placedOrder.loyalty.reason),
              })}
            </p>
          ) : null}
          {placedOrder.storeCredit && placedOrder.storeCredit.appliedPoisha > 0 ? (
            <p className="mt-3 text-sm font-medium text-emerald-700">
              {interpolate(s.storeCreditApplied, {
                amount: digits(formatBdt(placedOrder.storeCredit.appliedPoisha)),
                balance: digits(formatBdt(placedOrder.storeCredit.balanceAfterPoisha ?? 0)),
              })}
            </p>
          ) : placedOrder.storeCredit ? (
            <p role="status" className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
              {s.storeCreditRefused}
            </p>
          ) : null}
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Link
              href="/track"
              className="brand-gradient flex h-12 items-center rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
            >
              {t.trackOrder}
            </Link>
            <Link
              href="/shop"
              className="flex h-12 items-center rounded-xl border border-border bg-card px-5 text-sm font-semibold text-text-main transition hover:bg-surface-2"
            >
              {s.goToShop}
            </Link>
          </div>
        </section>
      </main>
    );
  }

  if (!cart || items.length === 0) {
    return (
      <main className="mx-auto w-full max-w-[760px] px-4 pb-32 pt-6 sm:px-6 lg:pb-16 lg:pt-10">
        <h1 className="font-display text-h1">{s.pageTitle}</h1>
        <section className="mt-6 rounded-[28px] border border-border bg-card px-5 py-12 text-center shadow-card sm:px-8" aria-label={s.emptyCartAria}>
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-[20px] bg-secondary text-primary">
            <Icon name="cart" size={28} />
          </span>
          <p className="mt-4 text-base font-semibold text-text-main">{s.emptyCartTitle}</p>
          <p className="mx-auto mt-1 max-w-sm text-sm leading-6 text-text-muted">
            {s.emptyCartBody}
          </p>
          <Link
            href="/shop"
            className="brand-gradient mt-5 inline-flex h-12 items-center rounded-xl px-6 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
          >
            {s.goToShop}
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className="relative mx-auto w-full max-w-[720px] px-4 pb-36 pt-5 sm:px-6 lg:max-w-[1180px] lg:pb-16 lg:pt-8">
      <header className="relative overflow-hidden rounded-[28px] border border-border bg-card px-5 pb-6 pt-7 shadow-card sm:px-7">
        <div aria-hidden="true" className="brand-gradient absolute inset-x-0 top-0 h-1.5" />
        <div aria-hidden="true" className="pointer-events-none absolute -right-20 -top-28 h-64 w-64 rounded-full bg-secondary/60 blur-3xl" />
        <div className="relative">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-3 py-1.5 text-xs font-bold text-primary">
            <Icon name="shield" size={14} />
            {s.heroBadge}
          </span>
          <h1 className="font-display mt-3.5 text-h1">{s.pageTitle}</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-text-muted sm:text-[15px]">
            {singleAddress ? s.checkoutIntroSingle : s.checkoutIntro}
          </p>
          <ul className="mt-4 flex flex-wrap gap-2 text-xs font-semibold text-text-main">
            <li className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5">
              <Icon name="sparkles" size={13} className="text-primary" />
              {s.heroOnePage}
            </li>
            <li className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5">
              <Icon name="banknote" size={13} className="text-primary" />
              {s.heroCod}
            </li>
          </ul>
        </div>
      </header>

      {/* Progress header (OD3): the four steps of the single-page
          form below, as a slim visual rhythm — not links or pages.
          The step numerals render as Latin digits and pass through
          the same `digits()` converter as the rest of this page, so
          they follow the visitor's numerals preference (doc 30)
          instead of being pinned to Bengali digits. */}
      <nav aria-label={s.stepsAria} className="mt-4 sm:mt-5">
        <ol className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {(
            [
              { n: "1", label: s.stepInfo, icon: "user" },
              { n: "2", label: s.stepAddress, icon: "home" },
              { n: "3", label: s.stepDelivery, icon: "truck" },
              { n: "4", label: s.stepPayment, icon: "credit-card" },
            ] as const
          ).map((step) => (
            <li key={step.n} className="flex items-center gap-2.5 rounded-2xl border border-border bg-card px-3 py-2.5 shadow-sm">
              <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary text-xs font-bold text-white shadow-sm">
                {digits(step.n)}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-text-main">
                <Icon name={step.icon} size={15} className="shrink-0 text-primary" />
                <span className="truncate">{step.label}</span>
              </span>
            </li>
          ))}
        </ol>
      </nav>

      {/* Summary rail (OD3): on mobile the summary keeps its place
          above the form; on desktop it becomes the sticky right rail.
          The figures are the page's existing preview computation. */}
      <div className="mt-5 grid items-start gap-5 sm:mt-6 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_380px] xl:gap-8">
      <section className={`${SUMMARY_PANEL_CLASS} lg:sticky lg:top-6 lg:col-start-2 lg:row-start-1`} aria-label={s.yourCart}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2.5 text-base font-bold text-text-main">
            <span aria-hidden="true" className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-white shadow-sm">
              <Icon name="cart" size={17} />
            </span>
            {s.yourCart}
          </h2>
          <span className="shrink-0 rounded-full bg-secondary px-2.5 py-1 text-xs font-bold text-primary">
            {interpolate(s.stickyItemsCount, { count: totalQuantity })}
          </span>
        </div>
        <ul className="mt-4 max-h-60 divide-y divide-border overflow-y-auto pr-1 lg:max-h-none lg:overflow-visible lg:pr-0">
          {items.map((item) => (
            <li key={item.variantId} className="flex items-baseline justify-between gap-3 py-3 text-sm">
              <span className="min-w-0 leading-5">
                {cartItemDisplayName(item, locale)} <span className="text-text-muted">({item.sku})</span>
                <span className="ml-1 inline-flex translate-y-[-1px] rounded-full bg-surface-2 px-1.5 py-0.5 text-xs font-semibold text-text-muted">× {item.quantity}</span>
              </span>
              <span className="shrink-0 font-semibold tabular-nums">{digits(formatBdt(item.unitPricePoisha * item.quantity))}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-4 space-y-2 rounded-2xl bg-surface-2/70 px-4 py-3.5 text-sm">
          <div className="flex justify-between">
            <dt className="text-text-muted">{t.subtotal}</dt>
            <dd className="tabular-nums">{digits(formatBdt(pricing.subtotalPoisha))}</dd>
          </div>
          {pricing.loyaltyDiscountPoisha > 0 && (
            <div className="flex justify-between font-medium text-emerald-700 dark:text-emerald-300">
              <dt>
                {interpolate(s.loyaltyDiscountLine, {
                  points: digits(String(loyaltySelection.requestedPoints)),
                })}
              </dt>
              <dd className="tabular-nums">-{digits(formatBdt(pricing.loyaltyDiscountPoisha))}</dd>
            </div>
          )}
          {pricing.storeCreditAppliedPoisha > 0 && (
            <div className="flex justify-between font-medium text-emerald-700 dark:text-emerald-300">
              <dt>{s.storeCreditLine}</dt>
              <dd className="tabular-nums">-{digits(formatBdt(pricing.storeCreditAppliedPoisha))}</dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt className="text-text-muted">
              {t.deliveryCharge}{" "}
              {!liveShippingQuote && (
                <span className="text-text-subtle">{s.estimatedSuffix}</span>
              )}
            </dt>
            <dd className="tabular-nums">{digits(formatBdt(pricing.shippingPoisha))}</dd>
          </div>
          {liveShippingQuote?.perVendorApplied && liveShippingQuote.parcels.length > 1 && (
            <div className="space-y-1 pl-3 text-[13px]">
              <p className="text-text-subtle">{s.shippingBreakdownTitle}</p>
              {liveShippingQuote.parcels.map((parcel) => (
                <div
                  key={parcel.vendorId ?? "__house__"}
                  className="flex justify-between gap-3"
                >
                  <dt className="min-w-0 truncate text-text-muted">
                    {parcel.isHouse
                      ? s.shippingHouseParcel
                      : interpolate(s.shippingSellerParcel, {
                          name: parcel.vendorName ?? "",
                        })}
                  </dt>
                  <dd className="shrink-0 tabular-nums">
                    {parcel.freeShippingApplied && parcel.shippingPoisha === 0
                      ? s.shippingParcelFree
                      : digits(formatBdt(parcel.shippingPoisha))}
                  </dd>
                </div>
              ))}
            </div>
          )}
          {pricing.rentalDepositPoisha > 0 && (
            <div className="flex justify-between">
              <dt className="text-text-muted">{s.rentalDepositLine}</dt>
              <dd className="tabular-nums">{digits(formatBdt(pricing.rentalDepositPoisha))}</dd>
            </div>
          )}
          <div className="flex justify-between border-t border-border pt-2.5 text-lg font-bold text-text-main">
            <dt>{s.grandTotal}</dt>
            <dd className="tabular-nums">{digits(formatBdt(pricing.grandTotalPoisha))}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs leading-5 text-text-subtle">
          {s.shippingNote}
        </p>
        <p className="mt-3 flex items-start gap-2 rounded-xl bg-secondary px-3.5 py-3 text-[13px] leading-5 text-text-main">
          <Icon name="shield" size={16} className="mt-0.5 shrink-0 text-primary" />
          <span>{s.summarySecureNote}</span>
        </p>
        {/* EMI note (ADV-18B legacy display-only; renders nothing
            when real EMI is offered — the payment-step panel owns
            that surface, W2). Never changes totals. */}
        <EmiCheckoutNote subtotalPoisha={pricing.subtotalPoisha} />
        {stockProblems.length > 0 && (
          <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-600">
            {interpolate(s.stockProblem, {
              items: stockProblems
                .map((p) =>
                  interpolate(s.stockProblemItem, {
                    name: p.name,
                    requested: p.requested,
                    available: p.available,
                  }),
                )
                .join(", "),
            })}
          </p>
        )}
      </section>

      <form ref={formRef} id="checkout-form" onSubmit={onSubmit} onChange={(e) => { scheduleCapture(); trackPaymentMethod(e); }} className="grid gap-4 sm:gap-5 lg:col-start-1 lg:row-start-1">
        {/* Step ১ — তথ্য */}
        <section aria-label={s.step1Aria} className={`${SECTION_CARD_CLASS} scroll-mt-24`}>
          <h2 className="flex items-center gap-3 text-lg font-bold text-text-main">
            <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary text-sm font-bold text-white shadow-md">{digits("1")}</span>
            {s.step1Title}
          </h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
        {infoFieldDefs.map((def) => renderInfoField(def))}
          </div>
        </section>
        {/* Step ২ — ঠিকানা */}
        <section aria-label={s.step2Aria} className={`${SECTION_CARD_CLASS} scroll-mt-24`}>
          <h2 className="flex items-center gap-3 text-lg font-bold text-text-main">
            <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary text-sm font-bold text-white shadow-md">{digits("2")}</span>
            {t.address}
          </h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
        {geoTree && !singleAddress ? (
          <label className="block sm:col-span-2">
            <span className="mb-1.5 block text-sm font-medium text-text-main">
              {s.pasteAddressLabel}
            </span>
            <input
              value={pasteText}
              onChange={(e) => onPasteChange(e.target.value)}
              placeholder={s.pasteAddressPlaceholder}
              className={INPUT_CLASS}
            />
          </label>
        ) : null}
        {suggestion ? (
          <div
            role="status"
            className="flex flex-wrap items-center gap-2 rounded-2xl bg-secondary px-4 py-3 text-sm text-text-main sm:col-span-2"
          >
            <span>
              {interpolate(s.suggestionPrompt, { label: suggestionLabel })}
            </span>
            <button
              type="button"
              onClick={applySuggestion}
              className="inline-flex h-11 items-center rounded-lg bg-primary px-3 text-sm font-semibold text-white transition hover:bg-primary/90"
            >
              {s.yesUseIt}
            </button>
            <button
              type="button"
              onClick={() => setSuggestion(null)}
              className="inline-flex h-11 items-center rounded-lg border border-border bg-card px-3 text-sm font-medium text-text-main transition hover:bg-surface-2"
            >
              {t.no}
            </button>
          </div>
        ) : null}
        {renderAddressFields()}
          </div>
        </section>
        {/* Step ৩ — ডেলিভারি */}
        <section aria-label={s.step3Aria} className={`${SECTION_CARD_CLASS} scroll-mt-24`}>
          <h2 className="flex items-center gap-3 text-lg font-bold text-text-main">
            <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary text-sm font-bold text-white shadow-md">{digits("3")}</span>
            {s.stepDelivery}
          </h2>
          <div className="mt-5 grid gap-4">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-text-main">{s.deliveryMethodLabel}</span>
          <select
            name="shippingMethod"
            value={submittedZone}
            onChange={(e) => setDeliveryType(e.target.value === "pickup" ? "pickup" : "delivery")}
            className={INPUT_CLASS}
          >
            <option value={districtZone}>
              {s.homeDelivery}
              {district
                ? ` — ${districtZone === "inside_dhaka" ? s.insideDhaka : s.outsideDhaka} ${s.zoneAutoSuffix}`
                : ""}
            </option>
            <option value="pickup">{s.pickupOption}</option>
          </select>
        </label>
        {/* Pickup point picker (ADV-19): only for pickup orders and
            only when the merchant has configured points. The choice is
            a display/note preference — pickup costs the same either
            way; the server records the point in the order note. */}
        {deliveryType === "pickup" && pickupPoints.length > 0 && (
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-sm font-medium text-text-main">{s.pickupPointQuestion}</legend>
            <div className="grid gap-2">
              {pickupPoints.map((p) => (
                <label key={p.id} className={SLOT_CARD_CLASS}>
                  <input
                    type="radio"
                    checked={pickupPointId === p.id}
                    onChange={() => setPickupPointId(p.id)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-text-main">{p.name}</span>
                    <span className="block text-xs text-text-muted">{p.address}</span>
                    {p.hours ? <span className="block text-xs text-text-muted">{interpolate(s.openHoursPrefix, { hours: p.hours })}</span> : null}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {deliveryType === "pickup" && pickupPoints.length === 0 && (
          <p className="rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
            {s.pickupNoPoints}
          </p>
        )}
        {/* Restaurant fulfilment (ADV-23, wave 56): rendered ONLY when
            the restaurant module is enabled for this install (the
            public config fetch above). The choice rides the create
            payload as `restaurant` and is re-validated server-side
            against restaurant.config — this picker is a convenience,
            never the authority. A dine-in choice without a table is
            refused by the server with a bilingual message. */}
        {restaurantConfig?.enabled && (restaurantConfig.dineInEnabled || restaurantConfig.takeawayEnabled) && (
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-sm font-medium text-text-main">{s.fulfilmentQuestion}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {restaurantConfig.dineInEnabled && (
                <label className={SLOT_CARD_CLASS}>
                  <input
                    type="radio"
                    checked={fulfilmentType === "DINE_IN"}
                    onChange={() => setFulfilmentType("DINE_IN")}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-text-main">{s.dineIn}</span>
                    <span className="block text-xs text-text-muted">{s.dineInDesc}</span>
                  </span>
                </label>
              )}
              {restaurantConfig.takeawayEnabled && (
                <label className={SLOT_CARD_CLASS}>
                  <input
                    type="radio"
                    checked={fulfilmentType === "TAKEAWAY"}
                    onChange={() => setFulfilmentType("TAKEAWAY")}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-text-main">{s.takeaway}</span>
                    <span className="block text-xs text-text-muted">{s.takeawayDesc}</span>
                  </span>
                </label>
              )}
            </div>
            {fulfilmentType === "DINE_IN" && restaurantConfig.tables.length > 0 && (
              <label className="mt-3 block">
                <span className="mb-1.5 block text-sm font-medium text-text-main">{s.tableSelectLabel}</span>
                <select
                  value={tableLabel}
                  onChange={(e) => setTableLabel(e.target.value)}
                  className={INPUT_CLASS}
                >
                  <option value="">{s.chooseTable}</option>
                  {restaurantConfig.tables.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </fieldset>
        )}
        {/* Service booking (ADV-23 vertical 2, wave 56): rendered
            ONLY when the services module is enabled AND the cart
            holds a bookable variant (the public config fetch above).
            Date + slot come from the availability API; the choice
            rides the create payload as `booking` and is re-validated
            server-side — this picker is a convenience, never the
            authority. */}
        {servicesConfig?.enabled && serviceLine && (
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-sm font-medium text-text-main">{s.bookingLegend}</legend>
            {serviceQty !== 1 ? (
              <p className="rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
                {s.bookingQtyNote}
              </p>
            ) : (
              <>
                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium text-text-main">{s.bookingDateLabel}</span>
                  <input
                    type="date"
                    value={bookingDate}
                    min={todayDhakaYmd()}
                    max={shiftYmd(todayDhakaYmd(), servicesConfig.advanceDays)}
                    onChange={(e) => setBookingDate(e.target.value)}
                    className={INPUT_CLASS}
                  />
                </label>
                {bookingDayReason ? (
                  <p className="mt-3 rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
                    {bookingDayReason === "CLOSED_WEEKDAY"
                      ? s.bookingClosed
                      : bookingDayReason === "PAST_DATE"
                        ? s.bookingPast
                        : bookingDayReason === "BEYOND_ADVANCE_WINDOW"
                          ? interpolate(s.bookingBeyond, { days: servicesConfig.advanceDays })
                          : s.bookingUnavailable}
                  </p>
                ) : (
                  <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {bookingSlots.map((slot) => (
                      <button
                        key={slot.start}
                        type="button"
                        disabled={!slot.available}
                        onClick={() => setBookingSlotStart(slot.start)}
                        className={`min-h-[44px] rounded-lg border px-2 py-2 text-sm font-semibold transition ${
                          bookingSlotStart === slot.start
                            ? "border-primary bg-primary text-white"
                            : slot.available
                              ? "border-border bg-card text-text-main hover:bg-surface-2"
                              : "cursor-not-allowed border-border bg-surface-2 text-text-subtle opacity-60"
                        }`}
                      >
                        {slot.start}
                        <span className="block text-[11px] font-medium">
                          {!slot.available
                            ? slot.past
                              ? s.slotPast
                              : s.slotFull
                            : `${slot.start} – ${slot.end}`}
                        </span>
                      </button>
                    ))}
                    {bookingSlots.length === 0 && (
                      <p className="col-span-full text-sm text-text-muted">{s.slotsLoading}</p>
                    )}
                  </div>
                )}
              </>
            )}
          </fieldset>
        )}
        {/* Rental (ADV-23 vertical 3, wave 56): rendered ONLY when
            the rental module is enabled AND the cart holds a
            rentable variant (the public config fetch above).
            Start/end dates are checked against the availability
            API; the choice rides the create payload as `rental`
            and is re-validated server-side — this picker is a
            convenience, never the authority. The deposit preview
            (when configured) names the exact line the order total
            will carry. */}
        {rentalConfig?.enabled && rentalLine && (
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-sm font-medium text-text-main">{s.rentalLegend}</legend>
            {rentalQty !== 1 ? (
              <p className="rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
                {s.rentalQtyNote}
              </p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 block text-sm font-medium text-text-main">{s.startDate}</span>
                    <input
                      type="date"
                      value={rentalStart}
                      min={todayDhakaYmd()}
                      max={shiftYmd(todayDhakaYmd(), rentalConfig.maxRentalDays)}
                      onChange={(e) => {
                        setRentalStart(e.target.value);
                        if (rentalEnd && e.target.value && rentalEnd < e.target.value) {
                          setRentalEnd(e.target.value);
                        }
                      }}
                      className={INPUT_CLASS}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-sm font-medium text-text-main">{s.returnDate}</span>
                    <input
                      type="date"
                      value={rentalEnd}
                      min={rentalStart || todayDhakaYmd()}
                      max={
                        rentalStart
                          ? shiftYmd(rentalStart, rentalConfig.maxRentalDays - 1)
                          : shiftYmd(todayDhakaYmd(), rentalConfig.maxRentalDays)
                      }
                      onChange={(e) => setRentalEnd(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </label>
                </div>
                {rentalStart && rentalEnd && rentalEnd >= rentalStart ? (
                  <p className="mt-3 rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
                    {rentalAvailability === null
                      ? s.availabilityChecking
                      : rentalAvailability.reason === "TOO_LONG"
                        ? interpolate(s.rentalTooLong, { days: rentalConfig.maxRentalDays })
                        : rentalAvailability.reason
                          ? s.rentalUnavailableDate
                          : rentalAvailability.availableUnits > 0
                            ? interpolate(s.rentalAvailableUnits, { count: rentalAvailability.availableUnits })
                            : s.rentalAllBooked}
                    {rentalDepositPreview > 0 && (
                      <>
                        {" "}
                        {interpolate(s.rentalDepositNote, {
                          amount: digits(formatBdt(rentalDepositPreview)),
                        })}
                      </>
                    )}
                  </p>
                ) : (
                  <p className="mt-3 rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
                    {interpolate(s.rentalPickDates, { days: rentalConfig.maxRentalDays })}
                  </p>
                )}
              </>
            )}
          </fieldset>
        )}
        {/* Print-on-demand (ADV-23 vertical 5, wave 56): rendered
            ONLY when the POD module is enabled AND the cart holds
            a printable variant (the public config fetch above).
            The customer types the exact text to print (character
            counter against the merchant's cap) and optionally
            picks a palette colour; the choice rides the create
            payload as `pod` and is re-validated + frozen
            server-side — this section is a convenience, never the
            authority. No image upload is offered: artwork upload
            is storage-gated and does not exist in v1. */}
        {podConfig?.enabled && podLine && (
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-sm font-medium text-text-main">{s.podLegend}</legend>
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-text-main">
                {interpolate(s.printTextLabel, { name: podLine.name })}
              </span>
              <input
                type="text"
                value={podText}
                maxLength={Math.max(podConfig.textMaxChars * 2, podConfig.textMaxChars)}
                onChange={(e) => setPodText(e.target.value)}
                placeholder={s.printTextPlaceholder}
                className={INPUT_CLASS}
              />
              <span
                className={`mt-1 block text-xs ${
                  [...podText.trim()].length > podConfig.textMaxChars
                    ? "font-semibold text-rose-600"
                    : "text-text-muted"
                }`}
              >
                {interpolate(s.printCharCount, {
                  count: [...podText.trim()].length,
                  max: podConfig.textMaxChars,
                })}
              </span>
            </label>
            {podConfig.colors.length > 0 && (
              <div className="mt-3">
                <span className="mb-1.5 block text-sm font-medium text-text-main">{s.printColorLabel}</span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setPodColor("")}
                    className={`min-h-[44px] rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                      podColor === ""
                        ? "border-primary bg-secondary text-primary"
                        : "border-border bg-card text-text-main hover:bg-surface-2"
                    }`}
                  >
                    {s.storeDefault}
                  </button>
                  {podConfig.colors.map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => setPodColor(color)}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                        podColor === color
                          ? "border-primary bg-secondary text-primary"
                          : "border-border bg-card text-text-main hover:bg-surface-2"
                      }`}
                    >
                      {/^#[0-9a-fA-F]{6}$/.test(color) && (
                        <span
                          aria-hidden="true"
                          className="h-3 w-3 rounded-full border border-border"
                          style={{ backgroundColor: color }}
                        />
                      )}
                      {color}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {podConfig.printFeePoisha > 0 && (
              <p className="mt-3 rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
                {interpolate(s.printFeePerItem, {
                  fee: digits(formatBdt(podConfig.printFeePoisha)),
                })}
                {podFeePreview > 0 && (
                  <>
                    {" "}
                    {interpolate(s.printFeeTotalPart, {
                      total: digits(formatBdt(podFeePreview)),
                    })}
                  </>
                )}
              </p>
            )}
          </fieldset>
        )}
        {/* Delivery slot + gift (doc 17 batch O9-2): shown only when
            the shop has slots configured/fetched. Neither choice
            changes the price — there is no slot fee and no gift fee. */}
        {slots.length > 0 && (
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-sm font-medium text-text-main">{s.slotLegend}</legend>
            {/* Slot radio cards (OD3): the radios stay UNNAMED and
                state-bound exactly like the select they replace —
                deliverySlotId still reaches the payload from state,
                never from FormData. */}
            <div className="grid gap-2 sm:grid-cols-2">
              <label className={SLOT_CARD_CLASS}>
                <input
                  type="radio"
                  checked={deliverySlotId === ""}
                  onChange={() => setDeliverySlotId("")}
                  className="h-4 w-4 shrink-0 accent-brand-600"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-text-main">{s.anyTime}</span>
                </span>
              </label>
              {slots.map((s) => (
                <label key={s.id} className={SLOT_CARD_CLASS}>
                  <input
                    type="radio"
                    checked={deliverySlotId === s.id}
                    onChange={() => setDeliverySlotId(s.id)}
                    className="h-4 w-4 shrink-0 accent-brand-600"
                  />
                  <span className="min-w-0">
                    {/* Active locale only (doc 30): the card used to
                        stack labelBn over labelEn in both modes.
                        Fallback keeps a merchant slot with one empty
                        label readable; the slot id (the persisted
                        value) is untouched. */}
                    <span className="block text-sm font-semibold text-text-main">
                      {locale === "bn" ? s.labelBn || s.labelEn : s.labelEn || s.labelBn}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="rounded-2xl border border-border bg-surface-2/60 px-4 py-3.5">
          <label className="flex min-h-[28px] cursor-pointer items-center gap-2.5 text-sm font-medium text-text-main">
            <input
              type="checkbox"
              checked={gift}
              onChange={(e) => setGift(e.target.checked)}
              className="h-4 w-4 shrink-0 accent-brand-600"
            />
            {s.giftToggle}
          </label>
          {gift && (
            <input
              value={giftMessage}
              onChange={(e) => setGiftMessage(e.target.value)}
              maxLength={500}
              placeholder={s.giftMessagePlaceholder}
              aria-label={s.giftMessageAria}
              className={`${INPUT_CLASS} mt-2`}
            />
          )}
        </div>
          </div>
        </section>
        {/* Step ৪ — পেমেন্ট */}
        <section aria-label={s.step4Aria} className={`${SECTION_CARD_CLASS} scroll-mt-24`}>
          <h2 className="flex items-center gap-3 text-lg font-bold text-text-main">
            <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary text-sm font-bold text-white shadow-md">{digits("4")}</span>
            {s.stepPayment}
          </h2>
          <div className="mt-5 grid gap-4">
        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-2 text-sm font-semibold text-text-main">{s.paymentMethodLegend}</legend>
          <div className="grid grid-cols-1 gap-2 min-[430px]:grid-cols-2 xl:grid-cols-3">
            <label className={PAYMENT_TILE_CLASS}>
              <input type="radio" name="paymentMethod" value="cod" defaultChecked className="h-4 w-4 shrink-0 accent-brand-600" />
              <CodMark locale={locale} />
            </label>
            {/* Gateway tiles come from GET /api/v1/public/payment-methods
                (enabled in Settings + a working initiation path for the
                configured mode, per src/checkout/payment-methods).
                Adapter-less methods are never returned, so they can
                never be picked here. */}
            {gatewayMethods.map((m) => (
              <label key={m.method} className={PAYMENT_TILE_CLASS}>
                <input type="radio" name="paymentMethod" value={m.method} className="h-4 w-4 shrink-0 accent-brand-600" />
                {m.method === "bkash" ? (
                  <BkashMark />
                ) : m.method === "nagad" ? (
                  <NagadMark />
                ) : m.method === "rocket" ? (
                  <span className="flex items-center gap-2">
                    <RocketMark />
                    <span className="text-xs font-medium text-text-muted">{s.manualVerification}</span>
                  </span>
                ) : m.method === "upay" ? (
                  <UpayMark />
                ) : m.method === "sslcommerz" ? (
                  <SslCommerzMark />
                ) : (
                  <span className="text-sm font-semibold text-text-main">{m.label}</span>
                )}
              </label>
            ))}
          </div>
          <p className="mt-2.5 text-sm leading-6 text-text-muted">
            {gatewayMethods.length > 0 ? s.paymentNoteWithGateways : s.paymentNoteCodOnly}
          </p>
        </fieldset>
        {/* Real EMI (W2): renders only when EMI is offered AND
            SSLCommerz is an available method; principal is the
            amount due via the gateway (grand-total preview after
            loyalty/store-credit). Selection submits as
            `emi: { bankId, months }` (see onSubmit). */}
        <EmiCheckoutPanel
          principalPoisha={pricing.grandTotalPoisha}
          sslAvailable={gatewayMethods.some((m) => m.method === "sslcommerz")}
          paymentMethod={paymentMethod}
          onSelectSsl={selectSslCommerz}
          onSelectionChange={handleEmiSelection}
        />
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-text-main">{s.couponLabel}</span>
          <input
            name="couponCode"
            autoComplete="off"
            className={INPUT_CLASS}
            defaultValue={cart.couponCode ?? ""}
          />
        </label>
        {giftCardsEnabled ? (
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{s.giftCardLabel}</span>
            <input
              name="giftCardCode"
              autoComplete="off"
              placeholder="GC-XXXX-XXXX-XXXX"
              className={INPUT_CLASS}
            />
            <span className="mt-1.5 block text-xs leading-5 text-text-muted">
              {s.giftCardNote}
            </span>
          </label>
        ) : null}
        {loyaltyEnabled ? (
          <>
            <LoyaltyPointsPanel
              inputClass={INPUT_CLASS}
              items={items.map((i) => ({ variantId: i.variantId, quantity: i.quantity }))}
              phone={phoneMirror}
              couponCode={couponMirror}
              district={singleAddress ? "" : district}
              shippingMethod={submittedZone}
              onSelectionChange={handleLoyaltySelection}
            />
            <ReferralCodeField inputClass={INPUT_CLASS} onCodeChange={handleReferralChoice} />
          </>
        ) : null}
        <StoreCreditPanel
          phone={phoneMirror}
          duePoisha={pricing.grandTotalPoisha + pricing.storeCreditAppliedPoisha}
          onSelectionChange={handleStoreCreditSelection}
        />
        {rxRequired ? (
          <fieldset className="rounded-2xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-400/30 dark:bg-amber-500/10">
            <legend className="px-1 text-sm font-semibold text-text-main">
              {s.rxLegend}
            </legend>
            <p className="text-sm leading-6 text-text-muted">
              {s.rxIntro}
            </p>
            <label className="mt-3 block">
              <span className="mb-1.5 block text-sm font-medium text-text-main">{s.rxPrescriberName}</span>
              <input name="rxPrescriberName" autoComplete="off" className={INPUT_CLASS} />
            </label>
            <label className="mt-3 block">
              <span className="mb-1.5 block text-sm font-medium text-text-main">{s.rxRegistrationNo}</span>
              <input name="rxRegistrationNo" autoComplete="off" className={INPUT_CLASS} />
            </label>
            <label className="mt-3 block">
              <span className="mb-1.5 block text-sm font-medium text-text-main">
                {s.rxImageLabel}
              </span>
              <input name="rxImageUrl" autoComplete="off" placeholder="https://…" className={INPUT_CLASS} />
            </label>
            <label className="mt-3 flex items-start gap-2.5 text-sm leading-6 text-text-main">
              <input type="checkbox" name="rxAttested" className="mt-1 h-4 w-4 shrink-0" />
              <span>{s.rxAttest}</span>
            </label>
          </fieldset>
        ) : null}
        {ageGate.required ? (
          <fieldset className="rounded-2xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-400/30 dark:bg-amber-500/10">
            <legend className="px-1 text-sm font-semibold text-text-main">
              {s.ageLegend}
            </legend>
            <p className="text-sm leading-6 text-text-muted">
              {interpolate(s.ageIntro, { minAge: ageGate.minAge ?? 18 })}
            </p>
            <label className="mt-3 flex items-start gap-2.5 text-sm leading-6 text-text-main">
              <input type="checkbox" name="ageAttested" className="mt-1 h-4 w-4 shrink-0" />
              <span>{interpolate(s.ageAttest, { minAge: ageGate.minAge ?? 18 })}</span>
            </label>
          </fieldset>
        ) : null}
        {/* Marketing consent (CRM W4): optional opt-in, unchecked by
            default. Ticking grants SMS + WhatsApp offers (source
            "checkout"); leaving it unticked changes nothing and never
            unsets earlier consent. */}
        <label className="flex min-h-11 items-center gap-2.5 text-sm leading-6 text-text-main">
          <input
            type="checkbox"
            name="marketingConsent"
            className="h-5 w-5 shrink-0 accent-brand-600"
          />
          <span>{s.marketingConsentLabel}</span>
        </label>
        <button
          id="checkout-submit"
          type="submit"
          disabled={stockProblems.length > 0 || submitting}
          className={PRIMARY_CTA_CLASS}
        >
          {submitting ? s.submitPlacing : s.submitConfirm}
        </button>
          </div>
        </section>
      </form>
      </div>

      {errors.length > 0 && (
        <ul role="alert" className="mt-4 space-y-1 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-600">
          {errors.map((err) => (
            <li key={err}>{err}</li>
          ))}
        </ul>
      )}

      {/* Sticky order-summary bar — small screens only, REAL cart totals.
          Sits directly above the shell's mobile bottom nav (bottom-16);
          the desktop flow keeps the in-page summary rail + in-form
          submit. The bar's button is a form-associated submit for
          #checkout-form (OD3) — the SAME single submit path as the
          in-form button, with the same disabled conditions. */}
      <div className={STICKY_BAR_CLASS}>
        <div className="mx-auto flex max-w-[720px] items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-text-muted">{interpolate(s.stickyItemsCount, { count: totalQuantity })}</p>
            <p className="text-base font-bold leading-6 text-text-main">
              {s.grandTotal} <span className="tabular-nums">{digits(formatBdt(pricing.grandTotalPoisha))}</span>
            </p>
          </div>
          <button
            type="submit"
            form="checkout-form"
            disabled={stockProblems.length > 0 || submitting}
            className={STICKY_CTA_CLASS}
          >
            {submitting ? s.submitPlacing : s.submitPlaceOrder}
            <Icon name="arrow-right" size={16} strokeWidth={2} />
          </button>
        </div>
      </div>
    </main>
  );
}
