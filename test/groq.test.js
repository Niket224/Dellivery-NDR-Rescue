import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInterpreter } from '../src/llm/groq.js';

const env = { GROQ_API_KEY: 'fixture', GROQ_MODEL: 'test-model' };
const result = { intent: 'reschedule', day: 'tomorrow', slot: 'evening' };
const completion = (value, finish_reason = 'stop') => Response.json({
  choices: [{ finish_reason, message: { content: JSON.stringify(value) } }],
});

test('Groq receives redacted text, JSON mode and configured model', async () => {
  let request;
  const adapter = createInterpreter({ env, fetchImpl: async (_, opts) => {
    request = opts;
    return completion(result);
  } });
  const reply = await adapter.interpret('Testperson 1234567890 tomorrow evening');
  assert.deepEqual(reply, result);
  const body = JSON.parse(request.body);
  assert.equal(body.model, env.GROQ_MODEL);
  assert.equal(body.response_format.type, 'json_object');
  assert.equal(body.messages[1].content, '[MASK] [MASK] tomorrow evening');
  assert.ok(request.signal instanceof AbortSignal);
});

test('Groq errors log only fixed diagnostics and HTTP status',async()=>{
  const warnings=[];
  for(const fetchImpl of [async()=>new Response('private',{status:429}),async()=>{throw Error('private');},async()=>completion({private:true})]){
    const adapter=createInterpreter({env,fetchImpl,warn:(...args)=>warnings.push(args)});
    await adapter.interpret('please deliver tomorrow');
  }
  assert.equal(warnings.length,3);
  assert.match(JSON.stringify(warnings),/429/);
  assert.doesNotMatch(JSON.stringify(warnings),/private|fixture|please|deliver|tomorrow/);
});

test('no model call for fully masked text', async () => {
  const adapter = createInterpreter({ env, fetchImpl: () => { throw Error(); } });
  assert.deepEqual(await adapter.interpret('1234567890'), { intent: 'rephrase' });
});

test('untrusted JSON, extra fields, truncation and uncertainty cannot select an outcome', async () => {
  for (const response of [completion({ ...result, slot: 'night' }), completion({ ...result, write: true }),
    completion(result, 'length'), completion({ intent: 'unknown', day: null, slot: null }),
    completion({ ...result, intent: 'confirm' }), completion({})]) {
    const adapter = createInterpreter({ env, fetchImpl: async () => response });
    assert.deepEqual(await adapter.interpret('kal aana'), { intent: 'rephrase' });
  }
});

test('rate limit, malformed response, outage and timeout hand off without guesses', async () => {
  for (const fetchImpl of [async () => new Response(null, { status: 429 }),
    async () => new Response('not JSON'), async () => { throw Error('private'); },
    async (_, { signal }) => {
      await new Promise(resolve => setTimeout(resolve, 15));
      signal.throwIfAborted();
      return completion(result);
    }]) {
    const adapter = createInterpreter({ env, fetchImpl, timeoutMs: 2 });
    assert.deepEqual(await adapter.interpret('நாளை வாருங்கள்'), { intent: 'handoff' });
  }
});
