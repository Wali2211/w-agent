'use strict';
/**
 * W Agent — Film Studio (lib/film-studio.js)
 *
 * Bloodshot-style (anomalyco/bloodshot, MIT — see docs/VIDEO_RESEARCH.md)
 * code-first film profile for W Agent, without depending on the Blood
 * toolchain: a film is a deterministic, reviewable script; rendering is
 * routed to what W Agent already has (lib/media.js providers + ffmpeg),
 * and optionally to a local `bloodshot` binary when installed.
 *
 *   - scene script DSL (line-based, diff-friendly, agent-writable)
 *   - shot list + beat-grid audio markers (picture & sound on one clock)
 *   - render-plan routing: 3d -> bloodshot|media video_gen,
 *     2d/text/image -> media image_gen + ffmpeg, audio -> ffmpeg mix,
 *     assembly -> ffmpeg concat/xfade. Plans are data (argv arrays);
 *     execution is opt-in (dryRun default) via an injected executor or
 *     a media.js client — this module never shells out on its own.
 *   - OpenCode-style project layout export (AGENTS.md + scenes/ + plan)
 *     so OpenCode/Claude Code/W Agent can iterate scene-by-scene with
 *     single-frame previews before a full render.
 *
 * DSL example:
 *   film "Copper Relay" fps=30 width=1920 height=1080 bpm=120
 *   scene intro duration=2.5
 *     shot lamp kind=2d prompt="copper lamp fading on, dark room" duration=2.5
 *     text title "COPPER RELAY" at=0.5 duration=1.5
 *     beat at=0 cue=lamp-on
 *     beat at=1 cue=title-in
 *     audio theme src="audio/theme.wav" gain=-6
 *   scene outro duration=2
 *     shot cup kind=3d prompt="path-traced ceramic cup on table" duration=2
 *     camera move=dolly-in
 *
 * Zero dependencies. Node >= 18.
 */
const crypto = require('crypto');

class FilmError extends Error {
  constructor(message, { code = 'film_error', line = null } = {}) {
    super(line ? `line ${line}: ${message}` : message);
    this.name = 'FilmError'; this.code = code; this.line = line;
  }
}
const SHOT_KINDS = ['3d', '2d', 'image', 'video', 'text', 'live'];

/* --------------------------------------------------------------- DSL parse */
function parseAttrs(rest, lineNo) {
  const attrs = {}; let positional = [];
  const re = /([A-Za-z_][\w-]*)=("(?:[^"\\]|\\.)*"|\S+)|"((?:[^"\\]|\\.)*)"|(\S+)/g;
  let m;
  while ((m = re.exec(rest))) {
    if (m[1]) attrs[m[1]] = unquote(m[2]);
    else if (m[3] !== undefined) positional.push(unquote(`"${m[3]}"`));
    else positional.push(m[4]);
  }
  for (const k of Object.keys(attrs)) {
    if (/^-?\d+(\.\d+)?$/.test(attrs[k])) attrs[k] = Number(attrs[k]);
    else if (attrs[k] === 'true') attrs[k] = true;
    else if (attrs[k] === 'false') attrs[k] = false;
  }
  return { attrs, positional };
}
const unquote = (s) => s.startsWith('"') ? s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\') : s;

function parseSceneScript(text) {
  const film = { title: 'Untitled', fps: 30, width: 1920, height: 1080, bpm: 120, scenes: [] };
  let scene = null;
  const lines = String(text || '').split('\n');
  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) return;
    const [head, ...tail] = line.split(/\s+/);
    const rest = line.slice(head.length).trim();
    const { attrs, positional } = parseAttrs(rest, lineNo);
    const needScene = () => { if (!scene) throw new FilmError(`"${head}" outside a scene`, { code: 'parse', line: lineNo }); return scene; };
    switch (head) {
      case 'film':
        film.title = positional[0] || attrs.title || film.title;
        Object.assign(film, pick(attrs, ['fps', 'width', 'height', 'bpm']));
        break;
      case 'scene':
        scene = { id: positional[0] || `scene${film.scenes.length + 1}`,
          duration: num(attrs.duration, 2, lineNo, 'scene duration'),
          shots: [], texts: [], beats: [], audio: [], camera: null, transition: attrs.transition || 'cut' };
        film.scenes.push(scene);
        break;
      case 'shot': {
        const s = needScene();
        const kind = String(attrs.kind || '2d').toLowerCase();
        if (!SHOT_KINDS.includes(kind)) throw new FilmError(`unknown shot kind "${kind}" (${SHOT_KINDS.join('/')})`, { code: 'parse', line: lineNo });
        s.shots.push({ id: positional[0] || `${s.id}-shot${s.shots.length + 1}`, kind,
          prompt: attrs.prompt || positional[1] || '', src: attrs.src || null,
          duration: num(attrs.duration, s.duration, lineNo, 'shot duration'),
          seed: attrs.seed ?? null, params: attrs });
        break;
      }
      case 'text': {
        const s = needScene();
        s.texts.push({ id: positional[0] || `text${s.texts.length + 1}`,
          content: positional[1] || attrs.content || '', at: num(attrs.at, 0, lineNo, 'text at'),
          duration: num(attrs.duration, 1.5, lineNo, 'text duration'), style: attrs.style || 'kinetic' });
        break;
      }
      case 'beat': {
        const s = needScene();
        s.beats.push({ at: num(attrs.at ?? positional[0], 0, lineNo, 'beat at'),
          cue: attrs.cue || positional[1] || 'beat', action: attrs.action || null });
        break;
      }
      case 'audio': {
        const s = needScene();
        s.audio.push({ id: positional[0] || `audio${s.audio.length + 1}`, src: attrs.src || null,
          prompt: attrs.prompt || null, at: num(attrs.at, 0, lineNo, 'audio at'),
          gainDb: num(attrs.gain, 0, lineNo, 'audio gain', true) });
        break;
      }
      case 'camera': needScene().camera = { move: attrs.move || positional[0] || 'static', ...attrs }; break;
      default: throw new FilmError(`unknown directive "${head}"`, { code: 'parse', line: lineNo });
    }
  });
  if (!film.scenes.length) throw new FilmError('script has no scenes', { code: 'parse' });
  return validateFilm(film);
}
const pick = (o, ks) => Object.fromEntries(ks.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
function num(v, dflt, lineNo, what, signed=false) {
  if (v === undefined || v === null) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || (!signed && n < 0)) throw new FilmError(`${what} must be a non-negative number`, { code: 'parse', line: lineNo });
  return n;
}
function validateFilm(film) {
  if (!(film.fps > 0 && film.fps <= 240)) throw new FilmError('fps must be 1..240', { code: 'validate' });
  if (!(film.width > 0 && film.height > 0)) throw new FilmError('width/height must be positive', { code: 'validate' });
  if (!(film.bpm > 0 && film.bpm <= 400)) throw new FilmError('bpm must be 1..400', { code: 'validate' });
  const ids = new Set();
  let t = 0;
  for (const s of film.scenes) {
    if (ids.has(s.id)) throw new FilmError(`duplicate scene id "${s.id}"`, { code: 'validate' });
    ids.add(s.id);
    if (!(s.duration > 0)) throw new FilmError(`scene "${s.id}" duration must be > 0`, { code: 'validate' });
    s.start = round3(t); s.end = round3(t + s.duration); t = s.end;
    for (const b of s.beats) if (b.at > s.duration) throw new FilmError(`beat at=${b.at} exceeds scene "${s.id}" (${s.duration}s)`, { code: 'validate' });
    s.beats.sort((a, b) => a.at - b.at);
  }
  film.duration = round3(t);
  film.frames = Math.round(film.duration * film.fps);
  return film;
}
const round3 = (n) => Math.round(n * 1000) / 1000;

/* ----------------------------------------------------- shot list & beats */
function shotList(film) {
  const out = [];
  for (const s of film.scenes) {
    let t = s.start;
    const shots = s.shots.length ? s.shots : [{ id: `${s.id}-shot1`, kind: '2d', prompt: '', duration: s.duration }];
    for (const sh of shots) {
      out.push({ scene: s.id, shot: sh.id, kind: sh.kind, prompt: sh.prompt, src: sh.src,
        start: round3(t), end: round3(t + sh.duration), duration: sh.duration,
        frames: Math.round(sh.duration * film.fps), camera: s.camera?.move || 'static',
        transition: s.transition });
      t += sh.duration;
    }
  }
  return out;
}
/** Beat grid: explicit cue beats + the underlying BPM grid, one clock. */
function beatGrid(film) {
  const spb = 60 / film.bpm;
  const grid = [];
  for (let t = 0, i = 0; t < film.duration; t += spb, i++) grid.push({ index: i, at: round3(t) });
  const cues = film.scenes.flatMap(s => s.beats.map(b => ({
    scene: s.id, at: round3(s.start + b.at), sceneAt: b.at, cue: b.cue, action: b.action,
    frame: Math.round((s.start + b.at) * film.fps),
    nearestBeat: grid.length ? grid.reduce((a, g) =>
      Math.abs(g.at - (s.start + b.at)) < Math.abs(a.at - (s.start + b.at)) ? g : a).index : null,
  })));
  return { bpm: film.bpm, secondsPerBeat: round3(spb), grid, cues };
}
/** Deterministic frame lookup (Bloodshot's frame-as-function-of-time). */
function frameAt(film, seconds) {
  const t = Math.max(0, Math.min(seconds, film.duration));
  const scene = film.scenes.find(s => t >= s.start && t < s.end) || film.scenes[film.scenes.length - 1];
  return { t: round3(t), frame: Math.floor(t * film.fps), scene: scene.id,
    sceneT: round3(t - scene.start),
    activeCues: scene.beats.filter(b => Math.abs(b.at - (t - scene.start)) < 1 / film.fps).map(b => b.cue) };
}

/* ------------------------------------------------------------ render plan */
/**
 * Route each shot to an engine. opts: { bloodshotAvailable, mediaOps }
 * Returns ordered jobs; every job is data: {id, engine, op, args|argv,
 * inputs, output, dependsOn}. Nothing executes here.
 */
function renderPlan(film, opts = {}) {
  const outDir = opts.outputDir || 'film-output';
  const jobs = [];
  const shotOutputs = [];
  for (const shot of shotList(film)) {
    const base = `${outDir}/${shot.scene}-${shot.shot}`;
    if (shot.kind === '3d' && opts.bloodshotAvailable) {
      jobs.push({ id: `render-${shot.shot}`, engine: 'bloodshot', op: 'render',
        argv: ['bloodshot', 'render', shot.scene, '--fps', String(film.fps),
          '--width', String(film.width), '--height', String(film.height), '--out', `${base}.mp4`],
        output: `${base}.mp4`, dependsOn: [], note: 'Native path-traced render; preview one frame first (bloodshot frame).' });
    } else if (shot.kind === '3d' || shot.kind === 'video') {
      jobs.push({ id: `gen-${shot.shot}`, engine: 'media', op: 'video_gen',
        args: { prompt: shot.prompt, duration: shot.duration, width: film.width, height: film.height },
        output: `${base}.mp4`, dependsOn: [],
        note: shot.kind === '3d' ? 'No local bloodshot binary: generative fallback via lib/media.js (not deterministic).' : 'Generative video via lib/media.js.' });
    } else if (shot.src) {
      jobs.push({ id: `edit-${shot.shot}`, engine: 'ffmpeg', op: 'video_edit',
        argv: ['ffmpeg', '-y', '-i', shot.src, '-t', String(shot.duration),
          '-vf', `scale=${film.width}:${film.height}:force_original_aspect_ratio=decrease,pad=${film.width}:${film.height}:(ow-iw)/2:(oh-ih)/2,fps=${film.fps}`,
          '-an', `${base}.mp4`], output: `${base}.mp4`, dependsOn: [] });
    } else {
      jobs.push({ id: `img-${shot.shot}`, engine: 'media', op: 'image_gen',
        args: { prompt: shot.prompt, width: film.width, height: film.height },
        output: `${base}.png`, dependsOn: [] });
      jobs.push({ id: `anim-${shot.shot}`, engine: 'ffmpeg', op: 'video_edit',
        argv: ['ffmpeg', '-y', '-loop', '1', '-i', `${base}.png`, '-t', String(shot.duration),
          '-vf', `scale=${film.width}:${film.height},zoompan=z='min(zoom+0.0015,1.15)':d=${Math.round(shot.duration * film.fps)}:s=${film.width}x${film.height},fps=${film.fps}`,
          '-an', `${base}.mp4`], output: `${base}.mp4`, dependsOn: [`img-${shot.shot}`],
        note: '2D motion (slow push-in) over a generated still; swap zoompan for kinetic-type filters per scene.' });
    }
    shotOutputs.push(`${base}.mp4`);
  }
  // Beat-synced audio: one mix job, cues become marker metadata + gain rides.
  const beats = beatGrid(film);
  const audioSrcs = film.scenes.flatMap(s => s.audio.filter(a => a.src)
    .map(a => ({ ...a, at: round3(s.start + a.at) })));
  if (audioSrcs.length) {
    const inputs = audioSrcs.flatMap(a => ['-i', a.src]);
    const filters = audioSrcs.map((a, i) =>
      `[${i}:a]adelay=${Math.round(a.at * 1000)}|${Math.round(a.at * 1000)},volume=${a.gainDb}dB[a${i}]`).join(';') +
      `;${audioSrcs.map((_, i) => `[a${i}]`).join('')}amix=inputs=${audioSrcs.length}:normalize=0[aout]`;
    jobs.push({ id: 'audio-mix', engine: 'ffmpeg', op: 'audio_mix',
      argv: ['ffmpeg', '-y', ...inputs, '-filter_complex', filters, '-map', '[aout]',
        '-t', String(film.duration), `${outDir}/audio.m4a`],
      output: `${outDir}/audio.m4a`, dependsOn: [],
      markers: beats.cues, note: 'Cue markers ride the same clock as picture; verify pops/clipping before assembly.' });
  }
  const concatList = shotOutputs.map(f => `file '${f}'`).join('\n');
  jobs.push({ id: 'assemble', engine: 'ffmpeg', op: 'assemble',
    argv: ['ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', `${outDir}/concat.txt`,
      ...(audioSrcs.length ? ['-i', `${outDir}/audio.m4a`, '-map', '0:v', '-map', '1:a', '-shortest'] : []),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(film.fps), `${outDir}/film.mp4`],
    output: `${outDir}/film.mp4`, concatList,
    dependsOn: jobs.map(j => j.id), markers: beats.cues });
  return { title: film.title, fps: film.fps, width: film.width, height: film.height,
    duration: film.duration, frames: film.frames, beats, jobs,
    checksum: crypto.createHash('sha1').update(JSON.stringify(jobs.map(j => j.id + j.output))).digest('hex').slice(0, 12) };
}

/**
 * Execute a plan. dryRun (default) returns the job list untouched.
 * Real run needs: mediaClient (lib/media.js client with .run(op,args))
 * for engine=media jobs and/or executor(argv)->Promise for ffmpeg/bloodshot.
 */
async function executeRenderPlan(plan, { dryRun = true, mediaClient = null, executor = null } = {}) {
  if (dryRun) return { dryRun: true, jobs: plan.jobs.map(j => j.id), results: [] };
  const results = [];
  for (const job of plan.jobs) {
    if (job.engine === 'media') {
      if (!mediaClient) throw new FilmError(`job ${job.id} needs a media.js client`, { code: 'no_executor' });
      results.push({ id: job.id, result: await mediaClient.run(job.op, job.args) });
    } else {
      if (!executor) throw new FilmError(`job ${job.id} needs an argv executor (ffmpeg/bloodshot)`, { code: 'no_executor' });
      results.push({ id: job.id, result: await executor(job.argv) });
    }
  }
  return { dryRun: false, results };
}

/* ------------------------------------------------- OpenCode-style export */
/** Returns {relativePath: content} — caller writes it. Agent-iterable:
 *  AGENTS.md tells OpenCode/Claude Code/W Agent the loop: edit one scene,
 *  preview one frame, run checks, then render. */
function exportProjectLayout(film, scriptText, opts = {}) {
  const plan = renderPlan(film, opts);
  const slug = film.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'film';
  const files = {
    'AGENTS.md': [
      `# ${film.title} — code-first film project`, '',
      'Loop: edit ONE scene in `scenes/`, preview a single frame, check beat',
      'cues against `shots.json`, then render. Never re-render the whole film',
      'to check one change. Picture and sound share one clock (bpm ' + film.bpm + ').',
      '', '- Script: `film.film` (W Agent DSL, lib/film-studio.js)',
      '- Shot list + beat cues: `shots.json`', '- Render jobs: `render-plan.json`',
      '- Optional native engine: anomalyco/bloodshot (MIT, v0.1.x, breaking',
      '  changes expected) for kind=3d shots when the binary is installed.',
      '- Fallback engines: W Agent lib/media.js (image/video gen) + ffmpeg.', '',
    ].join('\n'),
    'film.film': scriptText || '',
    'shots.json': JSON.stringify({ film: film.title, duration: film.duration, fps: film.fps,
      shots: shotList(film), beats: beatGrid(film) }, null, 2),
    'render-plan.json': JSON.stringify(plan, null, 2),
    'opencode.json': JSON.stringify({ $schema: 'https://opencode.ai/config.json',
      instructions: ['AGENTS.md'] }, null, 2),
    'README.md': `# ${film.title}\n\n${film.scenes.length} scene(s), ${film.duration}s @ ${film.fps}fps, ` +
      `${film.width}x${film.height}. Render: execute \`render-plan.json\` jobs in order ` +
      `(W Agent film-studio executeRenderPlan), or open this folder in OpenCode.\n`,
  };
  for (const s of film.scenes) {
    files[`scenes/${s.id}.json`] = JSON.stringify(s, null, 2);
  }
  return { slug, files, plan };
}

module.exports = { FilmError, SHOT_KINDS, parseSceneScript, validateFilm, shotList,
  beatGrid, frameAt, renderPlan, executeRenderPlan, exportProjectLayout };
