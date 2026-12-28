# W Agent — "unlimited" stack: capacity math, cloud free tiers, packages

Wali's direction: unlimited VPS/cloud, stable domain, keep gathering
resources, install uncensored packages. This file is the honest version:
what self-hosting on Altare 4GB (and an 8GB host) actually holds, which
free cloud tiers stack on top, which backup hosts are real, and which
uncensored packages are worth installing. Domain routes are in
`docs/DOMAIN_ROUTES.md`; compose profiles in `docs/CLOUD_STACK.md`;
hosted voice in `docs/VOICE.md`; signup queue in `docs/RESOURCES.md`.

Verified 2026-12-29 against Dec-2026 pricing/limits reporting (quotas
change fast; re-verify in each console at signup, Nigeria eligibility
untested). Legitimate only: one account per provider for Wali, no
farming/duplicate accounts, no leaked/shared keys, no card/top-up unless
Wali approves that provider. Keys only in VPS `.env` (chmod 600) / Render
env / encrypted vault — never chat/repo.

## What "unlimited" really means

Self-hosting removes **vendor caps**: no per-connection socket billing,
no per-message pub/sub quota, no per-character TTS charge, no monthly
instance-hour pool, no sleep timer. It does **not** remove physics.
Every "unlimited" below is bounded by, in the order Wali will hit them:

1. **LLM provider quotas** (the real ceiling) — free uncensored keys are
   RPM/token-capped (see `catalog.json`/`docs/RESOURCES.md`). The VPS
   can hold far more chats than the free keys can answer.
2. **Chromium RAM** — one heavy tab can cost more than 100 idle sockets.
3. **CPU: 1.25 cores on Altare** — fine for I/O-bound agent work
   (waiting on APIs), slow for local models/browser rendering bursts.
4. **Disk: 15GB on Altare** — downloads, browser profile, backups.
5. **Bandwidth: Altare cap unconfirmed** — treat as fair-use; math below.
6. **File descriptors / ports** — Altare's 1-slot/port limit matters
   more than any socket count (see `docs/VPS_DOMAIN.md` single-port note).

So: unlimited *for Wali's personal scale* (one owner, a few devices,
dozens of chats/subagents) with huge headroom; not unlimited for a
public multi-user launch. That distinction is the whole design.

## Self-host capacity math

Base profiles (from `docker-compose.yml` / `docs/CLOUD_STACK.md`):
4GB core always-on = 2240MiB (agent 1536, Postgres 384, Redis 192,
Caddy 128), headroom 1856MiB. 8GB full always-on = 5312MiB (agent 2048,
browser-worker 1536, Postgres 512, MinIO 512, Redis 256, Kuma 256,
Caddy 192), headroom 2880MiB.

### Sockets (lib/realtime.js WebSockets)

Per idle WS connection: ~20–50KB (JS objects + socket/TLS buffers);
budget 32KB idle, 128KB while streaming. Reserving 512MiB of the agent
container for sockets:

| Concurrent sockets | RAM @32KB idle | Heartbeat traffic (30s ping, ~100B) | Verdict |
|---:|---:|---:|---|
| 10 (Wali's devices) | 0.3MiB | negligible | trivial |
| 500 | 16MiB | ~13 kbps | trivial |
| 5,000 | 160MiB | ~133 kbps | fine; raise `ulimit -n` (default 1024 fds is the first wall) |
| 16,000 | 512MiB | ~430 kbps | theoretical ceiling of the reserve; CPU/fd-bound before RAM |

Streaming chat tokens (~50 tok/s ≈ 200B/s per active chat) is noise:
100 simultaneous streams ≈ 160 kbps. **Sockets are never the
bottleneck.** Set `ulimit -n 65536` on the VPS and forget about it.

### Chats & subagents

- **Chat state:** ~100KB RAM per loaded chat (100 msgs × ~1KB) +
  workspace files on disk. 1,000 loaded chats ≈ 100MiB. Disk: 10,000
  chats × 100KB history = 1GB — history is cheap, attachments are not.
- **Concurrent active chats** are I/O-bound (waiting on LLM APIs):
  20–50 simultaneous streams cost ~13MiB of buffers (50 × 256KB) and
  little CPU. The limit is provider RPM, not the box.
- **Chat-workers** (per-chat sandbox containers, 512MiB on 4GB /
  1024MiB on 8GB): 4GB core headroom 1856MiB → **2 workers safe**
  (1024MiB, 832MiB spare), 3 tight. 8GB full headroom 2880MiB →
  **2 workers + voice/browser burst room**, or 3 workers with care.
  Queue extra subagents; do not raise worker count into OOM territory.
- **Scheduler/cron inside the agent** (node-cron): hundreds of jobs are
  free; each *firing* that spawns a worker/browser costs the above.

### Browser tabs (Chromium)

Chromium base ≈ 300–500MiB; a tab ≈ 100–300MiB (heavy SPA/video up to
~500MiB). Ad/tracker blocking (`lib/browser.js`) cuts both RAM and
bandwidth materially.

| Host | Browser budget | Realistic tabs |
|---|---|---|
| Altare 4GB, in-agent Chromium (shares 1536MiB) | ~700MiB spare after Node | **2–3 tabs**, close aggressively |
| Altare 4GB + browser-worker profile (+1024MiB) | 1024MiB dedicated | **2–4 tabs** (core+worker = 3264MiB, still fits) |
| 8GB full, browser-worker 1536MiB | 1536MiB dedicated | **4–8 tabs** |

Rule: cap concurrent tabs (queue browser tasks), reuse one context,
kill idle tabs. Browser is the #1 OOM risk on 4GB — 2GB swap if the
host allows it (see `docs/CLOUD_STACK.md`).

### Local voice (lib/voice-local.js)

| Engine | RAM | Fits where | Notes |
|---|---:|---|---|
| Piper TTS | ~100–300MiB | **4GB: yes**, alongside core | GPL-3.0 code, per-voice licences; fastest, robotic-er |
| Kokoro-82M TTS | ~1–2GB | 4GB: only by dropping browser-worker; **8GB: yes** | Apache-2.0, best CPU quality, faster than realtime |
| Whisper STT (small/turbo int8) | ~0.5–1.5GB | 4GB: small model only, on-demand; 8GB: yes | MIT; batch, not realtime, on 1.25 cores |
| Qwen3-TTS 0.6B/1.7B | ~2–3GB / 4–6GB, GPU for cloning | **Neither CPU host comfortably** — GPU host or hosted | Apache-2.0; 3s voice clone (consent rules in VOICE.md) |

Default local order in code: Kokoro → Piper → Qwen3 (quality first,
tiny fallback). On Altare 4GB run **Piper only** and let hosted
Deepgram/Cartesia carry quality (docs/VOICE.md); on 8GB add Kokoro.

### Storage (Altare 15GB budget)

| Item | Budget |
|---|---:|
| OS + Docker + images (agent w/ Chromium ~1.5–2.5GB, sidecars ~0.5GB) | ~3.5GB |
| Chat data, workspaces, browser profile | ~4GB |
| Downloads/media cache (cap + auto-prune) | ~2GB |
| Backups on-box (14-day retention, see CLOUD_STACK) | ~3GB |
| Free buffer (never run a VPS at 100% disk) | ~2.5GB |

Offload bulk to free object storage (R2/B2 below) and copy backups
off-box — on-box backups die with the VPS. 8GB host disk is
host-dependent; same discipline, bigger numbers.

### Bandwidth

Altare's transfer cap is **unconfirmed** — verify in panel/terms before
promising anything. Reference math: sustained 10 Mbps ≈ 3.24TB/mo;
100 Mbps ≈ 32TB/mo. Voice mp3 @64kbps = 28.8MB/hour of speech; LLM
streaming and sockets are negligible (above). The bandwidth eaters are
browser downloads, media generation, and backup uploads — schedule
backups off-peak, cache static assets behind Cloudflare (below), and
serve files from R2 (free egress) instead of the VPS where possible.

## Cloud free tiers that stack on top

One account each, Wali's Gmail/GitHub. "Card?" is the hard gate —
anything needing a card is **stop-and-report**, not enter-and-hope.

### Database / KV

| Service | Free tier (Dec 2026) | Card | Catch | Role for W Agent |
|---|---|---|---|---|
| **Neon** (Postgres) | 1GB/project, 100 projects (20GB total), 100 CU-h/project/mo, 5GB egress/project | No | Scales to zero after 5min idle (~0.5s wake); never hard-pauses | **Primary cloud DB** (`NEON_DATABASE_URL`) |
| **Turso** (libSQL/SQLite) | 5GB total, 100 DBs, 500M rows read + 10M written/mo | No | Now part of Supabase (terms); row caps block when hit | Alt primary (`TURSO_*`); biggest free SQL storage |
| **Upstash Redis** | 250MB, 500K commands/mo, 10GB bandwidth, 1 DB | No | Deleted after ~30 days unused — keep-alive ping | Cache/queue/rate-limit (`UPSTASH_REDIS_REST_*`) |
| **Supabase** | 500MB DB, 1GB files, 5GB egress, 50K MAU, 2 projects | No | **Pauses after 7 days idle** (manual resume) | Only if auth/storage bundle needed; pause = not primary |
| MongoDB Atlas M0 | 512MB shared | No | Data API availability varies | Last choice (already in RESOURCES.md) |

Server auto-detect order is Upstash > Turso > Supabase > Neon > Mongo —
set only the chosen DB's vars or it picks a different one than intended.

### Object storage

| Service | Free tier | Card | Catch | Role |
|---|---|---|---|---|
| **Cloudflare R2** | 10GB-mo Standard, 1M Class-A + 10M Class-B ops/mo, **egress free** | **Subscription checkout — card likely required** ⚠️ | Overages billed, no hard cap | Best file/backup store *if* Wali approves card; else skip |
| **Backblaze B2** | First 10GB free, egress free to 3× avg stored (unlimited via Cloudflare partner) | Verify at signup | $6.95/TB-mo beyond 10GB | Backup target; S3-compatible (`S3_*` env) |
| **MinIO** (self-host) | Unlimited = your disk | — | Eats VPS disk/RAM (512MiB in full profile) | Default on 8GB; on 4GB only as the one extra profile |
| Supabase Storage | 1GB, 50MB/file | No | Pauses with project | Small files only |

### Queue / cron / cache / CDN / edge

| Service | Free tier | Catch | Role |
|---|---|---|---|
| **Upstash QStash** | 1,000 messages/day, ~10 schedules | Retry counting disputed in pricing FAQ; monthly expiry wording — verify | Delayed jobs/webhook delivery the VPS might miss while down |
| Local Redis (compose) | Your RAM (128–256MB cap) | Dies with VPS (AOF + backups mitigate) | **Primary queue/cache** — no vendor cap |
| **cron-job.org** | Every 1 min, no fixed job limit (fair use), 30s timeout | Auto-disables after >25 straight failures | External heartbeat: ping `/healthz`, wake/keep-alive, DuckDNS update backup |
| **GitHub Actions** | Public repo: free standard runners; private: 2,000 Linux min/mo included | ≥5min interval, runs delayed/dropped, public schedules auto-disable after 60d inactivity | Nightly backup-to-B2, list refresh, CI — not realtime |
| **Cloudflare Workers** | 100K req/day, 10ms CPU/req, 5 cron triggers/account | CPU cap kills agent loops | Edge helpers only: redirect old domain, health pinger, webhook receiver |
| **Cloudflare CDN/DNS** | Free plan, unmetered bandwidth (fair use) | Needs zone control — works once EU.org delegates (DOMAIN_ROUTES.md); DuckDNS/is-a.dev can't delegate | Static asset cache + DDoS shield in front of VPS; cache rules must bypass `/api/*` + WS |

## VPS backups — honest table

Primary remains Altare 4GB (allocated, phone-link blocked) with an 8GB
host second (see `docs/VPS_DOMAIN.md`). These are **backups/escape
hatches, not replacements** — none runs the full stack:

| Host | Free offer | Card | Honest verdict |
|---|---|---|---|
| **Serv00** | 512MB RAM, 3GB SSD, 15 processes, 3 ports, SSH, FreeBSD shared | No (email, manual review) | Emergency shell / static page / cron pinger. No root/Docker; login every 90 days or deleted; website-hosting-only terms |
| **alwaysdata** | 256MB RAM, ¼ CPU, 1GB SSD, free-for-life | No | Too small + **no 24/7 background services**, non-commercial, idle-stop 30min. Mailbox/static only (see EU.org note in DOMAIN_ROUTES) |
| **Koyeb** | 512MB, 0.1 vCPU, 2GB SSD, 1 instance | Conflicting reports — verify, stop if card wall | Slim agent fallback only; scale-to-zero; Chromium won't fit |
| **Sealos** | 7-day trial (cloud) | Trial terms vary | Not a backup; expires. Self-hosted Sealos needs a VPS you already have |
| **Northflank** | 2 services, 2 jobs, 1 add-on | **Yes** | Excluded by no-card rule unless Wali approves |
| Render Free (current) | 512MB, sleeps 15min, 750h/mo shared with SKY MD | No | Standby fallback; protect SKY MD's hours, no keep-alive pings |
| Railway Free | 0.5GB, small credit | No (GitHub verify) | Fallback only per Wali ("not Railway"); no custom domain on Free |
| Oracle/GCP always-free | 12GB ARM / 1GB | **Yes** | Excluded: card + idle reclaim |

Backup strategy that actually works: cloud DB (Neon/Turso) survives VPS
loss + nightly backup copied to B2/R2 + Render slim standby + Serv00
static "agent is moving" page. Rebuild = `install.sh` on any 4GB box.

## Uncensored packages inventory

"Install uncensored packages" — integration owns `package.json`, so this
is the vetted shopping list with licence/RAM, not a lockfile change.
Headline: **almost nothing new needs installing.** The uncensored part
is provider keys + local models; the client side is one OpenAI-shaped
HTTP call, which the repo already has.

### Abliterated / uncensored LLM access

| Package | Licence | RAM | Install? |
|---|---|---|---|
| `openai` (npm, **already in package.json**) | MIT | negligible | ✅ Already there — every abliterated provider in catalog.json (Inferway, UncensoredLabs, AnonRouter, UNRESTRICT, BF16…) is OpenAI-compatible; one SDK + `baseURL` per provider. No per-provider SDKs exist or are needed |
| Zero-dep `fetch` router (in server.js) | — | negligible | ✅ Preferred for keyless/odd-shaped endpoints; fewer deps, full control of fallback |
| `ollama` (npm) / Ollama server | MIT | server: model-sized (see below) | Optional convenience; plain HTTP to `OLLAMA_BASE_URL` does the same |
| llama.cpp / vLLM (self-host abliterated GGUF/AWQ) | MIT / Apache-2.0 | 7B Q4 ≈ 4–5GB, 14B Q4 ≈ 9GB, 32B Q4 ≈ 20GB | ❌ Not on 4/8GB CPU hosts (would evict everything, tok/s too slow). GPU host only; model licence is per-weights (Qwen Apache-2.0, Mistral Apache-2.0, Llama community licence) — check each HF card |
| `@huggingface/transformers` (**already optional dep**) | Apache-2.0 | model-sized, CPU | ✅ Embeddings/small models locally; not a chat LLM route on this hardware |
| Abliteration tooling (e.g. refusal-direction scripts) | varies | GPU to run | ❌ Research tooling, not runtime; Wali consumes abliterated weights/APIs, doesn't produce them |

### Adblock / filter lists (lib/browser.js already consumes these)

Lists are **data, downloaded at runtime and cached 24h — never bundled**
(licence hygiene already handled in code; seed list covers cold start).

| List | Licence | Size/RAM | Status |
|---|---|---|---|
| EasyList + EasyPrivacy | GPL-3.0-or-later / CC BY-SA 3.0 (dual) | ~2–4MB text, parsed rules in RAM | ✅ In `DEFAULT_LISTS` |
| uBlock filters + badware (uAssets) | GPL-3.0 | ~1MB | ✅ In `DEFAULT_LISTS` |
| Fanboy's Annoyance / EasyList Cookie | CC BY-SA / dual as above | ~1MB | Candidate add: cookie/social annoyances |
| URLhaus filter (malware) | CC0 | small | Candidate add: malware/phishing hosts |
| Hagezi / StevenBlack hosts | GPL-3.0 / MIT | hosts-format, MBs | Candidate only if tracker coverage gaps appear; hosts lists are blunt (whole-domain) |
| AdGuard filters | GPL-3.0 / CC BY-SA | MBs | Overlaps EasyList; skip unless a gap is proven |

Each extra list costs parse time + RAM for rules; current 4 lists are
the sweet spot for 1.25 cores. Attribution: keep list names in
`status()` output (already done) and don't redistribute modified lists.

### Browser-use patterns

| Package/pattern | Licence | RAM | Install? |
|---|---|---|---|
| `playwright-core` + `puppeteer-core` (**already deps**) + system Chromium | Apache-2.0 | Chromium itself (above) | ✅ Already there — `lib/browser.js` drives CDP directly |
| browser-use (Python) | MIT | Python + Chromium + LLM loop | ❌ Pattern reference only (DOM snapshot → indexed elements → actions); porting ideas beats running a second runtime on 4GB |
| Stagehand (TS) | MIT | Node + Playwright | ⚠️ Nice `act/extract/observe` API but adds a dependency + its own LLM calls; only if hand-rolled CDP proves painful |
| Skyvern | AGPL-3.0 | heavy | ❌ Copyleft + heavy; skip |
| Steel / Browserbase / Browserless (cloud) | hosted | 0 local | ✅ Keys already in RESOURCES queue — cloud browser is the 512MB-host escape hatch |
| Stealth plugins (puppeteer-extra-stealth etc.) | MIT | small | ⚠️ Fingerprint hygiene for Wali's own browsing is fine; do not use to evade bans/captchas/access controls — stop-and-report rules still apply |

### Voice packages (this worker: lib/voice-local.js, zero deps)

| Package | Licence | RAM | Role |
|---|---|---|---|
| Kokoro-82M + Kokoro-FastAPI | Apache-2.0 | 1–2GB | Quality local TTS (8GB host) |
| Piper (`piper-tts`) | GPL-3.0 code, voices vary per-voice | 100–300MiB | Tiny local TTS (4GB host); check each voice's licence before publishing output |
| Qwen3-TTS | Apache-2.0 | 2–6GB + GPU for cloning | Cloning/expressive; GPU host only; consent rules apply |
| Whisper / faster-whisper / whisper.cpp | MIT | 0.5–1.5GB | Local STT |
| `lib/voice-local.js` (new) | repo MIT | negligible | Zero-dep client: health, TTS/STT, profiles, fallback, cache — integration wires it to `/api/voice/*` |

### Everything else already in the tree

`ws` (sockets), `node-cron` (scheduler), `p-queue` (concurrency caps),
`lru-cache`, `cheerio`/`jsdom`/`@mozilla/readability` (extraction),
`marked`, `zod`, `@modelcontextprotocol/sdk` — all MIT/Apache-class,
already installed. The honest "install list" for v5 is therefore:
**zero new npm packages**; optionally Fanboy/URLhaus list URLs in
`lib/browser.js` (integration's call) and Piper/Kokoro containers on
the VPS when hardware allows.

## Recommended stack, one screen

- **Altare 4GB:** core profile + Piper + Neon (or Turso) + Upstash
  Redis + B2 backups + DuckDNS → is-a.dev (DOMAIN_ROUTES.md) +
  cron-job.org heartbeat. Browser-worker only if in-agent Chromium is
  tight; Kokoro waits for 8GB.
- **8GB host:** full profile + Kokoro + Whisper-small + MinIO local +
  cloud DB as backup persistence + EU.org/Cloudflare when approved.
- **No VPS yet:** Render slim + cloud DBs + cloud browser keys +
  hosted voice (Deepgram). Protect SKY MD's shared Render hours.

## Integration handoff

- `lib/voice-local.js` is ready to wire: `createVoiceLocal()` →
  `tts/stt/health/status/voices`; env vars in its header. Suggested
  routes mirror docs/VOICE.md (`GET /api/voice/status` merge local +
  hosted, `POST /api/voice/tts|stt` with `provider:"local"` option).
  Local-first or hosted-first is Wali's call; local = no filter/no
  quota, hosted = better voices.
- No `package.json` change needed for anything in this file.
- Verify at signup: R2 card wall, B2 card, Koyeb card, Altare
  bandwidth cap, QStash retry counting.
