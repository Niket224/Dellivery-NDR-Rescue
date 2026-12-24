import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createTmsClient, outcomeKey, TmsError } from '../src/tms/client.js';
import { createHash } from 'node:crypto';

const file = '.local/replay.json';
const root = 'https://d2fx6o52qv8n2b.cloudfront.net';
const client = createTmsClient({ baseUrl: root });
function check(ok, message) {
  if (!ok) throw new Error(message);
}
function fingerprint(record) {
  return createHash('sha256').update(outcomeKey(record.awb, record.ndr_id, 'reattempt')).digest('hex');
}

async function run(mode) {
  if (mode === 'book') {
    const pages = client.ndrPages();
    const { value: first } = await pages.next();
    const { value: second } = await pages.next();
    check(first.page === 1 && second.page === first.next_page, 'pagination');
    console.log('Open:', first.total, 'pages 1 and 2:', first.data.length, second.data.length);
    const event = first.data.find(e => e.reason_code === 'FUTURE_DELIVERY_REQUESTED' && e.payment_mode.toLowerCase() === 'cod');
    check(event, 'no eligible shipment');
    const { awb, ndr_id } = event;
    const before = await client.getShipment(awb);
    const pin = await client.getPincode(before.address.pincode);
    console.log('Shipment read:', before.awb === awb, 'pincode valid:', pin.valid, 'serviceable:', pin.serviceable);
    check(before.awb === awb && !before.opted_out && !before.next_attempt && pin.serviceable &&
      !before.timeline.some(t => /reattempt|reschedul/i.test(t.event)), 'ineligible shipment');
    const day = new Date(Date.now() + 330 * 60_000 + 86_400_000);
    if (day.getUTCDay() === 0) day.setUTCDate(day.getUTCDate() + 1);
    const details = { date: day.toISOString().slice(0,10), slot: 'afternoon', note: 'Sandbox replay test' };
    mkdirSync('.local', { recursive: true });
    const record = { awb, ndr_id, details, initial: before.timeline.length, fingerprint: fingerprint(event) };
    writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    console.log('Before: timeline entries', record.initial, 'no scheduled attempt');
  } else check(['replay', 'inspect'].includes(mode), 'unknown mode');
  const record = JSON.parse(readFileSync(file, 'utf8'));
  check(record.fingerprint === fingerprint(record), 'identity changed');
  console.log('Process:', process.pid, 'key fingerprint matches:', true);
  if (mode !== 'inspect') {
    await client.forNdr(record).reattempt(record.details);
    console.log(mode, 'POST accepted');
  }
  const after = await client.getShipment(record.awb);
  const added = after.timeline.slice(record.initial);
  const bookings = after.timeline.filter(t => /re.?attempt|reschedul/i.test(t.event));
  console.log('Timeline entries:', after.timeline.length, 'added:', added.length, 'bookings:', bookings.length);
  for (const entry of bookings) {
    console.log('Event:', /^[A-Za-z_ -]+$/.test(entry.event) ? entry.event : 'booking',
      'at', new Date(entry.at).toISOString());
  }
  const { date, slot } = record.details;
  const match = after.next_attempt?.date === date && after.next_attempt?.slot === slot;
  console.log('Scheduled date/slot match:', match, date, slot);
  check(added.length === 1 && bookings.length === 1 && match, 'timeline verification');
}
run(process.argv[2]).catch(e => {
  console.error(e instanceof TmsError ? e.message : e.code === 'EEXIST' ?
    'Existing run: refusing another booking' : 'Sandbox check incomplete');
  process.exitCode = 1;
});
