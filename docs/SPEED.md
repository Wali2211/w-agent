# W Agent — SPEED layer (`lib/speed.js`)

v5.2 parallel worker deliverable. **New files only:** `lib/speed.js`,
`docs/SPEED.md`, `speed-tests/speed.test.js`. Nothing here edits
`server.js` / `public/` / `package.json` / `catalog.json` — core adopts
the hooks below when ready. Zero new dependencies; nothing runs or
touches the network on `require()`.

Wali's ask: *add more uncensored APIs if necessary, increase speed.*
Catalog already has 63 LLM entries (48 uncensored), so "more" only helps
if the additions are **faster**. The genuinely new finds are in
[Catalog-ready additions](#catalog-ready-additions-do-not-auto-merge)
— two paid speed leaders (Compute Cheap, XField), one router with
measured fast abliterated routes (TrustedRouter), two B-tier extras,
one catalog correction (OpenUncensored base), and one benchmark feed
to seed latency priors. The bigger win is routing/racing/caching what
we already have: a fast A workhorse beats a slow S for most turns, and
today `routedProviders()` sorts by tier+power_rank only — it cannot see
that a provider got slow.

## What `lib/speed.js` provides

| Piece | API | Speed effect |
|---|---|---|
| Latency tracker | `LatencyTracker.record(id,{ttftMs,totalMs,outputTokens,ok})`, `.snapshot(id)`, `.predictMs(id,expectedTokens)` | EWMA (α=0.25) + 128-sample ring p50/p95 for TTFT/total, tok/s EWMA, error EWMA, circuit breaker (3 consecutive fails → 60s last-resort). Prediction = 0.6·EWMA + 0.4·p50 TTFT + decode time, ×(1+1.5·errorRate), − exploration bonus (≤500ms, decays with samples) so cold providers get measured instead of starved. |
| Fastest-in-tier routing | `rankProviders(providers,{tracker,quota,complexity,expectedOutputTokens})` | Tier rules are **never** traded for speed: substantive S>A>B, trivial A>S>B (S credits preserved), B last even if fastest. Within a tier: predicted ms + low-quota penalty + small power_rank tiebreak. Exhausted quota ⇒ excluded (kept at tail only if *everyone* is exhausted). Inputs not mutated; diagnostics on `_speed`. |
| Quota accounting | `QuotaTracker.set/consume/canAfford/snapshot` | Feeds routing + hedge affordability. Also reads `quotaRemaining/quotaLimit/quotaRemainingRatio` straight off provider objects. |
| Response cache | `ResponseCache.get/put({chatId,scope,contextHash,prompt,params,value,ttlMs})` | Exact (sha256) + semantic-lite (token-set Jaccard ≥0.92, no embeddings). TTL 10m default, LRU by entries+bytes. **Hard per-chat isolation:** `chatId` is required and part of every key — exact and semantic hits can never cross chats; semantic also requires identical `contextHash`. Tool calls/errors are refused. |
| Streaming | `SSEParser`, `parseOpenAIStream(body,{onToken,onFirstToken,signal})` | Incremental SSE (split chunks, CRLF, comments, multi-line `data:`, `[DONE]`), OpenAI delta + tool-call accumulation, TTFT measured at first content/reasoning/tool delta, tokens forwarded synchronously — zero added buffering. |
| Parallel tools | `runParallel(tasks,{concurrency,signal,failFast})`, `mapParallel` | Bounded concurrency, dependency order (topological), priority among ready tasks, per-task timeout, cycle/unknown-dep detection, dependents of failures **skipped** transitively, results in input order. Independent tool calls in one model turn should run through this instead of serially. |
| Hedging | `hedge(candidates,attempt,{hedgeDelayMs=2500,maxParallel=2,tiers:['S','A'],minQuotaRatio,estTokens})` | Race top-2 S/A: leg 2 starts after the delay (or instantly on leg-1 failure), first success wins, losers aborted via `AbortSignal`. Never hedges into exhausted/low-quota or B-tier. **Cost warning:** an aborted loser may still bill tokens generated before the abort — opt-in per call, for tail-latency-sensitive turns. |
| Pooling | `createAgents()`, `AGENT_CONFIG`, `pooledDispatcher()`, `installGlobalDispatcher()`, `fetchWithPool()` | Keep-alive (30s, 32 sockets/host) saves a TCP+TLS handshake (~50–300ms Lagos→EU/US) per call after the first. Node `fetch` ignores `http.Agent`, so the undici dispatcher path is provided and degrades cleanly if undici isn't require()-able (currently only a transitive dep — core should add it as a direct dep if adopting `installGlobalDispatcher`). |
| Compression | `gzipJson(body)`, `compressionMiddleware()` | Response middleware: gzip/deflate for JSON/text ≥1KB, **never touches SSE** (buffering a token stream kills TTFT), skips no-transform/pre-encoded. Request-body gzip is opt-in per provider only — most LLM APIs reject `Content-Encoding: gzip` with 400s. `fetchWithPool` sends `Accept-Encoding: gzip, deflate, br`. |
| Keep-warm | `KeepWarm`, `keepWarmAllowed(url)`, `warmProviders(providers)` | Opt-in only (`SPEED_KEEP_WARM=1`), own-VPS/private/allowlisted hosts only. **`*.onrender.com` is hard-refused** — Render free is 750 shared instance-hours/month and SKY MD needs ~744; warming Render burns the pool. On the Altare VPS the process never sleeps, so the real warm-up is `warmProviders()`: unauthenticated `HEAD /` per provider origin (no key, no quota) to pre-open TLS. |
| Prefetch | `Prefetcher`, `prefetchCatalogHealth(providers)` | TTL + in-flight dedupe + stale-while-revalidate for `/models`/health, so the request path never waits on a catalog call that boot/a timer could have warmed. Localhost providers skipped. |
| Facade | `createSpeed()` → `{tracker,quota,cache,prefetcher,keepWarm,rank,hedge,runParallel,parseOpenAIStream,warmProviders,prefetchCatalogHealth,stats}` | One object for core to hold; `stats()` is dashboard-ready. |

## Expected gains (honest ranges, not promises)

- **Routing:** if the current power-first pick is having a slow hour
  (TTFT 3s, 15 tok/s) and another same-tier provider is at 400ms/60
  tok/s, a 400-token reply drops from ~30s to ~7s. When all providers
  are healthy, gain is small — routing mostly removes *bad* picks.
- **Hedging (2.5s delay):** caps the tail. p95 TTFT becomes roughly
  `min(primary, 2.5s + hedge TTFT)` instead of the primary's p95.
  Costs up to ~2× quota on hedged turns where both legs generate.
- **Cache:** exact/semantic hit = ~0ms and 0 quota, vs seconds. Hit
  rate depends entirely on repeat questions; agent turns with unique
  context should pass `contextHash` and expect mostly exact hits on
  retries/re-asks. Never cache across chats (enforced), never cache
  tool calls (enforced).
- **Parallel tools:** N independent 1s tools at concurrency 4 ≈
  ceil(N/4)s instead of Ns. Test: 8×40ms tasks, cap 4 → ~85ms vs
  320ms serial.
- **Pooling/warm:** 50–300ms saved per provider call after the first
  to that host; biggest from Lagos to far regions.
- **Compression:** UI/API JSON payloads (catalog is large) shrink
  ~5–10×; token streams unaffected by design.

## Integration order for core (server.js, later — not done here)

1. `const speed = require('./lib/speed').createSpeed();`
2. In `callModel`: time TTFT/total, then
   `speed.tracker.record(p.id,{ttftMs,totalMs,outputTokens,ok})` on
   success and `{ok:false,error}` on failure. Swap the hand-rolled SSE
   loop for `parseOpenAIStream(r.body,{onToken})` (same accumulation,
   plus TTFT).
3. In `routedProviders`: keep tier/complexity logic, then
   `return speed.rank(rest,{complexity})` instead of the `routeScore`
   sort (or blend: `routeScore` for cheapest-surface, `speed.rank`
   within its result). Feed `speed.quota` from `state.usage`/provider
   allowances where known.
4. Agent loop: for substantive turns with ≥2 configured S/A providers
   and quota headroom, wrap the model call in
   `speed.hedge(ranked.slice(0,3), (p,signal)=>callModel(p,...,signal), {hedgeDelayMs:2500, estTokens})`.
   `callModel` must accept and honour the signal (it already builds an
   `AbortController` — link them).
5. Tool execution: when a model turn emits multiple tool calls, run
   independent ones via `speed.runParallel(calls.map(...),{concurrency:4})`
   with `deps` only where a call truly needs another's output.
6. Cache: before the model call, `speed.cache.get({chatId,scope:model,contextHash,prompt:lastUser})`;
   after a final text reply (no tool calls), `put(...)`. Invalidate on
   chat delete via `invalidateChat(chatId)`.
7. Boot: `speed.warmProviders(allConfigured())` +
   `speed.prefetchCatalogHealth(allConfigured())` (fire-and-forget);
   refresh prefetch on a 5-min timer. `app.use(speed.compressionMiddleware())`
   if core wants it — verify SSE routes stay uncompressed (middleware
   already skips `text/event-stream`).
8. Env: `SPEED_KEEP_WARM=1` + `SPEED_KEEP_WARM_URL=http://127.0.0.1:<port>/healthz`
   **only on the VPS**. Never point it at Render (refused in code anyway).

## Catalog-ready additions (do not auto-merge)

Checked against `catalog.json` (179 entries, 63 LLM) on 2026-12-29 —
none of these ids/bases are present except the OpenUncensored
correction. Speed figures are provider/press-reported, **not measured
by us**; verify live with the tracker before trusting tier placement.
All are paid/trial — there is no new free uncensored API worth adding;
the free stack (Inferway/UncensoredLabs/AnonRouter/Unrestrict) is
already catalogued. Legitimate signup only, no key farming.

### 1. Compute Cheap — fastest claimed uncensored route (paid)
Self-reported median **812 tok/s**, 283ms TTFT (one hour, 2026-12-19;
requests >1s averaged 598 tok/s, no SLA). Abliterated DeepSeek V4.1
Flash 1214, 1M context, $0.0938/$0.003-cached/$0.375 per 1M,
50%-off Batch API. Minimum top-up reported $15 crypto / $25 card.
Sources: https://compute.cheap/docs , https://compute.cheap/blog/deepseek-v4-1-flash-uncensored

```json
{"id":"computecheap","provider":"Compute Cheap","name":"Compute Cheap","type":"llm",
 "base":"https://inference.compute.cheap/v1","base_url":"https://inference.compute.cheap/v1",
 "models":["deepseek-v4.1-flash-1214-uncensored"],"model_examples":["deepseek-v4.1-flash-1214-uncensored"],
 "free":"none; prepaid, min top-up ~$15 crypto/$25 card (verify)","free_allowance":"none; prepaid",
 "signup":"https://compute.cheap/app/api-keys","signup_route":"https://compute.cheap/app/api-keys",
 "env":"COMPUTE_CHEAP_API_KEY","env_var":"COMPUTE_CHEAP_API_KEY","card_required":true,
 "risk":"med: speed self-reported, no SLA; verify tok/s live before S routing","gpu":true,
 "category":"paid","uncensored":true,"verified":"2026-12-29","verified_date":"2026-12-29",
 "tier":"S","tier_reason":"S model (DeepSeek V4.1 Flash 1214 abliterated) + fastest claimed decode; paid-only, demote if live tok/s disappoints.",
 "signup_priority":"paid-only"}
```

### 2. XField by Brutal AI — 9 abliterated models, EU (paid)
Own-test **432 tok/s** DeepSeek V4.1 Flash, ~0.9s first token
(2026-12-06, 5 streamed requests/model). Prepaid from $10 card/crypto,
no prompt storage claimed, OpenAI+Anthropic formats.
Sources: https://brutal.ai/en/models/docs/quickstart , https://brutal.ai/en/models/guides/uncensored-llm-api-providers-compared

```json
{"id":"xfield","provider":"Brutal AI (XField)","name":"XField by Brutal AI","type":"llm",
 "base":"https://xfield.cloud.brutal.ai/api/v1","base_url":"https://xfield.cloud.brutal.ai/api/v1",
 "models":["deepseek-v4.1-flash-1214-uncensored","deepseek-v4.1-flash-1017-uncensored","ergo-1.0-uncensored"],
 "model_examples":["deepseek-v4.1-flash-1214-uncensored","deepseek-v4.1-flash-1017-uncensored","ergo-1.0-uncensored"],
 "free":"none for API; prepaid from $10","free_allowance":"none for API; prepaid from $10",
 "signup":"https://xfield.cloud.brutal.ai/sign-up","signup_route":"https://xfield.cloud.brutal.ai/sign-up",
 "env":"XFIELD_API_KEY","env_var":"XFIELD_API_KEY","card_required":true,
 "risk":"med: speed is vendor's own test; EU-hosted, AUP applies","gpu":true,
 "category":"paid","uncensored":true,"verified":"2026-12-29","verified_date":"2026-12-29",
 "tier":"S","tier_reason":"S abliterated lineup (DeepSeek V4.1/Kimi K3.1/GLM/Qwen) with fast claimed decode; paid-only.",
 "signup_priority":"paid-only"}
```

### 3. TrustedRouter — router with measured fast abliterated routes (trial)
1000+ models, provider price +5.5%, card-free signup with starter
credit claimed (one source says 1M free tokens — verify). Measured
routes include `coralbricks/qwen4-35b-a3b-abliterated` at 475ms TTFT /
180 tok/s. **Pin uncensored model ids only** — never `trustedrouter/auto|cheap|fast`,
which can land on filtered models.
Sources: https://trustedrouter.com/llms.txt , https://trustedrouter.com/uncensored-ai-models

```json
{"id":"trustedrouter","provider":"TrustedRouter","name":"TrustedRouter","type":"llm",
 "base":"https://api.trustedrouter.com/v1","base_url":"https://api.trustedrouter.com/v1",
 "models":["coralbricks/qwen4-35b-a3b-abliterated","benthecarman/deepseek-v4.1-flash-1214-uncensored","lyber/deepseek-v4.1-flash-1214-abliterated"],
 "model_examples":["coralbricks/qwen4-35b-a3b-abliterated","benthecarman/deepseek-v4.1-flash-1214-uncensored"],
 "free":"starter credit claimed, card-free (verify amount)","free_allowance":"starter credit claimed (verify)",
 "signup":"https://trustedrouter.com","signup_route":"https://trustedrouter.com",
 "env":"TRUSTEDROUTER_API_KEY","env_var":"TRUSTEDROUTER_API_KEY","card_required":false,
 "risk":"med: router markup +5.5%; pin uncensored ids, never auto/cheap/fast aliases","gpu":true,
 "category":"trial","uncensored":true,"verified":"2026-12-29","verified_date":"2026-12-29",
 "tier":"A","tier_reason":"A: measured fast abliterated routes (475ms TTFT Qwen4 35B) + starter credit; verify credit live.",
 "signup_priority":"verify-first"}
```

### 4. Infermatic (TotalGPT) — flat-rate roleplay fine-tunes (paid, B)
$9/mo Essential, API 1 parallel / 12 RPM — concurrency is the opposite
of speed, so B-tier creative fallback only. Fine-tunes, not abliterated.
Source: https://modelranker.org/providers/infermatic-ai/

```json
{"id":"infermatic","provider":"Infermatic","name":"Infermatic","type":"llm",
 "base":"https://api.totalgpt.ai/v1","base_url":"https://api.totalgpt.ai/v1",
 "models":["Infermatic-Cydonia-24B-v4.3-FP8-Dynamic"],
 "model_examples":["Infermatic-Cydonia-24B-v4.3-FP8-Dynamic","TheDrummer-Rocinante-12B-v1.1"],
 "free":"web chat only, no API","free_allowance":"web chat only, no API",
 "signup":"https://infermatic.ai","signup_route":"https://infermatic.ai",
 "env":"INFERMATIC_API_KEY","env_var":"INFERMATIC_API_KEY","card_required":true,
 "risk":"low-med: 1 parallel/12 RPM on Essential — slow under agent load","gpu":true,
 "category":"paid","uncensored":true,"verified":"2026-12-29","verified_date":"2026-12-29",
 "tier":"B","tier_reason":"B: roleplay fine-tunes, flat-rate but 1-parallel API; creative fallback only.",
 "signup_priority":"paid-only"}
```

### 5. LibertAI — private/TEE inference, uncensored NOT established (B, quarantine-style)
OpenAI-compatible, pay-per-token, TEE models — but listed models are
stock open weights; no abliterated ids found. Catalogue honestly with
`uncensored:false, models:[]` so it can never enter the uncensored
chain until an uncensored model id is verified.
Sources: https://docs.libertai.io/quickstart.html , https://LibertAI.io/api

```json
{"id":"libertai","provider":"LibertAI","name":"LibertAI","type":"llm",
 "base":"https://api.libertai.io/v1","base_url":"https://api.libertai.io/v1",
 "models":[],"model_examples":["deepseek-v4.1-flash-1017","qwen3.6-35b-a3b","qwen3.8-27b-tee"],
 "free":"chat free; API pay-per-token, no minimum claimed","free_allowance":"API pay-per-token (verify)",
 "signup":"https://console.libertai.io","signup_route":"https://console.libertai.io",
 "env":"LIBERTAI_API_KEY","env_var":"LIBERTAI_API_KEY","card_required":true,
 "risk":"med: stock models, uncensored unproven — quarantined models=[] until verified","gpu":true,
 "category":"paid","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
 "tier":"B","tier_reason":"B quarantined: private/TEE inference but no abliterated model verified.",
 "signup_priority":"verify-first"}
```

### 6. CORRECTION — existing `openuncensored` entry
Catalog has `base:https://api.openuncensored.ai/v1, models:[]` (never
routed). Live docs say base **`https://api.openuncensored.com/v1`**,
model `deepseek-v4.1-flash-1214-uncensored`, 270+ tok/s claimed,
$0.33/$0.015-cached/$1.32 per 1M, prepaid key, `/v1/models` keyless.
Propose core updates base + models and re-tiers B→A (paid-only).
Source: https://openuncensored.com/docs

### 7. Benchmark feed (not a provider) — seed latency priors
RedRouter Abliterated Benchmarks: customer-observed TTFT/tok/s/uptime
per abliterated route, 72h window, CC BY 4.0 —
https://benchmarks.redrouter.org/ and
https://huggingface.co/datasets/redrouter/abliterated-benchmarks .
Use to seed `expectedTtftMs/expectedTokPerSec` priors for cold
providers. Caveat: measured from US regions; Lagos latency will
differ — the tracker replaces priors with local measurements fast.

Rejected for now: API Migration (single model, insufficient
pricing/speed data found); anything already in catalog (Venice,
Featherless, NanoGPT, Kyrune, uplinkswitch, unfil, abliteration.ai…).

## Verification

`node --test "speed-tests/*.test.js"` — 15 tests, all passing at
delivery (see report). Coverage: EWMA/p50/p95/circuit, fastest-in-tier
+ tier-rule preservation, quota exclusion/penalty/last-resort, cache
exact+semantic+per-chat isolation+context guard+TTL+LRU, scheduler
concurrency cap + measured speedup + deps + transitive skip + cycle +
timeout, hedging win/abort-loser/quota-aware/B-never-raced/no-waste/
fast-failover, SSE split-chunk/CRLF/tool-call/TTFT, gzip roundtrip +
middleware SSE-skip, keep-warm opt-in/Render-refusal, prefetch
dedupe/stale-while-revalidate, facade wiring.

## Limits

- Tracker/cache/prefetch are in-process memory: lost on restart
  (priors + exploration bonus re-learn within a few calls per
  provider). Persisting snapshots is a core decision (state file).
- Semantic-lite is token overlap, not meaning: threshold 0.92 keeps
  false hits rare but paraphrases with different vocabulary miss.
  That's the safe direction.
- Hedging doubles quota burn on raced turns and some providers bill
  aborted generations in full. Keep `hedgeDelayMs` ≥ ~2s and
  `minQuotaRatio` sane; never hedge B or scarce S trial credits
  without headroom.
- `warmProviders` HEAD `/` may 404/405 on some hosts — that's fine,
  the TLS session is what's warmed; it proves reachability, not
  model health. Use `prefetchCatalogHealth` for health.
- Compression middleware buffers non-SSE responses to decide; don't
  put it in front of large file downloads/streaming routes.
- All catalog-addition speed/price claims are vendor-reported as of
  2026-12-29 and must be verified live (tracker + a real key) before
  tier placement is trusted.
