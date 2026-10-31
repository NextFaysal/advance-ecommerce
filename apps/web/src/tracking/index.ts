// Server-side tracking (CAPI) + attribution — Agent 24 (Part H / A8).
// Start from ./types, ./events (builder + dedup), ./capi (Meta payload +
// real HTTP sender, sandbox fallback), ./consent, ./attribution,
// ./channels (GA4/TikTok builders + real HTTP senders), ./settings
// (Admin Settings key contract).
export * from "./types";
export * from "./hashing";
export * from "./events";
export * from "./events-server";
export * from "./consent";
export * from "./capi";
export * from "./attribution";
export * from "./attribution-server";
export * from "./channels";
export * from "./settings";
