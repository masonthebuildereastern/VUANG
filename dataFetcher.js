/**
 * VUANG — Data Fetcher
 * Sources: Binance OHLCV, Coinglass (funding/OI/LS), Yahoo VIX, Halving cycle
 * All failures are non-fatal — enrichment degrades gracefully.
 */

'use strict';

require('dotenv').config();
const axios = require('axios');
const { computeSeries, analyseCurrentBar } = require('./ichimoku');

// ── Constants ─────────────────────────────────────────────────────────────────

const BINANCE_BASE  = 'https://api.binance.com/api/v3';
const COINGLASS_BASE = 'https://open-api.coinglass.com/public/v2';
const VIX_URL       = 'https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX';
const BLOCK_HEIGHT_URL = 'https://blockchain.info/q/getblockcount';

// BTC halving block heights
const HALVING_BLOCKS = [210000, 420000, 630000, 840000, 1050000];

// Timeframe → Binance interval map
const TF_TO_INTERVAL = {
  '24H': '1d',
  '1D':  '1d',
  '3D':  '3d',
  '6D':  '1d',   // Binance has no 6D; use 1D and aggregate
  '9D':  '1d',   // Same
  '1W':  '1w',
  'Weekly': '1w',
  '1M':  '1M',
  'Monthly': '1M',
};

// Bars needed per timeframe for full Ichimoku (120 senkou + 60 shift + buffer)
const BARS_NEEDED = 250;

// ── Binance OHLCV ─────────────────────────────────────────────────────────────

/**
 * Fetch OHLCV candles from Binance.
 * @param {string} symbol - e.g. 'BTCUSDT'
 * @param {string} interval - e.g. '1d'
 * @param {number} limit - number of candles
 * @returns {Array<{time,open,high,low,close,volume}>}
 */
async function fetchBinanceOHLCV(symbol, interval, limit = BARS_NEEDED) {
  const url = `${BINANCE_BASE}/klines`;
  const params = { symbol, interval, limit };

  const res = await axios.get(url, { params, timeout: 8000 });

  return res.data.map(k => ({
    time:   k[0],
    open:   parseFloat(k[1]),
    high:   parseFloat(k[2]),
    low:    parseFloat(k[3]),
    close:  parseFloat(k[4]),
    volume: parseFloat(k[5]),
  }));
}

/**
 * Get enriched Ichimoku analysis from Binance data for the current timeframe.
 * Falls back to null on any error.
 */
async function getBinanceIchimoku(timeframe) {
  try {
    const interval = TF_TO_INTERVAL[timeframe] || '1d';
    const candles  = await fetchBinanceOHLCV('BTCUSDT', interval);
    const series   = computeSeries(candles);
    const analysis = analyseCurrentBar(series);
    return { candles, series, analysis };
  } catch (err) {
    log('warn', 'Binance OHLCV fetch failed', err.message);
    return null;
  }
}

// ── Coinglass ─────────────────────────────────────────────────────────────────

/**
 * Fetch funding rate, open interest, and long/short ratio for BTCUSDT perpetual.
 * Returns null if API key missing or request fails.
 */
async function getCoinglassData() {
  const apiKey = process.env.COINGLASS_API_KEY;
  if (!apiKey) {
    log('warn', 'COINGLASS_API_KEY not set — skipping funding data');
    return null;
  }

  try {
    // Funding rate
    const fundingRes = await axios.get(`${COINGLASS_BASE}/funding`, {
      params: { symbol: 'BTC' },
      headers: { 'coinglassSecret': apiKey },
      timeout: 8000,
    });

    const fundingData = fundingRes.data?.data;
    let fundingRate = null;
    if (Array.isArray(fundingData)) {
      const binance = fundingData.find(
        d => d.exchangeName?.toLowerCase() === 'binance'
      );
      if (binance) fundingRate = parseFloat(binance.fundingRate) * 100; // as %
    }

    // Open interest — try OI endpoint
    let openInterest = null;
    let longShortRatio = null;

    try {
      const oiRes = await axios.get(`${COINGLASS_BASE}/open_interest`, {
        params: { symbol: 'BTC', interval: '1h' },
        headers: { 'coinglassSecret': apiKey },
        timeout: 8000,
      });
      const oiData = oiRes.data?.data;
      if (Array.isArray(oiData) && oiData.length > 0) {
        openInterest = oiData[oiData.length - 1].openInterest;
      }
    } catch (_) { /* non-fatal */ }

    try {
      const lsRes = await axios.get(`${COINGLASS_BASE}/long_short_account`, {
        params: { symbol: 'BTCUSDT', interval: '1h' },
        headers: { 'coinglassSecret': apiKey },
        timeout: 8000,
      });
      const lsData = lsRes.data?.data;
      if (Array.isArray(lsData) && lsData.length > 0) {
        const latest = lsData[lsData.length - 1];
        longShortRatio = latest.longAccount / latest.shortAccount;
      }
    } catch (_) { /* non-fatal */ }

    const fundingState = classifyFunding(fundingRate);

    return {
      fundingRate:    fundingRate !== null ? +fundingRate.toFixed(4) : null,
      fundingState,   // 'neutral' | 'crowded' | 'extreme' | 'negative'
      openInterest,
      longShortRatio: longShortRatio !== null ? +longShortRatio.toFixed(3) : null,
    };
  } catch (err) {
    log('warn', 'Coinglass request failed', err.message);
    return null;
  }
}

/**
 * Classify funding rate for gate check.
 */
function classifyFunding(rate) {
  if (rate === null) return 'unknown';
  if (rate > 0.05)  return 'extreme';   // 🚨
  if (rate > 0.03)  return 'crowded';   // ⚠️
  if (rate < 0)     return 'negative';  // shorts paying
  return 'neutral';
}

// ── VIX (Yahoo Finance) ───────────────────────────────────────────────────────

/**
 * Fetch current VIX level from Yahoo Finance public API.
 */
async function getVIX() {
  try {
    const res = await axios.get(VIX_URL, {
      params: { interval: '1d', range: '5d' },
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Accept': 'application/json',
      },
      timeout: 8000,
    });

    const result = res.data?.chart?.result?.[0];
    if (!result) throw new Error('No VIX data in response');

    const closes = result.indicators?.quote?.[0]?.close;
    if (!Array.isArray(closes)) throw new Error('No VIX close array');

    // Get last non-null close
    let vix = null;
    for (let i = closes.length - 1; i >= 0; i--) {
      if (closes[i] !== null) { vix = closes[i]; break; }
    }
    if (vix === null) throw new Error('All VIX closes null');

    const vixState = classifyVIX(vix);
    return { vix: +vix.toFixed(2), vixState };
  } catch (err) {
    log('warn', 'VIX fetch failed', err.message);
    return { vix: null, vixState: 'unknown' };
  }
}

/**
 * Classify VIX regime.
 */
function classifyVIX(vix) {
  if (vix < 20)  return 'risk_on';    // +1 confluence
  if (vix <= 30) return 'caution';    //  0
  return 'risk_off';                  // -3 🚨
}

// ── Halving Cycle ─────────────────────────────────────────────────────────────

/**
 * Calculate Bitcoin halving cycle phase using blockchain.info block height.
 * Falls back to an approximation using date if API fails.
 */
async function getHalvingCycle() {
  let blockHeight = null;

  try {
    const res = await axios.get(BLOCK_HEIGHT_URL, { timeout: 8000 });
    blockHeight = parseInt(res.data, 10);
  } catch (_) {
    // Approximate block height: genesis 2009-01-03, ~144 blocks/day
    const genesisMs = new Date('2009-01-03').getTime();
    const elapsed   = (Date.now() - genesisMs) / (1000 * 60 * 10); // 10-min blocks
    blockHeight     = Math.floor(elapsed);
    log('warn', 'Block height API failed — using approximation', blockHeight);
  }

  // Find current halving epoch
  let epoch = 0;
  for (let i = HALVING_BLOCKS.length - 1; i >= 0; i--) {
    if (blockHeight >= HALVING_BLOCKS[i]) { epoch = i + 1; break; }
  }

  const nextHalving  = HALVING_BLOCKS[epoch] || HALVING_BLOCKS[HALVING_BLOCKS.length - 1] + 210000;
  const blocksToNext = nextHalving - blockHeight;
  const daysToNext   = Math.round(blocksToNext / 144);

  // Cycle position: where in the 210,000-block epoch are we?
  const epochStart    = HALVING_BLOCKS[epoch - 1] || 0;
  const epochLength   = 210000;
  const blocksInEpoch = blockHeight - epochStart;
  const cyclePercent  = (blocksInEpoch / epochLength * 100).toFixed(1);

  // Phase classification for confluence scoring
  // Post-halving expansion phase (~0-40% of cycle): bullish +3
  // Late distribution phase (~75-100%): bearish -3
  let phase, halvingScore;
  if (cyclePercent < 15) {
    phase = 'early_post_halving'; halvingScore = 2;
  } else if (cyclePercent < 40) {
    phase = 'post_halving_expansion'; halvingScore = 3;
  } else if (cyclePercent < 65) {
    phase = 'mid_cycle'; halvingScore = 1;
  } else if (cyclePercent < 80) {
    phase = 'late_cycle'; halvingScore = 0;
  } else {
    phase = 'distribution'; halvingScore = -3;
  }

  return {
    blockHeight,
    epoch,
    blocksToNext,
    daysToNext,
    cyclePercent: parseFloat(cyclePercent),
    phase,
    halvingScore,
    label: `Epoch ${epoch}, ${cyclePercent}% complete (${daysToNext}d to next halving)`,
  };
}

// ── Macro Event Calendar (lightweight) ───────────────────────────────────────

/**
 * Check if any known macro events (FOMC/CPI/NFP) fall within the next 48 hours.
 * This is a static approximation — production should integrate a real calendar API.
 * Dates are recurrence-based: FOMC ~8x/year, CPI ~monthly, NFP ~monthly.
 *
 * Returns { hasEvent: bool, events: string[] }
 */
function checkMacroEvents() {
  const now     = new Date();
  const in48h   = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const events  = [];

  // FOMC meetings — typically 2nd/3rd Wednesday of Jan, Mar, May, Jun, Jul, Sep, Oct, Nov, Dec
  // Simplified: check if we're within 2 days of 3rd Wednesday of those months
  const fomcMonths = [0, 1, 2, 4, 5, 6, 8, 9, 10, 11]; // 0-indexed
  const month = now.getMonth();
  if (fomcMonths.includes(month)) {
    const thirdWed = getNthWeekday(now.getFullYear(), month, 3, 3); // 3rd Wednesday
    if (Math.abs(thirdWed - now) < 2 * 24 * 60 * 60 * 1000) {
      events.push('FOMC (approx)');
    }
  }

  // CPI: typically 2nd or 3rd Wednesday each month
  const secondWed = getNthWeekday(now.getFullYear(), month, 3, 2);
  if (Math.abs(secondWed - now) < 2 * 24 * 60 * 60 * 1000) {
    events.push('CPI (approx)');
  }

  // NFP: typically first Friday of the month
  const firstFri = getNthWeekday(now.getFullYear(), month, 5, 1);
  if (Math.abs(firstFri - now) < 2 * 24 * 60 * 60 * 1000) {
    events.push('NFP (approx)');
  }

  return { hasEvent: events.length > 0, events };
}

/** Returns the timestamp of the Nth occurrence of `weekday` (0=Sun…6=Sat) in year/month. */
function getNthWeekday(year, month, weekday, n) {
  let count = 0;
  const d   = new Date(year, month, 1);
  while (true) {
    if (d.getDay() === weekday) { count++; if (count === n) return d.getTime(); }
    d.setDate(d.getDate() + 1);
    if (d.getMonth() !== month) return null; // not found
  }
}

// ── Master Fetch ──────────────────────────────────────────────────────────────

/**
 * Fetch all enrichment data in parallel.
 * Individual failures do not block — returns partial data.
 *
 * @param {string} timeframe - e.g. '1D', '3D', '1W'
 * @returns {Object} enrichment
 */
async function fetchAllData(timeframe) {
  log('info', `Fetching enrichment data for ${timeframe}`);

  const [binanceResult, coinglassResult, vixResult, halvingResult] = await Promise.allSettled([
    getBinanceIchimoku(timeframe),
    getCoinglassData(),
    getVIX(),
    getHalvingCycle(),
  ]);

  const macro = checkMacroEvents();

  const enrichment = {
    binance:  binanceResult.status  === 'fulfilled' ? binanceResult.value  : null,
    coinglass: coinglassResult.status === 'fulfilled' ? coinglassResult.value : null,
    vix:      vixResult.status       === 'fulfilled' ? vixResult.value       : { vix: null, vixState: 'unknown' },
    halving:  halvingResult.status   === 'fulfilled' ? halvingResult.value   : null,
    macroEvents: macro,
    fetchedAt: new Date().toISOString(),
  };

  log('info', 'Enrichment fetch complete', {
    binance:   !!enrichment.binance,
    coinglass: !!enrichment.coinglass,
    vix:       enrichment.vix.vix,
    halvingPhase: enrichment.halving?.phase,
    macroEvent: macro.hasEvent ? macro.events.join(', ') : 'none',
  });

  return enrichment;
}

// ── Logger ────────────────────────────────────────────────────────────────────

function log(level, msg, data) {
  const ts   = new Date().toISOString();
  const line = `[${ts}] [dataFetcher] [${level.toUpperCase()}] ${msg}`;
  if (data !== undefined) console[level === 'warn' ? 'warn' : 'log'](line, data);
  else                    console[level === 'warn' ? 'warn' : 'log'](line);
}

// ── Exports ───────────────────────────────────────────────────────────────────

module.exports = {
  fetchAllData,
  fetchBinanceOHLCV,
  getCoinglassData,
  getVIX,
  getHalvingCycle,
  checkMacroEvents,
  classifyFunding,
  classifyVIX,
};
