import { GalleryServiceError } from './errors.mjs'
import { resolveRateLimits } from './limits.mjs'

/**
 * Bounded fixed-window rate limiter enforcing both IP and actor buckets per route tier.
 * Keeps total tracked buckets capped so high-cardinality keys cannot exhaust memory.
 */
export class GalleryRateLimiter {
  /**
   * @param {Parameters<typeof resolveRateLimits>[0]} [overrides]
   * @param {() => number} [nowFn]
   */
  constructor(overrides = {}, nowFn = () => Date.now()) {
    this.config = resolveRateLimits(overrides)
    this.nowFn = nowFn
    /** @type {Map<string, { count: number, resetAt: number }>} */
    this.buckets = new Map()
  }

  /**
   * @param {'read' | 'publish' | 'report' | 'moderate' | 'delete'} tier
   * @param {{ ipKey: string, actorKey?: string }} keys
   * @returns {{ limit: number, remaining: number, resetAt: number }}
   */
  consume(tier, keys) {
    const rule = this.config[tier]
    const now = this.nowFn()
    this.evictIfNeeded(now)

    const ipResult = this.hit(`ip:${tier}:${keys.ipKey}`, rule.maxPerIp, rule.windowMs, now)
    if (!ipResult.allowed) {
      throw new GalleryServiceError(
        'rate-limited',
        429,
        `Rate limit exceeded for ${tier} requests. Please wait before trying again.`,
        { retryAfterMs: Math.max(1000, ipResult.resetAt - now) },
      )
    }

    if (keys.actorKey) {
      const actorResult = this.hit(`actor:${tier}:${keys.actorKey}`, rule.maxPerActor, rule.windowMs, now)
      if (!actorResult.allowed) {
        throw new GalleryServiceError(
          'rate-limited',
          429,
          `Rate limit exceeded for ${tier} requests. Please wait before trying again.`,
          { retryAfterMs: Math.max(1000, actorResult.resetAt - now) },
        )
      }
      return {
        limit: Math.min(rule.maxPerIp, rule.maxPerActor),
        remaining: Math.min(ipResult.remaining, actorResult.remaining),
        resetAt: Math.max(ipResult.resetAt, actorResult.resetAt),
      }
    }

    return {
      limit: rule.maxPerIp,
      remaining: ipResult.remaining,
      resetAt: ipResult.resetAt,
    }
  }

  /**
   * @param {string} key
   * @param {number} limit
   * @param {number} windowMs
   * @param {number} now
   */
  hit(key, limit, windowMs, now) {
    const existing = this.buckets.get(key)
    if (!existing || now >= existing.resetAt) {
      const entry = { count: 1, resetAt: now + windowMs }
      this.buckets.set(key, entry)
      return { allowed: true, remaining: Math.max(0, limit - 1), resetAt: entry.resetAt }
    }
    if (existing.count >= limit) {
      return { allowed: false, remaining: 0, resetAt: existing.resetAt }
    }
    existing.count += 1
    // Touch key order so eviction drops stalest entries first.
    this.buckets.delete(key)
    this.buckets.set(key, existing)
    return { allowed: true, remaining: Math.max(0, limit - existing.count), resetAt: existing.resetAt }
  }

  /**
   * @param {number} now
   */
  evictIfNeeded(now) {
    if (this.buckets.size < this.config.maxBuckets) return
    for (const [key, entry] of this.buckets) {
      if (now >= entry.resetAt) {
        this.buckets.delete(key)
      }
    }
    while (this.buckets.size >= this.config.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value
      if (oldestKey === undefined) break
      this.buckets.delete(oldestKey)
    }
  }
}
