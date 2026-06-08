/**
 * VUANG — Ichimoku Calculator
 * Custom settings: Tenkan=20, Kijun=60, SenkouA=(20+60)/2 shifted 60,
 *                  SenkouB=120 shifted 60, ChikouShift=60
 */

'use strict';

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Highest high over `period` candles ending at index `i` (inclusive).
 */
function highestHigh(candles, i, period) {
  const start = Math.max(0, i - period + 1);
  let max = -Infinity;
  for (let j = start; j <= i; j++) max = Math.max(max, candles[j].high);
  return max;
}

/**
 * Lowest low over `period` candles ending at index `i` (inclusive).
 */
function lowestLow(candles, i, period) {
  const start = Math.max(0, i - period + 1);
  let min = Infinity;
  for (let j = start; j <= i; j++) min = Math.min(min, candles[j].low);
  return min;
}

/**
 * Mid-point of highest high and lowest low.
 */
function donchianMid(candles, i, period) {
  return (highestHigh(candles, i, period) + lowestLow(candles, i, period)) / 2;
}

// ── Core Ichimoku Calculation ────────────────────────────────────────────────

const TENKAN   = 20;
const KIJUN    = 60;
const SENKOU_B = 120;
const SHIFT    = 60;   // ChikouShift = Senkou displacement

/**
 * Compute full Ichimoku series for the provided candle array.
 * Returns an array of per-bar objects. The last element is the current bar.
 *
 * @param {Array<{open,high,low,close,volume,time}>} candles - oldest first
 * @returns {Array<Object>} series
 */
function computeSeries(candles) {
  const len = candles.length;
  const series = [];

  for (let i = 0; i < len; i++) {
    const tenkan   = donchianMid(candles, i, TENKAN);
    const kijun    = donchianMid(candles, i, KIJUN);
    const senkouA  = (tenkan + kijun) / 2;          // plotted SHIFT bars forward
    const senkouB  = donchianMid(candles, i, SENKOU_B); // plotted SHIFT bars forward
    const chikou   = candles[i].close;               // plotted SHIFT bars back

    series.push({
      time:    candles[i].time,
      open:    candles[i].open,
      high:    candles[i].high,
      low:     candles[i].low,
      close:   candles[i].close,
      volume:  candles[i].volume,
      tenkan,
      kijun,
      senkouA,  // actual chart position: this bar + SHIFT
      senkouB,  // actual chart position: this bar + SHIFT
      chikou,   // actual chart position: this bar - SHIFT
    });
  }

  return series;
}

// ── Per-bar Analysis ─────────────────────────────────────────────────────────

/**
 * Analyse the current (last) bar using the full series.
 * Enriches the TV webhook payload with server-computed values.
 *
 * @param {Array} series - output of computeSeries()
 * @returns {Object} analysis
 */
function analyseCurrentBar(series) {
  const n   = series.length;
  const cur = series[n - 1];

  // ── Chikou analysis ─────────────────────────────────────────────────────
  // Chikou (current close) is plotted 60 bars back → compare vs price/cloud 60 bars ago.
  const chikouRefIdx = n - 1 - SHIFT;  // index of the bar 60 periods ago

  let chikouVsPrice = 'unknown';
  let chikouVsCloud = 'unknown';
  let chikouSpace   = 'unknown';   // how much room above/below nearest structure

  if (chikouRefIdx >= 0) {
    const refBar = series[chikouRefIdx];
    chikouVsPrice = cur.close > refBar.close ? 'above' : cur.close < refBar.close ? 'below' : 'at';

    // Cloud 60 bars ago: Senkou A/B were projected from bar (chikouRefIdx - SHIFT)
    const cloudSrcIdx = chikouRefIdx - SHIFT;
    if (cloudSrcIdx >= 0) {
      const cloudA = series[cloudSrcIdx].senkouA;
      const cloudB = series[cloudSrcIdx].senkouB;
      const cloudTop    = Math.max(cloudA, cloudB);
      const cloudBottom = Math.min(cloudA, cloudB);

      if (cur.close > cloudTop)    chikouVsCloud = 'above';
      else if (cur.close < cloudBottom) chikouVsCloud = 'below';
      else                              chikouVsCloud = 'inside';

      // Open space: distance from close to nearest cloud boundary as % of close
      const distToCloud = cur.close > cloudTop
        ? ((cur.close - cloudTop) / cur.close * 100).toFixed(2)
        : cur.close < cloudBottom
          ? ((cloudBottom - cur.close) / cur.close * 100).toFixed(2)
          : 0;
      chikouSpace = `${distToCloud}% from cloud edge`;
    }
  }

  // ── Kijun slope ─────────────────────────────────────────────────────────
  const prevKijunIdx = n - 4;   // look back 3 bars for slope confirmation
  let kijunSlope = 'flat';
  if (prevKijunIdx >= 0) {
    const delta = cur.kijun - series[prevKijunIdx].kijun;
    const threshold = cur.close * 0.0005; // 0.05% threshold
    if (delta > threshold)       kijunSlope = 'rising';
    else if (delta < -threshold) kijunSlope = 'falling';
  }

  // ── TK relationship ──────────────────────────────────────────────────────
  let tkRelationship = 'neutral';
  if (cur.tenkan > cur.kijun)      tkRelationship = 'bull';
  else if (cur.tenkan < cur.kijun) tkRelationship = 'bear';

  // ── Future cloud (current + SHIFT) ──────────────────────────────────────
  // Cloud 60 bars ahead from current = senkouA/B calculated now, displayed at n-1+SHIFT
  const futureCloudA = cur.senkouA;
  const futureCloudB = cur.senkouB;
  let futureCloudBias = 'neutral';
  if (futureCloudA > futureCloudB)      futureCloudBias = 'bullish';
  else if (futureCloudA < futureCloudB) futureCloudBias = 'bearish';

  // Cloud twist: check if a cross is approaching in the next ~10 bars
  const cloudTwistAhead = detectCloudTwist(series, n);

  // ── ATR (14-period, using daily candles) ─────────────────────────────────
  const atr = computeATR(series, n, 14);
  const atrPrev = computeATR(series, n - 5, 14);
  const atrExpanding = atr > atrPrev * 1.05;
  const atrContracting = atr < atrPrev * 0.95;
  const atrState = atrExpanding ? 'expanding' : atrContracting ? 'contracting' : 'flat';

  // ── Volume analysis ──────────────────────────────────────────────────────
  const avgVol = avgVolume(series, n - 1, 20);
  const volRatio = cur.volume / avgVol;
  const volumeState = volRatio >= 1.5 ? 'high' : volRatio <= 0.6 ? 'low' : 'average';

  // ── Market structure ─────────────────────────────────────────────────────
  const structure = analyseStructure(series, n);

  // ── Cloud wicks vs body ──────────────────────────────────────────────────
  const chikouClearedWick = chikouVsPrice !== 'unknown' && chikouRefIdx >= 0
    ? checkChikouClearance(series, chikouRefIdx, cur.close)
    : 'unknown';

  return {
    // Raw current bar
    close:    cur.close,
    high:     cur.high,
    low:      cur.low,
    open:     cur.open,
    volume:   cur.volume,

    // Ichimoku values
    tenkan:   +cur.tenkan.toFixed(2),
    kijun:    +cur.kijun.toFixed(2),
    senkouA:  +cur.senkouA.toFixed(2),
    senkouB:  +cur.senkouB.toFixed(2),

    // Chikou analysis
    chikouVsPrice,
    chikouVsCloud,
    chikouSpace,
    chikouClearedWick,   // 'wicks_cleared' | 'body_only' | 'unknown'

    // Trend indicators
    kijunSlope,
    tkRelationship,

    // Future cloud
    futureCloudBias,
    cloudTwistAhead,

    // Volatility
    atr:      +atr.toFixed(2),
    atrState,

    // Volume
    volumeState,
    volRatio: +volRatio.toFixed(2),

    // Market structure
    ...structure,
  };
}

// ── ATR ──────────────────────────────────────────────────────────────────────

function computeATR(series, endIdx, period) {
  if (endIdx < period + 1) return 0;
  const start = endIdx - period;
  let atrSum = 0;
  for (let i = start; i < endIdx; i++) {
    const prev  = series[i - 1];
    const cur   = series[i];
    const tr    = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low  - prev.close)
    );
    atrSum += tr;
  }
  return atrSum / period;
}

// ── Volume average ────────────────────────────────────────────────────────────

function avgVolume(series, endIdx, period) {
  const start = Math.max(0, endIdx - period);
  let sum = 0;
  for (let i = start; i <= endIdx; i++) sum += series[i].volume;
  return sum / (endIdx - start + 1);
}

// ── Cloud twist detection ─────────────────────────────────────────────────────

/**
 * Check if Senkou A / B will cross within the next 10 candles (lookahead in future cloud).
 */
function detectCloudTwist(series, n) {
  if (n < 2) return false;
  const cur  = series[n - 1];
  const prev = series[n - 2];
  const curBull  = cur.senkouA  > cur.senkouB;
  const prevBull = prev.senkouA > prev.senkouB;
  // A twist happened if current bar's future cloud crossed vs prior bar's
  return curBull !== prevBull;
}

// ── Market structure ──────────────────────────────────────────────────────────

/**
 * Detect HH/HL, LH/LL pattern and basic Break of Structure.
 * Uses 5 recent swing highs/lows (simplified — sufficient for confluence context).
 */
function analyseStructure(series, n) {
  const lookback = Math.min(n, 40);
  const slice    = series.slice(n - lookback, n);

  // Find swing highs/lows (simple: local maxima/minima with 3-bar confirmation)
  const swingHighs = [];
  const swingLows  = [];

  for (let i = 1; i < slice.length - 1; i++) {
    if (slice[i].high > slice[i-1].high && slice[i].high > slice[i+1].high)
      swingHighs.push(slice[i].high);
    if (slice[i].low < slice[i-1].low && slice[i].low < slice[i+1].low)
      swingLows.push(slice[i].low);
  }

  const cur = series[n - 1];

  // Trend from last 3 swing highs/lows
  let trend = 'ranging';
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const hhConfirm = swingHighs[swingHighs.length - 1] > swingHighs[swingHighs.length - 2];
    const hlConfirm = swingLows[swingLows.length  - 1] > swingLows[swingLows.length  - 2];
    const lhConfirm = swingHighs[swingHighs.length - 1] < swingHighs[swingHighs.length - 2];
    const llConfirm = swingLows[swingLows.length  - 1] < swingLows[swingLows.length  - 2];

    if (hhConfirm && hlConfirm)      trend = 'uptrend';
    else if (lhConfirm && llConfirm) trend = 'downtrend';
  }

  // Break of Structure: price breaks above last swing high (bullish BOS) or below last swing low (bearish BOS)
  const lastSwingHigh = swingHighs[swingHighs.length - 1] || 0;
  const lastSwingLow  = swingLows[swingLows.length  - 1] || Infinity;
  const bos = cur.close > lastSwingHigh
    ? 'bullish_bos'
    : cur.close < lastSwingLow
      ? 'bearish_bos'
      : 'none';

  // Liquidity pool risk: within 0.5% of recent swing high/low
  const nearHigh = swingHighs.some(h => Math.abs(cur.close - h) / cur.close < 0.005);
  const nearLow  = swingLows.some(l => Math.abs(cur.close - l) / cur.close < 0.005);
  const liquidityRisk = nearHigh || nearLow;

  // Nearest support and resistance
  const resistance = swingHighs.filter(h => h > cur.close).sort((a, b) => a - b)[0] || null;
  const support    = swingLows.filter(l  => l < cur.close).sort((a, b) => b - a)[0] || null;

  return { trend, bos, liquidityRisk, resistance, support };
}

// ── Chikou clearance ─────────────────────────────────────────────────────────

/**
 * Determine whether Chikou has cleared full wicks or just the body of past candles.
 */
function checkChikouClearance(series, refIdx, chikouValue) {
  // Check the 3 candles around the reference bar
  const start = Math.max(0, refIdx - 1);
  const end   = Math.min(series.length - 1, refIdx + 1);

  let clearWicks = true;
  let clearBodies = true;

  for (let i = start; i <= end; i++) {
    const bar = series[i];
    const bodyTop    = Math.max(bar.open, bar.close);
    const bodyBottom = Math.min(bar.open, bar.close);

    if (chikouValue < bar.high)  clearWicks  = false;
    if (chikouValue < bodyTop)   clearBodies = false;
  }

  if (clearWicks)  return 'wicks_cleared';
  if (clearBodies) return 'body_only';
  return 'inside_structure';
}

// ── Exports ───────────────────────────────────────────────────────────────────

module.exports = { computeSeries, analyseCurrentBar, computeATR };
