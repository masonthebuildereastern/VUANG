/**
 * VUANG — Express Server
 * Receives TradingView webhooks, orchestrates enrichment, AI analysis,
 * Discord routing, and Supabase logging.
 */

'use strict';

require('dotenv').config();

const express  = require('express');
const { fetchAllData } = require('./dataFetcher');
const { runAgent }     = require('./agent');
const { sendDiscordAlert } = require('./discord');
const {
  logSignal,
  getTfState,
  upsertTfState,
  getAllTfStates,
  healthCheck,
} = require('./supabase');

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ────────────────────────────────────────────────────────────────

app.use(express.json({ limit: '1mb' }));
app.use(requestLogger);

// ── Routes ────────────────────────────────────────────────────────────────────

/**
 * POST /webhook
 * Main entry point for TradingView alerts.
 */
app.post('/webhook', async (req, res) => {
  const startTime = Date.now();
  const body      = req.body;

  // ── 1. Validate secret ───────────────────────────────────────────────────
  if (!validateSecret(body.secret)) {
    log('warn', 'Rejected webhook — invalid secret', {
      ip: req.ip,
      secret: body.secret ? '[present but wrong]' : '[missing]',
    });
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // ── 2. Validate required fields ──────────────────────────────────────────
  const validationError = validatePayload(body);
  if (validationError) {
    log('warn', 'Rejected webhook — invalid payload', validationError);
    return res.status(400).json({ error: validationError });
  }

  log('info', `Webhook received`, { tf: body.timeframe, ticker: body.ticker, close: body.close });

  // Respond immediately so TradingView doesn't time out
  res.status(200).json({ status: 'accepted', timeframe: body.timeframe });

  // ── 3. Pipeline (async, non-blocking) ────────────────────────────────────
  try {
    await processPipeline(body, startTime);
  } catch (err) {
    log('error', 'Pipeline crashed (non-fatal for server)', err.message, err.stack);
  }
});

/**
 * GET /health
 * Health check for Vercel / uptime monitors.
 */
app.get('/health', async (_req, res) => {
  const dbOk = await healthCheck();
  res.status(dbOk ? 200 : 503).json({
    status:    dbOk ? 'ok' : 'degraded',
    db:        dbOk,
    timestamp: new Date().toISOString(),
    version:   '1.0.0',
  });
});

/**
 * GET /states
 * Returns current tf_state for all timeframes (monitoring dashboard).
 */
app.get('/states', async (_req, res) => {
  try {
    const states = await getAllTfStates();
    res.json({ states });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /
 * Basic alive check.
 */
app.get('/', (_req, res) => {
  res.json({ name: 'VUANG', status: 'running', version: '1.0.0' });
});

// ── Pipeline ─────────────────────────────────────────────────────────────────

/**
 * Full processing pipeline:
 * fetch enrichment → get prev state → run agent → send Discord → log Supabase
 */
async function processPipeline(payload, startTime) {
  const tf = payload.timeframe;

  // Step 1: Fetch enrichment data (parallel, non-fatal)
  log('info', `[${tf}] Step 1/5 — Fetching enrichment data`);
  const enrichment = await fetchAllData(tf);

  // Step 2: Get previous tf state from Supabase
  log('info', `[${tf}] Step 2/5 — Getting previous state`);
  const prevState = await getTfState(tf);

  // Step 3: Run AI agent
  log('info', `[${tf}] Step 3/5 — Running AI agent`);
  let agentResult;
  try {
    agentResult = await runAgent(payload, enrichment, prevState);
  } catch (err) {
    log('error', `[${tf}] Agent failed`, err.message);
    // Fallback minimal output
    agentResult = {
      output:       `⚠️ Agent unavailable — raw signal: ${tf} ${payload.ticker} close=$${payload.close}`,
      score:        0,
      signalType:   'UNKNOWN',
      stateChanged: prevState === null,
    };
  }

  // Step 4: Determine Chikou state from payload
  const chikouVsPrice = payload.chikou > payload.close
    ? 'above' : payload.chikou < payload.close ? 'below' : 'at';
  const cloudTop    = Math.max(payload.senkou_a || 0, payload.senkou_b || 0);
  const cloudBottom = Math.min(payload.senkou_a || 0, payload.senkou_b || 0);
  const chikouVsCloud = payload.chikou > cloudTop
    ? 'above' : payload.chikou < cloudBottom ? 'below' : 'inside';

  // Kijun slope from enrichment or payload
  const kijunSlope     = enrichment?.binance?.analysis?.kijunSlope || payload.kijun_slope || 'unknown';
  const tkRelationship = enrichment?.binance?.analysis?.tkRelationship || payload.tk_relationship || 'unknown';

  // Step 5: Send Discord alert
  log('info', `[${tf}] Step 4/5 — Sending Discord alert`);
  const discordResult = await sendDiscordAlert(payload, agentResult.output, {
    score:        agentResult.score,
    signalType:   agentResult.signalType,
    stateChanged: agentResult.stateChanged,
  });

  // Step 6: Log to Supabase
  log('info', `[${tf}] Step 5/5 — Logging to Supabase`);

  const [signalResult] = await Promise.allSettled([
    logSignal({
      timeframe:       tf,
      pair:            payload.ticker || 'BTCUSDT.P',
      chikou_vs_price: chikouVsPrice,
      chikou_vs_cloud: chikouVsCloud,
      kijun_value:     payload.kijun,
      kijun_slope:     kijunSlope,
      tk_relationship: tkRelationship,
      confluence_score: agentResult.score,
      signal_type:     agentResult.signalType,
      agent_output:    agentResult.output,
      state_changed:   agentResult.stateChanged,
    }),
    upsertTfState(tf, {
      chikou_vs_price: chikouVsPrice,
      chikou_vs_cloud: chikouVsCloud,
      signal_type:     agentResult.signalType,
    }),
  ]);

  const elapsed = Date.now() - startTime;
  log('info', `[${tf}] Pipeline complete`, {
    elapsed:   `${elapsed}ms`,
    score:     agentResult.score,
    signal:    agentResult.signalType,
    discord:   discordResult.success ? `✓ ${discordResult.channel}` : `✗ ${discordResult.error}`,
    dbLogged:  signalResult.status === 'fulfilled' && !signalResult.value?.error,
  });
}

// ── Validators ────────────────────────────────────────────────────────────────

function validateSecret(incoming) {
  const expected = process.env.TRADINGVIEW_SECRET;
  if (!expected) {
    log('warn', 'TRADINGVIEW_SECRET not set — all webhooks rejected');
    return false;
  }
  return incoming === expected;
}

function validatePayload(body) {
  const required = ['ticker', 'timeframe', 'close', 'chikou', 'kijun', 'tenkan'];
  for (const field of required) {
    if (body[field] == null) return `Missing required field: ${field}`;
  }
  if (typeof body.close !== 'number')   return 'Field "close" must be a number';
  if (typeof body.chikou !== 'number')  return 'Field "chikou" must be a number';
  if (typeof body.kijun !== 'number')   return 'Field "kijun" must be a number';
  return null;
}

// ── Middleware Helpers ────────────────────────────────────────────────────────

function requestLogger(req, _res, next) {
  log('info', `${req.method} ${req.path}`, { ip: req.ip });
  next();
}

// ── Logger ────────────────────────────────────────────────────────────────────

function log(level, msg, data, stack) {
  const ts   = new Date().toISOString();
  const line = `[${ts}] [server] [${level.toUpperCase()}] ${msg}`;
  if (level === 'error') {
    console.error(line, data || '', stack || '');
  } else if (level === 'warn') {
    console.warn(line, data !== undefined ? data : '');
  } else {
    console.log(line, data !== undefined ? data : '');
  }
}

// ── Error Handling ────────────────────────────────────────────────────────────

app.use((err, _req, res, _next) => {
  log('error', 'Unhandled Express error', err.message, err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

process.on('unhandledRejection', (reason) => {
  log('error', 'Unhandled promise rejection', String(reason));
});

process.on('uncaughtException', (err) => {
  log('error', 'Uncaught exception', err.message, err.stack);
  // Don't exit — let Vercel/PM2 handle restarts
});

// ── Start ─────────────────────────────────────────────────────────────────────

// In Vercel serverless mode, server.js is imported as a module — don't call .listen()
// For local dev, listen normally.
if (process.env.VERCEL !== '1') {
  app.listen(PORT, () => {
    log('info', `VUANG server running on port ${PORT}`);
    log('info', `POST /webhook  — TradingView alert receiver`);
    log('info', `GET  /health   — health check`);
    log('info', `GET  /states   — current tf_state`);
  });
}

module.exports = app;
