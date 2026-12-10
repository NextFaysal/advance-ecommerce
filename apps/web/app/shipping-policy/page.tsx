/**
 * /shipping-policy — Shipping Policy.
 * Renders the merchant-published legal page (Admin → Content →
 * Legal Pages, reserved CmsPage slug) when one is live; otherwise
 * the built-in DRAFT template from src/legal/content.ts with the
 * DRAFT badge. Store identity (name/phone/email/address/trade
 * licence) comes from Settings — see src/legal/.
 */
import type { Metadata } from "next";
import LegalRoute from "@/legal/LegalRoute";
import { legalPageMetadata } from "@/legal/storefront";

export async function generateMetadata(): Promise<Metadata> {
  return legalPageMetadata("shipping");
}

export default function ShippingPolicyPage() {
  return <LegalRoute pageKey="shipping" />;
}
