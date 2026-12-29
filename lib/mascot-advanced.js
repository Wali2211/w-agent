'use strict';
/* W Agent — Mascot Advanced (lib/mascot-advanced.js) · zero deps, Node >=18 + browser
 *
 * Extends lib/mascot.js WITHOUT editing it: inject mascot.CLIENT_SNIPPET first,
 * then this module's CLIENT_SNIPPET. The client snippet augments window.WMascot
 * in place (gesture/express/say/lip-sync/outfit/…) and also exposes
 * WMascot.advanced + window.WMascotAdvanced. If WMascot is not present yet it
 * still defines the advanced API and attaches when WMascot appears (polls
 * briefly, then stops); all DOM work is lazy (ensure() on each call).
 *
 * Adds: 8 gestures, 8 expressions (+neutral), eye tracking (cursor/touch),
 * TTS lip-sync mouth shapes from amplitude, spring head-tilt physics,
 * randomized blink + breathing idle micro-movements, speech-bubble queue,
 * emotion derived from agent/tool events, outfit/accessory themes,
 * tap combos, and drag-with-fling/snap-back physics.
 *
 * Anonymous by default, same contract as mascot.js: generic identity,
 * telemetry hard-off (no network code paths at all — no fetch/XHR/beacon/
 * WebSocket/URLs in the snippet), prefs in localStorage on-device only,
 * prefers-reduced-motion + body.wm-reduce-motion respected everywhere.
 * All artwork is original hand-drawn SVG/CSS, injected into the base SVG.
 *
 * Parent wiring (server.js / public untouched here):
 *   const mascot = require('./lib/mascot');
 *   const adv = require('./lib/mascot-advanced');
 *   html = html.replace('</body>', mascot.CLIENT_SNIPPET + adv.CLIENT_SNIPPET + '</body>');
 *   // app JS:
 *   WMascot.gesture('celebrate'); WMascot.express('love');
 *   WMascot.say('Found it!'); WMascot.setOutfit('party');
 *   WMascot.fromToolEvent({tool:'browser_search'}); // base state + emotion auto
 *   WMascot.lipSync.attachAnalyser(analyserNode);   // or setAmplitude(0..1)
 * Server mirror: const a = adv.createAdvancedMascot(); a.fromAgentEvent(ev);
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));
const round3 = (v) => Math.round(v * 1000) / 1000;

/* ---------------- gestures & expressions ---------------- */
const GESTURES = ['wave', 'point', 'thumbs-up', 'shrug', 'dance', 'bow', 'facepalm', 'celebrate'];
const GESTURE_META = {
  wave:        { label: 'Wave',       durationMs: 1150, expression: 'happy',    say: null },
  point:       { label: 'Point',      durationMs: 1400, expression: 'proud',    say: 'Over there!' },
  'thumbs-up': { label: 'Thumbs up',  durationMs: 1400, expression: 'proud',    say: 'Got it!' },
  shrug:       { label: 'Shrug',      durationMs: 1300, expression: 'confused', say: 'Hmm, not sure.' },
  dance:       { label: 'Dance',      durationMs: 2400, expression: 'happy',    say: null },
  bow:         { label: 'Bow',        durationMs: 1500, expression: 'proud',    say: 'At your service.' },
  facepalm:    { label: 'Facepalm',   durationMs: 1500, expression: 'sad',      say: 'Oops…' },
  celebrate:   { label: 'Celebrate',  durationMs: 2000, expression: 'happy',    say: 'Yay!' },
};
const EXPRESSIONS = ['neutral', 'happy', 'sad', 'surprised', 'sleepy', 'love', 'angry-cute', 'confused', 'proud'];
const EXPRESSION_META = {
  neutral:      { label: 'Neutral',    eyes: 'round',  mouth: 'smile', brows: 'none',    cheek: 0.75, accent: null },
  happy:        { label: 'Happy',      eyes: 'happy',  mouth: 'smile', brows: 'raised',  cheek: 1,    accent: '#4ade80' },
  sad:          { label: 'Sad',        eyes: 'droopy', mouth: 'frown', brows: 'worried', cheek: 0.25, accent: '#60a5fa' },
  surprised:    { label: 'Surprised',  eyes: 'wide',   mouth: 'o',     brows: 'raised',  cheek: 0.9,  accent: '#fbbf24' },
  sleepy:       { label: 'Sleepy',     eyes: 'closed', mouth: 'flat',  brows: 'none',    cheek: 0.4,  accent: '#94a3b8' },
  love:         { label: 'Love',       eyes: 'heart',  mouth: 'smile', brows: 'raised',  cheek: 1,    accent: '#f472b6' },
  'angry-cute': { label: 'Angry-cute', eyes: 'round',  mouth: 'pout',  brows: 'angry',   cheek: 1,    accent: '#fb7185' },
  confused:     { label: 'Confused',   eyes: 'round',  mouth: 'wavy',  brows: 'one-up',  cheek: 0.6,  accent: '#a78bfa' },
  proud:        { label: 'Proud',      eyes: 'happy',  mouth: 'smirk', brows: 'raised',  cheek: 0.9,  accent: '#facc15' },
};
const ALIASES = {
  thumbs_up: 'thumbs-up', thumbsup: 'thumbs-up', thumb: 'thumbs-up', ok: 'thumbs-up',
  hello: 'wave', hi: 'wave', party: 'celebrate', cheer: 'celebrate', yay: 'celebrate',
  idk: 'shrug', oops: 'facepalm', angry: 'angry-cute', mad: 'angry-cute', grumpy: 'angry-cute',
  joy: 'happy', glad: 'happy', down: 'sad', wow: 'surprised', shocked: 'surprised',
  tired: 'sleepy', hearts: 'love', puzzled: 'confused', smug: 'proud', calm: 'neutral',
};
function normalizeGesture(g) {
  const s = String(g == null ? '' : g).trim().toLowerCase().replace(/\s+/g, '-');
  if (GESTURES.includes(s)) return s;
  return GESTURES.includes(ALIASES[s]) ? ALIASES[s] : null;
}
function normalizeExpression(e) {
  const s = String(e == null ? '' : e).trim().toLowerCase().replace(/\s+/g, '-');
  if (EXPRESSIONS.includes(s)) return s;
  return EXPRESSIONS.includes(ALIASES[s]) ? ALIASES[s] : null;
}

/* Base 10 states (mascot.js) -> default expression. */
const STATE_EXPRESSION = {
  idle: 'neutral', typing: 'happy', searching: 'confused', browsing: 'surprised',
  coding: 'proud', calling: 'happy', thinking: 'confused', done: 'proud',
  error: 'sad', sleeping: 'sleepy',
};
const STATE_GESTURE = { done: 'celebrate', error: 'facepalm', calling: 'wave', idle: null,
  typing: null, searching: 'point', browsing: 'point', coding: 'thumbs-up',
  thinking: 'shrug', sleeping: 'bow' };

/* Emotion from an agent/tool event. Explicit emotion/expression/gesture on the
 * event wins; then keyword rules over type/tool/name/status/phase/text;
 * then the base-state mapping. Pure + deterministic. */
const EMOTION_RULES = [
  ['sad', 'facepalm', '(error|fail|denied|crash|exception|timed?_?out|blocked)'],
  ['proud', 'celebrate', '(^|[_\\s-])(done|complete|completed|success|succeeded|finished|deployed|passed)($|[_\\s-])'],
  ['love', 'celebrate', '(thank|love|great|awesome|amazing|perfect|congrat)'],
  ['angry-cute', 'shrug', '(spam|abuse|rate_?limit|quota|banned)'],
  ['surprised', 'point', '(alert|warning|found|discover|new_|incoming|notification)'],
  ['sleepy', 'bow', '(sleep|inactive|offline|hibernat|idle_timeout)'],
  ['confused', 'shrug', '(search|lookup|research|think|plan|reason|analy|unknown|unclear)'],
  ['happy', 'wave', '(voice|call|phone|tts|speak|greet|hello|welcome|start|begin)'],
  ['proud', 'thumbs-up', '(code|terminal|build|compile|github|deploy|test)'],
  ['surprised', 'point', '(browser|navigate|web_|fetch|page_|screenshot)'],
  ['happy', null, '(typing|stream|message|reply|chat|compose)'],
];
const COMPILED_EMOTION = EMOTION_RULES.map(([e, g, p]) => [e, g, new RegExp(p)]);
function emotionFromAgentEvent(event) {
  const obj = event && typeof event === 'object' ? event : null;
  const exp = normalizeExpression(obj && (obj.expression || obj.emotion));
  const ges = normalizeGesture(obj && obj.gesture);
  if (exp || ges) return { expression: exp || GESTURE_META[ges].expression,
    gesture: ges, say: obj && typeof obj.say === 'string' ? obj.say.slice(0, 140) : null, source: 'explicit' };
  const state = obj && typeof obj.state === 'string' ? obj.state.trim().toLowerCase() : null;
  if (state && STATE_EXPRESSION[state])
    return { expression: STATE_EXPRESSION[state], gesture: STATE_GESTURE[state] || null,
      say: null, source: 'state' };
  const text = (typeof event === 'string' ? event
    : obj ? [obj.type, obj.tool, obj.name, obj.status, obj.phase, obj.text].filter(Boolean).join(' ')
    : '').toLowerCase();
  if (!text.trim()) return { expression: 'neutral', gesture: null, say: null, source: 'empty' };
  for (const [e, g, re] of COMPILED_EMOTION)
    if (re.test(text)) return { expression: e, gesture: g, say: null, source: 'rule' };
  return { expression: 'confused', gesture: null, say: null, source: 'fallback' };
}

/* ---------------- lip-sync ----------------
 * Mouth shapes by TTS amplitude 0..1 (RMS or analyser level). Shapes are
 * viseme-ish: closed -> slight -> open -> wide, with round-o for "o/u"
 * phonemes. Geometry is in base-SVG units (face mouth centre ~60,66). */
const MOUTH_SHAPES = {
  closed: { rx: 4.5, ry: 0.8, open: 0 },
  slight: { rx: 4.2, ry: 1.8, open: 0.25 },
  open:   { rx: 4.6, ry: 3.4, open: 0.6 },
  wide:   { rx: 5.6, ry: 4.6, open: 1 },
  round:  { rx: 2.8, ry: 3.6, open: 0.7 },
};
function mouthShapeForAmplitude(amplitude, phoneme) {
  const a = clamp(amplitude, 0, 1);
  const p = String(phoneme || '').toLowerCase();
  let name;
  if (a < 0.04) name = 'closed';
  else if ((p === 'o' || p === 'u' || p === 'w') && a >= 0.12) name = 'round';
  else if (a < 0.22) name = 'slight';
  else if (a < 0.55) name = 'open';
  else name = 'wide';
  /* continuous geometry: interpolate ry/rx with amplitude so it never pops */
  const base = MOUTH_SHAPES[name];
  const ry = name === 'closed' ? base.ry : round3(0.8 + a * 4.2);
  const rx = name === 'round' ? base.rx : round3(4.2 + a * 1.6);
  return { name, amplitude: round3(a), rx, ry, open: round3(clamp(a, 0, 1)) };
}
/* Attack fast, release slower — mouths open quickly, close gently. */
function smoothAmplitude(prev, next, dtMs) {
  const p = clamp(prev, 0, 1), n = clamp(next, 0, 1);
  const dt = clamp(dtMs == null ? 16 : dtMs, 1, 250);
  const tau = n > p ? 30 : 110; /* ms time constants */
  const k = 1 - Math.exp(-dt / tau);
  return round3(p + (n - p) * k);
}
function rmsFromSamples(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0, n = 0;
  for (let i = 0; i < samples.length; i++) {
    let v = Number(samples[i]) || 0;
    if (v > 1 || v < -1) v = (v - 128) / 128; /* byte time-domain data */
    sum += v * v; n++;
  }
  return round3(clamp(Math.sqrt(sum / n) * 2.2, 0, 1)); /* gain: speech RMS is small */
}
/* Fake-but-plausible envelope for text-only TTS (no analyser): syllable bumps
 * derived from characters, pauses on punctuation. Deterministic. */
function fakeAmplitudeAt(text, elapsedMs, charsPerSec) {
  const s = String(text || ''); if (!s) return 0;
  const cps = clamp(charsPerSec || 14, 4, 40);
  const idx = Math.floor((elapsedMs / 1000) * cps);
  if (idx >= s.length) return 0;
  const ch = s[idx];
  if (' .,!?;:\n'.includes(ch)) return 0.02;
  const vowel = 'aeiouAEIOU'.includes(ch);
  const wobble = 0.5 + 0.5 * Math.sin(elapsedMs / 55 + idx * 1.7);
  return round3(clamp((vowel ? 0.55 : 0.3) + wobble * 0.35, 0, 1));
}

/* ---------------- physics: spring, eyes, blink, breath, drag ---------------- */
/* Damped spring (semi-implicit Euler, dt-clamped for stability).
 * Used for head tilt + drag snap-back. step(dtMs, target) -> {x, v, settled} */
function createSpring(opts) {
  opts = opts || {};
  const stiffness = clamp(opts.stiffness == null ? 90 : opts.stiffness, 1, 600);
  const damping = clamp(opts.damping == null ? 14 : opts.damping, 0, 80);
  const mass = clamp(opts.mass == null ? 1 : opts.mass, 0.1, 10);
  let x = Number(opts.x) || 0, v = Number(opts.v) || 0;
  return {
    step(dtMs, target) {
      const dt = clamp(dtMs, 1, 50) / 1000;
      const t = Number(target) || 0;
      const f = -stiffness * (x - t) - damping * v;
      v += (f / mass) * dt; x += v * dt;
      const settled = Math.abs(x - t) < 0.01 && Math.abs(v) < 0.01;
      if (settled) { x = t; v = 0; }
      return { x: round3(x), v: round3(v), settled };
    },
    impulse(dv) { v += Number(dv) || 0; return { x: round3(x), v: round3(v) }; },
    set(nx, nv) { x = Number(nx) || 0; v = Number(nv) || 0; },
    get x() { return round3(x); }, get v() { return round3(v); },
  };
}
/* Eye offset toward a pointer: direction * eased magnitude, capped (SVG units). */
function eyeOffset(pointer, center, maxPx) {
  const max = clamp(maxPx == null ? 3.2 : maxPx, 0, 12);
  const dx = (Number(pointer && pointer.x) || 0) - (Number(center && center.x) || 0);
  const dy = (Number(pointer && pointer.y) || 0) - (Number(center && center.y) || 0);
  const dist = Math.hypot(dx, dy);
  if (!dist || !max) return { x: 0, y: 0, angle: 0, distance: 0 };
  const mag = max * (1 - Math.exp(-dist / 140)); /* saturates, never snaps */
  return { x: round3(dx / dist * mag), y: round3(dy / dist * mag * 0.72),
    angle: round3(Math.atan2(dy, dx)), distance: round3(dist) };
}
/* Head tilt (deg) leaning toward pointer x, slight nod toward y. */
function headTiltTarget(pointer, center, maxDeg) {
  const max = clamp(maxDeg == null ? 9 : maxDeg, 0, 30);
  const dx = (Number(pointer && pointer.x) || 0) - (Number(center && center.x) || 0);
  const dy = (Number(pointer && pointer.y) || 0) - (Number(center && center.y) || 0);
  return { rotate: round3(clamp(dx / 28, -max, max)),
    nod: round3(clamp(dy / 90, -3, 4)) };
}
function nextBlinkDelayMs(rand) {
  const r = typeof rand === 'function' ? clamp(rand(), 0, 1) : Math.random();
  return Math.round(1800 + r * 3400); /* 1.8–5.2s, human-ish irregular */
}
/* Eyelid scaleY during a blink of durationMs at elapsedMs (smooth dip). */
function blinkScale(elapsedMs, durationMs) {
  const d = clamp(durationMs || 220, 60, 600), t = Number(elapsedMs) || 0;
  if (t <= 0 || t >= d) return 1;
  return round3(1 - 0.92 * Math.sin(Math.PI * t / d));
}
function breathScale(tMs, periodMs) {
  const p = clamp(periodMs || 3400, 800, 12000);
  return round3(1 + 0.016 * Math.sin(2 * Math.PI * (Number(tMs) || 0) / p));
}
/* Drag with velocity tracking, friction fling, bounds bounce, snap-back. */
function createDrag(opts) {
  opts = opts || {};
  const friction = clamp(opts.friction == null ? 0.92 : opts.friction, 0.5, 0.999);
  const bounds = opts.bounds || null; /* {minX,maxX,minY,maxY} offsets */
  let x = 0, y = 0, vx = 0, vy = 0, dragging = false, last = null;
  const clampBounds = () => {
    if (!bounds) return;
    if (x < bounds.minX) { x = bounds.minX; vx = Math.abs(vx) * 0.45; }
    if (x > bounds.maxX) { x = bounds.maxX; vx = -Math.abs(vx) * 0.45; }
    if (y < bounds.minY) { y = bounds.minY; vy = Math.abs(vy) * 0.45; }
    if (y > bounds.maxY) { y = bounds.maxY; vy = -Math.abs(vy) * 0.45; }
  };
  return {
    down(px, py, now) { dragging = true; last = { px, py, now: now || 0, x, y }; vx = vy = 0;
      return { x: round3(x), y: round3(y) }; },
    move(px, py, now) {
      if (!dragging || !last) return { x: round3(x), y: round3(y), vx: 0, vy: 0 };
      const dt = Math.max(1, (now || 0) - last.now);
      const nx = last.x + (px - last.px), ny = last.y + (py - last.py);
      vx = (nx - x) / dt * 16.7; vy = (ny - y) / dt * 16.7; /* px per frame */
      x = nx; y = ny; last.now = now || 0; clampBounds();
      return { x: round3(x), y: round3(y), vx: round3(vx), vy: round3(vy) };
    },
    up() { dragging = false; last = null;
      return { x: round3(x), y: round3(y), vx: round3(vx), vy: round3(vy),
        fling: Math.hypot(vx, vy) > 2 }; },
    /* one physics frame after release: friction + spring home */
    step(dtMs) {
      if (dragging) return { x: round3(x), y: round3(y), settled: false };
      const frames = clamp(dtMs, 1, 50) / 16.7;
      x += vx * frames; y += vy * frames;
      const f = Math.pow(friction, frames); vx *= f; vy *= f;
      x += (0 - x) * 0.045 * frames; y += (0 - y) * 0.045 * frames; /* snap home */
      clampBounds();
      const settled = Math.hypot(x, y) < 0.4 && Math.hypot(vx, vy) < 0.25;
      if (settled) { x = y = vx = vy = 0; }
      return { x: round3(x), y: round3(y), vx: round3(vx), vy: round3(vy), settled };
    },
    reset() { x = y = vx = vy = 0; dragging = false; last = null; },
    get pos() { return { x: round3(x), y: round3(y) }; },
    get dragging() { return dragging; },
  };
}

/* ---------------- speech queue + tap combos ---------------- */
function createSpeechQueue(opts) {
  opts = opts || {};
  const max = Math.max(1, Math.min(20, opts.max || 5));
  const defaultMs = clamp(opts.defaultMs || 2600, 600, 15000);
  let current = null; const queue = [];
  const clean = (t) => String(t == null ? '' : t).trim().slice(0, 140);
  return {
    say(text, sayOpts) {
      sayOpts = sayOpts || {};
      const t = clean(text); if (!t) return null;
      const item = { text: t, ms: clamp(sayOpts.ms || defaultMs, 600, 15000),
        priority: !!sayOpts.priority, expression: normalizeExpression(sayOpts.expression) };
      if (current && current.text === t && !item.priority) return current; /* dedupe */
      if (item.priority) { current = item; queue.length = 0; return item; }
      if (!current) { current = item; return item; }
      if (queue.length >= max) queue.shift(); /* drop oldest, never grow unbounded */
      queue.push(item); return item;
    },
    next() { current = queue.shift() || null; return current; },
    dismiss() { return this.next(); },
    clear() { current = null; queue.length = 0; },
    get current() { return current; },
    get size() { return queue.length + (current ? 1 : 0); },
    get pending() { return queue.slice(); },
  };
}
const TAP_COMBOS = {
  1: { gesture: 'wave', expression: 'happy', say: null },
  2: { gesture: 'thumbs-up', expression: 'proud', say: 'Double tap!' },
  3: { gesture: 'dance', expression: 'happy', say: 'Triple tap — dance time!' },
  4: { gesture: 'celebrate', expression: 'surprised', say: 'Whoa, combo x4!' },
  5: { gesture: 'celebrate', expression: 'love', say: 'Okay okay, I love you too!' },
};
function createTapCombo(opts) {
  opts = opts || {};
  const windowMs = clamp(opts.windowMs || 650, 200, 3000);
  let count = 0, lastAt = -Infinity;
  return {
    tap(now) {
      const t = Number(now) || 0;
      count = (t - lastAt <= windowMs) ? Math.min(count + 1, 5) : 1;
      lastAt = t;
      const c = TAP_COMBOS[count];
      return { count, combo: count >= 2, gesture: c.gesture, expression: c.expression, say: c.say };
    },
    reset() { count = 0; lastAt = -Infinity; },
    get count() { return count; },
  };
}

/* ---------------- outfits / accessories ---------------- */
const OUTFITS = ['classic', 'party', 'astronaut', 'chef', 'detective', 'royal', 'sporty', 'winter', 'hero'];
const OUTFIT_META = {
  classic:   { label: 'Classic',   accent: '#38bdf8', shellA: null, shellB: null, accessory: 'none' },
  party:     { label: 'Party',     accent: '#f472b6', shellA: '#fdf2f8', shellB: '#f9a8d4', accessory: 'party-hat' },
  astronaut: { label: 'Astronaut', accent: '#e2e8f0', shellA: '#f8fafc', shellB: '#cbd5e1', accessory: 'visor' },
  chef:      { label: 'Chef',      accent: '#fbbf24', shellA: '#fffbeb', shellB: '#fde68a', accessory: 'chef-hat' },
  detective: { label: 'Detective', accent: '#a78bfa', shellA: '#ede9fe', shellB: '#c4b5fd', accessory: 'cap' },
  royal:     { label: 'Royal',     accent: '#facc15', shellA: '#fefce8', shellB: '#fde047', accessory: 'crown' },
  sporty:    { label: 'Sporty',    accent: '#4ade80', shellA: '#f0fdf4', shellB: '#86efac', accessory: 'headband' },
  winter:    { label: 'Winter',    accent: '#7dd3fc', shellA: '#f0f9ff', shellB: '#bae6fd', accessory: 'beanie' },
  hero:      { label: 'Hero',      accent: '#f87171', shellA: '#fef2f2', shellB: '#fca5a5', accessory: 'mask' },
};
function normalizeOutfit(o) {
  const s = String(o == null ? '' : o).trim().toLowerCase();
  return OUTFITS.includes(s) ? s : null;
}
function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
/* Original accessory art, base-SVG coordinates (head 21..99 x 22..86). */
const ACCESSORY_SVG = {
  'party-hat': '<g class="wma-acc wma-acc-party"><path d="M60 2 L47 26 L73 26 Z"/><circle cx="60" cy="3" r="4"/><path class="wma-acc-line" d="M52 16 L68 16"/></g>',
  visor: '<g class="wma-acc wma-acc-astronaut"><path d="M26 34 Q60 12 94 34 L94 26 Q60 6 26 26 Z"/><circle cx="88" cy="18" r="3"/></g>',
  'chef-hat': '<g class="wma-acc wma-acc-chef"><path d="M40 24 a9 9 0 1 1 6-15 a11 11 0 0 1 28 0 a9 9 0 1 1 6 15 Z"/><rect x="40" y="22" width="40" height="7" rx="3"/></g>',
  cap: '<g class="wma-acc wma-acc-detective"><path d="M34 28 Q60 8 86 28 L86 31 L34 31 Z"/><path d="M30 31 L96 31 L90 37 L36 37 Z"/></g>',
  crown: '<g class="wma-acc wma-acc-royal"><path d="M42 24 L42 10 L52 18 L60 6 L68 18 L78 10 L78 24 Z"/><circle cx="60" cy="19" r="2.6"/></g>',
  headband: '<g class="wma-acc wma-acc-sporty"><path d="M24 36 Q60 16 96 36 L96 43 Q60 24 24 43 Z"/><circle cx="60" cy="27" r="3.4"/></g>',
  beanie: '<g class="wma-acc wma-acc-winter"><path d="M30 30 Q32 10 60 10 Q88 10 90 30 Z"/><rect x="28" y="27" width="64" height="8" rx="4"/><circle cx="60" cy="8" r="5"/></g>',
  mask: '<g class="wma-acc wma-acc-hero"><path d="M29 46 Q60 36 91 46 L89 59 Q72 52 60 57 Q48 52 31 59 Z"/></g>',
};
function renderAccessorySVG(outfit) {
  const o = normalizeOutfit(outfit) || 'classic';
  return ACCESSORY_SVG[OUTFIT_META[o].accessory] || '';
}
function renderAllAccessoriesSVG() { return Object.values(ACCESSORY_SVG).join(''); }

/* Expression face overlay (brows, heart/wide/droopy eyes, extra mouths,
 * lip-sync mouth, sparkles, thumbs-up hand) — injected into base SVG. */
function renderFaceOverlaySVG() {
  return '<g class="wma-face">'
    + '<g class="wma-brows"><path class="wma-brow wma-brow-l" d="M42 42 Q48 39 54 42"/>'
    + '<path class="wma-brow wma-brow-r" d="M66 42 Q72 39 78 42"/></g>'
    + '<g class="wma-eyes-heart"><path d="M48 57 C41 50 42 43 46 43 C48 43 48 45 48 46 C48 45 48 43 50 43 C54 43 55 50 48 57Z"/>'
    + '<path d="M72 57 C65 50 66 43 70 43 C72 43 72 45 72 46 C72 45 72 43 74 43 C78 43 79 50 72 57Z"/></g>'
    + '<g class="wma-eyes-wide"><circle cx="48" cy="52" r="6.6"/><circle cx="72" cy="52" r="6.6"/>'
    + '<circle class="wma-pupil" cx="48" cy="52" r="2.4"/><circle class="wma-pupil" cx="72" cy="52" r="2.4"/></g>'
    + '<g class="wma-eyes-droopy"><path d="M42 50 Q48 55 54 50"/><path d="M66 50 Q72 55 78 50"/>'
    + '<circle cx="48" cy="54" r="2.2"/><circle cx="72" cy="54" r="2.2"/></g>'
    + '<path class="wma-mouth2 wma-mouth-frown" d="M52.5 68.5 Q60 62.5 67.5 68.5"/>'
    + '<path class="wma-mouth2 wma-mouth-pout" d="M55 67 Q60 64.5 65 67 Q60 70 55 67Z"/>'
    + '<path class="wma-mouth2 wma-mouth-wavy" d="M51 66 Q55.5 62.5 60 66 Q64.5 69.5 69 66"/>'
    + '<path class="wma-mouth2 wma-mouth-smirk" d="M52 64.5 Q61 69 68 62.5"/>'
    + '<ellipse class="wma-mouth-lip" cx="60" cy="66" rx="4.5" ry="0.8"/>'
    + '<g class="wma-sparkles"><path d="M24 26 l1.8 4.2 L30 32 l-4.2 1.8 L24 38 l-1.8-4.2 L18 32 l4.2-1.8Z"/>'
    + '<path d="M96 52 l1.5 3.5 L101 57 l-3.5 1.5 L96 62 l-1.5-3.5 L91 57 l3.5-1.5Z"/>'
    + '<circle cx="20" cy="58" r="2.2"/><circle cx="101" cy="24" r="2.4"/></g>'
    + '<g class="wma-thumb"><rect x="90" y="78" width="11" height="13" rx="4"/>'
    + '<path d="M93 78 q-1-9 4-10 q4 0 3 7 l5 1 q2 1 1 4 l-2 8"/></g>'
    + '</g>';
}

const ANONYMOUS_DEFAULTS = Object.freeze({
  anonymous: true, telemetry: false, localOnly: true,
  eyeTracking: true, idleMotion: true, drag: true, outfit: 'classic',
});

/* ---------------- CSS (scoped .wma-*, extends .wm-*) ---------------- */
const ADVANCED_CSS = `
.wm-header{position:relative}
.wma-bubble{position:absolute;left:64px;top:calc(100% + 6px);z-index:1001;max-width:min(280px,78vw);
 background:var(--wm-menu,#fff);color:var(--wm-text,#0f172a);
 border:1.5px solid var(--wm-accent,#38bdf8);border-radius:14px;border-bottom-left-radius:4px;
 padding:8px 11px;font:500 13.5px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
 box-shadow:0 10px 28px rgba(2,6,23,.22);cursor:pointer;animation:wma-bubble-in .22s ease-out}
.wma-bubble[hidden]{display:none}
@keyframes wma-bubble-in{from{opacity:0;transform:translateY(-4px) scale(.96)}to{opacity:1;transform:none}}
.wma-on .wm-eye,.wma-on .wm-spark{animation:none}
.wma-on .wm-eyes{transform-box:fill-box;transform-origin:center}
.wma-face .wma-brow{fill:none;stroke:var(--wm-accent,#38bdf8);stroke-width:2.8;stroke-linecap:round}
.wma-brows,.wma-eyes-heart,.wma-eyes-wide,.wma-eyes-droopy,.wma-mouth2,
.wma-mouth-lip,.wma-sparkles,.wma-thumb,.wma-acc{display:none}
.wma-eyes-heart path{fill:#f472b6;stroke:none}
.wma-eyes-wide circle{fill:#fff}.wma-eyes-wide .wma-pupil{fill:#16203a}
.wma-eyes-droopy path{fill:none;stroke:var(--wm-accent,#60a5fa);stroke-width:3;stroke-linecap:round}
.wma-eyes-droopy circle{fill:var(--wm-accent,#60a5fa)}
.wma-mouth2{fill:none;stroke:#e8f2ff;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
.wma-mouth-lip{fill:#e8f2ff}
.wma-sparkles path,.wma-sparkles circle{fill:#facc15}
.wma-thumb rect,.wma-thumb path{fill:var(--wm-shell-b,#c9d8f2);stroke:#8fb3e8;stroke-width:1.6;stroke-linejoin:round}
.wma-acc path,.wma-acc rect{fill:var(--wm-accent,#38bdf8);stroke:rgba(15,23,42,.18);stroke-width:1.4;stroke-linejoin:round}
.wma-acc circle{fill:#fff}.wma-acc .wma-acc-line{fill:none;stroke:#fff;stroke-width:3}
.wma-acc-chef path,.wma-acc-chef rect,.wma-acc-astronaut path{fill:#f8fafc}
.wma-acc-hero path{fill:#ef4444}
.wm-svg[data-outfit="party"] .wma-acc-party,.wm-svg[data-outfit="astronaut"] .wma-acc-astronaut,
.wm-svg[data-outfit="chef"] .wma-acc-chef,.wm-svg[data-outfit="detective"] .wma-acc-detective,
.wm-svg[data-outfit="royal"] .wma-acc-royal,.wm-svg[data-outfit="sporty"] .wma-acc-sporty,
.wm-svg[data-outfit="winter"] .wma-acc-winter,.wm-svg[data-outfit="hero"] .wma-acc-hero{display:block}
/* expressions: hide base face pieces the overlay replaces */
.wm-svg[data-expression="happy"] .wm-eyes,.wm-svg[data-expression="proud"] .wm-eyes,
.wm-svg[data-expression="love"] .wm-eyes,.wm-svg[data-expression="surprised"] .wm-eyes,
.wm-svg[data-expression="sad"] .wm-eyes,.wm-svg[data-expression="sleepy"] .wm-eyes{display:none}
.wm-svg[data-expression="happy"] .wm-eyes-happy,.wm-svg[data-expression="proud"] .wm-eyes-happy,
.wm-svg[data-expression="sleepy"] .wm-eyes-closed{display:block}
.wm-svg[data-expression="love"] .wma-eyes-heart{display:block;animation:wma-pulse .7s ease-in-out infinite;transform-box:fill-box;transform-origin:center}
.wm-svg[data-expression="surprised"] .wma-eyes-wide{display:block}
.wm-svg[data-expression="sad"] .wma-eyes-droopy{display:block}
.wm-svg[data-expression="sad"] .wm-mouth,.wm-svg[data-expression="angry-cute"] .wm-mouth,
.wm-svg[data-expression="confused"] .wm-mouth,.wm-svg[data-expression="proud"] .wm-mouth,
.wm-svg[data-expression="surprised"] .wm-mouth-smile,.wm-svg[data-expression="sleepy"] .wm-mouth-smile{display:none}
.wm-svg[data-expression="sad"] .wma-mouth-frown,.wm-svg[data-expression="angry-cute"] .wma-mouth-pout,
.wm-svg[data-expression="confused"] .wma-mouth-wavy,.wm-svg[data-expression="proud"] .wma-mouth-smirk,
.wm-svg[data-expression="surprised"] .wm-mouth-o,.wm-svg[data-expression="sleepy"] .wm-mouth-flat{display:block}
.wm-svg[data-expression="happy"] .wma-brows,.wm-svg[data-expression="sad"] .wma-brows,
.wm-svg[data-expression="surprised"] .wma-brows,.wm-svg[data-expression="angry-cute"] .wma-brows,
.wm-svg[data-expression="confused"] .wma-brows,.wm-svg[data-expression="proud"] .wma-brows,
.wm-svg[data-expression="love"] .wma-brows{display:block}
.wm-svg[data-expression="angry-cute"] .wma-brow-l{transform:rotate(24deg);transform-box:fill-box;transform-origin:right center}
.wm-svg[data-expression="angry-cute"] .wma-brow-r{transform:rotate(-24deg);transform-box:fill-box;transform-origin:left center}
.wm-svg[data-expression="sad"] .wma-brow-l{transform:rotate(-18deg);transform-box:fill-box;transform-origin:right center}
.wm-svg[data-expression="sad"] .wma-brow-r{transform:rotate(18deg);transform-box:fill-box;transform-origin:left center}
.wm-svg[data-expression="confused"] .wma-brow-l{transform:translateY(-2.5px)}
.wm-svg[data-expression="confused"] .wm-head{animation:wma-confused 1.6s ease-in-out infinite}
.wm-svg[data-expression="angry-cute"] .wm-cheek{fill:#fb7185;opacity:1}
.wm-svg.wma-speaking .wm-mouth,.wm-svg.wma-speaking .wma-mouth2{display:none!important}
.wm-svg.wma-speaking .wma-mouth-lip{display:block}
@keyframes wma-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.14)}}
@keyframes wma-confused{0%,100%{transform:rotate(-6deg)}50%{transform:rotate(3deg)}}
/* gestures (class on header, like base .wm-waving) */
@keyframes wma-point{0%,100%{transform:rotate(0)}25%,80%{transform:rotate(-82deg)}}
@keyframes wma-shrug-l{0%,100%{transform:rotate(0) translateY(0)}30%,75%{transform:rotate(-52deg) translateY(-4px)}}
@keyframes wma-shrug-r{0%,100%{transform:rotate(0) translateY(0)}30%,75%{transform:rotate(52deg) translateY(-4px)}}
@keyframes wma-dance-bob{0%,100%{transform:translateY(0) rotate(-4deg)}25%{transform:translateY(-7px) rotate(4deg)}
 50%{transform:translateY(0) rotate(-4deg)}75%{transform:translateY(-7px) rotate(4deg)}}
@keyframes wma-dance-l{0%,100%{transform:rotate(-120deg)}50%{transform:rotate(-30deg)}}
@keyframes wma-dance-r{0%,100%{transform:rotate(30deg)}50%{transform:rotate(120deg)}}
@keyframes wma-bow{0%,100%{transform:rotate(0) translateY(0)}35%,70%{transform:rotate(17deg) translateY(5px)}}
@keyframes wma-facepalm{0%,100%{transform:rotate(0)}30%,80%{transform:rotate(-148deg)}}
@keyframes wma-celebrate{0%,100%{transform:translateY(0)}30%{transform:translateY(-11px)}
 55%{transform:translateY(0)}75%{transform:translateY(-7px)}}
@keyframes wma-sparkle{0%{opacity:0;transform:scale(.5) rotate(0)}40%{opacity:1}
 100%{opacity:0;transform:scale(1.25) rotate(24deg)}}
@keyframes wma-headshake{0%,100%{transform:rotate(0)}25%{transform:rotate(-5deg)}75%{transform:rotate(5deg)}}
.wma-gesture-point .wm-arm-r{animation:wma-point 1.4s ease-in-out!important}
.wma-gesture-thumbs-up .wm-arm-r{animation:wma-point 1.4s ease-in-out!important}
.wma-gesture-thumbs-up .wma-thumb{display:block;animation:wma-pulse .5s ease-in-out 2;transform-box:fill-box;transform-origin:center}
.wma-gesture-shrug .wm-arm-l{animation:wma-shrug-l 1.3s ease-in-out!important}
.wma-gesture-shrug .wm-arm-r{animation:wma-shrug-r 1.3s ease-in-out!important}
.wma-gesture-shrug .wm-head{animation:wma-headshake 1.3s ease-in-out!important}
.wma-gesture-dance .wm-bob{animation:wma-dance-bob .6s ease-in-out 4!important}
.wma-gesture-dance .wm-arm-l{animation:wma-dance-l .6s ease-in-out 4!important}
.wma-gesture-dance .wm-arm-r{animation:wma-dance-r .6s ease-in-out 4!important}
.wma-gesture-bow .wm-bob{animation:wma-bow 1.5s ease-in-out!important;transform-origin:50% 92%}
.wma-gesture-facepalm .wm-arm-r{animation:wma-facepalm 1.5s ease-in-out!important}
.wma-gesture-facepalm .wm-head{animation:wma-bow 1.5s ease-in-out!important}
.wma-gesture-celebrate .wm-bob{animation:wma-celebrate .95s ease-in-out 2!important}
.wma-gesture-celebrate .wm-arm-l{animation:wma-dance-l .95s ease-in-out 2!important}
.wma-gesture-celebrate .wm-arm-r{animation:wma-dance-r .95s ease-in-out 2!important}
.wma-gesture-celebrate .wma-sparkles{display:block;animation:wma-sparkle 1s ease-out 2;transform-box:fill-box;transform-origin:center}
.wma-dragging{cursor:grabbing!important;z-index:1002;position:relative}
.wma-draggable{touch-action:none;cursor:grab}
@media (prefers-reduced-motion:reduce){
 .wma-bubble,.wm-svg[data-expression] .wma-eyes-heart,
 [class*="wma-gesture-"] .wm-bob,[class*="wma-gesture-"] .wm-arm-l,
 [class*="wma-gesture-"] .wm-arm-r,[class*="wma-gesture-"] .wm-head,
 [class*="wma-gesture-"] .wma-sparkles,[class*="wma-gesture-"] .wma-thumb,
 .wm-svg[data-expression="confused"] .wm-head{animation:none!important;transition:none!important}}
body.wm-reduce-motion .wma-bubble,body.wm-reduce-motion [class*="wma-gesture-"] *,
body.wm-reduce-motion .wm-svg[data-expression="confused"] .wm-head{animation:none!important}
`;

/* ---------------- client runtime (serialized; self-contained) ---------------- */
function clientMain(cfg) {
  'use strict';
  var KEY = 'w-mascot-advanced-v1';
  var prefs = {};
  for (var k in cfg.defaults) prefs[k] = cfg.defaults[k];
  try {
    var saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (var k2 in prefs) if (k2 in saved && k2 !== 'telemetry' && k2 !== 'localOnly') prefs[k2] = saved[k2];
  } catch (e) { /* private mode: defaults only */ }
  prefs.telemetry = false; prefs.localOnly = true;
  if (!cfg.outfits[prefs.outfit]) prefs.outfit = 'classic';

  var header = null, svg = null, btn = null, bubble = null, eyesEl = null,
      headEl = null, lipEl = null, injected = [], wrapped = null, destroyed = false;
  var expression = 'neutral', gestureTimer = 0, bubbleTimer = 0;
  var queue = [], currentSay = null;
  var raf = 0, lastFrame = 0, pointer = null, eyeCur = { x: 0, y: 0 };
  var tiltX = { x: 0, v: 0 }, blinkAt = 0, blinkStart = 0, comboCount = 0, comboAt = 0;
  var lip = { amp: 0, target: 0, analyser: null, fakeText: '', fakeStart: 0, active: false };
  var drag = { x: 0, y: 0, vx: 0, vy: 0, on: false, moved: false, sx: 0, sy: 0, ox: 0, oy: 0, lt: 0, suppressClick: false };

  function save() { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (e) {} }
  function reduced() {
    return document.body.classList.contains('wm-reduce-motion') ||
      (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, Number(v) || 0)); }

  function ensure() {
    if (destroyed) return false;
    if (svg && document.contains(svg)) return true;
    svg = document.querySelector('.wm-svg');
    if (!svg) return false;
    header = svg.closest ? (svg.closest('.wm-header') || svg.parentNode) : svg.parentNode;
    btn = svg.closest ? svg.closest('.wm-btn') : null;
    header.classList.add('wma-on');
    /* inject overlay + accessories into the base SVG (original art from cfg) */
    var NS = svg.namespaceURI;
    [['wma-overlay', cfg.faceSvg], ['wma-outfit-layer', cfg.accessoriesSvg]].forEach(function (pair) {
      if (svg.querySelector('.' + pair[0])) return;
      var g = document.createElementNS(NS, 'g');
      g.setAttribute('class', pair[0]);
      g.innerHTML = pair[1];
      svg.appendChild(g); injected.push(g);
    });
    eyesEl = svg.querySelector('.wm-eyes');
    headEl = svg.querySelector('.wm-head');
    lipEl = svg.querySelector('.wma-mouth-lip');
    svg.setAttribute('data-expression', expression);
    applyOutfit(prefs.outfit, true);
    if (!bubble) {
      bubble = document.createElement('div');
      bubble.className = 'wma-bubble'; bubble.hidden = true;
      bubble.setAttribute('role', 'status'); bubble.setAttribute('aria-live', 'polite');
      bubble.addEventListener('click', function () { nextSay(); });
      header.appendChild(bubble);
    }
    if (btn && prefs.drag) btn.classList.add('wma-draggable');
    attach();
    return true;
  }

  function applyOutfit(name, silent) {
    if (!cfg.outfits[name]) name = 'classic';
    prefs.outfit = name;
    if (svg) {
      svg.setAttribute('data-outfit', name);
      var meta = cfg.outfits[name];
      if (meta.shellA) svg.style.setProperty('--wm-shell-a', meta.shellA);
      else svg.style.removeProperty('--wm-shell-a');
      if (meta.shellB) svg.style.setProperty('--wm-shell-b', meta.shellB);
      else svg.style.removeProperty('--wm-shell-b');
    }
    if (!silent) save();
    return name;
  }

  function express(name) {
    if (!cfg.expressions[name]) name = 'neutral';
    expression = name;
    if (ensure()) {
      svg.setAttribute('data-expression', name);
      var accent = cfg.expressions[name].accent;
      if (accent && header) header.style.setProperty('--wm-accent', accent);
    }
    return name;
  }

  function gesture(name, opts) {
    opts = opts || {};
    var meta = cfg.gestures[name];
    if (!meta) return null;
    if (meta.expression && opts.expression !== false) express(meta.expression);
    if (ensure() && header) {
      var cls = 'wma-gesture-' + name;
      header.classList.remove(cls); void header.offsetWidth;
      header.classList.add(cls);
      clearTimeout(gestureTimer);
      gestureTimer = setTimeout(function () { header.classList.remove(cls); },
        reduced() ? 60 : meta.durationMs + 60);
    }
    if (opts.say !== false && meta.say && opts.quiet !== true && opts.say) say(opts.say);
    return name;
  }

  function showSay(item) {
    currentSay = item;
    if (!ensure() || !bubble) return;
    if (item.expression) express(item.expression);
    bubble.textContent = item.text; /* textContent only: never HTML */
    bubble.hidden = false;
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(nextSay, item.ms);
  }
  function nextSay() {
    clearTimeout(bubbleTimer);
    var nxt = queue.shift() || null;
    if (nxt) showSay(nxt);
    else { currentSay = null; if (bubble) bubble.hidden = true; }
    return currentSay;
  }
  function say(text, opts) {
    opts = opts || {};
    var t = String(text == null ? '' : text).trim().slice(0, 140);
    if (!t) return null;
    var item = { text: t, ms: clamp(opts.ms || 2600, 600, 15000),
      expression: cfg.expressions[opts.expression] ? opts.expression : null };
    if (opts.priority) { queue.length = 0; showSay(item); return item; }
    if (currentSay && currentSay.text === t) return currentSay;
    if (!currentSay) showSay(item);
    else { if (queue.length >= 5) queue.shift(); queue.push(item); }
    return item;
  }

  /* lip-sync: amplitude 0..1 -> mouth ellipse; analyser or fake envelope */
  function setAmplitude(a, phoneme) {
    lip.target = clamp(a, 0, 1); lip.phoneme = phoneme || null; lip.active = true;
    startLoop();
    return lip.target;
  }
  function stopLipSync() {
    lip.active = false; lip.target = 0; lip.analyser = null; lip.fakeText = '';
    if (svg) svg.classList.remove('wma-speaking');
  }
  var lipSync = {
    setAmplitude: setAmplitude,
    stop: stopLipSync,
    attachAnalyser: function (analyser) {
      if (!analyser || typeof analyser.getByteTimeDomainData !== 'function') return false;
      lip.analyser = analyser; lip.active = true; startLoop(); return true;
    },
    speakText: function (text) { /* envelope only; pair with real TTS audio */
      lip.fakeText = String(text || ''); lip.fakeStart = performance.now();
      lip.active = !!lip.fakeText; startLoop(); return lip.active;
    },
    get amplitude() { return Math.round(lip.amp * 1000) / 1000; },
  };

  function emotionFrom(event) {
    var obj = event && typeof event === 'object' ? event : null;
    if (obj && cfg.expressions[obj.expression || obj.emotion])
      return { expression: obj.expression || obj.emotion, gesture: cfg.gestures[obj.gesture] ? obj.gesture : null };
    if (obj && cfg.stateExpression[obj.state])
      return { expression: cfg.stateExpression[obj.state], gesture: cfg.stateGesture[obj.state] || null };
    var text = (typeof event === 'string' ? event
      : obj ? [obj.type, obj.tool, obj.name, obj.status, obj.phase, obj.text].filter(Boolean).join(' ')
      : '').toLowerCase();
    for (var i = 0; i < cfg.emotionRules.length; i++)
      if (new RegExp(cfg.emotionRules[i][2]).test(text))
        return { expression: cfg.emotionRules[i][0], gesture: cfg.emotionRules[i][1] };
    return { expression: text.trim() ? 'confused' : 'neutral', gesture: null };
  }
  function fromAgentEvent(event, opts) {
    opts = opts || {};
    var e = emotionFrom(event);
    express(e.expression);
    if (e.gesture && opts.gesture !== false) gesture(e.gesture, { expression: false });
    if (event && typeof event.say === 'string' && event.say) say(event.say);
    return e;
  }

  /* one rAF loop: eye tracking, spring tilt, blink/breath, lip, drag fling.
   * Runs only while something is active or idle motion is on; never when
   * reduced-motion (static poses still apply via classes/attributes). */
  function startLoop() { if (!raf && !destroyed && !reduced()) raf = requestAnimationFrame(frame); }
  function frame(now) {
    raf = 0;
    if (destroyed || reduced() || !ensure()) return;
    var dt = clamp(now - (lastFrame || now), 1, 50); lastFrame = now;
    var rect = svg.getBoundingClientRect();
    var cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    /* eyes follow pointer/touch, eased */
    var tx = 0, ty = 0;
    if (pointer && prefs.eyeTracking) {
      var dx = pointer.x - cx, dy = pointer.y - cy, dist = Math.hypot(dx, dy) || 1;
      var mag = 3.2 * (1 - Math.exp(-dist / 140));
      tx = dx / dist * mag; ty = dy / dist * mag * 0.72;
    }
    eyeCur.x += (tx - eyeCur.x) * 0.18; eyeCur.y += (ty - eyeCur.y) * 0.18;
    /* randomized blink */
    if (!blinkAt) blinkAt = now + 1800 + Math.random() * 3400;
    var lid = 1;
    if (now >= blinkAt && !blinkStart) blinkStart = now;
    if (blinkStart) {
      var bt = now - blinkStart;
      if (bt >= 220) { blinkStart = 0; blinkAt = now + 1800 + Math.random() * 3400; }
      else lid = 1 - 0.92 * Math.sin(Math.PI * bt / 220);
    }
    if (eyesEl) eyesEl.style.transform =
      'translate(' + eyeCur.x.toFixed(2) + 'px,' + eyeCur.y.toFixed(2) + 'px) scaleY(' + lid.toFixed(3) + ')';
    /* spring head tilt toward pointer */
    var target = pointer && prefs.eyeTracking ? clamp((pointer.x - cx) / 28, -9, 9) : 0;
    var f = -90 * (tiltX.x - target) - 14 * tiltX.v;
    tiltX.v += f * dt / 1000; tiltX.x += tiltX.v * dt / 1000;
    if (headEl && !header.className.match(/wma-gesture-(shrug|facepalm)/))
      headEl.style.transform = 'rotate(' + tiltX.x.toFixed(2) + 'deg)';
    /* lip-sync mouth */
    if (lip.active) {
      if (lip.analyser) {
        var buf = new Uint8Array(lip.analyser.fftSize || 2048);
        lip.analyser.getByteTimeDomainData(buf);
        var sum = 0;
        for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; sum += v * v; }
        lip.target = clamp(Math.sqrt(sum / buf.length) * 2.2, 0, 1);
      } else if (lip.fakeText) {
        var el = now - lip.fakeStart, idx = Math.floor(el / 1000 * 14);
        if (idx >= lip.fakeText.length) { stopLipSync(); }
        else {
          var ch = lip.fakeText[idx];
          lip.target = ' .,!?;:'.indexOf(ch) >= 0 ? 0.02
            : clamp(('aeiouAEIOU'.indexOf(ch) >= 0 ? 0.55 : 0.3) +
                (0.5 + 0.5 * Math.sin(el / 55 + idx * 1.7)) * 0.35, 0, 1);
        }
      }
      var tau = lip.target > lip.amp ? 30 : 110;
      lip.amp += (lip.target - lip.amp) * (1 - Math.exp(-dt / tau));
      if (lipEl) {
        var round = lip.phoneme && 'ouw'.indexOf(lip.phoneme) >= 0 && lip.amp >= 0.12;
        lipEl.setAttribute('rx', (round ? 2.8 : 4.2 + lip.amp * 1.6).toFixed(2));
        lipEl.setAttribute('ry', (lip.amp < 0.04 ? 0.8 : 0.8 + lip.amp * 4.2).toFixed(2));
      }
      if (svg) svg.classList.toggle('wma-speaking', lip.amp >= 0.04 || !!lip.analyser);
    }
    /* breathing + drag offset on the button (composes, no layout thrash) */
    if (!drag.on && (Math.abs(drag.x) > 0.4 || Math.abs(drag.y) > 0.4 ||
        Math.hypot(drag.vx, drag.vy) > 0.25)) {
      var fr = dt / 16.7;
      drag.x += drag.vx * fr; drag.y += drag.vy * fr;
      var fric = Math.pow(0.92, fr); drag.vx *= fric; drag.vy *= fric;
      drag.x += (0 - drag.x) * 0.045 * fr; drag.y += (0 - drag.y) * 0.045 * fr;
      if (Math.hypot(drag.x, drag.y) < 0.4) { drag.x = drag.y = drag.vx = drag.vy = 0; }
    }
    if (btn) {
      var breath = prefs.idleMotion ? 1 + 0.016 * Math.sin(2 * Math.PI * now / 3400) : 1;
      btn.style.transform = 'translate(' + drag.x.toFixed(1) + 'px,' + drag.y.toFixed(1) +
        'px) scale(' + breath.toFixed(4) + ')';
    }
    if (prefs.idleMotion || pointer || lip.active || drag.on ||
        Math.abs(drag.x) > 0.4 || Math.abs(tiltX.x - target) > 0.05) startLoop();
    else if (btn) btn.style.transform = '';
  }

  var attached = false;
  function attach() {
    if (attached) return; attached = true;
    window.addEventListener('pointermove', function (ev) {
      pointer = { x: ev.clientX, y: ev.clientY }; startLoop();
    }, { passive: true });
    window.addEventListener('touchmove', function (ev) {
      if (ev.touches && ev.touches[0])
        pointer = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
      startLoop();
    }, { passive: true });
    document.addEventListener('pointerleave', function () { pointer = null; startLoop(); });
    if (btn) {
      btn.addEventListener('click', function (ev) {
        if (drag.suppressClick) { drag.suppressClick = false; ev.stopPropagation(); return; }
        var now = performance.now();
        comboCount = (now - comboAt <= 650) ? Math.min(comboCount + 1, 5) : 1;
        comboAt = now;
        var c = cfg.tapCombos[comboCount];
        if (c && comboCount >= 2) { gesture(c.gesture, { expression: false }); express(c.expression); if (c.say) say(c.say); }
        else if (c) express(c.expression);
      });
      btn.addEventListener('pointerdown', function (ev) {
        if (!prefs.drag || reduced()) return;
        drag.on = true; drag.moved = false;
        drag.sx = ev.clientX; drag.sy = ev.clientY;
        drag.ox = drag.x; drag.oy = drag.y; drag.lt = performance.now();
        drag.vx = drag.vy = 0;
        try { btn.setPointerCapture(ev.pointerId); } catch (e) {}
      });
      btn.addEventListener('pointermove', function (ev) {
        if (!drag.on) return;
        var nx = drag.ox + (ev.clientX - drag.sx), ny = drag.oy + (ev.clientY - drag.sy);
        if (Math.hypot(nx - drag.ox, ny - drag.oy) > 8) drag.moved = true;
        if (!drag.moved) return;
        btn.classList.add('wma-dragging');
        var now = performance.now(), dt = Math.max(1, now - drag.lt);
        drag.vx = (nx - drag.x) / dt * 16.7; drag.vy = (ny - drag.y) / dt * 16.7;
        drag.x = clamp(nx, -window.innerWidth / 2, window.innerWidth / 2);
        drag.y = clamp(ny, -80, window.innerHeight / 2);
        drag.lt = now; startLoop();
      });
      ['pointerup', 'pointercancel'].forEach(function (t) {
        btn.addEventListener(t, function () {
          if (!drag.on) return;
          drag.on = false; btn.classList.remove('wma-dragging');
          if (drag.moved) drag.suppressClick = true; /* a drag is not a tap */
          startLoop(); /* fling + spring home in frame() */
        });
      });
    }
    if (prefs.idleMotion) startLoop();
  }

  var api = {
    gesture: gesture, express: express, say: say, dismissSay: nextSay,
    setOutfit: function (name) { ensure(); return applyOutfit(name); },
    getOutfit: function () { return prefs.outfit; },
    getExpression: function () { return expression; },
    fromAgentEvent: fromAgentEvent, emotionFrom: emotionFrom,
    lipSync: lipSync, setAmplitude: setAmplitude,
    setEyeTracking: function (on) { prefs.eyeTracking = !!on; save(); startLoop(); return prefs.eyeTracking; },
    setIdleMotion: function (on) { prefs.idleMotion = !!on; save(); startLoop(); return prefs.idleMotion; },
    setDrag: function (on) { prefs.drag = !!on; save();
      if (btn) btn.classList.toggle('wma-draggable', prefs.drag); return prefs.drag; },
    getPrefs: function () { var o = {}; for (var k in prefs) o[k] = prefs[k]; return o; },
    destroy: function () {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      clearTimeout(gestureTimer); clearTimeout(bubbleTimer); stopLipSync();
      injected.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
      if (bubble && bubble.parentNode) bubble.parentNode.removeChild(bubble);
      if (header) header.classList.remove('wma-on');
      if (btn) { btn.style.transform = ''; btn.classList.remove('wma-draggable', 'wma-dragging'); }
      if (wrapped && window.WMascot) {
        if (wrapped.fromToolEvent) window.WMascot.fromToolEvent = wrapped.fromToolEvent;
        if (wrapped.setState) window.WMascot.setState = wrapped.setState;
      }
      header = svg = btn = bubble = null;
    },
  };

  function augment() {
    var m = window.WMascot;
    if (!m || m.advanced === api) return !!m;
    wrapped = { fromToolEvent: m.fromToolEvent, setState: m.setState };
    m.advanced = api;
    m.gesture = gesture; m.express = express; m.say = say;
    m.setOutfit = api.setOutfit; m.lipSync = lipSync; m.setAmplitude = setAmplitude;
    m.fromAgentEvent = fromAgentEvent;
    if (wrapped.fromToolEvent) m.fromToolEvent = function (event) {
      var r = wrapped.fromToolEvent.call(m, event);
      fromAgentEvent(event && typeof event === 'object' && !event.state
        ? Object.assign({}, event, { state: r }) : event);
      return r;
    };
    if (wrapped.setState) m.setState = function (state, text) {
      var r = wrapped.setState.call(m, state, text);
      fromAgentEvent({ state: r }, { gesture: r === 'done' || r === 'error' });
      return r;
    };
    ensure();
    return true;
  }
  window.WMascotAdvanced = api;
  if (!augment()) {
    var tries = 0;
    var iv = setInterval(function () {
      if (augment() || ++tries > 40) clearInterval(iv); /* ~2s, then standalone */
    }, 50);
  } else ensure();
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', function () { augment(); ensure(); });
  return api;
}

function clientSnippet(opts) {
  opts = opts || {};
  const cfg = {
    gestures: GESTURE_META, expressions: EXPRESSION_META, outfits: OUTFIT_META,
    stateExpression: STATE_EXPRESSION, stateGesture: STATE_GESTURE,
    emotionRules: EMOTION_RULES, tapCombos: TAP_COMBOS,
    faceSvg: renderFaceOverlaySVG(), accessoriesSvg: renderAllAccessoriesSVG(),
    defaults: Object.assign({}, ANONYMOUS_DEFAULTS, opts.defaults || {},
      { telemetry: false, localOnly: true }),
  };
  if (!normalizeOutfit(cfg.defaults.outfit)) cfg.defaults.outfit = 'classic';
  const json = JSON.stringify(cfg)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<style>${ADVANCED_CSS}</style>\n<script>(${clientMain.toString()})(${json});</script>`;
}
const CLIENT_SNIPPET = clientSnippet();

/* Server-side mirror: expression/gesture/speech/outfit/lip state + events. */
function createAdvancedMascot(opts) {
  opts = opts || {};
  let expression = 'neutral', gestureName = null;
  let outfit = normalizeOutfit(opts.outfit) || 'classic';
  let amplitude = 0, mouth = mouthShapeForAmplitude(0);
  const speech = createSpeechQueue(opts.speech);
  const taps = createTapCombo(opts.tap);
  const subs = new Set();
  const emit = (type, data) => {
    const event = Object.assign({ type, expression, gesture: gestureName, outfit, ts: Date.now() }, data);
    for (const fn of subs) { try { fn(event); } catch (_) { /* listener's problem */ } }
    return event;
  };
  const api = {
    express(name) { expression = normalizeExpression(name) || 'neutral';
      return emit('expression', { expression }); },
    gesture(name, gOpts) {
      const g = normalizeGesture(name); if (!g) return null;
      gestureName = g;
      if (!gOpts || gOpts.expression !== false) expression = GESTURE_META[g].expression;
      if (gOpts && gOpts.say) speech.say(gOpts.say);
      return emit('gesture', { gesture: g, durationMs: GESTURE_META[g].durationMs });
    },
    say(text, sOpts) { const item = speech.say(text, sOpts);
      return item ? emit('say', { say: item }) : null; },
    nextSay() { const item = speech.next(); return emit('say', { say: item }); },
    setOutfit(name) { outfit = normalizeOutfit(name) || 'classic';
      return emit('outfit', { outfit }); },
    setAmplitude(a, phoneme) {
      amplitude = smoothAmplitude(amplitude, a, 16);
      mouth = mouthShapeForAmplitude(amplitude, phoneme);
      return emit('lip', { amplitude, mouth });
    },
    tap(now) { const r = taps.tap(now == null ? Date.now() : now);
      api.gesture(r.gesture, { expression: false }); expression = r.expression;
      if (r.say) speech.say(r.say);
      return emit('tap', r); },
    fromAgentEvent(event) {
      const e = emotionFromAgentEvent(event);
      expression = e.expression;
      if (e.gesture) gestureName = e.gesture;
      if (e.say) speech.say(e.say);
      return emit('emotion', e);
    },
    getState: () => ({ expression, gesture: gestureName, outfit, amplitude, mouth,
      say: speech.current, queued: speech.size }),
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    destroy() { subs.clear(); speech.clear(); },
  };
  return api;
}

module.exports = {
  GESTURES, GESTURE_META, EXPRESSIONS, EXPRESSION_META,
  STATE_EXPRESSION, STATE_GESTURE, EMOTION_RULES,
  MOUTH_SHAPES, OUTFITS, OUTFIT_META, ACCESSORY_SVG, TAP_COMBOS,
  ANONYMOUS_DEFAULTS, ADVANCED_CSS, CLIENT_SNIPPET,
  normalizeGesture, normalizeExpression, normalizeOutfit, escapeHtml,
  emotionFromAgentEvent, mouthShapeForAmplitude, smoothAmplitude,
  rmsFromSamples, fakeAmplitudeAt,
  createSpring, eyeOffset, headTiltTarget, nextBlinkDelayMs, blinkScale,
  breathScale, createDrag, createSpeechQueue, createTapCombo,
  renderAccessorySVG, renderAllAccessoriesSVG, renderFaceOverlaySVG,
  clientSnippet, createAdvancedMascot,
};
