/**
 * Best-effort in-process sliding-window limiter for login attempts (P07). The gateway,
 * Supabase Auth and Cloudflare WAF enforce the authoritative limits; this blocks
 * trivial brute force against a single instance and drives the lockout UX.
 */
export interface Limiter {
  hit(key: string, now?: number): { allowed: boolean; retryAfterS: number; remaining: number };
  reset(key: string): void;
}

export function createLimiter(max: number, windowMs: number): Limiter {
  const hits = new Map<string, number[]>();
  return {
    hit(key, now = Date.now()) {
      const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (arr.length >= max) {
        hits.set(key, arr);
        return { allowed: false, retryAfterS: Math.ceil((windowMs - (now - arr[0]!)) / 1000), remaining: 0 };
      }
      arr.push(now);
      hits.set(key, arr);
      if (hits.size > 10_000) {
        const first = hits.keys().next().value;
        if (first !== undefined) hits.delete(first);
      }
      return { allowed: true, retryAfterS: 0, remaining: max - arr.length };
    },
    reset(key) {
      hits.delete(key);
    },
  };
}
