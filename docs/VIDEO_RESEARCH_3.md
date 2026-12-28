# Video Research 3 — 5 videos identified + Tools Registry

Checked 2026-12-29 (WAT). Identification: **one oEmbed attempt per video**
via `lib/video-features.js` `fetchOembed` — all 5 succeeded, **no 429**
(including the `Z3rKyVfNsjQ` repeat that was rate-limited in
`VIDEO_RESEARCH_2.md`). Descriptions/back-catalogues via public search.
**Transcripts: not obtained** — `lib/reader.js` `youtubeTranscript` was
tried once per video and its SSRF guard blocked all five in this sandbox
(`www.youtube.com` resolves to a private-range IP here). The guard was
**not** bypassed; re-run transcripts on the VPS where DNS is normal.
Claims below are creators'/vendors', verified against repos/docs where
possible; star/benchmark numbers are dated snapshots. Legit/defensive only.

| Video | Title | Channel |
|---|---|---|
| `G9gJCJIfSD0` | Watch LIVE CCTV, Street Traffic, Planes & Ships From 1 Free Screen | zSecurity (`@zSecurity`) |
| `a2yueEeZ3Uw` | I Tested 4 AI Hacking Agents to Find the Best One | h4ck0rman (`@h4ck0rman`) |
| `mV2CyaFbVIQ` | Nunca Mais Compre um HD ou SSD antes de ver isso! (De Graça) ADEUS, GOOGLE DRIVE! | Xerife Tech (`@xerifetech`) |
| `RMlQqNgSdw4` | Blood Browser: A Whole Browser in Just 26 MB | Panda Making Money (`@PandaMakingMoney`) |
| `Z3rKyVfNsjQ` | 11 Crazy AI Tools That Are Changing Hacking Forever | Cyber Girl (`@CyberGirlYT`) |

---

## ★ Flagship first (Wali: "install the blood browser make it very interactive")

Two different "Blood" projects — do not conflate them:

1. **Bloodshot** (`anomalyco/bloodshot`, **MIT**, v0.1.x, targets Blood
   0.0.23, no backward-compat promise before 1.0) — code-first **film
   studio**: 3D/path-tracing/simulation/2D/compositing/editing/sound in
   one codebase, each film compiles to a ~5 MB native binary, deterministic
   per-frame render, CPU frame QA before rendering. Signed CLI builds for
   **Linux x86_64** + macOS arm64 (`curl -fsSL
   https://anoma.ly/release/bloodshot/cli/stable/install | sh`, verify per
   README; or `brew install anomalyco/tap/bloodshot`). W Agent already has
   the profile: `lib/film-studio.js` DSL + `film_parse/plan/render/export`
   work keyless today; **render routing** = 3d → bloodshot binary when
   installed, else `media video_gen` fallback; 2d/text/image → media
   image_gen + ffmpeg; audio → ffmpeg mix; assembly → ffmpeg concat/xfade.
   **Install target = the Altare 4GB VPS (Linux x86_64)**, not Render free.
2. **Blood Browser** (`context-dot-dev/blood-browser`, MIT — video 4
   below) — 26 MB headless **browser**. Optional low-memory reader/crawler
   lane; pre-alpha + unaudited TLS ⇒ public pages only, never logins/secrets.

**Interactive fleet UI is the other flagship half**: `lib/browser-fleet.js`
live view (screenshot stream during takeover), `browser_fleet_takeover` /
`browser_fleet_user_action` / `browser_fleet_handback`, pause/resume,
`browser_tabs`/`browser_snapshot`/`browser_screenshot`, RAM profiles
(2gb=1 browser/3 tabs … 4gb=2/6, 16gb=6/24). Needs Chromium on the VPS
(`CHROMIUM_PATH`); on Render-free it honestly degrades to browser-lite.

Both are surfaced first in the new Tools Registry (below):
`uiData().flagship = { profile: {bloodshot, bloodBrowser, host}, tools }`
with live status dots, binary/VPS/Chromium detection, install commands and
render routing; 18 flagship tools carry `flagship:true` / ★ in the UI.

---

## 1. `G9gJCJIfSD0` — zSecurity, God's Eye View

Install/configure walkthrough of **God's Eye View** (installer:
`github.com/z00z/GEV-installer` per the zsecurity.org companion post,
2026-10-29; educational/permission disclaimer in description).
Channel: ethical-hacking training, ~667K subs / 370 videos (Dec 2026
snapshots); recent arc is AI-agent hacking (Hermes/OpenClaw malware
detector, uncensored local AI, "AI Changed Hacking"), plus this OSINT one.

Verified: upstream `bilawalsidhu/gods-eye-view` is **MIT**, CesiumJS 3D
globe over **public** feeds — OpenSky/adsb.lol flights, AIS ships,
CelesTrak satellites, USGS quakes, municipal/traffic public cameras,
NASA FIRMS fires, Launch Library 2. "No keys to start" is **mostly true**:
~10/13 layers keyless; photoreal 3D tiles need a Google/Cesium-ion key,
global AIS needs a free AISStream key, voice control needs an OpenAI
Realtime key. Some traffic/camera-pose layers are simulated/estimated and
labelled as such; terrestrial AIS goes quiet mid-ocean. It is **not**
private-CCTV access — public cameras only, and upstream refuses
person-search/face-recognition features. W Agent take: legitimate OSINT
panel candidate (public-data globe) + a model for layer/auth honesty
(🟢 keyless / 🟡 free key / 🔴 metered) — same status-dot idea the Tools
Registry now uses. Do not market it as surveillance of private cameras.

## 2. `a2yueEeZ3Uw` — h4ck0rman, 4 AI hacking agents tournament

ARTEX vs Strix vs Decepticon vs PentAGI, same model (DeepSeek Flash 4.1),
18 easy (DVWA) + 18 medium (filtered) + 10 hard custom challenges.
Reported result (video + independent write-up, 2026-12-26): **Strix won
accuracy** (9/10 hard, ~$3), **ARTEX won speed/cost** (18/18 easy in
3m35s, 8/10 hard, $1.77), Decepticon 6/10, PentAGI 6/10 and timed out on
easy. Caveats: single run, creator-built challenges, one cheap model —
architecture rankings will move with model/budget; benchmark ≠ real-world
safety. Context that matters more: ARTEX/PentAGI-class agents are already
reported in real intrusions (FBI/Canadian advisories, Dec 2026), ARTEX's
original repo was withdrawn and copied widely. **W Agent boundary
(unchanged): none of these get integrated as attack automation.**
Legitimate extraction is defensive: tournament-style eval harness for
W Agent's own `security-agent.js` (same model/targets/scoreboard on
authorized lab targets), cost-per-task + time-to-complete reporting,
hint/approval gates, and detection content (what agent traffic looks like
in logs). Decepticon patterns were already mined in `VIDEO_RESEARCH.md`.

## 3. `mV2CyaFbVIQ` — Xerife Tech, TeleDisco "unlimited" Telegram drive

Portuguese tutorial: mount Telegram as a Windows virtual drive
(Xerife TeleDisco; English fork Tele2Drive, macOS port, Teldra for
Linux/Windows). Mechanism verified: files become messages in a private
channel of **your own** account; >2 GB files are split; optional
client-side AES-256; displayed "1 PB" is **cosmetic**, not a Telegram
allocation. Claim check: "unlimited/free, goodbye Google Drive/SSD" is
**misleading as primary storage** — beta software (uploads can lag behind
Explorer's "done", deletes sync both ways, lose the Telegram account =
lose the drive), unofficial-client/ToS risk if abused as a bulk dump,
shared API keys get rate-limited (use your own Telegram app key).
Legitimate use: encrypted **secondary** copy of non-critical archives,
tested with losable files first. W Agent take: optional backup lane
documentation only — never the only copy of sessions/memory; proper
backups stay VPS disk + export. Do not build account-farming or
ToS-evading storage on top of it.

## 4. `RMlQqNgSdw4` — Panda Making Money, Blood Browser

Channel is normally make-money/AI-tools affiliate content (OpenClaw
alternatives, free agent models, creator tools) — treat its framing as
discovery, verify at source. Source verified: **Blood Browser**
(`context-dot-dev/blood-browser`, **MIT**, created 2026-12-25) is a real
from-scratch headless browser in the Blood language — own HTML/CSS/layout/
JS engine, **one 26 MB file, no Chromium**, HTML/Markdown/JSON/screenshot/
PDF output, Playwright/Puppeteer via CDP, Selenium via WebDriver, built-in
**MCP server**. Vendor benchmark (933-page crawl: 29 MB vs Chromium's
1,011 MB; ~4× faster) is the maker's own, biggest on light pages, Chrome
wins some heavy sites — **not independently reproduced here**. Hard
caveats from the project itself: pre-alpha, several releases/day, **TLS
unaudited, no security audit — keep secrets/passwords out**, no audio/video
playback, identifies itself (bot-blocked sites stay blocked), Linux
x64/Arm64 + macOS Apple silicon only.
W Agent take (flagship-adjacent, see top): strong candidate for a
**low-memory public-page reader/crawler lane** on the 4GB VPS beside the
Chromium fleet (`npx -y @context-dot-dev/blood-browser markdown <url>`,
Node 20+), and its MCP mode fits W Agent's connector model. Fleet/Chromium
remains the logged-in, interactive, takeover path. Pin a version, sandbox
it, public pages only until audited.

## 5. `Z3rKyVfNsjQ` — Cyber Girl, 11 AI hacking tools (repeat, now identified)

oEmbed succeeded this time: **"11 Crazy AI Tools That Are Changing Hacking
Forever" — Cyber Girl (`@CyberGirlYT`)**, the cybersecurity/OSINT channel
of the Hackers Legacy network (ethical hacking, digital investigations,
privacy, practical guides; stated scope: authorized labs/defensive use).
**The actual list of 11 was not obtained** (no transcript — see header;
search results for similar titles belong to other channels and were not
attributed to this video). Nothing about its contents is guessed here.
Re-run recipe: on the VPS, `reader_youtube_transcript` → `video_dossier`
→ verify each named tool (licence/activity/legitimacy) → defensive-only
extraction, same boundary as videos 1–2. Expect listicle framing; the
value is discovery, not adoption.

---

## Built: Tools Registry (`lib/tools-registry.js`, zero deps)

Registry of **all installed agent tools**, scanned live (not hand-listed):
`lib/*.js` tool-definition arrays + core categories parsed from
`server.js` (`T(…)` / `registerV51(…)` / `BROWSER_TOOLS`, text only —
server.js never executed). Lib definitions win name collisions.

- **166 unique tools** (13 duplicates collapsed), 24 categories,
  tiers S=52 / A=71 / B=43; sources: server.js 96, browser 14,
  browser-fleet 13, terminal 12, reader 10, voice-call 9, media 8,
  video-features 4. (Film/security tools register via server.js.)
- Per tool: `name, desc, category, tier, source, status, needs, missing,
  approval, userOnly, flagship, dot`. Status = `installed` (keyless,
  92 with empty env) / `configured` (key present) / `missing-key`
  (74 with empty env) — env **names only, values never output**.
- API: `createRegistry({env})` → `list(filter)`, `search(q)`, `get(name)`,
  `counts()`, `categories()`, `uiData({q,category,status,tier})`,
  `apiHandler` (Express-or-plain-http `GET /api/tools?…`),
  `flagshipProfile(env)` (Bloodshot/Blood Browser/host detection).
- `CLIENT_SNIPPET`: drop-in Tools section — ★ flagship panel first
  (Bloodshot + Blood Browser status/install/render-routing, host/VPS/
  Chromium/fleet profile), then search box + category groups with
  green/amber status dots; XSS-safe (`textContent` only, no innerHTML).
- Tests: `node --test "tools-tests/*.test.js"` — scan/dedupe, status
  transitions, no-secret-leak, search/filter, counts/UI/API, flagship,
  snippet safety. Parent wiring: `app.get('/api/tools', reg.apiHandler)`,
  inject `CLIENT_SNIPPET` into the Tools section, add
  `tools-tests/*.test.js` to the test glob. Not wired here (parallel
  v5.1 integration owns server.js/public/package.json).

## Catalog-ready candidates (parent merges; none verified in catalog.json)

`blood-browser` (tool, MIT, pre-alpha/unaudited-TLS warning),
`gods-eye-view` (tool/OSINT, MIT, public feeds, some layers keyed),
`teledisco/tele2drive` (tool/backup-lane only, beta + ToS-risk warning).
Bloodshot/Decepticon already covered by `VIDEO_RESEARCH.md`.
ARTEX/Strix/PentAGI: **reference-only, do not integrate** (offensive
automation; defensive eval patterns only).

## Limits

No transcripts (SSRF guard + sandbox DNS, not bypassed); Cyber Girl's
11-tool list and full descriptions/chapters not obtained; Blood Browser
and tournament numbers are maker/creator-reported, not reproduced;
channel stats are search-index snapshots. Next: VPS transcript re-run
for `Z3rKyVfNsjQ` (+ others), Bloodshot install on Altare VPS, optional
Blood Browser sandbox trial on public pages.
