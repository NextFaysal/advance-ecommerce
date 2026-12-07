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
 */
import { useEffect, useState } from "react";

const CHANGE_EVENT = "advance-ecommerce:buy-bar-visibility";

let visibleNow = false;

export function setBuyBarVisible(next: boolean): void {
  if (visibleNow === next) return;
  visibleNow = next;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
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
