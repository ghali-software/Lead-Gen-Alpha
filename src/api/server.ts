import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { createModuleLogger } from "../shared/logger.js";
import { getSupabase } from "../shared/supabase.js";
import { addAcquisitionJob } from "../modules/orchestration/queues.js";
import { WhatsAppService } from "../modules/outreach/whatsapp.js";
import { AircallService } from "../modules/outreach/aircall.js";

const log = createModuleLogger("api");

export async function createServer(services: {
  whatsapp: WhatsAppService;
  aircall: AircallService;
}) {
  const app = Fastify({ logger: false });

  await app.register(cors, { origin: true });
  await app.register(rateLimit, { max: 100, timeWindow: "1 minute" });

  // ============================================================
  // Health Check
  // ============================================================
  app.get("/health", async () => ({
    status: "ok",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  }));

  // ============================================================
  // Pipeline Metrics Dashboard
  // ============================================================
  app.get("/api/metrics", async () => {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from("pipeline_metrics")
      .select("*");

    if (error) {
      log.error({ error: error.message }, "Failed to fetch metrics");
      return { error: error.message };
    }

    return { metrics: data };
  });

  // ============================================================
  // API Cost Tracking
  // ============================================================
  app.get("/api/costs", async (request) => {
    const supabase = getSupabase();
    const query = request.query as { days?: string };
    const days = parseInt(query.days || "30", 10);

    const since = new Date(
      Date.now() - days * 24 * 60 * 60 * 1000,
    ).toISOString();

    const { data, error } = await supabase
      .from("api_usage")
      .select("provider, endpoint, calls_count, cost_estimate, recorded_at")
      .gte("recorded_at", since)
      .order("recorded_at", { ascending: false });

    if (error) return { error: error.message };

    // Aggregate by provider
    const byProvider: Record<string, { calls: number; cost: number }> = {};
    for (const row of data || []) {
      const key = row.provider;
      if (!byProvider[key]) byProvider[key] = { calls: 0, cost: 0 };
      byProvider[key].calls += row.calls_count;
      byProvider[key].cost += parseFloat(String(row.cost_estimate));
    }

    return {
      period: `${days} days`,
      byProvider,
      totalCost: Object.values(byProvider).reduce((sum, p) => sum + p.cost, 0),
      totalCalls: Object.values(byProvider).reduce(
        (sum, p) => sum + p.calls,
        0,
      ),
    };
  });

  // ============================================================
  // Campaigns CRUD
  // ============================================================
  app.get("/api/campaigns", async () => {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from("campaigns")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) return { error: error.message };
    return { campaigns: data };
  });

  app.post("/api/campaigns", async (request, reply) => {
    const body = request.body as any;
    const supabase = getSupabase();

    const { data, error } = await supabase
      .from("campaigns")
      .insert({
        name: body.name,
        postal_codes: body.postalCodes || [],
        categories: body.categories || [],
        country: body.country || "FR",
        max_leads_per_day: body.maxLeadsPerDay || 500,
        whatsapp_template_id: body.whatsappTemplateId,
      })
      .select()
      .single();

    if (error) return reply.status(400).send({ error: error.message });
    return reply.status(201).send({ campaign: data });
  });

  app.patch("/api/campaigns/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as any;
    const supabase = getSupabase();

    const updates: Record<string, any> = {};
    if (body.name !== undefined) updates.name = body.name;
    if (body.active !== undefined) updates.active = body.active;
    if (body.postalCodes !== undefined) updates.postal_codes = body.postalCodes;
    if (body.categories !== undefined) updates.categories = body.categories;
    if (body.maxLeadsPerDay !== undefined)
      updates.max_leads_per_day = body.maxLeadsPerDay;

    const { data, error } = await supabase
      .from("campaigns")
      .update(updates)
      .eq("id", id)
      .select()
      .single();

    if (error) return reply.status(400).send({ error: error.message });
    return { campaign: data };
  });

  // ============================================================
  // Manual Trigger: Acquisition
  // ============================================================
  app.post("/api/acquire", async (request, reply) => {
    const body = request.body as any;
    const { postalCode, category, country, campaignId } = body;

    if (!postalCode || !campaignId) {
      return reply
        .status(400)
        .send({ error: "postalCode and campaignId are required" });
    }

    const jobId = await addAcquisitionJob({
      campaignId,
      postalCode,
      category,
      country: country || "FR",
    });

    return { jobId, message: "Acquisition job queued" };
  });

  // ============================================================
  // Leads Query
  // ============================================================
  app.get("/api/leads", async (request) => {
    const query = request.query as {
      stage?: string;
      limit?: string;
      offset?: string;
    };
    const supabase = getSupabase();

    let q = supabase
      .from("leads")
      .select("*", { count: "exact" })
      .order("priority", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(parseInt(query.limit || "50", 10))
      .range(
        parseInt(query.offset || "0", 10),
        parseInt(query.offset || "0", 10) +
          parseInt(query.limit || "50", 10) -
          1,
      );

    if (query.stage) {
      q = q.eq("stage", query.stage);
    }

    const { data, count, error } = await q;

    if (error) return { error: error.message };
    return { leads: data, total: count };
  });

  // ============================================================
  // Opt-out / Blocklist Management
  // ============================================================
  app.post("/api/blocklist", async (request, reply) => {
    const body = request.body as any;
    const supabase = getSupabase();

    if (!body.phone) {
      return reply.status(400).send({ error: "phone is required" });
    }

    // Add to blocklist
    await supabase.from("blocklist").upsert(
      {
        phone_e164: body.phone,
        reason: body.reason || "manual_blocklist",
      },
      { onConflict: "phone_e164" },
    );

    // Update all matching leads
    await supabase
      .from("leads")
      .update({
        opted_out: true,
        blocklisted: true,
        opt_out_at: new Date().toISOString(),
      })
      .eq("phone_e164", body.phone);

    return { message: "Number added to blocklist" };
  });

  // ============================================================
  // Webhooks
  // ============================================================
  app.post("/webhooks/whatsapp", async (request) => {
    await services.whatsapp.handleWebhook(request.body);
    return { status: "ok" };
  });

  app.post("/webhooks/aircall", async (request) => {
    await services.aircall.handleWebhook(request.body);
    return { status: "ok" };
  });

  // WhatsApp webhook verification (GET for Meta's challenge)
  app.get("/webhooks/whatsapp", async (request, reply) => {
    const query = request.query as {
      "hub.mode"?: string;
      "hub.verify_token"?: string;
      "hub.challenge"?: string;
    };
    // In production, verify hub.verify_token matches your secret
    if (query["hub.mode"] === "subscribe" && query["hub.challenge"]) {
      return reply.status(200).send(query["hub.challenge"]);
    }
    return reply.status(403).send("Forbidden");
  });

  return app;
}
