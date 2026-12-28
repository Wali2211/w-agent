# Video Research — autonomous cyber agent + Bloodshot film studio

Checked 2026-12-29 (WAT) from the two video pages/descriptions, public
search listings of both channels, and GitHub repo data surfaced in search
results. **Transcripts were not available** through the page fetch (only
title + description), and no video was watched frame-by-frame — claims
below are the creators' description claims, verified against repos/docs
where possible. Star counts move fast; treat as dated snapshots.

Built from this research (this worker, zero deps):
`lib/security-agent.js` (defensive/authorized only) ·
`lib/film-studio.js` (Bloodshot-style code-first film profile) ·
tests `node --test "video-tests/*.test.js"` (8 passing).

---

## 1. `youtu.be/5K6chSj8E3M` — InfosecPiyush

**"Use Autonomous Cyber Agent 100% FREE & Turn It Into EVIL Mode | AI
Cybersecurity Setup"** (channel: InfosecPiyush, `#infosecpiyush`).
Description pitch: turn Google Antigravity into an AI cybersecurity
environment; free agents for hacking/pentest tasks. Links (via
`share.google` shortlinks, not followed): Venice AI, CAI (GitHub),
PentestAgent (GitHub); hashtags add Decepticon. A companion video,
"Use Google Antigravity Models 100% FREE & Turn It Into EVIL
ANTIGRAVITY" (`youtube.com/watch?v=0d6e6h5dTYU`, ~8 days earlier), covers
Antigravity setup + "EVIL ANTIGRAVITY configuration" with a Google Drive
doc link (not fetched — unverified contents, do not blindly run).

### Channel back-catalogue (public listings)
Security-tutorial channel (Termux/Kali/Nmap/Wireshark/Burp/Wi-Fi/dark-web
playlists; GitHub `Magnus7811`). Agent/free-resource videos found:
- "How to Use Claude Code for Free (Linux, Windows & Mac) | 2026 Setup
  Guide" (`watch?v=EX8RzFG_vPw`) — free-model routing into Claude Code.
- "New GLM 5.1 model is insane. Build anything" (`watch?v=-5AsZpq0TQU`)
  — GLM 5.1 via chat.z.ai pitched for cybersecurity agents.
- "Complete Cybersecurity Roadmap 2026" (`watch?v=_27KChkOvhs`) — roadmap
  incl. AI security (Python/ML/LangChain/Ollama), Drive draw.io link.
- Older: Burp Suite proxy, Wi-Fi handshake, Netcat/Nmap/Wireshark series.
Pattern: "100% FREE / EVIL" framing = free-tier models + permissive
system prompts, not a distinct product. Useful as a *discovery* source;
every claim needs the repo check below before adoption.

### Claim verification
| Claim | Verdict |
|---|---|
| Antigravity models "100% FREE" | **Partly.** Free individual tier exists ($0, Gemini Helium + Gemini 4 Hydrogen at Dec-2026 checks) but with a **weekly-refreshed baseline agent quota** — not unlimited. Claude/GPT-OSS models left the free tier 2026-11-30. Reusing an Antigravity login in another app is against its terms — **do not proxy it into W Agent**; use it as a standalone IDE only, or BYO Gemini API key (supported in-app since Dec 2026). |
| Venice AI free/uncensored | **Already in catalog** (`venice`, `venice-image`, `venice-video`) and wired in `lib/media.js`. Free web chat ≠ free API; API is paid credits. No new entry needed. |
| CAI free autonomous hacker | **Misleading.** `aliasrobotics/cai` was **archived 2026-08-28**, read-only, no fixes; license is **MIT + proprietary research-use-only** (commercial use prohibited without paid license, ~€350/mo Pro); default `alias1` model needs a paid key; last public PyPI `cai-framework 0.5.10` (Dec 2025). ~9.7k★ historically. Patterns (specialist agents, guardrails, human-in-loop, cost/turn caps) are worth copying; the code is not adoptable for a shipped product. |
| PentestAgent free | **True, with authorization caveat.** `GH05TCREW/pentestagent`, **MIT**, ~3.3–3.4k★ (Dec 2026), active (commits Nov 2026), Python TUI, assist/agent/crew/interact modes, MCP server + child-agent spawning, Docker/Kali tooling. README requires explicit authorization. Model cost is on you. |
| Decepticon (hashtag) | `BitterSecurity/Decepticon`, **Apache-2.0**, autonomous red-team agent (recon→exploitation→privesc→lateral→C2, specialist agents, Kali container, Ghidra/BloodHound/Sliver). Stars reported 11,063 (2026-12-12) → ~27k (2026-12-28) — viral growth, verify before trusting; v2.2.2 (2026-10-28), Python→Rust port underway. README requires written authorization. **Not integrated** — full attack-chain automation is out of scope for W Agent; only its defensive patterns (fail-closed rules of engagement, ops plan, evidence/reporting) were adopted. |

### What W Agent took from it (`lib/security-agent.js`)
Defensive/authorized patterns only — **no "evil mode", no exploit
automation against third parties**:
- **Scope/authorization gate (fail-closed):** target allowlist (exact
  host, `*.domain`, IPv4 CIDR; wildcards/`/0` rejected), written-
  authorization record required (`written:true, authorizedBy, scopeRef,
  expiresAt`), engagement window, cloud-metadata endpoints always denied.
- **Recon/hardening checklist** (inventory→surface→vuln→supply-chain→
  app→resilience→report) with per-item risk level.
- **Scanner hooks** for locally installed defensive tools only, fixed
  argv shapes, no shell, dry-run by default: `nmap -sV --top-ports 200`,
  `nuclei -severity medium,high,critical -rate-limit 20`,
  `trivy fs`, `gitleaks detect`. Output parsers → normalised findings
  (gitleaks secret values are **redacted**, never copied to reports).
- **Approval gates:** passive = log only; active = explicit approve
  callback; intrusive = refused outright. Append-only JSONL audit log.
- **Report generator:** Markdown + JSON, severity counts, dedupe,
  remediation lines, checklist + audit trail embedded.
- On this VM none of nmap/nuclei/trivy/gitleaks are installed
  (`scannerStatus()` reports that honestly; scans skip, never fake).

Parent wiring suggestion (not done here): expose as agent tools
`security_checklist`, `security_scan` (dry-run default, approval UI for
active), `security_report`; store engagements + audit log per user.

---

## 2. `youtu.be/BTYFEY5n2hM` — Bloodshot

**"Bloodshot: The 5MB Open-Source Film Studio That Hit 5,000 Stars in 3
Days"**. Channel name was **not identifiable** from the fetched page or
search listings (description-only metadata) — so its back-catalogue
could not be checked; that is a stated limit, not a negative finding.
The description is unusually honest: creator walked the repo/README,
**did not** run a live Windows build or full render, did not benchmark
path tracing. Links: `github.com/anomalyco/bloodshot`,
`github.com/anomalyco/opencode`, opencode.ai/docs.

### Claim verification
| Claim | Verdict |
|---|---|
| MIT, free, open source | **True.** `anomalyco/bloodshot`, MIT, created 2026-12-25. |
| 5,000★ in 3 days | **Plausible/verified directionally:** 3,298★ by Dec 27, ~5.3–5.8k★ in Dec 28 snapshots (5,761 in the GitHub crawl used here), 307 forks, active commits Dec 28. |
| ~5 MB compiled film, no runtime libs | **Maker claim, partly qualified by README:** ~5 MB native binary; macOS system frameworks only (optional OIDN), but **Linux/Windows use wgpu-native + FFmpeg + system media/font libs** — "zero runtime" is macOS-true, not universal. Not independently compiled here. |
| 3D + path tracing + physics + 2D motion + editing + beat-synced audio, one codebase | **README-claimed, starters are tiny:** `celadon` = 2s 1080p60 3D cup study, `copper_relay` = 2.5s 2D+audio starter (same beat triggers sound + lamp fade). MetalRT hardware path tracing is **Apple-Silicon only**; Linux = CPU/WGSL headless; Windows x64 experimental (source/`windows-setup.ps1`/WSL2). Long-film performance unproven. |
| Agent workflow (OpenCode/Claude Code write scenes, preview frames, CPU auto-checks) | **Consistent with repo:** deterministic per-frame rendering, CPU frame QA (clipping/overlap/pops), live param tweaks, `skills/bloodshot/SKILL.md` agent skill in-repo. |
| Version/catch | **v0.1.0** in README (release v0.1.1), targets Blood `0.0.23`, **no backward compatibility before 1.0** — pin versions, expect breakage. |
| OpenCode | `anomalyco/opencode`, **MIT**, ~234.6k★, very active — the mature piece of this stack; safe to adopt as an external coding-agent option. |

### What W Agent took from it (`lib/film-studio.js`)
Bloodshot-style profile without depending on the young Blood toolchain:
- **Scene script DSL** (line-based, diff/agent-friendly): `film / scene /
  shot kind=3d|2d|image|video|text|live / text / beat cue= / audio /
  camera`, validated timing (beats must fit their scene).
- **Shot list + beat grid:** picture and sound on one clock (BPM grid +
  explicit cues with frame numbers); deterministic `frameAt(t)` lookup
  for single-frame previews before full renders.
- **Render-plan routing (data, not execution):** `3d` → local
  `bloodshot` binary if installed, else `lib/media.js` `video_gen`
  fallback (labelled non-deterministic); `2d/image` → media `image_gen`
  + ffmpeg motion; `src=` shots → ffmpeg edit; audio → ffmpeg
  delay/gain/`amix` with beat-cue markers; assembly → ffmpeg concat.
  `executeRenderPlan` is dry-run by default and needs an injected
  media client / argv executor — no shell anywhere.
- **OpenCode-style project export:** `AGENTS.md` (edit-one-scene →
  preview-one-frame → check cues → render loop), `film.film`,
  `shots.json`, `render-plan.json`, `opencode.json`, `scenes/*.json`.

Parent wiring suggestion: `film_parse` / `film_plan` / `film_render`
tools beside media tools; detect `bloodshot` on PATH (Linux x86_64 CLI
exists — viable on the Altare VPS for 2D/CPU work, not MetalRT speed);
offer OpenCode as an optional external agent in docs, not a dependency.

---

## Catalog-ready entries (parent/catalog worker merges)

Non-LLM entries keep `models: []` per catalog convention. `type:"tool"`
is new — core must ignore unknown types (or map to `video`/`browser`
buckets) before merging; Antigravity is playground-only and must stay
quarantined (`models: []`, never routed). Venice already exists — skip.

```json
[
  {"id":"bloodshot","provider":"Anomaly (anomalyco)","name":"Bloodshot film studio","type":"video",
   "base":"https://github.com/anomalyco/bloodshot","base_url":"https://github.com/anomalyco/bloodshot",
   "models":[],"model_examples":["celadon (2s 3D starter)","copper_relay (2.5s 2D+audio starter)"],
   "free":"MIT open source; macOS arm64 + Linux x86_64 CLI, Windows experimental",
   "free_allowance":"Self-hosted, no quota; ~5MB native film binary (maker claim)",
   "signup":"https://github.com/anomalyco/bloodshot","signup_route":"brew install anomalyco/tap/bloodshot",
   "env":"","env_var":"","card_required":false,
   "risk":"med: v0.1.x, no back-compat before 1.0, Blood 0.0.23 pinned, MetalRT Apple-Silicon only",
   "gpu":true,"category":"selfhost","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"B","signup_priority":"claim-when-ready"},
  {"id":"opencode","provider":"Anomaly (anomalyco)","name":"OpenCode","type":"tool",
   "base":"https://github.com/anomalyco/opencode","base_url":"https://opencode.ai",
   "models":[],"model_examples":["BYO model/API key"],
   "free":"MIT open-source coding agent (~234k stars); model cost on user",
   "free_allowance":"Self-hosted agent; no bundled free model quota",
   "signup":"https://opencode.ai","signup_route":"https://opencode.ai/docs",
   "env":"","env_var":"","card_required":false,
   "risk":"low: mature, active; keys stay with user",
   "gpu":false,"category":"selfhost","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"A","signup_priority":"claim-when-ready"},
  {"id":"google-antigravity","provider":"Google","name":"Google Antigravity","type":"llm",
   "base":"https://antigravity.google","base_url":"https://antigravity.google",
   "models":[],"model_examples":["Gemini Helium","Gemini 4 Hydrogen"],
   "free":"Free individual tier, weekly-refreshed baseline agent quota (not unlimited)",
   "free_allowance":"Weekly quota; Claude/GPT-OSS left free tier 2026-11-30",
   "signup":"https://antigravity.google","signup_route":"Google account sign-in (standalone IDE/CLI only)",
   "env":"","env_var":"","card_required":false,
   "risk":"high if proxied: reusing Antigravity login in another app violates terms; playground-only, never route",
   "gpu":false,"category":"playground","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"B","signup_priority":"fallback"},
  {"id":"pentestagent","provider":"GH05TCREW","name":"PentestAgent","type":"tool",
   "base":"https://github.com/GH05TCREW/pentestagent","base_url":"https://github.com/GH05TCREW/pentestagent",
   "models":[],"model_examples":["BYO LiteLLM model"],
   "free":"MIT open source (~3.3k stars); model cost on user",
   "free_allowance":"Self-hosted; authorized testing only",
   "signup":"https://github.com/GH05TCREW/pentestagent","signup_route":"git clone + Docker",
   "env":"","env_var":"","card_required":false,
   "risk":"high: autonomous offensive tooling; reference patterns only, do not wire into W Agent runtime",
   "gpu":false,"category":"selfhost","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"B","signup_priority":"fallback"},
  {"id":"decepticon","provider":"BitterSecurity","name":"Decepticon","type":"tool",
   "base":"https://github.com/BitterSecurity/Decepticon","base_url":"https://github.com/BitterSecurity/Decepticon",
   "models":[],"model_examples":["BYO model"],
   "free":"Apache-2.0 open source; model cost on user",
   "free_allowance":"Self-hosted; written authorization required by README",
   "signup":"https://github.com/BitterSecurity/Decepticon","signup_route":"Docker Compose",
   "env":"","env_var":"","card_required":false,
   "risk":"high: full autonomous red-team/C2; reference only, never integrate attack automation",
   "gpu":false,"category":"selfhost","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"B","signup_priority":"fallback"},
  {"id":"cai-aliasrobotics","provider":"Alias Robotics","name":"CAI (Cybersecurity AI) — ARCHIVED","type":"tool",
   "base":"https://github.com/aliasrobotics/cai","base_url":"https://github.com/aliasrobotics/cai",
   "models":[],"model_examples":["alias1 (paid key)"],
   "free":"Research-use only; commercial use prohibited; repo archived 2026-08-28",
   "free_allowance":"None for production; successor CSI is commercial",
   "signup":"https://aliasrobotics.com","signup_route":"Commercial license only",
   "env":"","env_var":"","card_required":true,
   "risk":"high: archived, unmaintained, restrictive license; do not adopt code",
   "gpu":false,"category":"paid","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"B","signup_priority":"fallback"}
]
```

## Limits
- No transcripts, no frame-by-frame watch; channel 2 unidentified, its
  back-catalogue unchecked. Drive/share.google links not followed.
- Star counts are Dec 27–28 2026 snapshots from search-indexed GitHub
  data, not a live API pull; Decepticon's 11k→27k jump is unverified.
- Bloodshot/Antigravity performance and quota claims not reproduced
  locally (no bloodshot binary, no Antigravity account used).
- Security module intentionally cannot do what the videos advertise
  (autonomous exploitation); it is the defensive subset, by design.
