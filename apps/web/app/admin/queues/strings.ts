/**
 * Admin queue monitor — UI dictionary (doc 30 unified language system).
 * bn typed once, en typed as the mapped type — parity is compile-checked.
 * Queue DATA (names, handler names, live counts from the catalogue
 * builder / BullMQ probe) is never translated; queue purposes arrive
 * as a {Bn, En} pair from the catalogue and are selected by locale.
 * The worker-card body copy is keyed by the probe's honest reason
 * code (see catalogue.ts WorkerStatusReason) — one string per reason
 * per locale, so the page never has to paraphrase a daemon state.
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  title: "কিউ মনিটর",
  description: "ব্যাকগ্রাউন্ড জব সিস্টেমের লাইভ অবস্থা — Redis থেকে পড়া আসল জব কাউন্ট ও ওয়ার্কার উপস্থিতি",
  breadcrumb: "সিস্টেম / কিউ মনিটর",
  workerStatus: "ওয়ার্কার স্ট্যাটাস",
  badgeRunning: "✓ ডেমন চলছে (daemon: running)",
  badgeNotRunning: "✕ ডেমন চলছে না (daemon: not_running)",
  badgeUnknown: "? ডেমন অবস্থা জানা যায়নি (daemon: unknown)",
  bodyRunning:
    "BullMQ ওয়ার্কার এই Redis-এর সাথে সংযুক্ত আছে এবং জব প্রসেস করছে। নিচের কাউন্টগুলো লাইভ — প্রতি কিউয়ের waiting / active / delayed / failed / completed সংখ্যা ও সংযুক্ত ওয়ার্কার সংখ্যা।",
  bodyNotRunning:
    "Redis ঠিকমতো সাড়া দিচ্ছে এবং নিচের কাউন্টগুলো লাইভ, কিন্তু কোনো কিউয়ের সাথেই কোনো BullMQ ওয়ার্কার সংযুক্ত নেই — worker process (apps/web/scripts/worker.ts) এই Redis-এর বিপরীতে না চললে জমা জব অপেক্ষা করেই থাকবে।",
  bodyUnknownNotConfigured:
    "এই প্রসেসের server env-এ REDIS_URL সেট নেই, তাই কিউয়ের অবস্থা পড়া যাচ্ছে না — সংখ্যা অনুমান করে দেখানো হয় না। VPS-এ web ও worker দুই সার্ভিসেই REDIS_URL দেওয়া থাকে; লোকালি দেখতে চাইলে REDIS_URL সেট করে Redis চালু রাখুন।",
  bodyUnknownUnreachable:
    "Redis-এ সংযোগ করা যায়নি বা সাড়া পাওয়া যায়নি, তাই কিউয়ের অবস্থা জানা যাচ্ছে না — liveCounts: null মানে \"জানা নেই\", শূন্য নয়। Redis ফিরলেই কাউন্ট আবার লাইভ দেখাবে।",
  bodyUnknownPresence:
    "জব কাউন্টগুলো লাইভ, কিন্তু এই Redis worker connection-এর তালিকা দেখায় না (CLIENT LIST), তাই ডেমন সংযুক্ত আছে কিনা এখান থেকে নিশ্চিত করা যাচ্ছে না।",
  bodyUnknownCounts:
    "Redis সংযুক্ত আছে, কিন্তু BullMQ জব কাউন্ট পড়তে সমস্যা হয়েছে — আংশিক বা অনুমান করা সংখ্যা দেখানোর বদলে কাউন্ট খালি রাখা হয়েছে।",
  bodyActiveNoWorker:
    "কোনো ওয়ার্কার connection দেখা যাচ্ছে না, অথচ কিছু জব active অবস্থায় আছে — সম্প্রতি ওয়ার্কার চলেছিল ও ছাড়িয়ে গেছে, অথবা এমন নামে সংযুক্ত যা এই চেকে ধরা পড়ে না। অনুমান না করে অবস্থা \"জানা যায়নি\" রাখা হয়েছে।",
  metaRedisConnected: "Redis: সংযুক্ত",
  metaRedisDown: "Redis: সংযুক্ত নয়",
  metaWorkers: "সংযুক্ত ওয়ার্কার: {count}",
  metaWorkersUnknown: "সংযুক্ত ওয়ার্কার: জানা যায়নি",
  metaCheckedAt: "সর্বশেষ যাচাই: {time}",
  caption: "কনফিগার করা কিউ — মোট {count}টি (নীতি: src/jobs/queues.ts + workers.ts)",
  captionLive: "কিউ — মোট {count}টি · নীতি src/jobs contracts থেকে, কাউন্ট BullMQ/Redis থেকে লাইভ",
  countsUnavailableNote: "লাইভ কাউন্ট পাওয়া যাচ্ছে না (উপরে কারণ দেখুন) — তাই ক্যাটালগের পাশে কোনো সংখ্যা দেখানো হচ্ছে না।",
  colQueue: "কিউ",
  colPurpose: "উদ্দেশ্য",
  colRetry: "রিট্রাই নীতি",
  colConcurrency: "Concurrency",
  colHandler: "হ্যান্ডলার",
  colWaiting: "Waiting",
  colActive: "Active",
  colDelayed: "Delayed",
  colFailed: "Failed",
  colCompleted: "Completed",
  colWorkers: "ওয়ার্কার",
  retryTemplate: "{attempts} বার চেষ্টা · {backoff} সে. ব্যবধান (exponential)",
  payloadTitle: "পেলোড নিরাপত্তা",
  payloadBody1: "প্রতিটি জবের পেলোডে শুধু ID আর masked reference থাকে —",
  payloadBody2:
    "-এর নিয়ম অনুযায়ী পেলোড বা লগে কোনো secret অথবা পুরো ফোন নম্বর plain text-এ রাখা নিষেধ। হ্যান্ডলাররা শুধু id, template key, provider-এর নাম আর masked ref লগ করে (",
  payloadBody3: ")।",
  recentTitle: "সাম্প্রতিক জব",
  recentDescUnavailable: "লাইভ ডেটা পাওয়া যাচ্ছে না — Redis সংযুক্ত হলে সাম্প্রতিক সম্পন্ন/ব্যর্থ জব এখানে দেখা যাবে",
  recentDescEmpty: "এখনো কোনো সম্পন্ন বা ব্যর্থ জব নেই — জব শেষ হলেই এখানে দেখা যাবে",
  colJobId: "জব ID",
  colJobName: "জবের নাম",
  colJobStatus: "স্ট্যাটাস",
  colFinished: "শেষ হয়েছে",
  statusCompleted: "সম্পন্ন",
  statusFailed: "ব্যর্থ",
};

export type QueuesStrings = { [K in keyof typeof bn]: string };

const en: QueuesStrings = {
  title: "Queue Monitor",
  description: "Live state of the background job system — real job counts and worker presence read from Redis",
  breadcrumb: "System / Queue Monitor",
  workerStatus: "Worker Status",
  badgeRunning: "✓ Daemon running (daemon: running)",
  badgeNotRunning: "✕ Daemon not running (daemon: not_running)",
  badgeUnknown: "? Daemon state unknown (daemon: unknown)",
  bodyRunning:
    "A BullMQ worker is attached to this Redis and is processing jobs. The counts below are live — per-queue waiting / active / delayed / failed / completed numbers plus the attached worker count.",
  bodyNotRunning:
    "Redis is answering and the counts below are live, but no BullMQ worker is attached to any queue — queued jobs will keep waiting until the worker process (apps/web/scripts/worker.ts) runs against this Redis.",
  bodyUnknownNotConfigured:
    "REDIS_URL is not set in this process's server env, so queue state cannot be read — no numbers are guessed. On the VPS both the web and worker services receive REDIS_URL; locally, set REDIS_URL and keep Redis running to see live counts.",
  bodyUnknownUnreachable:
    "Redis could not be connected to or did not answer, so queue state is unknown — liveCounts: null means \"unknown\", not zero. Counts return automatically once Redis answers again.",
  bodyUnknownPresence:
    "Job counts are live, but this Redis does not expose the worker connection list (CLIENT LIST), so whether a daemon is attached cannot be confirmed from here.",
  bodyUnknownCounts:
    "Redis is connected, but reading the BullMQ job counts failed — counts are left empty rather than showing partial or guessed numbers.",
  bodyActiveNoWorker:
    "No worker connection is visible, yet some jobs sit in the active state — a worker ran recently and dropped off, or is attached under a name this check cannot discover. The state is reported as unknown instead of guessing.",
  metaRedisConnected: "Redis: connected",
  metaRedisDown: "Redis: not connected",
  metaWorkers: "Workers attached: {count}",
  metaWorkersUnknown: "Workers attached: unknown",
  metaCheckedAt: "Last checked: {time}",
  caption: "Configured queues — {count} in total (policy: src/jobs/queues.ts + workers.ts)",
  captionLive: "Queues — {count} in total · policy from the src/jobs contracts, counts live from BullMQ/Redis",
  countsUnavailableNote: "Live counts are unavailable (see the reason above) — so no numbers are shown beside the catalogue.",
  colQueue: "Queue",
  colPurpose: "Purpose",
  colRetry: "Retry policy",
  colConcurrency: "Concurrency",
  colHandler: "Handler",
  colWaiting: "Waiting",
  colActive: "Active",
  colDelayed: "Delayed",
  colFailed: "Failed",
  colCompleted: "Completed",
  colWorkers: "Workers",
  retryTemplate: "{attempts} attempts · {backoff}s interval (exponential)",
  payloadTitle: "Payload Safety",
  payloadBody1: "Every job payload carries only IDs and masked references — under the rules in",
  payloadBody2:
    ", no secret or full phone number may be kept in plain text in a payload or log. Handlers log only the id, template key, provider name and masked ref (",
  payloadBody3: ").",
  recentTitle: "Recent Jobs",
  recentDescUnavailable: "No live data — once Redis is connected, the latest completed/failed jobs will appear here",
  recentDescEmpty: "No completed or failed jobs yet — finished jobs will appear here",
  colJobId: "Job ID",
  colJobName: "Job name",
  colJobStatus: "Status",
  colFinished: "Finished",
  statusCompleted: "Completed",
  statusFailed: "Failed",
};

export const QUEUES_STRINGS: Record<Locale, QueuesStrings> = { bn, en };
