import type { EnrichedContact } from "../../../shared/types.js";

/**
 * Base interface for all enrichment providers.
 * Each provider must implement the `enrich` method that takes
 * business info and returns enriched contact data.
 */
export interface EnrichmentProvider {
  /** Unique name of this provider (used for logging and cache keys) */
  readonly name: string;

  /** Cost per lookup in EUR (for budget tracking) */
  readonly costPerLookup: number;

  /**
   * Attempt to enrich a business with decision-maker contact info.
   * Returns null if no data found.
   */
  enrich(params: EnrichmentParams): Promise<EnrichedContact | null>;
}

export interface EnrichmentParams {
  businessName: string;
  website?: string;
  businessPhone?: string;
  city?: string;
  country: string;
}
