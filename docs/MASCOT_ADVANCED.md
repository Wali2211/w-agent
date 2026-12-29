# W Agent Mascot — Advanced

`lib/mascot-advanced.js` extends the base mascot (`lib/mascot.js`, 10 states)
**without editing it**. Zero dependencies, original hand-drawn SVG/CSS,
anonymous by default, no telemetry (the snippet contains no network code and
no URLs at all), `prefers-reduced-motion` + `body.wm-reduce-motion` respected.

## Wiring (parent — `server.js` / `public/` not touched here)

```js
const mascot = require('./lib/mascot');
const adv = require('./lib/mascot-advanced');
// base first, then advanced, once before </body>:
html = html.replace('</body>', mascot.CLIENT_SNIPPET + adv.CLIENT_SNIPPET + '</body>');
// custom defaults: adv.clientSnippet({ defaults: { outfit: 'party', drag: true } })
```

The snippet augments `window.WMascot` in place and also exposes
`WMascot.advanced` / `window.WMascotAdvanced`. If `WMascot` isn't present yet
it defines the advanced API anyway and attaches when it appears (polls ~2 s).
`WMascot.fromToolEvent` / `setState` are wrapped: base behaviour and return
values are preserved, and emotion (expression + occasional gesture) is derived
automatically — `done` → proud + celebrate, `error` → sad + facepalm, etc.
`WMascot.advanced.destroy()` removes injected nodes/bubble and restores the
wrapped methods.

## Features

| Feature | How it works |
|---|---|
| Gestures | `wave, point, thumbs-up, shrug, dance, bow, facepalm, celebrate` — CSS keyframes on base arms/head/bob + injected thumbs-up hand & sparkles; each sets a matching expression |
| Expressions | `happy, sad, surprised, sleepy, love, angry-cute, confused, proud` (+ `neutral`) — injected brows, heart/wide/droopy eyes, frown/pout/wavy/smirk mouths, cheek/accent shifts via `data-expression` |
| Eye tracking | `pointermove` + `touchmove`; pupils ease toward cursor/touch, magnitude saturates (`eyeOffset`), never snaps |
| Lip-sync | amplitude 0..1 → mouth shapes `closed/slight/open/wide` (+ `round` for o/u/w phonemes), continuous geometry, fast-attack/slow-release smoothing. Feed an `AnalyserNode`, raw amplitudes, or a text envelope |
| Head tilt physics | damped spring (stiffness 90, damping 14) leaning toward the pointer; underdamped overshoot is available via `createSpring` |
| Idle micro-movement | randomized blink every 1.8–5.2 s (220 ms lid dip) + 3.4 s breathing scale, one shared rAF loop that stops when idle/reduced-motion |
| Speech bubble | queued (cap 5, dedupe, priority interrupt, 140-char cap), `textContent` only (XSS-inert), `aria-live="polite"`, tap to dismiss |
| Emotion from events | explicit `expression`/`gesture` > base `state` mapping > keyword rules over tool/status/text > confused fallback |
| Outfits | `classic, party, astronaut, chef, detective, royal, sporty, winter, hero` — original accessory SVG (hat/visor/crown/mask/…) + shell/accent recolour, persisted on-device |
| Tap combos | 1 wave · 2 thumbs-up · 3 dance · 4 celebrate · 5 love, within a 650 ms window |
| Drag physics | drag the mascot (8 px threshold so taps/long-press still work), velocity-tracked fling, friction, spring snap-back home; a drag suppresses the tap click |

Reduced motion: gesture/expression/bubble/outfit still apply as static poses;
rAF physics, eye tracking, blink/breath and keyframe animation are off.
Note: holding a drag still >550 ms also triggers the base long-press privacy
menu (base behaviour, unchanged).

## Client API (on `WMascot`, mirrored on `WMascot.advanced`)

```js
WMascot.gesture('dance');            // -> 'dance' | null; opts {expression:false, say:'…'}
WMascot.express('love');             // -> expression name
WMascot.say('Found it!', { ms: 3000, priority: false, expression: 'proud' });
WMascot.advanced.dismissSay();
WMascot.setOutfit('astronaut');      // persisted in localStorage w-mascot-advanced-v1
WMascot.fromAgentEvent({ tool: 'deploy', status: 'success' }); // emotion only
WMascot.lipSync.attachAnalyser(analyserNode);  // WebAudio TTS
WMascot.lipSync.setAmplitude(0.7, 'o');        // or WMascot.setAmplitude(...)
WMascot.lipSync.speakText('Hello!');           // envelope when no analyser
WMascot.lipSync.stop();
WMascot.advanced.setEyeTracking(false);        // also setIdleMotion / setDrag
WMascot.advanced.getPrefs();                   // telemetry/localOnly hard-locked
WMascot.advanced.destroy();
```

## Server / pure API (Node, all unit-tested)

`GESTURES/GESTURE_META`, `EXPRESSIONS/EXPRESSION_META`, `OUTFITS/OUTFIT_META`,
`normalizeGesture/Expression/Outfit` (aliases: `thumbs up`, `party`, `angry`…),
`emotionFromAgentEvent(event)`, `mouthShapeForAmplitude(a, phoneme)`,
`smoothAmplitude`, `rmsFromSamples` (float or byte analyser data),
`fakeAmplitudeAt(text, ms)`, `createSpring`, `eyeOffset`, `headTiltTarget`,
`nextBlinkDelayMs`, `blinkScale`, `breathScale`, `createDrag`,
`createSpeechQueue`, `createTapCombo`, `renderAccessorySVG`,
`renderFaceOverlaySVG`, `ADVANCED_CSS`, `clientSnippet(opts)`,
`CLIENT_SNIPPET`, and `createAdvancedMascot()` — a subscribable server mirror
(`gesture/express/say/setOutfit/setAmplitude/tap/fromAgentEvent/getState`).

## Privacy

Same contract as the base mascot: anonymous defaults, generic identity,
`telemetry:false` / `localOnly:true` cannot be flipped by defaults or saved
prefs, settings live only in `localStorage` (`w-mascot-advanced-v1`), bubble
text is rendered with `textContent`, and the snippet makes zero network calls.

## Tests

```sh
node --check lib/mascot-advanced.js
node --test "mascot-advanced-tests/*.test.js" "mascot-tests/*.test.js"
```

Covers gesture/expression mapping + aliases, emotion rules, lip-sync shapes/
smoothing/RMS/envelope, spring/eye/blink/breath/drag physics, speech queue,
tap combos, outfits/accessory SVG, snippet validity + zero-network +
reduced-motion, the server mirror, and a jsdom end-to-end run of
base + advanced snippets (augmentation, bubble XSS-inertness, wrapped
`fromToolEvent`/`setState`, destroy cleanup).
