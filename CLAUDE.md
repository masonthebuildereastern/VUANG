# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**VUANG** is an institutional-grade Bitcoin Ichimoku Lagging Span (Chikou) monitor system for professional traders. It receives TradingView webhook alerts across 6 timeframes (1D, 3D, 6D, 9D, 1W, 1M), enriches them with macro context (ES1!, BTC.D, VIX, funding rates, halving cycle), analyzes via a Groq-powered AI agent (Llama 3.1-70b), routes alerts to Discord by timeframe category, and logs all signals to Supabase.

**Tech Stack:** Node.js 18+ / Express, deployed on Vercel (serverless). Supabase (PostgreSQL) for persistence. External APIs: Groq (LLM), Coinglass (funding/OI), Yahoo Finance (VIX), Binance (OHLCV), blockchain.info (halving). Integrations: TradingView Pine Script v5, Discord webhooks.

## Directory Structure

```
VUANG/
├── server.js          # Express app entry point, webhook handler, pipeline orchestrator
├── agent.js           # Groq LLM orchestration, confluence pre-scoring, prompt builder
├── dataFetcher.js     # Multi-source enrichment (Binance, Coinglass, VIX, halving, macro)
├── ichimoku.js        # Ichimoku calculations (custom periods) & market structure analysis
├── discord.js         # Discord routing by timeframe & embed formatting (retry once)
├── supabase.js        # Database ops: signals (append-only), tf_state (upsert per TF)
├── pineScript.pine    # TradingView Pine Script v5 indicator (fires alerts as JSON)
├── schema.sql         # Supabase DDL: tables, indexes, RLS policies
├── test.js            # Test suite (unit + integration), run with `npm test`
├── package.json       # Dependencies and scripts
├── .env.example       # Environment variable template
├── vercel.json        # Vercel deployment config (60s timeout, 512MB)
├── DEPLOYMENT.md      # Step-by-step deployment guide
└── CLAUDE.md          # This file
```

## Common Commands

```bash
npm install                  # Install dependencies
npm run dev                  # Start local dev server (nodemon, auto-reload)
npm start                    # Start production server (node server.js)
npm test                     # Run full test suite (requires .env + running server for integration)
TEST_LIVE=false npm test     # Run unit tests only (no server/API calls needed)
```

The dev server runs on `http://localhost:3000` (or `PORT` env var). Vercel ignores PORT.

### Manual Testing

```bash
# Webhook test (replace SECRET)
curl -X POST http://localhost:3000/webhook \
  -H "Content-Type: application/json" \
  -d '{"secret":"YOUR_SECRET","ticker":"BTCUSDT.P","timeframe":"1D","close":94200,"high":95100,"low":93800,"volume":18400,"chikou":94200,"kijun":91500,"tenkan":92800,"senkou_a":89200,"senkou_b":87400,"btcd_chikou_vs_price":"above","btcd_chikou_vs_cloud":"above","btcd_tk":"bull","btcd_kijun_slope":"rising","es1_chikou_vs_price":"above","es1_chikou_vs_cloud":"above","es1_tk":"bull","es1_kijun_slope":"rising"}'

curl http://localhost:3000/health     # Health check (db connectivity)
curl http://localhost:3000/states     # Current tf_state for all timeframes
curl http://localhost:3000/           # Basic alive check
```

### Deployment

```bash
vercel                       # Deploy to Vercel
vercel redeploy --prod       # Redeploy after env var changes
```

See DEPLOYMENT.md for full setup (Supabase tables, Discord webhooks, TradingView alerts).

## Core Architecture

### Signal Processing Pipeline

```
TradingView Webhook → POST /webhook
  ↓
[server.js] validateSecret() → validatePayload()
  ↓
→ Respond 200 immediately (TradingView timeout safety)
→ processPipeline() runs async, non-blocking
  ↓
[dataFetcher.js] fetchAllData(timeframe)
  ├─ Binance OHLCV → ichimoku.js computeSeries() + analyseCurrentBar()
  ├─ Coinglass (funding rate, OI, long/short ratio)
  ├─ Yahoo VIX
  ├─ blockchain.info halving cycle
  └─ checkMacroEvents() static approximation
  ↓
[supabase.js] getTfState(timeframe) — previous signal state
  ↓
[agent.js] runAgent(payload, enrichment, prevState)
  ├─ preScoreConfluence() — mechanical scoring 0-35
  ├─ buildUserPrompt() — structured context for LLM
  └─ Groq llama-3.1-70b-versatile (temp=0.3, max_tokens=1500)
  ↓
[discord.js] sendDiscordAlert() — route to correct webhook, retry once on failure
  ↓
[supabase.js] logSignal() + upsertTfState() — via Promise.allSettled()
```

### Key Design Decisions

- **Non-fatal enrichment:** Every data source (Binance, Coinglass, VIX, halving) can fail independently. The system continues with partial data. All fetches use 8s timeout.
- **Pre-scoring before LLM:** Confluence score is computed mechanically first (`preScoreConfluence`), giving the agent a starting number to reason from.
- **Immediate webhook response:** `res.status(200)` is sent before pipeline runs, so TradingView never times out.
- **State change detection:** `tf_state` table tracks last Chikou position per timeframe for continuation vs new signal detection.
- **Vercel constraints:** 60-second function timeout, 512MB memory limit (see `vercel.json`). The entire pipeline must complete within this window.
- **Lazy client initialization:** Groq and Supabase clients are singletons created on first use, not at module load.

## Module Interfaces

### server.js
- **Routes:** `POST /webhook`, `GET /health`, `GET /states`, `GET /`
- **Internal:** `processPipeline(payload, startTime)`, `validateSecret(incoming)`, `validatePayload(body)`
- **Validation requires:** `ticker`, `timeframe`, `close` (number), `chikou` (number), `kijun` (number), `tenkan`
- **Exports:** `app` (Express instance, for Vercel serverless import)

### agent.js
- **Exports:** `runAgent(payload, enrichment, prevState)`, `preScoreConfluence(payload, enrichment)`, `isStateChange(payload, prevState)`, `extractScore(text)`
- `runAgent` returns `{ output, score, signalType, stateChanged, preScore }`
- `extractScore` parses `Score: XX/35` from agent text output
- `extractSignalType` checks for signal type keywords in priority order (CIRCUIT BREAKER first, NOISE last)

### dataFetcher.js
- **Exports:** `fetchAllData(timeframe)`, `fetchBinanceOHLCV(symbol, interval, limit)`, `getCoinglassData()`, `getVIX()`, `getHalvingCycle()`, `checkMacroEvents()`, `classifyFunding(rate)`, `classifyVIX(vix)`
- `fetchAllData` runs all sources via `Promise.allSettled` and returns partial results
- Timeframe mapping: 6D/9D both fall back to 1D interval on Binance (no native support)

### ichimoku.js
- **Exports:** `computeSeries(candles)`, `analyseCurrentBar(series)`, `computeATR(series, endIdx, period)`
- Custom Ichimoku periods: Tenkan=20, Kijun=60, SenkouB=120, Shift=60
- `analyseCurrentBar` returns: Chikou analysis, Kijun slope, TK relationship, future cloud bias, cloud twist, ATR/volume state, market structure (trend, BOS, liquidity risk, support/resistance)

### discord.js
- **Exports:** `sendDiscordAlert(payload, agentOutput, metadata)`, `testWebhook(timeframe)`, `buildDiscordPayload(payload, agentOutput, metadata)`, `ROUTING`, `CHANNEL_LABELS`
- Channel routing: 1D/24H → `DISCORD_WEBHOOK_DAILY`, 3D/6D/9D → `DISCORD_WEBHOOK_369`, 1W/Weekly/1M/Monthly → `DISCORD_WEBHOOK_MACRO`
- Embed colors: green (28-35), amber (20-27), orange (12-19), red (0-11)

### supabase.js
- **Exports:** `getClient()`, `logSignal(signalData)`, `getRecentSignals(timeframe, limit)`, `updateSignalPnL(id, pnl)`, `getTfState(timeframe)`, `upsertTfState(timeframe, state)`, `getAllTfStates()`, `healthCheck()`
- Uses `service_role` key (not anon) for RLS bypass
- `getTfState` returns `null` for first-time timeframes (PGRST116 handled)

## Confluence Scoring System (0-35)

| Component | Range | Logic |
|-----------|-------|-------|
| Timeframe base | ±1 to ±6 | 1M=6, 1W=5, 9D=4, 6D=3, 3D=2, 1D=1; sign depends on Chikou vs cloud position |
| ES1! | ±4, ±2, 0 | RISK ON TRENDING (±4), WEAK (±2), RANGING (0), RISK OFF |
| BTC.D | ±3, ±1, 0, ±2 | TRENDING UP (+3), WEAK UP (+1), FLAT (0), WEAK DOWN (-2), TRENDING DOWN (-3) |
| Volume | ±2, 0 | high (±2), average (0), low (-2) |
| Halving cycle | +3 to -3 | post_halving_expansion (+3), early_post_halving (+2), mid_cycle (+1), late_cycle (0), distribution (-3) |
| VIX | +1, 0, -3 | risk_on (+1), caution (0), risk_off (-3) |
| Funding | +1, -2, -4, 0 | neutral (+1), crowded (-2), extreme (-4), unknown (0) |

**Decision thresholds:** 28-35 STRONG, 20-27 MODERATE, 12-19 WEAK, 0-11 DO NOT ACT

Score is clamped to `Math.max(0, Math.min(35, score))`.

## Environment Variables

Required in `.env` (never commit):

```
GROQ_API_KEY=gsk_...                          # Groq API key
DISCORD_WEBHOOK_DAILY=https://discord.com/... # 1D/24H channel
DISCORD_WEBHOOK_369=https://discord.com/...   # 3D/6D/9D channel
DISCORD_WEBHOOK_MACRO=https://discord.com/... # 1W/1M channel
SUPABASE_URL=https://xxx.supabase.co          # Supabase project URL
SUPABASE_KEY=eyJ...                           # Supabase service_role key (NOT anon)
TRADINGVIEW_SECRET=strong-random-string       # Webhook auth secret
PORT=3000                                     # Local dev only, Vercel ignores
COINGLASS_API_KEY=...                         # Optional; funding data fails gracefully without it
```

## Database Schema

### signals (append-only log)
`id` (UUID PK), `created_at` (TIMESTAMPTZ), `timeframe`, `pair`, `chikou_vs_price`, `chikou_vs_cloud`, `kijun_value` (NUMERIC), `kijun_slope`, `tk_relationship`, `confluence_score` (INTEGER), `signal_type` (text), `agent_output` (text), `state_changed` (BOOLEAN), `pnl` (NUMERIC, nullable — filled post-trade)

Index: `idx_signals_timeframe` on `(timeframe, created_at DESC)`

### tf_state (upsert, one row per timeframe)
`id` (UUID PK), `timeframe` (UNIQUE), `last_chikou_vs_price`, `last_chikou_vs_cloud`, `last_signal_type`, `updated_at` (TIMESTAMPTZ)

Both tables have RLS enabled with full access for `service_role` only.

## TradingView Webhook Payload

```javascript
{
  secret: string,             // Must match TRADINGVIEW_SECRET
  ticker: 'BTCUSDT.P',
  timeframe: '1D' | '3D' | '6D' | '9D' | '1W' | '1M',
  close: number, high: number, low: number, volume: number,
  chikou: number,             // Current close (plotted 60 bars back)
  kijun: number, tenkan: number, senkou_a: number, senkou_b: number,
  btcd_chikou_vs_price: 'above' | 'below' | 'at',
  btcd_chikou_vs_cloud: 'above' | 'below' | 'inside',
  btcd_tk: 'bull' | 'bear' | 'neutral',
  btcd_kijun_slope: 'rising' | 'falling' | 'flat',
  es1_chikou_vs_price: 'above' | 'below' | 'at',
  es1_chikou_vs_cloud: 'above' | 'below' | 'inside',
  es1_tk: 'bull' | 'bear' | 'neutral',
  es1_kijun_slope: 'rising' | 'falling' | 'flat'
}
```

## Testing

test.js runs both unit and integration tests:

**Unit tests (no server needed, `TEST_LIVE=false`):**
1. Discord channel routing — all 9 TF aliases route correctly
2. Secret validation — accepts correct, rejects wrong/missing
3. Payload validation — rejects missing fields and wrong types
4. Ichimoku calculations — computeSeries length, field presence, sanity checks
5. Confluence scoring — bull scenario >15, bear scenario <5, bounds 0-35
6. Agent output format — extractScore parses `Score: XX/35`

**Integration tests (requires running server + .env):**
7. Server health check — `GET /health`
8. Webhook endpoints — bad secret (401), missing fields (400), all 6 TFs accepted (200)
9. Supabase logging — logSignal, upsertTfState, getTfState round-trip

## Code Conventions

- **Modules:** CommonJS (`require`/`module.exports`), `'use strict'` in every file
- **Logging:** Per-module `log(level, msg, data)` function with format `[ISO_TS] [module] [LEVEL] msg`
- **Error handling:** try/catch with graceful degradation; non-fatal failures logged as warnings, pipeline continues
- **Naming:** camelCase for JS, snake_case for database columns, UPPER_CASE for constants
- **Async:** `Promise.allSettled()` for independent operations; explicit `await` for sequential
- **Formatting:** Numbers use `.toLocaleString('en-US')` for display (e.g., `$94,200`)
- **Section dividers:** Emoji-decorated comment headers with `────` and `══════` lines
- **No TypeScript, no ESLint config, no Prettier config** — plain JavaScript
- **Dependencies:** Only 5 runtime deps (express, axios, dotenv, groq-sdk, @supabase/supabase-js) + nodemon for dev

## Important Edge Cases

1. **6D and 9D timeframes:** Binance has no native 6D/9D intervals; code maps both to `1d` in `TF_TO_INTERVAL`
2. **Flat Kijun:** Always WEAK regardless of other confluence — hard rule in agent system prompt
3. **Macro events:** Static date approximation (FOMC ~3rd Wednesday, CPI ~2nd Wednesday, NFP ~1st Friday); not a real calendar API
4. **Cloud twist detection:** Compares current vs previous bar's Senkou A/B ordering — a cross means twist
5. **Chikou clearance:** Distinguishes `wicks_cleared` vs `body_only` vs `inside_structure` around 3 bars near reference
6. **VIX >30 on bull signals:** Always flagged in agent output
7. **Funding >0.05%:** Always flagged as extreme crowding
8. **Vercel serverless:** `process.env.VERCEL !== '1'` gates `app.listen()` — Vercel imports the module directly
9. **Score clamping:** Raw score can go negative from bear components; clamped to 0-35 in `preScoreConfluence`

## Pine Script (pineScript.pine)

- Pine Script v5 indicator (NOT strategy)
- Applied to BTCUSDT.P (Binance perpetual)
- Each alert must match chart timeframe
- Fires on bar close; generates JSON webhook payload directly
- 6D and 9D require TradingView Premium for custom timeframes

## Glossary

- **Chikou:** Lagging span; current close plotted 60 bars back
- **Kijun:** Base line; 60-period Donchian midpoint; trend strength indicator
- **Tenkan:** Conversion line; 20-period Donchian midpoint; short-term S/R
- **Senkou A/B:** Cloud boundaries; future S/R displaced 60 bars forward
- **TK Relationship:** Tenkan vs Kijun; bull if tenkan > kijun
- **BOS:** Break of Structure; price breaks above last swing high (bullish) or below last swing low (bearish)
- **ATR:** Average True Range; 14-period volatility measure
- **Cloud twist:** Senkou A/B cross; signals potential trend reversal
- **VIX:** CBOE Volatility Index; <20 risk on, 20-30 caution, >30 risk off
- **Funding rate:** Perpetual futures fee; >0.03% crowded longs, >0.05% extreme
