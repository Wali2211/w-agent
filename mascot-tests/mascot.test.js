'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const m = require('../lib/mascot');

test('all 10 states exist with meta + svg prop/face hooks', () => {
  assert.deepStrictEqual(m.STATES, ['idle', 'typing', 'searching', 'browsing',
    'coding', 'calling', 'thinking', 'done', 'error', 'sleeping']);
  for (const s of m.STATES) {
    assert.ok(m.STATE_META[s].label && m.STATE_META[s].status && m.STATE_META[s].accent, s);
    const svg = m.renderMascotSVG({ state: s });
    assert.ok(svg.includes(`data-state="${s}"`), s);
    assert.ok(svg.includes('wm-eyes') && svg.includes('wm-antenna') || svg.includes('wm-ball'), s);
  }
  for (const prop of ['searching', 'browsing', 'coding', 'calling', 'thinking',
    'typing', 'done', 'error', 'sleeping'])
    assert.ok(m.renderMascotSVG({}).includes(`wm-prop-${prop}`), prop);
  assert.strictEqual(m.normalizeState(' BROWSING '), 'browsing');
  assert.strictEqual(m.normalizeState('nope'), null);
  assert.ok(m.renderMascotSVG({ state: '"><script>' }).includes('data-state="idle"'));
});

test('state mapping from tool events (string + object forms)', () => {
  const cases = [
    ['browser_navigate', 'browsing'], ['browser_click', 'browsing'],
    ['browser_screenshot', 'browsing'], ['browser_search', 'searching'],
    ['web_search', 'searching'], ['search', 'searching'],
    ['terminal_run', 'coding'], ['run_code', 'coding'], ['shell_lite', 'coding'],
    ['github_create_pr', 'coding'], ['diff_apply', 'coding'],
    ['voice_call_start', 'calling'], ['voice_tts', 'calling'], ['phone_dial', 'calling'],
    ['chat_stream_delta', 'typing'], ['message_reply', 'typing'],
    ['plan_task', 'thinking'], ['subagent_spawn', 'thinking'],
    ['media_ffmpeg', 'thinking'], ['calculator', 'thinking'],
    ['', 'idle'], [null, 'idle'], [{}, 'idle'],
    [{ tool: 'browser_navigate', status: 'running' }, 'browsing'],
    [{ tool: 'browser_navigate', status: 'done' }, 'done'],
    [{ tool: 'terminal_run', status: 'error' }, 'error'],
    [{ type: 'tool', name: 'voice_call_hangup' }, 'calling'],
    [{ state: 'sleeping', tool: 'browser_navigate' }, 'sleeping'],
    [{ state: 'bogus', tool: 'browser_navigate' }, 'browsing'],
    [{ phase: 'thinking' }, 'thinking'],
  ];
  for (const [input, want] of cases)
    assert.strictEqual(m.stateFromToolEvent(input), want, JSON.stringify(input));
});

test('anonymous defaults: on, hide name, blur, no telemetry, local-only', () => {
  const d = m.ANONYMOUS_DEFAULTS;
  assert.strictEqual(d.anonymous, true);
  assert.strictEqual(d.hideName, true);
  assert.strictEqual(d.blurPreviews, true);
  assert.strictEqual(d.telemetry, false);
  assert.strictEqual(d.localOnly, true);
  /* telemetry/localOnly cannot be flipped via snippet defaults */
  const snip = m.clientSnippet({ defaults: { telemetry: true, localOnly: false } });
  assert.ok(snip.includes('"telemetry":false') && snip.includes('"localOnly":true'));
  /* SSR header hides the real name by default */
  const hdr = m.renderHeader({ name: 'Wali Secret Name' });
  assert.ok(!hdr.includes('Wali Secret Name') && hdr.includes('>Agent<'));
  assert.ok(m.renderHeader({ name: 'W Agent', anonymous: false }).includes('W Agent'));
});

test('XSS-safe: names/status/labels escaped everywhere', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  assert.ok(!m.renderHeader({ name: evil, anonymous: false }).includes('<img'));
  assert.ok(!m.renderHeader({ statusText: evil }).includes('<img'));
  assert.ok(!m.renderMascotSVG({ label: evil }).includes('<img'));
  const snip = m.clientSnippet({ name: evil });
  assert.ok(!snip.includes('<img'), 'snippet name breakout');
  assert.strictEqual((snip.match(/<\/script>/g) || []).length, 1, 'one script close');
  assert.strictEqual((snip.match(/<\/style>/g) || []).length, 1, 'one style close');
});

test('client snippet: valid JS, sticky header, a11y, motion/theme, zero network', () => {
  const snip = m.CLIENT_SNIPPET;
  const js = snip.match(/<script>([\s\S]*)<\/script>/)[1];
  new vm.Script(js); /* compiles */
  for (const needle of ['position:sticky', 'aria-live="polite"', 'prefers-reduced-motion',
    'prefers-color-scheme:dark', 'data-theme="dark"', 'data-theme="light"',
    'long-press', 'wm-waving', 'localStorage', 'textContent',
    'body.wm-anon [data-identity]', 'body.wm-blur-previews [data-preview]',
    'safe-area-inset-top', 'window.WMascot'])
    assert.ok(snip.includes(needle), needle);
  for (const banned of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'http://', 'https://'])
    assert.ok(!js.includes(banned), 'network call in snippet: ' + banned);
  for (const s of m.STATES)
    assert.ok(m.MASCOT_CSS.includes(`data-state="${s}"`) || s === 'idle', 'css state ' + s);
  assert.ok(m.MASCOT_CSS.includes('@keyframes wm-blink'));
  assert.ok(m.MASCOT_CSS.includes('@keyframes wm-wave'));
});

test('client runtime in a fake DOM: mount, setState, tap/long-press, anon prefs', () => {
  /* minimal DOM stub — enough for clientMain */
  class El {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.style = { setProperty() {} };
      this.attrs = {}; this.listeners = {}; this._html = ''; this.hidden = false;
      this.classList = { _s: new Set(),
        add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
        toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); },
        contains(c) { return this._s.has(c); } };
    }
    set className(v) { this._cls = v; } get className() { return this._cls || ''; }
    set innerHTML(v) { this._html = v; } get innerHTML() { return this._html; }
    setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k]; }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
    insertBefore(c) { return this.appendChild(c); }
    removeChild(c) { this.children = this.children.filter(x => x !== c); }
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
    querySelector() { return this._q || (this._q = new El('div')); }
    querySelectorAll() { return []; }
    contains() { return true; }
    focus() {}
    get firstChild() { return null; }
  }
  const body = new El('body');
  const store = {};
  const sandbox = {
    console, setTimeout, clearTimeout,
    localStorage: { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } },
    document: {
      body, readyState: 'complete',
      createElement: t => new El(t),
      getElementById: () => null,
      addEventListener() {},
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const js = m.CLIENT_SNIPPET.match(/<script>([\s\S]*)<\/script>/)[1];
  vm.runInContext(js, sandbox);
  const W = sandbox.WMascot;
  assert.ok(W, 'WMascot exposed');
  assert.strictEqual(W.getState(), 'idle');
  assert.strictEqual(W.setState('browsing'), 'browsing');
  assert.strictEqual(W.setState('bogus'), 'idle');
  assert.strictEqual(W.fromToolEvent({ tool: 'terminal_run' }), 'coding');
  assert.strictEqual(W.fromToolEvent('browser_search'), 'searching');
  assert.strictEqual(W.fromToolEvent({ tool: 'voice_call_start' }), 'calling');
  const prefs = W.getPrefs();
  assert.strictEqual(prefs.anonymous, true);
  assert.strictEqual(prefs.telemetry, false);
  assert.strictEqual(W.setPref('telemetry', true), false, 'telemetry locked off');
  assert.strictEqual(W.setAnonymous(false), false);
  assert.ok(store['w-mascot-prefs-v1'].includes('"anonymous":false'), 'persisted locally');
  W.destroy();
});

test('server mirror: subscribe, auto-return from done, destroy', async () => {
  const seen = [];
  const masc = m.createMascot({ doneReturnMs: 30 });
  const off = masc.subscribe(e => seen.push(e.state));
  masc.fromToolEvent({ tool: 'browser_navigate' });
  assert.strictEqual(masc.getState(), 'browsing');
  masc.setState('done');
  assert.strictEqual(masc.getStatus(), 'Done!');
  await new Promise(r => setTimeout(r, 70));
  assert.strictEqual(masc.getState(), 'idle', 'done auto-returns to idle');
  assert.deepStrictEqual(seen, ['browsing', 'done', 'idle']);
  off(); masc.setState('typing');
  assert.deepStrictEqual(seen, ['browsing', 'done', 'idle'], 'unsubscribed');
  masc.destroy();
});
