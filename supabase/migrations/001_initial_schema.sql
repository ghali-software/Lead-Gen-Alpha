-- ============================================================
-- Lead Factory - Initial Database Schema
-- Run via Supabase Dashboard > SQL Editor, or supabase db push
-- ============================================================

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- LEADS TABLE - Core entity
-- ============================================================
CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stage TEXT NOT NULL DEFAULT 'acquired'
    CHECK (stage IN (
      'acquired', 'enriching', 'enriched', 'verifying', 'verified',
      'ready_whatsapp', 'ready_call',
      'contacted_whatsapp', 'contacted_call',
      'replied', 'converted', 'dead', 'recycled'
    )),
  priority INTEGER NOT NULL DEFAULT 50 CHECK (priority >= 0 AND priority <= 100),

  -- Business info (Module 1: Acquisition)
  business_name TEXT NOT NULL,
  address TEXT,
  city TEXT,
  postal_code TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'FR',
  business_phone TEXT,
  website TEXT,
  category TEXT,
  rating NUMERIC(2,1),
  review_count INTEGER,
  google_maps_url TEXT,
  place_id TEXT,
  acquisition_source TEXT NOT NULL,

  -- Contact info (Module 2: Enrichment)
  contact_first_name TEXT,
  contact_last_name TEXT,
  contact_job_title TEXT,
  contact_email TEXT,
  contact_mobile TEXT,
  contact_linkedin TEXT,
  enrichment_source TEXT,

  -- Verification (Module 3)
  phone_e164 TEXT,
  phone_type TEXT CHECK (phone_type IN ('mobile', 'landline', 'voip', 'unknown')),
  phone_carrier TEXT,
  phone_valid BOOLEAN,
  hlr_active BOOLEAN,
  whatsapp_status TEXT DEFAULT 'unknown'
    CHECK (whatsapp_status IN ('registered', 'not_registered', 'unknown')),

  -- Outreach (Module 5)
  outreach_channel TEXT CHECK (outreach_channel IN ('whatsapp', 'call', 'both')),
  whatsapp_message_id TEXT,
  whatsapp_sent_at TIMESTAMPTZ,
  whatsapp_delivered_at TIMESTAMPTZ,
  whatsapp_read_at TIMESTAMPTZ,
  call_scheduled_at TIMESTAMPTZ,
  call_completed_at TIMESTAMPTZ,
  call_outcome TEXT,

  -- Recycling
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TIMESTAMPTZ,
  next_attempt_at TIMESTAMPTZ,
  recycle_reason TEXT,

  -- Compliance
  opted_out BOOLEAN NOT NULL DEFAULT FALSE,
  opt_out_at TIMESTAMPTZ,
  blocklisted BOOLEAN NOT NULL DEFAULT FALSE,

  -- Dedup
  dedup_key TEXT NOT NULL,

  -- Timestamps
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Unique constraint on dedup_key to prevent duplicates
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_dedup_key ON leads (dedup_key);

-- Index for pipeline stage queries (most common access pattern)
CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads (stage);

-- Index for recycling scheduler
CREATE INDEX IF NOT EXISTS idx_leads_next_attempt
  ON leads (next_attempt_at)
  WHERE next_attempt_at IS NOT NULL AND stage = 'recycled';

-- Index for outreach queries
CREATE INDEX IF NOT EXISTS idx_leads_outreach_channel
  ON leads (outreach_channel, stage)
  WHERE outreach_channel IS NOT NULL;

-- Index for opt-out/blocklist filtering
CREATE INDEX IF NOT EXISTS idx_leads_compliance
  ON leads (opted_out, blocklisted)
  WHERE opted_out = TRUE OR blocklisted = TRUE;

-- Composite index for acquisition dedup check
CREATE INDEX IF NOT EXISTS idx_leads_business_postal
  ON leads (business_name, postal_code, country);

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER leads_updated_at
  BEFORE UPDATE ON leads
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at();


-- ============================================================
-- CAMPAIGNS TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  postal_codes TEXT[] NOT NULL DEFAULT '{}',
  categories TEXT[] NOT NULL DEFAULT '{}',
  country TEXT NOT NULL DEFAULT 'FR',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  max_leads_per_day INTEGER NOT NULL DEFAULT 500,
  whatsapp_template_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER campaigns_updated_at
  BEFORE UPDATE ON campaigns
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at();


-- ============================================================
-- BLOCKLIST TABLE - Opted-out numbers
-- ============================================================
CREATE TABLE IF NOT EXISTS blocklist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164 TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'opt_out',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_blocklist_phone ON blocklist (phone_e164);


-- ============================================================
-- API_USAGE TABLE - Track API call budget
-- ============================================================
CREATE TABLE IF NOT EXISTS api_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  calls_count INTEGER NOT NULL DEFAULT 1,
  cost_estimate NUMERIC(10,4) DEFAULT 0,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_api_usage_provider_date
  ON api_usage (provider, recorded_at);


-- ============================================================
-- PIPELINE_METRICS VIEW - Dashboard stats
-- ============================================================
CREATE OR REPLACE VIEW pipeline_metrics AS
SELECT
  stage,
  COUNT(*) AS lead_count,
  AVG(priority) AS avg_priority,
  MIN(created_at) AS oldest_lead,
  MAX(created_at) AS newest_lead
FROM leads
WHERE opted_out = FALSE AND blocklisted = FALSE
GROUP BY stage
ORDER BY
  CASE stage
    WHEN 'acquired' THEN 1
    WHEN 'enriching' THEN 2
    WHEN 'enriched' THEN 3
    WHEN 'verifying' THEN 4
    WHEN 'verified' THEN 5
    WHEN 'ready_whatsapp' THEN 6
    WHEN 'ready_call' THEN 7
    WHEN 'contacted_whatsapp' THEN 8
    WHEN 'contacted_call' THEN 9
    WHEN 'replied' THEN 10
    WHEN 'converted' THEN 11
    WHEN 'recycled' THEN 12
    WHEN 'dead' THEN 13
  END;
