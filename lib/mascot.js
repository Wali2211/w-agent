'use strict';
/* W Agent — Mascot (lib/mascot.js) · zero deps, Node >=18 + browser
 *
 * Original baby-robot mascot (hand-drawn SVG below, no copied art) that
 * lives in a sticky header and shows what the agent is doing right now:
 * idle / typing / searching / browsing / coding / calling / thinking /
 * done / error / sleeping. Tap = wave + status. Long-press (or
 * right-click) = privacy menu.
 *
 * Anonymous by default: generic name, identity elements hidden, previews
 * blurred, NO telemetry (the client snippet makes no network calls at
 * all), settings persist in localStorage on the device only.
 *
 * Parent wiring (not done here — server.js / public/index.html untouched):
 *   const mascot = require('./lib/mascot');
 *   // inject once into the page <body> (auto-mounts a sticky header,
 *   // or mounts into #w-mascot-root if present):
 *   html = html.replace('</body>', mascot.CLIENT_SNIPPET + '</body>');
 *   // then from app JS, on every tool/agent event:
 *   WMascot.fromToolEvent({ tool: 'browser_navigate', status: 'running' });
 *   WMascot.setState('typing');           // or a direct state
 *   WMascot.setAnonymous(true);
 * Server-side mirror (optional, e.g. to broadcast over realtime):
 *   const m = mascot.createMascot({ sleepAfterMs: 5 * 60e3 });
 *   m.subscribe(e => rt.broadcast('mascot', e));
 *   m.fromToolEvent({ tool: 'terminal_run' });   // -> 'coding'
 */

const STATES = ['idle', 'typing', 'searching', 'browsing', 'coding',
  'calling', 'thinking', 'done', 'error', 'sleeping'];

const STATE_META = {
  idle:      { label: 'Idle',      status: 'Ready when you are',      accent: '#38bdf8' },
  typing:    { label: 'Typing',    status: 'Typing a reply…',         accent: '#a78bfa' },
  searching: { label: 'Searching', status: 'Searching for that…',     accent: '#fbbf24' },
  browsing:  { label: 'Browsing',  status: 'Browsing the web…',       accent: '#34d399' },
  coding:    { label: 'Coding',    status: 'Writing / running code…', accent: '#f472b6' },
  calling:   { label: 'Calling',   status: 'On a voice call…',        accent: '#fb923c' },
  thinking:  { label: 'Thinking',  status: 'Thinking it through…',    accent: '#818cf8' },
  done:      { label: 'Done',      status: 'Done!',                   accent: '#4ade80' },
  error:     { label: 'Error',     status: 'Something hit a snag',    accent: '#f87171' },
  sleeping:  { label: 'Sleeping',  status: 'Resting — tap to wake',   accent: '#94a3b8' },
};

/* Anonymous-first defaults. telemetry is hard-off: there is no code path
 * in the client snippet that sends anything anywhere. */
const ANONYMOUS_DEFAULTS = Object.freeze({
  anonymous: true,     // master switch
  hideName: true,      // generic "Agent" name, hide [data-identity]
  blurPreviews: true,  // blur [data-preview] until pressed
  telemetry: false,    // always false — not user-enableable
  localOnly: true,     // prefs in localStorage only, never synced
  reduceMotion: false, // OR'd with prefers-reduced-motion
  theme: 'auto',       // 'auto' | 'dark' | 'light'
});

/* Tool-event -> state rules, checked in order against
 * "type tool name status phase" (lowercased). Order matters:
 * browser_search must hit 'searching' before 'browsing', and a finished
 * browser task (status:'done') must read as done, not browsing. */
const TOOL_RULES = [
  ['error',    '(error|fail|denied|crash|exception|timed?_?out)'],
  ['done',     '(^|[_\\s-])(done|complete|completed|success|succeeded|finished)($|[_\\s-])'],
  ['sleeping', '(sleep|inactive|offline|hibernat)'],
  ['searching','(search|lookup|look_up|find_|query|research|google|bing|duckduckgo)'],
  ['calling',  '(voice_call|call_|_call|phone|dial|ring|voice_|tts|stt|speak|listen)'],
  ['browsing', '(browser|navigate|click|fill|submit|screenshot|snapshot|web_|url|fetch_page|reader_|page_)'],
  ['coding',   '(terminal|code|shell|diff|github|repo|compile|build|deploy|render_|exec|script)'],
  ['typing',   '(typing|stream|token|delta|message|reply|chat|compose|write_text)'],
  ['thinking', '(think|plan|reason|subagent|agent|memory|goal|task|media|image|video|film|analy)'],
];
const COMPILED_RULES = TOOL_RULES.map(([s, p]) => [s, new RegExp(p)]);

function normalizeState(state) {
  const s = String(state == null ? '' : state).trim().toLowerCase();
  return STATES.includes(s) ? s : null;
}

/* Accepts: 'browser_navigate' | {tool} | {name} | {type, status, phase}
 * | {state} (explicit valid state wins). Unknown tool-ish event ->
 * 'thinking' (something is working); empty event -> 'idle'. */
function stateFromToolEvent(event) {
  if (event && typeof event === 'object' && normalizeState(event.state))
    return normalizeState(event.state);
  const text = (typeof event === 'string' ? event
    : event && typeof event === 'object'
      ? [event.type, event.tool, event.name, event.status, event.phase]
          .filter(Boolean).join(' ')
      : '').toLowerCase();
  if (!text.trim()) return 'idle';
  for (const [state, re] of COMPILED_RULES) if (re.test(text)) return state;
  return 'thinking';
}

function escapeHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------------- original SVG mascot ----------------
 * Round baby robot: dome head, dark face screen, blinking eyes, rosy
 * cheeks, antenna with a glowing ball, stubby arms that wave/type, and a
 * per-state prop (magnifier, globe, </>, phone, thought dots, check…). */
function renderMascotSVG(opts) {
  opts = opts || {};
  const state = normalizeState(opts.state) || 'idle';
  const size = Math.min(256, Math.max(24, Number(opts.size) || 56));
  const suffix = String(opts.idSuffix || 'a').replace(/[^a-zA-Z0-9_-]/g, '') || 'a';
  const label = escapeHtml(opts.label || ('Agent mascot, ' + STATE_META[state].label));
  return `<svg class="wm-svg" data-state="${state}" width="${size}" height="${size}" viewBox="0 0 120 120" role="img" aria-label="${label}">
<defs><linearGradient id="wm-shell-${suffix}" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" class="wm-stop-a"/><stop offset="1" class="wm-stop-b"/></linearGradient></defs>
<g class="wm-bob">
<line class="wm-antenna" x1="60" y1="24" x2="60" y2="13"/>
<circle class="wm-ball" cx="60" cy="9" r="5.5"/>
<rect class="wm-ear" x="13" y="47" width="9" height="22" rx="4.5"/>
<rect class="wm-ear" x="98" y="47" width="9" height="22" rx="4.5"/>
<g class="wm-arm wm-arm-l"><rect x="27" y="86" width="9" height="21" rx="4.5"/><circle cx="31.5" cy="108" r="5"/></g>
<g class="wm-arm wm-arm-r"><rect x="84" y="86" width="9" height="21" rx="4.5"/><circle cx="88.5" cy="108" r="5"/></g>
<ellipse class="wm-foot" cx="49" cy="112" rx="8" ry="4"/>
<ellipse class="wm-foot" cx="71" cy="112" rx="8" ry="4"/>
<rect class="wm-body" x="41" y="84" width="38" height="24" rx="11"/>
<circle class="wm-belly" cx="60" cy="96" r="5"/>
<g class="wm-head">
<rect class="wm-shell" x="21" y="22" width="78" height="64" rx="27" fill="url(#wm-shell-${suffix})"/>
<rect class="wm-face" x="31" y="33" width="58" height="42" rx="19"/>
<g class="wm-eyes">
<circle class="wm-eye wm-eye-l" cx="48" cy="52" r="5"/><circle class="wm-eye wm-eye-r" cx="72" cy="52" r="5"/>
<circle class="wm-spark" cx="49.8" cy="50.2" r="1.7"/><circle class="wm-spark" cx="73.8" cy="50.2" r="1.7"/>
</g>
<g class="wm-eyes-happy"><path d="M42 54 Q48 46.5 54 54"/><path d="M66 54 Q72 46.5 78 54"/></g>
<g class="wm-eyes-closed"><path d="M42 52 Q48 55 54 52"/><path d="M66 52 Q72 55 78 52"/></g>
<g class="wm-eyes-x"><path d="M43.5 47.5 L52.5 56.5 M52.5 47.5 L43.5 56.5"/><path d="M67.5 47.5 L76.5 56.5 M76.5 47.5 L67.5 56.5"/></g>
<ellipse class="wm-cheek" cx="40" cy="63" rx="5" ry="3.2"/>
<ellipse class="wm-cheek" cx="80" cy="63" rx="5" ry="3.2"/>
<path class="wm-mouth wm-mouth-smile" d="M52.5 63.5 Q60 69.5 67.5 63.5"/>
<circle class="wm-mouth wm-mouth-o" cx="60" cy="66" r="3.2"/>
<path class="wm-mouth wm-mouth-flat" d="M53 66.5 Q60 63 67 66.5"/>
</g>
<g class="wm-prop wm-prop-searching"><circle cx="93" cy="30" r="10"/><line x1="100.5" y1="37.5" x2="108" y2="45"/></g>
<g class="wm-prop wm-prop-browsing"><circle cx="94" cy="31" r="11"/><ellipse cx="94" cy="31" rx="5" ry="11"/><line x1="83" y1="31" x2="105" y2="31"/></g>
<g class="wm-prop wm-prop-coding"><path d="M88 24 L79 32 L88 40"/><path d="M100 24 L109 32 L100 40"/></g>
<g class="wm-prop wm-prop-calling"><path d="M86 22 q-3 12 6 20 q8 7 18 5 l1.5-6 -7-3 -3 3 q-6-3.5-8.5-9.5 l3-3 -2.5-7 z"/><path class="wm-ring" d="M104 14 q6 6 0 13"/><path class="wm-ring wm-ring2" d="M109 10 q9 10 0 21"/></g>
<g class="wm-prop wm-prop-thinking"><circle cx="88" cy="34" r="3"/><circle cx="97" cy="25" r="4.2"/><circle cx="108" cy="14" r="5.6"/></g>
<g class="wm-prop wm-prop-typing"><rect x="76" y="76" width="38" height="20" rx="9"/><circle cx="86" cy="86" r="2.6"/><circle cx="95" cy="86" r="2.6"/><circle cx="104" cy="86" r="2.6"/></g>
<g class="wm-prop wm-prop-done"><circle cx="95" cy="30" r="12"/><path d="M88.5 30.5 L93.5 35.5 L102 25"/></g>
<g class="wm-prop wm-prop-error"><circle cx="95" cy="30" r="12"/><line x1="95" y1="23" x2="95" y2="31.5"/><circle class="wm-dot" cx="95" cy="36" r="1.9"/></g>
<g class="wm-prop wm-prop-sleeping"><text x="88" y="34">Z</text><text class="wm-z2" x="99" y="22">Z</text></g>
</g></svg>`;
}

/* ---------------- CSS (scoped .wm-*, mobile-first) ---------------- */
const MASCOT_CSS = `
.wm-header{position:sticky;top:0;z-index:999;display:flex;align-items:center;gap:10px;
 padding:6px 12px;padding-top:max(6px,env(safe-area-inset-top));
 background:var(--wm-bar,rgba(255,255,255,.86));color:var(--wm-text,#0f172a);
 -webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);
 border-bottom:1px solid var(--wm-border,rgba(15,23,42,.1));
 font:500 15px/1.3 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wm-header[data-theme="dark"],.wm-menu[data-theme="dark"]{--wm-bar:rgba(13,17,28,.88);
 --wm-text:#e8edf7;--wm-muted:#9aa7bd;--wm-border:rgba(232,237,247,.14);
 --wm-shell-a:#3b4a6b;--wm-shell-b:#232f4a;--wm-face:#0b1020;--wm-menu:#141b2e}
.wm-header[data-theme="light"],.wm-menu[data-theme="light"]{--wm-bar:rgba(255,255,255,.88);
 --wm-text:#0f172a;--wm-muted:#5b6b82;--wm-border:rgba(15,23,42,.1);
 --wm-shell-a:#fdfdff;--wm-shell-b:#c9d8f2;--wm-face:#16203a;--wm-menu:#ffffff}
@media (prefers-color-scheme:dark){
 .wm-header:not([data-theme="light"]),.wm-menu:not([data-theme="light"]){
 --wm-bar:rgba(13,17,28,.88);--wm-text:#e8edf7;--wm-muted:#9aa7bd;
 --wm-border:rgba(232,237,247,.14);--wm-shell-a:#3b4a6b;--wm-shell-b:#232f4a;
 --wm-face:#0b1020;--wm-menu:#141b2e}}
.wm-btn{position:relative;flex:0 0 auto;width:56px;height:56px;padding:0;border:0;
 border-radius:18px;background:transparent;cursor:pointer;-webkit-tap-highlight-color:transparent;
 touch-action:manipulation}
.wm-btn:focus-visible{outline:3px solid var(--wm-accent,#38bdf8);outline-offset:2px}
.wm-btn:active{transform:scale(.95)}
.wm-meta{min-width:0;flex:1 1 auto}
.wm-name{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wm-status{color:var(--wm-muted,#5b6b82);font-size:13px;white-space:nowrap;
 overflow:hidden;text-overflow:ellipsis}
.wm-status::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;
 margin-right:6px;background:var(--wm-accent,#38bdf8);vertical-align:1px}
.wm-shield{flex:0 0 auto;font-size:12px;font-weight:600;color:var(--wm-muted,#5b6b82);
 border:1px solid var(--wm-border,rgba(15,23,42,.15));border-radius:999px;padding:4px 9px;
 background:transparent;cursor:pointer;min-height:32px}
.wm-menu{position:absolute;top:calc(100% + 8px);left:10px;right:10px;max-width:340px;
 background:var(--wm-menu,#fff);color:var(--wm-text,#0f172a);border:1px solid var(--wm-border,rgba(15,23,42,.12));
 border-radius:16px;box-shadow:0 18px 44px rgba(2,6,23,.28);padding:14px;z-index:1000}
.wm-menu[hidden]{display:none}
.wm-menu h2{font-size:15px;margin:0 0 4px}
.wm-menu p{font-size:12.5px;color:var(--wm-muted,#5b6b82);margin:0 0 10px}
.wm-menu label{display:flex;align-items:center;justify-content:space-between;gap:12px;
 padding:9px 2px;font-size:14px;cursor:pointer;border-top:1px solid var(--wm-border,rgba(15,23,42,.08))}
.wm-menu input[type="checkbox"]{width:22px;height:22px;accent-color:#0ea5e9;flex:0 0 auto}
.wm-menu select{font:inherit;font-size:14px;border-radius:8px;padding:5px}
body.wm-anon [data-identity]{display:none!important}
body.wm-blur-previews [data-preview]{filter:blur(9px);transition:filter .15s}
body.wm-blur-previews [data-preview]:active{filter:none}
/* --- mascot artwork --- */
.wm-svg{display:block;overflow:visible}
.wm-stop-a{stop-color:var(--wm-shell-a,#fdfdff)} .wm-stop-b{stop-color:var(--wm-shell-b,#c9d8f2)}
.wm-face{fill:var(--wm-face,#16203a)}
.wm-ear,.wm-arm rect,.wm-arm circle,.wm-body{fill:var(--wm-shell-b,#c9d8f2)}
.wm-foot{fill:#8fb3e8}.wm-antenna{stroke:#8fb3e8;stroke-width:3.5;stroke-linecap:round}
.wm-ball{fill:var(--wm-accent,#38bdf8)}
.wm-eye{fill:var(--wm-accent,#38bdf8)} .wm-spark{fill:#fff;opacity:.9}
.wm-cheek{fill:#f9a8d4;opacity:.75}
.wm-mouth{fill:none;stroke:#e8f2ff;stroke-width:2.6;stroke-linecap:round}
.wm-mouth-o{fill:#e8f2ff;stroke:none}
.wm-belly{fill:var(--wm-accent,#38bdf8);opacity:.85}
.wm-eyes-happy path,.wm-eyes-closed path,.wm-eyes-x path{fill:none;stroke:var(--wm-accent,#38bdf8);
 stroke-width:3.2;stroke-linecap:round}
.wm-eyes-happy,.wm-eyes-closed,.wm-eyes-x,.wm-mouth-o,.wm-mouth-flat,.wm-prop{display:none}
.wm-prop{stroke:var(--wm-accent,#38bdf8);fill:none;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
.wm-prop circle{fill:var(--wm-menu,#fff)} .wm-prop-typing rect{fill:var(--wm-menu,#fff)}
.wm-prop-typing circle,.wm-prop-thinking circle,.wm-prop-error .wm-dot{fill:var(--wm-accent,#38bdf8);stroke:none}
.wm-prop-done circle{fill:#22c55e;stroke:none}.wm-prop-done path{stroke:#fff;stroke-width:3.6}
.wm-prop-error circle{fill:#ef4444;stroke:none}.wm-prop-error line{stroke:#fff;stroke-width:3.6}
.wm-prop-error .wm-dot{fill:#fff}
.wm-prop-calling path:first-child{fill:var(--wm-accent,#fb923c);stroke:none}
.wm-prop-sleeping text{fill:var(--wm-accent,#94a3b8);stroke:none;font:700 15px system-ui,sans-serif}
.wm-prop-sleeping .wm-z2{font-size:11px;opacity:.7}
/* per-state face + prop */
.wm-svg[data-state="searching"] .wm-prop-searching,.wm-svg[data-state="browsing"] .wm-prop-browsing,
.wm-svg[data-state="coding"] .wm-prop-coding,.wm-svg[data-state="calling"] .wm-prop-calling,
.wm-svg[data-state="thinking"] .wm-prop-thinking,.wm-svg[data-state="typing"] .wm-prop-typing,
.wm-svg[data-state="done"] .wm-prop-done,.wm-svg[data-state="error"] .wm-prop-error,
.wm-svg[data-state="sleeping"] .wm-prop-sleeping{display:block}
.wm-svg[data-state="done"] .wm-eyes,.wm-svg[data-state="sleeping"] .wm-eyes,
.wm-svg[data-state="error"] .wm-eyes{display:none}
.wm-svg[data-state="done"] .wm-eyes-happy{display:block}
.wm-svg[data-state="sleeping"] .wm-eyes-closed{display:block}
.wm-svg[data-state="error"] .wm-eyes-x{display:block}
.wm-svg[data-state="thinking"] .wm-mouth-smile,.wm-svg[data-state="searching"] .wm-mouth-smile,
.wm-svg[data-state="error"] .wm-mouth-smile,.wm-svg[data-state="sleeping"] .wm-mouth-smile{display:none}
.wm-svg[data-state="thinking"] .wm-mouth-o,.wm-svg[data-state="searching"] .wm-mouth-o{display:block}
.wm-svg[data-state="error"] .wm-mouth-flat,.wm-svg[data-state="sleeping"] .wm-mouth-flat{display:block}
/* --- animation --- */
.wm-bob{animation:wm-bob 2.6s ease-in-out infinite;transform-box:fill-box;transform-origin:center}
.wm-eye,.wm-spark{animation:wm-blink 4.4s infinite;transform-box:fill-box;transform-origin:center}
.wm-ball{animation:wm-pulse 1.8s ease-in-out infinite;transform-box:fill-box;transform-origin:center}
.wm-head{transform-box:fill-box;transform-origin:50% 85%}
.wm-arm{transform-box:fill-box;transform-origin:50% 8%}
.wm-prop{transform-box:fill-box;transform-origin:center}
@keyframes wm-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}
@keyframes wm-blink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.08)}}
@keyframes wm-pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.28);opacity:.75}}
@keyframes wm-wave{0%,100%{transform:rotate(0)}20%{transform:rotate(-128deg)}45%{transform:rotate(-102deg)}
 70%{transform:rotate(-130deg)}}
@keyframes wm-tap-l{0%,100%{transform:rotate(14deg)}50%{transform:rotate(-16deg)}}
@keyframes wm-tap-r{0%,100%{transform:rotate(-14deg)}50%{transform:rotate(16deg)}}
@keyframes wm-tilt{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(5deg)}}
@keyframes wm-scan{0%,100%{transform:translateX(-2.4px)}50%{transform:translateX(2.4px)}}
@keyframes wm-sweep{0%,100%{transform:translate(0,0) rotate(-7deg)}50%{transform:translate(-4px,3px) rotate(7deg)}}
@keyframes wm-shake{0%,100%{transform:translateX(0)}20%{transform:translateX(-2.6px)}
 40%{transform:translateX(2.6px)}60%{transform:translateX(-2px)}80%{transform:translateX(2px)}}
@keyframes wm-ring{0%,100%{opacity:.25}50%{opacity:1}}
@keyframes wm-pop{0%{transform:scale(.4)}60%{transform:scale(1.18)}100%{transform:scale(1)}}
@keyframes wm-bounce{0%{transform:translateY(0)}35%{transform:translateY(-8px)}
 65%{transform:translateY(1px)}100%{transform:translateY(0)}}
@keyframes wm-breathe{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(1.6px) scale(.99)}}
@keyframes wm-float-z{0%,100%{transform:translateY(0);opacity:.95}50%{transform:translateY(-4px);opacity:.55}}
@keyframes wm-dot{0%,60%,100%{transform:translateY(0)}30%{transform:translateY(-3.4px)}}
.wm-svg[data-state="typing"] .wm-arm-l,.wm-svg[data-state="coding"] .wm-arm-l{animation:wm-tap-l .34s ease-in-out infinite}
.wm-svg[data-state="typing"] .wm-arm-r,.wm-svg[data-state="coding"] .wm-arm-r{animation:wm-tap-r .34s ease-in-out infinite}
.wm-svg[data-state="coding"] .wm-arm-l,.wm-svg[data-state="coding"] .wm-arm-r{animation-duration:.22s}
.wm-svg[data-state="typing"] .wm-prop-typing circle{animation:wm-dot .9s ease-in-out infinite}
.wm-svg[data-state="typing"] .wm-prop-typing circle:nth-child(3){animation-delay:.15s}
.wm-svg[data-state="typing"] .wm-prop-typing circle:nth-child(4){animation-delay:.3s}
.wm-svg[data-state="searching"] .wm-head{animation:wm-tilt 1.5s ease-in-out infinite}
.wm-svg[data-state="searching"] .wm-prop-searching{animation:wm-sweep 1.5s ease-in-out infinite}
.wm-svg[data-state="browsing"] .wm-eyes{animation:wm-scan 1.7s ease-in-out infinite}
.wm-svg[data-state="browsing"] .wm-prop-browsing{animation:wm-pulse 1.7s ease-in-out infinite}
.wm-svg[data-state="calling"] .wm-head{animation:wm-shake .55s ease-in-out infinite}
.wm-svg[data-state="calling"] .wm-ring{animation:wm-ring .8s ease-in-out infinite}
.wm-svg[data-state="calling"] .wm-ring2{animation-delay:.25s}
.wm-svg[data-state="thinking"] .wm-head{animation:wm-tilt 2.4s ease-in-out infinite}
.wm-svg[data-state="thinking"] .wm-prop-thinking circle{animation:wm-dot 1.3s ease-in-out infinite}
.wm-svg[data-state="done"] .wm-bob{animation:wm-bounce .8s ease-in-out 2}
.wm-svg[data-state="done"] .wm-prop-done{animation:wm-pop .45s ease-out}
.wm-svg[data-state="error"] .wm-bob{animation:wm-shake .45s ease-in-out 2}
.wm-svg[data-state="sleeping"] .wm-bob{animation:wm-breathe 3.6s ease-in-out infinite}
.wm-svg[data-state="sleeping"] .wm-prop-sleeping{animation:wm-float-z 2.6s ease-in-out infinite}
.wm-svg[data-state="sleeping"] .wm-ball{animation:none;opacity:.35}
.wm-waving .wm-arm-r{animation:wm-wave 1.15s ease-in-out!important}
@media (prefers-reduced-motion:reduce){
 .wm-header *,body.wm-reduce-motion .wm-header *{animation:none!important;transition:none!important}}
body.wm-reduce-motion .wm-svg *{animation:none!important}
`;

/* ---------------- client runtime (serialized into the snippet) ----------------
 * Self-contained: no closure refs, no network, status/name via textContent. */
function clientMain(cfg) {
  'use strict';
  var KEY = 'w-mascot-prefs-v1';
  var prefs = {};
  for (var k in cfg.defaults) prefs[k] = cfg.defaults[k];
  try {
    var saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (var k2 in prefs) if (k2 in saved && k2 !== 'telemetry' && k2 !== 'localOnly')
      prefs[k2] = saved[k2];
  } catch (e) { /* private mode: run on defaults, persist nothing */ }
  prefs.telemetry = false; prefs.localOnly = true;

  var state = 'idle', header = null, svg = null, nameEl = null, statusEl = null,
      menu = null, shieldEl = null, waveTimer = 0, longTimer = 0, longFired = false;

  function save() { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (e) {} }
  function meta(s) { return cfg.meta[s] || cfg.meta.idle; }

  function applyPrefs() {
    document.body.classList.toggle('wm-anon', !!(prefs.anonymous && prefs.hideName));
    document.body.classList.toggle('wm-blur-previews', !!(prefs.anonymous && prefs.blurPreviews));
    document.body.classList.toggle('wm-reduce-motion', !!prefs.reduceMotion);
    if (header) {
      if (prefs.theme === 'auto') header.removeAttribute('data-theme');
      else header.setAttribute('data-theme', prefs.theme);
      if (menu) {
        if (prefs.theme === 'auto') menu.removeAttribute('data-theme');
        else menu.setAttribute('data-theme', prefs.theme);
      }
    }
    if (nameEl) nameEl.textContent =
      (prefs.anonymous && prefs.hideName) ? 'Agent' : cfg.name;
    if (shieldEl) shieldEl.textContent = prefs.anonymous ? '🛡 Anonymous' : '🛡 Privacy';
    syncMenu();
  }

  function setState(next, statusText) {
    if (!cfg.meta[next]) next = 'idle';
    state = next;
    if (svg) {
      svg.setAttribute('data-state', next);
      svg.setAttribute('aria-label', 'Agent mascot, ' + meta(next).label);
    }
    if (header) header.style.setProperty('--wm-accent', meta(next).accent);
    if (statusEl) statusEl.textContent =
      typeof statusText === 'string' && statusText ? statusText.slice(0, 90)
        : meta(next).status;
    return next;
  }

  function fromToolEvent(event) {
    var text = '';
    if (typeof event === 'string') text = event;
    else if (event && typeof event === 'object') {
      if (event.state && cfg.meta[event.state]) return setState(event.state, event.statusText);
      text = [event.type, event.tool, event.name, event.status, event.phase]
        .filter(Boolean).join(' ');
    }
    text = text.toLowerCase();
    if (!text.trim()) return setState('idle');
    for (var i = 0; i < cfg.rules.length; i++)
      if (new RegExp(cfg.rules[i][1]).test(text)) return setState(cfg.rules[i][0]);
    return setState('thinking');
  }

  function wave() {
    if (!header) return;
    header.classList.remove('wm-waving');
    void header.offsetWidth; /* restart animation */
    header.classList.add('wm-waving');
    clearTimeout(waveTimer);
    waveTimer = setTimeout(function () { header.classList.remove('wm-waving'); }, 1250);
  }

  function toggleMenu(open) {
    if (!menu) return;
    menu.hidden = open === undefined ? !menu.hidden : !open;
    if (!menu.hidden) { var f = menu.querySelector('input,select'); if (f) f.focus(); }
  }

  function syncMenu() {
    if (!menu) return;
    var boxes = menu.querySelectorAll('input[data-pref]');
    for (var i = 0; i < boxes.length; i++)
      boxes[i].checked = !!prefs[boxes[i].getAttribute('data-pref')];
    var sel = menu.querySelector('select[data-pref="theme"]');
    if (sel) sel.value = prefs.theme;
  }

  function buildMenu() {
    menu = document.createElement('div');
    menu.className = 'wm-menu'; menu.hidden = true;
    menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', 'Mascot privacy settings');
    menu.innerHTML =
      '<h2>Privacy</h2><p>No telemetry — the mascot sends nothing anywhere. ' +
      'Settings stay in this browser only.</p>' +
      '<label>Anonymous mode<input type="checkbox" data-pref="anonymous"></label>' +
      '<label>Hide name &amp; identity<input type="checkbox" data-pref="hideName"></label>' +
      '<label>Blur previews (press to peek)<input type="checkbox" data-pref="blurPreviews"></label>' +
      '<label>Reduce motion<input type="checkbox" data-pref="reduceMotion"></label>' +
      '<label>Theme<select data-pref="theme"><option value="auto">Auto</option>' +
      '<option value="dark">Dark</option><option value="light">Light</option></select></label>';
    menu.addEventListener('change', function (ev) {
      var key = ev.target.getAttribute('data-pref'); if (!key) return;
      prefs[key] = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value;
      save(); applyPrefs();
    });
    menu.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') toggleMenu(false);
    });
    header.appendChild(menu);
  }

  function mount(root) {
    if (header) return api;
    header = document.createElement('header');
    header.className = 'wm-header';
    header.innerHTML =
      '<button type="button" class="wm-btn" aria-label="Agent mascot. Tap to wave, long-press for privacy settings">' +
      cfg.svg + '</button>' +
      '<div class="wm-meta"><div class="wm-name"></div>' +
      '<div class="wm-status" role="status" aria-live="polite"></div></div>' +
      '<button type="button" class="wm-shield" aria-haspopup="dialog"></button>';
    var host = root || document.getElementById('w-mascot-root');
    if (host) host.appendChild(header);
    else document.body.insertBefore(header, document.body.firstChild);
    svg = header.querySelector('.wm-svg');
    nameEl = header.querySelector('.wm-name');
    statusEl = header.querySelector('.wm-status');
    shieldEl = header.querySelector('.wm-shield');
    buildMenu(); applyPrefs(); setState(state);

    var btn = header.querySelector('.wm-btn');
    btn.addEventListener('pointerdown', function () {
      longFired = false;
      clearTimeout(longTimer);
      longTimer = setTimeout(function () { longFired = true; toggleMenu(true); }, 550);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) {
      btn.addEventListener(t, function () { clearTimeout(longTimer); });
    });
    btn.addEventListener('contextmenu', function (ev) {
      ev.preventDefault(); longFired = true; toggleMenu(true);
    });
    btn.addEventListener('click', function () {
      if (longFired) { longFired = false; return; }
      if (state === 'sleeping') setState('idle');
      wave();
      if (statusEl) statusEl.textContent = meta(state).status; /* re-announce */
    });
    shieldEl.addEventListener('click', function () { toggleMenu(); });
    document.addEventListener('pointerdown', function (ev) {
      if (menu && !menu.hidden && !header.contains(ev.target)) toggleMenu(false);
    });
    return api;
  }

  var api = {
    mount: mount,
    setState: setState,
    fromToolEvent: fromToolEvent,
    wave: wave,
    getState: function () { return state; },
    getPrefs: function () { var o = {}; for (var k in prefs) o[k] = prefs[k]; return o; },
    setAnonymous: function (on) { prefs.anonymous = !!on; save(); applyPrefs(); return prefs.anonymous; },
    setPref: function (key, value) {
      if (!(key in prefs) || key === 'telemetry' || key === 'localOnly') return false;
      prefs[key] = value; save(); applyPrefs(); return true;
    },
    openPrivacy: function () { toggleMenu(true); },
    destroy: function () {
      clearTimeout(waveTimer); clearTimeout(longTimer);
      if (header && header.parentNode) header.parentNode.removeChild(header);
      document.body.classList.remove('wm-anon', 'wm-blur-previews', 'wm-reduce-motion');
      header = svg = nameEl = statusEl = menu = shieldEl = null;
    },
  };
  window.WMascot = api;
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', function () { mount(); });
  else mount();
  return api;
}

function clientSnippet(opts) {
  opts = opts || {};
  const cfg = {
    name: String(opts.name || 'W Agent').slice(0, 60),
    meta: STATE_META,
    rules: TOOL_RULES,
    defaults: Object.assign({}, ANONYMOUS_DEFAULTS, opts.defaults || {},
      { telemetry: false, localOnly: true }),
    svg: renderMascotSVG({ state: 'idle', size: 56, idSuffix: 'hdr' }),
  };
  /* JSON is data, never code: escape </script> breakouts + line separators */
  const json = JSON.stringify(cfg)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<style>${MASCOT_CSS}</style>\n<script>(${clientMain.toString()})(${json});</script>`;
}

const CLIENT_SNIPPET = clientSnippet();

/* Server-rendered header (no-JS first paint / SSR): same look, static. */
function renderHeader(opts) {
  opts = opts || {};
  const state = normalizeState(opts.state) || 'idle';
  const anon = opts.anonymous !== false;
  const name = anon ? 'Agent' : String(opts.name || 'W Agent');
  const status = opts.statusText || STATE_META[state].status;
  return `<header class="wm-header" style="--wm-accent:${STATE_META[state].accent}">` +
    `<span class="wm-btn" aria-hidden="true">${renderMascotSVG({ state, size: 56, idSuffix: 'ssr' })}</span>` +
    `<div class="wm-meta"><div class="wm-name">${escapeHtml(name)}</div>` +
    `<div class="wm-status" role="status" aria-live="polite">${escapeHtml(status)}</div></div>` +
    `<span class="wm-shield">${anon ? '🛡 Anonymous' : '🛡 Privacy'}</span></header>`;
}

/* Server-side state mirror: subscribe + broadcast, auto done/error -> idle,
 * optional inactivity -> sleeping. Timers unref'd; destroy() cleans up. */
function createMascot(opts) {
  opts = opts || {};
  const doneReturnMs = opts.doneReturnMs == null ? 4000 : opts.doneReturnMs;
  const sleepAfterMs = opts.sleepAfterMs || 0;
  let state = 'idle', statusText = STATE_META.idle.status;
  let returnTimer = null, sleepTimer = null;
  const subs = new Set();
  function arm() {
    clearTimeout(returnTimer); clearTimeout(sleepTimer);
    if ((state === 'done' || state === 'error') && doneReturnMs > 0) {
      returnTimer = setTimeout(() => setState('idle'), doneReturnMs);
      if (returnTimer.unref) returnTimer.unref();
    } else if (sleepAfterMs > 0 && state !== 'sleeping') {
      sleepTimer = setTimeout(() => setState('sleeping'), sleepAfterMs);
      if (sleepTimer.unref) sleepTimer.unref();
    }
  }
  function setState(next, text) {
    const s = normalizeState(next) || 'idle';
    const previous = state;
    state = s;
    statusText = typeof text === 'string' && text ? text.slice(0, 90) : STATE_META[s].status;
    arm();
    const event = { state, previous, status: statusText, ts: Date.now() };
    for (const fn of subs) { try { fn(event); } catch (_) { /* listener's problem */ } }
    return event;
  }
  arm();
  return {
    setState,
    fromToolEvent: (event) => setState(stateFromToolEvent(event),
      event && typeof event === 'object' ? event.statusText : undefined),
    getState: () => state,
    getStatus: () => statusText,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    destroy() { clearTimeout(returnTimer); clearTimeout(sleepTimer); subs.clear(); },
  };
}

module.exports = {
  STATES, STATE_META, ANONYMOUS_DEFAULTS, TOOL_RULES,
  normalizeState, stateFromToolEvent, escapeHtml,
  renderMascotSVG, renderHeader, clientSnippet, CLIENT_SNIPPET,
  MASCOT_CSS, createMascot,
};
