/**
 * MediaPicker — UI dictionary (doc 30 unified language system).
 * bn typed once, en typed as the mapped type — parity is compile-checked.
 * Asset DATA (filenames, alt text, folder names stored in the DB) is
 * never translated; only UI chrome lives here. Wording for shared
 * concepts (search, folders, upload states, storage-not-configured)
 * mirrors the W2 library dictionary in app/admin/media/strings.ts.
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  titleSingle: "ছবি বেছে নিন",
  titleMulti: "ছবি বেছে নিন (একাধিক)",
  chooseFromLibrary: "মিডিয়া লাইব্রেরি থেকে বেছে নিন",
  chooseFromLibraryShort: "লাইব্রেরি",
  addFromLibrary: "লাইব্রেরি থেকে ছবি যোগ করুন",
  close: "বন্ধ করুন",
  cancel: "বাতিল",
  // Tabs
  tabLibrary: "লাইব্রেরি",
  tabUpload: "আপলোড",
  tabUrl: "URL",
  // Library tab
  searchPlaceholder: "নাম, শিরোনাম বা alt text দিয়ে খুঁজুন…",
  searchAria: "মিডিয়া খুঁজুন",
  folderLabel: "ফোল্ডার",
  folderAll: "সব ফোল্ডার",
  folderNone: "ফোল্ডার ছাড়া",
  loading: "লোড হচ্ছে…",
  loadFailed: "মিডিয়া তালিকা লোড করা যায়নি ({status}) — আবার চেষ্টা করুন।",
  networkError: "নেটওয়ার্ক ত্রুটি — আবার চেষ্টা করুন।",
  emptyTitle: "এখনো কোনো ছবি নেই",
  emptyDesc: "লাইব্রেরিতে এখনো কোনো ছবি আপলোড হয়নি — আপলোড ট্যাব থেকে প্রথম ছবিটি যোগ করুন, অথবা URL ট্যাবে সরাসরি লিংক বসান।",
  noResultsTitle: "কোনো ফলাফল পাওয়া যায়নি",
  noResultsDesc: "এই ফিল্টারে কোনো ছবি মেলেনি — অনুসন্ধান বা ফিল্টার বদলে দেখুন।",
  totalLabel: "মোট {count}টি ছবি",
  loadMore: "আরও দেখুন",
  selectAria: "{name} বেছে নিন",
  selectedCount: "{count}টি বেছে নেওয়া হয়েছে",
  confirmSelection: "বেছে নেওয়া ছবি যোগ করুন",
  // Upload tab
  uploadBtn: "ফাইল বেছে নিন",
  dropHint: "ছবি এখানে টেনে ছাড়ুন, অথবা ফাইল বেছে নিন বোতামে ক্লিক করুন — আপলোড শেষ হলেই ছবিটি এই ফিল্ডে বসে যাবে।",
  dropActive: "ছাড়লেই আপলোড শুরু হবে…",
  uploading: "আপলোড হচ্ছে…",
  uploadDone: "আপলোড সম্পন্ন",
  uploadFailed: "আপলোড ব্যর্থ",
  uploadSuccessCount: "{count}টি ফাইল আপলোড হয়েছে।",
  uploadErrorCount: "{count}টি ফাইল আপলোড হয়নি।",
  storageNotConfigured: "স্টোরেজ কনফিগার করা হয়নি — আপলোড সম্ভব নয়। Admin > Settings-এ R2/S3 স্টোরেজ সেট করলে আপলোড চালু হবে। লাইব্রেরি থেকে বেছে নেওয়া ও URL বসানো তবু চলবে।",
  // URL tab
  urlLabel: "ছবির URL",
  urlPlaceholder: "https://… অথবা /…",
  urlHint: "http(s):// দিয়ে শুরু হওয়া পূর্ণ URL, অথবা / দিয়ে শুরু হওয়া সাইটের নিজের পাথ বসানো যাবে।",
  urlInvalid: "সঠিক URL দিন — http(s):// বা / দিয়ে শুরু হতে হবে।",
  urlUse: "এই URL ব্যবহার করুন",
};

export type MediaPickerStrings = { [K in keyof typeof bn]: string };

const en: MediaPickerStrings = {
  titleSingle: "Choose an image",
  titleMulti: "Choose images (multiple)",
  chooseFromLibrary: "Choose from media library",
  chooseFromLibraryShort: "Library",
  addFromLibrary: "Add images from library",
  close: "Close",
  cancel: "Cancel",
  tabLibrary: "Library",
  tabUpload: "Upload",
  tabUrl: "URL",
  searchPlaceholder: "Search by name, title or alt text…",
  searchAria: "Search media",
  folderLabel: "Folder",
  folderAll: "All folders",
  folderNone: "No folder",
  loading: "Loading…",
  loadFailed: "Could not load the media list ({status}) — please try again.",
  networkError: "Network error — please try again.",
  emptyTitle: "No images yet",
  emptyDesc: "No image has been uploaded to the library yet — add the first one from the Upload tab, or paste a link in the URL tab.",
  noResultsTitle: "No results found",
  noResultsDesc: "No image matches this filter — try changing the search or filters.",
  totalLabel: "{count} images in total",
  loadMore: "Load more",
  selectAria: "Select {name}",
  selectedCount: "{count} selected",
  confirmSelection: "Add selected images",
  uploadBtn: "Choose files",
  dropHint: "Drag and drop images here, or use the Choose files button — once the upload finishes, the image is placed into this field.",
  dropActive: "Release to start uploading…",
  uploading: "Uploading…",
  uploadDone: "Uploaded",
  uploadFailed: "Upload failed",
  uploadSuccessCount: "{count} file(s) uploaded.",
  uploadErrorCount: "{count} file(s) could not be uploaded.",
  storageNotConfigured: "Storage is not configured — uploads are not possible. Set up R2/S3 storage in Admin > Settings to enable uploads. Choosing from the library and pasting a URL still work.",
  urlLabel: "Image URL",
  urlPlaceholder: "https://… or /…",
  urlHint: "A full URL starting with http(s)://, or a path on this site starting with /, can be used.",
  urlInvalid: "Enter a valid URL — it must start with http(s):// or /.",
  urlUse: "Use this URL",
};

export const MEDIA_PICKER_STRINGS: Record<Locale, MediaPickerStrings> = { bn, en };
