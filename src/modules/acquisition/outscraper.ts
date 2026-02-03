import axios, { AxiosInstance } from "axios";
import { createModuleLogger } from "../../shared/logger.js";
import { rateLimited } from "../../shared/rate-limiter.js";
import { RateLimitError, AuthError } from "../../shared/errors.js";
import type { RawBusiness } from "../../shared/types.js";

const log = createModuleLogger("acquisition:outscraper");

/**
 * Outscraper Google Maps API client.
 *
 * Uses the Outscraper API to fetch businesses by postal code and category.
 * This avoids direct scraping - Outscraper handles proxies, anti-bot, etc.
 *
 * Pricing: ~$2 per 1,000 results.
 * Docs: https://outscraper.com/google-maps-scraper/
 */
export class OutscraperClient {
  private http: AxiosInstance;

  constructor(apiKey: string) {
    this.http = axios.create({
      baseURL: "https://api.app.outscraper.com",
      headers: { "X-API-KEY": apiKey },
      timeout: 60_000,
    });
  }

  /**
   * Search Google Maps businesses by query and location.
   * @param query - Search query (e.g., "restaurant", "plombier")
   * @param postalCode - Postal code to search in
   * @param country - Country code (e.g., "FR")
   * @param limit - Max results to return (default 100)
   */
  async searchBusinesses(
    query: string,
    postalCode: string,
    country: string,
    limit: number = 100,
  ): Promise<RawBusiness[]> {
    const locationQuery = `${query}, ${postalCode}, ${country}`;
    log.info({ query: locationQuery, limit }, "Fetching businesses from Outscraper");

    const response = await rateLimited("outscraper", async () => {
      try {
        const res = await this.http.get("/maps/search-v3", {
          params: {
            query: locationQuery,
            limit,
            language: "fr",
            region: country.toLowerCase(),
            async: false,
          },
        });
        return res;
      } catch (err: any) {
        if (err.response?.status === 429) {
          throw new RateLimitError("outscraper", 60_000);
        }
        if (err.response?.status === 401 || err.response?.status === 403) {
          throw new AuthError("outscraper");
        }
        throw err;
      }
    });

    const results = response.data?.data?.[0] || [];

    const businesses: RawBusiness[] = results.map((item: any) => ({
      name: item.name || "",
      address: item.full_address || item.address || "",
      city: item.city || "",
      postalCode: item.postal_code || postalCode,
      country: country.toUpperCase(),
      phone: item.phone || undefined,
      website: item.site || item.website || undefined,
      category: item.category || item.type || undefined,
      rating: item.rating ? parseFloat(item.rating) : undefined,
      reviewCount: item.reviews ? parseInt(item.reviews, 10) : undefined,
      googleMapsUrl: item.google_maps_url || undefined,
      placeId: item.place_id || undefined,
      source: "outscraper" as const,
    }));

    log.info(
      { count: businesses.length, postalCode },
      "Businesses fetched from Outscraper",
    );
    return businesses;
  }
}
