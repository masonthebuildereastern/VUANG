/**
 * VUANG — Discord Router
 * Routes alerts to correct channel based on timeframe.
 * Retries failed posts once.
 */

'use strict';

require('dotenv').config();
const axios = require('axios');

// ── Routing map ───────────────────────────────────────────────────────────────

const ROUTING = {
  // 24H
  '1D':      () => process.env.DISCORD_WEBHOOK_DAILY,
  '24H':     () => process.env.DISCORD_WEBHOOK_DAILY,

  // 3-6-9
  '3D':      () => process.env.DISCORD_WEBHOOK_369,
  '6D':      () => process.env.DISCORD_WEBHOOK_369,
  '9D':      () => process.env.DISCORD_WEBHOOK_369,

  // Macro
  '1W':      () => process.env.DISCORD_WEBHOOK_MACRO,
  'Weekly':  () => process.env.DISCORD_WEBHOOK_MACRO,
  '1M':      () => process.env.DISCORD_WEBHOOK_MACRO,
  'Monthly': () => process.env.DISCORD_WEBHOOK_MACRO,
};

// ── Channel labels for logging ─────────────────────────────────────────────────

const CHANNEL_LABELS = {
  '1D': '#daily', '24H': '#daily',
  '3D': '#3-6-9', '6D': '#3-6-9', '9D': '#3-6-9',
  '1W': '#macro', 'Weekly': '#macro', '1M': '#macro', 'Monthly': '#macro',
};

// ── Message Builder ───────────────────────────────────────────────────────────

/**
 * Build the Discord embed payload from agent output and signal metadata.
 */
function buildDiscordPayload(payload, agentOutput, metadata) {
  const { timeframe, ticker, close } = payload;
  const { score, signalType, stateChanged } = metadata;

  // Color by score
  let color;
  if      (score >= 28) color = 0x00FF88;  // green  — STRONG
  else if (score >= 20) color = 0xFFAA00;  // amber  — MODERATE
  else if (score >= 12) color = 0xFF6600;  // orange — WEAK
  else                  color = 0xFF2244;  // red    — DO NOT ACT

  // Emoji badge
  const badge = stateChanged ? '🔄 NEW' : '✅ CONT';

  // Truncate agent output to fit Discord embed (4096 char limit)
  const description = agentOutput.length > 3800
    ? agentOutput.slice(0, 3800) + '\n…[truncated]'
    : agentOutput;

  return {
    username:   'VUANG',
    avatar_url: 'https://i.imgur.com/4M34hi2.png', // placeholder — replace with your icon
    embeds: [
      {
        title:       `${badge} | ${ticker} ${timeframe} | Score: ${score}/35 | $${Number(close).toLocaleString()}`,
        description,
        color,
        fields: [
          { name: 'Signal Type', value: signalType,               inline: true },
          { name: 'State',       value: stateChanged ? '🔄 Changed' : '— Continuation', inline: true },
          { name: 'Timeframe',   value: timeframe,                inline: true },
        ],
        footer: {
          text: `VUANG • ${new Date().toUTCString()}`,
        },
      },
    ],
  };
}

// ── Send ──────────────────────────────────────────────────────────────────────

/**
 * Send a Discord alert for the given signal.
 * Retries once on failure.
 *
 * @param {Object} payload      - TradingView webhook payload
 * @param {string} agentOutput  - Formatted agent analysis text
 * @param {Object} metadata     - { score, signalType, stateChanged }
 * @returns {{ success: boolean, channel: string, error?: string }}
 */
async function sendDiscordAlert(payload, agentOutput, metadata) {
  const { timeframe } = payload;

  const webhookFn = ROUTING[timeframe];
  if (!webhookFn) {
    const msg = `Unknown timeframe "${timeframe}" — no Discord route found`;
    log('warn', msg);
    return { success: false, channel: 'unknown', error: msg };
  }

  const webhookUrl = webhookFn();
  if (!webhookUrl) {
    const varName = getWebhookVarName(timeframe);
    const msg = `${varName} not configured in environment`;
    log('warn', msg);
    return { success: false, channel: CHANNEL_LABELS[timeframe] || '?', error: msg };
  }

  const discordPayload = buildDiscordPayload(payload, agentOutput, metadata);
  const channel        = CHANNEL_LABELS[timeframe] || timeframe;

  log('info', `Sending to Discord ${channel}`, { timeframe, score: metadata.score });

  // Attempt 1
  try {
    await postToDiscord(webhookUrl, discordPayload);
    log('info', `Discord ${channel} sent ✓`);
    return { success: true, channel };
  } catch (err1) {
    log('warn', `Discord first attempt failed — retrying in 3s`, err1.message);
    await sleep(3000);

    // Attempt 2 (retry)
    try {
      await postToDiscord(webhookUrl, discordPayload);
      log('info', `Discord ${channel} sent ✓ (retry)`);
      return { success: true, channel };
    } catch (err2) {
      const msg = `Discord ${channel} failed after retry: ${err2.message}`;
      log('error', msg);
      return { success: false, channel, error: msg };
    }
  }
}

/**
 * POST to Discord webhook URL.
 */
async function postToDiscord(url, body) {
  const res = await axios.post(url, body, {
    headers: { 'Content-Type': 'application/json' },
    timeout: 10000,
  });

  // Discord returns 204 on success
  if (res.status !== 200 && res.status !== 204) {
    throw new Error(`Unexpected status ${res.status}: ${JSON.stringify(res.data)}`);
  }
}

// ── Test Send ─────────────────────────────────────────────────────────────────

/**
 * Send a simple text ping to verify a webhook is working.
 */
async function testWebhook(timeframe) {
  const webhookFn = ROUTING[timeframe];
  if (!webhookFn) throw new Error(`No route for timeframe: ${timeframe}`);
  const url = webhookFn();
  if (!url) throw new Error(`Webhook URL not configured for ${timeframe}`);

  await postToDiscord(url, {
    username: 'VUANG Test',
    content:  `🧪 Webhook test — ${timeframe} channel OK — ${new Date().toUTCString()}`,
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getWebhookVarName(timeframe) {
  if (['1D', '24H'].includes(timeframe))          return 'DISCORD_WEBHOOK_DAILY';
  if (['3D', '6D', '9D'].includes(timeframe))     return 'DISCORD_WEBHOOK_369';
  if (['1W', 'Weekly', '1M', 'Monthly'].includes(timeframe)) return 'DISCORD_WEBHOOK_MACRO';
  return 'DISCORD_WEBHOOK_UNKNOWN';
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function log(level, msg, data) {
  const ts   = new Date().toISOString();
  const line = `[${ts}] [discord] [${level.toUpperCase()}] ${msg}`;
  if (data !== undefined) console[level === 'error' || level === 'warn' ? 'warn' : 'log'](line, data);
  else                    console.log(line);
}

// ── Exports ───────────────────────────────────────────────────────────────────

module.exports = {
  sendDiscordAlert,
  testWebhook,
  buildDiscordPayload,
  ROUTING,
  CHANNEL_LABELS,
};
