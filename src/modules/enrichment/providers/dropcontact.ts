import axios from "axios";
import { createModuleLogger } from "../../../shared/logger.js";
import { rateLimited } from "../../../shared/rate-limiter.js";
import { RateLimitError, AuthError } from "../../../shared/errors.js";
import type { EnrichedContact } from "../../../shared/types.js";
import type { EnrichmentProvider, EnrichmentParams } from "./base.js";

const log = createModuleLogger("enrichment:dropcontact");

/**
 * Dropcontact enrichment provider.
 *
 * Dropcontact is a GDPR-compliant French service.
 * Strong for email enrichment and French business data.
 * Can sometimes find phone numbers.
 *
 * Pricing: ~0.03 EUR per lookup.
 * Docs: https://developer.dropcontact.com/
 */
export class DropcontactProvider implements EnrichmentProvider {
  readonly name = "dropcontact";
  readonly costPerLookup = 0.03;
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async enrich(params: EnrichmentParams): Promise<EnrichedContact | null> {
    const { businessName, website, country } = params;

    log.debug({ businessName, website }, "Querying Dropcontact");

    const result = await rateLimited("dropcontact", async () => {
      try {
        const res = await axios.post(
          "https://api.dropcontact.com/batch",
          {
            data: [
              {
                company: businessName,
                website: website || undefined,
                country: country || "FR",
              },
            ],
            seniority: true,
            language: "fr",
          },
          {
            headers: {
              "X-Access-Token": this.apiKey,
              "Content-Type": "application/json",
            },
            timeout: 30_000, // Dropcontact can be slow (async processing)
          },
        );
        return res.data;
      } catch (err: any) {
        if (err.response?.status === 429) {
          throw new RateLimitError("dropcontact", 30_000);
        }
        if (err.response?.status === 401) {
          throw new AuthError("dropcontact");
        }
        return null;
      }
    });

    // Dropcontact returns async results - check if ready
    if (result?.request_id && !result?.data) {
      // Async mode: would need to poll. For simplicity in the waterfall,
      // we'll try the synchronous response first.
      log.debug({ businessName }, "Dropcontact returned async request, skipping");
      return null;
    }

    const contacts = result?.data?.[0];
    if (!contacts) {
      log.debug({ businessName }, "No results from Dropcontact");
      return null;
    }

    const enriched: EnrichedContact = {
      firstName: contacts.first_name || undefined,
      lastName: contacts.last_name || undefined,
      jobTitle: contacts.job_title || undefined,
      email: contacts.email?.find((e: any) => e.is_verified)?.email
        || contacts.email?.[0]?.email
        || undefined,
      mobilePhone: contacts.phone?.mobile || contacts.phone?.direct || undefined,
      linkedinUrl: contacts.linkedin || undefined,
      enrichmentSource: "dropcontact",
    };

    log.info(
      { businessName, hasPhone: !!enriched.mobilePhone, hasEmail: !!enriched.email },
      "Dropcontact enrichment result",
    );

    return enriched.mobilePhone || enriched.email ? enriched : null;
  }
}
