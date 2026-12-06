"use client";

/**
 * Public review submission form (PDP). POSTs to
 * /api/v1/public/products/[slug]/reviews. The review is born PENDING
 * and shows publicly only after admin moderation — the success copy
 * says so plainly. Includes the `website` honeypot field (hidden;
 * bots fill it and get a plausible success while nothing is stored —
 * see src/reviews/policy.ts).
 *
 * Serializable props only: the product slug string, plus the photo
 * status (plain data from src/reviews/photo.ts). Photo attach (Wave D)
 * is live exactly when that status says storage is configured: picked
 * photos are downscaled client-side (the shared
 * @/lib/prepare-image-upload helper), uploaded straight to storage
 * with presigned PUT tickets from
 * /api/v1/public/products/[slug]/reviews/upload, and their public
 * URLs ride the submission. While storage is NOT configured the
 * control stays DISABLED with its honest reason — the form never
 * pretends to accept or store a photo it cannot.
 */
import { useRef, useState } from "react";
import { prepareImageForUpload } from "@/lib/prepare-image-upload";
import { MAX_REVIEW_PHOTOS } from "@/reviews/policy";
import type { ReviewPhotoStatus } from "@/reviews/photo";

interface ReviewResponse {
  data?: { review: { status: string } };
  error?: { message?: string };
}

interface UploadTicketsResponse {
  data?: {
    uploads: { uploadUrl: string; publicUrl: string }[];
  };
  error?: { message?: string };
}

const inputClass =
  "h-12 w-full rounded-xl border border-border bg-surface px-4 text-sm text-text-main shadow-sm outline-none focus:border-brand-500";

export function ReviewForm({
  productSlug,
  photoUpload,
}: {
  productSlug: string;
  photoUpload?: ReviewPhotoStatus;
}) {
  const [authorName, setAuthorName] = useState("");
  const [phone, setPhone] = useState("");
  const [rating, setRating] = useState(5);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [website, setWebsite] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // Attached photos: public URLs of COMPLETED uploads only — a photo
  // joins this list after its presigned PUT succeeds, so a submitted
  // review never references bytes that are not in storage.
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function onPickPhotos(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    // Reset the input so picking the same file again re-fires change.
    e.target.value = "";
    if (picked.length === 0) return;
    const room = MAX_REVIEW_PHOTOS - photoUrls.length;
    if (room <= 0) {
      setPhotoError(`সর্বোচ্চ ${MAX_REVIEW_PHOTOS}টি ছবি যোগ করা যাবে।`);
      return;
    }
    setUploadingPhotos(true);
    setPhotoError(null);
    try {
      const prepared = await Promise.all(picked.slice(0, room).map((f) => prepareImageForUpload(f)));
      const ticketRes = await fetch(
        `/api/v1/public/products/${encodeURIComponent(productSlug)}/reviews/upload`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            files: prepared.map((p) => ({
              filename: p.name,
              contentType: p.contentType,
              sizeBytes: p.sizeBytes,
            })),
          }),
        },
      );
      const ticketJson = (await ticketRes.json().catch(() => null)) as UploadTicketsResponse | null;
      if (!ticketRes.ok || !ticketJson?.data) {
        setPhotoError(ticketJson?.error?.message ?? "ছবি আপলোড করা যায়নি — আবার চেষ্টা করুন।");
        return;
      }
      const uploads = ticketJson.data.uploads;
      // PUT each prepared file straight to storage. Content-Type must
      // match the ticket exactly — both it and the length are signed.
      await Promise.all(
        uploads.map(async (ticket, i) => {
          const file = prepared[i];
          if (!file) throw new Error("ticket/file mismatch");
          const put = await fetch(ticket.uploadUrl, {
            method: "PUT",
            headers: { "Content-Type": file.contentType },
            body: file.body,
          });
          if (!put.ok) throw new Error(`upload failed: ${put.status}`);
        }),
      );
      setPhotoUrls((prev) => [...prev, ...uploads.map((u) => u.publicUrl)]);
    } catch {
      setPhotoError("ছবি আপলোড করা যায়নি — আবার চেষ্টা করুন।");
    } finally {
      setUploadingPhotos(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/v1/public/products/${encodeURIComponent(productSlug)}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authorName,
          phone,
          rating,
          ...(title.trim() ? { title: title.trim() } : {}),
          body,
          ...(photoUrls.length > 0 ? { images: photoUrls } : {}),
          website,
        }),
      });
      const json = (await res.json().catch(() => null)) as ReviewResponse | null;
      if (!res.ok || !json?.data) {
        setMessage({
          ok: false,
          text: json?.error?.message ?? "রিভিউ পাঠানো যায়নি — তথ্য যাচাই করে আবার চেষ্টা করুন।",
        });
        return;
      }
      setMessage({
        ok: true,
        text: "ধন্যবাদ! আপনার রিভিউটি জমা হয়েছে — মডারেশনের পর প্রকাশিত হবে।",
      });
      setAuthorName("");
      setPhone("");
      setTitle("");
      setBody("");
      setRating(5);
      setPhotoUrls([]);
      setPhotoError(null);
    } catch {
      setMessage({ ok: false, text: "নেটওয়ার্ক ত্রুটি — আবার চেষ্টা করুন।" });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 space-y-3.5">
      <div>
        <span className="mb-1.5 block text-sm font-medium text-text-main" id="review-rating-label">
          আপনার রেটিং
        </span>
        <div className="flex gap-1" role="radiogroup" aria-labelledby="review-rating-label">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={rating === n}
              aria-label={`${n} তারকা`}
              onClick={() => setRating(n)}
              className="rounded-lg p-1 transition hover:bg-surface-2"
            >
              <svg
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill={n <= rating ? "#F59E0B" : "none"}
                stroke="#F59E0B"
                strokeWidth="1.8"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3.6l2.5 5.2 5.7.7-4.2 3.9 1.1 5.6L12 16.3l-5.1 2.7 1.1-5.6-4.2-3.9 5.7-.7L12 3.6z" />
              </svg>
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-3.5 sm:grid-cols-2">
        <div>
          <label className="mb-1.5 block text-sm font-medium text-text-main" htmlFor="review-name">
            আপনার নাম
          </label>
          <input
            id="review-name"
            value={authorName}
            onChange={(e) => setAuthorName(e.target.value)}
            required
            minLength={2}
            maxLength={80}
            placeholder="যেমন: রুমা আক্তার"
            className={inputClass}
          />
        </div>
        <div>
          <label className="mb-1.5 block text-sm font-medium text-text-main" htmlFor="review-phone">
            মোবাইল নম্বর
          </label>
          <input
            id="review-phone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
            inputMode="tel"
            autoComplete="tel"
            placeholder="01XXXXXXXXX"
            className={inputClass}
          />
          <p className="mt-1 text-xs text-text-subtle">
            নম্বরটি শুধু যাচাইয়ের জন্য — সবার কাছে কখনো দেখানো হবে না।
          </p>
        </div>
      </div>

      <div>
        <label className="mb-1.5 block text-sm font-medium text-text-main" htmlFor="review-title">
          শিরোনাম (ঐচ্ছিক)
        </label>
        <input
          id="review-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={120}
          placeholder="এক লাইনে আপনার অভিজ্ঞতা"
          className={inputClass}
        />
      </div>

      <div>
        <label className="mb-1.5 block text-sm font-medium text-text-main" htmlFor="review-body">
          আপনার রিভিউ
        </label>
        <textarea
          id="review-body"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          required
          minLength={3}
          maxLength={2000}
          rows={4}
          placeholder="পণ্যটি ব্যবহার করে কেমন লেগেছে, বিস্তারিত লিখুন…"
          className="w-full rounded-xl border border-border bg-surface px-4 py-3 text-sm leading-6 text-text-main shadow-sm outline-none focus:border-brand-500"
        />
      </div>

      {/* Photo attach (Wave D) — live when the photo status says
          storage is configured: a real picker + thumbnails of the
          completed uploads. While storage is NOT configured the
          control is disabled and carries the honest reason; nothing
          is uploaded or stored, and no placeholder image is ever
          rendered for a review. */}
      {photoUpload?.available ? (
        <div>
          <span className="mb-1.5 block text-sm font-medium text-text-main">
            ছবি যোগ করুন (ঐচ্ছিক, সর্বোচ্চ {MAX_REVIEW_PHOTOS}টি)
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/avif"
            multiple
            onChange={onPickPhotos}
            className="hidden"
            aria-label="রিভিউয়ের ছবি বেছে নিন"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadingPhotos || photoUrls.length >= MAX_REVIEW_PHOTOS}
            className="flex h-12 items-center gap-2 rounded-xl border border-dashed border-border bg-surface px-4 text-sm font-medium text-text-main transition hover:border-brand-500 disabled:cursor-wait disabled:opacity-70"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
              <circle cx="12" cy="13" r="3.2" />
            </svg>
            {uploadingPhotos ? "আপলোড হচ্ছে…" : "ছবি বেছে নিন"}
          </button>
          {photoUrls.length > 0 ? (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {photoUrls.map((src) => (
                <span key={src} className="relative inline-block">
                  {/* Just-uploaded storage URL preview. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={src}
                    alt="আপলোড করা রিভিউ ছবি"
                    className="h-16 w-16 rounded-xl border border-border object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => setPhotoUrls((prev) => prev.filter((u) => u !== src))}
                    aria-label="ছবিটি সরিয়ে দিন"
                    className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-text-main text-[11px] font-bold leading-none text-white shadow"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          {photoError ? (
            <p role="alert" className="mt-1 text-xs font-medium text-rose-600">
              {photoError}
            </p>
          ) : null}
        </div>
      ) : null}
      {photoUpload && !photoUpload.available ? (
        <div>
          <span className="mb-1.5 block text-sm font-medium text-text-main">
            ছবি যোগ করুন (ঐচ্ছিক)
          </span>
          <button
            type="button"
            disabled
            aria-disabled="true"
            className="flex h-12 cursor-not-allowed items-center gap-2 rounded-xl border border-dashed border-border bg-surface px-4 text-sm font-medium text-text-subtle opacity-70"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
              <circle cx="12" cy="13" r="3.2" />
            </svg>
            ছবি বেছে নিন
          </button>
          <p className="mt-1 text-xs text-text-subtle">{photoUpload.reasonBn}</p>
        </div>
      ) : null}

      {/* Honeypot — hidden from humans; bots that fill it are dropped
          silently by the API (src/reviews/policy.ts). */}
      <input
        type="text"
        name="website"
        value={website}
        onChange={(e) => setWebsite(e.target.value)}
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="hidden"
      />

      <button
        type="submit"
        disabled={submitting || uploadingPhotos}
        className="brand-gradient h-12 rounded-xl px-6 text-sm font-bold text-white shadow-md transition hover:opacity-90 disabled:cursor-wait disabled:opacity-70"
      >
        {submitting ? "পাঠানো হচ্ছে…" : uploadingPhotos ? "ছবি আপলোড হচ্ছে…" : "রিভিউ জমা দিন"}
      </button>

      {message ? (
        <p
          role={message.ok ? "status" : "alert"}
          className={`text-sm font-medium ${message.ok ? "text-emerald-600" : "text-rose-600"}`}
        >
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
