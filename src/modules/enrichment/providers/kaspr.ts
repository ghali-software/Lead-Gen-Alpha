import axios from "axios";
import { createModuleLogger } from "../../../shared/logger.js";
import { rateLimited } from "../../../shared/rate-limiter.js";
import { RateLimitError, AuthError } from "../../../shared/errors.js";
import type { EnrichedContact } from "../../../shared/types.js";
import type { EnrichmentProvider, EnrichmentParams } from "./base.js";

const log = createModuleLogger("enrichment:kaspr");

/**
 * Kaspr enrichment provider.
 *
 * Kaspr is specialized in finding phone numbers (especially mobiles)
 * for B2B contacts. Very strong in European markets.
 *
 * Pricing: ~0.05 EUR per lookup (phone credit).
 * Docs: https://developers.kaspr.io/
 */
export class KasprProvider implements EnrichmentProvider {
  readonly name = "kaspr";
  readonly costPerLookup = 0.05;
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async enrich(params: EnrichmentParams): Promise<EnrichedContact | null> {
    const { businessName, website } = params;

    const domain = website
      ? new URL(website.startsWith("http") ? website : `https://${website}`).hostname
      : undefined;

    if (!domain) {
      log.debug({ businessName }, "Kaspr requires a domain, skipping");
      return null;
    }

    log.debug({ businessName, domain }, "Querying Kaspr");

    const result = await rateLimited("kaspr", async () => {
      try {
        const res = await axios.post(
          "https://api.kaspr.io/api/v1/company/people",
          {
            domain,
            limit: 5,
            seniority: ["owner", "cxo", "director"],
          },
          {
            headers: {
              "X-API-Key": this.apiKey,
              "Content-Type": "application/json",
            },
            timeout: 15_000,
          },
        );
        return res.data;
      } catch (err: any) {
        if (err.response?.status === 429) {
          throw new RateLimitError("kaspr", 60_000);
        }
        if (err.response?.status === 401 || err.response?.status === 403) {
          throw new AuthError("kaspr");
        }
        return null;
      }
    });

    if (!result?.people?.length) {
      log.debug({ businessName }, "No results from Kaspr");
      return null;
    }

    // Find the first contact with a phone number
    const contactWithPhone = result.people.find(
      (p: any) => p.phones?.length > 0,
    );
    const bestContact = contactWithPhone || result.people[0];

    // Prefer mobile numbers over landline
    const phones: any[] = bestContact.phones || [];
    const mobilePhone =
      phones.find((p: any) => p.type === "mobile")?.number ||
      phones[0]?.number ||
      undefined;

    const enriched: EnrichedContact = {
      firstName: bestContact.firstName || undefined,
      lastName: bestContact.lastName || undefined,
      jobTitle: bestContact.title || undefined,
      email: bestContact.emails?.[0]?.email || undefined,
      mobilePhone,
      linkedinUrl: bestContact.linkedinUrl || undefined,
      enrichmentSource: "kaspr",
    };

    log.info(
      { businessName, hasPhone: !!enriched.mobilePhone },
      "Kaspr enrichment result",
    );

    return enriched.mobilePhone || enriched.email ? enriched : null;
  }
}
