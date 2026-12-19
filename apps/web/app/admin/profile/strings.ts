import type { Locale } from "@/i18n/locale";

const bn = {
  title: "আমার প্রোফাইল",
  description:
    "আপনার নিজের প্রদর্শনী নাম (display name) এখানে বদলাতে পারবেন — অ্যাডমিন শেল, স্টাফ তালিকা ও অডিট লগে এই নামটাই দেখায়। ভূমিকা বা ইমেইল এখান থেকে বদলানো যায় না।",
  breadcrumb: "অ্যাডমিন / আমার প্রোফাইল",
  cardTitle: "প্রদর্শনী নাম",
  nameLabel: "নাম",
  namePlaceholder: "আপনার নাম",
  nameHint: "সর্বোচ্চ ৮০ অক্ষর। সংরক্ষণের পর শেলের নাম সাথে সাথে বদলে যাবে; অন্য সেশনে সর্বোচ্চ ৩০ সেকেন্ড লাগতে পারে।",
  emailLabel: "ইমেইল / ফোন",
  roleLabel: "ভূমিকা",
  save: "সংরক্ষণ করুন",
  saving: "সংরক্ষণ হচ্ছে…",
  saved: "নাম সংরক্ষিত হয়েছে।",
  unchanged: "নাম আগের মতোই আছে — কিছু বদলায়নি।",
  nameRequired: "নাম খালি রাখা যাবে না (সর্বোচ্চ ৮০ অক্ষর)।",
  saveFailed: "নাম সংরক্ষণ করা যায়নি।",
  connectError: "সার্ভারে সংযোগ করা যায়নি।",
  loginRequired: "আগে লগইন করুন।",
};

export type ProfileStrings = { [K in keyof typeof bn]: string };

const en: ProfileStrings = {
  title: "My profile",
  description:
    "Change your own display name here — it is what the admin shell, the staff list and the audit log show. Role and email cannot be changed from here.",
  breadcrumb: "Admin / My profile",
  cardTitle: "Display name",
  nameLabel: "Name",
  namePlaceholder: "Your name",
  nameHint: "80 characters at most. The shell name updates immediately after saving; other sessions converge within 30 seconds at most.",
  emailLabel: "Email / Phone",
  roleLabel: "Role",
  save: "Save",
  saving: "Saving…",
  saved: "Name saved.",
  unchanged: "The name is the same as before — nothing changed.",
  nameRequired: "Name must not be empty (80 characters at most).",
  saveFailed: "The name could not be saved.",
  connectError: "Could not connect to the server.",
  loginRequired: "Please log in first.",
};

export const PROFILE_STRINGS: Record<Locale, ProfileStrings> = { bn, en };
