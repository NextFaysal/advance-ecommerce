/**
 * Sticky add-to-cart bar state logic — Part B. Pure: the product page
 * measures its buy-box, feeds scroll metrics in, and renders the mobile
 * sticky bar only when this says visible. Keeping the decision pure means
 * the rule is testable without a browser.
 *
 * Rule: show the bar whenever the buy-box is NOT intersecting the
 * viewport — either still entirely below the fold or scrolled fully
 * above the viewport top — and hide it while any part of the buy-box
 * is on screen (so the bar never doubles the buy-box CTA). Hide it
 * again when the page footer is on screen (so the bar never fights
 * the footer / checkout links), and never show it when every variant
 * is out of stock (a dead button helps no one).
 */

export interface StickyBarMetrics {
  /** Current window scroll offset (px). */
  scrollY: number;
  /** Buy-box top edge, in document coordinates (px). Optional for
   * backwards compatibility: when omitted, only the legacy
   * scrolled-fully-above rule (via buyBoxBottom) applies. */
  buyBoxTop?: number;
  /** Buy-box bottom edge, in document coordinates (px). */
  buyBoxBottom: number;
  /** Footer top edge, in document coordinates (px). null = no footer measured. */
  footerTop: number | null;
  /** Viewport height (px). */
  viewportHeight: number;
  /** At least one active variant has stock. */
  inStock: boolean;
}

export type StickyBarState =
  | { visible: true }
  | { visible: false; reason: "buy_box_visible" | "footer_visible" | "out_of_stock" };

export function stickyBarState(m: StickyBarMetrics): StickyBarState {
  if (!m.inStock) return { visible: false, reason: "out_of_stock" };
  if (m.buyBoxTop !== undefined) {
    // Visible only when the buy-box does not intersect the viewport:
    // entirely below the fold, or entirely above it.
    const belowFold = m.scrollY + m.viewportHeight < m.buyBoxTop;
    const aboveViewport = m.scrollY >= m.buyBoxBottom;
    if (!belowFold && !aboveViewport) {
      return { visible: false, reason: "buy_box_visible" };
    }
  } else if (m.scrollY < m.buyBoxBottom) {
    return { visible: false, reason: "buy_box_visible" };
  }
  if (m.footerTop !== null && m.scrollY + m.viewportHeight >= m.footerTop) {
    return { visible: false, reason: "footer_visible" };
  }
  return { visible: true };
}
