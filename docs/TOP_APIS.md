# W Agent — TOP APIs only (S/A ranking, B demoted)

Catalog `catalog.json` v4.3.0, ranked 2026-12-29. Wali's rule: **top APIs only, not basic/rest.**
Every one of the 166 entries now carries additive fields `tier`, `power_rank`
(within its type, 1 = best), `tier_reason`, and `signup_priority`. Existing fields
(including the old `priority`) and the providers array order are unchanged, so the
current server keeps working; core adopts the ranking by sorting on the new fields
(see Routing). Counts: **S=12, A=54, B=100** of 166.
Signup queue (`now`/`verify-first`/`claim-when-ready`, S/A only): 50 entries,
fewer real signups because several share one account/pool (noted below).

## Tier definitions

| Tier | Meaning | Routing role |
|---|---|---|
| **S** (12, LLM only) | Frontier abliterated: Kimi K3.1 Pro / DeepSeek V4.1 / GLM-5.3 uncensored surfaces | Hardest prompts; reserve scarce trial credits |
| **A** (54) | Strong uncensored 27–35B LLM + top voice/image/video/search/browser/embeddings/infra | Daily workhorses and first fallback |
| **B** (100) | Basic fallback demoted: small/one-time, playground-only, paid-unknown, unverified claims, and filtered/quarantined LLM **regardless of model size** | Only when S/A are exhausted or down; never signup priority |

Ranking within each type is by **model power first, then allowance, then reliability**
(card gates, expiry traps, privacy screening, unverified bases all demote).
`signup_priority` values: `now`, `verify-first`, `claim-when-ready` are the only
signup queue. `paid-only`, `playground-only`, `selfhost`, `blocked`, and `fallback`
are explicitly **not** signup-now, even when the entry is A-tier on power.

## Signup priority — S/A only, in order

Do these in phase order. Nothing B-tier is on this list.


### Phase 0 — start slow clocks first (approval latency, not power)

eu.org approval takes weeks–months, so it goes first despite being infra. is-a.dev is a GitHub PR, hours–days.

| # | Tier | ID | Why (tier_reason) | Signup |
|---|---|---|---|---|
| 1 | A | `euorg` | A top domain: free yourname.eu.org; manual approval weeks-months, needs Cloudflare free DNS first — apply early. | now |
| 2 | A | `isadev` | A top domain: free yourname.is-a.dev via GitHub PR, review hours-days, one per user. | now |

### Phase 1 — LLM core: workhorse first, then verify the huge S claims

Inferway is the daily workhorse (1.5M tok/day renewing). OneAI/Malibu claim S-tier allowances that would dwarf everything — verify live before trusting. NearAI/Unrestrict/UncensoredLabs/AnonRouter stack more uncensored capacity.

| # | Tier | ID | Why (tier_reason) | Signup |
|---|---|---|---|---|
| 1 | A | `inferway` | A workhorse: Qwen4 35B + Qwen3.8 27B uncensored, 1.5M tok/day free renewing — best allowance x reliability in catalog. | now |
| 2 | S | `oneaiapikey` | S frontier abliterated: GLM-5.3 (fp8) + DeepSeek V4.1 free ids, huge claimed allowance (1000 req + 30M tok/day); base unverified, verify before trusting. | verify-first |
| 3 | S | `malibu` | S frontier abliterated: GLM-5.3 Flash uncensored, 1M tok/day claimed; volatile/base unverified, verify first. | verify-first |
| 4 | S | `nearai` | S frontier abliterated: DeepSeek V4.1 + Kimi K3.1 Pro + Qwen 27B, TEE, start-free claimed; allowance unstated so verify quota first. | verify-first |
| 5 | A | `unrestrict` | A strong uncensored: Qwen4 35B abliterated + DeepSeek 1214, $0/20 RPM claimed; DeepSeek variant not confirmed V4.1 in catalog (promote to S if verified), save 16-digit account num… | verify-first |
| 6 | A | `uncensoredlabs` | A strong uncensored: Qwen4 35B abliterated free 10 RPM, limited-time; claim while it lasts. | now |
| 7 | A | `anonrouter` | A strong uncensored: Qwen4 35B uncensored free router; capacity unpublished, enable Privacy>Free models. | now |

### Phase 2 — agent senses: search, browser, voice, image, embeddings

Shared pools — one signup covers several catalog entries, do not double-count: Firecrawl browser+search, Deepgram STT+TTS ($200 pool), ElevenLabs TTS+STT, Cloudflare image+embeddings (+LLM/STT Neurons), Jina embeddings+search (10M tokens). Pollinations image is keyless — no signup, just wire it.

| # | Tier | ID | Why (tier_reason) | Signup |
|---|---|---|---|---|
| 1 | A | `exa-search` | A top search: $10/mo credit resets (~2,500 Lite) + $10 onboarding, no payment method — best renewing allowance. | now |
| 2 | A | `tavily-search` | A top search: 1,000 credits/mo renewing, 100 RPM dev key, agent-native extract/crawl. | now |
| 3 | A | `firecrawl-browser` | A top browser/scrape: 1,000 credits/mo renewing, scrape/crawl/map, low risk. | now |
| 4 | A | `deepgram-stt` | A top STT: Nova-3, $200 one-time no-expiry pool (~775h) shared with TTS. | now |
| 5 | A | `elevenlabs-tts` | A top voice: Eleven v3 quality leader, 10k chars/mo free API; non-commercial free, shared pool with STT. | now |
| 6 | A | `cartesia-tts` | A top voice: Sonic 3.6 low-latency, 20k credits/mo renewing; non-commercial free, shared pool with Ink STT. | now |
| 7 | A | `cloudflare-image` | A top image API: FLUX schnell/klein-4b, ~95-170 images/day free renewing; FILTERED, needs account id + token, shared Neurons pool. | now |
| 8 | A | `pollinations-image` | A top image: FLUX/Sana keyless uncensored 1/45s/IP up to 768px watermarked; CGNAT sharing in Nigeria. | now |
| 9 | A | `voyage-embed` | A top embeddings: Voyage-4 + rerank-3, 200M free tokens/model one-time; 3 RPM/10K TPM until card added. | now |
| 10 | A | `jina-embed` | A top embeddings: jina-embeddings-v5 + reranker-v3.5, shares 10M free Jina tokens; non-commercial free. | now |

### Phase 3 — S-tier reserve credits (small/one-time; abliterator LAST)

These are frontier-model credits to reserve for hard prompts, not daily burn. Abliterator's $2 expires in 24h — claim it only on a day Wali will actually burn it. AbliteratedLLM is network-qualified (no VPN/datacenter).

| # | Tier | ID | Why (tier_reason) | Signup |
|---|---|---|---|---|
| 1 | S | `bf16` | S frontier abliterated: all three (DeepSeek V4.1 + Kimi K3.1 Pro + GLM-5.3); only $0.20/30d, reserve for hardest prompts. | now |
| 2 | S | `ablitmodels` | S frontier abliterated: GLM-5.3 Flash + DeepSeek V4.1; trial amount unstated, verify at signup. | verify-first |
| 3 | S | `oathbreaker` | S frontier abliterated: DeepSeek V4.1 + GLM-5.3 Flash + Qwen4 35B; $0.10 starter is tiny, reserve. | now |
| 4 | S | `unlid` | S frontier abliterated: DeepSeek V4.1 Flash free, but 15 req/day, 16K ctx/1K out — trickle reserve only. | now |
| 5 | A | `aimlapi` | A strong uncensored: Muse-Glimmer 30B uncensored, free models claimed in directory; verify live free quota. | verify-first |
| 6 | S | `abliteratedllm` | S frontier abliterated: Kimi K3.1 Pro + GLM-5.3 Flash; $0.50 trial, network-qualified (no VPN/datacenter). | now |
| 7 | S | `abliterator` | S frontier abliterated: Kimi K3.1 Pro + DeepSeek V4.1; $2 credit expires in 24h — claim only when ready to burn it. | claim-when-ready |

### Phase 4 — remaining A-tier renewing/one-time pools

Steel's $30 has ~90-day validity reported — claim when browser work is queued. Runware needs a business email (Gmail may fail) and its $2 pool is shared image+video. AI Horde image is anonymous — no signup. Pick ONE primary DB (Neon > Turso > Upstash for cache) instead of wiring all three as primary.

| # | Tier | ID | Why (tier_reason) | Signup |
|---|---|---|---|---|
| 1 | A | `zenrows-browser` | A top browser/scrape: 5,000 credits/mo renewing free; rendered/premium pages cost more. | now |
| 2 | A | `scrapfly-browser` | A top browser/scrape: 1,000 credits/mo renewing; hard quota stop. | now |
| 3 | A | `scrapedo-browser` | A top browser/scrape: 1,000 successful credits/mo, 5 concurrent; rendering/residential extra. | now |
| 4 | A | `browserless` | A top browser: 1,000 units/mo (~8h), 2 concurrent renewing. | now |
| 5 | A | `steel-browser` | A top browser: $30 one-time (~300 browser-hours), 10 concurrent; 90-day validity reported — claim when ready, OSS self-host option. | now |
| 6 | A | `serper-search` | A top search: 2,500 free Google queries one-time; burn after renewing pools. | now |
| 7 | A | `assemblyai-stt` | A top STT: Universal-2, $50 one-time (up to 185h prerecorded). | now |
| 8 | A | `speechmatics-stt` | A top STT: Melia-1, $100 one-time credit. | now |
| 9 | A | `groq-whisper-stt` | A top STT: Whisper large-v3-turbo free renewing 2h/day; batch only, caps cut Dec 2026. | now |
| 10 | A | `rime-tts` | A top voice: Mist v3, $50 usage/mo free claimed; verify API access on free plan. | verify-first |
| 11 | A | `inworld-tts` | A top voice: TTS-2, 70 min included on $0 plan, commercial licence listed; verify renewal. | verify-first |
| 12 | A | `aihorde-image` | A uncensored image: Z-Image-Turbo anonymous volunteer queue; slow (25min+ waits), prompts visible to volunteers. | now |
| 13 | A | `runware-image` | A top image API: FLUX.1 schnell/Qwen-Image, $2 one-time; business-email gate may reject Gmail, verify. | verify-first |
| 14 | A | `gemini-embed` | A top embeddings: gemini-embedding-2 free tier; per-project limits, free-tier data-use terms. | now |
| 15 | A | `neon-db` | A top DB: Postgres 1GB/project, 100 CU-h/project/mo, never paused, scale-to-zero. | now |
| 16 | A | `turso-db` | A top DB: 5GB, 100 DBs, 500M rows read/mo. | now |
| 17 | A | `upstash-db` | A top DB/cache: 250MB, 500K commands/mo; deleted ~30d unused, keep alive by real use only. | now |
| 18 | A | `clawcloud` | A top hosting: $5/mo gift credit (GitHub >180d), up to 4vCPU/8GB within credit, no card; set custom domain at creation. | now |

## S/A on power, but NOT signup-now


### Paid-only S/A — only if Wali chooses to pay

Cheapest paid S surface is NanoGPT (crypto from $0.10, GLM-5.3 Flash uncensored); Venice is the reliable paid S. Featherless ($50/mo) and Arli ($15/mo) are A-power but poor value next to free A. OutRun is unverified — verify before any payment.

| Tier | ID | Why |
|---|---|---|
| A | `venice-image` (image) | A top image (paid): SD3.5/FLUX-dev uncensored; API paid credits, free chat 15/day only. |
| S | `venice` (llm) | S frontier abliterated (paid): DeepSeek V4.1 + GLM-5.3 Flash uncensored, reliable; API paid credits only. |
| S | `nanogpt` (llm) | S frontier abliterated (paid): GLM-5.3 Flash uncensored, crypto from $0.10 — cheapest paid S surface if Wali pays. |
| S | `outrun` (llm) | S frontier claim (paid): GLM-5.3 Flash uncensored $0.10/1M claimed; high-risk/unverified, verify before any payment. |
| A | `featherless` (llm) | A strong uncensored (paid): Qwen3.8 27B abliterated + 1583 refusal-free models; from $50/mo, expensive. |
| A | `vynaris` (llm) | A strong uncensored (paid): Qwen3.6 35B uncensored; paid plans only. |
| A | `arli` (llm) | A strong derestricted (paid): GLM-4.6 derestricted, unlimited claimed from $15/mo; older model than S/A-free. |
| A | `venice-video` (video) | A top video (paid): uncensored positioning; API paid credits only. |

### Playground-only A video — manual/web use, no free API to wire

Veo/Seedance/Krea/Kling free surfaces are web playgrounds. The agent-routable video API in A is Runware (Phase 4); do not build core routing on playgrounds.

| Tier | ID | Why |
|---|---|---|
| A | `google-flow` (video) | A top video surface: Veo 3.1 Lite/Fast, 50 credits/day web; playground only, NO free API, filtered. |
| A | `dreamina-video` (video) | A top video surface: Seedance ~120 daily credits web reported; playground only, watermarked, no free API. |
| A | `krea-video` (video) | A top video surface: 100 compute units/day web, no watermark; playground only, API paid. |
| A | `kling-video` (video) | A top video surface: Kling basic login credits web, watermarked; playground only, API trial from $9. |

### Self-host A — no signup, needs Wali hardware/VPS

Kokoro TTS and faster-whisper STT are the unlimited reliability floor once a VPS/GPU exists; SearXNG is unlimited search on own infra.

| Tier | ID | Why |
|---|---|---|
| A | `searxng-search` (search) | A self-host search: unlimited metasearch on own VPS; reliability depends on Wali infra/engines. |
| A | `whisper-selfhost-stt` (voice_stt) | A self-host STT: faster-whisper large-v3-turbo unlimited on own hardware; CPU viable. |
| A | `kokoro-tts` (voice_tts) | A self-host voice: Kokoro-82M unlimited on own CPU, OpenAI-compatible; small model, reliability fallback workhorse. |

### Blocked A — do not attempt until blocker clears

Altare needs Wali's mobile-device link and its single slot is contested with SKY MD.

| Tier | ID | Why |
|---|---|---|
| A | `altare` (hosting) | A top hosting but BLOCKED: Always Free 4GB/1.25 cores/15GB; mobile-device link pending and one slot contested SKY MD vs W Agent. |

## Top 10 per type

`power_rank` order. Types with fewer than 10 entries show all of them.
B-tier rows inside a top-10 are there only because the type is small — they are
still fallback, not signup priority.


### llm (S=12 A=8 B=42)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | S | `nearai` | deepseek-v4.1-flash-abliterated, kimi-k3.1-pro-abliterated, qwen3.8-27b-abliterated | Start free claimed, TEE confidential GPU | trial | verify-first |
| 2 | S | `oneaiapikey` | glm-5.3-uncensored-fp8:free, glm-5.3-flash-uncensored-fp8:free, deepseek-v4.1-flash-uncen… | Free ids share 1000 req + 30M tok/day claimed, Google sign-in | free | verify-first |
| 3 | S | `malibu` | glm-5.3-flash-uncensored | 1M free tokens/day claimed, GitHub/wallet sign-in, no card/KYC | free | verify-first |
| 4 | S | `abliterator` | deepseek-v4.1-flash-abliterated, kimi-k3.1-pro-abliterated | $2 Google-signup credit, 24h only, one per person | trial | claim-when-ready |
| 5 | S | `abliteratedllm` | glm-5.3-flash-abliterated, kimi-k3.1-pro-abliterated | $0.50 trial, network-qualified, no VPN/datacenter, 1 per network/30d | trial | now |
| 6 | S | `bf16` | deepseek/deepseek-v4.1-flash-uncensored, moonshotai/kimi-k3.1-pro-uncensored, zai-org/glm… | $0.20 trial credit/30 days, email verify, no card | trial | now |
| 7 | S | `ablitmodels` | glm-5.3-flash-uncensored, deepseek-v4.1-flash-1017-abliterated | Free trial credit on new keys (amount unstated) | trial | verify-first |
| 8 | S | `oathbreaker` | oathbreaker-qwen4-35b-a3b, oathbreaker-deepseek-v4.1-flash-1214, oathbreaker-glm-5.3-flash | $0.10 starter credit on first key, no card | trial | now |
| 9 | S | `unlid` | deepseek-v4.1-flash-abliterated:free | 15 req/day, 16K ctx/1K out, 6 RPM | free | now |
| 10 | S | `venice` | venice-uncensored-1.2, deepseek-v4-1-flash-1017-uncensored, glm-5-3-flash-uncensored | Free chat 10/day; API paid credits | paid | paid-only |

### voice_tts (S=0 A=6 B=7)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `elevenlabs-tts` | eleven_v3, eleven_flash_v2_5 | 10,000 chars/mo free (20k Turbo-class), API on free, no card, no commercial use | free | now |
| 2 | A | `cartesia-tts` | sonic-3.6 | 20,000 credits/mo ~27min, no card, resets monthly | free | now |
| 3 | A | `deepgram-tts` | aura-2 | $200 one-time credit no expiry, no card, covers TTS+STT | trial | now |
| 4 | A | `rime-tts` | mist-v3 | $50 usage/mo free, no card | free | verify-first |
| 5 | A | `inworld-tts` | TTS-2, TTS-2 Flash | $0 On-Demand plan up to 70 min TTS included, commercial licence listed; then PAYG | free | verify-first |
| 6 | A | `kokoro-tts` | Kokoro-82M | Open-weight Apache, unlimited on own CPU/GPU (Kokoro-FastAPI OpenAI-compatible) | selfhost | selfhost |
| 7 | B | `murf-tts` | Falcon 2.1 | $10 free API credit / ~100K chars reported, no card | trial | fallback |
| 8 | B | `smallest-tts` | Lightning v3.1 | $10 free credits reported (offer status changed Dec 2026 - verify) | trial | fallback |
| 9 | B | `speechify-tts` | — | 500K chars/mo claimed in Dec 2026 roundup; verify API-on-free | free | fallback |
| 10 | B | `unreal-tts` | Unreal Speech voices | Free plan 250K characters (period unstated), attribution link when publishing reported | free | fallback |

### voice_stt (S=0 A=6 B=4)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `deepgram-stt` | nova-3 | $200 one-time credit no expiry (~775h Nova-3), no card | trial | now |
| 2 | A | `assemblyai-stt` | universal-2 | $50 one-time credit, up to 185h prerecorded / 333h streaming, no card | trial | now |
| 3 | A | `speechmatics-stt` | melia-1 | $100 one-time credit, no card | trial | now |
| 4 | A | `groq-whisper-stt` | whisper-large-v3-turbo, whisper-large-v3 | Free 10 RPM/100 RPD, 1,800 audio-sec/hour, 7,200/day (2h/day) per model, no card | free | now |
| 5 | A | `elevenlabs-stt` | scribe_v2 | 4.5h batch + 2.5h realtime/mo in free pool | free | now |
| 6 | A | `whisper-selfhost-stt` | whisper large-v3-turbo | Open-source MIT, unlimited on own hardware (faster-whisper/whisper.cpp) | selfhost | selfhost |
| 7 | B | `gladia-stt` | — | EUR50 one-time wallet (~80h prerecorded), renewable 10h/mo ended Jul 2026 | trial | fallback |
| 8 | B | `cartesia-ink-stt` | Ink Whisper | Shares Cartesia free 20,000 credits/mo with Sonic TTS (~11h batch reported), non-commercial | free | fallback |
| 9 | B | `rev-stt` | Reverb | One-time credits worth ~5 hours machine transcription reported | trial | fallback |
| 10 | B | `pollinations-stt` | whisper-large-v3, scribe | Pollen credits (daily tier grants/quests); NOT keyless - Bearer <key> required, 402 when balance exhausted | trial | fallback |

### image (S=0 A=5 B=8)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `cloudflare-image` | @cf/black-forest-labs/flux-1-schnell, @cf/black-forest-labs/flux-2-klein-4b, @cf/stabilit… | 10,000 Neurons/day shared all Workers AI, ~95-170 FLUX images/day, no card | free | now |
| 2 | A | `pollinations-image` | flux, sana | Classic keyless 1 image/45s per IP up to 768x768 watermarked; gen.pollinations.ai needs key + $0.25 first-key Quest credit | free | now |
| 3 | A | `venice-image` | venice-sd35, flux-dev | Free chat 15 image prompts/day; API paid credits | paid | paid-only |
| 4 | A | `aihorde-image` | stable_diffusion, Z-Image-Turbo | Anonymous key 0000000000, volunteer queue, anon cap 576x576, waits can be 25min+ | free | now |
| 5 | A | `runware-image` | FLUX.1 schnell, Qwen-Image | $2 one-time credits, business-email signup only | trial | verify-first |
| 6 | B | `wavespeed-image` | FLUX, Seedream | $1 one-time free credit, no card reported; some premium models excluded | trial | fallback |
| 7 | B | `stability-image` | Stable Image Core, SD 3.5 | 25 one-time credits ($0.25) on signup, no card | trial | fallback |
| 8 | B | `leonardo-image` | Phoenix, Auto | 150 fast tokens/day web, no card; free creations public; NO free API credit verified | playground | fallback |
| 9 | B | `recraft-image` | Recraft raster/vector | Limited daily-reset credits web, no card; free images public/non-commercial; API balance starts $0 | playground | fallback |
| 10 | B | `nanogpt-image` | — | One free web model; API paid, crypto from $0.10 | paid | fallback |

### video (S=0 A=6 B=8)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `google-flow` | Veo 3.1 Lite, Veo 3.1 Fast | 50 credits/day web (~5 Lite clips 720p), no card; NO free API | playground | playground-only |
| 2 | A | `dreamina-video` | Seedance | ~120 daily credits reported Oct 2026, watermarked personal use; no free API | playground | playground-only |
| 3 | A | `runware-video` | Seedance, Kling | Same $2 business-email one-time credit pool as image (~40-180s video reported) | trial | verify-first |
| 4 | A | `krea-video` | free video models | 100 compute units/day web, no card, no watermark, personal use; API paid | playground | playground-only |
| 5 | A | `kling-video` | — | Basic $0 login credits web, watermark; API trial from $9 | playground | playground-only |
| 6 | A | `venice-video` | — | API paid credits; uncensored positioning | paid | paid-only |
| 7 | B | `hailuo-video` | — | Welcome credits expire 3 days web; MiniMax API lists free quota (verify) | trial | fallback |
| 8 | B | `runway-video` | gen-4.5, gen-4-turbo | 125 one-time web credits watermarked; API $10 min purchase, no free API tier | trial | fallback |
| 9 | B | `pixverse-video` | — | 30 credits/day web up to 540p; API paid | playground | fallback |
| 10 | B | `pika-video` | Pika 2.5 | Free web plan reported (credits/watermark/no commercial licence varies by check); API prepaid separate | playground | fallback |

### search (S=0 A=6 B=9)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `exa-search` | search, contents | $10 credit/mo resets 1st (~2,500 Lite) + $10 onboarding, no payment method | free | now |
| 2 | A | `tavily-search` | search, extract, crawl | 1,000 credits/mo, no card, 100 RPM dev key | free | now |
| 3 | A | `firecrawl-search` | search, scrape, crawl | 1,000 credits/mo, no card, 2 concurrent | free | now |
| 4 | A | `jina-search` | — | Shares 10M free Jina tokens; reader r.jina.ai | trial | now |
| 5 | A | `serper-search` | search | 2,500 free Google queries one-time, no card | trial | now |
| 6 | A | `searxng-search` | — | Free forever self-hosted metasearch; needs VPS | selfhost | selfhost |
| 7 | B | `youcom-search` | — | 100 searches/day via MCP, no account claimed | free | fallback |
| 8 | B | `linkup-search` | — | $20/mo ~4,000 searches, work email required | free | blocked |
| 9 | B | `serpapi-search` | — | 250 searches/mo free, card not stated | free | fallback |
| 10 | B | `searchapi-search` | Google SERP | 100 free searches on signup, no card, one-time | trial | fallback |

### browser (S=0 A=6 B=7)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `firecrawl-browser` | scrape, crawl, map | 1,000 credits/mo, no card | free | now |
| 2 | A | `steel-browser` | — | $30 one-time credits (~300 browser-hours at $0.10/h before addons), 10 concurrent, no card; OSS self-host | trial | now |
| 3 | A | `zenrows-browser` | Universal Scraper API | 5,000 credits/mo free, no card, renews monthly | free | now |
| 4 | A | `scrapfly-browser` | Scrapfly API | 1,000 credits/mo free, no card, renews monthly | free | now |
| 5 | A | `scrapedo-browser` | Scrape.do API | 1,000 successful credits/mo free, 5 concurrent, no card | free | now |
| 6 | A | `browserless` | — | 1,000 units/mo ~8h browser, 2 concurrent, no card | free | now |
| 7 | B | `hyperbrowser` | — | 5,000 credits one-time free account | trial | fallback |
| 8 | B | `apify-browser` | — | $5 usage/mo renews, no card, blocks until next cycle when spent | free | fallback |
| 9 | B | `browserbase` | — | Free: 1 browser-hour, 3 concurrent, 15min sessions, 1,000 Search+1,000 Fetch, $5 model tokens | free | fallback |
| 10 | B | `jina-reader` | — | URL-to-markdown, shares 10M free tokens | trial | fallback |

### embeddings (S=0 A=4 B=4)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `voyage-embed` | voyage-4, voyage-4-lite, rerank-3 | 200M free tokens/model one-time, no card, 3 RPM/10K TPM until card added | trial | now |
| 2 | A | `jina-embed` | jina-embeddings-v5-text-small, jina-reranker-v3.5 | 10M free tokens/new key shared all Jina APIs, non-commercial free | trial | now |
| 3 | A | `gemini-embed` | gemini-embedding-2 | Free tier embedding model listed free-of-charge, per-project limits in AI Studio | free | now |
| 4 | A | `cloudflare-embed` | @cf/baai/bge-base-en-v1.5 | Shares 10,000 Neurons/day, no card | free | now |
| 5 | B | `cohere-embed` | embed-v5.0-pro, rerank-v5.0-pro | Trial key 1,000 calls/mo, no card, non-production only | trial | fallback |
| 6 | B | `nomic-embed` | nomic-embed-text-v1.5 | Free API tier, open-source models | free | fallback |
| 7 | B | `mixedbread-embed` | — | $5 one-time credits, 100 QPM, no card | trial | fallback |
| 8 | B | `pollinations-embed` | embeddings models | Pollen credits, key required (not keyless) | trial | fallback |

### database (S=0 A=3 B=2)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `neon-db` | — | 1GB/project, 100 projects, 100 CU-h/project/mo, 5GB egress, no card, scale-to-zero 5min, never paused | free | now |
| 2 | A | `turso-db` | — | 5GB, 100 DBs, 500M rows read/10M written/mo, no card | free | now |
| 3 | A | `upstash-db` | — | 250MB, 500K commands/mo, 10GB bandwidth, 1 DB, no card; deleted ~30d unused | free | now |
| 4 | B | `supabase-db` | — | 500MB DB, 1GB files, 5GB egress, 2 active projects, pauses 7d idle | free | fallback |
| 5 | B | `mongo-db` | — | 512MB free cluster, 100 ops/s, 500 conns, no card; pauses 30d no connections; Data API availability varies | free | fallback |

### hosting (S=0 A=2 B=6)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `clawcloud` | — | $5/mo gift credit if GitHub account >180 days, first month $5 all, no card, up to 4vCPU/8GB within credit | free | now |
| 2 | A | `altare` | — | Always Free 4GB/1.25 cores/15GB, 1 server, no card, phone/mobile-device link required (Discord link also reported) | free | blocked |
| 3 | B | `render` | — | 512MB, sleeps 15min idle, 750h/mo shared workspace, no card | free | fallback |
| 4 | B | `railway` | — | Trial $5/30d then Free $1/mo credit (older $5/mo claims outdated - verify billing page), GitHub verify, no card | trial | fallback |
| 5 | B | `koyeb` | — | 512MB 0.1vCPU scale-to-zero 1h; card reports conflict | free | fallback |
| 6 | B | `serv00` | — | 512MB shared FreeBSD 3GB, email only, login every ~3-9mo, no root | free | fallback |
| 7 | B | `hfspaces` | — | Static free; compute Spaces need PRO $9/mo, ZeroGPU quota | playground | fallback |
| 8 | B | `alwaysdata` | — | 256MB/1GB, non-commercial | free | fallback |

### domain (S=0 A=2 B=3)

| Rank | Tier | ID | Models / examples | Allowance | Category | Signup |
|---|---|---|---|---|---|---|
| 1 | A | `euorg` | — | Free yourname.eu.org, manual approval weeks-months, needs own DNS servers first (Cloudflare free DNS) | free | now |
| 2 | A | `isadev` | — | Free yourname.is-a.dev via GitHub PR to is-a-dev/register, review hours-days, one per user | free | now |
| 3 | B | `duckdns` | — | Up to 5 subdomains *.duckdns.org free, Google/GitHub sign-in, dynamic DNS token | free | fallback |
| 4 | B | `jsorg` | — | Free project.js.org for OSS JS projects via PR | free | fallback |
| 5 | B | `freedns` | — | Free subdomain on shared domains | free | fallback |

## B-tier — basic fallback, clearly demoted (100 entries)

B is not a shopping list. Do not sign up for B entries, do not route to them while
any configured S/A surface for that type is healthy, and do not present them to Wali
as "more APIs". They exist in the catalog only as last-resort fallback and as a
record of what was checked and rejected as basic. Notable demotions, so nobody
re-promotes them by model size alone:

- **Filtered/quarantined LLM (Groq/NVIDIA/SambaNova/Gemini/OpenRouter/Cloudflare/Z.AI/Kilo/OVH/LLM7/Cohere/Fireworks/Vercel/Cerebras)** — some advertise 120B–550B models, but they are filtered, `models=[]` quarantined, and must never be routed or labelled as uncensored. B regardless of size.
- **`kitani`** — 35B/27B models but free prompts are policy-screened; privacy disqualifier for an uncensored agent.
- **`uncensoredllmsbs` (70B claimed), `apisfreellm`, `keyaifreeapi`, `openscale`** — unverified/no-key claims; B until live-verified, then re-rank.
- **`abliteration`, `hfspace`** — model identity unproven / playground-only; not routable top APIs as catalogued.
- **Paid-unknown LLM catalogs** (UplinkSwitch, BazaarLink, MartLLM, Unfil, Cleus, Phala, Chutes, etc.) — paid with no proven frontier surface; B unless Wali pays and a model is verified.
- **Playground media** (Leonardo, Recraft, PixVerse, Pika, Vidu, Fish Audio…) and **tiny/one-time credits** (Stability 25 credits, BrowserUse $1, ScrapingBee trials…) — manual/fallback only.
- **Card/blocked B** (Brave, Parallel, Valyu, Linkup work-email, SiliconFlow real-name, Cerebras/Vercel card) — skip; `signup_priority` is `blocked`/`fallback`.
- **`render` hosting** — current basic host, B by design; protect SKY MD's shared free hours, move W Agent to ClawCloud/Altare-class A hosting.

Full B list by type is in `catalog.json` (`tier:"B"`, ordered by `power_rank`);
the top-10 tables above already show the least-basic B entries per type.

## Routing recommendation for core

**Default: power-first, with S-credit preservation. Toggle: cheapest-surface.**
Wali asked for top APIs only, so the default must not silently burn basic surfaces;
but most S allowance is tiny one-time trial credit, so naive power-first on every
trivial prompt would exhaust the frontier in a day and then fall to B — the opposite
of the intent. Recommended core behaviour:

1. **Sort configured providers by `(tier S<A<B, power_rank)`** within the requested
   type, filtered by `uncensored` honesty (filtered/quarantined never satisfies an
   uncensored request) and by live health/quota state. Ignore the legacy `priority`
   field for routing; keep it only for backward compatibility.
2. **Complexity gate (default `power-first` mode):** substantive/agent/long-context
   work goes S → A → B. Trivial/short/high-volume work goes to the A workhorse first
   (LLM: Inferway; then UncensoredLabs/AnonRouter/Unrestrict), escalating to S on
   failure, refusal, or low confidence. This preserves S reserve credits
   (BF16/Oathbreaker/Abliterator/Unlid) for prompts that need frontier power.
3. **`cheapest-surface` toggle (explicit user/core setting, not default):** sort by
   effective cost instead — renewing-free A first (Inferway, Exa/Tavily, Firecrawl,
   Groq Whisper, Cloudflare image), then large one-time pools (Deepgram, Steel,
   Voyage), then S trial credits, paid S/A only if Wali enabled paying, B last.
   Use it for bulk/background jobs; surface the active mode in the UI so Wali can
   see when the agent is deliberately not using top power.
4. **B is a circuit-breaker, not a tier in normal rotation:** route to B only when
   every configured S/A surface for that type is down/exhausted, log that it
   happened, and prefer self-host A (Kokoro/faster-whisper/SearXNG) over hosted B
   once infra exists.
5. **Shared-pool accounting:** Deepgram STT/TTS, ElevenLabs TTS/STT, Firecrawl
   browser/search, Jina search/embeddings/reader, Cloudflare Neurons
   (LLM/image/embeddings/STT), Cartesia TTS/STT, and Runware image/video draw from
   single pools — quota tracking must be per account/pool, not per catalog entry,
   or the router will overestimate remaining allowance.
6. **Expiry-aware claiming:** Abliterator (24h), Steel (~90d), Serper/AssemblyAI/
   Speechmatics one-time pools should be claimed/burned deliberately; the router
   should prefer renewing pools before one-time pools in cheapest-surface mode and
   warn before a claimed pool expires unused.
7. **Health feedback demotion:** repeated 402/429/5xx or a verified-dead base
   (especially `verify-first` entries: OneAI, Malibu, Unrestrict model identity)
   demotes that entry below its tier peers until re-verified; a live-verified huge
   allowance (OneAI/Malibu) should be re-ranked up immediately — update
   `power_rank`/`tier_reason` in the catalog, not hard-coded router lists.

## Honesty / verification notes

- S/A rank is **catalogued power × allowance × reliability as verified 2026-12-29**,
  not a live benchmark. `verify-first` entries have unverified bases/quotas/model
  identity — check them live at signup and re-rank on evidence.
- No keys, tokens, or account numbers are in this document or were added to the
  catalog; signup still needs Wali's accounts and secure key entry per provider.
- `docs/RESOURCES.md` still cites catalog v4.2.0 counts; this ranking is v4.3.0
  and supersedes its priority queues for signup order.

