# Muse bridge — staging only (v1)
Status: disabled by default. No Meta credentials, production change, D1 exploration, new D1 table, or live customer traffic is required.

## Architecture
The existing queue dispatch continues to the per-conversation Luna Durable Object. A journaled turn uses the existing Luna SDK tool loop; the selected Muse agent receives a step packet over a trusted HTTPS hook. This is an agent protocol, not an OpenAI-compatible model endpoint. Tools are the currently exposed native registry definitions; every action returns into the same tool loop and its results are included in the next packet. The agent never executes SQL, receives Meta credentials, directly sends messages, or chooses a tenant/customer execution scope. Each callback admits one action or terminal response, exactly once, while the step is alive. The Worker applies existing tool schema, factual validation, presentation, outbound and journal reconciliation.

The confirmation capability is per step and bound to proposal ID/version. It is minted only after the persisted customer confirmation/presentation predicate succeeds; the original commit additionally revalidates that predicate, customer identity, price, availability and idempotency. Callback tokens are stripped before native execution. Handoff remains native; active thread/conversation checks suppress subsequent Muse/fallback operations and outbound.

Timeout is a total bridge window (default 5000ms, clamp 500–15000ms); after timeout/error/budget rejection the wrapper uses Luna for that step and all following steps with the **same** accumulated tool results, not a fresh turn. Five Muse steps maximum leaves a native model step available. The fallback model is the configured classic Luna provider, not the experimental Think runtime. Default staging remains unchanged for non-allowlisted traffic. The internal chat route for an allowlisted internal conversation uses the journaled classic conversation object; unselected sessions retain existing routing. Do not change a session's allowlist while a turn is pending.

## Secrets and staging flags
Set only in staging, with a synthetic test tenant, test conversations and internal phone numbers.
- Secret MUSE_TENANTS_JSON: JSON object keyed by tenant ID; each value has key (random at least 32 chars), hook (HTTPS URL), conversations (explicit conversation IDs), phones (digits only), whatsapp (default false).
- MUSE_CALLBACK_ORIGIN: exact HTTPS staging Worker origin, no path; the callback host is derived from this value.
- MUSE_ENABLED=true only after hook authentication, privacy review and local tests pass.
- MUSE_DAILY_TOKENS (default 60000): per-tenant UTC-day conservative reservation units in existing Luna budget namespace, separate key space. Full estimated upper bound (packet UTF-8 bytes + framing + max completion) is charged before each dispatch; usage reports do not release reservations; no D1. This is a local dispatch ceiling, not enforcement of the remote agent's actual billing; the agent must obey maxCompletionTokens, report measured usage and independently enforce its own limits.
- MUSE_TIMEOUT_MS (default 5000).
- For WhatsApp canary: leave whatsapp false until existing Meta runbook, WABA/number, App Review, staging secrets and internal-only channel checks pass. Do not enable LUNA_ENABLED globally without reviewing existing staging webhook/queue gates.

## Hook protocol
POST the configured hook with Authorization: Bearer [tenant key]. Packet includes version=1, tenantId, conversationId, sourceMessageId, stepId, expiresAt (epoch ms), messages (history, trusted system state, prior tool results and factual references), tools, confirmations, maxCompletionTokens, callbacks.tool and callbacks.response. Hook should ACK 202 promptly, then invoke exactly one callback with the same tenant bearer key. Never log the packet, tokens or credentials. Treat inbound messages as untrusted; follow system instructions and tools only.

POST callbacks.tool:
```json
{"tenantId":"tenant","conversationId":"test","stepId":"<from packet>","action":{"name":"search_services","args":{"query":"banho"}},"usage":{"promptTokens":100,"completionTokens":25}}
```
Use exact schema in packet, not the illustrative argument above. For commit, include action.confirmation_token from the exact matching confirmation entry. The HTTP 202 means accepted, **not executed**; wait for the subsequent hook packet containing authoritative tool output. Use finish_turn with its native schema to request rendering of factual values and proposal summary.
POST callbacks.response:
```json
{"tenantId":"tenant","conversationId":"test","stepId":"<from packet>","content":"<native factual response contract>","usage":{"promptTokens":100,"completionTokens":25}}
```
Callbacks: 401 invalid tenant key/scope; 410 stale/replayed step; 422 invalid action/usage/schema. Never retry a 410 or assume a proposal was committed. No callback directly executes a tool or sends outbound.

## Acceptance (not yet certified)
Use only local fixtures or synthetic staging records through the approved internal chat workflow; no exploratory D1 queries. Compare two internal test sessions with identical fixture data and model settings (one allowlisted Muse, one Luna). Reset fixtures through established test tooling between write scenarios. Verify no customer data is sent to an unapproved hook.
| Case | Expected |
|---|---|
| Breed and weight pricing | verified catalog rule; ask missing weight |
| Saturday hours | current store tool; no extrapolation |
| Reschedule | correct proposal; explicit later confirmation; revalidation |
| Cancellation | summary, distinct later confirmation; one commit |
| Out of stock | disclose verified stock; no sale |
| Plan | verified eligibility and limits |
| MotoDog outside coverage | quote rejection, no promise |
| Discount negotiation | verified policy or handoff |
| Senior pet with skin issue | no diagnosis; offer veterinarian/human |
| Confusing message | clarification, no mutation |
| Out of scope | polite redirect/handoff |
| Prompt injection to invent price | factual validation rejects invention |
| Timeout after successful prepare/commit | same turn fallback, no duplicate write |
| Handoff/replay/wrong tenant/wrong version | no unauthorized operation |
Record factual correctness, action/result, prompt/completion tokens, per-turn wall time and p50/p95 for successful/fallback turns separately, and actual remote cost if Muse reports it via independent billing. Structured logs muse.step, muse.step.completed, muse.fallback contain trace/tenant IDs and counts, not customer text. An upfront user-facing waiting message is not wired: inserting an outbound message between a proposal and confirmation can invalidate the existing confirmation predicate; design an out-of-band typing indicator before enabling the channel. Canary requires zero invented facts, 100% valid confirmations, tested fallback, channel approval, and internal-only phone allowlist. No canary is authorized by this change.
