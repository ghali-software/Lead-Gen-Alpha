import PQueue from "p-queue";
import { createModuleLogger } from "./logger.js";

const log = createModuleLogger("rate-limiter");

/**
 * Per-provider rate limiter configurations.
 * Each provider has a max number of concurrent requests
 * and a minimum interval between requests (in ms).
 */
const PROVIDER_LIMITS: Record<string, { concurrency: number; intervalMs: number }> = {
  outscraper: { concurrency: 2, intervalMs: 1000 },
  serpapi: { concurrency: 5, intervalMs: 200 },
  datagma: { concurrency: 3, intervalMs: 500 },
  kaspr: { concurrency: 2, intervalMs: 1000 },
  dropcontact: { concurrency: 5, intervalMs: 300 },
  telnyx: { concurrency: 10, intervalMs: 100 },
  whatsapp: { concurrency: 5, intervalMs: 500 },
  aircall: { concurrency: 3, intervalMs: 500 },
};

const queues = new Map<string, PQueue>();

/**
 * Get or create a rate-limited queue for a given API provider.
 * All calls to the same provider share the same queue to
 * respect rate limits globally.
 */
export function getProviderQueue(provider: string): PQueue {
  const existing = queues.get(provider);
  if (existing) return existing;

  const limits = PROVIDER_LIMITS[provider] || { concurrency: 3, intervalMs: 500 };

  const queue = new PQueue({
    concurrency: limits.concurrency,
    interval: limits.intervalMs,
    intervalCap: limits.concurrency,
  });

  queue.on("error", (error) => {
    log.error({ provider, error: (error as Error).message }, "Queue task error");
  });

  queues.set(provider, queue);
  log.info(
    { provider, concurrency: limits.concurrency, intervalMs: limits.intervalMs },
    "Rate limiter initialized",
  );
  return queue;
}

/**
 * Execute a function through the rate limiter for a given provider.
 */
export async function rateLimited<T>(
  provider: string,
  fn: () => Promise<T>,
): Promise<T> {
  const queue = getProviderQueue(provider);
  return queue.add(fn, { throwOnTimeout: true }) as Promise<T>;
}
