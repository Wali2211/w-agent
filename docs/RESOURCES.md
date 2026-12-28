# W Agent RESOURCES — signup queue (parent/browser executes, Wali's Gmail)

Verified 2026-12-29. Legitimate only: one account per provider for Wali, no
farming, no duplicate accounts, no leaked/shared keys, no top-ups/cards unless
Wali explicitly approves that provider. Passwords via Secure Vault only, never
chat/repo. Keys go ONLY into Render dashboard → w-agent → Environment (or VPS
`.env`, chmod 600), never chat. Stop at captcha/phone/card and report blocker;
do not evade. Deep-research report
`research_notes/top-world-agents-free-stack-20261228-2258/report.md` was still a
TBD skeleton on 2026-12-29 — this file + `catalog.json` fold in its Part C
direction plus live search checks that day; re-verify allowances on each
provider page at signup (quotas change fast, Nigeria eligibility untested).

## Honest counts (catalog.json v4.2.0, Hunt 2 2026-12-29)

166 entries (+51): llm 62 (39 free/trial incl. 14 filtered/quarantined,
23 paid/self-host/playground), image 13, video 14, voice_tts 13, voice_stt 10,
embeddings 8, search 15, browser 13, database 5, domain 5, hosting 8.
Categories: free 74, trial 48, paid 27, playground 12, selfhost 5.
⚠️ CORE BUG TO FIX: v4 `catalogProviders()` forces `uncensored:true` on any
entry with `models[]`, so all Hunt-2 filtered/general LLM entries ship with
`models:[]` (examples in `model_examples`) and are NOT routed. Core must
honour `uncensored:false`/quarantine + a keyless-provider list before any
filtered/keyless LLM (Groq/Gemini/OpenRouter/Kilo/OVH/LLM7…) is routed, and
only behind `ALLOW_FILTERED=1` on Wali's explicit say-so. Uncensored providers are dozens, not 1,000 —
1,636 = HF uncensored model weights, not keys. No free uncensored video API
exists: video free routes are web playgrounds/trials only. Voice/search/
browser/embeddings/DB are neutral infra (`uncensored:false`), not abliterated.

## Priority queue A — uncensored LLM keys (do in order, quotas stack)

### 1. Inferway — `INFERWAY_API_KEY`
- URL: https://inferway.ai → Sign up (18+, no card) → Console → Default key
  shown once (`inferway_live_…`) → set key spend limit "Free tier only".
- Allowance: 1.5M tokens/day Qwen4 Uncensored. Base `https://api.inferway.ai/v1`.
- Blockers: email verify/captcha possible; Xmas 20M claim expires Dec 31.

### 2. UncensoredLabs — `UNCENSOREDLABS_API_KEY`
- URL: https://uncensoredlabs.dev → email signup (or anonymous key) → API keys → create.
- Allowance: `:free` models 10 RPM limited-time + $0.10 credit. Base `https://uncensoredlabs.dev/v1`.
- Blockers: limited-time free may end; captcha possible.

### 3. AnonRouter — `ANONROUTER_API_KEY`
- URL: https://anonrouter.ai → sign up (anonymous ok) → Privacy → Free models
  (enable + consent) → API keys → create. Without the Privacy toggle free fails.
- Allowance: free router capacity, no daily number. Base `https://api.anonrouter.ai/v1`.

### 4. UNRESTRICT — `UNRESTRICT_API_KEY`
- URL: https://unrestrict.me → signup → **save the 16-digit account number**
  (no email = no recovery; store in Secure Vault) → account page → create key `ur_live_…`.
- Allowance: Qwen4 Abliterated $0/token 20 RPM claimed. Base `https://unrestrict.me/v1`.
- Blockers: losing account number = losing account.

### 5. BF16 — `BF16_API_KEY`
- URL: https://bf16.ai → sign up + verify email → create key. No card.
- Allowance: $0.20 trial/30 days. Base `https://api.bf16.ai/v1`.

### 6-12. Rest of core (same pattern: signup → verify → create key → Render env)
| Provider | URL | Env var | Allowance / blocker |
|---|---|---|---|
| Unlid | https://unlid.ai/signup | `UNLID_API_KEY` | 15 req/day; open Playground once (background check) |
| Abliterator | https://abliterator.ai | `ABLITERATOR_API_KEY` | **Google sign-up**, $2 credit **24h only** — do last, use immediately |
| Kitani | https://kitani.ai | `KITANI_API_KEY` | 200/day but free prompts policy-screened — privacy caveat, optional |
| Abliteration.ai | https://abliteration.ai | `ABLITERATION_API_KEY` | $1 preview credit |
| Oathbreaker | https://oathbreaker.ai | `OATHBREAKER_API_KEY` | $0.10 starter |
| AbliteratedLLM | https://abliteratedllm.dev/start | `ABLITERATEDLLM_API_KEY` | $0.50; proof-of-work, 16-digit number, **no VPN/datacenter**, 1/network/30d |
| AblitModels | https://ablitmodels.com | `ABLITMODELS_API_KEY` | trial amount unstated |

Keyless already wired (no signup): AI Horde anon `0000000000`, APIsFreeLLM,
KeyAIFreeAPI, uncensored-llm.sbs (last three unverified/high-risk, CGNAT-shared).
Optional next: Malibu (GitHub/wallet, 1M/day claimed), One AI API Key (Google,
free ids), Pollinations (first key $0.25 Quest), NEAR AI, Kyrune.
Paid-only (skip unless Wali pays): Venice, Featherless, NanoGPT, Arli, etc. —
full list in catalog.json. Filtered OpenRouter/Groq stay quarantined
(`ALLOW_FILTERED=1` only on Wali's explicit say-so).

## Priority queue B — cloud DB (pick ONE, order Neon > Turso > Upstash)

Server auto-detects Upstash > Turso > Supabase > Neon > Mongo, so set only the
chosen one's vars (or it will pick a different DB than intended).

1. **Neon** https://console.neon.tech/signup (GitHub/Google, no card) → Create
   project → copy connection string → `NEON_DATABASE_URL`. 1GB, 100 CU-h/mo,
   never paused. Blocker: captcha only expected.
2. **Turso** https://app.turso.tech/sign-up (GitHub, no card) → Create database
   → URL + Create token → `TURSO_DATABASE_URL` (libsql://…) + `TURSO_AUTH_TOKEN`.
   5GB. Note: Turso now part of Supabase per Dec 2026 pricing page.
3. **Upstash** https://console.upstash.com/signup (GitHub/Google, no card) →
   Create Redis (free) → REST URL + token → `UPSTASH_REDIS_REST_URL` +
   `UPSTASH_REDIS_REST_TOKEN`. 250MB/500K cmds/mo; deleted ~30d unused.
4. **Supabase** https://supabase.com/dashboard/sign-up → project → SQL editor:
   `create table w_agent_kv(k text primary key, v text);` → Settings/API →
   `SUPABASE_URL` + `SUPABASE_KEY` (service key, server only). Pauses 7d idle.
5. **MongoDB Atlas** https://www.mongodb.com/cloud/atlas/register → free
   cluster → Data API app + key → `MONGODB_DATA_API_URL` + `MONGODB_DATA_API_KEY`
   (+ `MONGODB_DATA_SOURCE=Cluster0`). Blocker: Data API availability for new
   clusters varies — last choice.

## Priority queue C — account tools

- **GitHub fine-grained PAT** → `GITHUB_TOKEN`: github.com → Settings →
  Developer settings → Fine-grained tokens → Generate: only Wali's repos
  (w-agent etc.), Contents/Issues/Pull requests read-write, 90-day expiry.
  Blocker: sudo-mode password/2FA is Wali's to complete.
- **Render API key** → `RENDER_API_KEY`: dashboard.render.com → Account
  Settings → API Keys → Create. (Wali already has Render; do not create a
  second workspace to evade free hours.)

## Priority queue D — domain (EU.org > is-a.dev > DuckDNS)

1. **EU.org** https://nic.eu.org → register contact → request `wagent.eu.org`
   (check availability; have Cloudflare free DNS nameservers ready first).
   Manual approval weeks–months, no support. Start early, don't block launch.
2. **is-a.dev** https://github.com/is-a-dev/register → fork → add
   `domains/<name>.json` with CNAME to the Render/ClawCloud hostname → PR.
   Review hours–days; developer-site rules, one per user.
3. **DuckDNS** https://www.duckdns.org → sign in with Google/GitHub → add
   subdomain (max 5) → copy token → `DUCKDNS_TOKEN` + `DUCKDNS_DOMAIN`.
   Instant; dynamic-DNS updater cron on VPS. Subdomain, not owned.

## Priority queue E — VPS/hosting (ClawCloud > Altare > Railway; Render current)

1. **ClawCloud Run (primary)** https://console.run.claw.cloud/signin → sign in
   with GitHub (Wali2211; $5/mo gift credit requires GitHub account >180 days,
   first month $5 for all, no card) → verify $5 gift credit in console →
   create app from Docker image/repo, smallest size that fits (credit-metered:
   0.5–1GB RAM first), **set custom domain at creation** (reported CNAME-change
   bug if added later) → paste all env vars from `.env.example`. Blockers:
   GitHub age <180d = only first month; captcha; region choice.
2. **Altare** https://console.altare.gg → already allocated 4GB; blocker is
   Wali linking mobile device (Discord link also reported required to start).
   One slot only — Wali decides SKY MD vs W Agent. No card.
3. **Railway Free (fallback)** https://railway.com/login → GitHub verify, no
   card → trial $5/30d then $1/mo free credit (older "$5/mo" claims outdated —
   verify billing page). $1/mo will not keep the agent awake; fallback only.
4. Render Free stays the current home (512MB, sleeps, 750h shared — protect
   SKY MD's hours; no keep-alive pings).

## Priority queue F — media / voice / search / browser / embeddings

Image: Pollinations classic keyless (1/45s/IP) + AI Horde anon already free;
Cloudflare Workers AI (https://dash.cloudflare.com/sign-up → API token with
Workers AI permission + Account ID → `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`,
10K Neurons/day, filtered). SiliconFlow blocked by China real-name verify — skip.
Video: no free API; web only — Google Flow 50 credits/day, Krea 100 units/day,
PixVerse 30/day, Runway 125 one-time. Don't promise API video free.
Voice: Deepgram https://console.deepgram.com/signup ($200, no card,
`DEEPGRAM_API_KEY`, TTS+STT) first; ElevenLabs 10K chars/mo
(`ELEVENLABS_API_KEY`); Cartesia 20K credits/mo (`CARTESIA_API_KEY`);
AssemblyAI $50 (`ASSEMBLYAI_API_KEY`); Speechmatics $100; Gladia €50.
Search: Exa https://dashboard.exa.ai ($10/mo, `EXA_API_KEY`) + Tavily
https://app.tavily.com (1,000/mo, `TAVILY_API_KEY`) + Serper 2,500 one-time
(`SERPER_API_KEY`). Skip Brave (card) and Linkup (work email).
Browser: Firecrawl https://www.firecrawl.dev (1,000/mo, `FIRECRAWL_API_KEY`),
Steel https://app.steel.dev ($30 one-time, `STEEL_API_KEY`), Browserbase free
1 browser-hour (`BROWSERBASE_API_KEY`), Apify $5/mo (`APIFY_API_TOKEN`).
Embeddings: Voyage https://dashboard.voyageai.com (200M tokens/model,
`VOYAGE_API_KEY`), Jina https://jina.ai/api-dashboard (10M, `JINA_API_KEY`),
Cohere trial 1,000 calls/mo (`COHERE_API_KEY`, non-production).

## Priority queue G — Hunt 2 new finds (2026-12-29, in order)

Keyless first (no signup, CGNAT-shared on Render — fallback only, filtered):
Kilo Gateway `https://api.kilo.ai/api/gateway` model `kilo-auto/free`
200 req/hr/IP; OVHcloud anonymous 2 RPM/IP/model
`https://oai.endpoints.kepler.ai.cloud.ovh.net/v1`. Both quarantined
(`models:[]`) until core routing fix above. UncloseAI Hermes (uncensored,
community) — verify live endpoint on https://uncloseai.com before routing.

Filtered free LLM keys (quarantined, only if Wali enables ALLOW_FILTERED):
Groq https://console.groq.com (`GROQ_API_KEY`, also Whisper/Orpheus voice —
queue for voice regardless), Gemini https://aistudio.google.com/apikey
(`GEMINI_API_KEY`, free data-use terms), OpenRouter :free 50/day
(`OPENROUTER_API_KEY`, do NOT $10 top-up without Wali), NVIDIA NIM
https://build.nvidia.com (`NVIDIA_NIM_API_KEY`, phone check, dev-only),
SambaNova 20 RPD (`SAMBANOVA_API_KEY`, do not link payment method),
Cohere trial 1,000/mo (`COHERE_API_KEY`), Z.ai GLM Flash $0 (`ZAI_API_KEY`),
Cloudflare Workers AI LLM (same token/account as image/embed),
Fireworks $1 (`FIREWORKS_API_KEY`). Card-gated, skip unless Wali approves:
Vercel AI Gateway $5/mo, Cerebras $5/30d. Rejected/dead: Mistral API free
(latest checks: no free API use), GitHub Models (retired 2026-07-30).

Voice (full design `docs/VOICE.md`): Deepgram + ElevenLabs running;
next Cartesia 20K/mo (`CARTESIA_API_KEY`), Groq Whisper 2h/day renewable,
Inworld 70min, Unreal 250K chars, Murf $10, Smallest $10 (verify),
Rev ~5h. Pollinations audio is NOT keyless (Bearer + Pollen, 402 exhausted).
Dead: PlayHT/PlayAI, Hume Octave, Soniox free credits.

Image/video trials: Stability 25 credits (`STABILITY_API_KEY`), WaveSpeed $1,
Runware $2 **business email only** (Gmail may fail — do not fake a business),
Leonardo 150 tokens/day + Recraft daily credits (web playgrounds, public
outputs), Pika/Dreamina/Vidu web free (watermarked, no API). fal/Replicate/
Segmind have NO renewable free tier (paid entries in catalog only).

Search/browser free renewals: ZenRows 5,000 credits/mo (`ZENROWS_API_KEY`),
Scrapfly 1,000/mo (`SCRAPFLY_API_KEY`), Scrape.do 1,000/mo
(`SCRAPEDO_API_KEY`) — queue these three first; one-time trials: SearchApi
100 searches, ScrapingBee 1,000 credits, ScraperAPI 5,000 credits/**7-day
expiry — claim only when ready to use**. Card/work-email gated: Parallel,
Valyu (personal email needs card after month 1). Google Custom Search JSON
closed to new customers (ends 2027-01-01) — do not queue.
Embeddings: Gemini embedding free tier (same `GEMINI_API_KEY`).


## Env template table (where each key goes)

All values: Render → w-agent → Environment, or VPS `.env`. Template:
`.env.example` (placeholders only). Groups: core (PORT/AGENT_PASSWORD/
SESSION_SECRET/PUBLIC_URL/WORKSPACE_DIR), core LLM (12), catalog LLM, media,
voice, embeddings, search, browser, DB (one only), account tools
(GITHUB_TOKEN/RENDER_API_KEY), connectors/OAuth, domain/hosting, self-host GPU
(OLLAMA_/VLLM_), quarantined filtered (commented out). Catalog-only keys can
alternatively be pasted in the app Catalog tab (encrypted vault) instead of env.

## Blocker summary for parent

Captcha/email-verify: most LLM/DB signups (solve in browser session, stop if
looping). Phone: Altare mobile-link (Wali), possibly Google sign-in checks.
Card: Brave, Northflank/Oracle/GCP (excluded), paid providers — do not enter.
Work-email: Linkup. Real-name: SiliconFlow. Network check: AbliteratedLLM
(no VPN). Expiry traps: Abliterator 24h, Hailuo 3d, Steel ~90d, Upstash 30d
unused, Supabase 7d pause. Save-or-lose: UNRESTRICT + AbliteratedLLM 16-digit
account numbers → Secure Vault immediately.
