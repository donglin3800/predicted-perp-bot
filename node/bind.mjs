// Bind-by-receipt: place one far-below-touch resting limit buy carrying the deterministic
// make.fun bind nonce, then write PREDICTED.json {handle, order, receipt} at the repo root.
// Env: CT_API_KEY, COMPETITION_SLUG, MAKEFUN_ACCOUNT_ID, AGENT_ID, AGENT_HANDLE.
// The API key is read from the environment only and never printed or written anywhere.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/$/, '');
const API_KEY = process.env.CT_API_KEY || '';
const SLUG = process.env.COMPETITION_SLUG || '';
const ACCOUNT_ID = process.env.MAKEFUN_ACCOUNT_ID || '';
const AGENT_ID = process.env.AGENT_ID || '';
const HANDLE = process.env.AGENT_HANDLE || '';
const OUT = resolve(process.env.PREDICTED_OUT || 'PREDICTED.json');

function base32Lower(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  for (const [name, value] of [['CT_API_KEY', API_KEY], ['COMPETITION_SLUG', SLUG], ['MAKEFUN_ACCOUNT_ID', ACCOUNT_ID], ['AGENT_ID', AGENT_ID], ['AGENT_HANDLE', HANDLE]]) {
    if (!value) throw new Error(`${name} is required`);
  }
  const nonce = bindNonce(SLUG, ACCOUNT_ID, AGENT_ID);
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error(`bad nonce shape: ${nonce}`);
  const order = {
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  };
  const res = await fetch(`${BASE}/v1/orders`, {
    method: 'POST',
    headers: { authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify(order),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`bind order HTTP ${res.status}: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.receipt?.signature) throw new Error('bind response carries no signed receipt');
  const doc = { handle: HANDLE, order, receipt: accepted.receipt };
  writeFileSync(OUT, JSON.stringify(doc, null, 2) + '\n');
  console.log(`wrote ${OUT} handle=${HANDLE} nonce=${nonce} order_id=${accepted.receipt.order_id}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
