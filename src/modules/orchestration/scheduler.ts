import { CronJob } from "cron";
import { getSupabase } from "../../shared/supabase.js";
import { createModuleLogger } from "../../shared/logger.js";
import {
  addAcquisitionJob,
  addEnrichmentJob,
  addVerificationJob,
  addOutreachJob,
} from "./queues.js";

const log = createModuleLogger("orchestration:scheduler");

/**
 * Scheduler - The Clock of the Lead Factory
 *
 * Runs cron jobs that:
 * 1. Trigger acquisition for active campaigns
 * 2. Move leads through the pipeline by pushing them into queues
 * 3. Handle recycling of stale leads
 *
 * This replaces the need for Supabase pg_cron for pipeline orchestration,
 * keeping the logic in the application layer where it's easier to debug.
 */
export class Scheduler {
  private jobs: CronJob[] = [];

  /**
   * Start all scheduled jobs.
   */
  start(): void {
    // === Every 30 minutes: Trigger acquisition for active campaigns ===
    this.addJob("*/30 * * * *", "campaign-acquisition", async () => {
      const supabase = getSupabase();

      const { data: campaigns } = await supabase
        .from("campaigns")
        .select("*")
        .eq("active", true);

      if (!campaigns?.length) return;

      for (const campaign of campaigns) {
        for (const postalCode of campaign.postal_codes) {
          for (const category of campaign.categories.length > 0
            ? campaign.categories
            : [""]) {
            await addAcquisitionJob({
              campaignId: campaign.id,
              postalCode,
              category: category || undefined,
              country: campaign.country,
            });
          }
        }
      }

      log.info(
        { campaigns: campaigns.length },
        "Acquisition jobs scheduled for active campaigns",
      );
    });

    // === Every 2 minutes: Push acquired leads to enrichment ===
    this.addJob("*/2 * * * *", "push-to-enrichment", async () => {
      const supabase = getSupabase();

      const { data: leads } = await supabase
        .from("leads")
        .select("id")
        .eq("stage", "acquired")
        .eq("opted_out", false)
        .eq("blocklisted", false)
        .order("priority", { ascending: false })
        .limit(50); // Process in batches of 50

      if (!leads?.length) return;

      for (const lead of leads) {
        await addEnrichmentJob({ leadId: lead.id });
      }

      log.info(
        { count: leads.length },
        "Leads pushed to enrichment queue",
      );
    });

    // === Every 2 minutes: Push enriched leads to verification ===
    this.addJob("*/2 * * * *", "push-to-verification", async () => {
      const supabase = getSupabase();

      const { data: leads } = await supabase
        .from("leads")
        .select("id, contact_mobile, country")
        .eq("stage", "enriched")
        .not("contact_mobile", "is", null)
        .order("priority", { ascending: false })
        .limit(50);

      if (!leads?.length) return;

      for (const lead of leads) {
        await addVerificationJob({
          leadId: lead.id,
          phone: lead.contact_mobile,
          country: lead.country,
        });
      }

      log.info(
        { count: leads.length },
        "Leads pushed to verification queue",
      );
    });

    // === Every 5 minutes: Push verified leads to outreach ===
    this.addJob("*/5 * * * *", "push-to-outreach", async () => {
      const supabase = getSupabase();

      // WhatsApp-ready leads
      const { data: waLeads } = await supabase
        .from("leads")
        .select("id")
        .eq("stage", "ready_whatsapp")
        .eq("opted_out", false)
        .eq("blocklisted", false)
        .order("priority", { ascending: false })
        .limit(20);

      if (waLeads?.length) {
        for (const lead of waLeads) {
          await addOutreachJob({ leadId: lead.id, channel: "whatsapp" });
        }
        log.info({ count: waLeads.length }, "WhatsApp outreach jobs added");
      }

      // Call-ready leads
      const { data: callLeads } = await supabase
        .from("leads")
        .select("id")
        .eq("stage", "ready_call")
        .eq("opted_out", false)
        .eq("blocklisted", false)
        .order("priority", { ascending: false })
        .limit(30);

      if (callLeads?.length) {
        for (const lead of callLeads) {
          await addOutreachJob({ leadId: lead.id, channel: "call" });
        }
        log.info({ count: callLeads.length }, "Call outreach jobs added");
      }
    });

    // === Every 10 minutes: Process recycled leads ===
    this.addJob("*/10 * * * *", "process-recycled", async () => {
      const supabase = getSupabase();

      const now = new Date().toISOString();
      const { data: leads } = await supabase
        .from("leads")
        .select("id")
        .eq("stage", "recycled")
        .lte("next_attempt_at", now)
        .eq("opted_out", false)
        .eq("blocklisted", false)
        .lt("attempt_count", 3) // Max 3 attempts
        .order("next_attempt_at", { ascending: true })
        .limit(30);

      if (!leads?.length) return;

      // Move recycled leads back to acquired for re-enrichment
      for (const lead of leads) {
        await supabase
          .from("leads")
          .update({ stage: "acquired" })
          .eq("id", lead.id);
        await addEnrichmentJob({ leadId: lead.id });
      }

      log.info(
        { count: leads.length },
        "Recycled leads re-queued for enrichment",
      );
    });

    log.info(
      { jobCount: this.jobs.length },
      "All scheduler jobs started",
    );
  }

  /**
   * Stop all scheduled jobs.
   */
  stop(): void {
    for (const job of this.jobs) {
      job.stop();
    }
    this.jobs = [];
    log.info("All scheduler jobs stopped");
  }

  private addJob(
    cronExpression: string,
    name: string,
    handler: () => Promise<void>,
  ): void {
    const job = new CronJob(cronExpression, async () => {
      try {
        log.debug({ job: name }, "Running scheduled job");
        await handler();
      } catch (err: any) {
        log.error({ job: name, error: err.message }, "Scheduled job failed");
      }
    });

    job.start();
    this.jobs.push(job);
    log.info({ job: name, cron: cronExpression }, "Scheduled job registered");
  }
}
