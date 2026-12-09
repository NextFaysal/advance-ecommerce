/**
 * Redis URL resolution — Dashboard Settings override → env fallback.
 *
 * THE PROBLEM THIS SOLVES: Admin > Settings > Integrations has always
 * had a "Redis Connection URL" field (Setting key `general.redis.url`),
 * but no runtime code read it — every Redis consumer (src/lib/redis.ts
 * cache/pub-sub/rate-limit, the BullMQ queue factories in src/jobs/*,
 * the OTP stores, src/email/send.ts, …) reads `process.env.REDIS_URL`
 * directly, in ~20 files, many of them synchronously inside lazy
 * queue-factory closures. Rewriting every consumer to await a Settings
 * lookup would be a wide, risky change; instead this module is the
 * SINGLE seam:
 *
 *   1. At process boot (web: instrumentation.register(); worker:
 *      scripts/worker.ts) `applyResolvedRedisUrl()` resolves the
 *      effective URL and writes it into `process.env.REDIS_URL`.
 *   2. Every existing env reader then sees the resolved value with
 *      zero code changes — including queue factories first constructed
 *      after boot.
 *   3. When an admin saves the field, setSetting() (src/lib/settings.ts)
 *      calls `refreshRedisUrlFromSettings()`, which re-resolves and
 *      re-applies in THIS process: clients created afterwards (the
 *      src/lib/redis.ts cache/pub-sub clients notice the env change
 *      and reconnect; not-yet-created queue factories read the new
 *      env) pick the new URL up live.
 *
 * PRECEDENCE (Nazmul's standing platform rule — env = default/fallback,
 * Dashboard Settings = override, the same contract as Meilisearch,
 * Web Push, payment/courier/SMS):
 *   non-empty `general.redis.url` Setting  →  wins
 *   env REDIS_URL                          →  fallback
 *   neither                                →  no Redis (consumers keep
 *                                             their in-memory fallback)
 *
 * RESTART SEMANTICS (honest limits): a queue client that was ALREADY
 * constructed in a process keeps its existing connection until that
 * process restarts — the lazy factories memoise their Queue instance.
 * The separate worker process learns about a dashboard change only on
 * its next start (it re-resolves at boot, step 2 of scripts/worker.ts).
 * A restart of web + worker therefore always converges every consumer
 * on the dashboard value.
 *
 * WHY THE DB IS READ DIRECTLY (no getSetting, no settings import):
 * src/lib/settings.ts caches through src/lib/redis.ts, so resolving
 * the Redis URL through the cached getSetting() path would make the
 * Redis client's own configuration depend on the Redis client (a
 * bootstrap circle, and a module cycle: settings → redis → settings).
 * This module therefore reads the Setting row straight from Prisma
 * and decrypts it with a LOCAL copy of settings.ts's AES-256-GCM
 * helpers (same `v1:` format — the duplication is deliberate, the
 * create-first-developer.ts scrypt precedent): importing settings.ts
 * here would also drag its static `node:crypto` import into the
 * instrumentation bundle, which Next compiles for the edge runtime
 * too, where a static node:crypto import fails the build. For the
 * same reason the crypto module itself is loaded lazily at call
 * time (process.getBuiltinModule / non-webpack require — the
 * src/lib/redis.ts ioredis trick), never as a static import; the
 * decrypt path only ever RUNS in nodejs processes. Results are
 * memoised in-process; setSetting() invalidates the memo via
 * refreshRedisUrlFromSettings().
 *
 * SECURITY: the URL embeds the Redis password. The key is an exact
 * secret in isSecretSettingKey() (settings.ts EXACT_SECRET_KEYS), so
 * saves are AES-256-GCM encrypted and no settings getter ever returns
 * it. This module never logs the URL — callers that need to log a
 * target print protocol//host:port only (scripts/worker.ts pattern).
 * LEGACY ROWS: before this wave the field was NOT flagged secret, so
 * an existing row may hold a PLAINTEXT url (valueEncrypted = false).
 * Resolution accepts it (it is the operator's own value) and then
 * opportunistically re-encrypts the row in place, best-effort, so the
 * plaintext does not sit in the DB any longer than this first read.
 */
import { prisma } from "@advance-ecommerce/db";

export const REDIS_URL_SETTING_KEY = "general.redis.url";

/* ------------------------------------------------------------------ */
/* AES-256-GCM helpers — format-identical copies of settings.ts's     */
/* encryptValue/decryptValue (`v1:<iv-hex>:<tag-hex>:<cipher-hex>`,   */
/* key = SETTINGS_ENCRYPTION_KEY as 64 hex chars). Duplicated on      */
/* purpose (see the header): if the format ever changes, settings.ts  */
/* and this module must change together. node:crypto is loaded        */
/* lazily — a static import would break the edge instrumentation      */
/* bundle (and it is never called there).                             */
/* ------------------------------------------------------------------ */

// __non_webpack_require__ is injected by webpack at runtime and has
// no published type; the deliberate `any` is scoped to this
// declaration (same as src/lib/redis.ts).
declare const __non_webpack_require__: any;

interface NodeCryptoShape {
  createCipheriv(
    algorithm: string,
    key: Buffer,
    iv: Buffer,
  ): {
    update(data: string, inputEncoding: string): Buffer;
    final(): Buffer;
    getAuthTag(): Buffer;
  };
  createDecipheriv(
    algorithm: string,
    key: Buffer,
    iv: Buffer,
  ): {
    setAuthTag(tag: Buffer): void;
    update(data: Buffer): Buffer;
    final(): Buffer;
  };
  randomBytes(size: number): Buffer;
}

function loadNodeCrypto(): NodeCryptoShape {
  // Node ≥ 20.16 / 22.5: no import needed, invisible to webpack.
  const getBuiltin = (
    process as unknown as { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule;
  if (typeof getBuiltin === "function") {
    return getBuiltin.call(process, "node:crypto") as NodeCryptoShape;
  }
  // Older Node inside a webpack server bundle: the non-webpack
  // require (src/lib/redis.ts precedent for ioredis).
  const nodeRequire =
    typeof __non_webpack_require__ !== "undefined"
      ? __non_webpack_require__
      : (eval("require") as (id: string) => unknown);
  return nodeRequire("node:crypto") as NodeCryptoShape;
}

function encryptionKey(): Buffer {
  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  if (raw === undefined || raw === "") {
    throw new Error("SETTINGS_ENCRYPTION_KEY is not set.");
  }
  const key = Buffer.from(raw, "hex");
  if (key.length !== 32) throw new Error("SETTINGS_ENCRYPTION_KEY must be 32 bytes (64 hex chars).");
  return key;
}

function decryptValue(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Unsupported encrypted value format.");
  const [, ivHex, tagHex, cipherHex] = parts;
  const crypto = loadNodeCrypto();
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivHex as string, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex as string, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(cipherHex as string, "hex")), decipher.final()]).toString("utf8");
}

function encryptValue(plain: string): string {
  const crypto = loadNodeCrypto();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * The operator's env value, captured before this module ever mutates
 * process.env. Re-resolution (e.g. after the dashboard field is
 * cleared) must fall back to THIS — never to a previously applied
 * dashboard value still sitting in process.env.
 */
const ORIGINAL_ENV_REDIS_URL: string | undefined = process.env.REDIS_URL;

export type RedisUrlSource = "setting" | "env" | "none";

export interface ResolvedRedisUrl {
  url: string | null;
  source: RedisUrlSource;
}

let memo: ResolvedRedisUrl | null = null;
let inFlight: Promise<ResolvedRedisUrl> | null = null;

/** Read + decrypt the dashboard Setting straight from the DB. */
async function readSettingRedisUrl(): Promise<string | null> {
  let row: { value: string; valueEncrypted: boolean } | null = null;
  try {
    row = await prisma.setting.findUnique({
      where: { key: REDIS_URL_SETTING_KEY },
      select: { value: true, valueEncrypted: true },
    });
  } catch {
    // DB unreachable at boot: resolution falls back to env, and the
    // app keeps its no-Redis behaviour if env is empty too. Boot must
    // never crash on this — instrumentation calls us best-effort.
    return null;
  }
  if (row === null || row.value === "") return null;
  if (row.valueEncrypted) {
    try {
      const plain = decryptValue(row.value).trim();
      return plain === "" ? null : plain;
    } catch {
      // Undecryptable (e.g. SETTINGS_ENCRYPTION_KEY rotated away):
      // treat as unconfigured rather than feeding a ciphertext blob
      // to ioredis as if it were a URL.
      return null;
    }
  }
  // Legacy plaintext row (saved before the field became a secret):
  // accept the value, then re-encrypt it in place, best-effort. The
  // updateMany guard (valueEncrypted still false) keeps two processes
  // racing the migration from clobbering each other.
  const plain = row.value.trim();
  if (plain !== "") {
    try {
      await prisma.setting.updateMany({
        where: { key: REDIS_URL_SETTING_KEY, valueEncrypted: false },
        data: { value: encryptValue(plain), valueEncrypted: true },
      });
    } catch {
      // Migration is opportunistic (e.g. SETTINGS_ENCRYPTION_KEY not
      // set in this process): the value still resolves for this boot.
    }
  }
  return plain === "" ? null : plain;
}

async function resolveUncached(): Promise<ResolvedRedisUrl> {
  const fromSetting = await readSettingRedisUrl();
  if (fromSetting !== null) return { url: fromSetting, source: "setting" };
  const env = ORIGINAL_ENV_REDIS_URL;
  if (env !== undefined && env !== "") return { url: env, source: "env" };
  return { url: null, source: "none" };
}

/**
 * The effective Redis URL for this process (memoised; concurrent
 * callers share one DB read). Never throws.
 */
export async function resolveRedisUrl(): Promise<ResolvedRedisUrl> {
  if (memo !== null) return memo;
  if (inFlight === null) {
    inFlight = resolveUncached()
      .then((resolved) => {
        memo = resolved;
        return resolved;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/**
 * Resolve and write the result into process.env.REDIS_URL so every
 * existing env reader (redis.ts, queue factories, OTP stores, …)
 * sees it. A null resolution REMOVES the env var (dashboard cleared +
 * no env fallback = deliberately no Redis). Never throws.
 */
export async function applyResolvedRedisUrl(): Promise<ResolvedRedisUrl> {
  const resolved = await resolveRedisUrl();
  if (resolved.url !== null) {
    process.env.REDIS_URL = resolved.url;
  } else {
    delete process.env.REDIS_URL;
  }
  return resolved;
}

/** Drop the memo — the next resolveRedisUrl() re-reads the DB. */
export function invalidateRedisUrlCache(): void {
  memo = null;
}

/**
 * setSetting() hook for `general.redis.url` writes: re-resolve from
 * the just-saved row and re-apply to this process's env immediately,
 * so clients created after the save use the new URL without waiting
 * for a restart (already-constructed queue clients and other
 * processes still converge on restart — see the header).
 */
export async function refreshRedisUrlFromSettings(): Promise<void> {
  invalidateRedisUrlCache();
  await applyResolvedRedisUrl();
}
