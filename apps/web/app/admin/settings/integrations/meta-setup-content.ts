/**
 * Meta (F-commerce) setup copy for Admin > Settings > Integrations —
 * W1 slice B (inbox audit 2026-12-11: no callback URL/guide in the UI,
 * card descriptions reused the Redis copy, Test button was fake).
 *
 * Kept LOCAL to the integrations page (not strings-b) so this slice
 * does not touch the shared settings dictionary other pages own.
 * Every string exists in bn + en; the page renders ONE locale.
 * No store name is hardcoded — copy says "your store / আপনার দোকান"
 * (dynamic branding rule).
 */

export type MetaChannelId = "core" | "messenger" | "instagram" | "whatsapp";

export interface Bilingual {
  bn: string;
  en: string;
}

/** Proper per-card descriptions (replaces the intRedisDesc reuse). */
export const META_CARD_DESCRIPTIONS: Record<MetaChannelId, Bilingual> = {
  core: {
    bn: "Meta অ্যাপের পরিচয় ও webhook হ্যান্ডশেক — Messenger, Instagram, WhatsApp সব চ্যানেলের ভিত্তি। App Secret দিয়ে Meta-র পাঠানো মেসেজের signature যাচাই হয়; Verify Token Meta অ্যাপে বসানো টোকেনের সঙ্গে হুবহু মিলতে হবে।",
    en: "Meta app identity and the webhook handshake — the foundation for Messenger, Instagram and WhatsApp. The App Secret verifies the signature on messages Meta sends; the Verify Token must match the one entered in the Meta app exactly.",
  },
  messenger: {
    bn: "আপনার Facebook Page-এ আসা Messenger মেসেজ এক Inbox-এ আনে ও সেখান থেকে reply পাঠায়। Page Access Token long-lived/permanent হতে হবে, নয়তো মেয়াদ শেষে চ্যানেল নীরবে বন্ধ হয়ে যাবে।",
    en: "Brings Messenger messages sent to your Facebook Page into one Inbox and sends replies from there. The Page Access Token must be long-lived/permanent, or the channel silently dies when it expires.",
  },
  whatsapp: {
    bn: "WhatsApp Cloud API দিয়ে আপনার ব্যবসার নম্বরে আসা মেসেজ Inbox-এ আনে ও reply পাঠায়। ২৪ ঘণ্টার window-এর বাইরে Meta শুধু approved template message অনুমোদন করে।",
    en: "Brings messages to your business number into the Inbox via the WhatsApp Cloud API and sends replies. Outside the 24-hour window Meta only allows approved template messages.",
  },
  instagram: {
    bn: "Instagram Direct মেসেজ Inbox-এ আনে। Instagram professional অ্যাকাউন্টটা Facebook Page-এর সঙ্গে linked থাকতে হবে; টোকেনটা Messenger কার্ডের Page Access Token-ই ব্যবহার হয়।",
    en: "Brings Instagram Direct messages into the Inbox. The Instagram professional account must be linked to the Facebook Page; the token used is the Page Access Token from the Messenger card.",
  },
};

/** Step-by-step setup guide per channel (rendered as a numbered list). */
export const META_SETUP_GUIDES: Record<MetaChannelId, { bn: string[]; en: string[] }> = {
  core: {
    bn: [
      "developers.facebook.com-এ গিয়ে একটি Meta অ্যাপ তৈরি করুন (ধরন: Business)। অ্যাপটা আপনার দোকানের Meta Business অ্যাকাউন্টের অধীনে রাখুন।",
      "অ্যাপের Settings → Basic থেকে App ID ও App Secret কপি করে এই কার্ডে বসিয়ে Save করুন। App Secret কারো সঙ্গে শেয়ার করবেন না।",
      "Webhook Verify Token নিজে বানান: লম্বা, অনুমান-কঠিন একটি গোপন স্ট্রিং (যেমন পাসওয়ার্ড ম্যানেজারে তৈরি ৩২+ অক্ষর)। এখানে বসিয়ে Save করুন — Meta অ্যাপেও হুবহু একই স্ট্রিং বসাতে হবে।",
      "Meta অ্যাপে Messenger / Instagram / WhatsApp প্রোডাক্ট যোগ করুন, তারপর Webhooks সেটআপে এই পেজে দেখানো Callback URL ও আপনার Verify Token বসিয়ে Verify and Save করুন। Meta তখন এই সার্ভারে হ্যান্ডশেক পাঠাবে — URL-টা public HTTPS হতে হবে, localhost চলবে না।",
      "প্রতিটি চ্যানেলের কার্ডে আলাদা গাইড আছে — কোন object/field সাবস্ক্রাইব করতে হবে সেখানে বলা আছে। সব চ্যানেল একই Callback URL ব্যবহার করে।",
      "সতর্কতা — App Review: Meta-র অনুমোদন (pages_messaging, instagram_manage_messages, WhatsApp messaging permission) ছাড়া শুধু অ্যাপের admin/developer/tester-রাই মেসেজ পাঠাতে/পেতে পারবে, সাধারণ কাস্টমার নয়। Business verification ও app review-এ দিন থেকে সপ্তাহ লাগতে পারে — বিক্রির আগেই এই সময়টা হিসাবে রাখুন।",
      "সবশেষে প্রতিটি কার্ডে Test Connection চাপুন। Test শুধু সেভ করা মান Meta দিয়ে যাচাই করে; টাইপ করে Save না করলে পুরনো মানই যাচাই হবে।",
    ],
    en: [
      "Create a Meta app at developers.facebook.com (type: Business), under your store's Meta Business account.",
      "Copy the App ID and App Secret from the app's Settings → Basic into this card and Save. Never share the App Secret.",
      "Invent the Webhook Verify Token yourself: a long, hard-to-guess secret string (e.g. 32+ characters from a password manager). Save it here — the identical string must be entered in the Meta app.",
      "Add the Messenger / Instagram / WhatsApp products to the app, then in Webhooks setup enter the Callback URL shown on this page plus your Verify Token and choose Verify and Save. Meta then handshakes with this server — the URL must be public HTTPS; localhost will not work.",
      "Each channel card has its own guide saying which object/fields to subscribe. All channels share the same Callback URL.",
      "Warning — App Review: without Meta's approval (pages_messaging, instagram_manage_messages, WhatsApp messaging permissions) only the app's admins/developers/testers can send/receive messages, not real customers. Business verification and app review can take days to weeks — plan for that before selling this as live.",
      "Finally press Test Connection on each card. Test validates only SAVED values with Meta; typed-but-unsaved values are not what gets checked.",
    ],
  },
  messenger: {
    bn: [
      "আপনার দোকানের Facebook Page-এর Page ID ও একটি long-lived (permanent) Page Access Token সংগ্রহ করুন — Meta অ্যাপের Messenger → Settings থেকে Page যুক্ত করে টোকেন তৈরি করা যায়। স্বল্পমেয়াদি টোকেন বসাবেন না।",
      "Page ID ও টোকেন এই কার্ডে বসিয়ে Save করুন, তারপর Test Connection চাপুন — Meta টোকেনটা কোন Page-এর তা জানিয়ে দেবে; সেভ করা Page ID-র সঙ্গে না মিললে Test fail দেখাবে।",
      "Meta অ্যাপের Webhooks-এ object হিসেবে Page সিলেক্ট করে fields সাবস্ক্রাইব করুন: messages এবং messaging_postbacks। এই দুটো ছাড়া কাস্টমারের মেসেজ Inbox-এ আসবে না।",
      "Facebook পোস্টের comment Inbox-এ আনতে Webhooks-এ Page object-এর feed field-ও সাবস্ক্রাইব করুন (messages ও messaging_postbacks-এর পাশাপাশি)। feed সাবস্ক্রাইব না করলে পোস্টের comment Inbox-এ আসবে না। Comment এলে Inbox-এ আলাদা FB Comment থ্রেড তৈরি হয় — সেখান থেকে private reply (Messenger-এ) বা public reply দেওয়া যায়, আর comment hide/delete-ও করা যায়। এর জন্য App Review-এ pages_read_engagement ও pages_manage_engagement অনুমোদন লাগতে পারে; অনুমোদন ছাড়া শুধু অ্যাপের tester-দের comment-ই আসবে।",
      "Reply শুধু কাস্টমারের শেষ মেসেজের ২৪ ঘণ্টার মধ্যে পাঠানো যায় (Meta-র নিয়ম)। Window পেরিয়ে গেলে Meta reply reject করবে এবং সেই error-টাই Inbox-এ দেখা যাবে।",
      "App Review-এ pages_messaging অনুমোদন না পাওয়া পর্যন্ত শুধু অ্যাপের tester-রাই মেসেজ করতে পারবে।",
    ],
    en: [
      "Get your store Page's Page ID and a long-lived (permanent) Page Access Token — connect the Page under the Meta app's Messenger → Settings to generate one. Do not paste a short-lived token.",
      "Save the Page ID and token on this card, then press Test Connection — Meta reports which Page the token belongs to, and the test fails if it does not match the saved Page ID.",
      "In the Meta app's Webhooks, choose the Page object and subscribe to the fields: messages and messaging_postbacks. Without these, customer messages never reach the Inbox.",
      "To bring Facebook post comments into the Inbox, also subscribe to the feed field on the Page object in Webhooks (alongside messages and messaging_postbacks). Without the feed subscription, post comments never reach the Inbox. Each commenter gets an FB Comment thread in the Inbox, where staff can send a private reply (into Messenger) or a public reply, and hide/delete the comment. This may need pages_read_engagement and pages_manage_engagement approval in App Review; without approval only the app testers' comments arrive.",
      "Replies can only be sent within 24 hours of the customer's last message (Meta policy). After that Meta rejects the reply and that error is what the Inbox shows.",
      "Until App Review approves pages_messaging, only the app's testers can message the Page.",
    ],
  },
  whatsapp: {
    bn: [
      "Meta Business Suite-এ একটি WhatsApp Business Account (WABA) তৈরি করুন এবং দোকানের জন্য আলাদা একটি ফোন নম্বর যুক্ত করুন — নম্বরটা সাধারণ WhatsApp অ্যাপে আগে থেকে চালু থাকলে Cloud API-তে নেওয়া যাবে না।",
      "Meta অ্যাপে WhatsApp প্রোডাক্ট যোগ করে WABA যুক্ত করুন। সেখান থেকে Phone Number ID ও WABA ID পাবেন; System User তৈরি করে permanent access token নিন (অস্থায়ী ২৪-ঘণ্টার টোকেন নয়)।",
      "Phone Number ID, WABA ID ও টোকেন এই কার্ডে বসিয়ে Save করুন, তারপর Test Connection চাপুন — Meta নম্বর ও verified name ফেরত দেবে।",
      "Meta অ্যাপের Webhooks-এ object হিসেবে WhatsApp Business Account সিলেক্ট করে messages field সাবস্ক্রাইব করুন, একই Callback URL দিয়ে (Core কার্ডে দেখানো)।",
      "Display name অনুমোদন ও নম্বর verification Meta-র ধাপ — অনুমোদনের আগে কাস্টমারের কাছে নাম নাও দেখাতে পারে।",
      "২৪ ঘণ্টার window-এর বাইরে (যেমন COD confirmation বা follow-up) শুধু Meta-approved template message পাঠানো যায়। Template আগে থেকে তৈরি ও approve করিয়ে রাখুন; সাধারণ text পাঠালে Meta error 131047 দেবে।",
    ],
    en: [
      "Create a WhatsApp Business Account (WABA) in Meta Business Suite and add a dedicated phone number for the store — a number already active in the regular WhatsApp app cannot move to the Cloud API.",
      "Add the WhatsApp product to the Meta app and connect the WABA. That gives you the Phone Number ID and WABA ID; create a System User and generate a permanent access token (not the temporary 24-hour one).",
      "Save the Phone Number ID, WABA ID and token on this card, then press Test Connection — Meta returns the number and verified name.",
      "In the Meta app's Webhooks, choose the WhatsApp Business Account object and subscribe to the messages field, using the same Callback URL (shown on the Core card).",
      "Display-name approval and number verification are Meta steps — the name may not show to customers until approved.",
      "Outside the 24-hour window (e.g. COD confirmation or follow-up) only Meta-approved template messages can be sent. Create and get templates approved ahead of time; a plain text gets Meta error 131047.",
    ],
  },
  instagram: {
    bn: [
      "Instagram অ্যাকাউন্টটা Professional (Business/Creator) হতে হবে এবং Meta Business Suite-এ আপনার Facebook Page-এর সঙ্গে linked থাকতে হবে — link ছাড়া Direct মেসেজ আসবে না।",
      "Linked Instagram অ্যাকাউন্টের IG ID (Instagram Account ID) এই কার্ডে বসিয়ে Save করুন। আলাদা টোকেন লাগে না — Messenger কার্ডের Page Access Token-ই ব্যবহৃত হয়, তাই আগে Messenger কার্ড সেটআপ করুন।",
      "Meta অ্যাপের Webhooks-এ object হিসেবে Instagram সিলেক্ট করে messages field সাবস্ক্রাইব করুন, একই Callback URL দিয়ে (Core কার্ডে দেখানো)।",
      "Instagram অ্যাপের Settings-এ \"Allow access to messages\" (connected tools-এর জন্য মেসেজ অ্যাক্সেস) চালু আছে কিনা দেখুন — বন্ধ থাকলে মেসেজ webhook-এ আসবে না।",
      "Test Connection Page টোকেন ও IG ID সেভ থাকা যাচাই করে, কিন্তু IG অ্যাকাউন্ট Page-এর সঙ্গে linked কিনা প্রমাণ করতে পারে না — link-টা Business Suite-এ নিজে নিশ্চিত করুন।",
      "App Review-এ instagram_manage_messages অনুমোদন না পাওয়া পর্যন্ত শুধু অ্যাপের tester-রাই মেসেজ করতে পারবে। Reply-তে Messenger-এর মতোই ২৪ ঘণ্টার window প্রযোজ্য।",
    ],
    en: [
      "The Instagram account must be Professional (Business/Creator) and linked to your Facebook Page in Meta Business Suite — without the link, Direct messages never arrive.",
      "Save the linked account's IG ID (Instagram Account ID) on this card. No separate token is needed — the Page Access Token from the Messenger card is used, so set that card up first.",
      "In the Meta app's Webhooks, choose the Instagram object and subscribe to the messages field, using the same Callback URL (shown on the Core card).",
      "Check the Instagram app's Settings allow message access for connected tools — if it is off, messages never reach the webhook.",
      "Test Connection verifies the Page token and that the IG ID is saved, but it cannot prove the IG account is linked to the Page — confirm that link yourself in Business Suite.",
      "Until App Review approves instagram_manage_messages, only the app's testers can message. The same 24-hour reply window as Messenger applies.",
    ],
  },
};

/** UI strings for the Meta setup surface (webhook URL, test result). */
export const META_SETUP_STRINGS = {
  webhookUrlLabel: {
    bn: "Webhook Callback URL (Meta অ্যাপে হুবহু এই URL বসান)",
    en: "Webhook Callback URL (paste exactly this into the Meta app)",
  },
  copy: { bn: "কপি করুন", en: "Copy" },
  copied: { bn: "কপি হয়েছে", en: "Copied" },
  copyFailed: {
    bn: "কপি করা যায়নি — URL-টা সিলেক্ট করে নিজে কপি করুন।",
    en: "Copy failed — select the URL and copy it manually.",
  },
  localhostWarning: {
    bn: "সতর্কতা: এই URL localhost/লোকাল ঠিকানা — Meta-র সার্ভার এখানে পৌঁছাতে পারবে না, webhook হ্যান্ডশেক fail হবে। Public HTTPS ডোমেইনে deploy করে NEXT_PUBLIC_APP_URL সেই ডোমেইনে সেট করুন।",
    en: "Warning: this URL is localhost/a local address — Meta's servers cannot reach it and the webhook handshake will fail. Deploy on a public HTTPS domain and set NEXT_PUBLIC_APP_URL to that domain.",
  },
  urlFromEnv: {
    bn: "NEXT_PUBLIC_APP_URL থেকে নেওয়া।",
    en: "Taken from NEXT_PUBLIC_APP_URL.",
  },
  urlFromOrigin: {
    bn: "আপনি এখন যে ডোমেইনে আছেন সেখান থেকে নেওয়া (NEXT_PUBLIC_APP_URL সেট নেই বা লোকাল)। কাস্টমার-মুখী ডোমেইন আলাদা হলে সেই ডোমেইনটাই Meta-তে বসান।",
    en: "Taken from the domain you are on now (NEXT_PUBLIC_APP_URL is unset or local). If the customer-facing domain differs, enter that domain in Meta instead.",
  },
  verifyTokenHint: {
    bn: "নিজে বানানো লম্বা গোপন স্ট্রিং বসান (Meta দেয় না)। Meta অ্যাপের webhook সেটআপে হুবহু একই স্ট্রিং বসাতে হবে — এক অক্ষর আলাদা হলেও হ্যান্ডশেক fail হবে।",
    en: "Invent a long secret string yourself (Meta does not provide one). The identical string must be entered in the Meta app's webhook setup — one different character fails the handshake.",
  },
  guideTitle: { bn: "সেটআপ গাইড (ধাপে ধাপে)", en: "Setup guide (step by step)" },
  testSavedOnly: {
    bn: "Test শুধু সেভ করা মান Meta দিয়ে যাচাই করে — টাইপ করার পর আগে Save করুন।",
    en: "Test validates only saved values with Meta — Save after typing, then test.",
  },
  unsavedBlock: {
    bn: "এই কার্ডে সেভ-না-করা পরিবর্তন আছে। Test সেভ করা মান যাচাই করে, তাই আগে Save করুন, তারপর Test করুন।",
    en: "This card has unsaved changes. Test checks saved values, so Save first, then test.",
  },
  testNetworkFail: {
    bn: "টেস্টের অনুরোধ সার্ভারে পৌঁছায়নি — সংযোগ দেখে আবার চেষ্টা করুন। কোনো কিছু যাচাই হয়নি।",
    en: "The test request did not reach the server — check connectivity and retry. Nothing was verified.",
  },
  lastTest: { bn: "সর্বশেষ টেস্ট", en: "Last test" },
  notTested: { bn: "এখনো টেস্ট হয়নি", en: "Not tested yet" },
  testOkBadge: { bn: "Meta যাচাই করেছে", en: "Verified by Meta" },
  testPresenceBadge: { bn: "সেভ আছে — Meta যাচাই করেনি", en: "Saved — not Meta-verified" },
  testFailBadge: { bn: "টেস্ট fail", en: "Test failed" },
  flagNote: {
    bn: "নোট: Inbox (F-commerce) add-on চালু না থাকলেও এখানে সেটআপ ও Test করা যায় — activation-এর আগেই credential যাচাই করে রাখা যায়। Inbox ব্যবহার করতে add-on চালু লাগবে।",
    en: "Note: setup and Test work here even while the Inbox (F-commerce) add-on is off — credentials can be verified before activation. Using the Inbox itself needs the add-on on.",
  },
} satisfies Record<string, Bilingual>;
