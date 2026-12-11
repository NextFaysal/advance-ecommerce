import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { INBOX_STRINGS } from "./strings";
import { maskPhone } from "@/checkout/validation";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { toConversationView } from "@/inbox/service";
import { getConversationDb, loadInbox } from "@/inbox/store";
import { getMetaChannelLiveStatus } from "@/inbox/send";
import { getInboxChannelsLiveMeta } from "@/inbox/meta-channels";
import { getSetting } from "@/lib/settings";
import type { InboxChannel, InboxMessage } from "@/inbox/types";
import InboxClient from "./inbox-client";

// F-commerce unified inbox — Agent 40 (page) on Agent 14's src/inbox
// contracts + /api/v1/admin/inbox routes (Step 46, A6 / Part G).
// Locked state: while module.f_commerce is OFF (seeded default, paid
// add-on), the page renders the lock panel, matching the API's 403
// FEATURE_LOCKED and the call-center / pos / automation page pattern.
// Unlocked: the unified inbox UI (InboxClient) works on the Prisma DB
// store (src/inbox/store.ts). The RECEIVE side went live in ADV-6
// part 1: channels fully configured in Settings (meta.*) deliver real
// webhook messages here; the per-channel live state below is computed
// from that config on every render, never hardcoded. The SEND side
// (ADV-6 part 2, src/inbox/send.ts) uses the SAME live definition: on
// a live channel the composer sends for real via the reply route; on
// an unconfigured channel it keeps the queued-intent demo behaviour.
// RBAC (W1 unify): the page gates on customers.view — the same read
// permission as the inbox list/detail + mark-read API and the sidebar
// nav entry. Writes stay stricter in the API: reply/status/product-
// card need customers.edit; convert-to-order/draft/bot need
// orders.create (they create or prepare a real order). Previously the
// page/nav used orders.view, so orders.view-only staff saw the page
// but every poll 403'd, and customers.view-only staff never saw the
// nav item at all.
// Privacy (D1 fix): only MASKED shapes cross to the client component —
// ConversationView[] (toConversationView) and pre-masked detected phones.
// Full numbers stay server-side; the order draft is built by POST
// /api/v1/admin/inbox/draft, which resolves the phone server-side.
export default async function AdminInboxPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("customers.view");
  if (!gate.allowed) return (<main className="min-w-0"><NoPermissionPanel permission="customers.view" locale={locale} /></main>);
  const s = pick(locale, INBOX_STRINGS);
  await ensureDbFeatureFlags().catch(() => {});
  if (!isInboxEnabled(demoInboxFlags)) {
    return (
      <main>
        <PageHeader
          title={s.pageTitle}
          description={s.lockedDesc}
        />
        <Card>
          <p role="status" className="text-sm leading-relaxed text-text-muted">
            {s.lockedTextA}
            <code className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-text-main">module.f_commerce</code>{s.lockedTextB}
          </p>
        </Card>
      </main>
    );
  }

  // Speed wave S4: the inbox load and the two Meta channel-status
  // resolutions are INDEPENDENT (the status helpers read only the
  // meta.* settings; loadInbox reads only conversation rows), yet they
  // used to run as a serial chain — each paying its own remote-DB
  // round trips one after another. They now run concurrently; the
  // values are exactly the ones the serial chain produced. (The two
  // status helpers still resolve the same settings twice between
  // them — pre-existing duplication, now overlapped rather than
  // stacked; the per-conversation thread load below still waits for
  // loadInbox because it needs conversations[0].)
  const [{ conversations, latestMessageByConversation }, channelLive, channelsMeta] =
    await Promise.all([
      loadInbox(),
      getMetaChannelLiveStatus(),
      getInboxChannelsLiveMeta({ getSetting }),
    ]);
  const channelLabels: Record<InboxChannel, string> = {
    MESSENGER: "Messenger",
    INSTAGRAM: "Instagram",
    WHATSAPP: "WhatsApp",
    FACEBOOK_COMMENT: s.channelFacebookComment,
  };
  // Speed wave S1: the page no longer ships every thread. Each
  // conversation's entry carries just its latest message (all the
  // list preview renders), EXCEPT the initially selected one — the
  // client's initial selectedId is conversations[0] — whose FULL
  // thread is loaded so first paint is unchanged. Any other thread
  // loads on selection through GET /api/v1/admin/inbox?conversationId=
  // (the same per-conversation path the client's poll already used).
  // detectedPhoneMasked comes from the Conversation's own detected
  // phone — loadInbox derives it with the same extractPhoneFromMessages
  // scan the page used to run over the full threads.
  const threads: Record<string, InboxMessage[]> = {};
  const detectedPhoneMasked: Record<string, string | null> = {};
  for (const conv of conversations) {
    const latest = latestMessageByConversation.get(conv.id);
    threads[conv.id] = latest ? [latest] : [];
    detectedPhoneMasked[conv.id] = conv.customerPhone ? maskPhone(conv.customerPhone) : null;
  }
  const initial = conversations[0];
  if (initial) {
    const full = await getConversationDb(initial.id).catch(() => null);
    if (full) threads[initial.id] = full.messages;
  }

  return (
    <main>
      <PageHeader
        title={s.pageTitle}
        description={s.pageDesc}
        breadcrumb={s.pageBreadcrumb}
      />
      <p role="status" className="mb-6 rounded-2xl border border-border/60 bg-card px-5 py-4 text-sm leading-relaxed text-text-muted shadow-xs">
        {s.channelStatusLabel}{" "}
        {(Object.keys(channelLabels) as InboxChannel[]).map((channel, i) => (
          <span key={channel}>
            {i > 0 ? " · " : ""}
            {channelLabels[channel]}:{" "}
            {channelsMeta.channels[channel] ? s.channelLiveLabel : s.channelNotSetup}
          </span>
        ))}
        {" — "}{s.channelSetupSuffix}
      </p>
      <InboxClient
        conversations={conversations.map(toConversationView)}
        threads={threads}
        detectedPhoneMasked={detectedPhoneMasked}
        channelLive={channelLive}
      />
    </main>
  );
}
