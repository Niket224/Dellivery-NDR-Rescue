import { MongoClient } from 'mongodb';
import { createApp } from './app.js';
import { models } from './models.js';
import { rescue } from './rescue.js';
import { createInterpreter } from './llm/groq.js';

function schedule(run,interval) {
  async function cycle() {
    const start = Date.now();
    try { await run(); }
    catch { console.error('Background task incomplete; retry scheduled'); }
    setTimeout(cycle,Math.max(1000,interval-(Date.now()-start)));
  }
  void cycle();
}

async function main() {
  const db = new MongoClient(process.env.MONGODB_URI);
  await db.connect();
  const service = rescue(await models(db.db(process.env.MONGODB_DB || 'ndr_rescue'),process.env.DATA_KEY),
    { interpreter:createInterpreter() });
  schedule(service.tick,30000);
  if (process.env.POLL_ENABLED !== 'false') schedule(() => service.poll(process.env.TMS_API_KEY),300000);
  createApp(service).listen(Number(process.env.PORT || 3000),'0.0.0.0');
}
main().catch(() => {
  console.error('Startup failed. Check MongoDB connectivity and DATA_KEY.');
  process.exit(1);
});
