/**
 * High-Performance Dual-Tier Rate Limiter
 * - Distributed Tier: Atomic Upstash Redis REST API (Lua conditional EXPIRE + timeout)
 * - Local Tier: Bounded LRU cache with per-entry expiration (prevents short-window eviction of long lockouts)
 */

import crypto from "crypto";

interface RateLimitRecord {
  tokens: number;
  lastRefill: number;
  expiresAt: number;
}

const memoryStore = new Map<string, RateLimitRecord>();
const MAX_CACHE_SIZE = 5000;

function pruneAndEnforceLimit(now: number) {
  if (memoryStore.size < MAX_CACHE_SIZE) return;

  for (const [k, v] of memoryStore.entries()) {
    if (now >= v.expiresAt) {
      memoryStore.delete(k);
    }
  }

  // Hard cap via LRU eviction so unique-key floods cannot OOM the process
  while (memoryStore.size >= MAX_CACHE_SIZE) {
    const oldestKey = memoryStore.keys().next().value;
    if (!oldestKey) break;
    memoryStore.delete(oldestKey);
  }
}

/**
 * Checks and consumes rate limit quota in-memory for a given key.
 * Time Complexity: O(1) amortized, Space Complexity: O(1) bounded.
 */
export function checkRateLimit(
  key: string,
  options?: { limit?: number; windowMs?: number },
): { success: boolean; limit: number; remaining: number; reset: number } {
  const limit = options?.limit ?? 10;
  const windowMs = options?.windowMs ?? 60_000;
  const now = Date.now();

  if (limit <= 0) {
    return {
      success: false,
      limit,
      remaining: 0,
      reset: Math.ceil((now + windowMs) / 1000),
    };
  }

  let record = memoryStore.get(key);

  if (!record || now >= record.expiresAt) {
    pruneAndEnforceLimit(now);
    record = {
      tokens: Math.max(0, limit - 1),
      lastRefill: now,
      expiresAt: now + windowMs,
    };
    memoryStore.delete(key);
    memoryStore.set(key, record);
    return {
      success: true,
      limit,
      remaining: record.tokens,
      reset: Math.ceil(record.expiresAt / 1000),
    };
  }

  // Refresh LRU order on access
  memoryStore.delete(key);
  memoryStore.set(key, record);

  if (record.tokens > 0) {
    record.tokens -= 1;
    return {
      success: true,
      limit,
      remaining: record.tokens,
      reset: Math.ceil(record.expiresAt / 1000),
    };
  }

  return {
    success: false,
    limit,
    remaining: 0,
    reset: Math.ceil(record.expiresAt / 1000),
  };
}

function normalizeStringKey(raw: string): string {
  const normalized = raw.normalize("NFKC").trim().toLowerCase();
  if (normalized.length <= 96) {
    return `str:${normalized}`;
  }
  const digest = crypto.createHash("sha256").update(normalized).digest("hex");
  return `str:${digest}`;
}

function extractClientKey(keyOrReq: any): string {
  if (typeof keyOrReq === "string") {
    return normalizeStringKey(keyOrReq);
  }
  if (keyOrReq?.headers) {
    // Prefer platform-set IP headers, falling back to rightmost hop of x-forwarded-for
    const vercelIp = keyOrReq.headers.get("x-vercel-forwarded-for");
    const cfIp = keyOrReq.headers.get("cf-connecting-ip");
    const realIp = keyOrReq.headers.get("x-real-ip");
    const forwarded = keyOrReq.headers.get("x-forwarded-for");
    const hops = forwarded
      ? forwarded
          .split(",")
          .map((s: string) => s.trim())
          .filter(Boolean)
      : [];
    const lastHop = hops.length > 0 ? hops[hops.length - 1] : "";
    const rawIp = vercelIp || cfIp || realIp || lastHop || keyOrReq?.ip || "";
    if (rawIp) {
      const cleanIp = String(rawIp)
        .replace(/[^a-zA-Z0-9.:_-]/g, "")
        .slice(0, 64);
      return cleanIp ? `ip:${cleanIp}` : "ip:anonymous";
    }
    return "ip:anonymous";
  }
  return "global:rate_limit";
}

// Atomic fixed-window counter: only sets EXPIRE when key is newly created (count == 1)
const ATOMIC_INCR_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return current
`;

/**
 * Dual-tier async rate limiter for API routes and server actions.
 * Supports `failClosed: true` for sensitive endpoints (auth, payments, OTP) when Redis fails.
 */
export async function rateLimit(
  keyOrReq: any,
  limit = 10,
  windowSeconds = 60,
  options?: { failClosed?: boolean; timeoutMs?: number },
): Promise<{ success: boolean; remaining: number; limit: number }> {
  if (limit <= 0) {
    return { success: false, remaining: 0, limit };
  }

  const key = extractClientKey(keyOrReq);
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (redisUrl && redisToken) {
    try {
      const response = await fetch(`${redisUrl}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${redisToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          ["EVAL", ATOMIC_INCR_LUA, "1", `rate_limit:${key}`, String(windowSeconds)],
        ]),
        signal: AbortSignal.timeout(options?.timeoutMs ?? 1500),
      });

      if (response.ok) {
        const data = await response.json();
        const item = Array.isArray(data) ? data[0] : null;
        if (
          item &&
          !item.error &&
          typeof item.result === "number" &&
          Number.isFinite(item.result) &&
          item.result > 0
        ) {
          const count = item.result;
          const remaining = Math.max(0, limit - count);
          return {
            success: count <= limit,
            remaining,
            limit,
          };
        }
      }

      if (options?.failClosed) {
        return { success: false, remaining: 0, limit };
      }
    } catch {
      if (options?.failClosed) {
        return { success: false, remaining: 0, limit };
      }
      // Fallback to bounded local LRU tier if non-critical route and Redis is unreachable
    }
  }

  const res = checkRateLimit(key, { limit, windowMs: windowSeconds * 1000 });
  return {
    success: res.success,
    remaining: res.remaining,
    limit: res.limit,
  };
}
