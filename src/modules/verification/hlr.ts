import axios from "axios";
import { createModuleLogger } from "../../shared/logger.js";
import { rateLimited } from "../../shared/rate-limiter.js";
import { getRedis } from "../../shared/redis.js";
import { RateLimitError, AuthError } from "../../shared/errors.js";
import type { PhoneType } from "../../shared/types.js";

const log = createModuleLogger("verification:hlr");

const HLR_CACHE_PREFIX = "hlr:";
const HLR_CACHE_TTL = 7 * 24 * 60 * 60; // 7 days

export interface HlrResult {
  phoneE164: string;
  isActive: boolean;
  phoneType: PhoneType;
  carrier: string | null;
  mcc: string | null;
  mnc: string | null;
  isPorted: boolean;
  isRoaming: boolean;
}

/**
 * HLR Lookup Service using Telnyx.
 *
 * Performs Home Location Register lookups to determine:
 * - Is the number currently active on a network?
 * - Is it a mobile or landline?
 * - Which carrier operates it?
 *
 * Results are cached in Redis for 7 days to minimize costs.
 *
 * Pricing: ~0.004 EUR per lookup.
 * Docs: https://developers.telnyx.com/docs/api/v2/number-lookup
 */
export class HlrService {
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  /**
   * Perform an HLR lookup for a single E.164 phone number.
   */
  async lookup(phoneE164: string): Promise<HlrResult> {
    // Check cache first
    const cached = await this.getCached(phoneE164);
    if (cached) {
      log.debug({ phone: phoneE164 }, "HLR cache hit");
      return cached;
    }

    log.debug({ phone: phoneE164 }, "Performing HLR lookup via Telnyx");

    const result = await rateLimited("telnyx", async () => {
      try {
        const res = await axios.get(
          `https://api.telnyx.com/v2/number_lookup/${encodeURIComponent(phoneE164)}`,
          {
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
            },
            timeout: 10_000,
          },
        );
        return res.data;
      } catch (err: any) {
        if (err.response?.status === 429) {
          throw new RateLimitError("telnyx", 10_000);
        }
        if (err.response?.status === 401) {
          throw new AuthError("telnyx");
        }
        throw err;
      }
    });

    const data = result?.data;
    const carrier = data?.carrier;
    const portability = data?.portability;

    // Determine phone type from carrier info
    let phoneType: PhoneType = "unknown";
    const lineType = carrier?.type?.toLowerCase() || "";
    if (lineType.includes("mobile") || lineType.includes("wireless")) {
      phoneType = "mobile";
    } else if (lineType.includes("landline") || lineType.includes("fixed")) {
      phoneType = "landline";
    } else if (lineType.includes("voip")) {
      phoneType = "voip";
    }

    const hlrResult: HlrResult = {
      phoneE164,
      isActive: data?.valid_number === true,
      phoneType,
      carrier: carrier?.name || null,
      mcc: carrier?.mobile_country_code || null,
      mnc: carrier?.mobile_network_code || null,
      isPorted: portability?.ported_status === "ported",
      isRoaming: false, // Telnyx doesn't provide roaming in basic lookup
    };

    // Cache the result
    await this.setCache(phoneE164, hlrResult);

    log.info(
      {
        phone: phoneE164,
        active: hlrResult.isActive,
        type: hlrResult.phoneType,
        carrier: hlrResult.carrier,
      },
      "HLR lookup complete",
    );

    return hlrResult;
  }

  /**
   * Batch HLR lookup for multiple numbers.
   * Processes sequentially through the rate limiter.
   */
  async lookupBatch(phones: string[]): Promise<HlrResult[]> {
    const results: HlrResult[] = [];
    for (const phone of phones) {
      try {
        const result = await this.lookup(phone);
        results.push(result);
      } catch (err: any) {
        log.warn({ phone, error: err.message }, "HLR lookup failed for number");
        results.push({
          phoneE164: phone,
          isActive: false,
          phoneType: "unknown",
          carrier: null,
          mcc: null,
          mnc: null,
          isPorted: false,
          isRoaming: false,
        });
      }
    }
    return results;
  }

  private async getCached(phone: string): Promise<HlrResult | null> {
    const redis = getRedis();
    const key = `${HLR_CACHE_PREFIX}${phone}`;
    const cached = await redis.get(key);
    if (!cached) return null;
    try {
      return JSON.parse(cached);
    } catch {
      return null;
    }
  }

  private async setCache(phone: string, result: HlrResult): Promise<void> {
    const redis = getRedis();
    const key = `${HLR_CACHE_PREFIX}${phone}`;
    await redis.setex(key, HLR_CACHE_TTL, JSON.stringify(result));
  }
}
