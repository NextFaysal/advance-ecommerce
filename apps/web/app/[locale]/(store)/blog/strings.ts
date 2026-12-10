/**
 * Unified language system (doc 30) — BLOG slice dictionary.
 *
 * Every user-visible chrome string under
 * app/[locale]/(store)/blog/** comes from here. Shape follows the
 * doc-30 contract: a `bn` object typed once, `en` typed as the
 * mapped BlogStrings — a missing/extra key in either locale fails
 * compilation, so the two can never drift. Post titles, excerpts,
 * categories and tags are merchant DATA and are never translated;
 * only the surrounding chrome lives here.
 *
 * Usage: server components `pick(locale, BLOG_STRINGS)` with the
 * locale from the [locale] segment; client components
 * `pick(useLocale().locale, BLOG_STRINGS)`.
 * Templates use {name}-style placeholders via interpolate().
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  // ---- index page ----
  metaTitle: "ব্লগ",
  metaDescription: "কেনাকাটার টিপস, পণ্যের গাইড আর আমাদের গল্প — সব এক জায়গায়।",
  intro: "কেনাকাটার টিপস, পণ্যের গাইড, অফারের খবর আর আমাদের গল্প — সব এখানে।",
  rssFeed: "RSS ফিড",
  // ---- browser: cards, filter, empty states, pagination ----
  readMore: "পুরোটা পড়ুন →",
  readMinutes: "পড়তে {n} মিনিট",
  categoriesAria: "ব্লগের বিষয়",
  allChip: "সব",
  emptyCategoryTitle: "এই বিষয়ে এখনো কোনো লেখা নেই",
  emptyTitle: "শীঘ্রই আসছে",
  emptyCategoryBody: "অন্য বিষয়ের লেখাগুলো দেখুন — নতুন লেখা প্রকাশ হলেই এখানে পাবেন।",
  emptyBody:
    "আমাদের প্রথম ব্লগ লেখাগুলো তৈরির কাজ চলছে। প্রকাশ হলেই সেগুলো এখানে দেখা যাবে — ততক্ষণ দোকান ঘুরে দেখুন!",
  emptyCategoryCta: "সব লেখা দেখুন",
  emptyCta: "দোকানে যান",
  paginationAria: "ব্লগ পেজিনেশন",
  prevPage: "← আগের",
  nextPage: "পরের →",
  // ---- post page ----
  notFoundTitle: "লেখাটি পাওয়া যায়নি",
  backToAll: "সব লেখা",
  publishedLabel: "প্রকাশ: ",
  readMoreHeading: "আরও পড়ুন",
  // ---- post body language toggle ----
  bodyLangAria: "লেখার ভাষা",
};

export type BlogStrings = { [K in keyof typeof bn]: string };

const en: BlogStrings = {
  metaTitle: "Blog",
  metaDescription: "Shopping tips, product guides and our stories — all in one place.",
  intro: "Shopping tips, product guides, offer news and our stories — all here.",
  rssFeed: "RSS feed",
  readMore: "Read more →",
  readMinutes: "{n} min read",
  categoriesAria: "Blog topics",
  allChip: "All",
  emptyCategoryTitle: "No posts in this topic yet",
  emptyTitle: "Coming soon",
  emptyCategoryBody: "Browse posts in other topics — new posts will appear here as soon as they are published.",
  emptyBody:
    "Our first blog posts are being written. They will appear here as soon as they are published — meanwhile, browse the shop!",
  emptyCategoryCta: "See all posts",
  emptyCta: "Go to the shop",
  paginationAria: "Blog pagination",
  prevPage: "← Previous",
  nextPage: "Next →",
  notFoundTitle: "Post not found",
  backToAll: "All posts",
  publishedLabel: "Published: ",
  readMoreHeading: "Read more",
  bodyLangAria: "Post language",
};

export const BLOG_STRINGS: Record<Locale, BlogStrings> = { bn, en };
