import { createModuleLogger } from "../../shared/logger.js";
import { getSupabase } from "../../shared/supabase.js";
import { EnrichmentCache } from "./cache.js";
import type { EnrichmentProvider, EnrichmentParams } from "./providers/base.js";
import type { EnrichedContact } from "../../shared/types.js";

const log = createModuleLogger("enrichment:waterfall");

/**
 * Waterfall Enrichment Engine (Module 2 - Core)
 *
 * Tries each enrichment provider in order until one returns
 * a result with a mobile phone number. If none succeed with a phone,
 * falls back to the best partial result (email at minimum).
 *
 * Order: Datagma -> Kaspr -> Dropcontact
 *
 * Features:
 * - Redis cache per (provider, domain) to avoid redundant API calls
 * - Circuit breaker: if a provider fails 3x in a row, skip it for 5 min
 * - Cost tracking per provider
 */
export class WaterfallEngine {
  private providers: EnrichmentProvider[];
  private cache: EnrichmentCache;
  private failureCounts: Map<string, { count: number; backoffUntil: number }>;

  constructor(providers: EnrichmentProvider[]) {
    this.providers = providers;
    this.cache = new EnrichmentCache();
    this.failureCounts = new Map();
  }

  /**
   * Enrich a lead through the waterfall.
   * Returns the best enrichment result, or null if all providers fail.
   */
  async enrich(
    leadId: string,
    params: EnrichmentParams,
  ): Promise<EnrichedContact | null> {
    const identifier = params.website || params.businessName;
    let bestPartialResult: EnrichedContact | null = null;

    log.info(
      { leadId, businessName: params.businessName, providers: this.providers.length },
      "Starting waterfall enrichment",
    );

    for (const provider of this.providers) {
      // Check circuit breaker
      if (this.isCircuitOpen(provider.name)) {
        log.debug({ provider: provider.name }, "Circuit breaker open, skipping");
        continue;
      }

      // Check cache first
      const cached = await this.cache.get(provider.name, identifier);
      if (cached) {
        // Cached "not found" (empty object)
        if (!cached.mobilePhone && !cached.email) {
          log.debug({ provider: provider.name }, "Cached empty result, skipping");
          continue;
        }
        // Cached valid result with phone -> done
        if (cached.mobilePhone) {
          log.info(
            { leadId, provider: provider.name, source: "cache" },
            "Phone found in cache",
          );
          return cached;
        }
        // Cached result without phone -> keep as partial, try next
        if (!bestPartialResult) bestPartialResult = cached;
        continue;
      }

      // Call the provider
      try {
        const result = await provider.enrich(params);

        // Cache the result (even if null)
        await this.cache.set(provider.name, identifier, result);

        // Track cost
        await this.trackCost(provider.name, provider.costPerLookup);

        // Reset failure count on success
        this.failureCounts.delete(provider.name);

        if (!result) {
          log.debug({ provider: provider.name, leadId }, "No result from provider");
          continue;
        }

        // If we got a mobile phone -> waterfall complete
        if (result.mobilePhone) {
          log.info(
            { leadId, provider: provider.name },
            "Mobile phone found, waterfall complete",
          );
          return result;
        }

        // Partial result (email but no phone) -> save and continue
        if (!bestPartialResult || (result.email && !bestPartialResult.email)) {
          bestPartialResult = result;
        }
      } catch (error: any) {
        log.warn(
          { provider: provider.name, error: error.message, leadId },
          "Provider failed",
        );
        this.recordFailure(provider.name);
      }
    }

    // No provider found a mobile phone
    if (bestPartialResult) {
      log.info(
        { leadId, source: bestPartialResult.enrichmentSource },
        "No mobile found, returning best partial result",
      );
    } else {
      log.info({ leadId }, "Waterfall exhausted, no results from any provider");
    }

    return bestPartialResult;
  }

  /**
   * Check if a provider's circuit breaker is open (too many recent failures).
   */
  private isCircuitOpen(provider: string): boolean {
    const state = this.failureCounts.get(provider);
    if (!state) return false;
    if (state.count >= 3 && Date.now() < state.backoffUntil) return true;
    if (Date.now() >= state.backoffUntil) {
      // Reset after backoff period
      this.failureCounts.delete(provider);
      return false;
    }
    return false;
  }

  /**
   * Record a provider failure for circuit breaker logic.
   */
  private recordFailure(provider: string): void {
    const state = this.failureCounts.get(provider) || { count: 0, backoffUntil: 0 };
    state.count += 1;
    if (state.count >= 3) {
      state.backoffUntil = Date.now() + 5 * 60_000; // 5 minutes backoff
      log.warn(
        { provider, backoffMinutes: 5 },
        "Circuit breaker opened",
      );
    }
    this.failureCounts.set(provider, state);
  }

  /**
   * Track API usage cost in Supabase.
   */
  private async trackCost(provider: string, cost: number): Promise<void> {
    try {
      const supabase = getSupabase();
      await supabase.from("api_usage").insert({
        provider,
        endpoint: "enrichment",
        calls_count: 1,
        cost_estimate: cost,
      });
    } catch {
      // Non-critical, don't fail the enrichment
    }
  }
}
