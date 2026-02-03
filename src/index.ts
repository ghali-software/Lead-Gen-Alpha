import "dotenv/config";
import { config } from "./config/index.js";
import { createServer } from "./api/server.js";
import { createModuleLogger } from "./shared/logger.js";
import { getRedis, closeRedis } from "./shared/redis.js";
import { AcquisitionService } from "./modules/acquisition/index.js";
import { EnrichmentService } from "./modules/enrichment/index.js";
import { VerificationService } from "./modules/verification/index.js";
import { WhatsAppService } from "./modules/outreach/whatsapp.js";
import { AircallService } from "./modules/outreach/aircall.js";
import { Scheduler, startAllWorkers, closeAllQueues } from "./modules/orchestration/index.js";

const log = createModuleLogger("main");

async function main() {
  log.info("=== Lead Factory Starting ===");

  // Verify Redis connection
  const redis = getRedis();
  await redis.ping();
  log.info("Redis connected");

  // Initialize all service modules
  const acquisition = new AcquisitionService(
    config.OUTSCRAPER_API_KEY,
    config.SERPAPI_API_KEY,
  );

  const enrichment = new EnrichmentService(
    config.DATAGMA_API_KEY,
    config.KASPR_API_KEY,
    config.DROPCONTACT_API_KEY,
  );

  const verification = new VerificationService(config.TELNYX_API_KEY);

  const whatsapp = new WhatsAppService(
    config.WHATSAPP_BSP_API_KEY,
    config.WHATSAPP_BSP_URL,
  );

  const aircall = new AircallService(
    config.AIRCALL_API_ID,
    config.AIRCALL_API_TOKEN,
  );

  // Start BullMQ workers (process jobs from all queues)
  startAllWorkers({
    acquisition,
    enrichment,
    verification,
    whatsapp,
    aircall,
  });
  log.info("Pipeline workers started");

  // Start the scheduler (cron jobs that push leads through the pipeline)
  const scheduler = new Scheduler();
  scheduler.start();
  log.info("Scheduler started");

  // Start the API server
  const server = await createServer({ whatsapp, aircall });
  await server.listen({ port: config.PORT, host: "0.0.0.0" });
  log.info({ port: config.PORT }, "API server listening");

  log.info("=== Lead Factory Running ===");

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    log.info({ signal }, "Shutting down...");

    scheduler.stop();
    await closeAllQueues();
    await server.close();
    await closeRedis();

    log.info("Shutdown complete");
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  process.on("unhandledRejection", (reason) => {
    log.error({ reason }, "Unhandled rejection");
  });

  process.on("uncaughtException", (error) => {
    log.fatal({ error: error.message }, "Uncaught exception");
    process.exit(1);
  });
}

main().catch((error) => {
  log.fatal({ error: error.message }, "Failed to start Lead Factory");
  process.exit(1);
});
