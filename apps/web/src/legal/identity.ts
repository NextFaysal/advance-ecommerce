/**
 * Store identity for legal + contact surfaces — read live from
 * Settings (general.* identity keys, Admin → Settings) via
 * getSetting. Every field is "" when unset; callers hide unset rows
 * entirely — placeholder identity text is never rendered.
 * Server-only (getSetting reads the DB).
 */
import { getSetting } from "@/lib/settings";

export interface StoreIdentity {
  storeName: string;
  phone: string;
  email: string;
  address: string;
  tradeLicence: string;
  whatsapp: string;
}

async function read(key: string): Promise<string> {
  try {
    return (await getSetting(key))?.trim() ?? "";
  } catch {
    return "";
  }
}

export async function readStoreIdentity(): Promise<StoreIdentity> {
  const [storeName, phone, email, address, tradeLicence, whatsapp] = await Promise.all([
    read("general.store_name"),
    read("general.support_phone"),
    read("general.support_email"),
    read("general.store_address"),
    read("general.trade_licence"),
    read("general.whatsapp_number"),
  ]);
  return { storeName, phone, email, address, tradeLicence, whatsapp };
}

export function hasAnyIdentity(identity: StoreIdentity): boolean {
  return Object.values(identity).some((v) => v.trim() !== "");
}

/** tel: href — keep a leading + and digits only. */
export function telHref(phone: string): string {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, "");
  return `tel:${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

/**
 * wa.me href — international digits only. A Bangladeshi local number
 * (01XXXXXXXXX) becomes 8801XXXXXXXXX; an already-international
 * number is used as-is.
 */
export function whatsappHref(number: string): string {
  let digits = number.replace(/\D/g, "");
  if (/^01\d{9}$/.test(digits)) digits = `880${digits.slice(1)}`;
  return `https://wa.me/${digits}`;
}
