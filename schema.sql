-- ══════════════════════════════════════════════════════════════════════════════
-- VUANG — Supabase Schema
-- Run this in the Supabase SQL editor to create the required tables.
-- ══════════════════════════════════════════════════════════════════════════════

-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ── signals table ─────────────────────────────────────────────────────────────
-- Stores every processed signal with full agent output and metadata.

CREATE TABLE IF NOT EXISTS public.signals (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    timeframe        TEXT NOT NULL,
    pair             TEXT NOT NULL DEFAULT 'BTCUSDT.P',
    chikou_vs_price  TEXT,
    chikou_vs_cloud  TEXT,
    kijun_value      NUMERIC,
    kijun_slope      TEXT,
    tk_relationship  TEXT,
    confluence_score INTEGER,
    signal_type      TEXT,
    agent_output     TEXT,
    state_changed    BOOLEAN NOT NULL DEFAULT FALSE,
    pnl              NUMERIC
);

-- Index for fast timeframe queries
CREATE INDEX IF NOT EXISTS idx_signals_timeframe
    ON public.signals (timeframe, created_at DESC);

-- ── tf_state table ────────────────────────────────────────────────────────────
-- Stores the current Ichimoku state per timeframe (used for state-change detection).

CREATE TABLE IF NOT EXISTS public.tf_state (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    timeframe             TEXT UNIQUE NOT NULL,
    last_chikou_vs_price  TEXT,
    last_chikou_vs_cloud  TEXT,
    last_signal_type      TEXT,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Row Level Security ────────────────────────────────────────────────────────
-- Enable RLS and add a policy allowing the service role (used by VUANG backend)
-- to read and write. Adjust if you need dashboard read access.

ALTER TABLE public.signals  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tf_state ENABLE ROW LEVEL SECURITY;

-- Service role has full access (used by SUPABASE_KEY / service_role key)
CREATE POLICY "Service role full access on signals"
    ON public.signals
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

CREATE POLICY "Service role full access on tf_state"
    ON public.tf_state
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- Optional: allow anon read for a dashboard (remove if not needed)
-- CREATE POLICY "Anon read signals"
--     ON public.signals FOR SELECT TO anon USING (true);
-- CREATE POLICY "Anon read tf_state"
--     ON public.tf_state FOR SELECT TO anon USING (true);

-- ── Verification ──────────────────────────────────────────────────────────────
-- Run these to confirm setup:
-- SELECT * FROM public.signals LIMIT 1;
-- SELECT * FROM public.tf_state LIMIT 1;
