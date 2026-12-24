import { queueFor } from './queue.js';
import { createHash } from 'node:crypto';

// An NDR identifies one failed attempt. Never include mutable payload fields,
// the process ID, the current date or a rotating API credential in this key.
export function outcomeKey(awb, ndrId, action) {
  const identity = [awb, ndrId, action].map(segment);
  return createHash('sha256').update(JSON.stringify(['ndr-v1', ...identity])).digest('hex');
}

const DAY = 86_400_000;
const IST = 330 * 60_000;

export function validateSlot(date, slot, now) {
  const today = Math.floor((now + IST) / DAY) * DAY;
  const target = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(+target) || target.toISOString().slice(0, 10) !== date ||
      target < today || target > today + 3 * DAY || target.getUTCDay() === 0 ||
      !['morning', 'afternoon', 'evening'].includes(slot)) {
    throw new RangeError('Invalid re-attempt date or slot');
  }
}

function segment(value) {
  if (typeof value !== 'string' || !value.trim() || /^\.{1,2}$/.test(value)) {
    throw new TypeError('Missing or invalid identifier');
  }
  return encodeURIComponent(value);
}

function retryDelay(header, now, fallback) {
  if (!header) return fallback;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isSafeInteger(delay) && delay > 0 ? delay : fallback;
}

export class TmsError extends Error {
  constructor(status) {
    super(status ? 'TMS HTTP ' + status : 'TMS transport or response failure');
    this.status = status;
  }
}

export function createTmsClient({
  key = process.env.TMS_API_KEY,
  baseUrl = process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net',
  fetchImpl = globalThis.fetch,
  queue,
} = {}) {
  if (!key?.trim() || /\s/.test(key)) throw new Error('Expected one TMS API token');
  queue ??= queueFor(key);
  const root = new URL('/v1/', baseUrl);
  if (root.protocol !== 'https:') throw new Error('TMS requires HTTPS');

  async function request(path, payload, idempotencyKey, validate) {
    const write = payload !== undefined;
    const headers = { Authorization: 'Bearer ' + key };
    if (write) {
      if (!/^[!-~]+$/.test(idempotencyKey ?? '') || typeof idempotencyKey !== 'string') {
        throw new TypeError('A stable Idempotency-Key is required');
      }
      headers['Idempotency-Key'] = idempotencyKey;
      headers['Content-Type'] = 'application/json';
    }
    const body = JSON.stringify(payload);
    const url = new URL(path, root);
    for (let attempt = 0; ; attempt++) {
      const backoff = 500 * 2 ** attempt;
      let delay = backoff;
      try {
        return await queue.submit(write, async () => {
          validate?.(); // A queue wait may cross midnight IST.
          let response;
          try {
            response = await fetchImpl(url, {
              method: write ? 'POST' : 'GET', headers, body,
              signal: AbortSignal.timeout(15_000), redirect: 'error',
            });
            if (response.ok) {
              if (response.status === 204) return null;
              return await response.json();
            }
          } catch {
            // Never propagate raw bodies, URLs or transport errors containing PII.
            throw new TmsError(0);
          }
          delay = retryDelay(response.headers.get('retry-after'), queue.now(), backoff);
          if (response.status === 429) queue.pause(delay);
          await response.body?.cancel().catch(() => {});
          throw new TmsError(response.status);
        });
      } catch (error) {
        if (!(error instanceof TmsError) || attempt >= 4 ||
            (error.status !== 0 && error.status !== 429 && error.status < 500)) throw error;
        // 429 already paused the whole key; other failures delay just this caller.
        if (error.status !== 429) await queue.wait(delay);
      }
    }
  }

  async function* ndrPages({ status = 'open', awb } = {}) {
    if (!['open', 'closed'].includes(status)) throw new TypeError('Invalid NDR status');
    let page = 1;
    while (page !== null) {
      const query = new URLSearchParams({ status, page, per_page: 50 });
      if (awb !== undefined) query.set('awb', awb);
      const result = await request('ndr?' + query);
      const next = result?.next_page;
      if (next !== null && (!Number.isSafeInteger(next) || next <= page)) {
        throw new Error('Invalid TMS next_page');
      }
      yield result;
      page = next;
    }
  }

  const shipment = awb => 'shipments/' + segment(awb);
  return {
    ndrPages,
    getShipment: awb => request(shipment(awb)),
    getPincode: pin => request('pincodes/' + segment(String(pin))),
    // Bind writes to a stable NDR identity, including after a process restart.
    forNdr({ awb, ndr_id }) {
      const id = action => outcomeKey(awb, ndr_id, action);
      return {
        reattempt: details => this.reattempt(awb, details, id('reattempt')),
        correctAddress: details => this.correctAddress(awb, details, id('address')),
        switchToPrepaid: () => this.switchToPrepaid(awb, id('payment-mode')),
        markRto: reason => this.markRto(awb, reason, id('rto')),
        optOut: () => this.optOut(awb, id('opt-out')),
      };
    },
    reattempt: (awb, { date, slot, note = '' }, id) =>
      request(shipment(awb) + '/reattempt', { date, slot, note }, id,
        () => validateSlot(date, slot, queue.now())),
    async correctAddress(awb, { line1, landmark, city, pincode }, id) {
      const path = shipment(awb) + '/address';
      if (![line1, landmark, city].every(v => typeof v === 'string' && v.trim()) ||
          !/^[1-9]\d{5}$/.test(pincode)) throw new TypeError('Invalid address');
      const check = await request('pincodes/' + pincode);
      if (check?.serviceable !== true) throw new Error('Pincode not confirmed serviceable');
      return request(path, { line1, landmark, city, pincode }, id);
    },
    switchToPrepaid: (awb, id) => request(shipment(awb) + '/payment-mode', { mode: 'prepaid' }, id),
    markRto: (awb, reason, id) => request(shipment(awb) + '/rto', { reason }, id),
    optOut: (awb, id) => request(shipment(awb) + '/opt-out', {}, id),
    registerWebhook: (url, id) => request('webhooks', { url }, id),
    createSandboxNdr: ({ reason_code, language, customer_name }, id) =>
      request('sandbox/ndr', { reason_code, language, customer_name }, id),
  };
}
