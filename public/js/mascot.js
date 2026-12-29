/* ============================================================================
   W Agent by Muhammed Wali — Mascot (v5.4.0 UI redo)
   Original character: a small fluffy cream creature with cyan/violet
   headphones (W mark), rosy cheeks, big glossy eyes and a tiny laptop.
   Pure inline SVG + CSS transforms. No canvas, no external assets/fonts.
   Tuned for low-end Android: transform/opacity animation only, shared
   timers across instances, paused while the tab is hidden, and fully
   respects prefers-reduced-motion.

   API:
     window.WMascotUI = { mount(el, opts) -> instance, setState(state),
                          getState(), gesture(name), setOutfit(name) }
     window.WMascot   = { setState, fromToolEvent({tool,status}), gesture,
                          lipSync:{ speakText(text) }, setOutfit }
   ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------------------------------------- constants */
  var STATES = ['idle', 'thinking', 'typing', 'searching', 'talking',
    'listening', 'celebrating', 'error', 'sleeping', 'done'];
  var ALIASES = {
    browsing: 'searching', browse: 'searching', web: 'searching',
    calling: 'talking', call: 'talking', speaking: 'talking', speak: 'talking',
    working: 'thinking', work: 'thinking', planning: 'thinking',
    coding: 'typing', code: 'typing', terminal: 'typing',
    hearing: 'listening', hear: 'listening',
    celebrate: 'celebrating', happy: 'celebrating', success: 'done',
    failed: 'error', failure: 'error', sad: 'error',
    sleep: 'sleeping', rest: 'sleeping', wait: 'idle', waiting: 'idle'
  };
  var OUTFITS = ['default', 'cyan', 'violet', 'gold'];
  var STATUS_TEXT = {
    idle: 'W Agent mascot is idle',
    thinking: 'W Agent mascot is thinking',
    typing: 'W Agent mascot is typing on its laptop',
    searching: 'W Agent mascot is searching',
    talking: 'W Agent mascot is talking',
    listening: 'W Agent mascot is listening',
    celebrating: 'W Agent mascot is celebrating',
    error: 'W Agent mascot hit an error',
    sleeping: 'W Agent mascot is sleeping',
    done: 'W Agent mascot finished the task'
  };

  var instances = new Set();
  var currentState = 'idle';
  var currentOutfit = 'default';
  var uidCounter = 0;
  var styleInjected = false;

  var transientTimer = null;   // wave-alias / done-briefly return-to-idle
  var gestureTimer = null;
  var lipTimer = null;
  var lipInterval = null;
  var blinkTimer = null;
  var microTimer = null;
  var stateToken = 0;          // invalidates stale "restore prior state" timers

  var reducedMotion = false;
  try {
    reducedMotion = !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) { /* older WebViews */ }

  /* ------------------------------------------------------------------ CSS */
  var CSS = [
    /* ---- shell ---- */
    '.wm2{position:relative;display:inline-block;line-height:0;',
    '  -webkit-tap-highlight-color:transparent;',
    '  --wm2-a1:#22d3ee;--wm2-a2:#8b5cf6;--wm2-glow:rgba(34,211,238,.55);',
    '  --wm2-cheek:#fda4af;--wm2-talk:.24s;perspective:520px}',
    '.wm2-outfit-cyan{--wm2-a1:#06b6d4;--wm2-a2:#2dd4bf;--wm2-glow:rgba(45,212,191,.55)}',
    '.wm2-outfit-violet{--wm2-a1:#8b5cf6;--wm2-a2:#ec4899;--wm2-glow:rgba(236,72,153,.5)}',
    '.wm2-outfit-gold{--wm2-a1:#f59e0b;--wm2-a2:#facc15;--wm2-glow:rgba(250,204,21,.55);--wm2-cheek:#fbbf24}',
    '.wm2-stage{width:100%;height:100%;transform-style:preserve-3d;',
    '  transform:rotateX(var(--wm2-rx,0deg)) rotateY(var(--wm2-ry,0deg));',
    '  transition:transform .35s ease-out;will-change:transform}',
    '.wm2 svg{width:100%;height:100%;display:block;overflow:visible}',
    '.wm2-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;',
    '  overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
    '.wm2-paused *{animation-play-state:paused!important}',
    /* tiny mounts (topbar): drop micro-detail that just turns to mush */
    '.wm2-small .wm2-codelines,.wm2-small .wm2-sparkles,',
    '.wm2-small .wm2-thought,.wm2-small .wm2-zzz{display:none}',

    /* ---- gradient stops follow the outfit ---- */
    '.wm2-stop-a1{stop-color:var(--wm2-a1)}',
    '.wm2-stop-a2{stop-color:var(--wm2-a2)}',

    /* ---- creature: float, breathe, squash & stretch ---- */
    '.wm2-creature{transform-box:fill-box;transform-origin:50% 88%;',
    '  animation:wm2-float 3.6s ease-in-out infinite}',
    '@keyframes wm2-float{0%,100%{transform:translateY(0) scale(1,1)}',
    '  50%{transform:translateY(-4px) scale(1.012,.992)}}',
    '.wm2-shadow{transform-box:fill-box;transform-origin:center;',
    '  animation:wm2-shadow 3.6s ease-in-out infinite}',
    '@keyframes wm2-shadow{0%,100%{transform:scaleX(1);opacity:.34}',
    '  50%{transform:scaleX(.9);opacity:.26}}',
    '.wm2-head{transform-box:fill-box;transform-origin:50% 78%;',
    '  transition:transform .45s cubic-bezier(.34,1.4,.64,1)}',

    /* ---- eyes / face parts ---- */
    '.wm2-eye{transform-box:fill-box;transform-origin:center;',
    '  transition:transform .12s ease}',
    '.wm2-blinking .wm2-eye{transform:scaleY(.08)}',
    '.wm2-pupils{transition:transform .4s ease}',
    '.wm2-eye-happy,.wm2-eye-x,.wm2-brow-worried{opacity:0;transition:opacity .2s}',
    '.wm2-eye-ball{transition:opacity .2s}',
    '.wm2-brow{transition:transform .35s ease,opacity .2s}',
    '.wm2-mouth{opacity:0;transition:opacity .18s}',
    '.wm2-mouth-smile{opacity:1}',
    '.wm2-cheek{opacity:.75;transition:opacity .3s}',
    '.wm2-arm{transform-box:fill-box;transform-origin:50% 12%;',
    '  transition:transform .4s cubic-bezier(.34,1.4,.64,1)}',
    '.wm2-cup{transform-box:fill-box;transform-origin:center}',
    '.wm2-prop{opacity:0;transform-box:fill-box;transform-origin:center;',
    '  transition:opacity .25s ease,transform .35s cubic-bezier(.34,1.56,.64,1);',
    '  transform:scale(.6)}',
    '.wm2-screen-glow{opacity:.55;transition:opacity .3s}',
    /* v5.4.2 depth: soft drop shadow + idle wave + idle sparkles */
    '.wm2 svg{filter:drop-shadow(0 14px 22px rgba(20,10,60,.38))}',
    '.wm2-state-idle .wm2-arm-l{animation:wm2-wave 4.8s ease-in-out infinite}',
    '@keyframes wm2-wave{0%,58%,100%{transform:rotate(0)}',
    '  64%{transform:translate(-10px,-30px) rotate(42deg)}',
    '  70%{transform:translate(-13px,-31px) rotate(26deg)}',
    '  76%{transform:translate(-10px,-30px) rotate(42deg)}',
    '  82%{transform:translate(-13px,-31px) rotate(26deg)}',
    '  88%{transform:translate(-10px,-30px) rotate(38deg)}}',
    '.wm2-state-idle .wm2-sparkles{opacity:.85}',
    '.wm2-codelines{opacity:0;transition:opacity .3s}',
    '.wm2-screen-w{opacity:1;transition:opacity .3s}',

    /* idle micro-movements (JS adds these classes briefly) */
    '.wm2-look-left .wm2-pupils{transform:translate(-4px,0)}',
    '.wm2-look-right .wm2-pupils{transform:translate(4px,0)}',
    '.wm2-look-up .wm2-pupils{transform:translate(0,-3px)}',
    '.wm2-ear-twitch .wm2-cup-r{animation:wm2-twitch .5s ease}',
    '@keyframes wm2-twitch{0%,100%{transform:rotate(0)}',
    '  30%{transform:rotate(-9deg) scale(1.06)}60%{transform:rotate(6deg)}}',
    '.wm2-hop .wm2-creature{animation:wm2-hop .55s ease}',
    '@keyframes wm2-hop{0%,100%{transform:translateY(0) scale(1,1)}',
    '  35%{transform:translateY(2px) scale(1.05,.93)}',
    '  65%{transform:translateY(-9px) scale(.96,1.05)}}',

    /* ---- thinking: eyes up, head tilt, thought dots, paw to chin ---- */
    '.wm2-state-thinking .wm2-head{transform:rotate(5deg) translateY(1px)}',
    '.wm2-state-thinking .wm2-pupils{transform:translate(3px,-4px)}',
    '.wm2-state-thinking .wm2-brow-l{transform:translateY(-3px) rotate(-6deg)}',
    '.wm2-state-thinking .wm2-mouth-smile{opacity:0}',
    '.wm2-state-thinking .wm2-mouth-o{opacity:1}',
    '.wm2-state-thinking .wm2-arm-r{transform:translate(-30px,-26px) rotate(38deg)}',
    '.wm2-state-thinking .wm2-thought{opacity:1;transform:scale(1)}',
    '.wm2-thought circle{animation:wm2-thought 1.5s ease-in-out infinite}',
    '.wm2-thought circle:nth-child(2){animation-delay:.22s}',
    '.wm2-thought circle:nth-child(3){animation-delay:.44s}',
    '@keyframes wm2-thought{0%,100%{transform:translateY(0);opacity:.45}',
    '  50%{transform:translateY(-4px);opacity:1}}',

    /* ---- typing: paws tap keys, code scrolls on screen ---- */
    '.wm2-state-typing .wm2-head{transform:rotate(-2deg) translateY(3px)}',
    '.wm2-state-typing .wm2-pupils{transform:translate(0,3px)}',
    '.wm2-state-typing .wm2-mouth-smile{opacity:0}',
    '.wm2-state-typing .wm2-mouth-focus{opacity:1}',
    '.wm2-state-typing .wm2-arm-l{animation:wm2-tap-l .34s ease-in-out infinite}',
    '.wm2-state-typing .wm2-arm-r{animation:wm2-tap-r .34s ease-in-out infinite;',
    '  animation-delay:.17s}',
    '@keyframes wm2-tap-l{0%,100%{transform:translate(30px,34px) rotate(-52deg)}',
    '  50%{transform:translate(33px,27px) rotate(-46deg)}}',
    '@keyframes wm2-tap-r{0%,100%{transform:translate(-30px,34px) rotate(52deg)}',
    '  50%{transform:translate(-33px,27px) rotate(46deg)}}',
    '.wm2-state-typing .wm2-codelines{opacity:1;',
    '  animation:wm2-code 1.1s linear infinite}',
    '.wm2-state-typing .wm2-screen-w{opacity:0}',
    '.wm2-state-typing .wm2-screen-glow{opacity:.95}',
    '@keyframes wm2-code{from{transform:translateY(0)}to{transform:translateY(-14px)}}',
    '.wm2-state-typing .wm2-laptop{animation:wm2-lap-jiggle .34s ease-in-out infinite}',
    '@keyframes wm2-lap-jiggle{0%,100%{transform:translateY(0)}50%{transform:translateY(.7px)}}',

    /* ---- searching: magnifier out, eyes scan ---- */
    '.wm2-state-searching .wm2-head{transform:rotate(3deg)}',
    '.wm2-state-searching .wm2-pupils{animation:wm2-scan 1.6s ease-in-out infinite}',
    '@keyframes wm2-scan{0%,100%{transform:translate(-5px,0)}',
    '  50%{transform:translate(5px,0)}}',
    '.wm2-state-searching .wm2-magnifier{opacity:1;transform:scale(1);',
    '  animation:wm2-mag 1.6s ease-in-out infinite}',
    '@keyframes wm2-mag{0%,100%{transform:translate(-7px,2px) rotate(-7deg)}',
    '  50%{transform:translate(7px,-3px) rotate(7deg)}}',
    '.wm2-state-searching .wm2-arm-r{transform:translate(-14px,-8px) rotate(30deg)}',
    '.wm2-state-searching .wm2-mouth-smile{opacity:0}',
    '.wm2-state-searching .wm2-mouth-o{opacity:1}',
    '.wm2-state-searching .wm2-screen-glow{opacity:.9}',

    /* ---- talking: rhythmic mouth, head bob, sound arcs ---- */
    '.wm2-state-talking .wm2-head{animation:wm2-talk-bob .52s ease-in-out infinite}',
    '@keyframes wm2-talk-bob{0%,100%{transform:rotate(-1.6deg) translateY(0)}',
    '  50%{transform:rotate(1.6deg) translateY(-2px)}}',
    '.wm2-state-talking .wm2-mouth-smile{opacity:0}',
    '.wm2-state-talking .wm2-mouth-talk{opacity:1;',
    '  animation:wm2-talk var(--wm2-talk) ease-in-out infinite alternate}',
    '.wm2-mouth-talk{transform-box:fill-box;transform-origin:center}',
    '@keyframes wm2-talk{from{transform:scale(.75,.25)}to{transform:scale(1,1.15)}}',
    '.wm2-state-talking .wm2-sound{opacity:1;transform:scale(1)}',
    '.wm2-sound path{animation:wm2-sound .8s ease-out infinite}',
    '.wm2-sound path:nth-child(2){animation-delay:.18s}',
    '.wm2-sound path:nth-child(3){animation-delay:.36s}',
    '@keyframes wm2-sound{0%{opacity:0}35%{opacity:1}100%{opacity:0}}',
    '.wm2-state-talking .wm2-cheek{opacity:.95}',

    /* ---- listening: cups glow & pulse, attentive lean ---- */
    '.wm2-state-listening .wm2-head{transform:rotate(-4deg) translate(-2px,1px)}',
    '.wm2-state-listening .wm2-brow{transform:translateY(-2.5px)}',
    '.wm2-state-listening .wm2-cup{animation:wm2-cup-pulse 1.1s ease-in-out infinite}',
    '@keyframes wm2-cup-pulse{0%,100%{transform:scale(1)}',
    '  50%{transform:scale(1.09)}}',
    '.wm2-cup-ring{opacity:0;transform-box:fill-box;transform-origin:center}',
    '.wm2-state-listening .wm2-cup-ring{animation:wm2-ring 1.4s ease-out infinite}',
    '.wm2-state-listening .wm2-cup-ring-r{animation-delay:.7s}',
    '@keyframes wm2-ring{0%{opacity:.75;transform:scale(.75)}',
    '  100%{opacity:0;transform:scale(1.45)}}',
    '.wm2-state-listening .wm2-mouth-smile{opacity:0}',
    '.wm2-state-listening .wm2-mouth-o{opacity:1}',

    /* ---- celebrating: jump, arms up, happy eyes, confetti burst ---- */
    '.wm2-state-celebrating .wm2-creature{animation:wm2-celebrate .72s ease-in-out infinite}',
    '@keyframes wm2-celebrate{0%,100%{transform:translateY(2px) scale(1.06,.92)}',
    '  45%{transform:translateY(-17px) scale(.95,1.06)}',
    '  70%{transform:translateY(-13px) rotate(2deg) scale(.98,1.03)}}',
    '.wm2-state-celebrating .wm2-shadow{animation:wm2-shadow-jump .72s ease-in-out infinite}',
    '@keyframes wm2-shadow-jump{0%,100%{transform:scaleX(1.05);opacity:.36}',
    '  45%{transform:scaleX(.72);opacity:.18}}',
    '.wm2-state-celebrating .wm2-arm-l{transform:translate(-8px,-34px) rotate(38deg)}',
    '.wm2-state-celebrating .wm2-arm-r{transform:translate(8px,-34px) rotate(-38deg)}',
    '.wm2-state-celebrating .wm2-eye-ball,.wm2-state-done .wm2-eye-ball,',
    '.wm2-state-sleeping .wm2-eye-ball{opacity:0}',
    '.wm2-state-celebrating .wm2-eye-happy,.wm2-state-done .wm2-eye-happy,',
    '.wm2-state-sleeping .wm2-eye-happy{opacity:1}',
    '.wm2-state-celebrating .wm2-mouth-smile,.wm2-state-done .wm2-mouth-smile{opacity:0}',
    '.wm2-state-celebrating .wm2-mouth-happy,.wm2-state-done .wm2-mouth-happy{opacity:1}',
    '.wm2-state-celebrating .wm2-cheek{opacity:1}',
    '.wm2-confetti{opacity:0}',
    '.wm2-state-celebrating .wm2-confetti{opacity:1}',
    '.wm2-confetti rect,.wm2-confetti circle{transform-box:fill-box;',
    '  transform-origin:center}',
    '.wm2-state-celebrating .wm2-confetti rect,',
    '.wm2-state-celebrating .wm2-confetti circle{',
    '  animation:wm2-burst 1.15s ease-out infinite}',
    '@keyframes wm2-burst{0%{transform:translate(0,0) rotate(0) scale(1);opacity:1}',
    '  70%{opacity:1}100%{transform:translate(var(--dx),var(--dy))',
    '  rotate(var(--rot)) scale(.6);opacity:0}}',

    /* ---- done: check badge, sparkles, one paw up ---- */
    '.wm2-state-done .wm2-creature{animation:wm2-done-bob 1.6s ease-in-out infinite}',
    '@keyframes wm2-done-bob{0%,100%{transform:translateY(0) scale(1,1)}',
    '  40%{transform:translateY(-7px) scale(.97,1.04)}}',
    '.wm2-state-done .wm2-arm-r{transform:translate(6px,-30px) rotate(-30deg)}',
    '.wm2-state-done .wm2-check{opacity:1;transform:scale(1);',
    '  animation:wm2-check-pop .5s cubic-bezier(.34,1.56,.64,1)}',
    '@keyframes wm2-check-pop{0%{transform:scale(.3) rotate(-24deg)}',
    '  100%{transform:scale(1) rotate(0)}}',
    '.wm2-state-done .wm2-sparkles,.wm2-state-celebrating .wm2-sparkles{opacity:1}',
    '.wm2-sparkles{opacity:0;transition:opacity .3s}',
    '.wm2-sparkles path{transform-box:fill-box;transform-origin:center;',
    '  animation:wm2-twinkle 1.3s ease-in-out infinite}',
    '.wm2-sparkles path:nth-child(2){animation-delay:.35s}',
    '.wm2-sparkles path:nth-child(3){animation-delay:.7s}',
    '.wm2-sparkles path:nth-child(4){animation-delay:1s}',
    '@keyframes wm2-twinkle{0%,100%{transform:scale(.45) rotate(0);opacity:.35}',
    '  50%{transform:scale(1.15) rotate(35deg);opacity:1}}',

    /* ---- error: droop, X eyes, worried brows, red shake ---- */
    '.wm2-state-error .wm2-stage{animation:wm2-shake .45s ease-in-out 2}',
    '@keyframes wm2-shake{0%,100%{transform:translateX(0)}',
    '  25%{transform:translateX(-4px)}75%{transform:translateX(4px)}}',
    '.wm2-state-error .wm2-creature{animation:wm2-droop 2.4s ease-in-out infinite}',
    '@keyframes wm2-droop{0%,100%{transform:translateY(6px) scale(1.02,.96)}',
    '  50%{transform:translateY(8px) scale(1.03,.95)}}',
    '.wm2-state-error .wm2-head{transform:rotate(-5deg) translateY(4px)}',
    '.wm2-state-error .wm2-eye-ball{opacity:0}',
    '.wm2-state-error .wm2-eye-x{opacity:1}',
    '.wm2-state-error .wm2-brow{opacity:0}',
    '.wm2-state-error .wm2-brow-worried{opacity:1}',
    '.wm2-state-error .wm2-mouth-smile{opacity:0}',
    '.wm2-state-error .wm2-mouth-worry{opacity:1}',
    '.wm2-state-error .wm2-cheek{opacity:.35}',
    '.wm2-state-error .wm2-arm-l{transform:translate(4px,10px) rotate(-14deg)}',
    '.wm2-state-error .wm2-arm-r{transform:translate(-4px,10px) rotate(14deg)}',
    '.wm2-state-error .wm2-error-badge{opacity:1;transform:scale(1)}',
    '.wm2-state-error .wm2-body-tint{opacity:.16}',

    /* ---- sleeping: slow breath, closed eyes, floating Zzz ---- */
    '.wm2-state-sleeping .wm2-creature{animation:wm2-sleep 4.2s ease-in-out infinite}',
    '@keyframes wm2-sleep{0%,100%{transform:translateY(3px) scale(1.01,.985)}',
    '  50%{transform:translateY(1px) scale(1.025,.975)}}',
    '.wm2-state-sleeping .wm2-head{transform:rotate(6deg) translateY(3px)}',
    '.wm2-state-sleeping .wm2-mouth-smile{opacity:0}',
    '.wm2-state-sleeping .wm2-mouth-sleep{opacity:1}',
    '.wm2-state-sleeping .wm2-cheek{opacity:.5}',
    '.wm2-state-sleeping .wm2-zzz{opacity:1;transform:scale(1)}',
    '.wm2-zzz text{animation:wm2-zzz 2.6s ease-in-out infinite}',
    '.wm2-zzz text:nth-child(2){animation-delay:.55s}',
    '.wm2-zzz text:nth-child(3){animation-delay:1.1s}',
    '@keyframes wm2-zzz{0%{transform:translateY(4px);opacity:0}',
    '  35%{opacity:1}100%{transform:translateY(-9px);opacity:0}}',
    '.wm2-state-sleeping .wm2-screen-glow{opacity:.18}',

    /* ---- one-shot gestures ---- */
    '.wm2-gesture-wave .wm2-arm-r{animation:wm2-wave .42s ease-in-out 3}',
    '@keyframes wm2-wave{0%,100%{transform:translate(8px,-36px) rotate(-24deg)}',
    '  50%{transform:translate(10px,-38px) rotate(-58deg)}}',
    '.wm2-gesture-wave .wm2-head{transform:rotate(4deg)}',
    '.wm2-gesture-nod .wm2-head{animation:wm2-nod .38s ease-in-out 2}',
    '@keyframes wm2-nod{0%,100%{transform:translateY(0) rotate(0)}',
    '  50%{transform:translateY(5px) rotate(2deg)}}',

    /* ---- reduced motion: still, readable, state still legible ---- */
    '@media (prefers-reduced-motion: reduce){',
    '  .wm2 *,.wm2 *::before,.wm2 *::after{animation:none!important;',
    '    transition:none!important}',
    '  .wm2-stage{transform:none!important}',
    '  .wm2-state-celebrating .wm2-confetti{opacity:.85}',
    '  .wm2-state-sleeping .wm2-zzz text{opacity:1}}'
  ].join('\n');

  function ensureStyle() {
    if (styleInjected) return;
    styleInjected = true;
    var s = document.createElement('style');
    s.id = 'wm2-style';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  /* ------------------------------------------------------------------ SVG */
  function fluffCircles() {
    // Scalloped silhouette behind the body ellipse = fluffy outline.
    var out = '', i, a, cx, cy, r;
    for (i = 0; i < 16; i++) {
      a = (i / 16) * Math.PI * 2;
      cx = 120 + Math.cos(a) * 70;
      cy = 122 + Math.sin(a) * 64;
      r = 15 + ((i * 7) % 5); // deterministic slight variation
      out += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) +
        '" r="' + r + '" fill="#f6dfba"/>';
    }
    return out;
  }

  function confetti() {
    var cols = ['#22d3ee', '#8b5cf6', '#f472b6', '#facc15', '#34d399'];
    var out = '', i, a, d, dx, dy;
    for (i = 0; i < 14; i++) {
      a = (i / 14) * Math.PI * 2;
      d = 52 + ((i * 13) % 26);
      dx = (Math.cos(a) * d).toFixed(0);
      dy = (Math.sin(a) * d - 18).toFixed(0);
      var style = 'style="--dx:' + dx + 'px;--dy:' + dy + 'px;--rot:' +
        ((i * 47) % 260 - 130) + 'deg;animation-delay:' + (i % 5) * 0.09 + 's"';
      if (i % 3 === 2) {
        out += '<circle cx="120" cy="104" r="3.4" fill="' + cols[i % 5] +
          '" ' + style + '/>';
      } else {
        out += '<rect x="117" y="101" width="6" height="3.6" rx="1.2" fill="' +
          cols[i % 5] + '" ' + style + '/>';
      }
    }
    return out;
  }

  function codeLines() {
    var rows = [
      [10, 26, '#22d3ee'], [16, 15, '#a78bfa'], [16, 30, '#34d399'],
      [10, 18, '#f472b6'], [22, 22, '#facc15'], [16, 12, '#22d3ee'],
      [10, 30, '#a78bfa'], [16, 20, '#34d399'], [10, 14, '#f472b6']
    ];
    var out = '', i;
    for (i = 0; i < rows.length; i++) {
      out += '<rect x="' + (88 + rows[i][0]) + '" y="' + (166 + i * 7) +
        '" width="' + rows[i][1] + '" height="3.2" rx="1.6" fill="' +
        rows[i][2] + '" opacity=".9"/>';
    }
    return out;
  }

  function eye(cx) {
    // Glossy ball + happy-closed arc + error X, toggled by state classes.
    return '<g class="wm2-eye">' +
      '<g class="wm2-eye-ball">' +
        '<ellipse cx="' + cx + '" cy="112" rx="11.5" ry="14.5" fill="#2b2118"/>' +
        '<ellipse cx="' + cx + '" cy="117" rx="8.5" ry="9" fill="#4a3220" opacity=".55"/>' +
        '<circle cx="' + (cx - 3.6) + '" cy="105.5" r="4.2" fill="#fff"/>' +
        '<circle cx="' + (cx + 3.8) + '" cy="118" r="2.1" fill="#fff" opacity=".9"/>' +
        '<circle cx="' + (cx + 5.5) + '" cy="108" r="1.3" fill="#a5f3fc"/>' +
      '</g>' +
      '<path class="wm2-eye-happy" d="M' + (cx - 10) + ' 114 Q' + cx +
        ' 103 ' + (cx + 10) + ' 114" fill="none" stroke="#2b2118" ' +
        'stroke-width="4" stroke-linecap="round"/>' +
      '<g class="wm2-eye-x" stroke="#b91c1c" stroke-width="4.4" ' +
        'stroke-linecap="round">' +
        '<path d="M' + (cx - 7) + ' 105 L' + (cx + 7) + ' 119"/>' +
        '<path d="M' + (cx + 7) + ' 105 L' + (cx - 7) + ' 119"/></g>' +
      '</g>';
  }

  function sparkle(x, y, s, fill) {
    return '<path transform="translate(' + x + ' ' + y + ') scale(' + s + ')" ' +
      'd="M0 -9 L2.2 -2.2 L9 0 L2.2 2.2 L0 9 L-2.2 2.2 L-9 0 L-2.2 -2.2 Z" ' +
      'fill="' + fill + '"/>';
  }

  function buildSVG(uid) {
    var g = function (n) { return 'wm2-' + n + '-' + uid; };
    return '' +
    '<svg viewBox="0 0 240 240" aria-hidden="true" focusable="false">' +
    '<defs>' +
      // Body: warm cream, light from top-left => soft 3D volume.
      '<radialGradient id="' + g('body') + '" cx="38%" cy="30%" r="78%">' +
        '<stop offset="0%" stop-color="#fffaf0"/>' +
        '<stop offset="45%" stop-color="#fdeed3"/>' +
        '<stop offset="82%" stop-color="#f6dcb4"/>' +
        '<stop offset="100%" stop-color="#ecc894"/>' +
      '</radialGradient>' +
      '<radialGradient id="' + g('belly') + '" cx="50%" cy="35%" r="70%">' +
        '<stop offset="0%" stop-color="#ffffff"/>' +
        '<stop offset="100%" stop-color="#fbeed6"/>' +
      '</radialGradient>' +
      '<radialGradient id="' + g('cheek') + '" cx="50%" cy="50%" r="50%">' +
        '<stop offset="0%" stop-color="#fb7185" stop-opacity=".85"/>' +
        '<stop offset="100%" stop-color="#fb7185" stop-opacity="0"/>' +
      '</radialGradient>' +
      '<radialGradient id="' + g('shadow') + '" cx="50%" cy="50%" r="50%">' +
        '<stop offset="0%" stop-color="#1e1b4b" stop-opacity=".55"/>' +
        '<stop offset="100%" stop-color="#1e1b4b" stop-opacity="0"/>' +
      '</radialGradient>' +
      // Headphones / accents follow the outfit via CSS variables.
      '<linearGradient id="' + g('accent') + '" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" class="wm2-stop-a1"/>' +
        '<stop offset="100%" class="wm2-stop-a2"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + g('screen') + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="#1e293b"/>' +
        '<stop offset="100%" stop-color="#0b1226"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + g('lap') + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="#e2e8f0"/>' +
        '<stop offset="100%" stop-color="#94a3b8"/>' +
      '</linearGradient>' +
      '<clipPath id="' + g('clip') + '">' +
        '<rect x="86" y="163" width="68" height="40" rx="5"/></clipPath>' +
    '</defs>' +

    // Ground shadow (stays put while the creature floats / jumps).
    '<ellipse class="wm2-shadow" cx="120" cy="222" rx="66" ry="11" ' +
      'fill="url(#' + g('shadow') + ')"/>' +

    // Confetti bursts from behind the creature.
    '<g class="wm2-confetti">' + confetti() + '</g>' +

    '<g class="wm2-creature">' +

      // Feet with pink pads, tucked either side of the laptop.
      '<g>' +
        '<ellipse cx="66" cy="208" rx="19" ry="11" fill="#f3d7ab"/>' +
        '<ellipse cx="174" cy="208" rx="19" ry="11" fill="#f3d7ab"/>' +
        '<ellipse cx="63" cy="210" rx="7" ry="4.4" fill="#f9a8b8"/>' +
        '<ellipse cx="177" cy="210" rx="7" ry="4.4" fill="#f9a8b8"/>' +
      '</g>' +

      // Fluffy body.
      fluffCircles() +
      '<ellipse cx="120" cy="122" rx="74" ry="68" fill="url(#' + g('body') + ')"/>' +
      '<ellipse class="wm2-body-tint" cx="120" cy="122" rx="74" ry="68" ' +
        'fill="#ef4444" opacity="0" style="transition:opacity .3s"/>' +
      // Belly + top-left specular highlight + cyan rim light (3D feel).
      '<ellipse cx="120" cy="156" rx="42" ry="34" fill="url(#' + g('belly') + ')" opacity=".85"/>' +
      '<ellipse cx="88" cy="80" rx="34" ry="20" fill="#ffffff" opacity=".5" ' +
        'transform="rotate(-24 88 80)"/>' +
      '<path d="M186 92 Q198 126 184 160" fill="none" stroke="var(--wm2-a1)" ' +
        'stroke-width="4" stroke-linecap="round" opacity=".35"/>' +

      // Arms / paws (behind laptop, in front of body).
      '<g class="wm2-arm wm2-arm-l">' +
        '<ellipse cx="50" cy="150" rx="14" ry="23" fill="#f8e3bf" ' +
          'transform="rotate(18 50 150)"/>' +
        '<circle cx="43" cy="170" r="10.5" fill="#fdf0d8"/>' +
        '<circle cx="40" cy="173" r="4.6" fill="#f9a8b8"/>' +
      '</g>' +
      '<g class="wm2-arm wm2-arm-r">' +
        '<ellipse cx="190" cy="150" rx="14" ry="23" fill="#f8e3bf" ' +
          'transform="rotate(-18 190 150)"/>' +
        '<circle cx="197" cy="170" r="10.5" fill="#fdf0d8"/>' +
        '<circle cx="200" cy="173" r="4.6" fill="#f9a8b8"/>' +
      '</g>' +

      // Head group: face + headphones tilt together.
      '<g class="wm2-head">' +
        // Hair tuft.
        '<path d="M104 58 Q108 40 120 50 Q126 36 134 50 Q144 42 140 60 ' +
          'Q122 50 104 58Z" fill="#f6dfba"/>' +
        // Brows.
        '<path class="wm2-brow wm2-brow-l" d="M82 92 Q93 86 104 91" fill="none" ' +
          'stroke="#8a6a45" stroke-width="3.6" stroke-linecap="round"/>' +
        '<path class="wm2-brow wm2-brow-r" d="M136 91 Q147 86 158 92" fill="none" ' +
          'stroke="#8a6a45" stroke-width="3.6" stroke-linecap="round"/>' +
        '<path class="wm2-brow-worried" d="M82 88 L104 96 M158 88 L136 96" ' +
          'fill="none" stroke="#8a6a45" stroke-width="3.6" stroke-linecap="round"/>' +
        // Cheeks.
        '<ellipse class="wm2-cheek" cx="76" cy="133" rx="15" ry="9.5" ' +
          'fill="url(#' + g('cheek') + ')"/>' +
        '<ellipse class="wm2-cheek" cx="164" cy="133" rx="15" ry="9.5" ' +
          'fill="url(#' + g('cheek') + ')"/>' +
        // Eyes (pupils group shifts for look-around / scan / thinking).
        '<g class="wm2-pupils">' + eye(93) + eye(147) + '</g>' +
        // Nose + mouths.
        '<ellipse cx="120" cy="126" rx="4.4" ry="3.2" fill="#f49bab"/>' +
        '<path class="wm2-mouth wm2-mouth-smile" d="M110 134 Q120 142 130 134" ' +
          'fill="none" stroke="#7c4a2d" stroke-width="3.6" stroke-linecap="round"/>' +
        '<ellipse class="wm2-mouth wm2-mouth-talk" cx="120" cy="137" rx="8" ry="9" fill="#7c2d3e"/>' +
        '<ellipse class="wm2-mouth wm2-mouth-talk" cx="120" cy="141" rx="5" ry="3.6" fill="#fb7185"/>' +
        '<circle class="wm2-mouth wm2-mouth-o" cx="126" cy="137" r="4.6" ' +
          'fill="none" stroke="#7c4a2d" stroke-width="3.2"/>' +
        '<path class="wm2-mouth wm2-mouth-focus" d="M113 138 L127 138" ' +
          'stroke="#7c4a2d" stroke-width="3.4" stroke-linecap="round"/>' +
        '<path class="wm2-mouth wm2-mouth-happy" d="M106 132 Q120 150 134 132 ' +
          'Q120 139 106 132Z" fill="#7c2d3e"/>' +
        '<path class="wm2-mouth wm2-mouth-worry" d="M108 140 Q114 134 120 140 ' +
          'Q126 146 132 140" fill="none" stroke="#7c4a2d" stroke-width="3.4" ' +
          'stroke-linecap="round"/>' +
        '<ellipse class="wm2-mouth wm2-mouth-sleep" cx="120" cy="137" rx="4" ry="5" fill="#a06a4a"/>' +

        // Headphones: band, glowing rings, cups, W mark.
        '<path d="M52 116 Q54 44 120 42 Q186 44 188 116" fill="none" ' +
          'stroke="url(#' + g('accent') + ')" stroke-width="13" stroke-linecap="round"/>' +
        '<path d="M60 92 Q70 52 116 48" fill="none" stroke="#ffffff" ' +
          'stroke-width="3.4" stroke-linecap="round" opacity=".55"/>' +
        '<circle class="wm2-cup-ring" cx="48" cy="118" r="24" fill="none" ' +
          'stroke="var(--wm2-a1)" stroke-width="3"/>' +
        '<circle class="wm2-cup-ring wm2-cup-ring-r" cx="192" cy="118" r="24" ' +
          'fill="none" stroke="var(--wm2-a2)" stroke-width="3"/>' +
        '<g class="wm2-cup wm2-cup-l">' +
          '<rect x="32" y="96" width="32" height="46" rx="15" ' +
            'fill="url(#' + g('accent') + ')"/>' +
          '<rect x="40" y="104" width="16" height="30" rx="8" fill="#1e1b4b" opacity=".35"/>' +
          '<ellipse cx="42" cy="106" rx="5" ry="9" fill="#ffffff" opacity=".5" ' +
            'transform="rotate(-14 42 106)"/>' +
        '</g>' +
        '<g class="wm2-cup wm2-cup-r">' +
          '<rect x="176" y="96" width="32" height="46" rx="15" ' +
            'fill="url(#' + g('accent') + ')"/>' +
          '<rect x="184" y="104" width="16" height="30" rx="8" fill="#1e1b4b" opacity=".35"/>' +
          '<text x="192" y="127" text-anchor="middle" font-size="17" ' +
            'font-weight="800" fill="#ffffff" font-family="system-ui,sans-serif">W</text>' +
          '<ellipse cx="186" cy="106" rx="5" ry="9" fill="#ffffff" opacity=".5" ' +
            'transform="rotate(-14 186 106)"/>' +
        '</g>' +
        // Mic boom (baby-robot headset energy).
        '<path d="M190 140 Q184 156 164 158" fill="none" ' +
          'stroke="url(#' + g('accent') + ')" stroke-width="4.4" stroke-linecap="round"/>' +
        '<circle cx="161" cy="158" r="5" fill="var(--wm2-a2)"/>' +
      '</g>' +

      // Tiny laptop with glowing screen.
      '<g class="wm2-laptop">' +
        '<rect x="80" y="157" width="80" height="50" rx="8" fill="url(#' + g('lap') + ')"/>' +
        '<rect x="86" y="163" width="68" height="40" rx="5" fill="url(#' + g('screen') + ')"/>' +
        '<rect class="wm2-screen-glow" x="86" y="163" width="68" height="40" rx="5" ' +
          'fill="var(--wm2-a1)" opacity=".55"/>' +
        '<g clip-path="url(#' + g('clip') + ')">' +
          '<g class="wm2-codelines">' + codeLines() + '</g>' +
          '<path d="M86 163 L112 163 L94 203 L86 203Z" fill="#ffffff" opacity=".13"/>' +
        '</g>' +
        '<text class="wm2-screen-w" x="120" y="192" text-anchor="middle" ' +
          'font-size="21" font-weight="800" fill="#ffffff" ' +
          'font-family="system-ui,sans-serif">W</text>' +
        '<path d="M72 207 L168 207 L176 217 Q177 221 172 221 L68 221 ' +
          'Q63 221 64 217Z" fill="url(#' + g('lap') + ')"/>' +
        '<rect x="106" y="210" width="28" height="4" rx="2" fill="#64748b" opacity=".7"/>' +
      '</g>' +

      // ---- state props ----
      '<g class="wm2-prop wm2-thought" fill="#ffffff" stroke="#e7d3ae" stroke-width="1.6">' +
        '<circle cx="176" cy="66" r="5"/><circle cx="190" cy="52" r="7.5"/>' +
        '<circle cx="206" cy="36" r="10.5"/></g>' +
      '<g class="wm2-prop wm2-magnifier">' +
        '<circle cx="196" cy="150" r="19" fill="#bae6fd" fill-opacity=".38" ' +
          'stroke="url(#' + g('accent') + ')" stroke-width="6"/>' +
        '<path d="M210 164 L226 182" stroke="var(--wm2-a2)" stroke-width="8" ' +
          'stroke-linecap="round"/>' +
        '<path d="M186 140 Q192 134 200 136" fill="none" stroke="#ffffff" ' +
          'stroke-width="3.4" stroke-linecap="round" opacity=".8"/></g>' +
      '<g class="wm2-prop wm2-sound" fill="none" stroke="var(--wm2-a1)" ' +
        'stroke-width="4" stroke-linecap="round">' +
        '<path d="M168 124 Q176 134 168 144"/>' +
        '<path d="M179 116 Q192 134 179 152"/>' +
        '<path d="M190 108 Q208 134 190 160"/></g>' +
      '<g class="wm2-prop wm2-zzz" font-family="system-ui,sans-serif" ' +
        'font-weight="800" fill="var(--wm2-a2)">' +
        '<text x="172" y="84" font-size="17">z</text>' +
        '<text x="188" y="64" font-size="22">Z</text>' +
        '<text x="206" y="42" font-size="28">Z</text></g>' +
      '<g class="wm2-prop wm2-check">' +
        '<circle cx="196" cy="66" r="17" fill="#22c55e"/>' +
        '<circle cx="196" cy="66" r="17" fill="none" stroke="#bbf7d0" stroke-width="3"/>' +
        '<path d="M187 66 L193.5 73 L206 58" fill="none" stroke="#ffffff" ' +
          'stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></g>' +
      '<g class="wm2-prop wm2-error-badge">' +
        '<circle cx="198" cy="62" r="16" fill="#ef4444"/>' +
        '<text x="198" y="70" text-anchor="middle" font-size="21" ' +
          'font-weight="800" fill="#ffffff" font-family="system-ui,sans-serif">!</text></g>' +
      '<g class="wm2-sparkles">' +
        sparkle(40, 58, 1, '#facc15') + sparkle(204, 92, 0.8, '#22d3ee') +
        sparkle(56, 178, 0.7, '#f472b6') + sparkle(188, 196, 0.9, '#a78bfa') +
      '</g>' +

    '</g></svg>';
  }

  /* --------------------------------------------------------------- helpers */
  function normalize(state) {
    if (!state) return 'idle';
    var s = String(state).toLowerCase().trim();
    if (STATES.indexOf(s) !== -1) return s;
    return ALIASES[s] || 'idle';
  }

  function applyToInstance(inst) {
    var root = inst.root;
    STATES.forEach(function (s) { root.classList.remove('wm2-state-' + s); });
    root.classList.add('wm2-state-' + currentState);
    OUTFITS.forEach(function (o) { root.classList.remove('wm2-outfit-' + o); });
    root.classList.add('wm2-outfit-' + currentOutfit);
    root.querySelector('.wm2-stage')
      .setAttribute('aria-label', STATUS_TEXT[currentState]);
    var sr = root.querySelector('.wm2-sr');
    if (sr) sr.textContent = STATUS_TEXT[currentState];
  }

  function applyAll() { instances.forEach(applyToInstance); }

  function clearTimer(t) { if (t) { clearTimeout(t); } return null; }

  /* ------------------------------------------------------------ core state */
  function setState(state) {
    var raw = String(state || '').toLowerCase().trim();
    stateToken++;
    transientTimer = clearTimer(transientTimer);

    if (raw === 'wave') { // alias: celebrate briefly, then back
      var prior = currentState === 'celebrating' ? 'idle' : currentState;
      currentState = 'celebrating';
      applyAll();
      gesture('wave');
      var tok = stateToken;
      transientTimer = setTimeout(function () {
        if (tok === stateToken) { currentState = prior; applyAll(); }
      }, 1800);
      return currentState;
    }

    currentState = normalize(raw);
    applyAll();
    return currentState;
  }

  function getState() { return currentState; }

  function setOutfit(name) {
    var o = String(name || 'default').toLowerCase().trim();
    currentOutfit = OUTFITS.indexOf(o) !== -1 ? o : 'default';
    applyAll();
    return currentOutfit;
  }

  /* --------------------------------------------------------------- gestures */
  function gesture(name) {
    var gname = String(name || '').toLowerCase().trim();
    if (['wave', 'celebrate', 'nod'].indexOf(gname) === -1) return false;
    gestureTimer = clearTimer(gestureTimer);
    instances.forEach(function (inst) {
      inst.root.classList.remove('wm2-gesture-wave', 'wm2-gesture-nod');
    });

    if (gname === 'celebrate') {
      var prior = currentState;
      var tok = ++stateToken;
      transientTimer = clearTimer(transientTimer);
      currentState = 'celebrating';
      applyAll();
      gestureTimer = setTimeout(function () {
        if (tok === stateToken) { currentState = prior; applyAll(); }
      }, reducedMotion ? 900 : 1900);
      return true;
    }

    var cls = 'wm2-gesture-' + gname;
    // Restart the CSS animation even if the same gesture repeats.
    instances.forEach(function (inst) { void inst.root.offsetWidth; });
    instances.forEach(function (inst) { inst.root.classList.add(cls); });
    gestureTimer = setTimeout(function () {
      instances.forEach(function (inst) { inst.root.classList.remove(cls); });
    }, gname === 'wave' ? 1350 : 850);
    return true;
  }

  /* ------------------------------------------------- blink + idle micro-life */
  function scheduleBlink() {
    blinkTimer = clearTimer(blinkTimer);
    blinkTimer = setTimeout(function () {
      if (!document.hidden && instances.size &&
          currentState !== 'sleeping' && currentState !== 'celebrating' &&
          currentState !== 'done' && currentState !== 'error') {
        instances.forEach(function (i) { i.root.classList.add('wm2-blinking'); });
        setTimeout(function () {
          instances.forEach(function (i) { i.root.classList.remove('wm2-blinking'); });
        }, 150);
      }
      scheduleBlink();
    }, 2300 + Math.random() * 2600);
  }

  function scheduleMicro() {
    microTimer = clearTimer(microTimer);
    if (reducedMotion) return;
    microTimer = setTimeout(function () {
      if (!document.hidden && instances.size && currentState === 'idle') {
        var moves = ['wm2-look-left', 'wm2-look-right', 'wm2-look-up',
          'wm2-ear-twitch', 'wm2-hop'];
        var cls = moves[Math.floor(Math.random() * moves.length)];
        instances.forEach(function (i) { i.root.classList.add(cls); });
        setTimeout(function () {
          instances.forEach(function (i) { i.root.classList.remove(cls); });
        }, cls === 'wm2-hop' ? 600 : 950);
      }
      scheduleMicro();
    }, 3400 + Math.random() * 3600);
  }

  /* Pause heavy animation while hidden (battery + low-end CPU). */
  document.addEventListener('visibilitychange', function () {
    instances.forEach(function (i) {
      i.root.classList.toggle('wm2-paused', !!document.hidden);
    });
  });

  /* ------------------------------------------------------------------ mount */
  function mount(el, opts) {
    if (!el || !el.appendChild) return null;
    opts = opts || {};
    ensureStyle();

    // Re-mounting into the same element returns the existing instance.
    var existing = null;
    instances.forEach(function (i) { if (i.host === el) existing = i; });
    if (existing) return existing;

    var uid = ++uidCounter;
    var root = document.createElement('div');
    root.className = 'wm2';
    if (opts.size) {
      var px = typeof opts.size === 'number' ? opts.size + 'px' : String(opts.size);
      root.style.width = px;
      root.style.height = px;
    } else {
      root.style.width = '100%';
      root.style.aspectRatio = '1 / 1';
    }
    if (opts.outfit) setOutfit(opts.outfit);

    var stage = document.createElement('div');
    stage.className = 'wm2-stage';
    stage.setAttribute('role', 'img');
    stage.setAttribute('aria-label', STATUS_TEXT[currentState]);
    stage.innerHTML = buildSVG(uid);

    var sr = document.createElement('span');
    sr.className = 'wm2-sr';
    sr.setAttribute('aria-live', 'polite');
    sr.textContent = STATUS_TEXT[currentState];

    root.appendChild(stage);
    root.appendChild(sr);
    el.appendChild(root);

    var inst = {
      host: el,
      root: root,
      el: root,
      setState: setState,
      getState: getState,
      gesture: gesture,
      setOutfit: setOutfit,
      destroy: function () { destroy(inst); }
    };
    instances.add(inst);
    applyToInstance(inst);
    if (document.hidden) root.classList.add('wm2-paused');

    /* Small-size detail culling (topbar vs hero). */
    if (window.ResizeObserver) {
      inst._ro = new ResizeObserver(function (entries) {
        var w = entries[0].contentRect.width;
        root.classList.toggle('wm2-small', w > 0 && w < 60);
      });
      inst._ro.observe(root);
    } else if (opts.size && typeof opts.size === 'number' && opts.size < 60) {
      root.classList.add('wm2-small');
    }

    /* Subtle 3D tilt following the pointer (fine pointers only). */
    var finePointer = false;
    try {
      finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    } catch (e) { /* noop */ }
    if (finePointer && !reducedMotion && opts.tilt !== false) {
      var raf = 0;
      inst._onMove = function (ev) {
        if (raf) return;
        raf = requestAnimationFrame(function () {
          raf = 0;
          var r = root.getBoundingClientRect();
          if (!r.width) return;
          var dx = (ev.clientX - r.left) / r.width - 0.5;
          var dy = (ev.clientY - r.top) / r.height - 0.5;
          stage.style.setProperty('--wm2-ry', (dx * 16).toFixed(2) + 'deg');
          stage.style.setProperty('--wm2-rx', (-dy * 12).toFixed(2) + 'deg');
        });
      };
      inst._onLeave = function () {
        stage.style.setProperty('--wm2-ry', '0deg');
        stage.style.setProperty('--wm2-rx', '0deg');
      };
      root.addEventListener('pointermove', inst._onMove);
      root.addEventListener('pointerleave', inst._onLeave);
      inst._cancelRaf = function () { if (raf) cancelAnimationFrame(raf); };
    }

    /* Optional device tilt — opt-in only (opts.deviceTilt === true),
       since it costs battery and iOS needs a permission prompt. */
    if (opts.deviceTilt === true && !reducedMotion &&
        window.DeviceOrientationEvent &&
        typeof window.DeviceOrientationEvent.requestPermission !== 'function') {
      inst._onOrient = function (ev) {
        if (ev.gamma == null || ev.beta == null) return;
        var ry = Math.max(-9, Math.min(9, ev.gamma * 0.35));
        var rx = Math.max(-7, Math.min(7, (ev.beta - 45) * -0.22));
        stage.style.setProperty('--wm2-ry', ry.toFixed(2) + 'deg');
        stage.style.setProperty('--wm2-rx', rx.toFixed(2) + 'deg');
      };
      window.addEventListener('deviceorientation', inst._onOrient, { passive: true });
    }

    if (!blinkTimer) scheduleBlink();
    if (!microTimer) scheduleMicro();
    return inst;
  }

  function destroy(inst) {
    if (!instances.has(inst)) return;
    instances.delete(inst);
    if (inst._ro) inst._ro.disconnect();
    if (inst._onMove) inst.root.removeEventListener('pointermove', inst._onMove);
    if (inst._onLeave) inst.root.removeEventListener('pointerleave', inst._onLeave);
    if (inst._onOrient) window.removeEventListener('deviceorientation', inst._onOrient);
    if (inst._cancelRaf) inst._cancelRaf();
    if (inst.root.parentNode) inst.root.parentNode.removeChild(inst.root);
    if (!instances.size) {
      blinkTimer = clearTimer(blinkTimer);
      microTimer = clearTimer(microTimer);
      gestureTimer = clearTimer(gestureTimer);
      transientTimer = clearTimer(transientTimer);
    }
  }

  /* ------------------------------------------------------- compatibility shim */
  function doneBriefly() {
    setState('done');
    var tok = stateToken;
    transientTimer = setTimeout(function () {
      if (tok === stateToken) { currentState = 'idle'; applyAll(); }
    }, 2300);
  }

  function fromToolEvent(evt) {
    if (!evt) return currentState;
    if (typeof evt === 'string') evt = { tool: evt };
    var tool = String(evt.tool || evt.name || '').toLowerCase();
    var status = String(evt.status || '').toLowerCase();

    if (/(error|fail|denied|timeout)/.test(status)) return setState('error');
    if (/(done|complete|success|finished|ok)/.test(status)) {
      doneBriefly();
      return currentState;
    }
    if (/(browser|search|web|fetch|browse|url|google)/.test(tool)) {
      return setState('searching');
    }
    if (/(code|terminal|shell|exec|file|edit|write|build|deploy|git)/.test(tool)) {
      return setState('typing');
    }
    if (/(voice|call|speak|tts|audio|talk)/.test(tool)) return setState('talking');
    if (/(listen|mic|stt|hear)/.test(tool)) return setState('listening');
    if (/(sleep|idle|wait)/.test(tool)) return setState('sleeping');
    return setState('thinking');
  }

  var lipSync = {
    speakText: function (text) {
      var str = String(text || '');
      if (!str.trim()) return;
      var prior = currentState === 'talking' ? 'idle' : currentState;
      setState('talking');
      var tok = stateToken;

      // Vary mouth speed a little so it doesn't look metronomic.
      if (lipInterval) clearInterval(lipInterval);
      if (!reducedMotion) {
        lipInterval = setInterval(function () {
          var speed = (0.16 + Math.random() * 0.16).toFixed(2) + 's';
          instances.forEach(function (i) {
            i.root.style.setProperty('--wm2-talk', speed);
          });
        }, 190);
      }

      // ~55ms per character, clamped so long replies don't lock the state.
      var ms = Math.max(650, Math.min(12000, str.length * 55));
      lipTimer = clearTimer(lipTimer);
      lipTimer = setTimeout(function () {
        if (lipInterval) { clearInterval(lipInterval); lipInterval = null; }
        instances.forEach(function (i) {
          i.root.style.setProperty('--wm2-talk', '.24s');
        });
        if (tok === stateToken && currentState === 'talking') {
          currentState = prior;
          applyAll();
        }
      }, ms);
    }
  };

  /* ----------------------------------------------------------------- export */
  window.WMascotUI = {
    mount: mount,
    setState: setState,
    getState: getState,
    gesture: gesture,
    setOutfit: setOutfit
  };
  window.WMascot = {
    setState: setState,
    fromToolEvent: fromToolEvent,
    gesture: gesture,
    lipSync: lipSync,
    setOutfit: setOutfit
  };
})();
