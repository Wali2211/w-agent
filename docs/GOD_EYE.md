# W Agent — God Eye (observability + GitHub scanner + self-running terminal)

**Goal:** one eye over everything Wali runs — the VPS (CPU/RAM/disk/load/
uptime), Docker containers, GPU, terminal sessions, browser fleet, tool
calls + audit, AI provider health/quota, GitHub repos, and terminal tasks
that run themselves on a schedule — with threshold alerts to webhook/
Telegram and a live dashboard (cards + sparklines).

**Shipped:** `lib/god-eye.js` (zero required deps, Node ≥18) +
`god-eye-tests/` (17 tests, no network/Docker/GPU needed).
Core/UI wiring (`server.js`, `public/`, `package.json`) is the integration
step — exact snippets in §7.

---

## 1. What it sees

| Section | Source | Graceful absence |
|---|---|---|
| System: CPU %/cores/model, loadavg + load/core, RAM used/available/swap, disks (used/free/%), network rx/tx per iface (no IPs), uptime, process count, own process RSS/heap | `os` + `/proc/meminfo` + `fs.statfsSync` + `/proc/net/dev` | non-Linux: `os` fallbacks, empty network/processCount |
| Docker: name, image, state, status (incl. unhealthy), public ports, running/total | API socket `GET /containers/json?all=1` (`/var/run/docker.sock`, `DOCKER_SOCKET`, or `opts.dockerSocket`), else `docker ps -a --format {{json .}}` CLI | `{available:false, reason, containers:[]}` — never throws |
| GPU: name, util %, VRAM used/total/%, temp °C, power W | `nvidia-smi --query-gpu=...csv`, else `rocm-smi --json` | `{available:false, reason:'no nvidia-smi / rocm-smi…', gpus:[]}` |
| Terminal sessions | hook: `opts.terminal` object with `stats()`/`status()`/`listSessions()`, or a function | `{available:false, reason:'not wired'}` |
| Browser fleet | hook: `opts.browserFleet` with `status()`/`metrics()`/`stats()`, or a function | same |
| Tool stats: calls/errors/error %/avg ms/last error per tool | `eye.recordToolCall(name,{ok,ms,error})` + optional `opts.toolStatsProvider` (array/object/function) merged | empty list |
| Audit tail | in-memory ring (`eye.recordAudit(entry)`) + optional JSONL file `opts.auditLogPath` (last 256KB read) | ring only |
| Providers: up/down/degraded/blocked, latency, HTTP status, quota limit/used/remaining/used %/reset | `opts.providers[]`: `{name, url}` ping, `{name, check: async fn}`, `{name, quota}` / `{name, getQuota: async fn}` | — |
| GitHub repos | public REST API, fixed host `api.github.com` (§4) | rate-limit honest (§4) |
| Self-run tasks | scheduler + allowlist/approval (§5) | — |
| Health/alerts | threshold evaluation over all of the above (§6) | — |
| History | sampler ring (default 180 points @15s ≈ 45min) for sparklines | — |

CPU % is a delta between samples; the very first sample is the since-boot
average (labelled by behaviour, not hidden). Disk paths default
`['/', workspaceRoot, '/data']`, override with `opts.diskPaths`.

## 2. RAM / cost

Zero deps, no native modules. Steady state: history ring ~180 small
objects, audit ring ≤500 entries, repo cache ≤ scanned repos (5-min TTL),
tool stats one entry per tool. Well under **5MB**. Sampling is a few
`/proc` reads; docker/GPU/provider checks run only on snapshot/health/
alert ticks (default alert check 60s), each with 2.5–5s timeouts. Safe on
the 4GB Altare VPS and on 512MB free tiers. On free tiers Docker/GPU will
simply report `available:false`.

## 3. Security (the part that matters)

- **No secrets out.** Every returned object passes `sanitize()` (sensitive
  keys — `*apiKey*`, `*token*`, `*password*`, `*secret*`, `authorization`,
  `cookie`, … — dropped at any depth) and every string passes
  `redactSecrets()` (Bearer, `ghp_`/`github_pat_`, `sk-…`, AWS/Slack/
  Telegram tokens, JWTs, private-key blocks, `key=value` / `"key":"value"`,
  URL userinfo + sensitive query params). Docker labels/env and process
  cmdlines are **never collected** (classic secret leak). Network output
  has interface names + counters, no IP addresses.
- **SSRF.** GitHub/Telegram go to fixed hosts only; repo refs are validated
  (`owner/repo` charset) before any fetch — `../`, other hosts, and junk
  never fetch. Provider pings + alert webhook must pass `assertPublicUrl`:
  https only, no embedded credentials, private/loopback/link-local/
  metadata (169.254.169.254)/`.local`/`.internal` blocked, and DNS answers
  checked for private addresses (rebinding mitigation; residual TOCTOU
  risk remains — see Limits). Local providers (Ollama on
  `http://127.0.0.1:11434`) need explicit per-provider
  `allowPrivate:true`; LAN webhook needs `allowPrivateWebhook:true`.
  Redirects are not followed (`redirect:'manual'`).
- **Docker socket = root-equivalent.** God Eye only ever issues
  `GET /containers/json`, but *mounting* `/var/run/docker.sock` into the
  W Agent container gives anything that compromises W Agent full host
  control. On Wali's own single-tenant VPS that may be an acceptable
  trade; on shared/free hosting, don't mount it — God Eye degrades
  gracefully. Read-only mount (`:ro`) does **not** make the API read-only.
- **Dashboard is operational detail.** Mount `httpHandler()` behind the
  existing auth middleware. Optional extra gate: `GOD_EYE_TOKEN` env /
  `opts.httpToken` → clients send `x-god-eye-token` (timing-safe compare).
  The POST self-task run/approve routes count as user approval **only
  because the mount is authenticated** — never expose them unauthenticated.
- **Self-run** (§5): argv-only execution, env allowlist, cwd jail,
  output cap + redaction, agent cannot self-approve.

## 4. GitHub repo scanner

```js
await eye.scanRepo('Wali2211/w-agent');            // or full github.com URL
await eye.scanRepos(['a/b', 'c/d']);               // max 20, concurrency 3
await eye.searchRepos('whatsapp bot', { sort: 'stars', perPage: 10 }); // perPage ≤30
```

Returns: stars, forks, watchers, open issues, language, license (SPDX),
topics, default branch, size, archived/disabled/fork, created/updated/
**pushedAt** (real activity signal), plus a transparent health score
(0–100) with `factors[]` explaining every point (activity recency, stars
log-scale, license present, issue ratio, not archived) — a heuristic for
triaging repos, not a quality guarantee.

**Rate limits, honestly:** unauthenticated GitHub API = 60 req/hr per IP
(search: 10/min). Set `GITHUB_TOKEN` env (or `opts.githubToken`) for
5,000/hr. Every result carries `rateLimit:{limit, remaining, resetAt,
authenticated}` from the response headers; on 403/429 the result is
`{ok:false, rateLimited:true, error:'…resets <time>'}` — never fake data.
Successful scans cache 5 min (`opts.repoCacheMs`, bypass `{fresh:true}`).
Private repos need a token with access; without one they read as 404.

## 5. Self-running terminal tasks

The VPS terminal that runs itself — safely:

```js
eye.addSelfTask({ name: 'disk watch', command: 'df -h', intervalMs: 3600000 });
eye.addSelfTask({ name: 'containers', command: 'docker ps', intervalMs: 900000 });
eye.start(); // sampler + alert checks + due-task scheduler (5s tick)
```

- **Allowlist auto-runs.** Read-only commands only: `uptime, date, whoami,
  hostname, id, pwd, df, free, ls, ps, node/npm -v, git status|log|branch|
  diff --stat, docker ps|images|stats --no-stream|version|info,
  systemctl status|is-active|is-enabled|list-units, journalctl --no-pager
  [-n N] [-u unit], nvidia-smi, echo, du -sh, ss, vmstat`. Extend with
  `opts.extraAllowlist` (RegExp/string list) — Wali's call, review each.
- **Everything else is held for approval** — including on schedule: a due
  non-allowlisted task creates a pending approval (10-min expiry) and
  emits `eye.on('approval', …)`; it never auto-runs. Resolve from the UI:
  `eye.approveSelfRun(id)` / `eye.denySelfRun(id)`, or supply
  `opts.approve: async ({taskId,command,reason}) => boolean`.
  `runSelfTask(id, {approvedByUi:true})` is for authenticated UI actions
  only. **Agent tool calls cannot approve**: `dispatchTool` deliberately
  ignores any approval flags in args (tested).
- **No shell, ever.** Commands are tokenised to argv and spawned
  `shell:false`; `;`, `&&`, `|`, `>`, `$(…)`, backticks etc. are rejected
  even after approval (`SHELL_METACHARS`) — put pipelines in a script file
  in the workspace and schedule that (it will need approval, correctly).
- Env is an allowlist (`PATH, LANG, TERM, TZ, HOME, …`) — API keys never
  reach self-run commands. cwd is jailed under `opts.workspaceRoot`.
  Timeout default 30s (SIGKILL), output capped 64KB captured / 8KB
  returned, redacted. Each run records `lastResult{ok,exitCode,via,
  durationMs,output,stderr}`, audit entry, and `eye.on('self-run', …)`.
- Destructive classifier (`rm -rf`, `mkfs`, `dd of=/dev/…`, shutdown,
  `curl|sh`, fork bomb, `docker prune/rm`, `systemctl stop/restart`, …)
  flags tasks `destructive:true` so the UI can warn harder. It is a
  heuristic gate, not a proof — the real boundary is the container user +
  volume mounts, same as `lib/terminal.js`.

## 6. Health checks + alerts

Defaults (override `opts.thresholds`): CPU ≥90%, RAM ≥90%, any disk ≥90%,
load/core ≥2, GPU temp ≥85°C, GPU VRAM ≥95%, provider down, provider
quota ≥90% (critical at 100%), container unhealthy. ≥97–98% CPU/RAM/disk
escalates to `critical`. `eye.health()` → `{ok, level, alerts[], summary}`;
`eye.checkAlerts()` additionally notifies with **per-alert 15-min cooldown**
(`opts.alertCooldownMs`), level-change re-notify, and a `recovered`
notification when an alert clears. Channels (any combination):

- Webhook: `opts.alertWebhook` / `GOD_EYE_ALERT_WEBHOOK` — POST JSON
  `{source:'w-agent-god-eye', type:'alert'|'recovered', key, level,
  message, value, threshold, ts}` (SSRF-guarded, §3).
- Telegram: `opts.telegram:{botToken, chatId}` or `TELEGRAM_BOT_TOKEN` +
  `TELEGRAM_CHAT_ID` env — fixed `api.telegram.org`, token never echoed.
- Hook: `opts.onAlert(payload)` and/or `eye.on('alert', …)` — wire to
  realtime.js / WhatsApp / UI toast as integration prefers.

## 7. Integration (server.js / public — owned by integration)

```js
const { createGodEye, TOOL_DEFS, dispatchTool, CLIENT_SNIPPET } = require('./lib/god-eye');
const eye = createGodEye({
  workspaceRoot, terminal: term, browserFleet: fleet,
  auditLogPath: path.join(dataDir, 'audit.jsonl'),
  providers: [ // quota/check fns close over existing provider registry;
               // NEVER pass apiKey fields — they are stripped anyway
    { name: 'inferway', getQuota: async () => ({ limit, used, resetAt }) },
    { name: 'ollama', url: 'http://127.0.0.1:11434/api/tags', allowPrivate: true },
  ],
  selfTasks: [
    { name: 'disk', command: 'df -h', intervalMs: 3600000 },
    { name: 'containers', command: 'docker ps', intervalMs: 900000 },
    { name: 'memory', command: 'free -m', intervalMs: 3600000 },
  ],
  thresholds: { diskPct: 85 },
});
eye.start();
app.use(requireAuth, eye.httpHandler());       // /api/god-eye/*  BEHIND AUTH
// agent tools: register TOOL_DEFS, dispatch via dispatchTool(eye, name, args)
// feed stats:  eye.recordToolCall(name, { ok, ms, error }) in tool runner
// shutdown:    eye.stop();
```

HTTP routes (prefix `opts.httpPrefix`, default `/api/god-eye`):
`GET /` snapshot · `/system` `/health` `/history` `/docker` `/gpu`
`/providers` `/tools` `/audit?n=` `/self-tasks` ·
`POST /scan-repo {repo}` `/search-repos {query}` ·
`POST /self-tasks {name,command,intervalMs}` ·
`POST /self-tasks/:id/run` · `POST /approvals/:id/approve|deny`.

Dashboard client (vanilla, theme-aware, escaped, SVG sparklines):

```html
<div id="god-eye"></div>
<script>/* inject CLIENT_SNIPPET */</script>
<script>WGodEye.mount(document.getElementById('god-eye'),
  { endpoint: '/api/god-eye', intervalMs: 5000 });</script>
```

Cards: CPU/RAM/Disk (+sparklines from history), Uptime, Docker, GPU,
Providers, Health; alert list + self-task lines below. `mount` returns
`{refresh, stop}`. If `GOD_EYE_TOKEN` is set, pass `{token}` — only do
that in an already-authenticated page.

Agent tools (`TOOL_DEFS`, `god_eye_*`): `snapshot, system, health,
docker, gpu, providers, tools, scan_repo, search_repos, self_tasks,
self_task_add, self_task_run, history`. Note `self_task_add/run` are safe
for the agent precisely because non-allowlisted work still needs Wali.

`package.json` test script (integration): add `"god-eye-tests/*.test.js"`.

## 8. VPS install (Altare 4GB)

Nothing to install for God Eye itself (zero deps). Optional visibility:

```bash
# Docker visibility (only if W Agent runs beside Docker on the VPS):
# docker-compose.yml service w-agent:
#   volumes: ["/var/run/docker.sock:/var/run/docker.sock"]   # read §3 warning first
# GPU visibility (only on a GPU host — Altare 4GB almost certainly has none):
nvidia-smi   # if this fails, God Eye correctly reports gpu.available:false
```

Env (all optional): `GITHUB_TOKEN` (5000/hr scanner), `GOD_EYE_TOKEN`
(dashboard gate), `GOD_EYE_ALERT_WEBHOOK`, `TELEGRAM_BOT_TOKEN` +
`TELEGRAM_CHAT_ID`, `DOCKER_SOCKET` (non-default socket path).

Suggested starter self-tasks on the VPS: `df -h` hourly, `free -m`
hourly, `docker ps` 15-min, `systemctl status w-agent` 15-min,
`journalctl --no-pager -n 50` daily — all allowlisted, all auto-run,
results visible in snapshot + audit. Anything that *changes* the system
(restart, prune, deploy) stays approval-gated by design.

## 9. Limits (honest)

- Metrics are host/container-scoped as the OS reports them: inside Docker,
  `/proc/meminfo` shows host RAM unless cgroup limits are read (not read
  here); disk % is per-filesystem via `statfs`. CPU % needs two samples
  for a true interval value (sampler handles this after `start()`).
- Docker/GPU absence is reported, not worked around: no socket/CLI →
  no container data; no `nvidia-smi`/`rocm-smi` → no GPU data. ROCm JSON
  field names vary by version; unparsable output → `available:false`.
- GitHub scanner: public API only, health score is a triage heuristic,
  unauthenticated quota is small (60/hr) — cache helps, token solves.
- SSRF DNS check has a TOCTOU window (rebind between check and connect);
  fixed-host APIs avoid it, webhook/provider URLs are Wali-configured,
  not attacker-supplied — keep it that way.
- Self-run allowlist is read-only *by command name*; e.g. `ls` of a
  sensitive path inside the workspace still lists names. cwd jail +
  container mounts remain the real boundary. Approved commands run with
  the server user's privileges — approval UI must show the full command.
- Alerts are pull-based on the alert tick (default 60s) — not a
  sub-second monitor; pair with UptimeRobot for external uptime.
- History is in-memory (lost on restart); audit JSONL persists only if
  integration supplies `auditLogPath` on a persistent volume.
