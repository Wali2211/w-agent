# W Agent Browser Fleet

Parallel browser tasks on top of `lib/browser.js` (`BrowserManager`,
unchanged): run lots of browser jobs at once, watch any of them live,
take over mid-task, hand control back, and keep logged-in sessions
across restarts. `lib/browser-fleet.js`, zero new dependencies.

## Architecture

```
core (model loop, planner/critic, approvals UI)
  │  submit({chatId, goal|steps|run, priority, type})
  ▼
BrowserFleet ── priority+fairness queue ── RAM-profile concurrency
  ├─ slot 0: BrowserManager ─► Chromium #1 ─► per-chat contexts/tabs
  ├─ slot 1: BrowserManager ─► Chromium #2 ─► per-chat contexts/tabs
  └─ ...        (adblock + approval gates inherited per manager)
  ├─ live frames ─► publish(`task:<id>`,'browser:frame',…,volatile) / onFrame
  ├─ state ───────► publish(`task:<id>`+`chat:<id>`,'browser:state')
  ├─ sessions ────► $DATA/browser-fleet/sessions/<chat>.session.json (AES-256-GCM)
  └─ downloads ───► index over each slot's per-chat download dirs
```

A **slot** is one Chromium process. A **chat is pinned to one slot**
(affinity) so its isolated context/session is reused across tasks; it
waits rather than migrating if its slot's tabs are fully reserved.
Crash isolation is per slot: one Chromium dying restarts only that
slot, rescues/re-imports its chats' sessions, and requeues its tasks.

## RAM profiles and the math

Headless Chromium (see `docs/BROWSER.md`): ~250MB base per browser
process, ~50–150MB per typical tab/context, heavy SPAs spike higher;
adblocking saves RAM (trackers/ad iframes never load). Node+core
~200–400MB, filter engine ~50–100MB **per slot** (each manager parses
its own lists — the main cost of multiple browsers; seed list only
until first launch per slot).

| Profile | Browsers | Tabs total | Tabs/browser | Max concurrent tasks | Est. fleet RAM |
|---|---|---|---|---|---|
| `2gb` | 1 | 3 | 3 | 2 | ~0.7–1.1GB |
| `4gb` (Altare) | 2 | 6 | 3 | 4 | ~1.4–2.2GB |
| `8gb` | 4 | 12 | 3 | 8 | ~2.8–4.4GB |
| `16gb` | 6 | 24 | 4 | 12 | ~4.5–7GB |

4GB check: 2×(250 base + 75 filters) + 6×100 tabs ≈ 1.25GB typical,
~2.2GB heavy — leaves ≥1.5GB for OS/core/model loops. `maxTasks` is
below the tab count because each task also runs a model loop
(CPU/RAM) in core. Browsers launch lazily (zero RAM until first task
on that slot) and idle-close via BrowserManager's own timer.

Profile selection: `opts.profile` (`'4gb'` or `{browsers,tabs,maxTasks}`),
else `FLEET_RAM_GB`, else `os.totalmem()`. Per-task `estTabs`
(default 1) reserves tab capacity on its slot up front.

**Queue order:** effective priority (`priority` + 1 per `agingMs`=30s
waited, anti-starvation) → least-served chat (fairness: one chat
can't monopolise) → FIFO. Paused/takeover tasks keep their tab
reservation (their pages stay alive for the user).

## Task lifecycle

States: `queued → running ⇄ paused`, `running/paused → takeover →
running` (handback), terminal `done | failed | cancelled`.

Three task shapes:

```js
fleet.submit({ chatId, goal: 'compare prices…', type: 'research', priority: 2 });
fleet.submit({ chatId, steps: [{tool:'browser_open',args:{url}}, …] });
fleet.submit({ chatId, run: async (ctx) => {           // in-process only
  const { tabId } = await ctx.browser.openTab(url);
  const snap = await ctx.checkpoint();  // waits out pause/takeover;
                                        // returns handback snapshot
  return ctx.browser.domText(tabId);
}});
```

`ctx.browser` is a guarded facade over BrowserManager (chatId bound):
`openTab navigate back reload click fill type submit pressKey scroll
waitFor evaluate screenshot pdf domText snapshot cookies setCookies
clearStorage listTabs closeTab waitDownload listDownloads readUrl`.
Every action passes the gate — it **waits while paused/takeover** and
throws after cancel. An action already in flight when pause/takeover
lands finishes (aborting mid-CDP is unsafe); the freeze applies to
the next action. `run()` code that never calls the browser or
`ctx.checkpoint()` can't be frozen — checkpoint in long loops.

### Intelligence hooks (core owns the model; fleet owns the plumbing)

- `planner(task, route) → steps[]` for goal tasks.
- `critic(task, result, route) → {ok, note?, steps?}` — `!ok` re-runs
  with critic/planner steps (or re-invokes `run`, note on
  `ctx.criticNote`), up to `maxCriticRounds` (default 1).
- `routes: {research:{model:'…'}, shopping:{…}, default:{…}}` —
  model routing by task `type`, passed to planner/critic and on
  `ctx.route`. Fleet itself makes no model calls.
- `onHandback(task, snapshot)` — re-plan from what the user left.

## Takeover + live view (UI design)

`takeover(taskId,{by})` freezes agent actions and starts the frame
stream; `userAction(taskId, tool, args)` drives the same tab as the
human (approval gates still apply); `handback(taskId,{note})`
snapshots `{tabs, page:{url,title,textExcerpt,controls}, cookieCount}`
and releases the agent, whose next `checkpoint()`/action sees it.

Frames: JPEG screenshot at `frameFps` (default 2, max 10), skipped if
the previous frame is still capturing (backpressure, counted as
dropped). Payload `{taskId, chatId, tabId, seq, ts, mime, bytes,
base64, state}` delivered via `onFrame` and
`publish('task:<id>','browser:frame',frame,{volatile:true})` —
volatile = no realtime history storage, drop-if-slow per client.
`liveView:'always'` streams running tasks too (watch without taking
over); `'off'` disables. `startLiveView/stopLiveView` per task.

Suggested UI (core/public worker):

- **Fleet board**: one card per task (state chip, goal, chat, slot,
  elapsed) from `browser:state` events on `chat:<id>`; live thumbnail
  = latest frame (only subscribe frames for visible cards).
- **Task view**: big live frame (`<img src=data:image/jpeg;base64,…>`,
  swap on `seq` increase), state banner, buttons Pause/Resume/
  Take over/Hand back/Cancel. During takeover show a click layer:
  map click coordinates → `browser_click` is selector-based, so v1
  human driving = navigate box + click-by-text + type/fill fields +
  scroll buttons via `userAction`; coordinate clicking needs a
  BrowserManager `mouse` method (not added — `lib/browser.js` owned
  elsewhere; noted as follow-up).
- **Approval prompts** arrive through core's `approve` callback
  (fleet annotates `taskId`); show them on the task card, never
  auto-approve. Denial fails that action with `APPROVAL_REQUIRED`.
- Bandwidth: 1365×900 JPEG q80 ≈ 60–200KB/frame → 2fps ≈
  0.1–0.4MB/s per watched task. Fine on LAN/VPS-direct; on slow
  links drop to 1fps or viewport 1024×700 via `managerOpts.viewport`.

## Session persistence (stay logged in)

`exportSession(chatId)` collects cookies from all the chat's tabs +
local/session storage for each open tab's origin + tab URLs, and
persists **AES-256-GCM encrypted** to
`$DATA/browser-fleet/sessions/<chat>.session.json` (mode 0600, atomic
rename). Key from `opts.sessionKey` / env `FLEET_SESSION_KEY` (any
string, sha256-derived). **Plaintext persistence is refused** unless
`allowPlaintextSessions:true` — cookies are credentials.
`importSession(chatId)` reopens a tab, sets cookies, revisits each
origin to restore storage, lands on the last tab URL. Export before
shutdown / on handback; import on first task after restart (core
policy). Limits: storage for origins with no open tab isn't captured
(Chromium partitions per origin); cookies are captured in full.
Session cookies without expiry may still die server-side — that's
the site's call.

## Downloads, crash restart, metrics

- `listDownloads(chatId)` / `indexDownloads()` scan slot download
  dirs into an index `{id, chatId, name, path, bytes, mtime,
  slotIndex}`, skipping `.crdownload`, pruning vanished files.
  `downloadStats()` totals.
- Crash: action errors matching disconnect/target-closed, or
  `checkHealth()`/watchdog (`watchdogMs`) finding a dead browser
  under live tasks → slot manager replaced, sessions rescued
  (export-or-persisted) and re-imported, tasks requeued
  (`attempts < maxRestarts`, default 2; steps resume at `stepIndex`,
  `run()` re-invokes from the start — keep it idempotent, or set
  `restartable:false`).
- `metrics()`: submitted/done/failed/cancelled, avg wait/run ms,
  peak concurrency, queue depth, pauses/takeovers/handbacks, frames
  sent/dropped, approvals asked/denied, crashes/restarts, sessions
  exported/imported, aggregate adblock `blockedTotal`.
  `status()`: profile, per-slot chats/reservedTabs/restarts + each
  manager's own status, task counts by state.

## Integration for core

```js
const { BrowserFleet, toolDefinitions, dispatchFleetTool } = require('./lib/browser-fleet');
const fleet = new BrowserFleet({
  profile: process.env.FLEET_PROFILE || '4gb',       // Altare
  dataDir: path.join(WS, 'browser-fleet'),
  managerOpts: { chromiumPath: chromePath(), adblock: true },
  approve: askUserInChat,                            // ({action,chatId,url,detail,taskId})
  publish: (ch, ev, data, o) => realtime.publish(ch, ev, data, o),
  planner, critic, routes: { research: {model: FAST}, default: {model: BIG} },
});
// register toolDefinitions (13 browser_fleet_* tools), route:
//   await dispatchFleetTool(fleet, name, args, { chatId })
```

Env: `FLEET_RAM_GB`, `FLEET_SESSION_KEY`, plus all BrowserManager env
(`CHROMIUM_PATH`, `BROWSER_WS_ENDPOINT`, `BROWSER_ADBLOCK`, …).
Remote-CDP slots: pass `managerOpts.wsEndpoint` — note all slots
would share that endpoint; per-slot endpoints need `createManager`.

## Verified (2026-12-29)

- `node --check lib/browser-fleet.js` ✅
- `node --test "fleet-tests/*.test.js"` — **14/14 pass** (mock
  BrowserManager): RAM profiles, concurrency cap, priority+fairness,
  tab reservation, pause/resume freeze, takeover freeze + frames +
  publish + userAction + handback snapshot, approval gate preserved
  (denied without approver / annotated with taskId), encrypted
  session roundtrip (no plaintext cookie on disk, 0600, wrong key
  fails, plaintext refused), crash restart + requeue, planner/critic/
  routing, download index/prune, cancel, fleet tools dispatch, chat
  affinity + adblock inheritance.
- Real `BrowserManager` construction via default factory ✅ (lazy —
  no Chromium in this dev env, `chromiumExists:false`; existing
  `browser-tests` still 7/7). Live multi-Chromium + frame stream
  must be smoke-tested on Altare/Docker.

## Honest limits

- Screenshot-stream live view, not WebRTC/CDP screencast: 2fps
  default, no coordinate mouse/keyboard passthrough yet (human
  drives via navigate/click-by-text/fill/scroll `userAction`s).
  CDP `Page.startScreencast` is the upgrade path.
- Freeze is cooperative: in-flight action completes; `run()` code
  must hit the facade/`checkpoint()` to freeze or cancel.
- Queue/tasks are in-memory: a core restart loses queued tasks
  (sessions + downloads persist; re-submit goals). Persisting the
  queue needs core's DB — `listTasks()` views are serializable.
- Each slot re-parses filter lists (~50–100MB RAM each) — sharing
  one FilterEngine across managers would need a `lib/browser.js`
  change (owned elsewhere). Remote-CDP per-slot endpoints likewise
  go through `createManager`.
- "Uncensored" is content policy: approval gates, SSRF guard, and
  adblock behaviour are inherited unchanged; no CAPTCHA solving.
