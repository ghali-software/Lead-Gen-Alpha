import { createHash } from "node:crypto";

/**
 * Generate a deduplication key for a business.
 * Uses a normalized hash of (businessName + postalCode + country)
 * to prevent the same business from being processed multiple times.
 */
export function makeDedupKey(
  businessName: string,
  postalCode: string,
  country: string,
): string {
  const normalized = [
    businessName.toLowerCase().trim().replace(/\s+/g, " "),
    postalCode.trim(),
    country.toUpperCase().trim(),
  ].join("|");

  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}
