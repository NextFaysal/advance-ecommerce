/**
 * Buy-bar presence — the shared signal that lets other
 * fixed-bottom surfaces stack above the mobile StickyBuyBar
 * instead of covering it (doc 33 responsive wave R1).
 *
 * The StickyBuyBar is the ONLY publisher: it calls
 * setBuyBarVisible() whenever its pure stickyBarState() decision
 * flips, and clears the signal on unmount. Consumers
 * (CompareTray, ConsentBanner) subscribe via useBuyBarVisible()
 * and compose the ABOVE_BUY_BAR_* bottom classes from
 * responsive.ts while the signal is on. The signal is
 * module-local + a window event — the same sync pattern the
 * compare selection uses (CompareTray.tsx) — so no provider or
 * context needs threading through the seven theme compositions,
 * which all mount the bar and the tray side by side.
 *
 * Bottom-bar stack (demo defect fix, 2026-12-28): the cart and
 * checkout pages own lg:hidden sticky bars of their own, and the
 * consent banner (z-50) covered both completely on phones; the
 * landing/funnel sticky bar (md:hidden) had the same exposure.
 * Those bars now publish through setBottomBarStack() with the
 * ABOVE_CART_BAR_* / ABOVE_CHECKOUT_BAR_* / ABOVE_LANDING_BAR_*
 * offset class matching
 * their exact top edge, and setBuyBarVisible() publishes the buy
 * bar the same way — so the banner subscribes to ONE registry
 * (useBottomBarStackClass) whichever page it is on. In practice
 * only one bar is ever mounted at a time (PDP vs cart vs
 * checkout); if several register, the most recent registration
 * wins. CompareTray keeps the buy-bar-only boolean above.
 */
import { useEffect, useState } from "react";
import { ABOVE_BUY_BAR_FLUSH_MOBILE_CLASS } from "./responsive";

const CHANGE_EVENT = "advance-ecommerce:buy-bar-visibility";

let visibleNow = false;

/** Registered sticky bottom bars, key -> offset class that stacks
 *  a fixed-bottom surface flush above that bar (responsive.ts). */
const stackOffsets = new Map<string, string>();

function notify(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}

/**
 * Publish (or clear, with null) a sticky bottom bar's stacking
 * offset. Publishers register while their bar is rendered and
 * clear on unmount / when the bar goes away.
 */
export function setBottomBarStack(key: string, offsetClass: string | null): void {
  if (offsetClass === null) {
    if (!stackOffsets.delete(key)) return;
  } else {
    if (stackOffsets.get(key) === offsetClass) return;
    // Re-insert so the most recent registration wins.
    stackOffsets.delete(key);
    stackOffsets.set(key, offsetClass);
  }
  notify();
}

function currentStackClass(): string {
  let last = "";
  for (const offsetClass of stackOffsets.values()) last = offsetClass;
  return last;
}

/** The offset class stacking above the currently registered
 *  sticky bottom bar, or "" when no bar is registered. */
export function useBottomBarStackClass(): string {
  const [offsetClass, setOffsetClass] = useState<string>(currentStackClass);

  useEffect(() => {
    const sync = () => setOffsetClass(currentStackClass());
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
    };
  }, []);

  return offsetClass;
}

export function setBuyBarVisible(next: boolean): void {
  setBottomBarStack(
    "buy-bar",
    next ? ABOVE_BUY_BAR_FLUSH_MOBILE_CLASS : null,
  );
  if (visibleNow === next) return;
  visibleNow = next;
  notify();
}

export function useBuyBarVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(visibleNow);

  useEffect(() => {
    const sync = () => setVisible(visibleNow);
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
    };
  }, []);

  return visible;
}
