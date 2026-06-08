/**
 * VUANG — Supabase Module
 * Tables: signals, tf_state
 * All operations are non-fatal — server continues on DB errors.
 */

'use strict';

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

// ── Client ────────────────────────────────────────────────────────────────────

let _client = null;

function getClient() {
  if (_client) return _client;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_KEY;

  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_KEY must be set in .env');
  }

  _client = createClient(url, key, {
    auth: { persistSession: false },
  });

  return _client;
}

// ── Signals Table ─────────────────────────────────────────────────────────────

/**
 * Log a signal to the signals table.
 *
 * @param {Object} signalData
 * @returns {{ data, error }}
 */
async function logSignal(signalData) {
  try {
    const client = getClient();

    const row = {
      created_at:       new Date().toISOString(),
      timeframe:        signalData.timeframe,
      pair:             signalData.pair || signalData.ticker || 'BTCUSDT.P',
      chikou_vs_price:  signalData.chikou_vs_price,
      chikou_vs_cloud:  signalData.chikou_vs_cloud,
      kijun_value:      signalData.kijun_value ?? signalData.kijun ?? null,
      kijun_slope:      signalData.kijun_slope,
      tk_relationship:  signalData.tk_relationship,
      confluence_score: signalData.confluence_score ?? signalData.score ?? null,
      signal_type:      signalData.signal_type ?? signalData.signalType ?? null,
      agent_output:     signalData.agent_output ?? signalData.agentOutput ?? null,
      state_changed:    signalData.state_changed ?? signalData.stateChanged ?? false,
      pnl:              signalData.pnl ?? null,
    };

    const { data, error } = await client
      .from('signals')
      .insert(row)
      .select()
      .single();

    if (error) {
      log('error', 'logSignal insert failed', error.message);
      return { data: null, error };
    }

    log('info', `Signal logged — id: ${data.id}, tf: ${data.timeframe}, score: ${data.confluence_score}`);
    return { data, error: null };
  } catch (err) {
    log('error', 'logSignal threw', err.message);
    return { data: null, error: err };
  }
}

/**
 * Fetch recent signals for a timeframe.
 */
async function getRecentSignals(timeframe, limit = 10) {
  try {
    const client = getClient();
    const { data, error } = await client
      .from('signals')
      .select('*')
      .eq('timeframe', timeframe)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      log('error', 'getRecentSignals failed', error.message);
      return [];
    }
    return data || [];
  } catch (err) {
    log('error', 'getRecentSignals threw', err.message);
    return [];
  }
}

/**
 * Update PnL on a signal after trade closes.
 */
async function updateSignalPnL(id, pnl) {
  try {
    const client = getClient();
    const { data, error } = await client
      .from('signals')
      .update({ pnl })
      .eq('id', id)
      .select()
      .single();

    if (error) {
      log('error', 'updateSignalPnL failed', error.message);
      return { data: null, error };
    }
    return { data, error: null };
  } catch (err) {
    log('error', 'updateSignalPnL threw', err.message);
    return { data: null, error: err };
  }
}

// ── tf_state Table ────────────────────────────────────────────────────────────

/**
 * Get current state for a timeframe.
 * Returns null if no state exists yet.
 */
async function getTfState(timeframe) {
  try {
    const client = getClient();
    const { data, error } = await client
      .from('tf_state')
      .select('*')
      .eq('timeframe', timeframe)
      .single();

    if (error) {
      // PGRST116 = "no rows" — not a real error
      if (error.code === 'PGRST116') return null;
      log('error', 'getTfState failed', error.message);
      return null;
    }

    return data;
  } catch (err) {
    log('error', 'getTfState threw', err.message);
    return null;
  }
}

/**
 * Upsert (create or update) tf_state for a timeframe.
 */
async function upsertTfState(timeframe, state) {
  try {
    const client = getClient();

    const row = {
      timeframe,
      last_chikou_vs_price: state.chikou_vs_price,
      last_chikou_vs_cloud: state.chikou_vs_cloud,
      last_signal_type:     state.signal_type ?? state.signalType ?? null,
      updated_at:           new Date().toISOString(),
    };

    const { data, error } = await client
      .from('tf_state')
      .upsert(row, { onConflict: 'timeframe' })
      .select()
      .single();

    if (error) {
      log('error', 'upsertTfState failed', error.message);
      return { data: null, error };
    }

    log('info', `tf_state upserted — tf: ${timeframe}`);
    return { data, error: null };
  } catch (err) {
    log('error', 'upsertTfState threw', err.message);
    return { data: null, error: err };
  }
}

/**
 * Get all current tf_states (for dashboard/monitoring).
 */
async function getAllTfStates() {
  try {
    const client = getClient();
    const { data, error } = await client
      .from('tf_state')
      .select('*')
      .order('updated_at', { ascending: false });

    if (error) {
      log('error', 'getAllTfStates failed', error.message);
      return [];
    }
    return data || [];
  } catch (err) {
    log('error', 'getAllTfStates threw', err.message);
    return [];
  }
}

// ── Health Check ──────────────────────────────────────────────────────────────

/**
 * Ping Supabase to verify connectivity.
 */
async function healthCheck() {
  try {
    const client = getClient();
    const { error } = await client
      .from('tf_state')
      .select('timeframe')
      .limit(1);

    if (error) {
      log('error', 'Supabase health check failed', error.message);
      return false;
    }
    return true;
  } catch (err) {
    log('error', 'Supabase health check threw', err.message);
    return false;
  }
}

// ── Logger ────────────────────────────────────────────────────────────────────

function log(level, msg, data) {
  const ts   = new Date().toISOString();
  const line = `[${ts}] [supabase] [${level.toUpperCase()}] ${msg}`;
  if (data !== undefined) console[level === 'error' ? 'error' : 'log'](line, data);
  else                    console.log(line);
}

// ── Exports ───────────────────────────────────────────────────────────────────

module.exports = {
  getClient,
  logSignal,
  getRecentSignals,
  updateSignalPnL,
  getTfState,
  upsertTfState,
  getAllTfStates,
  healthCheck,
};
