import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { createModuleLogger } from "./logger.js";

const log = createModuleLogger("supabase");

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (client) return client;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;

  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_KEY are required");
  }

  client = createClient(url, key, {
    auth: { persistSession: false },
  });

  log.info("Supabase client initialized");
  return client;
}
