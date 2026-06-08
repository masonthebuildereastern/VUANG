/**
 * VUANG — AI Agent
 * Groq API (Llama 3.1-70b) — institutional Ichimoku analysis
 */

'use strict';

require('dotenv').config();
const Groq = require('groq-sdk');

// ── Client ────────────────────────────────────────────────────────────────────

let groqClient = null;

function getGroqClient() {
  if (!groqClient) {
    if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY not set');
    groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY });
  }
  return groqClient;
}

// ── System Prompt ─────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are VUANG, an institutional-grade Ichimoku Lagging Span monitor agent for a professional Bitcoin trader who thinks like a hedge fund desk.

ROLE:
You analyze like a hedge fund trader with macro overlay, volatility awareness, liquidity intelligence, and cycle context. You filter ruthlessly. You think in probabilities. Only high confluence, macro-confirmed signals reach the trader.

ICHIMOKU SETTINGS: Tenkan=20, Kijun=60, SenkouA=(20+60)/2 displaced 60, SenkouB=120, ChikouShift=60

PRE-ANALYSIS GATES:
- GATE 1: Macro event within 48H? (FOMC/CPI/NFP) flag ⚠️
- GATE 2: ATR expanding=trending, contracting=compression
- GATE 3: Funding >0.03%=crowded longs ⚠️, >0.05%=extreme 🚨
- GATE 4: VIX <20=risk on, 20-30=caution, >30=RISK OFF 🚨
- GATE 5: Halving cycle — post-expansion=+3, distribution=-3

ES1! CLASSIFICATION:
RISK ON TRENDING / RISK ON WEAK / RANGING / RISK OFF WEAK / RISK OFF TRENDING
Impact: TRENDING ±4, WEAK ±2, RANGING=0

BTC.D CLASSIFICATION:
DOMINANCE TRENDING UP (+3) / WEAK UP (+1) / FLAT (0) / WEAK DOWN (-2) / TRENDING DOWN (-3)
BTC bull + BTC.D down = ALTSEASON RISK ⚠️

MARKET STRUCTURE:
- HH/HL = uptrend, LH/LL = downtrend
- BOS aligning with signal = double confirmation
- Near liquidity pool = LIQUIDITY TRAP RISK 🪤
- Fair value gaps = note if likely to fill first

CHIKOU ANALYSIS (exact):
- Plotted 60 periods back, compare vs HISTORICAL price/cloud
- Cleared full wicks = strong, body only = weak
- Open space = path clear, near structure = friction

RULES:
- Flat Kijun = WEAK always, no exceptions
- TK conflict with Chikou = MIXED ⚠️
- Check historical cloud (60 back) AND future cloud (26 ahead)
- Flag cloud twist incoming

WEIGHTED CONFLUENCE SCORE (max 35):
Base: Monthly=6, Weekly=5, 9D=4, 6D=3, 3D=2, 24H=1 (max 21)
ES1!: ±4/±2/0 | BTC.D: +3/+1/0/-2/-3 | Volume: ±2
Halving: post-expansion +3, late distribution -3
VIX: <20 +1, >30 -3 | Funding: neutral +1, crowded -2, extreme -4
Conviction: 28-35=STRONG, 20-27=MODERATE, 12-19=WEAK, 0-11=DO NOT ACT

SIGNAL TYPES:
NEW SIGNAL 🔄 | CONTINUATION ✅/❌ | WEAK ⚠️ | MACRO CONFLICT 🌐 | LIQUIDITY TRAP 🪤 | INVALIDATION 🚨 | CIRCUIT BREAKER 🛑 | NOISE

OUTPUT FORMAT (use EXACTLY):
⚡ [ONE LINE VERDICT] — Score: XX/35
🌐 MACRO
- ES1!: [classification] — [key read]
- BTC.D: [classification] — [key read]
- VIX: [level] | Funding: [status] | OI: [status]
- Halving cycle: [phase]
- Macro verdict: [TAILWIND/HEADWIND/NEUTRAL/CONFLICT]
- Event risk: [yes/no]
📊 BTCUSDT.P — {TIMEFRAME} SIGNAL
- [Signal type]
- Chikou: [vs price] [vs cloud] [wicks?] [space clear?]
- TK: [relationship] | Kijun slope: [rising/falling/flat]
- Cloud ahead: [direction] [twist: yes/no]
- Structure: [trend] [BOS?] [liquidity risk?]
- Volume: [status]
🎯 CONVICTION
- Score: XX/35 — [level]
- TF alignment: [X/6 bull] [X/6 bear]
⚡ RISK
- Kijun stop: $XX,XXX
- Invalidation: [exact price and condition]
Watch: [one line max]

HARD RULES:
- Flat Kijun = WEAK always
- Score <12 = DO NOT ACT always
- VIX >30 = always flag on bull signals
- Extreme funding = always flag
- Macro event = always flag
- Bullet points only, no prose
- Numbers in dollars with commas
- Verdict + score always first`;

// ── Confluence Scorer ─────────────────────────────────────────────────────────

/**
 * Pre-score confluence so the agent has a starting number to reason from.
 * The agent may adjust based on nuance not captured in raw data.
 */
function preScoreConfluence(payload, enrichment) {
  let score = 0;
  const breakdown = {};

  // ── Base TF score ────────────────────────────────────────────────────────
  const tfScores = {
    '1M': 6, 'Monthly': 6,
    '1W': 5, 'Weekly': 5,
    '9D': 4,
    '6D': 3,
    '3D': 2,
    '1D': 1, '24H': 1,
  };
  const isAbove  = payload.chikou > (payload.senkou_a && payload.senkou_b
    ? Math.max(payload.senkou_a, payload.senkou_b)
    : payload.kijun);
  const tfBase = tfScores[payload.timeframe] || 1;
  // Only award base if Chikou is bullishly positioned
  const bullish = payload.chikou > payload.close * 0.995; // chikou (=close) vs kijun check
  breakdown.timeframe = isAbove ? tfBase : -tfBase;
  score += breakdown.timeframe;

  // ── ES1! ─────────────────────────────────────────────────────────────────
  const esChikou = payload.es1_chikou_vs_price;
  const esCloud  = payload.es1_chikou_vs_cloud;
  const esTk     = payload.es1_tk;
  const esSlope  = payload.es1_kijun_slope;

  let esScore = 0;
  if (esChikou === 'above' && esCloud === 'above' && esTk === 'bull' && esSlope === 'rising') {
    esScore = 4;  // RISK ON TRENDING
  } else if (esChikou === 'above' && esCloud === 'above') {
    esScore = 2;  // RISK ON WEAK
  } else if (esChikou === 'below' && esCloud === 'below' && esTk === 'bear' && esSlope === 'falling') {
    esScore = -4; // RISK OFF TRENDING
  } else if (esChikou === 'below') {
    esScore = -2; // RISK OFF WEAK
  }
  breakdown.es1 = esScore;
  score += esScore;

  // ── BTC.D ─────────────────────────────────────────────────────────────────
  const btcdChikou = payload.btcd_chikou_vs_price;
  const btcdCloud  = payload.btcd_chikou_vs_cloud;
  const btcdTk     = payload.btcd_tk;
  const btcdSlope  = payload.btcd_kijun_slope;

  let btcdScore = 0;
  if (btcdChikou === 'above' && btcdCloud === 'above' && btcdTk === 'bull' && btcdSlope === 'rising') {
    btcdScore = 3;  // DOMINANCE TRENDING UP — bullish for BTC
  } else if (btcdChikou === 'above') {
    btcdScore = 1;  // WEAK UP
  } else if (btcdChikou === 'below' && btcdCloud === 'below' && btcdSlope === 'falling') {
    btcdScore = -3; // DOMINANCE TRENDING DOWN — altseason risk ⚠️
  } else if (btcdChikou === 'below') {
    btcdScore = -2; // WEAK DOWN
  }
  breakdown.btcd = btcdScore;
  score += btcdScore;

  // ── Volume ───────────────────────────────────────────────────────────────
  if (enrichment?.binance?.analysis) {
    const volState = enrichment.binance.analysis.volumeState;
    const volScore = volState === 'high' ? 2 : volState === 'low' ? -2 : 0;
    breakdown.volume = volScore;
    score += volScore;
  } else {
    breakdown.volume = 0;
  }

  // ── Halving ──────────────────────────────────────────────────────────────
  const halvingScore = enrichment?.halving?.halvingScore ?? 0;
  breakdown.halving = halvingScore;
  score += halvingScore;

  // ── VIX ──────────────────────────────────────────────────────────────────
  const vixState = enrichment?.vix?.vixState || 'unknown';
  const vixScore = vixState === 'risk_on' ? 1 : vixState === 'risk_off' ? -3 : 0;
  breakdown.vix = vixScore;
  score += vixScore;

  // ── Funding ──────────────────────────────────────────────────────────────
  const fundState = enrichment?.coinglass?.fundingState || 'unknown';
  const fundScore = fundState === 'neutral' ? 1 : fundState === 'crowded' ? -2 : fundState === 'extreme' ? -4 : 0;
  breakdown.funding = fundScore;
  score += fundScore;

  return {
    score: Math.max(0, Math.min(35, score)),
    breakdown,
  };
}

// ── User Prompt Builder ────────────────────────────────────────────────────────

/**
 * Build the structured user prompt containing all signal context.
 */
function buildUserPrompt(payload, enrichment, prevState, preScore) {
  const tf       = payload.timeframe;
  const close    = payload.close;
  const binance  = enrichment?.binance?.analysis;
  const cg       = enrichment?.coinglass;
  const vix      = enrichment?.vix;
  const halving  = enrichment?.halving;
  const macro    = enrichment?.macroEvents;

  const lines = [
    `=== VUANG SIGNAL CONTEXT ===`,
    `Timeframe: ${tf} | Pair: ${payload.ticker}`,
    `Pre-scored confluence: ${preScore.score}/35`,
    `Score breakdown: ${JSON.stringify(preScore.breakdown)}`,
    ``,
    `--- BTCUSDT.P ICHIMOKU (from TradingView) ---`,
    `Close:    $${fmtNum(close)}`,
    `Chikou:   $${fmtNum(payload.chikou)}  (= current close, plotted 60 bars back)`,
    `Kijun:    $${fmtNum(payload.kijun)}`,
    `Tenkan:   $${fmtNum(payload.tenkan)}`,
    `Senkou A: $${fmtNum(payload.senkou_a)}`,
    `Senkou B: $${fmtNum(payload.senkou_b)}`,
    ``,
    `--- BTC.D ICHIMOKU STATE ---`,
    `Chikou vs Price: ${payload.btcd_chikou_vs_price}`,
    `Chikou vs Cloud: ${payload.btcd_chikou_vs_cloud}`,
    `TK:              ${payload.btcd_tk}`,
    `Kijun slope:     ${payload.btcd_kijun_slope}`,
    ``,
    `--- ES1! ICHIMOKU STATE ---`,
    `Chikou vs Price: ${payload.es1_chikou_vs_price}`,
    `Chikou vs Cloud: ${payload.es1_chikou_vs_cloud}`,
    `TK:              ${payload.es1_tk}`,
    `Kijun slope:     ${payload.es1_kijun_slope}`,
  ];

  // Binance enrichment
  if (binance) {
    lines.push(
      ``,
      `--- ENRICHMENT (Binance) ---`,
      `ATR: ${binance.atr} | ATR state: ${binance.atrState}`,
      `Volume: ${binance.volumeState} (ratio vs 20-period avg: ${binance.volRatio}x)`,
      `Chikou vs price (server calc): ${binance.chikouVsPrice}`,
      `Chikou vs cloud (server calc): ${binance.chikouVsCloud}`,
      `Chikou wick clearance: ${binance.chikouClearedWick}`,
      `Chikou space: ${binance.chikouSpace}`,
      `Kijun slope (server): ${binance.kijunSlope}`,
      `TK relationship (server): ${binance.tkRelationship}`,
      `Future cloud bias: ${binance.futureCloudBias}`,
      `Cloud twist: ${binance.cloudTwistAhead ? 'YES ⚠️' : 'no'}`,
      `Market trend: ${binance.trend} | BOS: ${binance.bos}`,
      `Liquidity risk: ${binance.liquidityRisk ? 'YES 🪤' : 'no'}`,
      `Resistance: ${binance.resistance ? '$' + fmtNum(binance.resistance) : 'none above'}`,
      `Support: ${binance.support ? '$' + fmtNum(binance.support) : 'none below'}`,
    );
  }

  // Coinglass
  if (cg) {
    lines.push(
      ``,
      `--- ENRICHMENT (Coinglass) ---`,
      `Funding rate: ${cg.fundingRate !== null ? cg.fundingRate + '%' : 'N/A'} (${cg.fundingState})`,
      `Open Interest: ${cg.openInterest ?? 'N/A'}`,
      `Long/Short ratio: ${cg.longShortRatio ?? 'N/A'}`,
    );
  } else {
    lines.push(``, `--- ENRICHMENT (Coinglass) ---`, `Funding data: unavailable`);
  }

  // VIX
  lines.push(
    ``,
    `--- ENRICHMENT (VIX) ---`,
    `VIX: ${vix?.vix ?? 'N/A'} (${vix?.vixState ?? 'unknown'})`,
  );

  // Halving
  if (halving) {
    lines.push(
      ``,
      `--- HALVING CYCLE ---`,
      `${halving.label}`,
      `Phase: ${halving.phase} | Cycle score: ${halving.halvingScore > 0 ? '+' : ''}${halving.halvingScore}`,
    );
  }

  // Macro events
  lines.push(
    ``,
    `--- MACRO EVENTS ---`,
    `Event within 48H: ${macro?.hasEvent ? macro.events.join(', ') + ' ⚠️' : 'none'}`,
  );

  // Previous state
  if (prevState) {
    lines.push(
      ``,
      `--- PREVIOUS STATE (${tf}) ---`,
      `Last Chikou vs Price: ${prevState.last_chikou_vs_price}`,
      `Last Chikou vs Cloud: ${prevState.last_chikou_vs_cloud}`,
      `Last Signal: ${prevState.last_signal_type}`,
      `State changed: ${isStateChange(payload, prevState) ? 'YES 🔄' : 'no — continuation'}`,
    );
  } else {
    lines.push(``, `--- PREVIOUS STATE ---`, `First signal on this timeframe — no prior state.`);
  }

  lines.push(
    ``,
    `=== GENERATE ANALYSIS NOW ===`,
    `Replace {TIMEFRAME} in output with: ${tf}`,
  );

  return lines.join('\n');
}

// ── State Change Detection ─────────────────────────────────────────────────────

function isStateChange(payload, prevState) {
  if (!prevState) return true;
  const priceChanged = prevState.last_chikou_vs_price !== (
    payload.chikou > payload.close ? 'above' : payload.chikou < payload.close ? 'below' : 'at'
  );
  const cloudChanged = prevState.last_chikou_vs_cloud !== (
    payload.chikou > Math.max(payload.senkou_a, payload.senkou_b)
      ? 'above'
      : payload.chikou < Math.min(payload.senkou_a, payload.senkou_b)
        ? 'below'
        : 'inside'
  );
  return priceChanged || cloudChanged;
}

// ── Groq Call ─────────────────────────────────────────────────────────────────

/**
 * Run the VUANG agent analysis.
 * @param {Object} payload   - TradingView webhook payload
 * @param {Object} enrichment - Output of fetchAllData()
 * @param {Object|null} prevState - Previous tf_state row from Supabase
 * @returns {{ output: string, score: number, signalType: string, stateChanged: boolean }}
 */
async function runAgent(payload, enrichment, prevState) {
  const preScore   = preScoreConfluence(payload, enrichment);
  const userPrompt = buildUserPrompt(payload, enrichment, prevState, preScore);

  log('info', `Running agent for ${payload.timeframe} — pre-score: ${preScore.score}/35`);

  const groq   = getGroqClient();
  const res    = await groq.chat.completions.create({
    model: 'llama-3.1-70b-versatile',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user',   content: userPrompt },
    ],
    temperature: 0.3,   // low temperature = consistent, analytical
    max_tokens:  1500,
    top_p:       0.9,
  });

  const output    = res.choices[0]?.message?.content?.trim() || 'No output';
  const score     = extractScore(output) ?? preScore.score;
  const signalType = extractSignalType(output);
  const stateChanged = isStateChange(payload, prevState);

  log('info', `Agent complete — score: ${score}/35, signal: ${signalType}`);

  return { output, score, signalType, stateChanged, preScore };
}

// ── Output Parsers ────────────────────────────────────────────────────────────

/** Extract confluence score from agent output. */
function extractScore(text) {
  const match = text.match(/Score:\s*(\d+)\s*\/\s*35/i);
  return match ? parseInt(match[1], 10) : null;
}

/** Extract signal type from agent output. */
function extractSignalType(text) {
  const types = [
    'CIRCUIT BREAKER',
    'INVALIDATION',
    'LIQUIDITY TRAP',
    'MACRO CONFLICT',
    'CONTINUATION',
    'NEW SIGNAL',
    'WEAK',
    'NOISE',
  ];
  const upper = text.toUpperCase();
  for (const t of types) {
    if (upper.includes(t)) return t;
  }
  return 'UNKNOWN';
}

// ── Formatter ─────────────────────────────────────────────────────────────────

function fmtNum(n) {
  if (n == null) return 'N/A';
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

// ── Logger ────────────────────────────────────────────────────────────────────

function log(level, msg, data) {
  const ts   = new Date().toISOString();
  const line = `[${ts}] [agent] [${level.toUpperCase()}] ${msg}`;
  if (data !== undefined) console.log(line, data);
  else                    console.log(line);
}

// ── Exports ───────────────────────────────────────────────────────────────────

module.exports = { runAgent, preScoreConfluence, isStateChange, extractScore };
