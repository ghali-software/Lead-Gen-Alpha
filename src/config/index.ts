import { z } from "zod";
import "dotenv/config";

const envSchema = z.object({
  // Supabase
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_KEY: z.string().min(1),

  // Redis
  REDIS_URL: z.string().default("redis://localhost:6379"),

  // Module 1: Acquisition
  OUTSCRAPER_API_KEY: z.string().min(1),
  SERPAPI_API_KEY: z.string().min(1),

  // Module 2: Enrichment
  DATAGMA_API_KEY: z.string().min(1),
  KASPR_API_KEY: z.string().min(1),
  DROPCONTACT_API_KEY: z.string().min(1),

  // Module 3: Verification
  TELNYX_API_KEY: z.string().min(1),

  // Module 5: Outreach
  WHATSAPP_BSP_API_KEY: z.string().min(1),
  WHATSAPP_BSP_URL: z.string().url().default("https://waba.360dialog.io/v1"),
  AIRCALL_API_ID: z.string().min(1),
  AIRCALL_API_TOKEN: z.string().min(1),

  // Server
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),
});

function loadConfig() {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const missing = result.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    console.error(`\nMissing or invalid environment variables:\n${missing}\n`);
    console.error("Copy .env.example to .env and fill in the values.\n");
    process.exit(1);
  }

  return result.data;
}

export const config = loadConfig();
export type Config = z.infer<typeof envSchema>;
