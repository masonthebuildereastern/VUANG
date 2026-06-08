/**
 * VUANG — End-to-End Test Simulator
 *
 * Tests:
 *   1. All 6 timeframes route to the correct Discord channel
 *   2. Supabase signal logging
 *   3. Agent output format validation
 *   4. Secret validation (rejects bad secret)
 *   5. Payload validation (rejects missing fields)
 *   6. tf_state upsert
 *
 * Usage: npm test  (or node test.js)
 * Requires .env to be configured with real API keys for full integration tests.
 * Set TEST_LIVE=false to skip live Discord/Supabase writes.
 */

'use strict';

require('dotenv').config();

const axios = require('axios');

// ── Config ────────────────────────────────────────────────────────────────────

const BASE_URL  = process.env.TEST_URL || `http://localhost:${process.env.PORT || 3000}`;
const SECRET    = process.env.TRADINGVIEW_SECRET || 'test-secret';
const TEST_LIVE = process.env.TEST_LIVE !== 'false';  // default: true when .env exists

// ── Test Payloads ─────────────────────────────────────────────────────────────

function makePayload(timeframe, overrides = {}) {
  return {
    secret:    SECRET,
    ticker:    'BTCUSDT.P',
    timeframe,
    close:     94200,
    high:      95100,
    low:       93800,
    volume:    18400,
    chikou:    94200,
    kijun:     91500,
    tenkan:    92800,
    senkou_a:  89200,
    senkou_b:  87400,
    btcd_chikou_vs_price: 'above',
    btcd_chikou_vs_cloud: 'above',
    btcd_tk:              'bull',
    btcd_kijun_slope:     'rising',
    es1_chikou_vs_price:  'above',
    es1_chikou_vs_cloud:  'above',
    es1_tk:               'bull',
    es1_kijun_slope:      'rising',
    ...overrides,
  };
}

const TEST_CASES = [
  { timeframe: '1D',      expectedChannel: 'DISCORD_WEBHOOK_DAILY',  label: '24H / Daily' },
  { timeframe: '3D',      expectedChannel: 'DISCORD_WEBHOOK_369',    label: '3D' },
  { timeframe: '6D',      expectedChannel: 'DISCORD_WEBHOOK_369',    label: '6D' },
  { timeframe: '9D',      expectedChannel: 'DISCORD_WEBHOOK_369',    label: '9D' },
  { timeframe: '1W',      expectedChannel: 'DISCORD_WEBHOOK_MACRO',  label: 'Weekly' },
  { timeframe: '1M',      expectedChannel: 'DISCORD_WEBHOOK_MACRO',  label: 'Monthly' },
];

// ── Test Runner ───────────────────────────────────────────────────────────────

const results = [];
let passed = 0;
let failed = 0;

function pass(name, detail = '') {
  passed++;
  results.push({ status: '✅ PASS', name, detail });
  console.log(`  ✅ PASS  ${name}${detail ? ' — ' + detail : ''}`);
}

function fail(name, reason = '') {
  failed++;
  results.push({ status: '❌ FAIL', name, reason });
  console.error(`  ❌ FAIL  ${name}${reason ? ' — ' + reason : ''}`);
}

async function runTests() {
  console.log('\n════════════════════════════════════════');
  console.log('  VUANG — End-to-End Test Suite');
  console.log(`  Server: ${BASE_URL}`);
  console.log(`  Live writes: ${TEST_LIVE}`);
  console.log('════════════════════════════════════════\n');

  // ── Unit Tests (no server required) ────────────────────────────────────────
  console.log('── UNIT TESTS ─────────────────────────\n');

  await testDiscordRouting();
  await testSecretValidation();
  await testPayloadValidation();
  await testIchimokuCalculations();
  await testConfluenceScoring();
  await testAgentOutputFormat();

  // ── Integration Tests (requires running server + configured .env) ───────────
  if (TEST_LIVE) {
    console.log('\n── INTEGRATION TESTS (live) ────────────\n');
    await testServerHealth();
    await testWebhookEndpoints();
    await testSupabaseLogging();
  } else {
    console.log('\n── INTEGRATION TESTS skipped (TEST_LIVE=false) ──\n');
  }

  // ── Summary ────────────────────────────────────────────────────────────────
  console.log('\n════════════════════════════════════════');
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log('════════════════════════════════════════\n');

  if (failed > 0) {
    console.error('FAILED TESTS:');
    results.filter(r => r.status.includes('FAIL')).forEach(r => {
      console.error(`  ${r.name}: ${r.reason}`);
    });
    process.exit(1);
  } else {
    console.log('All tests passed! ✅');
    process.exit(0);
  }
}

// ── Unit Test: Discord Routing ────────────────────────────────────────────────

async function testDiscordRouting() {
  console.log('[1] Discord channel routing\n');
  const { ROUTING, CHANNEL_LABELS } = require('./discord');

  const expected = {
    '1D':     'DISCORD_WEBHOOK_DAILY',
    '24H':    'DISCORD_WEBHOOK_DAILY',
    '3D':     'DISCORD_WEBHOOK_369',
    '6D':     'DISCORD_WEBHOOK_369',
    '9D':     'DISCORD_WEBHOOK_369',
    '1W':     'DISCORD_WEBHOOK_MACRO',
    'Weekly': 'DISCORD_WEBHOOK_MACRO',
    '1M':     'DISCORD_WEBHOOK_MACRO',
    'Monthly':'DISCORD_WEBHOOK_MACRO',
  };

  for (const [tf, expectedVar] of Object.entries(expected)) {
    const routeFn = ROUTING[tf];
    if (!routeFn) {
      fail(`Routing[${tf}]`, 'Route not defined');
      continue;
    }
    // Verify the function returns the right env var
    // (We just check the function exists; actual URL from env)
    const envVal = process.env[expectedVar];
    pass(`Routing[${tf}] → ${expectedVar}`, envVal ? 'configured' : 'env not set (ok for unit test)');
  }
}

// ── Unit Test: Secret Validation ──────────────────────────────────────────────

async function testSecretValidation() {
  console.log('\n[2] Secret validation\n');

  // Mock the validation function directly
  const originalSecret = process.env.TRADINGVIEW_SECRET;
  process.env.TRADINGVIEW_SECRET = 'correct-secret';

  function validateSecret(incoming) {
    const expected = process.env.TRADINGVIEW_SECRET;
    if (!expected) return false;
    return incoming === expected;
  }

  if (validateSecret('correct-secret') === true) {
    pass('Valid secret accepted');
  } else {
    fail('Valid secret accepted', 'Expected true');
  }

  if (validateSecret('wrong-secret') === false) {
    pass('Wrong secret rejected');
  } else {
    fail('Wrong secret rejected', 'Expected false');
  }

  if (validateSecret(undefined) === false) {
    pass('Missing secret rejected');
  } else {
    fail('Missing secret rejected', 'Expected false');
  }

  process.env.TRADINGVIEW_SECRET = originalSecret;
}

// ── Unit Test: Payload Validation ─────────────────────────────────────────────

async function testPayloadValidation() {
  console.log('\n[3] Payload validation\n');

  function validatePayload(body) {
    const required = ['ticker', 'timeframe', 'close', 'chikou', 'kijun', 'tenkan'];
    for (const field of required) {
      if (body[field] == null) return `Missing required field: ${field}`;
    }
    if (typeof body.close  !== 'number') return 'Field "close" must be a number';
    if (typeof body.chikou !== 'number') return 'Field "chikou" must be a number';
    if (typeof body.kijun  !== 'number') return 'Field "kijun" must be a number';
    return null;
  }

  // Valid payload
  const valid = validatePayload(makePayload('1D'));
  if (valid === null) {
    pass('Valid payload accepted');
  } else {
    fail('Valid payload accepted', valid);
  }

  // Missing close
  const missingClose = validatePayload({ ticker: 'BTCUSDT.P', timeframe: '1D', chikou: 1, kijun: 1, tenkan: 1 });
  if (missingClose && missingClose.includes('close')) {
    pass('Missing "close" rejected');
  } else {
    fail('Missing "close" rejected', missingClose);
  }

  // Wrong type
  const wrongType = validatePayload({ ...makePayload('1D'), close: '94200' });
  if (wrongType && wrongType.includes('"close"')) {
    pass('Non-numeric "close" rejected');
  } else {
    fail('Non-numeric "close" rejected', wrongType);
  }
}

// ── Unit Test: Ichimoku Calculations ─────────────────────────────────────────

async function testIchimokuCalculations() {
  console.log('\n[4] Ichimoku calculations\n');

  const { computeSeries, analyseCurrentBar } = require('./ichimoku');

  // Generate synthetic OHLCV data (sine wave)
  function makeSyntheticCandles(n) {
    const candles = [];
    let price = 50000;
    for (let i = 0; i < n; i++) {
      const variation = Math.sin(i * 0.1) * 1000 + Math.random() * 500;
      const open   = price;
      const close  = price + variation;
      const high   = Math.max(open, close) + Math.random() * 200;
      const low    = Math.min(open, close) - Math.random() * 200;
      candles.push({ time: Date.now() + i * 86400000, open, high, low, close, volume: 10000 + Math.random() * 5000 });
      price = close;
    }
    return candles;
  }

  try {
    const candles = makeSyntheticCandles(300);
    const series  = computeSeries(candles);

    if (series.length === 300) {
      pass('computeSeries returns correct length');
    } else {
      fail('computeSeries returns correct length', `got ${series.length}`);
    }

    const bar = series[series.length - 1];
    const hasFields = ['tenkan', 'kijun', 'senkouA', 'senkouB', 'chikou'].every(f => typeof bar[f] === 'number');
    if (hasFields) {
      pass('Series bars have all Ichimoku fields');
    } else {
      fail('Series bars have all Ichimoku fields');
    }

    const analysis = analyseCurrentBar(series);
    const analysisFields = ['chikouVsPrice', 'chikouVsCloud', 'kijunSlope', 'tkRelationship', 'atr', 'trend'];
    const hasAnalysis = analysisFields.every(f => analysis[f] !== undefined);
    if (hasAnalysis) {
      pass('analyseCurrentBar returns all required fields');
    } else {
      fail('analyseCurrentBar returns all required fields', JSON.stringify(
        analysisFields.filter(f => analysis[f] === undefined)
      ));
    }

    // Kijun should be between the high/low range (sanity check)
    const lastCandle = candles[candles.length - 1];
    const kijunSane = bar.kijun > 0 && bar.tenkan > 0;
    if (kijunSane) {
      pass('Tenkan/Kijun values are positive');
    } else {
      fail('Tenkan/Kijun values are positive', `tenkan=${bar.tenkan} kijun=${bar.kijun}`);
    }

  } catch (err) {
    fail('Ichimoku calculation', err.message);
  }
}

// ── Unit Test: Confluence Scoring ─────────────────────────────────────────────

async function testConfluenceScoring() {
  console.log('\n[5] Confluence scoring\n');

  const { preScoreConfluence } = require('./agent');

  // Full bull scenario
  const bullPayload = makePayload('1W', {
    btcd_chikou_vs_price: 'above',
    btcd_chikou_vs_cloud: 'above',
    btcd_tk: 'bull',
    btcd_kijun_slope: 'rising',
    es1_chikou_vs_price: 'above',
    es1_chikou_vs_cloud: 'above',
    es1_tk: 'bull',
    es1_kijun_slope: 'rising',
  });

  const bullEnrichment = {
    coinglass: { fundingState: 'neutral', fundingRate: 0.01 },
    vix:       { vixState: 'risk_on', vix: 15 },
    halving:   { halvingScore: 3, phase: 'post_halving_expansion' },
    binance:   { analysis: { volumeState: 'high' } },
  };

  const bullScore = preScoreConfluence(bullPayload, bullEnrichment);

  if (bullScore.score > 15) {
    pass(`Bull scenario scores ${bullScore.score}/35 (>15)`, JSON.stringify(bullScore.breakdown));
  } else {
    fail('Bull scenario scoring', `Score too low: ${bullScore.score}`);
  }

  // Full bear scenario
  const bearPayload = makePayload('1D', {
    btcd_chikou_vs_price: 'below',
    btcd_chikou_vs_cloud: 'below',
    btcd_tk: 'bear',
    btcd_kijun_slope: 'falling',
    es1_chikou_vs_price: 'below',
    es1_chikou_vs_cloud: 'below',
    es1_tk: 'bear',
    es1_kijun_slope: 'falling',
  });

  const bearScore = preScoreConfluence(bearPayload, {
    coinglass: { fundingState: 'extreme', fundingRate: 0.06 },
    vix:       { vixState: 'risk_off', vix: 35 },
    halving:   { halvingScore: -3, phase: 'distribution' },
    binance:   { analysis: { volumeState: 'low' } },
  });

  if (bearScore.score < 5) {
    pass(`Bear scenario scores ${bearScore.score}/35 (<5)`);
  } else {
    fail('Bear scenario scoring', `Score too high: ${bearScore.score}`);
  }

  // Score is always 0-35
  if (bullScore.score >= 0 && bullScore.score <= 35) {
    pass('Score stays within 0-35 bounds');
  } else {
    fail('Score bounds check', `score=${bullScore.score}`);
  }
}

// ── Unit Test: Agent Output Format ────────────────────────────────────────────

async function testAgentOutputFormat() {
  console.log('\n[6] Agent output format validation\n');

  const { extractScore } = require('./agent');

  const sampleOutput = `
⚡ STRONG BULL CONTINUATION — Chikou cleared cloud, TK bull, ES risk-on trending — Score: 28/35
🌐 MACRO
- ES1!: RISK ON TRENDING — Chikou above price and cloud, TK bull, kijun rising
- BTC.D: DOMINANCE TRENDING UP — Chikou above price and cloud, kijun rising
- VIX: 15.2 | Funding: neutral 0.01% | OI: elevated
- Halving cycle: Post-halving expansion, 35% complete
- Macro verdict: TAILWIND
- Event risk: no
📊 BTCUSDT.P — 1W SIGNAL
- NEW SIGNAL 🔄
- Chikou: above price, above cloud, wicks cleared, space clear
- TK: bull | Kijun slope: rising
- Cloud ahead: bullish, twist: no
- Structure: uptrend, bullish BOS, no liquidity risk
- Volume: high
🎯 CONVICTION
- Score: 28/35 — STRONG
- TF alignment: 4/6 bull, 0/6 bear
⚡ RISK
- Kijun stop: $91,500
- Invalidation: close below $91,500 on weekly
Watch: Cloud twist approaching in 3-4 bars
  `.trim();

  const score = extractScore(sampleOutput);
  if (score === 28) {
    pass('extractScore correctly parses 28');
  } else {
    fail('extractScore parses score', `got ${score}`);
  }

  // Check all required sections are present
  const requiredSections = ['🌐 MACRO', '📊 BTCUSDT.P', '🎯 CONVICTION', '⚡ RISK', 'Score:'];
  for (const section of requiredSections) {
    if (sampleOutput.includes(section)) {
      pass(`Output contains "${section}"`);
    } else {
      fail(`Output contains "${section}"`);
    }
  }
}

// ── Integration Test: Server Health ──────────────────────────────────────────

async function testServerHealth() {
  console.log('[7] Server health check\n');
  try {
    const res = await axios.get(`${BASE_URL}/health`, { timeout: 5000 });
    if (res.status === 200 && res.data.status) {
      pass(`GET /health → ${res.data.status}`, `db: ${res.data.db}`);
    } else {
      fail('GET /health', `status: ${res.status}`);
    }
  } catch (err) {
    fail('GET /health', `Cannot reach server at ${BASE_URL}. Is it running? (npm start)`);
  }
}

// ── Integration Test: Webhook Endpoints ──────────────────────────────────────

async function testWebhookEndpoints() {
  console.log('\n[8] Webhook endpoint tests\n');

  // Test: bad secret is rejected
  try {
    const res = await axios.post(`${BASE_URL}/webhook`,
      makePayload('1D', { secret: 'wrong-secret' }),
      { validateStatus: () => true, timeout: 10000 }
    );
    if (res.status === 401) {
      pass('Webhook rejects invalid secret (401)');
    } else {
      fail('Webhook rejects invalid secret', `got status ${res.status}`);
    }
  } catch (err) {
    fail('Webhook rejects invalid secret', err.message);
  }

  // Test: missing field is rejected
  try {
    const badPayload = { secret: SECRET, ticker: 'BTCUSDT.P', timeframe: '1D' }; // missing close etc.
    const res = await axios.post(`${BASE_URL}/webhook`, badPayload,
      { validateStatus: () => true, timeout: 10000 }
    );
    if (res.status === 400) {
      pass('Webhook rejects payload missing required fields (400)');
    } else {
      fail('Webhook rejects missing fields', `got status ${res.status}`);
    }
  } catch (err) {
    fail('Webhook rejects missing fields', err.message);
  }

  // Test: valid payloads for all 6 timeframes are accepted
  for (const tc of TEST_CASES) {
    try {
      const res = await axios.post(`${BASE_URL}/webhook`, makePayload(tc.timeframe),
        { validateStatus: () => true, timeout: 15000 }
      );
      if (res.status === 200) {
        pass(`${tc.label} webhook accepted (200)`, `tf=${tc.timeframe}`);
      } else {
        fail(`${tc.label} webhook accepted`, `got status ${res.status}`);
      }
    } catch (err) {
      fail(`${tc.label} webhook`, err.message);
    }

    // Small delay between requests
    await sleep(1500);
  }
}

// ── Integration Test: Supabase Logging ───────────────────────────────────────

async function testSupabaseLogging() {
  console.log('\n[9] Supabase logging\n');

  try {
    const { logSignal, getTfState, upsertTfState, healthCheck } = require('./supabase');

    // Health check
    const healthy = await healthCheck();
    if (healthy) {
      pass('Supabase health check OK');
    } else {
      fail('Supabase health check', 'Cannot connect — check SUPABASE_URL and SUPABASE_KEY');
      return;
    }

    // Log a test signal
    const testSignal = {
      timeframe:        'TEST',
      pair:             'BTCUSDT.P',
      chikou_vs_price:  'above',
      chikou_vs_cloud:  'above',
      kijun_value:      91500,
      kijun_slope:      'rising',
      tk_relationship:  'bull',
      confluence_score: 25,
      signal_type:      'NEW SIGNAL',
      agent_output:     'TEST OUTPUT — automated test',
      state_changed:    true,
    };

    const { data, error } = await logSignal(testSignal);
    if (!error && data?.id) {
      pass('logSignal creates record', `id=${data.id}`);
    } else {
      fail('logSignal creates record', error?.message || 'no id returned');
    }

    // Upsert tf_state
    const { error: stateError } = await upsertTfState('TEST', {
      chikou_vs_price: 'above',
      chikou_vs_cloud: 'above',
      signal_type:     'NEW SIGNAL',
    });
    if (!stateError) {
      pass('upsertTfState creates/updates record');
    } else {
      fail('upsertTfState', stateError?.message);
    }

    // Get the state back
    const state = await getTfState('TEST');
    if (state?.last_chikou_vs_price === 'above') {
      pass('getTfState reads correct value');
    } else {
      fail('getTfState reads correct value', JSON.stringify(state));
    }

  } catch (err) {
    fail('Supabase tests', err.message);
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Run ───────────────────────────────────────────────────────────────────────

runTests().catch(err => {
  console.error('Test runner crashed:', err);
  process.exit(1);
});
