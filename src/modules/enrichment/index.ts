import { WaterfallEngine } from "./waterfall.js";
import { DatagmaProvider } from "./providers/datagma.js";
import { KasprProvider } from "./providers/kaspr.js";
import { DropcontactProvider } from "./providers/dropcontact.js";
import { getSupabase } from "../../shared/supabase.js";
import { createModuleLogger } from "../../shared/logger.js";
import type { EnrichmentJobData } from "../../shared/types.js";

const log = createModuleLogger("enrichment");

/**
 * Module 2: Enrichment Service
 *
 * Takes an acquired lead, runs it through the waterfall enrichment engine
 * (Datagma -> Kaspr -> Dropcontact), and updates the lead record with
 * decision-maker contact info.
 */
export class EnrichmentService {
  private waterfall: WaterfallEngine;

  constructor(datagmaKey: string, kasprKey: string, dropcontactKey: string) {
    this.waterfall = new WaterfallEngine([
      new DatagmaProvider(datagmaKey),
      new KasprProvider(kasprKey),
      new DropcontactProvider(dropcontactKey),
    ]);
  }

  /**
   * Enrich a single lead.
   * Updates the lead record in Supabase with enrichment results.
   */
  async enrichLead(job: EnrichmentJobData): Promise<boolean> {
    const { leadId } = job;
    const supabase = getSupabase();

    // Fetch the lead
    const { data: lead, error: fetchError } = await supabase
      .from("leads")
      .select("*")
      .eq("id", leadId)
      .single();

    if (fetchError || !lead) {
      log.error({ leadId, error: fetchError?.message }, "Lead not found");
      return false;
    }

    // Skip if already enriched or opted out
    if (lead.stage !== "acquired" && lead.stage !== "recycled") {
      log.debug({ leadId, stage: lead.stage }, "Lead not in enrichable stage");
      return false;
    }
    if (lead.opted_out || lead.blocklisted) {
      log.debug({ leadId }, "Lead is opted out or blocklisted, skipping");
      return false;
    }

    // Mark as enriching
    await supabase
      .from("leads")
      .update({ stage: "enriching" })
      .eq("id", leadId);

    // Run waterfall
    const result = await this.waterfall.enrich(leadId, {
      businessName: lead.business_name,
      website: lead.website,
      businessPhone: lead.business_phone,
      city: lead.city,
      country: lead.country,
    });

    if (!result) {
      // No enrichment data found - mark as dead or recycle
      await supabase
        .from("leads")
        .update({
          stage: lead.attempt_count >= 2 ? "dead" : "recycled",
          attempt_count: lead.attempt_count + 1,
          recycle_reason: "no_enrichment_data",
          next_attempt_at: lead.attempt_count < 2
            ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() // retry in 7 days
            : null,
        })
        .eq("id", leadId);

      log.info({ leadId }, "No enrichment data, lead recycled or dead");
      return false;
    }

    // Update lead with enrichment data
    const { error: updateError } = await supabase
      .from("leads")
      .update({
        stage: "enriched",
        contact_first_name: result.firstName,
        contact_last_name: result.lastName,
        contact_job_title: result.jobTitle,
        contact_email: result.email,
        contact_mobile: result.mobilePhone,
        contact_linkedin: result.linkedinUrl,
        enrichment_source: result.enrichmentSource,
      })
      .eq("id", leadId);

    if (updateError) {
      log.error({ leadId, error: updateError.message }, "Failed to update lead");
      return false;
    }

    log.info(
      {
        leadId,
        hasPhone: !!result.mobilePhone,
        hasEmail: !!result.email,
        source: result.enrichmentSource,
      },
      "Lead enriched successfully",
    );

    return true;
  }
}
