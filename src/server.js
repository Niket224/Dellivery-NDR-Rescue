import {createServer} from 'node:http';
import {once} from 'node:events';

const started=Date.now();
function log(step,status) {
  console.log(new Date().toISOString(), '+'+(Date.now()-started)+'ms', step, status);
}

function errorCode(error) {
  // Never log driver messages, URIs, response bodies or arbitrary error values.
  const firstServer=error?.reason?.servers?.values?.().next().value;
  const code=error?.code ?? error?.cause?.code ?? firstServer?.error?.cause?.code;
  if (Number.isInteger(code) || /^(?:EADDRINUSE|EACCES|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR)$/.test(code)) return code;
  return error?.name==='MongoServerSelectionError'?'DB_SELECTION_FAILED':'STARTUP_FAILED';
}

async function step(name,work) {
  log(name,'starting');
  let timer;
  try {
    const result=await Promise.race([
      Promise.resolve().then(work),
      new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Object.assign(new Error(),{code:'ETIMEDOUT'})),60000);
      }),
    ]);
    log(name,'complete');
    return result;
  } catch (error) {
    log(name,'failed code='+errorCode(error));
    process.exit(1);
  } finally { clearTimeout(timer); }
}

function schedule(run,interval) {
  async function cycle() {
    const start = Date.now();
    try { await run(); }
    catch { console.error('Background task incomplete; retry scheduled'); }
    setTimeout(cycle,Math.max(1000,interval-(Date.now()-start)));
  }
  void cycle();
}

async function connect(MongoClient,localDemo) {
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
  const db = new MongoClient(replica?.getUri() ?? process.env.MONGODB_URI,{
    serverSelectionTimeoutMS:30000,connectTimeoutMS:10000,waitQueueTimeoutMS:15000,
  });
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
  return db.db(process.env.MONGODB_DB || 'ndr_rescue');
}

async function main() {
  const localDemo=process.argv.includes('--demo');
  const host=localDemo?'127.0.0.1':'0.0.0.0';
  const port=Number(process.env.PORT || 3000);
  let app;
  const server=createServer((req,res)=>{
    if (app) return app(req,res);
    res.setHeader('Cache-Control','no-store');
    if (req.url.split('?')[0]==='/health') {
      res.writeHead(200,{'Content-Type':'application/json'});
      return res.end('{"ok":true}');
    }
    res.writeHead(503,{'Content-Type':'text/plain','Retry-After':'2'});
    res.end('starting');
  });
  await step('listening',async()=>{
    server.listen(port,host);
    await once(server,'listening');
  });
  log('listening',host+':'+server.address().port);
  const [{MongoClient},{models},{rescue},{createInterpreter},{demoRouter},{opsRouter},{createApp}]=
    await step('modules',()=>Promise.all([import('mongodb'),import('./models.js'),import('./rescue.js'),
      import('./llm/groq.js'),import('./demo.js'),import('./ops.js'),import('./app.js')]));
  const database=await step('db connect',()=>connect(MongoClient,localDemo));
  const store=await step('models',()=>models(database,process.env.DATA_KEY));
  const service=await step('engine',()=>rescue(store,{interpreter:createInterpreter()}));
  const demo=await step('demo router',()=>demoRouter(database,store,service));
  app=await step('routes',()=>createApp(service,localDemo?false:undefined,demo,opsRouter(database,store,service)));
  log('ready',localDemo?'http://127.0.0.1:'+server.address().port:'serving');

  // No TMS request or reporting backfill is required to start serving traffic.
  store.backfillResolutions().catch(error=>log('reporting backfill','failed code='+errorCode(error)));
  schedule(()=>service.verifyDelivery(process.env.TMS_API_KEY),30000);
  schedule(service.tick,30000);
  if (!localDemo && process.env.POLL_ENABLED !== 'false') schedule(() => service.poll(process.env.TMS_API_KEY),300000);
}
main().catch(error => {
  log('startup','failed code='+errorCode(error));
  process.exit(1);
});
