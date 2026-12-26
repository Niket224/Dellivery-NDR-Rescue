import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { outcomeKey } from '../src/tms/client.js';
import { createTmsClient, TmsError } from '../src/tms/client.js';
import { RequestQueue } from '../src/tms/queue.js';

const start = Date.parse('2026-12-23T18:30:00Z'); // Thursday midnight IST
const slot = { date: '2026-12-24', slot: 'morning' };

test('NDR-bound key survives process restart and separates actions and attempts', async () => {
  const child = `
    import { outcomeKey } from './src/tms/client.js';
    process.stdout.write(outcomeKey('A', 'N1', 'reattempt'));
  `;
  const restarted = execFileSync(process.execPath, ['--input-type=module', '-e', child],
    { encoding: 'utf8', windowsHide: true });
  const { client, calls } = harness();
  await client.forNdr({ awb: 'A', ndr_id: 'N1' }).reattempt(slot);
  assert.ok(calls[0].headers['Idempotency-Key'] === restarted);
  assert.ok(outcomeKey('A', 'N2', 'reattempt') !== restarted);
  assert.ok(outcomeKey('A', 'N1', 'rto') !== restarted);
  assert.ok(outcomeKey('B', 'N1', 'reattempt') !== restarted);
});
function harness(respond = () => Response.json({ ok: true }), now = start) {
  const calls = [];
  const queue = new RequestQueue(() => now, async ms => { now += ms; });
  const client = createTmsClient({
    key: 'fake', queue,
    fetchImpl(url, options) {
      calls.push({ url, ...options, time: now - start });
      return respond(calls.length, url, options);
    },
  });
  return { client, calls, queue };
}

test('lost response after commit: actual socket drop, one booking, same key and payload', async t => {
  const bookings = new Map();
  const attempts = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const key = req.headers['idempotency-key'];
    attempts.push([req.url, key, body]);
    if (!bookings.has(key)) bookings.set(key, { booking: bookings.size + 1 });
    if (attempts.length === 1) return res.destroy();
    res.end(JSON.stringify(bookings.get(key)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { client } = harness((_, url, options) =>
    fetch('http://127.0.0.1:' + server.address().port + url.pathname, options));
  assert.deepEqual(await client.reattempt('A', slot, 'outcome-1'), { booking: 1 });
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], ['/v1/shipments/A/reattempt', 'outcome-1',
    JSON.stringify({ ...slot, note: '' })]);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(bookings.size, 1);
});

test('rolling quota counts retries, not just logical requests', async () => {
  const { client, calls } = harness(n => new Response('{}', { status: n === 30 ? 500 : 200 }));
  for (let i = 0; i < 60; i++) await client.getShipment('A');
  assert.equal(calls.length, 61);
  assert.equal(calls[30].time, 60_000);
  assert.equal(calls[60].time, 120_000);
});

test('background quota wait yields immediately to a customer read and write',async()=>{
  let now=0;
  const waiting=Promise.withResolvers(),release=Promise.withResolvers();
  const queue=new RequestQueue(()=>now,()=>{waiting.resolve();return release.promise;});
  for(let i=0;i<24;i++) await queue.submit(false,()=>{},true);
  const order=[];
  const poll=queue.submit(false,()=>order.push('poll'),true);
  await waiting.promise;
  await Promise.all([queue.submit(false,()=>order.push('pin')),queue.submit(true,()=>order.push('booking'))]);
  assert.deepEqual(order,['booking','pin']);
  now=60000;
  release.resolve();
  await poll;
  assert.deepEqual(order,['booking','pin','poll']);
});

test('pending writes precede queued reads; concurrent calls share the limit', async () => {
  const { client, calls } = harness();
  await Promise.all([...Array.from({ length: 31 }, () => client.getShipment('A')), client.optOut('B', 'k')]);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[30].time, 60_000);
});

test('sustained writes cannot starve a queued poll',async()=>{
  const { client,calls } = harness();
  await Promise.all([client.getShipment('A'),client.getShipment('B'),
    ...Array.from({length:12},(_,i)=>client.optOut('C'+i,'k'+i))]);
  assert.equal(calls[5].url.pathname,'/v1/shipments/B');
});

test('429 blocks other jobs too, supporting seconds and HTTP dates', async () => {
  const { client, calls } = harness(n => n > 2 ? Response.json({}) :
    new Response(null, { status: 429, headers: {
      'Retry-After': n === 1 ? '4' : new Date(start + 9000).toUTCString(),
    } }));
  await Promise.all([client.getShipment('A'), client.getShipment('B')]);
  assert.deepEqual(calls.map(c => c.time), [0, 4000, 9000, 9000]);
});

test('bounded exponential backoff, no raw transport errors', async () => {
  const { client, calls } = harness(n => {
    if (n === 5) throw new Error('sensitive text');
    return new Response(null, { status: 503 });
  });
  await assert.rejects(client.getShipment('A'), { message: 'TMS transport or response failure' });
  assert.deepEqual(calls.map(c => c.time), [0, 500, 1500, 3500, 7500]);
});

test('permanent rejection is not retried or echoed', async () => {
  const { client, calls } = harness(() => new Response('private', { status: 422 }));
  await assert.rejects(client.markRto('A', 'refused', 'k'),
    e => e instanceof TmsError && e.message === 'TMS HTTP 422');
  assert.equal(calls.length, 1);
});

test('pagination follows next_page, preserves filters and stops at null', async () => {
  const { client, calls } = harness(n => Response.json({ next_page: n === 1 ? 3 : null }));
  const pages = await Array.fromAsync(client.ndrPages({ status: 'closed', awb: 'A&B' }));
  assert.equal(pages.length, 2);
  assert.deepEqual(calls.map(c => c.url.searchParams.get('page')), ['1', '3']);
  for (const { url, headers } of calls) {
    assert.equal(headers.Authorization, 'Bearer fake');
    assert.equal(url.pathname, '/v1/ndr');
    assert.equal(url.searchParams.get('status'), 'closed');
    assert.equal(url.searchParams.get('per_page'), '50');
    assert.equal(url.searchParams.get('awb'), 'A&B');
  }
});

test('malformed pagination cannot loop or silently truncate', async () => {
  for (const next_page of [1, -1, undefined]) {
    const { client } = harness(() => Response.json({ next_page }));
    await assert.rejects(Array.fromAsync(client.ndrPages()), /next_page/);
  }
});

test('only valid IST dates and slots; +3 inclusive unless Sunday', async () => {
  const { client, calls } = harness();
  for (const date of ['2026-12-23', '2026-12-27', '2026-12-28', '2026-13-01']) {
    await assert.rejects(client.reattempt('A', { ...slot, date }, 'k'), RangeError);
  }
  await assert.rejects(client.reattempt('A', { ...slot, slot: 'night' }, 'k'), RangeError);
  assert.equal(calls.length, 0);
  await client.reattempt('A', slot, 'today');
  await harness(undefined, start - 1).client.reattempt('B',
    { date: '2026-12-26', slot: 'evening' }, 'third');
});

test('recheck eligibility after quota wait crosses midnight', async () => {
  const { client, queue, calls } = harness(undefined, start + 86_399_999);
  queue.pause(2000);
  await assert.rejects(client.reattempt('A', slot, 'k'), RangeError);
  assert.equal(calls.length, 0);
});

test('address write requires positive serviceability', async () => {
  const address = { line1: 'fixture', landmark: 'fixture', city: 'fixture', pincode: '110001' };
  for (const serviceable of [false, undefined, true]) {
    const { client, calls } = harness(() => Response.json({ serviceable }));
    const result = client.correctAddress('A', address, 'key');
    if (serviceable) await result;
    else await assert.rejects(result, /serviceable/);
    assert.equal(calls[0].url.pathname, '/v1/pincodes/110001');
    assert.equal(calls.length, serviceable ? 2 : 1);
    if (serviceable) assert.deepEqual(JSON.parse(calls[1].body), address);
  }
});

test('no unkeyed writes; fixed payloads for prepaid and STOP', async () => {
  const { client, calls } = harness(() => new Response(null, { status: 204 }));
  await assert.rejects(client.optOut('A'), /Idempotency-Key/);
  await client.switchToPrepaid('A', 'pay');
  await client.optOut('A', 'stop');
  assert.deepEqual(calls.map(c => [c.url.pathname, c.headers['Idempotency-Key'], JSON.parse(c.body)]), [
    ['/v1/shipments/A/payment-mode', 'pay', { mode: 'prepaid' }],
    ['/v1/shipments/A/opt-out', 'stop', {}],
  ]);
});
