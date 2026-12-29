'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const a = require('../lib/mascot-advanced');
const base = require('../lib/mascot');

test('8 gestures + 8 expressions (+neutral) with meta, aliases, rejects', () => {
  assert.deepStrictEqual(a.GESTURES,
    ['wave', 'point', 'thumbs-up', 'shrug', 'dance', 'bow', 'facepalm', 'celebrate']);
  for (const g of a.GESTURES) {
    assert.ok(a.GESTURE_META[g].durationMs >= 1000, g);
    assert.ok(a.EXPRESSIONS.includes(a.GESTURE_META[g].expression), g);
    assert.ok(a.ADVANCED_CSS.includes(`wma-gesture-${g}`) || g === 'wave', g);
  }
  assert.deepStrictEqual(a.EXPRESSIONS.slice(1),
    ['happy', 'sad', 'surprised', 'sleepy', 'love', 'angry-cute', 'confused', 'proud']);
  for (const e of a.EXPRESSIONS) assert.ok(a.EXPRESSION_META[e].eyes && a.EXPRESSION_META[e].mouth, e);
  assert.strictEqual(a.normalizeGesture(' Thumbs Up '), 'thumbs-up');
  assert.strictEqual(a.normalizeGesture('party'), 'celebrate');
  assert.strictEqual(a.normalizeGesture('backflip'), null);
  assert.strictEqual(a.normalizeExpression('ANGRY'), 'angry-cute');
  assert.strictEqual(a.normalizeExpression('wow'), 'surprised');
  assert.strictEqual(a.normalizeExpression('nope'), null);
});

test('emotion from agent events: explicit > state > rules > fallback', () => {
  assert.strictEqual(a.emotionFromAgentEvent({ expression: 'love' }).expression, 'love');
  assert.deepStrictEqual(
    (({ expression, gesture }) => ({ expression, gesture }))(a.emotionFromAgentEvent({ state: 'done' })),
    { expression: 'proud', gesture: 'celebrate' });
  assert.strictEqual(a.emotionFromAgentEvent({ state: 'error' }).gesture, 'facepalm');
  assert.strictEqual(a.emotionFromAgentEvent({ state: 'sleeping' }).expression, 'sleepy');
  const cases = [
    [{ tool: 'terminal_run', status: 'error' }, 'sad'],
    [{ tool: 'deploy', status: 'success' }, 'proud'],
    ['web_search', 'confused'], ['browser_navigate', 'surprised'],
    ['voice_call_start', 'happy'], ['chat_stream', 'happy'],
    ['thank you so much', 'love'], ['rate_limit hit', 'angry-cute'],
    ['', 'neutral'], [null, 'neutral'], ['calculator', 'confused'],
  ];
  for (const [input, want] of cases)
    assert.strictEqual(a.emotionFromAgentEvent(input).expression, want, JSON.stringify(input));
  for (const s of base.STATES) assert.ok(a.STATE_EXPRESSION[s], s);
});

test('lip-sync: amplitude -> shape, phoneme round, smoothing, RMS, fake envelope', () => {
  assert.strictEqual(a.mouthShapeForAmplitude(0).name, 'closed');
  assert.strictEqual(a.mouthShapeForAmplitude(0.1).name, 'slight');
  assert.strictEqual(a.mouthShapeForAmplitude(0.35).name, 'open');
  assert.strictEqual(a.mouthShapeForAmplitude(0.9).name, 'wide');
  assert.strictEqual(a.mouthShapeForAmplitude(0.5, 'o').name, 'round');
  assert.strictEqual(a.mouthShapeForAmplitude(5).amplitude, 1); /* clamped */
  assert.strictEqual(a.mouthShapeForAmplitude(-1).name, 'closed');
  assert.ok(a.mouthShapeForAmplitude(0.9).ry > a.mouthShapeForAmplitude(0.3).ry);
  assert.ok(a.mouthShapeForAmplitude(0.5, 'u').rx < a.mouthShapeForAmplitude(0.5).rx);
  /* attack faster than release */
  assert.ok(a.smoothAmplitude(0, 1, 16) > 1 - a.smoothAmplitude(1, 0, 16));
  assert.strictEqual(a.rmsFromSamples(new Uint8Array(64).fill(128)), 0); /* silence */
  assert.ok(a.rmsFromSamples(new Uint8Array(64).fill(255)) > 0.5);
  assert.strictEqual(a.rmsFromSamples([]), 0);
  assert.strictEqual(a.fakeAmplitudeAt('Hello world', 99999), 0); /* past end */
  assert.ok(a.fakeAmplitudeAt('Hello world', 10) > 0.1);
  assert.strictEqual(a.fakeAmplitudeAt('', 10), 0);
});

test('physics: spring settles/overshoots, eyes, tilt, blink, breath, drag', () => {
  const s = a.createSpring({ stiffness: 90, damping: 14 });
  let r; for (let i = 0; i < 300; i++) r = s.step(16, 9);
  assert.ok(r.settled && Math.abs(r.x - 9) < 0.01, JSON.stringify(r));
  const under = a.createSpring({ stiffness: 200, damping: 4 });
  let peak = 0; for (let i = 0; i < 120; i++) peak = Math.max(peak, under.step(16, 10).x);
  assert.ok(peak > 10, 'underdamped spring overshoots: ' + peak);
  const e = a.eyeOffset({ x: 1000, y: 100 }, { x: 100, y: 100 });
  assert.ok(e.x > 2.5 && e.x <= 3.2 && Math.abs(e.y) < 0.01);
  assert.deepStrictEqual(a.eyeOffset({ x: 5, y: 5 }, { x: 5, y: 5 }).x, 0);
  assert.strictEqual(a.headTiltTarget({ x: 10000, y: 0 }, { x: 0, y: 0 }).rotate, 9);
  assert.strictEqual(a.nextBlinkDelayMs(() => 0), 1800);
  assert.strictEqual(a.nextBlinkDelayMs(() => 1), 5200);
  assert.strictEqual(a.blinkScale(0), 1); assert.ok(a.blinkScale(110) < 0.2);
  assert.strictEqual(a.blinkScale(220), 1);
  assert.ok(Math.abs(a.breathScale(850) - 1.016) < 0.001);
  const d = a.createDrag({});
  d.down(0, 0, 0); d.move(60, 0, 50);
  const up = d.up(); assert.ok(up.x === 60 && up.fling);
  let st; for (let i = 0; i < 600; i++) st = d.step(16);
  assert.ok(st.settled && st.x === 0, 'drag snaps home: ' + JSON.stringify(st));
  const bounded = a.createDrag({ bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 } });
  bounded.down(0, 0, 0); assert.strictEqual(bounded.move(999, 0, 16).x, 10);
});

test('speech queue: order, priority, dedupe, cap, truncation', () => {
  const q = a.createSpeechQueue({ max: 2 });
  q.say('one'); q.say('two'); q.say('two'); q.say('three'); q.say('four');
  assert.strictEqual(q.current.text, 'one');
  assert.ok(q.size <= 3);
  assert.strictEqual(q.next().text, 'three'); /* oldest pending dropped at cap */
  q.say('urgent', { priority: true });
  assert.strictEqual(q.current.text, 'urgent'); assert.strictEqual(q.size, 1);
  assert.strictEqual(q.say('   '), null);
  assert.strictEqual(q.say('x'.repeat(500)).text.length, 140);
  q.clear(); assert.strictEqual(q.size, 0); assert.strictEqual(q.next(), null);
});

test('tap combos escalate and decay', () => {
  const t = a.createTapCombo({ windowMs: 650 });
  assert.strictEqual(t.tap(0).gesture, 'wave');
  assert.strictEqual(t.tap(200).gesture, 'thumbs-up');
  assert.strictEqual(t.tap(400).gesture, 'dance');
  assert.strictEqual(t.tap(600).count, 4);
  const five = t.tap(800);
  assert.strictEqual(five.expression, 'love'); assert.ok(five.say);
  assert.strictEqual(t.tap(5000).count, 1); /* window expired */
});

test('outfits: 9 themes, accessory SVG, classic is bare', () => {
  assert.strictEqual(a.OUTFITS.length, 9);
  for (const o of a.OUTFITS) {
    assert.ok(a.OUTFIT_META[o].label && a.OUTFIT_META[o].accent, o);
    if (o !== 'classic') assert.ok(a.renderAccessorySVG(o).includes(`wma-acc-${o}`), o);
    assert.ok(a.ADVANCED_CSS.includes(`data-outfit="${o}"`) || o === 'classic', o);
  }
  assert.strictEqual(a.renderAccessorySVG('classic'), '');
  assert.strictEqual(a.renderAccessorySVG('bogus'), '');
  assert.strictEqual(a.normalizeOutfit(' PARTY '), 'party');
  const face = a.renderFaceOverlaySVG();
  for (const cls of ['wma-brows', 'wma-eyes-heart', 'wma-eyes-wide', 'wma-mouth-lip', 'wma-thumb'])
    assert.ok(face.includes(cls), cls);
});

test('anonymous defaults + snippet validity, zero network, reduced motion', () => {
  assert.strictEqual(a.ANONYMOUS_DEFAULTS.anonymous, true);
  assert.strictEqual(a.ANONYMOUS_DEFAULTS.telemetry, false);
  assert.strictEqual(a.ANONYMOUS_DEFAULTS.outfit, 'classic');
  const snip = a.clientSnippet({ defaults: { telemetry: true, localOnly: false, outfit: 'bogus' } });
  assert.ok(snip.includes('"telemetry":false') && snip.includes('"localOnly":true'));
  assert.ok(snip.includes('"outfit":"classic"'));
  const js = snip.match(/<script>([\s\S]*)<\/script>/)[1];
  new vm.Script(js); /* compiles */
  assert.strictEqual((snip.match(/<\/script>/g) || []).length, 1);
  assert.strictEqual((snip.match(/<\/style>/g) || []).length, 1);
  for (const banned of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'http://', 'https://'])
    assert.ok(!snip.includes(banned), banned);
  for (const needle of ['prefers-reduced-motion', 'wm-reduce-motion', 'wma-bubble',
    'aria-live', 'textContent', 'pointermove', 'touchmove', 'getByteTimeDomainData',
    'WMascotAdvanced', 'wma-draggable', 'localStorage'])
    assert.ok(snip.includes(needle), needle);
  /* extends WMascot and preserves base return values via wrapping */
  assert.ok(js.includes('m.advanced = api') && js.includes('wrapped.fromToolEvent'));
});

test('server mirror: gesture/express/say/outfit/lip/tap/events', () => {
  const m = a.createAdvancedMascot();
  const seen = []; const off = m.subscribe((e) => seen.push(e.type));
  m.gesture('dance'); assert.strictEqual(m.getState().expression, 'happy');
  assert.strictEqual(m.gesture('backflip'), null);
  m.express('love'); m.setOutfit('royal'); m.say('Hi!');
  const lip = m.setAmplitude(0.9);
  assert.ok(lip.amplitude > 0 && lip.mouth.name !== 'closed');
  const emo = m.fromAgentEvent({ tool: 'browser_search' });
  assert.strictEqual(emo.expression, 'confused'); assert.strictEqual(emo.gesture, 'shrug');
  assert.strictEqual(m.tap(1000).count, 1);
  assert.strictEqual(m.getState().outfit, 'royal');
  assert.ok(seen.includes('gesture') && seen.includes('emotion'));
  off(); m.destroy();
});

test('client snippet extends WMascot in a real DOM (jsdom)', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!DOCTYPE html><body>' + base.CLIENT_SNIPPET + a.CLIENT_SNIPPET + '</body>',
    { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });
  const w = dom.window;
  await new Promise((r) => setTimeout(r, 250)); /* base mounts on DOMContentLoaded */
  assert.ok(w.WMascot && w.WMascot.advanced, 'advanced attached to WMascot');
  assert.strictEqual(w.WMascot.gesture('celebrate'), 'celebrate');
  assert.strictEqual(w.document.querySelector('.wm-svg').getAttribute('data-expression'), 'happy');
  assert.ok(w.document.querySelector('.wm-header').classList.contains('wma-gesture-celebrate'));
  w.WMascot.say('Hello <b>x</b>');
  assert.strictEqual(w.document.querySelector('.wma-bubble').textContent, 'Hello <b>x</b>'); /* inert */
  assert.strictEqual(w.WMascot.setOutfit('party'), 'party');
  assert.ok(w.document.querySelector('.wma-eyes-heart') && w.document.querySelector('.wma-acc-party'));
  /* wrapped base methods keep return values and drive emotion */
  assert.strictEqual(w.WMascot.fromToolEvent({ tool: 'browser_search' }), 'searching');
  assert.strictEqual(w.WMascot.advanced.getExpression(), 'confused');
  assert.strictEqual(w.WMascot.setState('done'), 'done');
  assert.strictEqual(w.WMascot.advanced.getExpression(), 'proud');
  w.WMascot.advanced.destroy();
  assert.ok(!w.document.querySelector('.wma-eyes-heart'), 'overlay removed on destroy');
  w.close();
});
