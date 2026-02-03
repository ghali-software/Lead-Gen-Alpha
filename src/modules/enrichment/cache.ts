import { getRedis } from "../../shared/redis.js";
import { createModuleLogger } from "../../shared/logger.js";
import type { EnrichedContact } from "../../shared/types.js";

const log = createModuleLogger("enrichment:cache");

const CACHE_PREFIX = "enrich:";
const CACHE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

/**
 * Enrichment cache using Redis.
 *
 * Caches enrichment results per (provider, domain/businessName) to avoid
 * re-querying APIs for the same company. TTL = 30 days.
 */
export class EnrichmentCache {
  private makeKey(provider: string, identifier: string): string {
    return `${CACHE_PREFIX}${provider}:${identifier.toLowerCase().trim()}`;
  }

  /**
   * Get cached enrichment result.
   * Returns null if not cached.
   */
  async get(
    provider: string,
    identifier: string,
  ): Promise<EnrichedContact | null> {
    const redis = getRedis();
    const key = this.makeKey(provider, identifier);
    const cached = await redis.get(key);

    if (!cached) return null;

    try {
      const parsed = JSON.parse(cached);
      log.debug({ provider, identifier }, "Cache hit");
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Store enrichment result in cache.
   * Also caches "not found" results (as empty object) to avoid re-querying.
   */
  async set(
    provider: string,
    identifier: string,
    result: EnrichedContact | null,
  ): Promise<void> {
    const redis = getRedis();
    const key = this.makeKey(provider, identifier);

    // Store null results as empty JSON to remember "not found"
    const value = JSON.stringify(result || {});
    await redis.setex(key, CACHE_TTL_SECONDS, value);

    log.debug({ provider, identifier, hasResult: !!result }, "Cache set");
  }

  /**
   * Check if a result is cached (including "not found" entries).
   */
  async has(provider: string, identifier: string): Promise<boolean> {
    const redis = getRedis();
    const key = this.makeKey(provider, identifier);
    return (await redis.exists(key)) === 1;
  }
}
