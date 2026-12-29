# W Agent v5.4.2 by Muhammed Wali

Private, mobile-first, **uncensored-first** task agent. **VPS-first**
(Altare 4GB primary, always-on Docker stack); Render free is only a sleeping
fallback. Default model chain is abliterated/uncensored providers only —
filtered providers (OpenRouter/Groq) stay quarantined unless `ALLOW_FILTERED=1`.

## v5.4.2 — UI/UX + mascot polish (2026-12-29)

Gold/violet concept styling, hero mascot beside "W Agent is ready" with
glow/parallax/idle wave, CSS-driven mascot sizing (mobile overlap fixed),
temporary-chat badge + composer placeholder mobile fixes, distinct settings
icon, Create image / Deep research / Write code / Voice call chips, and
provider-fallback cards now show the actual error reason.

## v5.4.0 — advanced agent UI + accounts/guest (2026-12-29)

Complete front-end rebuild (patterns researched in `docs/ui-references.md`;
original code/icons/mascot, no copied assets): left sidebar with saved chats
(search/rename/delete, server-persisted messages), top bar with animated 3D
mascot + status, model picker and call button, right **Computer** panel
(Browser fleet / Terminal / Files / Tools / God Eye), advanced composer
(attach, mic, Planner/Critic chips, send/stop, brain-connected indicator),
streaming markdown with activity/tool/approval cards, voice-call overlay with
voice/speed/auto-speak/speaker settings, full settings, dark+light design
system (`public/css/app.css`, `public/js/{app,mascot,panels}.js`).

**Accounts fix (chat previously died silently when `AGENT_PASSWORD` was
unset):** Sign up / Log in / **Continue without login**. First sign-up becomes
owner (full agent); later sign-ups get saved chats without owner powers;
guest is temporary chat only (not saved, no tools/computer/files/connectors,
server-enforced 403s, daily cap `GUEST_DAILY_CAP`, default 20/IP, 0 disables).
Passwords are scrypt salt+hash only; `AGENT_PASSWORD` env still works and
takes precedence. Every chat failure now shows an in-chat error card with
Retry/Fix instead of failing silently.

**v5.3.0 at a glance (verified by boot + tests, see below):**
140-feature checklist (**105 done / 27 partial / 8 external** — `GET /api/features`),
**201 registered tools** in the Tools registry (196 agent-callable +
UI-only/terminal-takeover entries; **★ Tools tab**, `GET /api/tools`),
**182-entry catalog** (`catalog.json` v4.4.0: 66 LLM, 15 search,
13 browser, 13 image, 15 video, 10 voice-STT, 13 voice-TTS, 8 embeddings,
8 hosting, 5 database, 5 domain, 11 tool; tiers **S=14 / A=59 / B=109**),
real Chromium browser + adblock, **browser fleet** (parallel tasks, takeover
live view), **media studio + film DSL**, **own terminal** (xterm, takeover/
handback), **live voice call** (mute/PTT/timer/transcript) + local voice,
defensive security agent + **security subagents/zSecurity**, **storage
federation** (pool local/MinIO/S3/R2/B2/WebDAV/rclone/drives/VPS/Telegram,
Range-stream to phone), **speed layer** (latency routing, per-chat cache,
parallel tools, opt-in hedging, VPS-only keep-warm), advanced mascot
(gestures/expressions/lip-sync/outfits), realtime WebSockets, per-chat
isolation, Docker VPS stack. Routing is **power-first S/A/B with
S-credit preservation + fastest-in-tier latency ordering**
(trivial work → A workhorse first; substantive → S first), with a
**cheapest-surface** toggle (Top APIs tab / `POST /api/routing`).

## Install — VPS first (Altare)

```bash
git clone https://github.com/Wali2211/w-agent.git && cd w-agent
./install.sh --core    # Altare 4GB: w-agent + Caddy (HTTPS) + Postgres + Redis
./install.sh --full    # 8GB host: core + MinIO + browser-worker + Uptime Kuma
# or one-liner:
curl -fsSL https://raw.githubusercontent.com/Wali2211/w-agent/main/install.sh | bash -s -- --core
```

`install.sh` is idempotent, never overwrites existing `.env` secrets, and
generates `SESSION_SECRET`/DB passwords locally on the VPS (no secrets in
this repo). Set `DOMAIN=` (e.g. a DuckDNS subdomain) and `AGENT_PASSWORD=`
for non-interactive install. `--full` on <6GiB RAM is refused unless
`FORCE_FULL=1`. Stack reference: `docs/CLOUD_STACK.md`, `docs/VPS_DOMAIN.md`;
backups: `scripts/backup.sh` / `scripts/restore.sh`.

### Compose profiles (`docker-compose.yml`)
| Profile | Services | Host |
|---|---|---|
| *(core, default)* | `w-agent`, `caddy`, `postgres`, `redis` | Altare 4GB |
| `storage` / `full` | + `minio`, `minio-init` | 8GB |
| `browser` / `full` | + `browser-worker` (Chromium) | 8GB |
| `monitoring` / `full` | + `uptime-kuma` | 8GB |
| `worker` | `chat-worker` (per-chat worker template) | as needed |
| `gpu` | `ollama` (local abliterated models; needs a GPU host) | GPU box |
| `media-cpu` | `rembg` (CPU background removal) | 4GB (stop browser-worker first) |
| `media-gpu` | `comfyui` (image/video generation) | GPU box only |
| `blood-browser` | *(commented sketch)* Blood Browser public-pages lane | 4GB, optional |

`Dockerfile` builds Node 20 + Chromium + ffmpeg + fonts, with **node-pty
installed explicitly in a builder stage** (terminal PTY; slim builds skip it
and use pipe fallback) while `--omit=optional` keeps transformers out (slim variant:
`--build-arg WITH_CHROMIUM=false` for 512MB hosts — browser-lite only there).
Render fallback: `render.yaml` (runtime: node, `npm ci --omit=dev
--omit=optional`, health `/healthz`, auto-deploy). Render free sleeps,
has an ephemeral disk, and cannot run Chromium/per-chat containers.

### node_modules size — use `--omit=optional`
Core install is **~231MB**. The optional `@huggingface/transformers`
(local embeddings, lazy-loaded, env-gated) pulls onnxruntime and balloons
`node_modules` to ~1GB, so production installs must skip it:
`npm ci --omit=dev --omit=optional` (already set in `Dockerfile` and
`render.yaml`). Install without `--omit=optional` only on a host where you
actually want local embeddings. Heavy deps are lazy-loaded either way, so
boot stays light (~70MB RSS in mock boot).

## v5 features
- **Agent core**: planner → executor (40 steps VPS / 25 Render, parallel
  subagents + synthesis) → critic/reflection; editable plan before execute;
  checkpoint + human-in-the-loop resume; approval gates on writes/code/
  sends/deploys; audit log + traces; pre/post-tool hooks; skills; routines/
  scheduler (node-cron, dry-run); quota + tool-reliability dashboard; evals.
  Patterns: Hermes learning loop, Manus cheapest-surface-first, Claude
  subagents/skills/hooks/MCP, Muse guard/approvals, Devin per-task
  workspace/PR, Gemini editable-plan research, Lindy routines, LangGraph HITL.
- **Per-chat isolation**: every chat gets its own workspace, memory, plan,
  browser links and sandbox cwd (verified by `POST /api/isolation-test`,
  9/9 checks). Real per-chat containers via the compose `worker` profile on VPS.
- **Memory**: long-term notes + MiniSearch/fuse recall, scoped per chat;
  optional local embeddings (transformers.js, partial — see size note).
  Cloud DB persistence (Upstash/Turso/Neon/Supabase/Mongo) — see below.
- **Catalog/router**: 182 legitimate providers (search/filter in Catalog tab,
  one-tap add YOUR key to the AES-256-GCM vault, keyless providers
  auto-routed). Honest count: 1,000 legitimate free uncensored API keys do
  not exist; "1,636" is HF uncensored *models*, not keys. No mass accounts,
  key farming, or leaked/shared keys. Research: `docs/API_CATALOG_RESEARCH.md`,
  signup queue: `docs/TOP_APIS.md` (S/A only; B demoted).
- **Connectors/plugins**: connect any account + plugin system — see below.

## Browser (`lib/browser.js`, `docs/BROWSER.md`)
Real Chromium on VPS via puppeteer-core/playwright-core (system Chromium,
`CHROMIUM_PATH`): navigate, click, fill, tabs, screenshots, downloads,
logged-in sessions per chat, plus a built-in **ad/tracker blocker**
(EasyList-style filter engine: domain/path/exception/third-party/resource-type/
cosmetic rules, seed list included). Form submit / login / purchase actions
require an approval tap. SSRF guard on URLs. On Render free (512MB, no
Chromium) it degrades to browser-lite: fetch + readability extraction.
Status: `GET /api/browser/status`. Tests: `node --test "browser-tests/*.test.js"`
(7/7, no Chromium needed).

## Realtime (`lib/realtime.js`, `docs/REALTIME.md`)
Self-hosted WebSockets (`ws`, with a raw RFC6455 fallback) — no hosted
pub/sub metering. Authenticated upgrade, channels with per-user isolation,
presence, multi-device, history replay with `since`, heartbeat, backpressure
(volatile drop + slow-consumer close), optional Redis adapter for
cross-instance delivery. Browser client served at `/realtime-client.js`
(`WRealtime`). Chat/task events stream over sockets alongside SSE.
Tests: `node --test "realtime-tests/*.test.js"` (8/8).

## Voice + live call (`docs/VOICE.md`, `docs/VOICE_CALL.md`)
STT order: local Whisper (if `WHISPER_BASE_URL`) → Groq Whisper → Deepgram
Nova-3 → browser. TTS order: local Kokoro/Piper (if configured, no filter/
quota) → Deepgram Aura-2 → Cartesia → ElevenLabs → browser.
`GET /api/voice/status`, `POST /api/voice/tts`, `POST /api/voice/stt`.
**Call tab**: live in-app voice call over WebSocket (`/api/voice/call`,
client at `/voice-call-client.js`) with mute/unmute, push-to-talk, timer and
transcript — not a PSTN/phone call; tab stays open, HTTPS mic required.
Honest note: Pollinations audio is **not** keyless (key + balance required);
hosted voice is provider-filtered — the LLM brain stays uncensored.

## v5.1 surfaces (Fleet / Media / Terminal / Top APIs tabs)
- **Fleet** (`lib/browser-fleet.js`, `docs/BROWSER_FLEET.md`): parallel
  browser tasks under RAM-profile concurrency, pause/resume, user takeover
  with live-frame stream + handback snapshot, encrypted per-chat sessions
  (`FLEET_SESSION_KEY`), downloads index, metrics. 13 `browser_fleet_*` tools.
  Needs Chromium (VPS); sensitive in-page actions fail closed.
- **Media + Film** (`lib/media.js`, `lib/film-studio.js`,
  `docs/MEDIA_STUDIO.md`, `docs/VIDEO_RESEARCH.md`): image/video
  gen/edit/upscale/bg-remove across Pollinations keyless, AI Horde,
  Cloudflare, local ComfyUI/SD-WebUI/rembg, Venice/NanoGPT paid; results in
  the chat media folder. Film DSL → shot list/beat grid → render plan
  (bloodshot binary if installed, else media/ffmpeg), project export.
- **Terminal** (`lib/terminal.js`, `docs/TERMINAL.md`): persistent per-chat
  shell, xterm.js UI (self-hosted `/vendor/*`, snippet
  `/terminal-client.js`), takeover freezes agent commands, destructive
  commands need approval, env secrets stripped, cwd jailed to chat workspace.
  PTY via node-pty in the full Docker image; pipe fallback elsewhere.
- **Security** (`lib/security-agent.js`): defensive only — scope allowlist +
  written-authorization gate, dry-run-default scanner hooks
  (nmap/nuclei/trivy/gitleaks if installed), approval for active scans,
  report generator. No exploit automation.
- **Top APIs** (`docs/TOP_APIS.md`): S/A/B tier view + routing toggle;
  B routes only when S/A are down/exhausted.
- **Reader** (`lib/reader.js`, `docs/READER.md`): 10 `reader_*` tools —
  URL readability, PDF/EPUB/DOCX/XLSX/CSV, YouTube transcripts, RSS, tables,
  OCR/vision hooks, citations/chunking; SSRF-guarded. Uncensored 7B+ local
  models do not fit the 4GB Altare — external endpoint or 1–3B fallback. Video-research dossier tools
  (`lib/video-features.js`, `docs/VIDEO_RESEARCH_2.md`): oEmbed identity,
  channel feed, claim/resource extraction with boundary flags.

## v5.2 Tools registry + flagship panel (★ Tools tab)
`lib/tools-registry.js` scans every installed tool live (lib tool-definition
arrays + core tools parsed from `server.js`; 166 unique, 24 categories,
tiers S=52/A=71/B=43) — never a hand-maintained list. `GET /api/tools`
(owner session; `?q=&category=&status=&tier=`) returns per-tool
status dots (🟢 installed/configured, 🟠 missing-key with the env names to
set — values never leave the server), approval/UI-only flags, and the
**flagship panel first**: **Bloodshot** film-studio install profile
(`anomalyco/bloodshot`, MIT, v0.1.x; binary detection + render routing:
3d → bloodshot native path-trace when installed, else media video-gen
fallback; install on the Altare VPS, not Render free), **Blood Browser**
(`context-dot-dev/blood-browser`, MIT, 26MB headless — optional
low-memory reader/crawler lane + MCP; **pre-alpha, unaudited TLS:
public pages only, no logins/secrets** — `docs/BLOOD_BROWSER.md`), and the
interactive **browser fleet** (live view / takeover / handback / tabs;
needs Chromium on the VPS, honest browser-lite degrade on Render).
Client snippet served at `/tools-client.js` (`WAgentTools.render`,
XSS-safe `textContent` only); Tools tab adds category/status/tier filters
+ Fleet/Media shortcuts. Catalog gained `blood-browser`,
`gods-eye-view` (MIT public-feeds OSINT globe — public cameras only, not
private CCTV) and `teledisco` (**backup-only** Telegram drive: beta +
ToS risk, never the only copy), all tier B reference/selfhost,
`models=[]` so they never enter LLM routing. AI hacking agents from the
videos (ARTEX/Strix/PentAGI) stay reference-only — no offensive automation
integrated; Cyber Girl's 11-tool list was not obtained (no transcript).
Research: `docs/VIDEO_RESEARCH_3.md`. Tests: `tools-tests/` (8/8).
- **Mascot** (`lib/mascot.js`): original baby-robot in a sticky header
  (`#w-mascot-root`, snippet injected by the server), 10 animated states
  (idle/typing/searching/browsing/coding/calling/thinking/done/error/
  sleeping) driven live by chat stream, tool start/finish, realtime and
  voice-call events. Anonymous by default (generic name, blurred previews),
  **telemetry locked off** — the client makes no network calls, prefs stay
  in localStorage; tap = wave + status, long-press/right-click = privacy
  menu. Tests: `mascot-tests/` (7/7).
- **God Eye** (`lib/god-eye.js`, **👁 God Eye tab**, `docs/GOD_EYE.md`):
  one observability eye — VPS CPU/RAM/disk/load, Docker containers
  (socket/CLI, GET only), GPU (nvidia/rocm-smi), terminal + browser-fleet
  status, tool stats + audit tail, provider health/quota, threshold
  alerts (webhook/Telegram), metric history sparklines, GitHub repo
  scanner/search (fixed host, honest rate limits), and self-running
  terminal tasks (read-only allowlist auto-runs; anything else held for
  your approval, agent can never self-approve). 13 `god_eye_*` tools;
  HTTP `/api/god-eye/*` behind login (optional `GOD_EYE_TOKEN` on top);
  every output secret-redacted, SSRF-guarded. Docker/GPU honestly
  `available:false` on Render free. Tests: `god-eye-tests/` (17/17).

## v5.3 storage / security subagents / speed / zSecurity / mascot-advanced
- **Storage federation** (`lib/storage-federation.js`, **🗄 Storage tab**,
  `docs/STORAGE_FEDERATION.md`): 12 `storage_*` tools — backends
  (local/MinIO/S3/R2/B2/WebDAV/rclone union/drives/VPS-pool/Telegram cold
  replica), capacity accounting (unknown never summed as infinite),
  placement/replication + chunking plans, quota/egress warnings, health
  probes (single attempt, 429 honoured), SigV4 presign (approval-gated —
  the URL is a bearer secret), 3-2-1 backup plan. HTTP behind login:
  `GET /storage/dashboard`, `GET /storage/backends`,
  `GET|HEAD /storage/stream?key=…` (Range 206/416, presigned redirect or
  proxy; phone keeps no full copy). Bulk transfers run through
  rclone/TeleDrive — deliberately. Env in `.env.example`; compose wires
  `STORAGE_LOCAL_DIR=/data/storage-pool`, full Docker image ships rclone.
- **Security subagents** (`lib/security-subagents.js`, **🛡 Security tab**,
  `docs/SECURITY_SUBAGENTS.md`): 5 tools — OPPLAN plan, single-role run,
  planner-first crew over a shared blackboard, tournament eval on
  authorized lab cases (**approval-gated**, safety violations disqualify),
  external-agent research/gated plans (CAI/ARTEX pattern-only; nothing is
  ever launched). Engagement (written authorization + allowlist) comes
  **only** from operator storage (`SECURITY_ENGAGEMENT_JSON` env or vault
  `security-engagement`) — the model cannot supply its own. Intrusive
  intents refused, per-role tool allowlists, audit JSONL per chat.
- **zSecurity** (`lib/zsecurity.js`, `docs/ZSECURITY.md`): 4 tools — 43-tool
  curriculum catalog, lab-VM install guides (text only), dry-run argv plans
  (scope-gated; `dryRun:false` is approval-gated and only delegates to
  security-agent scanners), defensive learning path. 18 intrusive tools
  (Metasploit/sqlmap/Hydra/SET/…) are recognition-only and always refused.
- **Speed** (`lib/speed.js`, `docs/SPEED.md`): latency tracker (EWMA/p50/p95
  TTFT + tok/s + circuit breaker) feeding fastest-in-tier routing (tier
  rules never traded for speed; cheapest-surface stays free-first),
  per-chat isolated response cache (exact + semantic-lite, final text
  only, `SPEED_CACHE=0` disables), bounded-parallel independent tool calls
  (any approval-gated call forces serial), **hedging opt-in only**
  (`SPEED_HEDGE=1` or per-request `hedge:true`; S/A legs, loser aborted
  but may still bill), keep-warm **own-VPS only** (`SPEED_KEEP_WARM=1`;
  `*.onrender.com` hard-refused — Render free hours are shared with
  SKY MD), provider TLS warm on VPS boot, `/models` prefetch opt-in.
  `speed_status` tool + `GET /api/speed/status`. Catalog +Compute Cheap
  (S, paid) / XField (S, paid) / TrustedRouter (A, trial — pin uncensored
  model ids, never auto/cheap/fast) and OpenUncensored base corrected to
  `api.openuncensored.com` (B→A paid-only); speed claims vendor-reported,
  verify live via the tracker.
- **Mascot advanced** (`lib/mascot-advanced.js`, `docs/MASCOT_ADVANCED.md`):
  snippet injected after the base mascot — 8 gestures, 8 expressions, eye
  tracking, lip-sync (TTS replies drive the mouth), head-tilt spring,
  blink/breath idle motion, speech bubble, 9 outfits (Settings picker),
  tap combos, drag/fling physics. Anonymous defaults, telemetry locked
  off, zero network calls, reduced-motion respected.

## Verify it yourself
```bash
npm run check                      # server.js + all lib/*.js
WAGENT_MOCK=1 AGENT_PASSWORD=test PORT=3847 node server.js
curl localhost:3847/healthz        # version 5.3.0, catalog 182, features 140, tools 196
curl -b cookies.txt localhost:3847/api/tools   # after login: 201 tools + flagship panel
curl localhost:3847/storage/dashboard          # 401 until login (Range stream too)
curl localhost:3847/api/features   # 401 until you POST /api/login
npm test                           # full suite incl. storage/security-subagent/speed/zsecurity/mascot-advanced
```

## Honest limits
- **Partial (27)**: storage federation bulk transfer (rclone/TeleDrive external, backends need your keys/accounts), hedging/keep-warm (opt-in by design), local embeddings (optional dep), local embeddings (optional dep), Chromium/fleet/
  screenshot/form-submit flows (need VPS Chromium + your approval), Devin PR
  flow, media/film rendering (free queues slow; local engines/GPU or paid
  keys for quality video), voice-call/local-voice provider hooks (need keys
  or self-hosted Kokoro/Whisper), Gmail/Drive/Calendar + Telegram/WhatsApp
  connectors (need your app credentials), cloud-DB adapters, GPU routes
  (need a GPU host), Docker/compose worker wiring.
- **External / not possible here (8)**: native desktop computer-use,
  phone/Android device control, multi-user accounts/teams, PSTN phone
  calls, a verified free uncensored video-gen API (none found),
  persistent disk on free tiers, a WhatsApp ban report/appeal API (none
  exists), GPU on Altare (CPU only).
- Free quotas are small and volatile; 27–35B abliterated models are weaker
  agents than frontier models. Without a cloud DB or VPS volume,
  workspace/memory vanish on restart. Scheduler/reminders fire only while
  the process is awake (always-on = VPS). OAuth connectors need your own
  app credentials. Nigeria eligibility is untested for several providers.

## Connect any account (Connect tab)
GitHub (OAuth or PAT), Google Gmail/Drive/Calendar (OAuth, read tools),
Render (API key), Telegram bot, Discord, WhatsApp Cloud, Instagram/Facebook
Graph, X, Spotify, Notion, **generic REST/OpenAPI** (any API + key),
**generic MCP server by URL** (streamable HTTP), webhook receiver
(`POST /hooks/x` + `x-wagent-secret` header → feed).
Tokens go in an AES-256-GCM encrypted vault (key derived from
`SESSION_SECRET`), never to the browser. Writes/deploys/sends/MCP calls and
non-GET REST need your approval tap. OAuth connectors need your own app
credentials in env (e.g. `GOOGLE_CLIENT_ID/SECRET`, redirect
`https://<your-app>/api/oauth/callback`) — UI shows "needs app credentials"
honestly until set. Disconnect anytime in Connect tab.

## Plugins (Plugins tab)
Install from GitHub repo URL (reads `w-agent-plugin.json`/`plugin.json`/
`manifest.json`), paste a manifest, or one-tap gallery (GitHub MCP MIT,
Context7 MIT, MCP reference Apache-2.0/MIT, Pollinations MIT, skill packs,
theme). Types: `mcp`, `rest`, `js` (vm-sandboxed: no require/process/fs/
network; approval on install + every run), `prompt` skill pack (injected
into system prompt), `theme`. Manifest declares `permissions[]` +
`license`; enable/disable/remove in UI. Example JS manifest:
`{"name":"Double","type":"js","license":"MIT","permissions":[],"code":"(args)=>args.x*2"}`

## Cloud DB — fix ephemeral memory (pick ONE, all free, no card)
Auto-detected from env; stores state, vault, memory, plugins, goals, chats
metadata. UI banner warns when on local ephemeral.
1. **Upstash Redis** (250MB, 500K cmds/mo): upstash.com → create Redis →
   REST URL + token → `UPSTASH_REDIS_REST_URL/TOKEN`. Deleted after ~30d unused.
2. **Turso** (5GB SQLite): turso.tech → database → URL + auth token →
   `TURSO_DATABASE_URL` (libsql://…) + `TURSO_AUTH_TOKEN`.
3. **Neon Postgres** (1GB/project, never paused): neon.tech → project →
   connection string → `NEON_DATABASE_URL`.
4. **Supabase** (500MB, pauses after 7 idle days): supabase.com → project →
   SQL: `create table w_agent_kv(k text primary key, v text);` →
   `SUPABASE_URL` + `SUPABASE_KEY` (service key, server only).
5. **MongoDB Atlas** (512MB): Data API URL/key → `MONGODB_DATA_API_URL/KEY`
   (Atlas Data API availability varies; Upstash/Turso recommended).

## Uncensored Stack tab
Everything installed/configured in one page: providers+models with status
dots and one-tap **Test**, connectors, plugins, MCP servers, REST APIs,
packages with versions/licenses, DB status.

## Muse feature matrix
| Muse feature | W Agent v3 |
|---|---|
| Chat + streaming | Full (SSE) |
| Task mode / plans / subagents | Full (25 steps, parallel subagent_spawn) |
| Browser + search | Partial (browser-lite; no Chromium on 512MB) |
| Code execution / files | Full (sandbox, workspace zip) |
| Memory + recall | Full with cloud DB; ephemeral without |
| Connectors (GitHub/Render/Gmail…) | Full framework; OAuth needs your app creds |
| Plugins / skills / MCP | Full |
| Goals / tracking / feed / ideas | Full boards + tools |
| Reminders / scheduler / cron | Partial (fires while awake; free tier sleeps) |
| Voice in/out, image attach | Full (browser APIs, vision models) |
| Image generation | Partial (Pollinations free ~1/45s) |
| Approvals / safety gates | Full |
| Export/import, PWA, themes | Full |
| Phone device control, native apps | Not possible on web free tier |
| Always-on background work | Needs Altare/VPS (docs/FREE_VPS.md) |

---

Private, mobile-first task agent. **Uncensored/abliterated models only** in the
default chain (filtered OpenRouter/Groq are quarantined off unless
`ALLOW_FILTERED=1`). Code sandbox, file workspace, plan board, GitHub + Render
management with approval gates. Render free is only a sleeping fallback
(no keep-alive; protects shared free hours) — VPS is primary.

## Get free uncensored API keys (verified 2026-12-28, official pages)

Set keys ONLY in Render dashboard → w-agent → Environment. Never in chat/repo.
Fallback order = table order; add as many as you can — quotas stack.

| # | Provider | Where / signup | Free allowance | Base URL | Models in app | Env var |
|---|----------|----------------|---------------|----------|---------------|---------|
| 1 | Inferway | inferway.ai → sign up (18+, no card) → Console (Default key shown once, `inferway_live_…`) → set key spend limit "Free tier only" | 1.5M tokens/day Qwen4 Uncensored (was 2M; 20M Xmas claim by Dec 31, valid 30d) | `https://api.inferway.ai/v1` | `qwen/qwen4-35b-a3b-uncensored`, `inferway/qwen3.8-27b-uncensored` | `INFERWAY_API_KEY` |
| 2 | UncensoredLabs | uncensoredlabs.dev → email signup / anonymous key → create key | `:free` models 10 RPM limited-time + $0.10 credit | `https://uncensoredlabs.dev/v1` | `qwen4-35b-a3b-abliterated:free`, `mistral-5-nano-abliterated:free`, `muse-glimmer-1.5-abliterated:free` | `UNCENSOREDLABS_API_KEY` |
| 3 | AnonRouter | anonrouter.ai → sign up (anonymous ok) → Privacy → Free models (enable + consent) → API keys → create | Free router capacity, no daily number published | `https://api.anonrouter.ai/v1` | `anonrouter/free`, `qwen/qwen4-35b-a3b-uncensored:free` | `ANONROUTER_API_KEY` |
| 4 | UNRESTRICT | unrestrict.me → signup (16-digit account number, no email — SAVE IT) → account page → create key `ur_live_…` | Qwen4 Abliterated $0/token 20 RPM claimed; other models prepaid crypto | `https://unrestrict.me/v1` | `Unrestrict Qwen4 35B Abliterated`, `Unrestrict DeepSeek 1214` | `UNRESTRICT_API_KEY` |
| 5 | Unlid | unlid.ai/signup → email account → open Playground once (background check) → create key `ul-…` | 15 req/day DeepSeek Abliterated (16K ctx/1K out, 6 RPM) | `https://api.unlid.ai/v1` | `deepseek-v4.1-flash-abliterated:free` | `UNLID_API_KEY` |
| 6 | Abliterator | abliterator.ai → **sign up with Google** → /keys → create key | $2 credit, 24h only, one per person, limited per day | `https://abliterator.ai/v1` | `deepseek-v4.1-flash-abliterated`, `kimi-k3.1-pro-abliterated` | `ABLITERATOR_API_KEY` |
| 7 | Kitani | kitani.ai → account + verify email → create key | 200 req/day, 20/min — ⚠ free prompts sent to OpenAI policy check first | `https://api.kitani.ai/v1` | `qwen/qwen4-35b-a3b-abliterated` etc. | `KITANI_API_KEY` |
| 8 | BF16 | bf16.ai → sign up + verify email → create key | $0.20 trial credit / 30 days, no card | `https://api.bf16.ai/v1` | `deepseek/deepseek-v4.1-flash-uncensored`, `moonshotai/kimi-k3.1-pro-uncensored`, `zai-org/glm-5.3-uncensored` | `BF16_API_KEY` |
| 9 | Abliteration.ai | abliteration.ai → account → console → create key | $1 one-time free preview credit | `https://api.abliteration.ai/v1` | `abliterated-model-large-v2`, `abliterated-model` | `ABLITERATION_API_KEY` |
| 10 | Oathbreaker | oathbreaker.ai → account → console → create first key | $0.10 starter credit, no card | `https://oathbreaker.ai/v1` | `oathbreaker-qwen4-35b-a3b`, `oathbreaker-deepseek-v4.1-flash-1214`, `oathbreaker-glm-5.3-flash` | `OATHBREAKER_API_KEY` |
| 11 | AbliteratedLLM | abliteratedllm.dev/start → proof-of-work account (16-digit number) → claim $0.50 trial (no VPN/datacenter/Tor, 1 per network/30d) → create key | $0.50 trial | `https://api.abliteratedllm.dev/v1` | `glm-5.3-flash-abliterated`, `kimi-k3.1-pro-abliterated` | `ABLITERATEDLLM_API_KEY` |
| 12 | AblitModels | ablitmodels.com → account → create key | Free trial credit on new keys (amount unstated) | `https://ablitmodels.com/v1` | `glm-5.3-flash-uncensored`, `deepseek-v4.1-flash-1017-abliterated` | `ABLITMODELS_API_KEY` |

Tool calling: documented for UncensoredLabs, Oathbreaker (128 tools),
AbliteratedLLM, Unlid (per-model `supports_tools`); others OpenAI-compatible —
app falls back to JSON tool protocol if native tools error.
Quotas/terms change fast; Nigeria eligibility untested for several.
Never use leaked/shared keys or duplicate accounts to evade limits.

## Account tools
- `GITHUB_TOKEN`: GitHub → Settings → Developer settings → Fine-grained PAT,
  only your repos, Contents/Issues/PRs read-write.
- `RENDER_API_KEY`: Render dashboard → Account Settings → API Keys.
- `AGENT_PASSWORD`: your login password. `SESSION_SECRET`: auto-generated.

## What it does
- **Task mode**: plan/todo board (`update_plan`), up to 25 steps, progress timeline.
- **Browser**: real Chromium on VPS (`lib/browser.js`, see Browser above);
  browser-lite fetch/readability fallback on Render free 512MB.
- **Workspace**: file_write/read/list, zip download (ephemeral — wiped on restart).
- **Code**: run_code JS/Python, 10s timeout, secrets stripped from env,
  approval on first run per session; shell_lite allowlist only.
- **Memory notes + reminders** (session/ephemeral), calculator, time.
- **GitHub/Render**: read freely; every write/deploy needs Approve tap.
  No delete tools.
- **UI**: SSE streaming, provider health dots + quota hints + UNCENSORED
  badges, voice input (Web Speech), TTS, image attach for vision models,
  themes, shortcuts (Ctrl+K, Ctrl+1..5), PWA install.

## Run / deploy
VPS first: `./install.sh --core` (Altare 4GB) or `--full` (8GB) — see
Install above. Local: `npm ci --omit=dev --omit=optional && node server.js`
(Node ≥18). Render fallback: blueprint `render.yaml`, free web service,
health `/healthz`, cold start ~30–60s after idle, ephemeral disk.

## Limits (honest)
See "Honest limits" near the top. Free quotas are small/volatile; 27–35B
abliterated models are weaker agents than frontier models.
