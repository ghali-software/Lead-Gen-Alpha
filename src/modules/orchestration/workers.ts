import { Job } from "bullmq";
import { createWorker, QUEUE_NAMES } from "./queues.js";
import { AcquisitionService } from "../acquisition/index.js";
import { EnrichmentService } from "../enrichment/index.js";
import { VerificationService } from "../verification/index.js";
import { WhatsAppService } from "../outreach/whatsapp.js";
import { AircallService } from "../outreach/aircall.js";
import { getSupabase } from "../../shared/supabase.js";
import { createModuleLogger } from "../../shared/logger.js";
import type {
  AcquisitionJobData,
  EnrichmentJobData,
  VerificationJobData,
  OutreachJobData,
  RecycleJobData,
} from "../../shared/types.js";

const log = createModuleLogger("orchestration:workers");

/**
 * Initialize and start all pipeline workers.
 *
 * Each worker pulls jobs from its respective BullMQ queue
 * and delegates to the appropriate service module.
 */
export function startAllWorkers(services: {
  acquisition: AcquisitionService;
  enrichment: EnrichmentService;
  verification: VerificationService;
  whatsapp: WhatsAppService;
  aircall: AircallService;
}): void {
  // === Acquisition Worker ===
  createWorker<AcquisitionJobData>(
    QUEUE_NAMES.ACQUISITION,
    async (job: Job<AcquisitionJobData>) => {
      log.info(
        { postalCode: job.data.postalCode, category: job.data.category },
        "Processing acquisition job",
      );
      const inserted = await services.acquisition.acquire(job.data);
      log.info({ inserted, jobId: job.id }, "Acquisition job complete");
    },
    2, // Low concurrency - API rate limits
  );

  // === Enrichment Worker ===
  createWorker<EnrichmentJobData>(
    QUEUE_NAMES.ENRICHMENT,
    async (job: Job<EnrichmentJobData>) => {
      log.debug({ leadId: job.data.leadId }, "Processing enrichment job");
      await services.enrichment.enrichLead(job.data);
    },
    5, // Moderate concurrency - waterfall handles its own rate limiting
  );

  // === Verification Worker ===
  createWorker<VerificationJobData>(
    QUEUE_NAMES.VERIFICATION,
    async (job: Job<VerificationJobData>) => {
      log.debug({ leadId: job.data.leadId }, "Processing verification job");
      await services.verification.verifyLead(job.data);
    },
    10, // Higher concurrency - HLR lookups are fast
  );

  // === Outreach Worker ===
  createWorker<OutreachJobData>(
    QUEUE_NAMES.OUTREACH,
    async (job: Job<OutreachJobData>) => {
      const { leadId, channel, templateId } = job.data;
      log.info({ leadId, channel }, "Processing outreach job");

      if (channel === "whatsapp") {
        await services.whatsapp.sendTemplate(leadId, templateId);
      } else if (channel === "call") {
        await services.aircall.createContact(leadId);
      }
    },
    3, // Low concurrency - avoid WhatsApp rate limits
  );

  // === Recycle Worker ===
  createWorker<RecycleJobData>(
    QUEUE_NAMES.RECYCLE,
    async (job: Job<RecycleJobData>) => {
      const { leadId, reason } = job.data;
      const supabase = getSupabase();

      log.info({ leadId, reason }, "Processing recycle job");

      // Move lead back to acquired stage for re-processing
      await supabase
        .from("leads")
        .update({
          stage: "acquired",
          recycle_reason: reason,
          updated_at: new Date().toISOString(),
        })
        .eq("id", leadId);
    },
    5,
  );

  log.info("All pipeline workers started");
}
