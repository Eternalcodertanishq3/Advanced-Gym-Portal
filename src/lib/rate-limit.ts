/**
 * High-Performance Dual-Tier Rate Limiter
 * - Distributed Tier: Atomic Upstash Redis REST API (Lua conditional EXPIRE + timeout)
 * - Local Tier: Bounded LRU cache with proactive expired pruning
 */

interface RateLimitRecord {
  tokens: number;
  lastRefill: number;
}

const memoryStore = new Map<string, RateLimitRecord>();
const MAX_CACHE_SIZE = 5000;

function pruneAndEnforceLimit(now: number, windowMs: number) {
  if (memoryStore.size < MAX_CACHE_SIZE) return;

  for (const [k, v] of memoryStore.entries()) {
    if (now - v.lastRefill > windowMs) {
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

  let record = memoryStore.get(key);

  if (!record || now - record.lastRefill >= windowMs) {
    pruneAndEnforceLimit(now, windowMs);
    record = { tokens: Math.max(0, limit - 1), lastRefill: now };
    memoryStore.delete(key);
    memoryStore.set(key, record);
    return {
      success: true,
      limit,
      remaining: record.tokens,
      reset: Math.ceil((now + windowMs) / 1000),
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
      reset: Math.ceil((record.lastRefill + windowMs) / 1000),
    };
  }

  return {
    success: false,
    limit,
    remaining: 0,
    reset: Math.ceil((record.lastRefill + windowMs) / 1000),
  };
}

function extractClientKey(keyOrReq: any): string {
  if (typeof keyOrReq === "string") {
    return keyOrReq.slice(0, 128);
  }
  if (keyOrReq?.headers) {
    const realIp = keyOrReq.headers.get("x-real-ip");
    const forwarded = keyOrReq.headers.get("x-forwarded-for");
    const rawIp = realIp || (forwarded ? forwarded.split(",")[0].trim() : "");
    if (rawIp) {
      return rawIp.replace(/[^a-zA-Z0-9.:_-]/g, "").slice(0, 64) || "anonymous_ip";
    }
    return "anonymous_ip";
  }
  return "global_rate_limit";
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
        const count = Number(data?.[0]?.result ?? 1);
        if (Number.isFinite(count) && count > 0) {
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
