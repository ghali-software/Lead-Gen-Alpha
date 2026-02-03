import axios, { AxiosInstance } from "axios";
import { createModuleLogger } from "../../shared/logger.js";
import { rateLimited } from "../../shared/rate-limiter.js";
import { RateLimitError, AuthError } from "../../shared/errors.js";
import type { RawBusiness } from "../../shared/types.js";

const log = createModuleLogger("acquisition:serpapi");

/**
 * SerpAPI Google Maps client.
 *
 * Secondary data source - used alongside Outscraper to cross-reference
 * and fill gaps. SerpAPI provides Google Maps local results.
 *
 * Pricing: ~$50/month for 5,000 searches.
 * Docs: https://serpapi.com/google-maps-api
 */
export class SerpApiClient {
  private http: AxiosInstance;
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
    this.http = axios.create({
      baseURL: "https://serpapi.com",
      timeout: 30_000,
    });
  }

  /**
   * Search Google Maps local results via SerpAPI.
   */
  async searchBusinesses(
    query: string,
    postalCode: string,
    country: string,
  ): Promise<RawBusiness[]> {
    const searchQuery = `${query} ${postalCode}`;
    log.info({ query: searchQuery, country }, "Fetching from SerpAPI");

    const response = await rateLimited("serpapi", async () => {
      try {
        const res = await this.http.get("/search.json", {
          params: {
            api_key: this.apiKey,
            engine: "google_maps",
            q: searchQuery,
            hl: "fr",
            gl: country.toLowerCase(),
            type: "search",
          },
        });
        return res;
      } catch (err: any) {
        if (err.response?.status === 429) {
          throw new RateLimitError("serpapi", 30_000);
        }
        if (err.response?.status === 401) {
          throw new AuthError("serpapi");
        }
        throw err;
      }
    });

    const results = response.data?.local_results || [];

    const businesses: RawBusiness[] = results.map((item: any) => ({
      name: item.title || "",
      address: item.address || "",
      city: "",
      postalCode,
      country: country.toUpperCase(),
      phone: item.phone || undefined,
      website: item.website || item.link || undefined,
      category: item.type || undefined,
      rating: item.rating ? parseFloat(item.rating) : undefined,
      reviewCount: item.reviews ? parseInt(item.reviews, 10) : undefined,
      googleMapsUrl: item.maps_link || undefined,
      placeId: item.place_id || undefined,
      source: "serpapi" as const,
    }));

    log.info(
      { count: businesses.length, postalCode },
      "Businesses fetched from SerpAPI",
    );
    return businesses;
  }
}
