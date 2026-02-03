import {
  parsePhoneNumberFromString,
  isValidPhoneNumber,
  PhoneNumber,
} from "libphonenumber-js";
import { createModuleLogger } from "../../shared/logger.js";
import type { PhoneType } from "../../shared/types.js";

const log = createModuleLogger("verification:phone-validator");

export interface PhoneValidationResult {
  isValid: boolean;
  e164: string | null;
  countryCode: string | null;
  numberType: PhoneType;
  /** National format (e.g., "06 12 34 56 78") */
  nationalFormat: string | null;
}

/**
 * Local phone number validation using libphonenumber-js.
 *
 * This runs entirely locally (no API calls, no cost).
 * Validates format, extracts E.164, and determines number type.
 *
 * NOTE: libphonenumber can guess mobile vs landline based on number
 * prefix patterns, but this is NOT 100% reliable (ported numbers,
 * MVNOs, etc.). The HLR lookup in hlr.ts provides definitive carrier data.
 */
export function validatePhone(
  phone: string,
  defaultCountry: string = "FR",
): PhoneValidationResult {
  const empty: PhoneValidationResult = {
    isValid: false,
    e164: null,
    countryCode: null,
    numberType: "unknown",
    nationalFormat: null,
  };

  if (!phone || phone.trim().length < 5) return empty;

  // Clean input
  const cleaned = phone.replace(/[\s\-\.\(\)]/g, "");

  try {
    const parsed: PhoneNumber | undefined = parsePhoneNumberFromString(
      cleaned,
      defaultCountry as any,
    );

    if (!parsed) {
      log.debug({ phone: cleaned }, "Could not parse phone number");
      return empty;
    }

    const valid = parsed.isValid();
    if (!valid) {
      log.debug(
        { phone: cleaned, country: parsed.country },
        "Invalid phone number",
      );
      return { ...empty, isValid: false };
    }

    // Determine type from libphonenumber metadata
    const type = parsed.getType();
    let phoneType: PhoneType = "unknown";
    if (type === "MOBILE" || type === "FIXED_LINE_OR_MOBILE") {
      phoneType = "mobile";
    } else if (type === "FIXED_LINE") {
      phoneType = "landline";
    } else if (type === "VOIP") {
      phoneType = "voip";
    }

    return {
      isValid: true,
      e164: parsed.format("E.164"),
      countryCode: parsed.country || defaultCountry,
      numberType: phoneType,
      nationalFormat: parsed.formatNational(),
    };
  } catch (err) {
    log.debug({ phone: cleaned, error: (err as Error).message }, "Parse error");
    return empty;
  }
}

/**
 * Batch validate multiple phone numbers.
 */
export function validatePhones(
  phones: string[],
  defaultCountry: string = "FR",
): PhoneValidationResult[] {
  return phones.map((p) => validatePhone(p, defaultCountry));
}
