import {opsRouter} from './ops.js';
import { MongoClient } from 'mongodb';
import { createApp } from './app.js';
import { models } from './models.js';
import { rescue } from './rescue.js';
import { createInterpreter } from './llm/groq.js';
import { demoRouter } from './demo.js';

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
  const localDemo=process.argv.includes('--demo');
  let replica;
  if (localDemo && process.argv.includes('--local-db')) {
    const {MongoMemoryReplSet}=await import('mongodb-memory-server');
    const {mkdir}=await import('node:fs/promises');
    const {resolve}=await import('node:path');
    const dbPath=resolve('.local/demo-db');
    await mkdir(dbPath,{recursive:true});
    replica=await MongoMemoryReplSet.create({
      instanceOpts:[{dbPath,port:27149,launchTimeout:60000}],
      replSet:{count:1,storageEngine:'wiredTiger',ip:'127.0.0.1'},
    });
    console.log('Using persistent local MongoDB and live sandbox TMS.');
  }
  const db = new MongoClient(replica?.getUri() ?? process.env.MONGODB_URI);
  if (replica) {
    const shutdown=async()=>{
      await db.close();
      await replica.stop({doCleanup:false,force:false});
      process.exit(0);
    };
    process.once('SIGINT',shutdown);
    process.once('SIGTERM',shutdown);
  }
  await db.connect();
  const database = db.db(process.env.MONGODB_DB || 'ndr_rescue');
  const store = await models(database,process.env.DATA_KEY);
  const service = rescue(store,{ interpreter:createInterpreter() });
  const demo = await demoRouter(database,store,service);
  const ops=opsRouter(database,store,service);
  schedule(()=>service.verifyDelivery(process.env.TMS_API_KEY),30000);
  schedule(service.tick,30000);
  if (!localDemo && process.env.POLL_ENABLED !== 'false') schedule(() => service.poll(process.env.TMS_API_KEY),300000);
  const port=Number(process.env.PORT || 3000);
  createApp(service,localDemo?false:undefined,demo,ops).listen(port,localDemo?'127.0.0.1':'0.0.0.0',()=>{
    if (localDemo) console.log('Demo ready at http://127.0.0.1:'+port);
  });
}
main().catch(() => {
  console.error('Startup failed. Check MongoDB connectivity and DATA_KEY.');
  process.exit(1);
});
