# W Agent Mascot

Original baby-robot mascot (hand-drawn SVG in `lib/mascot.js`, no copied art)
pinned in a sticky header, showing what the agent is doing right now.
Zero dependencies, mobile-first, anonymous by default, no telemetry.

## Design

Round dome head, dark face screen, blinking accent eyes, rosy cheeks,
antenna with a pulsing ball, stubby arms, tiny body/feet. Each state gets
its own accent colour, face, prop, and CSS animation:

| State | Status text | Look |
|---|---|---|
| `idle` | Ready when you are | gentle bob, blink, antenna pulse |
| `typing` | Typing a reply… | arms tap alternately, `…` bubble dots bounce |
| `searching` | Searching for that… | head tilts, magnifier sweeps, "o" mouth |
| `browsing` | Browsing the web… | eyes scan side to side, globe pulses |
| `coding` | Writing / running code… | fast arm taps, `</>` prop |
| `calling` | On a voice call… | head ring-shakes, phone + sound arcs |
| `thinking` | Thinking it through… | slow tilt, thought dots, "o" mouth |
| `done` | Done! | happy arc eyes, bounce, green check pop |
| `error` | Something hit a snag | X eyes, shake, red `!` |
| `sleeping` | Resting — tap to wake | closed eyes, slow breathing, floating Z |

Interactions: **tap** = wave (right arm) + re-announce status (wakes from
sleeping); **long-press 550 ms / right-click / 🛡 button** = privacy menu.
Status is `aria-live="polite"`; the mascot is a real `<button>` with a
focus ring. `prefers-reduced-motion` and a manual Reduce-motion toggle kill
all animation; theme follows `prefers-color-scheme` with Auto/Dark/Light
override. Header respects `env(safe-area-inset-top)`.

## Anonymous mode (default ON)

- Name shows generic **"Agent"**; anything marked `data-identity` in the app
  is hidden (`body.wm-anon [data-identity]{display:none}`).
- Anything marked `data-preview` is blurred; press-and-hold peeks
  (`body.wm-blur-previews [data-preview]`, `:active` unblurs).
- **No telemetry, hard-locked**: the client snippet contains no
  `fetch`/`XHR`/`sendBeacon`/`WebSocket` and no URLs at all; the
  `telemetry`/`localOnly` prefs cannot be flipped by defaults, saved prefs,
  or `setPref`.
- Prefs persist in `localStorage` (`w-mascot-prefs-v1`) on the device only.

Privacy menu toggles: Anonymous mode, Hide name & identity, Blur previews,
Reduce motion, Theme.

## Wiring (parent — `server.js` / `public/index.html` not touched here)

```js
const mascot = require('./lib/mascot');
// inject once before </body>; auto-mounts a sticky header at body top,
// or into #w-mascot-root if that element exists:
html = html.replace('</body>', mascot.CLIENT_SNIPPET + '</body>');
// custom name / defaults: mascot.clientSnippet({ name: 'W Agent', defaults: {...} })
// no-JS first paint:      mascot.renderHeader({ state: 'idle' })  (+ <style>mascot.MASCOT_CSS</style>)
```

Then from app JS, on every tool/agent event:

```js
WMascot.fromToolEvent({ tool: 'browser_navigate', status: 'running' }); // browsing
WMascot.fromToolEvent('browser_search');                                 // searching
WMascot.setState('typing');            // direct state (+ optional status text)
WMascot.setState('done', 'Sent!');     // custom status, textContent-only (XSS-safe)
WMascot.setAnonymous(true);
WMascot.wave(); WMascot.openPrivacy(); WMascot.getState(); WMascot.getPrefs();
WMascot.destroy();
```

Mark sensitive app UI for anonymous mode:

```html
<span data-identity>Wali</span>
<div data-preview>…screenshot / message preview…</div>
```

## Tool-event → state mapping

`stateFromToolEvent(event)` (server) / `WMascot.fromToolEvent(event)`
(client) accept a tool-name string or `{type, tool, name, status, phase,
state}`. An explicit valid `state` wins. Otherwise ordered regex rules run
over the joined fields — order matters, so `browser_search` → `searching`
(not browsing) and `{tool:'browser_navigate', status:'done'}` → `done`:

`error/fail/denied/timeout` → error · `done/complete/success` → done ·
`sleep/inactive/offline` → sleeping · `search/lookup/query/research` →
searching · `voice_call/call/phone/voice_/tts/stt` → calling ·
`browser/navigate/click/screenshot/reader_` → browsing ·
`terminal/code/shell/diff/github/deploy` → coding ·
`stream/token/delta/message/reply` → typing ·
`plan/subagent/media/image/video` → thinking · unknown tool → thinking ·
empty event → idle.

## Server API (`lib/mascot.js`)

```js
const { STATES, STATE_META, ANONYMOUS_DEFAULTS, TOOL_RULES,
        normalizeState, stateFromToolEvent, escapeHtml,
        renderMascotSVG, renderHeader, clientSnippet, CLIENT_SNIPPET,
        MASCOT_CSS, createMascot } = require('./lib/mascot');

renderMascotSVG({ state, size, label, idSuffix }) // standalone SVG string
const m = createMascot({ doneReturnMs: 4000, sleepAfterMs: 5*60e3 });
const off = m.subscribe(e => rt.broadcast('mascot', e)); // {state, previous, status, ts}
m.fromToolEvent({ tool: 'terminal_run' });               // -> coding
m.setState('done');                                      // auto -> idle after doneReturnMs
m.getState(); m.getStatus(); off(); m.destroy();
```

`done`/`error` auto-return to `idle`; optional inactivity → `sleeping`.
Timers are `unref`'d. All interpolated strings are HTML-escaped; client
status/name are set via `textContent`; snippet config JSON escapes
`<`/`>` so a hostile name cannot break out of the `<script>` block.

## Tests

`node --test mascot-tests/mascot.test.js` — 7 tests: state/meta/SVG hooks,
30-case mapping table, anonymous defaults + telemetry lock, XSS escaping,
snippet validity (compiles via `vm.Script`, sticky/a11y/motion/theme
hooks, zero network primitives), client runtime in a fake DOM (mount,
setState, mapping, prefs persistence), server mirror subscribe/auto-return.
