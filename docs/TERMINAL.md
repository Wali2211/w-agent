# W Agent — Own Terminal (takeover / continue)

**Goal:** a real terminal per chat, like the top agents — the agent runs
commands in a persistent shell, Wali watches live, takes over (agent
commands freeze), types himself, hands back, and the agent continues in
the same shell with the same cwd, env and scrollback.

**Shipped:** `lib/terminal.js` (zero required deps) + `terminal-tests/`.
Core/UI wiring (`server.js`, `public/`, `package.json`, `Dockerfile`,
`docker-compose.yml`) is the integration step — exact snippets below.

---

## 1. Two modes, automatic

| | PTY mode | Pipe fallback |
|---|---|---|
| Needs | `node-pty` installed (native module, optional) | nothing — `child_process` |
| tty / job control / Ctrl-Z | yes | no |
| vim, top, htop, colours, prompts | yes | no (plain output) |
| Input echo | tty driver | client local echo (snippet handles it) |
| Agent `terminal_run` output | includes prompt + echo | clean, exit code exact |
| Takeover, approval, scrollback, audit, jail, idle-kill | yes | yes — identical |

Mode is chosen per session at spawn: `node-pty` if loadable, else pipe.
Force pipe with `TERMINAL_FORCE_PIPE=1` / `TERMINAL_PTY=0` / `forcePipe`.
If node-pty loads but spawn throws, it falls back and audits
`pty-fallback`. Check `manager.ptyAvailable()` / `stats()`.

**Recommendation:** PTY on the Altare VPS (full image), pipe on
Render/Railway free (512MB, no native build) — same code, no config.

## 2. Installing node-pty (Docker)

node-pty is native (node-gyp). On Linux it usually compiles from source,
so the **build** stage needs `python3 make g++`; the runtime image only
needs the compiled `node_modules` (libstdc++ is already in node:20-slim).
Do not ship compilers in the runtime image.

`package.json` (integration owns this file) — optional, so slim/Render
installs never fail on a native build:

```json
"optionalDependencies": { "node-pty": "^1.0.0" }
```

> ⚠️ Current `Dockerfile` runs `npm ci --omit=dev --omit=optional`, which
> would **skip node-pty**. For the full/VPS image, drop `--omit=optional`
> (or install node-pty explicitly in a builder stage, below).

Multi-stage sketch for the full image:

```dockerfile
# --- builder: native deps only here ---
FROM node:20-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
 && npm cache clean --force
# node-pty's spawn-helper must stay executable after COPY:
RUN chmod +x node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true

# --- runtime: existing image, deps copied in ---
FROM node:20-slim
# ... existing apt layer (chromium etc.), WORKDIR /app ...
COPY --from=build /app/node_modules ./node_modules
COPY server.js catalog.json ./
COPY lib ./lib
COPY public ./public
# ... existing non-root wagent user, /data volume, tini entrypoint ...
```

Notes:
- Build for the same arch/glibc as runtime (build on the VPS or same
  platform; a node-pty built on glibc won't run on Alpine/musl — if the
  image ever moves to Alpine, rebuild there, don't copy).
- Local dev (Debian/Ubuntu): `sudo apt install -y python3 make g++ &&
  npm i node-pty`. macOS: Xcode CLT. Windows: VS Build Tools.
- Verify after deploy: `node -e "console.log(!!require('node-pty'))"`
  and `terminal_status` shows `"mode":"pty"`.

## 3. RAM / resource budget (Altare 4GB)

Per session, idle: one bash (~3–5MB RSS) + scrollback ring (default
256KiB cap, in Node heap) + node-pty buffers (~tens of KB). A command's
own memory is the command's. Defaults: `maxSessions: 8`,
`idleTimeoutMs: 30min`, `scrollbackBytes: 256KiB`, persisted tail 64KiB.

| Sessions | Idle RAM (shells + scrollback) | Verdict on 4GB |
|---|---|---|
| 1–4 | ~15–25MB | negligible next to Chromium |
| 8 (default cap) | ~40–60MB | fine |
| 8 × heavy builds | whatever the builds take | the cap + idle-kill are the guardrail |

The real risk is not the terminal, it's what runs inside it
(`npm install`, compilers). Command timeout (default 120s, Ctrl-C,
session survives) + approval gate + audit are the controls. On 512MB
Render: keep `maxSessions` low (2–3) via opts if integrated there.

## 4. Behaviour

- **Per-chat session**, cwd jailed to
  `<WORKSPACE_DIR>/chats/<chatId>/workspace` (same layout/sanitisation
  as `server.js` `chatDir`/`chatIdSafe`). `run({cwd})` outside the jail
  throws; bash PTY sessions snap back into the jail at each prompt
  (`PROMPT_COMMAND`). Shell state (cd, exports, functions) persists
  between agent calls — it is one shell, not one process per command.
- **Takeover freeze:** user typing (raw input) or `terminal_takeover`
  freezes agent `run`/`write` — they queue FIFO and resume in order on
  `terminal_release` ("Hand back to agent" button in the snippet).
  `ifTakeover:'reject'` / `queueTimeoutMs` available per call. User
  input always goes straight through, including during a running
  agent command (that's the point of takeover; output may interleave).
- **Approval gate:** destructive agent commands never run unapproved:
  `rm -rf`/recursive-force, `mkfs`, `wipefs`, `dd of=/dev/...`, redirect
  to a block device, `shutdown`/`reboot`/`poweroff`/`halt`/`init 0|6`,
  `curl|sh` / `wget|bash` / `bash <(curl …)` / `eval $(curl …)`, fork
  bomb, `chmod -R 777 /`, `chown -R /`, `find / -delete`, `kill -9 -1`,
  user/group deletion, `passwd`, firewall flush, docker prune.
  Quoted strings are stripped first (`echo "rm -rf /"` is fine).
  Flow: `opts.approve` callback decides inline, **or** the command is
  held and a `terminal:approval` event fires; UI calls
  `terminal_approve`/`terminal_deny` (approval expires in 10min).
  The agent cannot approve its own command (`userOnly` guard in
  `dispatchTool`). Wali's own typed commands are not gated by default
  (`gateUser:true` to change) — it's his shell; they are still audited.
- **Scrollback + persistence:** seq-numbered ring buffer;
  `replay(sinceSeq)` for reconnect (with `truncated` flag if the window
  rolled). Tail + cwd + size persist to
  `chats/<id>/.terminal/session.json` (outside the jail, debounced,
  atomic rename), so after a server restart the old output replays
  above a fresh shell in the restored cwd. The shell process itself
  cannot be resurrected — running jobs die with the server.
- **Timeouts:** command timeout sends Ctrl-C (PTY: `\x03`; pipe:
  SIGINT to foreground children only, shell survives). Idle kill after
  30min (SIGTERM to process group, SIGKILL after 3s grace); next
  open/run auto-restarts with scrollback intact.
- **Audit:** every open/run/write/takeover/release/approval/kill/exit
  goes to `opts.onAudit`, the `audit` event, a per-session ring
  (`manager.audit(chatId)`), and JSONL at
  `chats/<id>/.terminal/audit.jsonl` (disable with `auditLogPath:null`).
  Obvious secrets in commands (`API_KEY=…`, `Bearer …`) are redacted.
- **Realtime:** output/state/takeover/approval/exit publish to
  `chat:<chatId>` via `opts.realtime` (lib/realtime.js `chatEvent`) or
  `opts.publish(channel, event, data)`. Events: `terminal:output`
  `{seq,data}`, `terminal:state`, `terminal:takeover`,
  `terminal:approval`, `terminal:exit`.

## 5. Security — honest limits

- **A terminal is code execution.** Anyone who can drive it (or approve
  for it) owns whatever the container user owns. Gate the UI/WS route
  behind the same auth as the agent, never expose it unauthenticated,
  and keep `terminal_takeover/approve/deny/release` user-only.
- **Env secrets stripped:** child env is an allowlist (`PATH`, `LANG`,
  `LC_*`, `TERM`, `TZ`, …) with `HOME`/`HISTFILE` inside the jail.
  Server API keys/tokens/passwords do not reach the shell (tested).
  `envAllow`/`envOverrides` can add names, but secret-looking names
  (`*KEY*`, `*TOKEN*`, `*SECRET*`, …) are still stripped unless
  explicitly allowlisted.
- **Cwd jail ≠ sandbox.** A shell can `cd /` and read anything the
  container user can read. The real boundaries are: non-root `wagent`
  user (already in Dockerfile), only `/data` mounted writable, no
  Docker socket, no host mounts. For stronger isolation run the agent
  container with `--read-only` rootfs + tmpfs, `cap-drop ALL`, and
  per-chat volumes — terminal code needs no change.
- **Approval classifier is a heuristic**, not a proof: it catches the
  common destructive shapes (including chained `a && rm -rf /`), but a
  determined agent can rephrase (`python3 -c 'shutil.rmtree(...)'`).
  It is a speed bump + audit trigger, layered on the container limits
  above — not a substitute for them.
- **Audit log may contain sensitive commands** (redaction is
  best-effort). It lives outside the jail so the shell can't rewrite
  history via relative paths, but the shell user can still reach it by
  absolute path — same container-user caveat. Ship it off-box if it
  ever needs to be tamper-evident.
- **Resource abuse:** session cap, idle kill, command timeout and
  scrollback cap bound the terminal itself; a fork bomb typed by the
  user or approved will still hurt until idle/timeout — container
  `--pids-limit` / memory limit is the hard backstop.

## 6. Integration (for core/UI worker)

```js
const { createTerminalManager, TOOL_DEFS, dispatchTool, CLIENT_SNIPPET }
  = require('./lib/terminal');
const term = createTerminalManager({ realtime: rt, onAudit: (e) => log(e) });
// agent tools: add TOOL_DEFS.filter(t => !t.userOnly) to TOOLS;
//   dispatch: return dispatchTool(term, name, args, { chatId });
// UI socket messages: await term.handleClientMessage(chatId, msg, 'user');
//   (terminal:open/input/run/resize/takeover/release/interrupt/kill/
//    approve/deny/replay) — authenticate + authorise chatId first!
// shutdown: await term.closeAll();
```

Tools: `terminal_open/run/write/read/status/resize/interrupt/kill`
(agent) + `terminal_takeover/release/approve/deny` (**userOnly** —
exclude from the agent's tool list; `dispatchTool` also refuses them
for `actor:'agent'`).

Browser: xterm.js + FitAddon globals, then `CLIENT_SNIPPET`
(`new WTerminal(el, {chatId, send, onApproval})`, feed socket events to
`wt.handleMessage(msg)`; toolbar has Take over / Hand back / Kill).

```html
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/css/xterm.css">
<script src="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/lib/xterm.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@xterm/addon-fit@0.10.0/lib/addon-fit.js"></script>
```

Prefer self-hosting those three files in `public/` (no CDN dependency,
works offline on the VPS, no third-party script in an authed page).
Approval UI: on `terminal:approval`, show command + reasons with
Approve/Deny buttons sending `{type:'terminal:approve', approvalId}`.

## 7. API summary

```js
createTerminalManager(opts) -> manager (EventEmitter: output/state via
  publish hook; events: output, takeover, release, approval, audit, exit)
manager.open(chatId, {cols, rows}) -> session   manager.status/list/stats()
manager.run(chatId, command, {actor, timeoutMs, cwd, approved,
  ifTakeover, queueTimeoutMs}) -> {ok, output, exitCode, timedOut,
  blocked?, needsApproval?, approvalId?, reasons?, mode, seq}
manager.write(chatId, data, {actor})            // raw keystrokes
manager.takeover/release/resize/replay(sinceSeq)/interrupt/kill(chatId)
manager.approve(id)/deny(id)/approvals(chatId?) manager.audit(chatId)
manager.handleClientMessage(chatId, msg, actor) manager.closeAll()
classifyCommand(cmd) -> {destructive, reasons}
TOOL_DEFS / openAiToolDefs() / dispatchTool(mgr, name, args, {chatId, actor})
CLIENT_SNIPPET (xterm.js WTerminal class as a string)
```

Env: `WORKSPACE_DIR`, `TERMINAL_SHELL`, `TERMINAL_FORCE_PIPE=1`.

## 8. Tests

```bash
node --check lib/terminal.js
node --test "terminal-tests/*.test.js"   # 10 tests, no node-pty needed
```

Covers: pipe-fallback echo/exit-code/persistent state, approval block +
deny + approve + callback, takeover freeze queue/resume/reject/auto,
scrollback seq replay + persistence across managers (restart), cwd
jail escape, env secret stripping, audit hook + redaction, command
timeout interrupt with session survival, idle kill + auto-restart,
mock node-pty (mode/resize/write/exit), realtime publish hook, tool
dispatch + user-only guard, xterm client snippet against a fake
Terminal. Real node-pty is untested here (not installed in this
workspace) — verify once on the VPS after the Docker build (§2).
