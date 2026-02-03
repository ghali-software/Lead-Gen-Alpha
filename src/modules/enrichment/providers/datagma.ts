import axios from "axios";
import { createModuleLogger } from "../../../shared/logger.js";
import { rateLimited } from "../../../shared/rate-limiter.js";
import { RateLimitError, AuthError } from "../../../shared/errors.js";
import type { EnrichedContact } from "../../../shared/types.js";
import type { EnrichmentProvider, EnrichmentParams } from "./base.js";

const log = createModuleLogger("enrichment:datagma");

/**
 * Datagma enrichment provider.
 *
 * Datagma is strong for French B2B data. It finds decision-makers
 * and their direct phone numbers from company domain/name.
 *
 * Pricing: ~0.05-0.10 EUR per lookup.
 * Docs: https://docs.datagma.com/
 */
export class DatagmaProvider implements EnrichmentProvider {
  readonly name = "datagma";
  readonly costPerLookup = 0.08;
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async enrich(params: EnrichmentParams): Promise<EnrichedContact | null> {
    const { businessName, website, country } = params;

    // Datagma works best with a domain
    const domain = website
      ? new URL(website.startsWith("http") ? website : `https://${website}`).hostname
      : undefined;

    if (!domain && !businessName) return null;

    log.debug({ businessName, domain }, "Querying Datagma");

    const result = await rateLimited("datagma", async () => {
      try {
        const res = await axios.get("https://gateway.datagma.net/api/ingress/v2/full", {
          params: {
            apiId: this.apiKey,
            domain: domain || undefined,
            company: !domain ? businessName : undefined,
            country: country || "FR",
            maxResult: 3,
            findPhone: true,
          },
          timeout: 15_000,
        });
        return res.data;
      } catch (err: any) {
        if (err.response?.status === 429) {
          throw new RateLimitError("datagma", 30_000);
        }
        if (err.response?.status === 401) {
          throw new AuthError("datagma");
        }
        return null;
      }
    });

    if (!result?.data?.length) {
      log.debug({ businessName }, "No results from Datagma");
      return null;
    }

    // Find the best contact - prefer CEO/Founder/Owner
    const contacts = result.data;
    const priorityTitles = ["ceo", "fondateur", "founder", "owner", "dirigeant", "gérant", "directeur"];

    const bestContact = contacts.find((c: any) => {
      const title = (c.jobTitle || "").toLowerCase();
      return priorityTitles.some((t) => title.includes(t));
    }) || contacts[0];

    const enriched: EnrichedContact = {
      firstName: bestContact.firstName || undefined,
      lastName: bestContact.lastName || undefined,
      jobTitle: bestContact.jobTitle || undefined,
      email: bestContact.email || undefined,
      mobilePhone: bestContact.phone || bestContact.mobilePhone || undefined,
      linkedinUrl: bestContact.linkedin || undefined,
      enrichmentSource: "datagma",
    };

    log.info(
      { businessName, hasPhone: !!enriched.mobilePhone, hasEmail: !!enriched.email },
      "Datagma enrichment result",
    );

    return enriched.mobilePhone || enriched.email ? enriched : null;
  }
}
