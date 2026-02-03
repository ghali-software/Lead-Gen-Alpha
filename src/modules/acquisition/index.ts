import { OutscraperClient } from "./outscraper.js";
import { SerpApiClient } from "./serpapi.js";
import { getSupabase } from "../../shared/supabase.js";
import { makeDedupKey } from "../../shared/dedup.js";
import { createModuleLogger } from "../../shared/logger.js";
import type { RawBusiness, AcquisitionJobData } from "../../shared/types.js";

const log = createModuleLogger("acquisition");

/**
 * Module 1: Acquisition Service
 *
 * Fetches businesses from external APIs (Outscraper + SerpAPI),
 * deduplicates them, and inserts new leads into Supabase with stage='acquired'.
 */
export class AcquisitionService {
  private outscraper: OutscraperClient;
  private serpapi: SerpApiClient;

  constructor(outscraperKey: string, serpapiKey: string) {
    this.outscraper = new OutscraperClient(outscraperKey);
    this.serpapi = new SerpApiClient(serpapiKey);
  }

  /**
   * Run acquisition for a given campaign job.
   * Returns the number of new leads inserted.
   */
  async acquire(job: AcquisitionJobData): Promise<number> {
    const { postalCode, category, country } = job;
    const query = category || "entreprise";

    log.info({ postalCode, category, country }, "Starting acquisition");

    // Fetch from both sources in parallel
    const [outscraperResults, serpapiResults] = await Promise.allSettled([
      this.outscraper.searchBusinesses(query, postalCode, country),
      this.serpapi.searchBusinesses(query, postalCode, country),
    ]);

    const allBusinesses: RawBusiness[] = [];

    if (outscraperResults.status === "fulfilled") {
      allBusinesses.push(...outscraperResults.value);
    } else {
      log.warn(
        { error: outscraperResults.reason?.message },
        "Outscraper fetch failed, continuing with SerpAPI only",
      );
    }

    if (serpapiResults.status === "fulfilled") {
      allBusinesses.push(...serpapiResults.value);
    } else {
      log.warn(
        { error: serpapiResults.reason?.message },
        "SerpAPI fetch failed, continuing with Outscraper only",
      );
    }

    if (allBusinesses.length === 0) {
      log.warn({ postalCode }, "No businesses found from any source");
      return 0;
    }

    // Deduplicate within the batch
    const dedupMap = new Map<string, RawBusiness>();
    for (const biz of allBusinesses) {
      const key = makeDedupKey(biz.name, biz.postalCode, biz.country);
      if (!dedupMap.has(key)) {
        dedupMap.set(key, biz);
      }
    }

    const uniqueBusinesses = Array.from(dedupMap.entries());
    log.info(
      { total: allBusinesses.length, unique: uniqueBusinesses.length },
      "Deduplication complete",
    );

    // Insert into Supabase, skipping existing dedup_keys
    const supabase = getSupabase();
    let inserted = 0;

    // Process in batches of 50 to avoid hitting Supabase limits
    const batchSize = 50;
    for (let i = 0; i < uniqueBusinesses.length; i += batchSize) {
      const batch = uniqueBusinesses.slice(i, i + batchSize);

      const rows = batch.map(([dedupKey, biz]) => ({
        stage: "acquired",
        priority: calculateInitialPriority(biz),
        business_name: biz.name,
        address: biz.address,
        city: biz.city,
        postal_code: biz.postalCode,
        country: biz.country,
        business_phone: biz.phone,
        website: biz.website,
        category: biz.category,
        rating: biz.rating,
        review_count: biz.reviewCount,
        google_maps_url: biz.googleMapsUrl,
        place_id: biz.placeId,
        acquisition_source: biz.source,
        dedup_key: dedupKey,
        attempt_count: 0,
        opted_out: false,
        blocklisted: false,
      }));

      // upsert with ON CONFLICT DO NOTHING on dedup_key
      const { data, error } = await supabase
        .from("leads")
        .upsert(rows, { onConflict: "dedup_key", ignoreDuplicates: true })
        .select("id");

      if (error) {
        log.error({ error: error.message, batch: i }, "Supabase insert error");
        continue;
      }

      inserted += data?.length || 0;
    }

    log.info(
      { inserted, postalCode, campaignId: job.campaignId },
      "Acquisition complete",
    );

    // Track API usage
    await supabase.from("api_usage").insert([
      {
        provider: "outscraper",
        endpoint: "maps/search-v3",
        calls_count: 1,
        cost_estimate: (outscraperResults.status === "fulfilled"
          ? outscraperResults.value.length
          : 0) * 0.002,
      },
      {
        provider: "serpapi",
        endpoint: "search.json",
        calls_count: 1,
        cost_estimate: 0.01,
      },
    ]);

    return inserted;
  }
}

/**
 * Calculate initial priority score based on business signals.
 * Higher rating + more reviews = higher priority.
 * Businesses with a website get a boost (more established).
 */
function calculateInitialPriority(biz: RawBusiness): number {
  let score = 50;

  if (biz.rating && biz.rating >= 4.0) score += 10;
  if (biz.rating && biz.rating >= 4.5) score += 5;
  if (biz.reviewCount && biz.reviewCount >= 10) score += 10;
  if (biz.reviewCount && biz.reviewCount >= 50) score += 5;
  if (biz.website) score += 10;
  if (biz.phone) score += 5;

  return Math.min(score, 100);
}
