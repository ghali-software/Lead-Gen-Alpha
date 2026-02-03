// ============================================================
// Lead Factory - Core Type Definitions
// ============================================================

/** Pipeline stage a lead is currently in */
export type LeadStage =
  | "acquired"
  | "enriching"
  | "enriched"
  | "verifying"
  | "verified"
  | "ready_whatsapp"
  | "ready_call"
  | "contacted_whatsapp"
  | "contacted_call"
  | "replied"
  | "converted"
  | "dead"
  | "recycled";

/** Phone number type from HLR lookup */
export type PhoneType = "mobile" | "landline" | "voip" | "unknown";

/** WhatsApp reachability status */
export type WhatsAppStatus = "registered" | "not_registered" | "unknown";

/** Outreach channel */
export type OutreachChannel = "whatsapp" | "call" | "both";

/** Raw business data from acquisition (Module 1) */
export interface RawBusiness {
  name: string;
  address?: string;
  city?: string;
  postalCode: string;
  country: string;
  phone?: string;
  website?: string;
  category?: string;
  rating?: number;
  reviewCount?: number;
  googleMapsUrl?: string;
  placeId?: string;
  source: "outscraper" | "serpapi";
}

/** Enriched contact data (Module 2) */
export interface EnrichedContact {
  firstName?: string;
  lastName?: string;
  jobTitle?: string;
  email?: string;
  mobilePhone?: string;
  linkedinUrl?: string;
  enrichmentSource?: string;
}

/** Verified phone result (Module 3) */
export interface VerifiedPhone {
  phoneE164: string;
  phoneType: PhoneType;
  carrier?: string;
  countryCode: string;
  isValid: boolean;
  hlrActive: boolean;
  whatsappStatus: WhatsAppStatus;
  verifiedAt: string;
}

/** Full lead record in the database */
export interface Lead {
  id: string;
  stage: LeadStage;
  priority: number; // 0-100, higher = more priority

  // Business info (Module 1)
  businessName: string;
  address?: string;
  city?: string;
  postalCode: string;
  country: string;
  businessPhone?: string;
  website?: string;
  category?: string;
  rating?: number;
  reviewCount?: number;
  googleMapsUrl?: string;
  placeId?: string;
  acquisitionSource: string;

  // Contact info (Module 2)
  contactFirstName?: string;
  contactLastName?: string;
  contactJobTitle?: string;
  contactEmail?: string;
  contactMobile?: string;
  contactLinkedin?: string;
  enrichmentSource?: string;

  // Verification (Module 3)
  phoneE164?: string;
  phoneType?: PhoneType;
  phoneCarrier?: string;
  phoneValid?: boolean;
  hlrActive?: boolean;
  whatsappStatus?: WhatsAppStatus;

  // Outreach (Module 5)
  outreachChannel?: OutreachChannel;
  whatsappMessageId?: string;
  whatsappSentAt?: string;
  whatsappDeliveredAt?: string;
  whatsappReadAt?: string;
  callScheduledAt?: string;
  callCompletedAt?: string;
  callOutcome?: string;

  // Recycling
  attemptCount: number;
  lastAttemptAt?: string;
  nextAttemptAt?: string;
  recycleReason?: string;

  // Opt-out / compliance
  optedOut: boolean;
  optOutAt?: string;
  blocklisted: boolean;

  // Timestamps
  createdAt: string;
  updatedAt: string;

  // Deduplication
  dedupKey: string; // hash of (businessName + postalCode + country)
}

/** Campaign definition */
export interface Campaign {
  id: string;
  name: string;
  postalCodes: string[];
  categories: string[];
  country: string;
  active: boolean;
  maxLeadsPerDay: number;
  whatsappTemplateId?: string;
  createdAt: string;
}

/** Queue job payloads */
export interface AcquisitionJobData {
  campaignId: string;
  postalCode: string;
  category?: string;
  country: string;
}

export interface EnrichmentJobData {
  leadId: string;
}

export interface VerificationJobData {
  leadId: string;
  phone: string;
  country: string;
}

export interface OutreachJobData {
  leadId: string;
  channel: OutreachChannel;
  templateId?: string;
}

export interface RecycleJobData {
  leadId: string;
  reason: string;
}
