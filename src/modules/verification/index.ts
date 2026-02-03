import { validatePhone } from "./phone-validator.js";
import { HlrService } from "./hlr.js";
import { getSupabase } from "../../shared/supabase.js";
import { createModuleLogger } from "../../shared/logger.js";
import type { VerificationJobData, WhatsAppStatus } from "../../shared/types.js";

const log = createModuleLogger("verification");

/**
 * Module 3: Verification Service (The Gatekeeper)
 *
 * Pipeline:
 * 1. Validate phone format locally (libphonenumber - free)
 * 2. Normalize to E.164
 * 3. HLR lookup via Telnyx (is it active? mobile or landline?)
 * 4. Check blocklist
 * 5. Route to appropriate outreach channel
 *
 * WhatsApp presence check is deliberately NOT done here:
 * - Bulk wa.me checks get detected and banned
 * - Instead, we assume all active mobiles MAY be on WhatsApp
 * - The outreach module handles delivery failures gracefully
 */
export class VerificationService {
  private hlr: HlrService;

  constructor(telnyxKey: string) {
    this.hlr = new HlrService(telnyxKey);
  }

  /**
   * Verify a lead's phone number and route to the correct outreach channel.
   */
  async verifyLead(job: VerificationJobData): Promise<boolean> {
    const { leadId, phone, country } = job;
    const supabase = getSupabase();

    log.info({ leadId, country }, "Starting verification");

    // Mark as verifying
    await supabase
      .from("leads")
      .update({ stage: "verifying" })
      .eq("id", leadId);

    // Step 1: Local phone validation (free, instant)
    const validation = validatePhone(phone, country);

    if (!validation.isValid || !validation.e164) {
      log.info({ leadId, phone }, "Phone validation failed");
      await supabase
        .from("leads")
        .update({
          stage: "dead",
          phone_valid: false,
          recycle_reason: "invalid_phone_format",
        })
        .eq("id", leadId);
      return false;
    }

    // Step 2: Check blocklist
    const { data: blocked } = await supabase
      .from("blocklist")
      .select("id")
      .eq("phone_e164", validation.e164)
      .maybeSingle();

    if (blocked) {
      log.info({ leadId, phone: validation.e164 }, "Phone is blocklisted");
      await supabase
        .from("leads")
        .update({
          stage: "dead",
          phone_e164: validation.e164,
          phone_valid: true,
          blocklisted: true,
        })
        .eq("id", leadId);
      return false;
    }

    // Step 3: HLR lookup (Telnyx - ~0.004 EUR)
    const hlrResult = await this.hlr.lookup(validation.e164);

    if (!hlrResult.isActive) {
      log.info({ leadId, phone: validation.e164 }, "Phone not active (HLR)");
      await supabase
        .from("leads")
        .update({
          stage: "dead",
          phone_e164: validation.e164,
          phone_type: hlrResult.phoneType,
          phone_carrier: hlrResult.carrier,
          phone_valid: true,
          hlr_active: false,
          recycle_reason: "phone_not_active",
        })
        .eq("id", leadId);
      return false;
    }

    // Step 4: Route based on phone type
    let outreachChannel: "whatsapp" | "call" | "both";
    let stage: string;
    let whatsappStatus: WhatsAppStatus = "unknown";

    if (hlrResult.phoneType === "mobile") {
      // Mobile -> eligible for both WhatsApp and call
      outreachChannel = "both";
      stage = "ready_whatsapp"; // WhatsApp first, call as fallback
      whatsappStatus = "unknown"; // Will be confirmed on first send attempt
    } else if (hlrResult.phoneType === "landline") {
      // Landline -> call only
      outreachChannel = "call";
      stage = "ready_call";
    } else {
      // VoIP or unknown -> try call
      outreachChannel = "call";
      stage = "ready_call";
    }

    // Step 5: Update lead with all verification data
    const { error: updateError } = await supabase
      .from("leads")
      .update({
        stage,
        phone_e164: validation.e164,
        phone_type: hlrResult.phoneType,
        phone_carrier: hlrResult.carrier,
        phone_valid: true,
        hlr_active: true,
        whatsapp_status: whatsappStatus,
        outreach_channel: outreachChannel,
      })
      .eq("id", leadId);

    if (updateError) {
      log.error({ leadId, error: updateError.message }, "Failed to update lead");
      return false;
    }

    log.info(
      {
        leadId,
        phone: validation.e164,
        type: hlrResult.phoneType,
        carrier: hlrResult.carrier,
        channel: outreachChannel,
        stage,
      },
      "Verification complete",
    );

    return true;
  }
}
