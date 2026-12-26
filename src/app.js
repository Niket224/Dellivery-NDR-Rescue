import express from 'express';
import { TmsError } from './tms/client.js';

export function createApp(service, enabled = process.env.EVAL_ENABLED === 'true', demo, ops) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req,res) => res.json({ok:true}));
  if (ops) app.use('/api/ops',ops);
  app.get('/ops',(_req,res)=>res.sendFile('web/dist/index.html',{root:process.cwd()}));
  if (demo) app.use('/api/demo',demo);
  if (enabled) {
    const router = express.Router();
    router.use(express.json({limit:'12kb'}));
    router.post('/conversations',async (req,res) => {
      const {awb,tms_api_key:key} = req.body ?? {};
      if (typeof awb !== 'string' || !/^[\w-]{1,128}$/.test(awb) ||
          typeof key !== 'string' || !/^[!-~]{1,512}$/.test(key)) return res.sendStatus(400);
      const result = await service.start(awb,key);
      if (!result) return res.sendStatus(404);
      res.json(result);
    });
    router.post('/conversations/:id/messages',async (req,res) => {
      const text = req.body?.text;
      if (typeof text !== 'string' || !text.trim() || text.length > 2000) return res.sendStatus(400);
      const messages = await service.turn(req.params.id,text);
      if (!messages) return res.sendStatus(404);
      res.json({messages});
    });
    app.use('/api/eval',router);
  }
  app.use('/api',(_req,res) => res.sendStatus(404));
  app.use(express.static('web/dist'));
  app.use((err,_req,res,_next) => {
    // Never reflect or log bodies, credentials, Mongo errors or upstream text.
    const status = err instanceof TmsError ? (err.status === 401 ? 401 : 503) :
      [400,413,415].includes(err.status) ? err.status : 500;
    res.status(status).json({error:'Request could not be completed'});
  });
  return app;
}
