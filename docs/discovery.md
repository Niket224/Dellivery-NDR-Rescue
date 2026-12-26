# Discovery note

## Users and current process

* **Customer:** receives a delivery-failure explanation in the Dellivery WhatsApp-style web chat and can choose a supported next step in English, Hinglish, Hindi or Tamil.
* **NDR desk agent:** watches the authenticated ops console, filters the queue, reads the masked conversation/timeline, takes over when automation is uncertain, replies, and releases the chat.
* **Ops head:** monitors contact, resolution, verified rescue and cost across the tenant. The conversation list can be filtered by brand.

Today the desk receives paginated NDRs from the TMS and calls from a spreadsheet. Reach is about 35%, often after an NDR is already moving toward RTO. The product polls the TMS, targets first contact within 30 minutes of a failed COD attempt, collects a confirmed outcome, writes it idempotently, and preserves a timeline. After one unanswered reminder, the conversation goes to ops.

## Metrics and success criteria

| Metric | Definition | Pilot target |
|---|---|---|
| First contact | Failed delivery attempt to opening chat message | ≤30 minutes |
| Contacted | Distinct shipments with an opening message | Track all new NDRs |
| Resolved | Contacted shipment with a successful TMS outcome | Track by reason/brand |
| Rescued | Verified deliveries after non-return resolutions divided by contacted shipments | Track separately from bookings |
| Re-attempt success | Delivered re-attempts divided by scheduled re-attempts in the pilot cohort | >70% |
| Median time to resolve | First contact to successful write | <2 hours |
| Cost per rescue | Configured contact and human-reply costs divided by verified rescues | ≤₹10 |
| RTO rate | Returns divided by eligible NDRs | 31% → <24% |

## Scope

Polling with pagination, retries, shared rate limiting and idempotency; the customer web chat; multilingual rule-first conversation handling; address/pincode validation; STOP/opt-out; encrypted outcomes and recovery; ops takeover/release; masked timelines; brand tone/action/language policy; evaluation hooks; Render-ready one-service deployment.

## Non-scope

Voice calls, third-party messaging providers, refunds, discounts, free delivery and non-COD rescue.

## Risks and mitigations

* **TMS outage or lost response:** bounded retry/backoff, stable NDR-bound idempotency keys, pending encrypted outcomes and restart replay.
* **LLM ambiguity or PII exposure:** rules run first; only masked text reaches Groq; JSON is validated; uncertainty hands off; addresses are handled locally.
* **Duplicate or unsafe action:** confirmation is required; Mongo compare-and-swap and unique outcome IDs prevent duplicate writes.
* **Opt-out breach:** STOP is a local rule, writes the opt-out, suppresses reminders and blocks both bot and human replies.
* **Brand policy mismatch:** allowed actions/languages are checked before a draft or reminder; disabled actions hand off to ops.
* **Delivery measurement bias:** rescue is only counted after a later TMS `delivered` verification, never from a booking alone.
