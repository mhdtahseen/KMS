/**
 * Fixed-window rate limiter.
 *
 * Uses Upstash Redis (REST API) when UPSTASH_REDIS_REST_URL and
 * UPSTASH_REDIS_REST_TOKEN are set, so limits are shared across all Vercel
 * instances. Without them it falls back to an in-memory counter, which only
 * holds within one warm serverless instance — better than nothing, but add
 * Upstash for a real limit.
 */

type Result = { allowed: boolean; retryAfterSec: number };

const memory = new Map<string, { count: number; resetAt: number }>();

function memoryHit(key: string, limit: number, windowSec: number): Result {
  const now = Date.now();
  if (memory.size > 5000) {
    for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
  }
  let entry = memory.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowSec * 1000 };
    memory.set(key, entry);
  }
  entry.count += 1;
  return {
    allowed: entry.count <= limit,
    retryAfterSec: Math.ceil((entry.resetAt - now) / 1000),
  };
}

async function upstashHit(
  url: string,
  token: string,
  key: string,
  limit: number,
  windowSec: number
): Promise<Result> {
  const base = url.replace(/\/$/, '');
  const call = async (commands: (string | number)[][]) => {
    const res = await fetch(`${base}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
    const out = (await res.json()) as { result?: number; error?: string }[];
    const failed = out.find((r) => r.error);
    if (failed) throw new Error(`Upstash: ${failed.error}`);
    return out.map((r) => Number(r.result));
  };

  // INCR + TTL; a TTL of -1 means the key has no expiry yet (first hit of
  // the window, or an earlier EXPIRE was lost) — set it so the count resets.
  const [count, ttl] = await call([['INCR', key], ['TTL', key]]);
  let retryAfterSec = ttl;
  if (ttl < 0) {
    await call([['EXPIRE', key, windowSec]]);
    retryAfterSec = windowSec;
  }
  return { allowed: count <= limit, retryAfterSec };
}

export async function rateLimit(
  key: string,
  limit: number,
  windowSec: number
): Promise<Result> {
  // Vercel's Upstash integration names these KV_REST_API_*; Upstash's own
  // console uses UPSTASH_REDIS_REST_*. Accept either.
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (url && token) {
    try {
      return await upstashHit(url, token, `rl:${key}`, limit, windowSec);
    } catch (err) {
      console.error('[rate-limit] Upstash failed, using in-memory fallback:', err);
    }
  }
  return memoryHit(key, limit, windowSec);
}

export function clientIp(headers: Headers): string | null {
  const fwd = headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim() || null;
  return headers.get('x-real-ip');
}
