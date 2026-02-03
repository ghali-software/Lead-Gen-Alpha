import IORedis from "ioredis";
import { createModuleLogger } from "./logger.js";

const log = createModuleLogger("redis");

let connection: IORedis | null = null;

export function getRedis(): IORedis {
  if (connection) return connection;

  const url = process.env.REDIS_URL || "redis://localhost:6379";
  connection = new IORedis(url, {
    maxRetriesPerRequest: null, // required by BullMQ
    enableReadyCheck: false,
    retryStrategy(times) {
      const delay = Math.min(times * 200, 5000);
      log.warn({ attempt: times, delayMs: delay }, "Redis reconnecting");
      return delay;
    },
  });

  connection.on("connect", () => log.info("Redis connected"));
  connection.on("error", (err) => log.error({ err: err.message }, "Redis error"));

  return connection;
}

export async function closeRedis(): Promise<void> {
  if (connection) {
    await connection.quit();
    connection = null;
    log.info("Redis connection closed");
  }
}
