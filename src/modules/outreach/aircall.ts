import axios, { AxiosInstance } from "axios";
import { getSupabase } from "../../shared/supabase.js";
import { createModuleLogger } from "../../shared/logger.js";
import { rateLimited } from "../../shared/rate-limiter.js";
import { RateLimitError } from "../../shared/errors.js";

const log = createModuleLogger("outreach:aircall");

/**
 * Module 5B: Aircall Integration
 *
 * Pushes verified leads into Aircall as contacts,
 * ready for the sales team to call via the power dialer.
 *
 * Aircall pricing: ~30 EUR/user/month.
 * Docs: https://developer.aircall.io/api-references/
 */
export class AircallService {
  private http: AxiosInstance;

  constructor(apiId: string, apiToken: string) {
    const encoded = Buffer.from(`${apiId}:${apiToken}`).toString("base64");
    this.http = axios.create({
      baseURL: "https://api.aircall.io/v1",
      headers: {
        Authorization: `Basic ${encoded}`,
        "Content-Type": "application/json",
      },
      timeout: 10_000,
    });
  }

  /**
   * Create or update a contact in Aircall for a lead.
   * The sales team can then use the power dialer to call them.
   */
  async createContact(leadId: string): Promise<boolean> {
    const supabase = getSupabase();

    const { data: lead, error: fetchError } = await supabase
      .from("leads")
      .select("*")
      .eq("id", leadId)
      .single();

    if (fetchError || !lead) {
      log.error({ leadId, error: fetchError?.message }, "Lead not found");
      return false;
    }

    if (lead.opted_out || lead.blocklisted) {
      log.info({ leadId }, "Lead opted out or blocklisted, skipping Aircall");
      return false;
    }

    if (!lead.phone_e164) {
      log.warn({ leadId }, "No phone number for Aircall contact");
      return false;
    }

    log.info(
      { leadId, phone: lead.phone_e164, business: lead.business_name },
      "Creating Aircall contact",
    );

    const result = await rateLimited("aircall", async () => {
      try {
        const res = await this.http.post("/contacts", {
          first_name: lead.contact_first_name || lead.business_name,
          last_name: lead.contact_last_name || "",
          company_name: lead.business_name,
          information: [
            `Category: ${lead.category || "N/A"}`,
            `City: ${lead.city || "N/A"}`,
            `Source: Lead Factory`,
            `Lead ID: ${leadId}`,
          ].join(" | "),
          phone_numbers: [
            {
              label: lead.phone_type === "mobile" ? "Mobile" : "Work",
              value: lead.phone_e164,
            },
          ],
          emails: lead.contact_email
            ? [{ label: "Work", value: lead.contact_email }]
            : [],
        });
        return res.data;
      } catch (err: any) {
        if (err.response?.status === 429) {
          throw new RateLimitError("aircall", 30_000);
        }
        // 409 = contact already exists -> update instead
        if (err.response?.status === 409) {
          log.debug({ leadId }, "Contact already exists in Aircall");
          return { contact: { id: "existing" } };
        }
        throw err;
      }
    });

    if (!result) return false;

    // Update lead status
    await supabase
      .from("leads")
      .update({
        stage: "ready_call",
        call_scheduled_at: new Date().toISOString(),
        attempt_count: lead.attempt_count + 1,
        last_attempt_at: new Date().toISOString(),
      })
      .eq("id", leadId);

    log.info(
      { leadId, aircallContactId: result.contact?.id },
      "Aircall contact created",
    );

    // Track cost
    await supabase.from("api_usage").insert({
      provider: "aircall",
      endpoint: "contacts",
      calls_count: 1,
      cost_estimate: 0,
    });

    return true;
  }

  /**
   * Handle Aircall webhook for call outcomes.
   * Call this from the webhook route.
   */
  async handleWebhook(payload: any): Promise<void> {
    const supabase = getSupabase();
    const event = payload.event;
    const data = payload.data;

    if (event !== "call.ended") return;

    const phoneNumber = data?.raw_digits;
    if (!phoneNumber) return;

    // Try to find the lead by phone number
    const { data: lead } = await supabase
      .from("leads")
      .select("id, attempt_count")
      .eq("phone_e164", phoneNumber)
      .in("stage", ["ready_call", "contacted_call"])
      .maybeSingle();

    if (!lead) return;

    const duration = data?.duration || 0;
    const answered = data?.answered_at !== null;
    const voicemail = data?.voicemail !== null;

    let callOutcome: string;
    let newStage: string;

    if (answered && duration > 30) {
      callOutcome = "answered";
      newStage = "replied";
    } else if (voicemail) {
      callOutcome = "voicemail";
      newStage = "contacted_call";
    } else if (!answered) {
      callOutcome = "no_answer";
      newStage = lead.attempt_count >= 3 ? "dead" : "recycled";
    } else {
      callOutcome = "short_call";
      newStage = "contacted_call";
    }

    await supabase
      .from("leads")
      .update({
        stage: newStage,
        call_completed_at: new Date().toISOString(),
        call_outcome: callOutcome,
        attempt_count: lead.attempt_count + 1,
        last_attempt_at: new Date().toISOString(),
        next_attempt_at:
          newStage === "recycled"
            ? new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()
            : null,
      })
      .eq("id", lead.id);

    log.info(
      { leadId: lead.id, callOutcome, duration, newStage },
      "Call outcome processed",
    );
  }
}
