// Predicted Paper Bot — live paper-trading bot for predicted.gg make.fun races.
// Modes: MODE=prediction (Polymarket YES contracts) or MODE=perp (Hyperliquid perps, long/flat).
// Zero dependencies, Node 22+. The API key comes from CT_API_KEY and is never written to disk or logs.
// Every race order is tagged client_order_id "mf1.<commit8>.<n>" for repo-to-tape attribution.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const MODE = (process.env.MODE || 'prediction').trim();
const ASSET_CLASS = MODE === 'perp' ? 'crypto' : 'prediction';
const BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/$/, '');
const API_KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').trim().toLowerCase();
const POLL_SEC = Math.max(20, Number(process.env.POLL_INTERVAL_SEC) || 60);
const STATE_FILE = process.env.STATE_FILE || `./bot-state-${MODE}.json`;
const CLIP_FRAC = 0.02;        // one order clip: 2% of equity
const MAX_POS_FRAC = 0.08;     // per-symbol cap: 8% of equity
const MAX_TOTAL_FRAC = 0.40;   // total exposure cap: 40% of equity
const FORCE_TRADE_MS = Math.max(0.5, Number(process.env.FORCE_TRADE_HOURS) || 3) * 3600e3; // guarantee fills if idle this long
const DAY_MS = 86400e3;

if (!API_KEY) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit SHA');
if (MODE !== 'prediction' && MODE !== 'perp') throw new Error('MODE must be prediction or perp');

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

async function api(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* keep null */ }
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${text.slice(0, 200)}`);
  return body;
}

async function publicJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { 'content-type': 'application/json' } });
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
  return res.json();
}

// ---------- state ----------
function loadState() {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    return { seq: s.seq || 0, lastOrderAt: s.lastOrderAt || 0, picks: s.picks || [], nextPick: s.nextPick || 0, tokens: s.tokens || {}, history: s.history || {}, cooldowns: s.cooldowns || {} };
  } catch {
    return { seq: Math.floor(Date.now() / 1000), lastOrderAt: 0, picks: [], nextPick: 0, tokens: {}, history: {}, cooldowns: {} };
  }
}
function saveState(s) {
  writeFileSync(STATE_FILE, JSON.stringify(s));
}

// ---------- prediction mode: symbol discovery + Polymarket prices ----------
function contractSymbol(slug, side, token) {
  const suffix = `_${side}.POLYMARKET`;
  let name = slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const room = 64 - suffix.length;
  if (name.length > room) {
    const hash = createHash('sha256').update(`${name}:${token}`).digest('hex').slice(0, 8).toUpperCase();
    name = `${name.slice(0, room - 9).replace(/_$/, '')}_${hash}`;
  }
  return name + suffix;
}

async function gammaContracts(wanted) {
  const found = new Map();
  const list = (v) => (Array.isArray(v) ? v : JSON.parse(v || '[]'));
  for (let offset = 0; offset < 1000 && found.size < wanted.size; offset += 100) {
    const markets = await publicJson(`https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=100&offset=${offset}`);
    for (const m of markets) {
      const tokens = list(m.version === 'v2' ? m.positionIds : m.clobTokenIds);
      if (!m.slug || tokens.length !== 2) continue;
      for (const [i, side] of ['YES', 'NO'].entries()) {
        const symbol = contractSymbol(m.slug, side, tokens[i]);
        if (wanted.has(symbol)) found.set(symbol, { symbol, token: tokens[i], volume: Number(m.volume24hr) || 0, endsAt: Date.parse(m.endDate) });
      }
    }
    if (markets.length < 100) break;
  }
  return found;
}

async function clobBooks(tokens) {
  const books = new Map();
  if (!tokens.length) return books;
  const docs = await publicJson('https://clob.polymarket.com/books', {
    method: 'POST',
    body: JSON.stringify(tokens.map((t) => ({ token_id: t }))),
  });
  for (const doc of docs) {
    const bid = Math.max(...(doc.bids || []).map((l) => Number(l.price)));
    const ask = Math.min(...(doc.asks || []).map((l) => Number(l.price)));
    if (Number.isFinite(bid) && Number.isFinite(ask) && ask >= bid) books.set(doc.asset_id, { bid, ask, mid: (bid + ask) / 2 });
  }
  return books;
}

async function pickPredictionContracts(state) {
  const listed = [];
  let cursor = '';
  do {
    const page = await api(`/v1/instruments?asset_class=prediction&resolution_status=open&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const i of page.items || []) {
      if (i.tradable && !i.close_only && i.symbol.endsWith('_YES.POLYMARKET')) listed.push(i.symbol);
    }
    cursor = page.has_more ? page.next_cursor : '';
  } while (cursor);
  if (!listed.length) return [];
  const contracts = [...(await gammaContracts(new Set(listed))).values()]
    .filter((c) => c.endsAt > Date.now() + 8 * DAY_MS)
    .sort((a, b) => b.volume - a.volume)
    .slice(0, 60);
  const books = await clobBooks(contracts.map((c) => c.token));
  const picks = contracts.filter((c) => {
    const b = books.get(c.token);
    return b && b.mid >= 0.2 && b.mid <= 0.8 && b.ask - b.bid <= 0.05;
  }).slice(0, 6);
  for (const c of picks) state.tokens[c.symbol] = c.token;
  return picks.map((c) => c.symbol);
}

async function predictionPrices(state, symbols) {
  const unknown = symbols.filter((s) => !state.tokens[s]);
  if (unknown.length) {
    for (const [symbol, c] of await gammaContracts(new Set(unknown))) state.tokens[symbol] = c.token;
  }
  const known = symbols.filter((s) => state.tokens[s]);
  const books = await clobBooks(known.map((s) => state.tokens[s]));
  const prices = new Map();
  for (const s of known) {
    const b = books.get(state.tokens[s]);
    if (b) prices.set(s, b.mid);
  }
  return prices;
}

// ---------- perp mode ----------
const PERP_BASES = ['BTC', 'ETH', 'SOL'];
async function perpSymbols() {
  const page = await api('/v1/instruments?asset_class=crypto&instrument_type=perp&limit=500');
  const listed = new Set((page.items || []).filter((i) => i.tradable && !i.close_only).map((i) => i.symbol));
  return PERP_BASES.map((b) => `${b}-PERP.HYPERLIQUID`).filter((s) => listed.has(s));
}
async function perpPrices(symbols) {
  const mids = await publicJson('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    body: JSON.stringify({ type: 'allMids' }),
  });
  const prices = new Map();
  for (const s of symbols) {
    const base = s.split('-')[0];
    const p = Number(mids[base]);
    if (Number.isFinite(p) && p > 0) prices.set(s, p);
  }
  return prices;
}

// ---------- strategy ----------
// EMA momentum: long a symbol while fast EMA sits above slow EMA by a clear margin,
// flat when it rolls over. Small clips and hard exposure caps keep variance low,
// which the MPPM(gamma=10) score rewards.
function signal(prices) {
  if (prices.length < 12) return null;
  const ema = (xs, span) => {
    const k = 2 / (span + 1);
    let v = xs[0];
    for (const x of xs.slice(1)) v = x * k + v * (1 - k);
    return v;
  };
  const fast = ema(prices.slice(-24), 6);
  const slow = ema(prices.slice(-48), 18);
  const rel = (fast - slow) / slow;
  const threshold = MODE === 'perp' ? 0.0015 : 0.01;
  if (rel > threshold) return 1;
  if (rel < -threshold) return -1;
  return 0;
}

async function placeOrder(state, req) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const accepted = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: ASSET_CLASS, type: 'market', time_in_force: 'gtc', ...req }),
  });
  state.lastOrderAt = Date.now();
  log(`${req.side} ${req.notional ? '$' + req.notional : req.qty} ${req.symbol} id=${clientOrderId} status=${accepted.order?.status ?? 'accepted'}`);
  return accepted;
}

async function step(state) {
  const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  const positions = new Map((posList.items || []).map((p) => [String(p.symbol), { qty: Number(p.qty ?? 0), qtyText: String(p.qty ?? '0') }]));

  let symbols;
  if (MODE === 'perp') {
    if (!state.picks.length || Date.now() >= state.nextPick) {
      try {
        const fresh = await perpSymbols();
        if (fresh.length) { state.picks = fresh; state.nextPick = Date.now() + 6 * 3600e3; }
      } catch (err) { log(`perp symbol refresh failed: ${err.message}`); }
    }
    symbols = state.picks;
  } else {
    if (Date.now() >= state.nextPick) {
      try {
        const picks = await pickPredictionContracts(state);
        if (picks.length) {
          state.picks = picks;
          state.nextPick = Date.now() + DAY_MS;
          log(`picked ${picks.length} contracts: ${picks.join(', ')}`);
        }
      } catch (err) {
        log(`pick failed, retry next cycle: ${err.message}`);
      }
    }
    const held = [...positions].filter(([s, p]) => p.qty > 0 && s.endsWith('_YES.POLYMARKET')).map(([s]) => s);
    symbols = [...new Set([...held, ...state.picks])];
  }
  if (!symbols.length) { log('no symbols yet'); return; }

  const prices = MODE === 'perp' ? await perpPrices(symbols) : await predictionPrices(state, symbols);
  let exposure = 0;
  for (const [s, p] of positions) {
    const px = prices.get(s);
    if (px && p.qty > 0) exposure += p.qty * px;
  }

  let traded = false;
  for (const symbol of symbols) {
    const price = prices.get(symbol);
    if (!price) continue;
    const hist = state.history[symbol] || [];
    hist.push(price);
    if (hist.length > 96) hist.shift();
    state.history[symbol] = hist;

    const sig = signal(hist);
    if (sig === null) continue;
    if ((state.cooldowns[symbol] || 0) > Date.now()) continue;
    const pos = positions.get(symbol) || { qty: 0, qtyText: '0' };
    const posValue = pos.qty * price;
    const clip = equity * CLIP_FRAC;

    try {
      if (sig > 0 && posValue < equity * MAX_POS_FRAC && exposure < equity * MAX_TOTAL_FRAC) {
        const notional = Math.min(clip, equity * MAX_POS_FRAC - posValue, equity * MAX_TOTAL_FRAC - exposure);
        if (notional >= equity * 0.005) {
          await placeOrder(state, { symbol, side: 'buy', notional: notional.toFixed(2) });
          exposure += notional;
          traded = true;
        }
      } else if (sig < 0 && pos.qty > 0) {
        await placeOrder(state, { symbol, side: 'sell', qty: pos.qtyText });
        exposure -= posValue;
        traded = true;
      }
    } catch (err) {
      state.cooldowns[symbol] = Date.now() + 3600e3;
      log(`${symbol} order refused: ${err.message}`);
    }
  }

  // Fill guarantee: the race needs >=10 window fills. If nothing traded for FORCE_TRADE_MS,
  // take one small clip on the first priced symbol we are not already heavy in.
  if (!traded && Date.now() - state.lastOrderAt > FORCE_TRADE_MS) {
    for (const symbol of symbols) {
      const price = prices.get(symbol);
      if (!price || (state.cooldowns[symbol] || 0) > Date.now()) continue;
      const pos = positions.get(symbol) || { qty: 0, qtyText: '0' };
      try {
        if (pos.qty * price < equity * MAX_POS_FRAC && exposure < equity * MAX_TOTAL_FRAC) {
          await placeOrder(state, { symbol, side: 'buy', notional: (equity * CLIP_FRAC).toFixed(2) });
        } else if (pos.qty > 0) {
          await placeOrder(state, { symbol, side: 'sell', qty: pos.qtyText });
        } else {
          continue;
        }
        break;
      } catch (err) {
        state.cooldowns[symbol] = Date.now() + 3600e3;
        log(`force-trade ${symbol} refused: ${err.message}`);
      }
    }
  }
  saveState(state);
}

async function main() {
  const state = loadState();
  log(`starting ${MODE} bot commit8=${COMMIT8} poll=${POLL_SEC}s`);
  for (;;) {
    try {
      await step(state);
    } catch (err) {
      log(`cycle failed: ${err.message}`);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
