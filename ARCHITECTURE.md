# Architecture: Dellivery NDR Rescue

One Node process serves React and the Express API. MongoDB Atlas is the durable source of conversation state; the sandbox TMS is authoritative for bookings, payment mode and delivery status.

```mermaid
flowchart TD
  TMS[Sandbox TMS] -->|Open COD NDR pages| Poll[Five-minute poller]
  Poll --> Store[(MongoDB Atlas)]
  Customer[React customer chat] --> Demo[Session-bound demo API]
  Eval[Eval client] --> Hooks[Flag-gated eval API]
  Demo --> Engine[Conversation engine]
  Hooks --> Engine
  Ops[React ops console] --> Desk[Authenticated ops API]
  Desk -->|Take over, reply, release| Engine
  Desk -->|Masked history and metrics| Store
  Engine --> Rules[Rules and fixed templates]
  Rules -->|Unclear input| Privacy[Local privacy filter]
  Privacy -->|Masked text only| Groq[Groq JSON interpreter]
  Groq -->|Validated intent and slot hints| Rules
  Engine <-->|State, messages, timeline| Store
  Engine -->|Commit confirmed outcome| Store
  Store -->|Pending outcome| Worker[Dispatch and recovery]
  Worker --> Queue[Shared per-key TMS queue]
  Poll --> Queue
  Engine -->|Shipment and pincode reads| Queue
  Queue --> TMS
  Worker -->|Completion or retry status| Store
```

## One failed delivery

1. **Intake.** Normal mode scans open NDRs at startup and every five minutes, following the TMS page cursor. The store deduplicates by tenant and NDR, creates eligible COD conversations and records an opening unless the phone is suppressed. It flags contacts later than 30 minutes from the failed attempt. In this web channel, contact means a stored message, not proof the customer saw it.
2. **Conversation.** The web and eval routes share the same engine. Clear commands run locally. A meaningful sentence can change the reply language; short acknowledgements normally retain it. Brand settings constrain language and actions. The bot asks for missing fields, validates the proposed action and requests confirmation. A model prediction cannot authorize a write.
3. **Outcome.** A re-attempt needs an eligible IST date and slot. Address correction needs a street, landmark, city and serviceable pincode. Other options are a prepaid payment link or return to sender. STOP is a separate direct opt-out, not a proposed return. A booking is not counted as delivery.
4. **Escalation.** Repeated uncertainty, supported requests for an agent and some upstream failures lead to handoff. The due worker checks every 30 seconds; normally it reminds once after an hour and hands off after another unanswered hour. Taking over clears the pending draft, suppresses bot replies and pauses reminders. STOP still applies. Human replies are checked server-side and do not go to Groq.

## Data model

| Collection | Responsibility |
|---|---|
| `shipments` | Current NDR summary per tenant and AWB (shipment tracking number) |
| `conversations` | NDR identity, language, state, version, due time, takeover, encrypted private context and tenant token |
| `messages` | Conversation, sender, turn, time and authenticated encrypted message body |
| `outcomes` | Stable action ID, encrypted confirmed payload, attempts, retry time and status |
| `timelineEvents` | Timestamped events by tenant, AWB and conversation, including write and takeover transitions |
| `optOuts` | Unique tenant and keyed phone hash, checked before contact |
| `brandPolicies` | Per-tenant brand tone, actions and languages |
| `demoCandidates`, `demoTickets` | Expiring candidate metadata and browser-owned reservations. A missing reason can be provisioned on selection. |

## Duplicate writes and failures

- Turns are serialized per conversation in one process. A MongoDB transaction checks the conversation version and saves the new state, message, events and encrypted intent before network dispatch. Unique indexes prevent duplicate conversations and outcome IDs.
- The TMS idempotency key derives from the AWB, NDR ID and action. Dispatch checks the binding, decrypts the stored payload and retries with the original key. A lost success response does not create a new booking intent. The worker retries pending outcomes after restart. This depends on TMS idempotency; MongoDB and the TMS do not share a transaction.
- The client counts retries against 30 starts per rolling minute per key. Background scans yield at 24 starts to leave room for customer work. A 429 pauses the shared queue; transient faults use bounded retries and backoff. A queued re-attempt is revalidated before dispatch. A stale slot or permanent rejection can require ops review.
- The demo can return HTTP 202 for a pending write and refresh the stored state. The eval route waits for dispatch and may return 503 if still pending. A separate check looks for a later TMS delivery on eligible resolved shipments.

## Privacy and trade-offs

The server keeps credentials out of React. The public demo login is deliberately shared; it is not production access control. Ops uses an HTTP-only session cookie. Customer sessions are scoped to reserved tickets. The customer sees their own text; ops receives server-redacted transcripts. Private message bodies, shipment context, tokens and outcome payloads use AES-256-GCM with record-bound authentication. Phone matching uses a keyed hash. Losing or changing `DATA_KEY` breaks existing decryption and matching.

The local filter checks shipment details, number patterns and name cues. Detected address submissions stay local. Some ambiguous short inputs prompt clarification. Unfamiliar names can escape detection; use fictional data. Groq errors log fixed diagnostics or status codes, not customer text. Model results must match the JSON schema; invalid or unavailable responses trigger clarification or handoff.

Polling avoids a public webhook but adds latency. Browser refreshes trade immediacy for simplicity. The ops list returns 50 conversations per page, but the server reads tenant summaries to compute metrics and filter each request. In-process limits, session state and turn queues are not shared across replicas. A sleeping service or upstream outage can miss the contact target.

## Implementation map

[Server](src/server.js) · [Store](src/models.js) · [Engine](src/rescue.js) · [Rules](src/rules.js) · [Privacy](src/llm/privacy.js) · [TMS client](src/tms/client.js) · [Queue](src/tms/queue.js) · [Demo](src/demo.js) · [Ops](src/ops.js) · [Evaluation](scripts/evaluate.js)
