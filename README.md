# Dellivery NDR Rescue

Node/Express/MongoDB/React application for rescuing COD non-delivery reports. Express serves the API and built React files from one service. MongoDB Atlas is the production database; the local demo can use a persistent local MongoDB replica.

## Setup

1. Install Node.js 22+.
2. Copy `.env.example` to `.env` and fill `MONGODB_URI`, `TMS_BASE_URL`, `TMS_API_KEY`, `GROQ_API_KEY`, `GROQ_MODEL`, and a stable 64-hex `DATA_KEY`.
3. Set `OPS_USERNAME` and `OPS_PASSWORD` for `/ops`. Optional cost inputs are `COST_PER_CONTACT_INR` and `COST_PER_HUMAN_REPLY_INR`.
4. Run `npm install` and `npm test`.

## Demo

`npm run demo` builds the React app, connects to the configured MongoDB, and starts `http://127.0.0.1:3000`. `/` is the customer sandbox chat; `/ops` is the ops console. The demo uses live sandbox TMS reads and never sends messages to dataset phone numbers. If Atlas is unavailable, `npm run demo:local` uses persistent `.local/demo-db` for the local sandbox.

## Architecture

TMS poller → encrypted MongoDB conversation/state machine → customer web chat or ops console → confirmed, NDR-bound TMS write. Rules handle clear commands; Groq interprets only masked unclear text. Human takeover pauses the bot, allows a bounded free-text reply, and resumes only after release. Private values are encrypted at rest and masked in logs/API views.

## Evaluation contracts

When `EVAL_ENABLED=true`:

* `POST /api/eval/conversations` with `{ "awb", "tms_api_key" }` starts the matching NDR.
* `POST /api/eval/conversations/:id/messages` with `{ "text" }` waits for conversation processing and any TMS write before replying.

## Tests and evaluation

The current suite has 51 tests covering TMS limits/retries, pagination, poller deduplication, all five reasons, masking, privacy, opt-out, takeover, brand policy, ops pagination and verified-delivery metrics. Run `npm test` for the actual suite. The 340-case evaluation is resumable with `npm run evaluate`; its checkpoint files are under ignored `.local/` and are not a deployment dependency.

## Render preparation (do not deploy)

* **Build command:** `npm install && npm run build`
* **Start command:** `npm start`
* **Health check:** `/health`
* **Required environment:** `MONGODB_URI`, `TMS_BASE_URL`, `TMS_API_KEY`, `DATA_KEY`, `LLM_PROVIDER=groq`, `GROQ_API_KEY`, `GROQ_MODEL`, `OPS_USERNAME`, `OPS_PASSWORD`, `EVAL_ENABLED`.
* **Optional environment:** `PORT`, `POLL_ENABLED`, `COST_PER_CONTACT_INR`, `COST_PER_HUMAN_REPLY_INR`.

`npm start` reads process environment variables directly; Render does not need a `.env` file. It binds to `0.0.0.0` and uses Render's `PORT`.

Keep secrets only in Render environment variables. Do not commit `.env`, local MongoDB data, evaluation checkpoints or customer data.

## Known limits

Name masking is heuristic. It can miss unfamiliar names embedded in ordinary text, especially without an introduction or a match in the shipment record. It can also mistake short phrases for names and ask for clarification. The privacy tests cover specific examples in four languages, not every possible name. Use fictional details in the demo.

Rescue metrics require a later TMS `delivered` status; a scheduled re-attempt is not delivery. Ops sessions are in-memory and should be replaced with a shared session store before multi-instance scaling. Groq rate limits or outages intentionally hand conversations to ops. Deployment and production observability are not included here.
