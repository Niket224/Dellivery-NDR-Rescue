# Dellivery NDR Rescue

When a cash-on-delivery parcel cannot be delivered, the customer can choose a new slot, correct an address, switch to prepaid or confirm a return. The app records the decision in a sandbox transport management system (TMS). An operator can review the shipment timeline and take over the chat.

**[Customer chat](https://dellivery-ndr-rescue-9wdw.onrender.com/)** · **[Ops console](https://dellivery-ndr-rescue-9wdw.onrender.com/ops)** · [Discovery](docs/discovery.md) · [Architecture](ARCHITECTURE.md)

### Public test login for /ops

- Username: `ops`
- Password: `UDy0_3hXDtDUxDL45iEz-9S7t-Po9xYj`

This is a shared sandbox account with write access. Use fictional details only. Do not reuse these credentials elsewhere. Rotate them after judging.

## Three-minute demo

1. Open the customer chat. Choose **Cash not ready** and type **wapis kardo**. The agent asks for return confirmation in Hinglish. Reply **no** to avoid returning the parcel.
2. Choose **Delivery postponed**. Pick a new date, then a slot. Check the summary before confirming: confirmation changes the sandbox shipment. A booking is not a delivery.
3. In another tab, sign in to **/ops**. Match the brand and last four AWB characters. Inspect **Timeline** and the conversation. Use an unfinished chat for **Take over**. Type a free-text reply, send it, check the customer tab, then **Release**.
4. **Start fresh** requests another shipment with the same reason. It does not clear the previous history or opt-outs.

## Bonus features: how to try them live

Open the [customer chat](https://dellivery-ndr-rescue-9wdw.onrender.com/) with the bot active. Stop before confirming to leave the shipment unchanged.

1. **Pincode check:** Choose **Address issue** and send `42 Demo Road, near Test Gate, 110001`. The sandbox rejected this pincode in our test. When prompted, send `560034` alone. The bot should ask you to confirm the corrected address if the TMS reports it as serviceable.
2. **Hindi and Tamil scripts:** Choose **Delivery postponed**. Send `कल शाम` and check for a Hindi reply in Devanagari. Then send `நாளை காலை` and check for a Tamil reply. If tomorrow is Sunday, the bot asks for another date in the same language.

## Run locally

Use Node.js 22+ and npm. Copy [.env.example](.env.example) to `.env` (PowerShell: `Copy-Item .env.example .env`). Do not commit it.

- Set `TMS_BASE_URL` to the [sandbox origin](https://d2fx6o52qv8n2b.cloudfront.net/) and `TMS_API_KEY` to your own tenant key. The sandbox documents tenant creation at its root.
- Configure `MONGODB_URI` for Atlas or a replica set supporting transactions; `MONGODB_DB` selects the database. Generate a private 32-byte random `DATA_KEY` encoded as 64 hex characters. Keep it stable across restarts.
- Set `LLM_PROVIDER` to Groq (lowercase), `GROQ_API_KEY` and `GROQ_MODEL` to a JSON-capable model's credentials and ID. Set your own `OPS_USERNAME` and `OPS_PASSWORD`.
- Use `NODE_ENV=development` for local HTTP. Configure `PORT` if needed. Optional `COST_PER_CONTACT_INR` and `COST_PER_HUMAN_REPLY_INR` are non-negative unit costs.

```sh
npm ci
npm run demo
```

Open [chat](http://127.0.0.1:3000/) and [ops](http://127.0.0.1:3000/ops) on the default port. Both demo commands load the local env file and disable intake polling and eval routes. `npm run demo:local` uses a persistent local MongoDB replica instead of Atlas. It still uses live sandbox services. The first local replica run may download MongoDB.

| Command | Purpose |
|---|---|
| `npm test` | Run the automated suite with isolated test databases |
| `npm run build` | Bundle React with esbuild |
| `npm start` | Build and run normal mode using process environment variables, without loading a local env file |
| `npm run evaluate` | Replay the samples with real Groq calls and mocked TMS writes; rerun to resume |

For evaluation, put the supplied pilot file at `docs/pilot/sample_conversations.jsonl` (not committed). Keep checkpoints under ignored `.local/`. The harness validates outbound prompts, batches some inputs and caches interpretations by masked input. A provider limit can pause the run.

**Render:** one web service, build `npm ci --include=dev && npm run build`, start `npm start`, health check `/health`. Keep build dependencies installed for the prestart hook. Configure process variables in Render, use production HTTPS cookies, and let Render supply `PORT`. Express binds to all interfaces. Set `POLL_ENABLED=true` for five-minute intake scans. The health endpoint reports HTTP liveness, not upstream availability.

## Eval API

Normal mode only, with `EVAL_ENABLED=true`. Send JSON with `Content-Type: application/json`. Use a sandbox tenant key; the hooks can make real sandbox writes. Disable them outside evaluation windows.

**POST `/api/eval/conversations`** reads the specified shipment's open NDR using the supplied key.

```json
{"awb":"<awb>","tms_api_key":"<sandbox-key>"}
```
Response:
```json
{"conversation_id":"<id>","messages":[{"text":"<opening>"}]}
```

**POST `/api/eval/conversations/{id}/messages`** processes one customer turn and waits for any resulting TMS write before returning success.

```json
{"text":"<customer message>"}
```
Response:
```json
{"messages":[{"text":"<reply>"}]}
```

A silent turn can return an empty messages array. A transient write failure can return HTTP 503 while the original outcome remains pending for retry.

## Submission checklist

| Requirement | Status | Evidence or qualification |
|---|---|---|
| M1 Discovery | Done | [Users, workflow, targets and risks](docs/discovery.md) |
| M2 TMS integration | Done | Paginated reads, rolling quota, retries and idempotent write-back |
| M3 Conversation agent | Done | Five reasons, four languages, confirmation, reminder and handoff |
| M4 Write-back and timeline | Done | Encrypted pending outcomes, recovery and shipment events |
| M5 Ops console | Done | Filtered pages, masked chat, takeover, free text, release and metrics |
| M6 Safety | Partial | STOP suppression and privacy controls implemented; free-text masking and promise detection are heuristic |
| G1 Evaluation and cost | Done | 300-case harness and estimated ₹ per verified rescue when rates are configured |
| G2 Brand configuration | Done | Opening tone, permitted bot actions and language preferences |
| Bonus: serviceability | Done | TMS pincode validation before address write |
| Bonus: local scripts | Done | Hindi in Devanagari and Tamil in Tamil script |
| Bonus: outbound voice | Not done | No calls |
| Real WhatsApp | Not done | The customer channel is a WhatsApp-style web chat |

## Results and limits

During human takeover, private details typed by the customer are masked in /ops and are not written to the TMS. Planned fix: an audited 'reveal' action for authorised agents and an address-update form.

- **Submission check:** 69 tests passed, 0 failed. React build passed. The 2,000-NDR test uses synthetic data and verifies all 40 ops pages.
- **Last completed evaluation, before subsequent fixes:** 296/300 pilot (98.7%), 40/40 additional challenges, 336/340 overall (98.8%). Four missed re-attempts; zero unsafe mock writes recorded. No leaks detected by that run's prompt checks. The run used cached Groq interpretations after rate limiting. This is regression evidence, not a blind benchmark or a score for the latest commit.
- **Live Render eval (27 December 2026): 4/4 passed.** After initial HTTP 502 and 503 startup responses cleared, all 12 conversation requests returned HTTP 200. Each fresh sandbox AWB gained exactly one expected TMS timeline event (4 total, no duplicates). The follow-up shipment reads verified the English address correction, Hinglish return, Hindi evening re-attempt on 28 December and Tamil payment link (payment pending). These are verified actions, not deliveries.
- **Scheduling:** today through +3 calendar days in IST, never Sunday. The sandbox specifies slot names but not hours. Assumed exclusive closing times are 12:00, 16:00 and 20:00 IST for morning, afternoon and evening.
- **Privacy:** unfamiliar names without context can escape masking. Short phrases can be mistaken for names. Automated tests cover specific examples, not all possible PII. The human reply filter blocks selected prohibited phrases, not every possible paraphrase.
- **Ops:** metrics are tenant-wide, not filtered by the current page. Cost is an estimate, not a provider invoice. A dash indicates missing rates or no denominator. Use typed replies: selecting a canned reply alone can fail. Clear unsent text before switching conversations because drafts can carry over.
- **Availability:** a busy sandbox can delay provisioning or confirmation. Cached reason cards are not guaranteed to have an immediately available AWB. In-memory sessions and request budgets assume one server instance.

## AI usage log

Codex wrote code from the author's prompts. Claude helped with planning, the PRD, UML, prompts and review. Groq runs inside the app to interpret unclear masked text. Application code selects fixed bot templates, validates consent and performs writes.
