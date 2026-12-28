"use client";

/**
 * Account profile edit (CRM W2): name/email via PATCH
 * /api/v1/public/account/me, and phone change / social-placeholder
 * phone attach via the OTP-proved ./me/phone/request + verify flow
 * (code goes to the NEW number). Copy is local bn/en so this section
 * stays self-contained next to the preferences surfaces.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";

const STRINGS = {
  bn: {
    editProfile: "প্রোফাইল সম্পাদনা",
    name: "নাম",
    email: "ইমেইল",
    save: "সংরক্ষণ করুন",
    saving: "সংরক্ষণ হচ্ছে…",
    saved: "প্রোফাইল সংরক্ষিত হয়েছে।",
    saveFailed: "সংরক্ষণ হয়নি। আবার চেষ্টা করুন।",
    changePhone: "মোবাইল নম্বর বদলান",
    attachPhone: "মোবাইল নম্বর যোগ করুন",
    attachNote: "আপনার অ্যাকাউন্টে এখনো মোবাইল নম্বর যোগ হয়নি। নম্বর যোগ করলে OTP দিয়ে লগইন ও অর্ডার ট্র্যাকিং সহজ হবে।",
    newPhone: "নতুন মোবাইল নম্বর",
    sendCode: "কোড পাঠান",
    sending: "পাঠানো হচ্ছে…",
    codeSent: "নতুন নম্বরে কোড পাঠানো হয়েছে (কিউতে আছে)। ৬-সংখ্যার কোডটি দিন।",
    code: "৬-সংখ্যার কোড",
    verify: "নিশ্চিত করুন",
    verifying: "যাচাই হচ্ছে…",
    phoneChanged: "মোবাইল নম্বর বদলে গেছে। অন্য ডিভাইস থেকে লগআউট করা হয়েছে।",
    failed: "হয়নি। আবার চেষ্টা করুন।",
  },
  en: {
    editProfile: "Edit profile",
    name: "Name",
    email: "Email",
    save: "Save",
    saving: "Saving…",
    saved: "Profile saved.",
    saveFailed: "Could not save. Please try again.",
    changePhone: "Change mobile number",
    attachPhone: "Add mobile number",
    attachNote: "Your account has no mobile number yet. Adding one enables OTP login and easier order tracking.",
    newPhone: "New mobile number",
    sendCode: "Send code",
    sending: "Sending…",
    codeSent: "A code was queued to the new number. Enter the 6-digit code.",
    code: "6-digit code",
    verify: "Confirm",
    verifying: "Verifying…",
    phoneChanged: "Mobile number changed. Other devices were signed out.",
    failed: "That did not work. Please try again.",
  },
};

const inputClass =
  "h-11 w-full rounded-xl border border-border bg-card px-3 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-primary/20";
const buttonClass =
  "inline-flex min-h-[44px] items-center justify-center rounded-xl bg-primary-strong px-4 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-60";

export default function ProfileEditSection({
  initialName,
  initialEmail,
  isPlaceholderPhone,
}: {
  initialName: string;
  initialEmail: string | null;
  isPlaceholderPhone: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, STRINGS);
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [email, setEmail] = useState(initialEmail ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newPhone, setNewPhone] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [phoneMessage, setPhoneMessage] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  async function saveProfile() {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/v1/public/account/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), email: email.trim() === "" ? null : email.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setError(body.error?.message ?? s.saveFailed);
      } else {
        setMessage(s.saved);
        router.refresh();
      }
    } catch {
      setError(s.saveFailed);
    }
    setBusy(false);
  }

  async function requestCode() {
    setPhoneBusy(true);
    setPhoneMessage(null);
    setPhoneError(null);
    try {
      const res = await fetch("/api/v1/public/account/me/phone/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: newPhone.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setPhoneError(body.error?.message ?? s.failed);
      } else {
        setCodeSent(true);
        setPhoneMessage(s.codeSent);
      }
    } catch {
      setPhoneError(s.failed);
    }
    setPhoneBusy(false);
  }

  async function verifyCode() {
    setPhoneBusy(true);
    setPhoneMessage(null);
    setPhoneError(null);
    try {
      const res = await fetch("/api/v1/public/account/me/phone/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: newPhone.trim(), code: code.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
        warning?: string;
      };
      if (!res.ok) {
        setPhoneError(body.error?.message ?? s.failed);
      } else {
        setPhoneMessage(body.warning ? `${s.phoneChanged} ${body.warning}` : s.phoneChanged);
        setCodeSent(false);
        setCode("");
        setNewPhone("");
        router.refresh();
      }
    } catch {
      setPhoneError(s.failed);
    }
    setPhoneBusy(false);
  }

  return (
    <section
      className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.editProfile}
    >
      <h2 className="text-base font-bold text-text-main">{s.editProfile}</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="mb-1 block text-text-muted">{s.name}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={inputClass} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-text-muted">{s.email}</span>
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            maxLength={254}
            className={inputClass}
          />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void saveProfile()} disabled={busy || name.trim() === ""} className={buttonClass}>
          {busy ? s.saving : s.save}
        </button>
        {message && <span className="text-sm text-success-solid">{message}</span>}
        {error && (
          <span role="alert" className="text-sm text-danger">
            {error}
          </span>
        )}
      </div>

      <div className="mt-5 border-t border-border pt-4">
        <h3 className="text-sm font-bold text-text-main">
          {isPlaceholderPhone ? s.attachPhone : s.changePhone}
        </h3>
        {isPlaceholderPhone && <p className="mt-1 text-sm text-text-muted">{s.attachNote}</p>}
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="block min-w-[220px] flex-1 text-sm">
            <span className="mb-1 block text-text-muted">{s.newPhone}</span>
            <input
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              inputMode="tel"
              placeholder="01XXXXXXXXX"
              className={inputClass}
            />
          </label>
          <button
            type="button"
            onClick={() => void requestCode()}
            disabled={phoneBusy || newPhone.trim() === ""}
            className={buttonClass}
          >
            {phoneBusy && !codeSent ? s.sending : s.sendCode}
          </button>
        </div>
        {codeSent && (
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="block min-w-[180px] text-sm">
              <span className="mb-1 block text-text-muted">{s.code}</span>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                className={inputClass}
              />
            </label>
            <button
              type="button"
              onClick={() => void verifyCode()}
              disabled={phoneBusy || code.length !== 6}
              className={buttonClass}
            >
              {phoneBusy ? s.verifying : s.verify}
            </button>
          </div>
        )}
        {phoneMessage && <p className="mt-2 text-sm text-success-solid">{phoneMessage}</p>}
        {phoneError && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {phoneError}
          </p>
        )}
      </div>
    </section>
  );
}
