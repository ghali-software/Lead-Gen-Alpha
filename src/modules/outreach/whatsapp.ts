import axios, { AxiosInstance } from "axios";
import { getSupabase } from "../../shared/supabase.js";
import { createModuleLogger } from "../../shared/logger.js";
import { rateLimited } from "../../shared/rate-limiter.js";
import { RateLimitError } from "../../shared/errors.js";
import { addRecycleJob } from "../orchestration/queues.js";

const log = createModuleLogger("outreach:whatsapp");

/**
 * Module 5A: WhatsApp Business API Service (via 360dialog BSP)
 *
 * Uses the official WhatsApp Business API through a BSP (Business Solution Provider).
 * This is the ONLY safe way to send WhatsApp messages at scale:
 * - Templates are pre-approved by Meta
 * - Quality rating is monitored
 * - No risk of number bans (if templates are respected)
 *
 * 360dialog pricing: ~50 EUR/month + ~0.04-0.07 EUR per message.
 * Docs: https://docs.360dialog.com/
 *
 * IMPORTANT: Never use unofficial WhatsApp Web automation.
 * Meta detects and permanently bans numbers within 24-72h.
 */
export class WhatsAppService {
  private http: AxiosInstance;

  constructor(apiKey: string, baseUrl: string) {
    this.http = axios.create({
      baseURL: baseUrl,
      headers: {
        "D360-API-KEY": apiKey,
        "Content-Type": "application/json",
      },
      timeout: 15_000,
    });
  }

  /**
   * Send a pre-approved WhatsApp template message to a lead.
   *
   * @param leadId - Lead UUID
   * @param templateId - Optional template name override
   */
  async sendTemplate(leadId: string, templateId?: string): Promise<boolean> {
    const supabase = getSupabase();

    // Fetch lead data
    const { data: lead, error: fetchError } = await supabase
      .from("leads")
      .select("*")
      .eq("id", leadId)
      .single();

    if (fetchError || !lead) {
      log.error({ leadId, error: fetchError?.message }, "Lead not found");
      return false;
    }

    // Safety checks
    if (lead.opted_out || lead.blocklisted) {
      log.info({ leadId }, "Lead opted out or blocklisted, skipping WhatsApp");
      return false;
    }

    if (!lead.phone_e164) {
      log.warn({ leadId }, "No E.164 phone number, cannot send WhatsApp");
      return false;
    }

    // Remove the "+" prefix for WhatsApp API
    const waNumber = lead.phone_e164.replace("+", "");
    const template = templateId || "lead_intro";

    log.info({ leadId, phone: lead.phone_e164, template }, "Sending WhatsApp template");

    const result = await rateLimited("whatsapp", async () => {
      try {
        const res = await this.http.post("/messages", {
          messaging_product: "whatsapp",
          to: waNumber,
          type: "template",
          template: {
            name: template,
            language: { code: "fr" },
            components: [
              {
                type: "body",
                parameters: [
                  {
                    type: "text",
                    text: lead.contact_first_name || lead.business_name,
                  },
                ],
              },
            ],
          },
        });
        return res.data;
      } catch (err: any) {
        if (err.response?.status === 429) {
          throw new RateLimitError("whatsapp", 60_000);
        }
        // WhatsApp-specific errors
        const waError = err.response?.data?.errors?.[0];
        if (waError) {
          log.warn(
            {
              leadId,
              errorCode: waError.code,
              errorTitle: waError.title,
              errorDetail: waError.details,
            },
            "WhatsApp API error",
          );

          // If the number is not on WhatsApp, route to call
          if (waError.code === 131026 || waError.code === 131047) {
            await supabase
              .from("leads")
              .update({
                stage: "ready_call",
                whatsapp_status: "not_registered",
                outreach_channel: "call",
              })
              .eq("id", leadId);
            return null;
          }
        }
        throw err;
      }
    });

    if (!result) return false;

    // Update lead with message tracking
    const messageId = result.messages?.[0]?.id;
    await supabase
      .from("leads")
      .update({
        stage: "contacted_whatsapp",
        whatsapp_message_id: messageId,
        whatsapp_sent_at: new Date().toISOString(),
        whatsapp_status: "registered",
        attempt_count: lead.attempt_count + 1,
        last_attempt_at: new Date().toISOString(),
      })
      .eq("id", leadId);

    // Schedule follow-up: if no reply in 3 days, recycle to call
    await addRecycleJob(
      { leadId, reason: "no_whatsapp_reply" },
      3 * 24 * 60 * 60 * 1000, // 3 days
    );

    log.info(
      { leadId, messageId, phone: lead.phone_e164 },
      "WhatsApp message sent",
    );

    // Track cost
    await supabase.from("api_usage").insert({
      provider: "whatsapp_360dialog",
      endpoint: "messages",
      calls_count: 1,
      cost_estimate: 0.05, // ~0.04-0.07 EUR per message
    });

    return true;
  }

  /**
   * Handle incoming WhatsApp webhook events (delivery, read, replies).
   * Call this from the webhook route.
   */
  async handleWebhook(payload: any): Promise<void> {
    const statuses = payload?.entry?.[0]?.changes?.[0]?.value?.statuses;
    const messages = payload?.entry?.[0]?.changes?.[0]?.value?.messages;

    if (statuses) {
      for (const status of statuses) {
        await this.handleStatusUpdate(status);
      }
    }

    if (messages) {
      for (const message of messages) {
        await this.handleIncomingMessage(message);
      }
    }
  }

  private async handleStatusUpdate(status: any): Promise<void> {
    const supabase = getSupabase();
    const messageId = status.id;
    const statusType = status.status; // sent, delivered, read, failed

    const updates: Record<string, any> = {};

    if (statusType === "delivered") {
      updates.whatsapp_delivered_at = new Date(
        parseInt(status.timestamp) * 1000,
      ).toISOString();
    } else if (statusType === "read") {
      updates.whatsapp_read_at = new Date(
        parseInt(status.timestamp) * 1000,
      ).toISOString();
    } else if (statusType === "failed") {
      log.warn({ messageId, errors: status.errors }, "WhatsApp delivery failed");
      updates.stage = "ready_call"; // Fallback to call
      updates.outreach_channel = "call";
    }

    if (Object.keys(updates).length > 0) {
      await supabase
        .from("leads")
        .update(updates)
        .eq("whatsapp_message_id", messageId);
    }
  }

  private async handleIncomingMessage(message: any): Promise<void> {
    const supabase = getSupabase();
    const from = `+${message.from}`;
    const text = message.text?.body?.toLowerCase() || "";

    // Check for opt-out keywords
    const optOutKeywords = ["stop", "arreter", "arrêter", "desabonner", "désabonner", "non merci"];
    if (optOutKeywords.some((kw) => text.includes(kw))) {
      log.info({ from }, "Opt-out received via WhatsApp");

      // Add to blocklist
      await supabase.from("blocklist").upsert(
        { phone_e164: from, reason: "whatsapp_opt_out" },
        { onConflict: "phone_e164" },
      );

      // Update all leads with this number
      await supabase
        .from("leads")
        .update({ opted_out: true, opt_out_at: new Date().toISOString() })
        .eq("phone_e164", from);

      return;
    }

    // Mark lead as replied
    await supabase
      .from("leads")
      .update({ stage: "replied" })
      .eq("phone_e164", from)
      .in("stage", ["contacted_whatsapp"]);

    log.info({ from, text: text.slice(0, 50) }, "Incoming WhatsApp message");
  }
}
