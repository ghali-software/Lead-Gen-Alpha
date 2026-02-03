import { Queue, Worker, Job, QueueEvents } from "bullmq";
import { getRedis } from "../../shared/redis.js";
import { createModuleLogger } from "../../shared/logger.js";
import type {
  AcquisitionJobData,
  EnrichmentJobData,
  VerificationJobData,
  OutreachJobData,
  RecycleJobData,
} from "../../shared/types.js";

const log = createModuleLogger("orchestration:queues");

// ============================================================
// Queue Definitions
// ============================================================

/** Names of all pipeline queues */
export const QUEUE_NAMES = {
  ACQUISITION: "lead:acquisition",
  ENRICHMENT: "lead:enrichment",
  VERIFICATION: "lead:verification",
  OUTREACH: "lead:outreach",
  RECYCLE: "lead:recycle",
} as const;

/** Default job options per queue */
const DEFAULT_JOB_OPTIONS = {
  [QUEUE_NAMES.ACQUISITION]: {
    attempts: 3,
    backoff: { type: "exponential" as const, delay: 10_000 },
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  },
  [QUEUE_NAMES.ENRICHMENT]: {
    attempts: 2,
    backoff: { type: "exponential" as const, delay: 5_000 },
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  },
  [QUEUE_NAMES.VERIFICATION]: {
    attempts: 2,
    backoff: { type: "exponential" as const, delay: 5_000 },
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  },
  [QUEUE_NAMES.OUTREACH]: {
    attempts: 3,
    backoff: { type: "exponential" as const, delay: 30_000 },
    removeOnComplete: { count: 5000 },
    removeOnFail: { count: 5000 },
  },
  [QUEUE_NAMES.RECYCLE]: {
    attempts: 1,
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 500 },
  },
};

// ============================================================
// Queue Factory
// ============================================================

const queues = new Map<string, Queue>();

export function getQueue<T = any>(name: string): Queue<T> {
  const existing = queues.get(name);
  if (existing) return existing as Queue<T>;

  const connection = getRedis();
  const queue = new Queue<T>(name, { connection });

  queues.set(name, queue);
  log.info({ queue: name }, "Queue created");
  return queue;
}

// ============================================================
// Job Submission Helpers
// ============================================================

export async function addAcquisitionJob(data: AcquisitionJobData): Promise<string> {
  const queue = getQueue<AcquisitionJobData>(QUEUE_NAMES.ACQUISITION);
  const job = await queue.add("acquire", data, {
    ...DEFAULT_JOB_OPTIONS[QUEUE_NAMES.ACQUISITION],
    priority: 1,
  });
  log.info({ jobId: job.id, postalCode: data.postalCode }, "Acquisition job added");
  return job.id!;
}

export async function addEnrichmentJob(data: EnrichmentJobData): Promise<string> {
  const queue = getQueue<EnrichmentJobData>(QUEUE_NAMES.ENRICHMENT);
  const job = await queue.add("enrich", data, {
    ...DEFAULT_JOB_OPTIONS[QUEUE_NAMES.ENRICHMENT],
    // Use leadId as jobId for idempotency
    jobId: `enrich-${data.leadId}`,
  });
  log.debug({ jobId: job.id, leadId: data.leadId }, "Enrichment job added");
  return job.id!;
}

export async function addVerificationJob(data: VerificationJobData): Promise<string> {
  const queue = getQueue<VerificationJobData>(QUEUE_NAMES.VERIFICATION);
  const job = await queue.add("verify", data, {
    ...DEFAULT_JOB_OPTIONS[QUEUE_NAMES.VERIFICATION],
    jobId: `verify-${data.leadId}`,
  });
  log.debug({ jobId: job.id, leadId: data.leadId }, "Verification job added");
  return job.id!;
}

export async function addOutreachJob(data: OutreachJobData): Promise<string> {
  const queue = getQueue<OutreachJobData>(QUEUE_NAMES.OUTREACH);
  const job = await queue.add("outreach", data, {
    ...DEFAULT_JOB_OPTIONS[QUEUE_NAMES.OUTREACH],
    jobId: `outreach-${data.leadId}-${data.channel}`,
  });
  log.debug({ jobId: job.id, leadId: data.leadId, channel: data.channel }, "Outreach job added");
  return job.id!;
}

export async function addRecycleJob(data: RecycleJobData, delayMs: number): Promise<string> {
  const queue = getQueue<RecycleJobData>(QUEUE_NAMES.RECYCLE);
  const job = await queue.add("recycle", data, {
    ...DEFAULT_JOB_OPTIONS[QUEUE_NAMES.RECYCLE],
    delay: delayMs,
    jobId: `recycle-${data.leadId}-${Date.now()}`,
  });
  log.debug({ jobId: job.id, leadId: data.leadId, delayMs }, "Recycle job added");
  return job.id!;
}

// ============================================================
// Worker Factory
// ============================================================

const workers: Worker[] = [];

export function createWorker<T>(
  queueName: string,
  processor: (job: Job<T>) => Promise<void>,
  concurrency: number = 5,
): Worker<T> {
  const connection = getRedis();
  const worker = new Worker<T>(queueName, processor, {
    connection,
    concurrency,
    limiter: {
      max: concurrency * 2,
      duration: 1000,
    },
  });

  worker.on("completed", (job) => {
    log.debug({ queue: queueName, jobId: job.id }, "Job completed");
  });

  worker.on("failed", (job, err) => {
    log.error(
      { queue: queueName, jobId: job?.id, error: err.message },
      "Job failed",
    );
  });

  worker.on("error", (err) => {
    log.error({ queue: queueName, error: err.message }, "Worker error");
  });

  workers.push(worker);
  log.info({ queue: queueName, concurrency }, "Worker started");
  return worker;
}

// ============================================================
// Shutdown
// ============================================================

export async function closeAllQueues(): Promise<void> {
  for (const worker of workers) {
    await worker.close();
  }
  for (const [, queue] of queues) {
    await queue.close();
  }
  workers.length = 0;
  queues.clear();
  log.info("All queues and workers closed");
}
