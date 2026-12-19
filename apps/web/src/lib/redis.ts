/**
 * Redis Client & Helpers — Central connection, pub/sub, cache, and rate-limiting.
 *
 * Implements the Redis integration specified in BACKLOG:
 * - Connection: uses `ioredis` when a Redis URL is configured. The URL
 *   is read from process.env.REDIS_URL, which at boot holds the
 *   RESOLVED value: src/lib/redis-config.ts writes the dashboard
 *   Setting `general.redis.url` (the override) or the operator's env
 *   REDIS_URL (the fallback) into it — see that module for the seam
 *   and its restart semantics. A dashboard save re-applies the env
 *   value in-process, and the client factories below notice the URL
 *   change and reconnect, so this module follows a dashboard change
 *   live, without a restart.
 * - Fallback: graceful in-memory fallback when REDIS_URL is absent or unreachable
 * - Rate-limiting: sliding/fixed window counter with automatic TTL
 * - Pub/Sub: channel messaging for order SSE feed and rider assignment board
 * - Settings Cache: distributed key-value cache with TTL
 */
import type Redis from "ioredis";

// __non_webpack_require__ is injected by webpack at runtime and has no
// published type; the deliberate `any` is scoped to this declaration.
declare const __non_webpack_require__: any;

let redisClient: Redis | null = null;
let redisPubClient: Redis | null = null;
let redisSubClient: Redis | null = null;
let redisAvailable = false;

// The URL each live client was built for. process.env.REDIS_URL can
// change under a running process (redis-config re-applies it when an
// admin saves the dashboard field), so factories compare before
// reusing a client: a URL change drops the stale client and the next
// call reconnects to the new target.
let redisClientUrl: string | null = null;
let redisPubClientUrl: string | null = null;
let redisSubClientUrl: string | null = null;

function dropClient(client: Redis | null): void {
  if (!client) return;
  try {
    client.disconnect();
  } catch {
    // Already closed — nothing to release.
  }
}

// In-memory fallback map for when Redis is unconfigured
const memoryCache = new Map<string, { value: string; expiresAt: number }>();
const memoryRateLimits = new Map<string, { count: number; resetAt: number }>();

function createClient(): Redis | null {
  if (typeof window !== "undefined" || process.env.NEXT_RUNTIME === "edge") return null;
  const url = process.env.REDIS_URL;
  if (!url) return null;

  try {
    // Dynamically require to ensure ioredis is never pulled into client or edge bundles
    const nodeRequire = typeof __non_webpack_require__ !== "undefined" ? __non_webpack_require__ : eval("require");
    const RedisConstructor = nodeRequire("ioredis");
    const RedisClass = RedisConstructor.default || RedisConstructor;
    const client = new RedisClass(url, {
      maxRetriesPerRequest: null,
      connectTimeout: 1_500,
      enableReadyCheck: false,
      lazyConnect: true,
      retryStrategy(times: number) {
        if (times > 3) return null; // Stop reconnecting after 3 attempts in local dev
        return Math.min(times * 200, 1000);
      },
    });

    client.on("connect", () => {
      redisAvailable = true;
    });

    client.on("error", () => {
      redisAvailable = false;
    });

    client.connect().catch(() => {
      redisAvailable = false;
    });

    return client;
  } catch {
    return null;
  }
}

export function getRedisClient(): Redis | null {
  const url = process.env.REDIS_URL;
  if (redisClient && url !== redisClientUrl) {
    // The resolved URL changed (dashboard save re-applied it): drop
    // the stale connection so the next call reconnects to the new
    // target instead of silently keeping the old one until restart.
    dropClient(redisClient);
    redisClient = null;
    redisAvailable = false;
  }
  if (!redisClient && url) {
    redisClient = createClient();
    redisClientUrl = url;
  }
  return redisAvailable ? redisClient : null;
}

/** Settings & data caching with Redis + Memory fallback */
export async function getCachedValue(key: string): Promise<string | null> {
  const client = getRedisClient();
  if (client) {
    try {
      return await client.get(`cache:${key}`);
    } catch {
      // Fallback
    }
  }

  // Memory fallback
  const entry = memoryCache.get(key);
  if (entry && entry.expiresAt > Date.now()) {
    return entry.value;
  }
  memoryCache.delete(key);
  return null;
}

export async function setCachedValue(key: string, value: string, ttlSeconds = 300): Promise<void> {
  const client = getRedisClient();
  if (client) {
    try {
      await client.set(`cache:${key}`, value, "EX", ttlSeconds);
      return;
    } catch {
      // Fallback
    }
  }

  // Memory fallback
  memoryCache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

export async function invalidateCacheKey(key?: string): Promise<void> {
  const client = getRedisClient();
  if (key) {
    if (client) {
      try {
        await client.del(`cache:${key}`);
      } catch {
        // Fallback
      }
    }
    memoryCache.delete(key);
  } else {
    memoryCache.clear();
  }
}

/** Rate limiter with Redis INCR + Memory fallback */
export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  resetSeconds: number;
}

export async function checkRateLimit(
  key: string,
  maxAttempts = 5,
  windowSeconds = 900,
): Promise<RateLimitDecision> {
  const client = getRedisClient();
  const redisKey = `ratelimit:${key}`;

  if (client) {
    try {
      const current = await client.incr(redisKey);
      if (current === 1) {
        await client.expire(redisKey, windowSeconds);
      }
      const ttl = await client.ttl(redisKey);
      const resetSeconds = ttl > 0 ? ttl : windowSeconds;

      return {
        allowed: current <= maxAttempts,
        remaining: Math.max(0, maxAttempts - current),
        resetSeconds,
      };
    } catch {
      // Fallback to memory
    }
  }

  // Memory fallback
  const now = Date.now();
  const entry = memoryRateLimits.get(key);

  if (!entry || entry.resetAt <= now) {
    memoryRateLimits.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return {
      allowed: true,
      remaining: maxAttempts - 1,
      resetSeconds: windowSeconds,
    };
  }

  entry.count += 1;
  const remaining = Math.max(0, maxAttempts - entry.count);
  const resetSeconds = Math.ceil((entry.resetAt - now) / 1000);

  return {
    allowed: entry.count <= maxAttempts,
    remaining,
    resetSeconds,
  };
}

export async function resetRateLimit(key: string): Promise<void> {
  const client = getRedisClient();
  if (client) {
    try {
      await client.del(`ratelimit:${key}`);
    } catch {
      // Fallback
    }
  }
  memoryRateLimits.delete(key);
}

/** Redis Pub/Sub for SSE live order feed and real-time boards */
export async function redisPublish(channel: string, message: unknown): Promise<void> {
  const url = process.env.REDIS_URL;
  if (!url) return;
  if (redisPubClient && url !== redisPubClientUrl) {
    dropClient(redisPubClient);
    redisPubClient = null;
  }
  if (!redisPubClient) {
    redisPubClient = createClient();
    redisPubClientUrl = url;
  }
  if (redisPubClient) {
    try {
      await redisPubClient.publish(channel, JSON.stringify(message));
    } catch {
      // Swallowed
    }
  }
}

export async function redisSubscribe(
  channel: string,
  onMessage: (message: string) => void,
): Promise<() => void> {
  const url = process.env.REDIS_URL;
  if (!url) return () => {};
  if (redisSubClient && url !== redisSubClientUrl) {
    // URL changed: the old subscriber is dropped. Existing callers
    // keep their (now inert) unsubscribe closure; a fresh subscribe
    // lands on the new target. Live re-subscription of an ACTIVE
    // channel mid-flight is deliberately not attempted — the SSE
    // routes re-subscribe per request, so the next request is on the
    // new URL.
    dropClient(redisSubClient);
    redisSubClient = null;
  }
  if (!redisSubClient) {
    redisSubClient = createClient();
    redisSubClientUrl = url;
  }
  if (!redisSubClient) return () => {};

  try {
    await redisSubClient.subscribe(channel);
    const handler = (ch: string, msg: string) => {
      if (ch === channel) {
        onMessage(msg);
      }
    };
    redisSubClient.on("message", handler);

    return () => {
      redisSubClient?.unsubscribe(channel).catch(() => {});
      redisSubClient?.off("message", handler);
    };
  } catch {
    return () => {};
  }
}
