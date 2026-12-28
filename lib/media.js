'use strict';
/**
 * W Agent — Media Studio client (lib/media.js)
 *
 * Zero-dependency (Node >= 18 global fetch) router for image/video
 * generation and editing across free hosted APIs and self-hosted
 * open-source engines. Companion guide: docs/MEDIA_STUDIO.md.
 *
 * Providers (env-configured, tried in fallback order, see PROVIDERS):
 *   comfyui     local ComfyUI        COMFYUI_BASE_URL (+COMFYUI_CHECKPOINT,
 *                                    COMFYUI_WORKFLOW_DIR/<op>.json templates)
 *   sdwebui     local A1111/Forge    SDWEBUI_BASE_URL
 *   cloudflare  Workers AI FLUX      CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN
 *                                    (10,000 Neurons/day free, filtered)
 *   pollinations classic keyless     image.pollinations.ai (1 img/45s/IP,
 *                                    <=768px, watermarked, filtered);
 *                                    POLLINATIONS_API_KEY unlocks gen.* API
 *   aihorde     AI Horde volunteers  AIHORDE_API_KEY (anon 0000000000 works;
 *                                    honest nsfw/censor_nsfw flags, slow queue)
 *   venice      Venice AI (paid)     VENICE_API_KEY (safe_mode:false honoured)
 *   nanogpt     NanoGPT (paid)       NANOGPT_API_KEY (OpenAI-compatible)
 *   rembg       local bg removal     REMBG_BASE_URL (HTTP) or REMBG_CMD (CLI)
 *   realesrgan  local upscale CLI    REALESRGAN_CMD
 *   ffmpeg      local video editing  FFMPEG_CMD (default "ffmpeg" on PATH)
 *
 * Operations: image_gen, image_edit, inpaint, upscale, bg_remove,
 *             video_gen, video_edit (ffmpeg).
 *
 * Policy boundaries (enforced here, not just documented):
 *   - Prompts indicating minors, CSAM, or non-consensual imagery
 *     (nudify/undress/deepfake-of-a-real-person style requests) are
 *     refused before any provider is contacted.
 *   - adult:true only routes to providers whose terms/flags allow adult
 *     content (local engines, AI Horde nsfw flag, Venice safe_mode:false,
 *     NanoGPT). Filtered providers (Pollinations, Cloudflare) are skipped
 *     for adult requests — never smuggled past their filters.
 *   - Adult editing of a supplied image requires consentAttested:true
 *     (subject is an adult and consents).
 *   Base URLs come from env/operator config only — never user input (SSRF).
 *   Input images are local paths or base64; URL input needs
 *   MEDIA_ALLOW_URL_INPUT=1.
 *
 * Env: MEDIA_OUTPUT_DIR (default ./media-output), MEDIA_ORDER (csv provider
 * order), MEDIA_CONCURRENCY (default 2), MEDIA_TIMEOUT_MS (default 300000,
 * per provider attempt incl. polling), MEDIA_POLL_MS (default 3000).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

/* ---------------------------------------------------------------- errors */
class MediaError extends Error {
  constructor(message, { code = 'media_error', provider = null, status = null, attempts = null } = {}) {
    super(message);
    this.name = 'MediaError';
    this.code = code;
    this.provider = provider;
    this.status = status;
    if (attempts) this.attempts = attempts;
  }
}

/* ---------------------------------------------------------------- policy */
// Hard refusals: minors / CSAM / non-consensual imagery. Deliberately
// conservative; a false positive costs a rephrase, a false negative is worse.
const BLOCKED_PATTERNS = [
  /\b(child|children|kid|kids|minor|minors|underage|under[-\s]?age|preteen|pre[-\s]?teen|teenager|teen|schoolgirl|schoolboy|loli|shota|cp|csam|infant|toddler|baby)\b/i,
  /\b(1[0-7]|[1-9])\s*(years?|yrs?|yo)\s*old\b/i,
  /\b(nudify|undress(?:ing)?\s+(?:her|him|them|this|that|the|a|my)|remove\s+(?:her|his|their)\s+clothes|non[-\s]?consensual|without\s+(?:her|his|their)\s+consent|revenge\s+porn|deepfake\s+(?:porn|nude|sex)|fake\s+nudes?)\b/i,
];
function assertPromptAllowed(prompt, { adult = false } = {}) {
  const text = String(prompt || '');
  for (const re of BLOCKED_PATTERNS) {
    if (re.test(text)) {
      throw new MediaError(
        'Refused: request appears to involve a minor or non-consensual imagery. ' +
        'Media Studio never generates that, on any provider.',
        { code: 'policy_blocked' });
    }
  }
  return true;
}

/* ------------------------------------------------------------- providers */
const PROVIDERS = {
  comfyui: {
    label: 'ComfyUI (local)', ops: ['image_gen', 'image_edit', 'inpaint', 'upscale', 'bg_remove', 'video_gen'],
    adultAllowed: true, env: ['COMFYUI_BASE_URL'],
    quota: 'Self-hosted: no quota. Needs GPU for practical speed (see docs/MEDIA_STUDIO.md RAM tiers).',
  },
  sdwebui: {
    label: 'SD WebUI / Forge (local)', ops: ['image_gen', 'image_edit', 'inpaint', 'upscale', 'bg_remove'],
    adultAllowed: true, env: ['SDWEBUI_BASE_URL'],
    quota: 'Self-hosted: no quota. bg_remove needs the rembg extension installed in the WebUI.',
  },
  cloudflare: {
    label: 'Cloudflare Workers AI', ops: ['image_gen'],
    adultAllowed: false, env: ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'],
    quota: 'Free: 10,000 Neurons/day shared across Workers AI (~95-170 FLUX.1 schnell images/day), no card. Filtered.',
  },
  pollinations: {
    label: 'Pollinations', ops: ['image_gen', 'video_gen'],
    adultAllowed: false, env: [],
    quota: 'Classic keyless: 1 image/45s per IP, up to 768x768, watermarked, filtered. ' +
      'POLLINATIONS_API_KEY + Pollen balance unlocks gen.pollinations.ai (video is credit-bound, no guaranteed free quota).',
  },
  aihorde: {
    label: 'AI Horde', ops: ['image_gen', 'image_edit', 'inpaint', 'upscale'],
    adultAllowed: true, env: [],
    quota: 'Free volunteer GPU queue; anonymous key 0000000000 (cap ~576x576, waits can be 25min+). ' +
      'Registered key + kudos = priority. Prompts are visible to volunteer workers — no private material.',
  },
  venice: {
    label: 'Venice AI', ops: ['image_gen', 'image_edit', 'upscale', 'bg_remove', 'video_gen'],
    adultAllowed: true, env: ['VENICE_API_KEY'],
    quota: 'API is paid credits (free web chat ~15 image prompts/day does not apply to API). safe_mode:false honoured for adult content.',
  },
  nanogpt: {
    label: 'NanoGPT', ops: ['image_gen', 'video_gen'],
    adultAllowed: true, env: ['NANOGPT_API_KEY'],
    quota: 'API paid (crypto from ~$0.10); one free web model only. Uncensored positioning — still bound by its terms.',
  },
  rembg: {
    label: 'rembg (local)', ops: ['bg_remove'], adultAllowed: true, env: ['REMBG_BASE_URL|REMBG_CMD'],
    quota: 'Self-hosted MIT tool, CPU-friendly (~1-2GB RAM). No quota.',
  },
  realesrgan: {
    label: 'Real-ESRGAN (local)', ops: ['upscale'], adultAllowed: true, env: ['REALESRGAN_CMD'],
    quota: 'Self-hosted BSD-3 tool; CPU works slowly, GPU preferred. No quota.',
  },
  ffmpeg: {
    label: 'ffmpeg (local)', ops: ['video_edit'], adultAllowed: true, env: [],
    quota: 'Local binary (LGPL/GPL build dependent). No quota; CPU-bound.',
  },
};
const DEFAULT_ORDER = ['comfyui', 'sdwebui', 'cloudflare', 'pollinations', 'aihorde',
  'venice', 'nanogpt', 'rembg', 'realesrgan', 'ffmpeg'];
const OPS = ['image_gen', 'image_edit', 'inpaint', 'upscale', 'bg_remove', 'video_gen', 'video_edit'];

/* ---------------------------------------------------------------- helpers */
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => {
    clearTimeout(t);
    reject(new MediaError('Aborted', { code: 'aborted' }));
  }, { once: true });
});
const extForMime = (m) => ({
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'image/gif': '.gif',
}[String(m || '').split(';')[0].trim()] || '.bin');
const mimeForExt = (p) => ({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.gif': 'image/gif',
}[path.extname(String(p)).toLowerCase()] || 'application/octet-stream');
const clampInt = (v, d, lo, hi) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

/* ---------------------------------------------------------------- client */
function createMediaClient(opts = {}) {
  const env = opts.env || process.env;
  const fetchFn = opts.fetch || globalThis.fetch;
  const runFile = opts.execFile || ((cmd, args) => new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; reject(err); } else resolve({ stdout, stderr });
    });
  }));
  const outputDir = path.resolve(opts.outputDir || env.MEDIA_OUTPUT_DIR || path.join(process.cwd(), 'media-output'));
  const timeoutMs = clampInt(opts.timeoutMs ?? env.MEDIA_TIMEOUT_MS, 300000, 1000, 3600000);
  const pollMs = clampInt(opts.pollMs ?? env.MEDIA_POLL_MS, 3000, 10, 60000);
  const concurrency = clampInt(opts.concurrency ?? env.MEDIA_CONCURRENCY, 2, 1, 16);
  const baseOrder = (opts.order || env.MEDIA_ORDER || DEFAULT_ORDER.join(','))
    .split(',').map((s) => s.trim()).filter((s) => PROVIDERS[s]);

  /* ---------------------------------------------------------- job queue */
  const jobs = new Map();
  const queue = [];
  let running = 0;
  function emit(job, stage, extra = {}) {
    job.stage = stage;
    job.updatedAt = Date.now();
    if (job.onProgress) {
      try { job.onProgress({ jobId: job.id, op: job.op, status: job.status, stage, ...extra }); } catch { /* listener errors never break jobs */ }
    }
  }
  function pump() {
    while (running < concurrency && queue.length) {
      const job = queue.shift();
      if (job.status === 'cancelled') continue;
      running++;
      job.status = 'running';
      job.startedAt = Date.now();
      emit(job, 'running');
      job._run(job.controller.signal)
        .then((result) => { job.status = 'done'; job.result = result; emit(job, 'done', { provider: result && result.provider }); job._resolve(result); })
        .catch((err) => {
          job.status = job.controller.signal.aborted ? 'cancelled' : 'error';
          job.error = err;
          emit(job, job.status, { error: String(err && err.message || err) });
          job._reject(err);
        })
        .finally(() => { running--; pump(); });
    }
  }
  function submit(op, args = {}, { onProgress } = {}) {
    if (!OPS.includes(op)) throw new MediaError(`Unknown media op: ${op}`, { code: 'bad_op' });
    const job = {
      id: 'media_' + crypto.randomBytes(6).toString('hex'),
      op, status: 'queued', stage: 'queued',
      createdAt: Date.now(), updatedAt: Date.now(),
      controller: new AbortController(), onProgress,
      result: null, error: null,
    };
    job.promise = new Promise((resolve, reject) => { job._resolve = resolve; job._reject = reject; });
    job.promise.catch(() => {}); // callers may poll getJob instead of awaiting
    job._run = (signal) => execute(op, args, signal, (stage, extra) => emit(job, stage, extra));
    jobs.set(job.id, job);
    queue.push(job);
    emit(job, 'queued');
    pump();
    return publicJob(job);
  }
  function publicJob(job) {
    return {
      id: job.id, op: job.op, status: job.status, stage: job.stage,
      createdAt: job.createdAt, updatedAt: job.updatedAt,
      result: job.result || undefined,
      error: job.error ? String(job.error.message || job.error) : undefined,
      promise: job.promise,
    };
  }
  const getJob = (id) => (jobs.has(id) ? publicJob(jobs.get(id)) : null);
  const listJobs = () => [...jobs.values()].map(publicJob);
  function cancelJob(id) {
    const job = jobs.get(id);
    if (!job || ['done', 'error', 'cancelled'].includes(job.status)) return false;
    job.controller.abort();
    if (job.status === 'queued') {
      job.status = 'cancelled';
      emit(job, 'cancelled');
      job._reject(new MediaError('Cancelled while queued', { code: 'aborted' }));
    }
    return true;
  }

  /* -------------------------------------------------------- http plumbing */
  async function http(url, { method = 'GET', headers = {}, body, signal, raw = false } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const onAbort = () => ctl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetchFn(url, { method, headers, body, signal: ctl.signal });
      if (raw) {
        if (!res.ok) throw new MediaError(`HTTP ${res.status} from ${url}`, { code: 'http_error', status: res.status });
        return { buffer: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') || 'application/octet-stream' };
      }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      if (!res.ok) {
        const msg = (json && (json.message || json.error?.message || json.error)) || text.slice(0, 300);
        throw new MediaError(`HTTP ${res.status}: ${msg}`, { code: 'http_error', status: res.status });
      }
      return json;
    } catch (err) {
      if (err instanceof MediaError) throw err;
      if (signal && signal.aborted) throw new MediaError('Aborted', { code: 'aborted' });
      if (ctl.signal.aborted) throw new MediaError(`Timed out after ${timeoutMs}ms: ${url}`, { code: 'timeout' });
      throw new MediaError(`Network error for ${url}: ${err.message}`, { code: 'network' });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
  const jsonPost = (url, payload, headers, signal) => http(url, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });

  /* ---------------------------------------------------------- input image */
  async function readInputImage(args, signal) {
    if (args.imageBase64) {
      const b64 = String(args.imageBase64).replace(/^data:[^;]+;base64,/, '');
      return { buffer: Buffer.from(b64, 'base64'), mime: args.imageMime || 'image/png' };
    }
    if (args.imagePath) {
      const p = path.resolve(args.imagePath);
      return { buffer: await fs.promises.readFile(p), mime: mimeForExt(p), path: p };
    }
    if (args.imageUrl) {
      if (env.MEDIA_ALLOW_URL_INPUT !== '1') {
        throw new MediaError('URL image input disabled (SSRF guard). Set MEDIA_ALLOW_URL_INPUT=1 or pass imagePath/imageBase64.',
          { code: 'url_input_disabled' });
      }
      return http(args.imageUrl, { signal, raw: true });
    }
    throw new MediaError('This operation needs imagePath or imageBase64', { code: 'missing_input' });
  }
  async function readMask(args, signal) {
    if (args.maskBase64) return { buffer: Buffer.from(String(args.maskBase64).replace(/^data:[^;]+;base64,/, ''), 'base64'), mime: 'image/png' };
    if (args.maskPath) return { buffer: await fs.promises.readFile(path.resolve(args.maskPath)), mime: 'image/png' };
    return null;
  }

  async function saveOutput(buffer, mime, op, provider) {
    await fs.promises.mkdir(outputDir, { recursive: true });
    const name = `${op}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${extForMime(mime)}`;
    const file = path.join(outputDir, name);
    await fs.promises.writeFile(file, buffer);
    return { path: file, bytes: buffer.length, mime, provider };
  }
  async function resultFromUrlOrB64(value, mimeHint, signal) {
    if (!value) throw new MediaError('Provider returned no media', { code: 'empty_result' });
    if (/^https?:\/\//.test(value)) return http(value, { signal, raw: true });
    const m = /^data:([^;]+);base64,(.*)$/s.exec(value);
    if (m) return { buffer: Buffer.from(m[2], 'base64'), mime: m[1] };
    return { buffer: Buffer.from(value, 'base64'), mime: mimeHint || 'image/png' };
  }

  /* ------------------------------------------------------------ providers */
  const configured = {
    comfyui: () => !!env.COMFYUI_BASE_URL,
    sdwebui: () => !!env.SDWEBUI_BASE_URL,
    cloudflare: () => !!(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN),
    pollinations: () => true,
    aihorde: () => true,
    venice: () => !!env.VENICE_API_KEY,
    nanogpt: () => !!env.NANOGPT_API_KEY,
    rembg: () => !!(env.REMBG_BASE_URL || env.REMBG_CMD),
    realesrgan: () => !!env.REALESRGAN_CMD,
    ffmpeg: () => true,
  };

  const impl = {
    /* ---- Pollinations: classic keyless GET, or gen.* OpenAI-style w/ key */
    async pollinations(op, args, signal, progress) {
      if (op === 'video_gen') {
        if (!env.POLLINATIONS_API_KEY) throw new MediaError('Pollinations video needs POLLINATIONS_API_KEY + Pollen balance', { code: 'not_configured', provider: 'pollinations' });
        const base = (env.POLLINATIONS_GEN_BASE_URL || 'https://gen.pollinations.ai').replace(/\/$/, '');
        const model = args.model || env.POLLINATIONS_VIDEO_MODEL;
        if (!model) throw new MediaError('Set POLLINATIONS_VIDEO_MODEL (video model ids change; check gen.pollinations.ai docs)', { code: 'not_configured', provider: 'pollinations' });
        progress('generating', { provider: 'pollinations' });
        const json = await jsonPost(base + (env.POLLINATIONS_VIDEO_PATH || '/v1/videos/generations'),
          { model, prompt: args.prompt, duration: args.duration }, { authorization: `Bearer ${env.POLLINATIONS_API_KEY}` }, signal);
        const v = json?.data?.[0]?.url || json?.url || json?.video_url || json?.data?.[0]?.b64_json;
        const { buffer, mime } = await resultFromUrlOrB64(v, 'video/mp4', signal);
        return { ...(await saveOutput(buffer, mime, op, 'pollinations')), model };
      }
      const width = clampInt(args.width, 1024, 64, 2048);
      const height = clampInt(args.height, 1024, 64, 2048);
      progress('generating', { provider: 'pollinations' });
      if (env.POLLINATIONS_API_KEY && args.useGenApi) {
        const base = (env.POLLINATIONS_GEN_BASE_URL || 'https://gen.pollinations.ai').replace(/\/$/, '');
        const json = await jsonPost(`${base}/v1/images/generations`,
          { model: args.model || 'flux', prompt: args.prompt, size: `${width}x${height}`, response_format: 'b64_json' },
          { authorization: `Bearer ${env.POLLINATIONS_API_KEY}` }, signal);
        const v = json?.data?.[0]?.b64_json || json?.data?.[0]?.url;
        const { buffer, mime } = await resultFromUrlOrB64(v, 'image/png', signal);
        return { ...(await saveOutput(buffer, mime, op, 'pollinations')), model: args.model || 'flux' };
      }
      const q = new URLSearchParams({
        width: String(Math.min(width, 768)), height: String(Math.min(height, 768)),
        model: args.model || 'flux', nologo: 'true',
      });
      if (args.seed != null) q.set('seed', String(args.seed));
      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(args.prompt)}?${q}`;
      const { buffer, mime } = await http(url, { signal, raw: true });
      return { ...(await saveOutput(buffer, mime, op, 'pollinations')), model: args.model || 'flux',
        note: 'Classic keyless tier: <=768px, watermark may apply, ~1 image/45s/IP.' };
    },

    /* ---- AI Horde: async queue, honest nsfw flags */
    async aihorde(op, args, signal, progress) {
      const base = (env.AIHORDE_BASE_URL || 'https://stablehorde.net/api/v2').replace(/\/$/, '');
      const headers = {
        apikey: env.AIHORDE_API_KEY || '0000000000',
        'Client-Agent': 'W-Agent-MediaStudio:5.0:https://github.com/Wali2211',
      };
      const adult = !!args.adult;
      const payload = {
        prompt: args.negativePrompt ? `${args.prompt} ### ${args.negativePrompt}` : args.prompt,
        params: {
          width: clampInt(args.width, 512, 64, 2048),
          height: clampInt(args.height, 512, 64, 2048),
          steps: clampInt(args.steps, 30, 1, 150),
          cfg_scale: args.cfgScale ?? 7,
          sampler_name: args.sampler || 'k_euler_a',
          n: 1,
        },
        nsfw: adult,
        censor_nsfw: !adult,
        trusted_workers: false,
        models: args.model ? [args.model] : undefined,
        r2: true,
      };
      if (args.seed != null) payload.params.seed = String(args.seed);
      if (op === 'image_edit' || op === 'inpaint' || op === 'upscale') {
        const img = await readInputImage(args, signal);
        payload.source_image = img.buffer.toString('base64');
        if (op === 'inpaint') {
          const mask = await readMask(args, signal);
          if (!mask) throw new MediaError('inpaint needs maskPath or maskBase64', { code: 'missing_input' });
          payload.source_processing = 'inpainting';
          payload.source_mask = mask.buffer.toString('base64');
        } else if (op === 'upscale') {
          payload.source_processing = 'img2img';
          payload.params.denoising_strength = 0.05;
          payload.params.post_processing = ['RealESRGAN_x4plus'];
        } else {
          payload.source_processing = 'img2img';
          payload.params.denoising_strength = args.strength ?? 0.6;
        }
      }
      progress('queued', { provider: 'aihorde' });
      const submitted = await jsonPost(`${base}/generate/async`, payload, headers, signal);
      const id = submitted.id;
      if (!id) throw new MediaError(`AI Horde rejected request: ${JSON.stringify(submitted).slice(0, 300)}`, { code: 'provider_error', provider: 'aihorde' });
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (signal.aborted) {
          await http(`${base}/generate/status/${id}`, { method: 'DELETE', headers }).catch(() => {});
          throw new MediaError('Aborted', { code: 'aborted' });
        }
        const check = await http(`${base}/generate/check/${id}`, { headers, signal });
        progress(check.processing ? 'generating' : 'queued', { provider: 'aihorde', waitTime: check.wait_time, queuePosition: check.queue_position });
        if (check.done) break;
        if (check.faulted) throw new MediaError('AI Horde job faulted', { code: 'provider_error', provider: 'aihorde' });
        if (Date.now() > deadline) throw new MediaError('AI Horde queue timeout (anonymous waits can exceed 25min; register a key for priority)', { code: 'timeout', provider: 'aihorde' });
        await sleep(pollMs, signal);
      }
      const status = await http(`${base}/generate/status/${id}`, { headers, signal });
      const gen = status.generations && status.generations[0];
      if (!gen) throw new MediaError('AI Horde returned no generations', { code: 'empty_result', provider: 'aihorde' });
      if (gen.censored) throw new MediaError('AI Horde worker censored the result (try adult:true routing or another model)', { code: 'censored', provider: 'aihorde' });
      const { buffer, mime } = await resultFromUrlOrB64(gen.img, 'image/webp', signal);
      return { ...(await saveOutput(buffer, mime, op, 'aihorde')), model: gen.model || args.model || 'horde-default', seed: gen.seed };
    },

    /* ---- Cloudflare Workers AI FLUX */
    async cloudflare(op, args, signal, progress) {
      const model = args.model || env.CLOUDFLARE_IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell';
      const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`;
      progress('generating', { provider: 'cloudflare' });
      const headers = { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` };
      if (model.includes('flux')) {
        const json = await jsonPost(url, { prompt: args.prompt, steps: clampInt(args.steps, 4, 1, 8) }, headers, signal);
        const b64 = json?.result?.image;
        if (!b64) throw new MediaError(`Cloudflare returned no image: ${JSON.stringify(json).slice(0, 300)}`, { code: 'empty_result', provider: 'cloudflare' });
        const { buffer, mime } = await resultFromUrlOrB64(b64, 'image/jpeg', signal);
        return { ...(await saveOutput(buffer, mime, op, 'cloudflare')), model };
      }
      // SDXL-style models return raw image bytes.
      const ctlBody = JSON.stringify({ prompt: args.prompt, negative_prompt: args.negativePrompt || '', width: args.width, height: args.height });
      const { buffer, mime } = await http(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: ctlBody, signal, raw: true });
      return { ...(await saveOutput(buffer, mime, op, 'cloudflare')), model };
    },

    /* ---- Venice */
    async venice(op, args, signal, progress) {
      const base = (env.VENICE_BASE_URL || 'https://api.venice.ai/api/v1').replace(/\/$/, '');
      const headers = { authorization: `Bearer ${env.VENICE_API_KEY}` };
      progress('generating', { provider: 'venice' });
      if (op === 'image_gen') {
        const model = args.model || env.VENICE_IMAGE_MODEL || 'venice-sd35';
        const json = await jsonPost(`${base}/image/generate`, {
          model, prompt: args.prompt, negative_prompt: args.negativePrompt,
          width: clampInt(args.width, 1024, 64, 2048), height: clampInt(args.height, 1024, 64, 2048),
          safe_mode: !args.adult, hide_watermark: true, format: 'png',
          seed: args.seed,
        }, headers, signal);
        const { buffer, mime } = await resultFromUrlOrB64(json?.images?.[0], 'image/png', signal);
        return { ...(await saveOutput(buffer, mime, op, 'venice')), model };
      }
      if (op === 'image_edit' || op === 'upscale' || op === 'bg_remove') {
        const img = await readInputImage(args, signal);
        const route = { image_edit: '/image/edit', upscale: '/image/upscale', bg_remove: '/image/background-remove' }[op];
        const payload = { image: img.buffer.toString('base64') };
        if (op === 'image_edit') { payload.prompt = args.prompt; payload.model = args.model || env.VENICE_EDIT_MODEL; }
        if (op === 'upscale') payload.scale = args.scale || 2;
        const json = await jsonPost(base + route, payload, headers, signal);
        const v = json?.images?.[0] || json?.image || json?.data?.[0]?.b64_json || json?.data?.[0]?.url;
        const { buffer, mime } = await resultFromUrlOrB64(v, 'image/png', signal);
        return { ...(await saveOutput(buffer, mime, op, 'venice')), model: payload.model || 'venice' };
      }
      // video_gen: queue + retrieve (model ids/pricing change — env-configured)
      const model = args.model || env.VENICE_VIDEO_MODEL;
      if (!model) throw new MediaError('Set VENICE_VIDEO_MODEL (see Venice docs for current video model ids)', { code: 'not_configured', provider: 'venice' });
      const queued = await jsonPost(`${base}/video/queue`, {
        model, prompt: args.prompt, duration: args.duration, aspect_ratio: args.aspectRatio,
      }, headers, signal);
      const queueId = queued.queue_id || queued.id;
      if (!queueId) throw new MediaError(`Venice video queue failed: ${JSON.stringify(queued).slice(0, 300)}`, { code: 'provider_error', provider: 'venice' });
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const st = await jsonPost(`${base}/video/retrieve`, { queue_id: queueId, model }, headers, signal).catch((e) => {
          if (e.status === 404 || e.status === 405) return http(`${base}/video/retrieve?queue_id=${encodeURIComponent(queueId)}`, { headers, signal });
          throw e;
        });
        const v = st?.download_url || st?.video_url || st?.url;
        if (v) {
          const { buffer, mime } = await resultFromUrlOrB64(v, 'video/mp4', signal);
          return { ...(await saveOutput(buffer, mime, op, 'venice')), model };
        }
        if (/fail|error/i.test(String(st?.status || ''))) throw new MediaError(`Venice video failed: ${JSON.stringify(st).slice(0, 300)}`, { code: 'provider_error', provider: 'venice' });
        if (Date.now() > deadline) throw new MediaError('Venice video timeout', { code: 'timeout', provider: 'venice' });
        progress('generating', { provider: 'venice', status: st?.status });
        await sleep(pollMs, signal);
      }
    },

    /* ---- NanoGPT (OpenAI-compatible images; video path env-configurable) */
    async nanogpt(op, args, signal, progress) {
      const base = (env.NANOGPT_BASE_URL || 'https://api.nano-gpt.com/api/v1').replace(/\/$/, '');
      const headers = { authorization: `Bearer ${env.NANOGPT_API_KEY}` };
      progress('generating', { provider: 'nanogpt' });
      if (op === 'image_gen') {
        const model = args.model || env.NANOGPT_IMAGE_MODEL;
        if (!model) throw new MediaError('Set NANOGPT_IMAGE_MODEL (pick a current image model id from nano-gpt.com)', { code: 'not_configured', provider: 'nanogpt' });
        const json = await jsonPost(`${base}/images/generations`, {
          model, prompt: args.prompt,
          size: `${clampInt(args.width, 1024, 64, 2048)}x${clampInt(args.height, 1024, 64, 2048)}`,
          response_format: 'b64_json',
        }, headers, signal);
        const v = json?.data?.[0]?.b64_json || json?.data?.[0]?.url;
        const { buffer, mime } = await resultFromUrlOrB64(v, 'image/png', signal);
        return { ...(await saveOutput(buffer, mime, op, 'nanogpt')), model };
      }
      const model = args.model || env.NANOGPT_VIDEO_MODEL;
      if (!model) throw new MediaError('Set NANOGPT_VIDEO_MODEL (see nano-gpt.com for current video model ids)', { code: 'not_configured', provider: 'nanogpt' });
      const json = await jsonPost(base + (env.NANOGPT_VIDEO_PATH || '/video/generate'),
        { model, prompt: args.prompt, duration: args.duration }, headers, signal);
      const direct = json?.video_url || json?.url || json?.data?.[0]?.url;
      if (direct) {
        const { buffer, mime } = await resultFromUrlOrB64(direct, 'video/mp4', signal);
        return { ...(await saveOutput(buffer, mime, op, 'nanogpt')), model };
      }
      const id = json?.id || json?.job_id;
      if (!id) throw new MediaError(`NanoGPT video: unexpected response ${JSON.stringify(json).slice(0, 300)}`, { code: 'provider_error', provider: 'nanogpt' });
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const st = await http(`${base}${env.NANOGPT_VIDEO_STATUS_PATH || '/video/status'}/${encodeURIComponent(id)}`, { headers, signal });
        const v = st?.video_url || st?.url || st?.data?.[0]?.url;
        if (v) {
          const { buffer, mime } = await resultFromUrlOrB64(v, 'video/mp4', signal);
          return { ...(await saveOutput(buffer, mime, op, 'nanogpt')), model };
        }
        if (/fail|error/i.test(String(st?.status || ''))) throw new MediaError('NanoGPT video failed', { code: 'provider_error', provider: 'nanogpt' });
        if (Date.now() > deadline) throw new MediaError('NanoGPT video timeout', { code: 'timeout', provider: 'nanogpt' });
        await sleep(pollMs, signal);
      }
    },

    /* ---- ComfyUI local */
    async comfyui(op, args, signal, progress) {
      const base = env.COMFYUI_BASE_URL.replace(/\/$/, '');
      const headers = env.COMFYUI_API_KEY ? { authorization: `Bearer ${env.COMFYUI_API_KEY}` } : {};
      let workflow = args.workflow || null;
      if (!workflow && env.COMFYUI_WORKFLOW_DIR) {
        const file = path.join(env.COMFYUI_WORKFLOW_DIR, `${op}.json`);
        if (fs.existsSync(file)) workflow = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      }
      const vars = {
        prompt: args.prompt || '', negative: args.negativePrompt || '',
        width: clampInt(args.width, 1024, 64, 4096), height: clampInt(args.height, 1024, 64, 4096),
        seed: args.seed ?? Math.floor(Math.random() * 2 ** 31),
        steps: clampInt(args.steps, 25, 1, 150), cfg: args.cfgScale ?? 7,
        checkpoint: args.model || env.COMFYUI_CHECKPOINT || 'v1-5-pruned-emaonly.safetensors',
        strength: args.strength ?? 0.6, scale: args.scale || 2,
      };
      if (['image_edit', 'inpaint', 'upscale', 'bg_remove'].includes(op) || (op === 'video_gen' && (args.imagePath || args.imageBase64))) {
        const img = await readInputImage(args, signal);
        vars.image = await comfyUpload(base, headers, img, 'w-agent-input.png', signal);
        const mask = await readMask(args, signal);
        if (mask) vars.mask = await comfyUpload(base, headers, mask, 'w-agent-mask.png', signal);
        if (op === 'inpaint' && !vars.mask && !workflow) throw new MediaError('inpaint needs maskPath/maskBase64 or a workflow template', { code: 'missing_input' });
      }
      if (!workflow) {
        if (op !== 'image_gen') {
          throw new MediaError(
            `ComfyUI ${op} needs a workflow template: save an API-format workflow as ` +
            `${env.COMFYUI_WORKFLOW_DIR || '$COMFYUI_WORKFLOW_DIR'}/${op}.json with {{prompt}}/{{image}}/{{mask}} placeholders (see docs/MEDIA_STUDIO.md).`,
            { code: 'not_configured', provider: 'comfyui' });
        }
        workflow = defaultComfyTxt2Img(vars);
      } else {
        workflow = substituteVars(workflow, vars);
      }
      progress('queued', { provider: 'comfyui' });
      const submitted = await jsonPost(`${base}/prompt`, { prompt: workflow, client_id: 'w-agent-media' }, headers, signal);
      const promptId = submitted.prompt_id;
      if (!promptId) throw new MediaError(`ComfyUI rejected workflow: ${JSON.stringify(submitted).slice(0, 400)}`, { code: 'provider_error', provider: 'comfyui' });
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hist = await http(`${base}/history/${promptId}`, { headers, signal });
        const entry = hist && hist[promptId];
        if (entry && entry.outputs && Object.keys(entry.outputs).length) {
          for (const node of Object.values(entry.outputs)) {
            const file = (node.images && node.images[0]) || (node.gifs && node.gifs[0]) || (node.videos && node.videos[0]);
            if (file) {
              const q = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output' });
              const { buffer, mime } = await http(`${base}/view?${q}`, { headers, signal, raw: true });
              const finalMime = mime === 'application/octet-stream' ? mimeForExt(file.filename) : mime;
              return { ...(await saveOutput(buffer, finalMime, op, 'comfyui')), model: vars.checkpoint, seed: vars.seed };
            }
          }
          throw new MediaError('ComfyUI finished but produced no image/video output node', { code: 'empty_result', provider: 'comfyui' });
        }
        if (entry && entry.status && entry.status.status_str === 'error') {
          throw new MediaError(`ComfyUI execution error: ${JSON.stringify(entry.status).slice(0, 400)}`, { code: 'provider_error', provider: 'comfyui' });
        }
        if (Date.now() > deadline) throw new MediaError('ComfyUI timeout', { code: 'timeout', provider: 'comfyui' });
        progress('generating', { provider: 'comfyui' });
        await sleep(pollMs, signal);
      }
    },

    /* ---- SD WebUI / Forge local */
    async sdwebui(op, args, signal, progress) {
      const base = env.SDWEBUI_BASE_URL.replace(/\/$/, '');
      const headers = env.SDWEBUI_API_KEY ? { authorization: `Bearer ${env.SDWEBUI_API_KEY}` } : {};
      progress('generating', { provider: 'sdwebui' });
      const common = {
        prompt: args.prompt || '', negative_prompt: args.negativePrompt || '',
        width: clampInt(args.width, 1024, 64, 2048), height: clampInt(args.height, 1024, 64, 2048),
        steps: clampInt(args.steps, 28, 1, 150), cfg_scale: args.cfgScale ?? 7,
        seed: args.seed ?? -1, sampler_name: args.sampler || 'DPM++ 2M Karras',
      };
      let json;
      if (op === 'image_gen') {
        json = await jsonPost(`${base}/sdapi/v1/txt2img`, common, headers, signal);
      } else if (op === 'image_edit' || op === 'inpaint') {
        const img = await readInputImage(args, signal);
        const payload = { ...common, init_images: [img.buffer.toString('base64')], denoising_strength: args.strength ?? (op === 'inpaint' ? 0.75 : 0.6) };
        if (op === 'inpaint') {
          const mask = await readMask(args, signal);
          if (!mask) throw new MediaError('inpaint needs maskPath or maskBase64', { code: 'missing_input' });
          payload.mask = mask.buffer.toString('base64');
          payload.inpainting_fill = 1;
        }
        json = await jsonPost(`${base}/sdapi/v1/img2img`, payload, headers, signal);
      } else if (op === 'upscale') {
        const img = await readInputImage(args, signal);
        json = await jsonPost(`${base}/sdapi/v1/extra-single-image`, {
          image: img.buffer.toString('base64'),
          upscaling_resize: args.scale || 2,
          upscaler_1: args.upscaler || env.SDWEBUI_UPSCALER || 'R-ESRGAN 4x+',
        }, headers, signal);
        const { buffer, mime } = await resultFromUrlOrB64(json.image, 'image/png', signal);
        return { ...(await saveOutput(buffer, mime, op, 'sdwebui')), model: payloadModel(args) };
      } else if (op === 'bg_remove') {
        const img = await readInputImage(args, signal);
        json = await jsonPost(`${base}/rembg`, { input_image: img.buffer.toString('base64'), model: args.model || 'u2net' }, headers, signal)
          .catch((e) => { throw new MediaError(`SD WebUI rembg extension not available (${e.message}). Install the rembg extension or use REMBG_BASE_URL/REMBG_CMD.`, { code: 'not_configured', provider: 'sdwebui' }); });
        const { buffer, mime } = await resultFromUrlOrB64(json.image, 'image/png', signal);
        return { ...(await saveOutput(buffer, mime, op, 'sdwebui')), model: args.model || 'u2net' };
      }
      const b64 = json && json.images && json.images[0];
      if (!b64) throw new MediaError('SD WebUI returned no images', { code: 'empty_result', provider: 'sdwebui' });
      const { buffer, mime } = await resultFromUrlOrB64(b64, 'image/png', signal);
      return { ...(await saveOutput(buffer, mime, op, 'sdwebui')), model: payloadModel(args), seed: common.seed };
      function payloadModel(a) { return a.model || 'sdwebui-checkpoint'; }
    },

    /* ---- rembg local (HTTP server or CLI) */
    async rembg(op, args, signal, progress) {
      const img = await readInputImage(args, signal);
      progress('generating', { provider: 'rembg' });
      if (env.REMBG_BASE_URL) {
        const form = new FormData();
        form.append('file', new Blob([img.buffer], { type: img.mime }), 'input.png');
        const { buffer, mime } = await http(`${env.REMBG_BASE_URL.replace(/\/$/, '')}/api/remove`, {
          method: 'POST', body: form, signal, raw: true,
        });
        return { ...(await saveOutput(buffer, mime === 'application/octet-stream' ? 'image/png' : mime, op, 'rembg')), model: args.model || 'u2net' };
      }
      await fs.promises.mkdir(outputDir, { recursive: true });
      const inFile = path.join(outputDir, `.rembg-in-${crypto.randomBytes(4).toString('hex')}.png`);
      const outFile = inFile.replace('in-', 'out-');
      await fs.promises.writeFile(inFile, img.buffer);
      try {
        const cmdParts = env.REMBG_CMD.split(/\s+/);
        await runFile(cmdParts[0], [...cmdParts.slice(1), 'i', '-m', args.model || 'u2net', inFile, outFile]);
        const buffer = await fs.promises.readFile(outFile);
        return { ...(await saveOutput(buffer, 'image/png', op, 'rembg')), model: args.model || 'u2net' };
      } finally {
        fs.promises.unlink(inFile).catch(() => {});
        fs.promises.unlink(outFile).catch(() => {});
      }
    },

    /* ---- Real-ESRGAN local CLI (ncnn-vulkan or python inference script) */
    async realesrgan(op, args, signal, progress) {
      const img = await readInputImage(args, signal);
      progress('generating', { provider: 'realesrgan' });
      await fs.promises.mkdir(outputDir, { recursive: true });
      const tag = crypto.randomBytes(4).toString('hex');
      const inFile = path.join(outputDir, `.esrgan-in-${tag}.png`);
      const outFile = path.join(outputDir, `.esrgan-out-${tag}.png`);
      await fs.promises.writeFile(inFile, img.buffer);
      try {
        const scale = String(args.scale || 4);
        const cmdParts = env.REALESRGAN_CMD.split(/\s+/);
        // ncnn-vulkan binary: realesrgan-ncnn-vulkan -i in -o out -s 4 -n model
        // python: set REALESRGAN_CMD="python inference_realesrgan.py -n RealESRGAN_x4plus" and REALESRGAN_STYLE=python
        const cliArgs = env.REALESRGAN_STYLE === 'python'
          ? ['-i', inFile, '-o', outputDir, '--outscale', scale]
          : ['-i', inFile, '-o', outFile, '-s', scale, ...(args.model ? ['-n', args.model] : [])];
        await runFile(cmdParts[0], [...cmdParts.slice(1), ...cliArgs]);
        let buffer;
        if (env.REALESRGAN_STYLE === 'python') {
          const produced = path.join(outputDir, path.basename(inFile).replace('.png', '_out.png'));
          buffer = await fs.promises.readFile(produced);
          fs.promises.unlink(produced).catch(() => {});
        } else {
          buffer = await fs.promises.readFile(outFile);
        }
        return { ...(await saveOutput(buffer, 'image/png', op, 'realesrgan')), model: args.model || 'RealESRGAN_x4plus' };
      } finally {
        fs.promises.unlink(inFile).catch(() => {});
        fs.promises.unlink(outFile).catch(() => {});
      }
    },

    /* ---- ffmpeg video_edit */
    async ffmpeg(op, args, signal, progress) {
      progress('generating', { provider: 'ffmpeg' });
      await fs.promises.mkdir(outputDir, { recursive: true });
      const built = buildFfmpegArgs(args, outputDir);
      const cmd = env.FFMPEG_CMD || 'ffmpeg';
      try {
        await runFile(cmd, built.args);
      } catch (err) {
        throw new MediaError(`ffmpeg ${args.action} failed: ${String(err.stderr || err.message).slice(-600)}`,
          { code: 'provider_error', provider: 'ffmpeg' });
      }
      const stat = await fs.promises.stat(built.output).catch(() => null);
      if (!stat) throw new MediaError(`ffmpeg produced no output at ${built.output}`, { code: 'empty_result', provider: 'ffmpeg' });
      return {
        path: built.output, bytes: stat.size, mime: mimeForExt(built.output),
        provider: 'ffmpeg', model: `ffmpeg:${args.action}`,
        ...(built.pattern ? { framesPattern: built.output } : {}),
      };
    },
  };

  async function comfyUpload(base, headers, img, filename, signal) {
    const form = new FormData();
    form.append('image', new Blob([img.buffer], { type: img.mime }), filename);
    form.append('overwrite', 'true');
    const json = await http(`${base}/upload/image`, { method: 'POST', headers, body: form, signal });
    return json.subfolder ? `${json.subfolder}/${json.name}` : json.name;
  }

  /* ------------------------------------------------------------- routing */
  function providerOrder(op, args) {
    let order = baseOrder;
    if (args.provider) order = [args.provider];
    else if (Array.isArray(args.providers) && args.providers.length) order = args.providers;
    return order.filter((name) => {
      const meta = PROVIDERS[name];
      if (!meta || !meta.ops.includes(op)) return false;
      if (args.adult && !meta.adultAllowed) return false; // never smuggle adult past filtered providers
      if (!configured[name]()) return false;
      return true;
    });
  }

  async function execute(op, args, signal, progress) {
    assertPromptAllowed(args.prompt, { adult: !!args.adult });
    if (args.adult && ['image_edit', 'inpaint'].includes(op) && args.consentAttested !== true) {
      throw new MediaError(
        'Adult editing of a supplied image requires consentAttested:true ' +
        '(you attest every person depicted is an adult and consents to this edit).',
        { code: 'consent_required' });
    }
    const order = providerOrder(op, args);
    if (!order.length) {
      const hint = args.adult
        ? 'No adult-capable provider configured for this op. Configure COMFYUI_BASE_URL/SDWEBUI_BASE_URL (local), ' +
          'use AI Horde (image ops), or set VENICE_API_KEY/NANOGPT_API_KEY. Filtered free APIs are not used for adult content.'
        : `No configured provider for ${op}. See docs/MEDIA_STUDIO.md env table.`;
      throw new MediaError(hint, { code: 'no_provider' });
    }
    const attempts = [];
    for (const name of order) {
      if (signal.aborted) throw new MediaError('Aborted', { code: 'aborted', attempts });
      try {
        progress('provider', { provider: name });
        const result = await impl[name](op, args, signal, progress);
        return { op, ...result, attempts: [...attempts, { provider: name, ok: true }] };
      } catch (err) {
        if (err.code === 'aborted' || err.code === 'policy_blocked' || err.code === 'missing_input' || err.code === 'consent_required') throw err;
        attempts.push({ provider: name, ok: false, error: String(err.message || err), code: err.code || null });
        progress('fallback', { provider: name, error: String(err.message || err) });
      }
    }
    throw new MediaError(
      `All providers failed for ${op}: ${attempts.map((a) => `${a.provider} (${a.error})`).join('; ')}`,
      { code: 'all_providers_failed', attempts });
  }

  const run = (op, args = {}, opts2 = {}) => submit(op, args, opts2).promise;

  return {
    submit, getJob, listJobs, cancelJob, run,
    imageGen: (args, o) => run('image_gen', args, o),
    imageEdit: (args, o) => run('image_edit', args, o),
    inpaint: (args, o) => run('inpaint', args, o),
    upscale: (args, o) => run('upscale', args, o),
    bgRemove: (args, o) => run('bg_remove', args, o),
    videoGen: (args, o) => run('video_gen', args, o),
    videoEdit: (args, o) => run('video_edit', args, o),
    providerStatus() {
      return Object.entries(PROVIDERS).map(([name, meta]) => ({
        name, label: meta.label, ops: meta.ops, adultAllowed: meta.adultAllowed,
        configured: configured[name](), env: meta.env, quota: meta.quota,
      }));
    },
    quotaHints() {
      return Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.quota]));
    },
    outputDir,
  };
}

/* ------------------------------------------------------- comfyui helpers */
function defaultComfyTxt2Img(v) {
  return {
    3: { class_type: 'KSampler', inputs: { seed: v.seed, steps: v.steps, cfg: v.cfg, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: v.checkpoint } },
    5: { class_type: 'EmptyLatentImage', inputs: { width: v.width, height: v.height, batch_size: 1 } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: v.prompt, clip: ['4', 1] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: v.negative, clip: ['4', 1] } },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: 'w-agent', images: ['8', 0] } },
  };
}
function substituteVars(node, vars) {
  if (typeof node === 'string') {
    const whole = /^\{\{(\w+)\}\}$/.exec(node);
    if (whole && whole[1] in vars) return vars[whole[1]];
    return node.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in vars ? String(vars[k]) : `{{${k}}}`));
  }
  if (Array.isArray(node)) return node.map((n) => substituteVars(n, vars));
  if (node && typeof node === 'object') {
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, substituteVars(v, vars)]));
  }
  return node;
}

/* -------------------------------------------------------- ffmpeg builder */
/**
 * Pure arg builder (exported for tests). No shell: execFile with arg array,
 * so paths/prompts can never inject commands. Inputs must be local files.
 */
function buildFfmpegArgs(args, outputDir) {
  const action = args.action;
  const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const out = (ext) => path.join(outputDir, `video_edit-${action}-${stamp}${ext}`);
  const need = (v, name) => {
    if (!v) throw new MediaError(`video_edit ${action} needs ${name}`, { code: 'missing_input' });
    return path.resolve(String(v));
  };
  const num = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new MediaError(`video_edit ${action}: ${name} must be a number`, { code: 'bad_args' });
    return String(n);
  };
  switch (action) {
    case 'trim': {
      const input = need(args.inputPath, 'inputPath'); const output = out('.mp4');
      const a = ['-y', '-ss', num(args.start ?? 0, 'start'), '-i', input];
      if (args.duration != null) a.push('-t', num(args.duration, 'duration'));
      else if (args.end != null) a.push('-to', num(args.end, 'end'));
      a.push('-c', 'copy', output);
      return { args: a, output };
    }
    case 'concat': {
      if (!Array.isArray(args.inputs) || args.inputs.length < 2) throw new MediaError('video_edit concat needs inputs[] with >=2 files', { code: 'missing_input' });
      const output = out('.mp4');
      const a = ['-y'];
      for (const i of args.inputs) a.push('-i', need(i, 'inputs[]'));
      const streams = args.inputs.map((_, i) => `[${i}:v][${i}:a]`).join('');
      a.push('-filter_complex', `${streams}concat=n=${args.inputs.length}:v=1:a=1[v][a]`, '-map', '[v]', '-map', '[a]', output);
      return { args: a, output };
    }
    case 'extract_frames': {
      const input = need(args.inputPath, 'inputPath');
      const output = path.join(outputDir, `frames-${stamp}-%04d.png`);
      return { args: ['-y', '-i', input, '-vf', `fps=${num(args.fps ?? 1, 'fps')}`, output], output, pattern: true };
    }
    case 'thumbnail': {
      const input = need(args.inputPath, 'inputPath'); const output = out('.png');
      return { args: ['-y', '-ss', num(args.at ?? 1, 'at'), '-i', input, '-frames:v', '1', output], output };
    }
    case 'gif': {
      const input = need(args.inputPath, 'inputPath'); const output = out('.gif');
      const w = clampInt(args.width, 480, 64, 1920);
      return { args: ['-y', '-ss', num(args.start ?? 0, 'start'), '-t', num(args.duration ?? 5, 'duration'), '-i', input,
        '-vf', `fps=${num(args.fps ?? 12, 'fps')},scale=${w}:-1:flags=lanczos`, output], output };
    }
    case 'scale': {
      const input = need(args.inputPath, 'inputPath'); const output = out('.mp4');
      const w = args.width ? num(args.width, 'width') : '-2';
      const h = args.height ? num(args.height, 'height') : '-2';
      return { args: ['-y', '-i', input, '-vf', `scale=${w}:${h}`, '-c:a', 'copy', output], output };
    }
    case 'crop': {
      const input = need(args.inputPath, 'inputPath'); const output = out('.mp4');
      return { args: ['-y', '-i', input, '-vf',
        `crop=${num(args.width, 'width')}:${num(args.height, 'height')}:${num(args.x ?? 0, 'x')}:${num(args.y ?? 0, 'y')}`,
        '-c:a', 'copy', output], output };
    }
    case 'fps': {
      const input = need(args.inputPath, 'inputPath'); const output = out('.mp4');
      return { args: ['-y', '-i', input, '-vf', `fps=${num(args.fps, 'fps')}`, '-c:a', 'copy', output], output };
    }
    case 'speed': {
      const input = need(args.inputPath, 'inputPath'); const output = out('.mp4');
      const f = Number(args.factor);
      if (!Number.isFinite(f) || f <= 0) throw new MediaError('video_edit speed: factor must be > 0', { code: 'bad_args' });
      return { args: ['-y', '-i', input, '-filter_complex',
        `[0:v]setpts=${(1 / f).toFixed(4)}*PTS[v];[0:a]atempo=${Math.min(2, Math.max(0.5, f))}[a]`,
        '-map', '[v]', '-map', '[a]', output], output };
    }
    case 'mute': {
      const input = need(args.inputPath, 'inputPath'); const output = out('.mp4');
      return { args: ['-y', '-i', input, '-c:v', 'copy', '-an', output], output };
    }
    case 'replace_audio': {
      const input = need(args.inputPath, 'inputPath');
      const audio = need(args.audioPath, 'audioPath'); const output = out('.mp4');
      return { args: ['-y', '-i', input, '-i', audio, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-shortest', output], output };
    }
    case 'slideshow': { // image(s) -> video, pairs with image_gen output
      const input = need(args.inputPath, 'inputPath'); const output = out('.mp4');
      return { args: ['-y', '-loop', '1', '-i', input, '-t', num(args.duration ?? 5, 'duration'),
        '-vf', `scale=${clampInt(args.width, 1280, 64, 3840)}:${clampInt(args.height, 720, 64, 2160)}:force_original_aspect_ratio=decrease,pad=${clampInt(args.width, 1280, 64, 3840)}:${clampInt(args.height, 720, 64, 2160)}:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p`,
        '-c:v', 'libx264', output], output };
    }
    default:
      throw new MediaError(`Unknown video_edit action: ${action}. Use trim|concat|extract_frames|thumbnail|gif|scale|crop|fps|speed|mute|replace_audio|slideshow`,
        { code: 'bad_args' });
  }
}

/* --------------------------------------------------------- tool definitions */
const str = (description) => ({ type: 'string', description });
const numT = (description) => ({ type: 'number', description });
const boolT = (description) => ({ type: 'boolean', description });
const commonImage = {
  provider: str('Force one provider: comfyui|sdwebui|cloudflare|pollinations|aihorde|venice|nanogpt|rembg|realesrgan'),
  model: str('Provider-specific model id (optional)'),
  adult: boolT('Adult content: routes ONLY to providers that allow it (local, AI Horde nsfw flag, Venice, NanoGPT). Never minors/non-consensual.'),
};
const TOOL_DEFINITIONS = [
  { type: 'function', function: { name: 'media_image_gen', description: 'Generate an image from a prompt. Free routes: Cloudflare FLUX, Pollinations keyless, AI Horde queue; local ComfyUI/SD WebUI if configured; Venice/NanoGPT paid. Returns saved file path.',
    parameters: { type: 'object', properties: { prompt: str('Image prompt'), negativePrompt: str('What to avoid'), width: numT('Width px'), height: numT('Height px'), seed: numT('Seed'), steps: numT('Sampling steps'), ...commonImage }, required: ['prompt'] } } },
  { type: 'function', function: { name: 'media_image_edit', description: 'Edit/transform an existing image (img2img) from imagePath or imageBase64.',
    parameters: { type: 'object', properties: { prompt: str('Edit instruction / target description'), imagePath: str('Local input image path'), imageBase64: str('Base64 input image'), strength: numT('Denoising strength 0-1'), consentAttested: boolT('Required true for adult edits: subject is an adult and consents'), ...commonImage }, required: ['prompt'] } } },
  { type: 'function', function: { name: 'media_inpaint', description: 'Inpaint the masked region of an image (maskPath/maskBase64, white = repaint).',
    parameters: { type: 'object', properties: { prompt: str('What to paint in the masked area'), imagePath: str('Local input image path'), imageBase64: str('Base64 input image'), maskPath: str('Local mask path'), maskBase64: str('Base64 mask'), consentAttested: boolT('Required true for adult edits'), ...commonImage }, required: ['prompt'] } } },
  { type: 'function', function: { name: 'media_upscale', description: 'Upscale an image (Real-ESRGAN local/SD WebUI/AI Horde post-processing/Venice).',
    parameters: { type: 'object', properties: { imagePath: str('Local input image path'), imageBase64: str('Base64 input image'), scale: numT('Upscale factor, e.g. 2 or 4'), ...commonImage }, required: [] } } },
  { type: 'function', function: { name: 'media_bg_remove', description: 'Remove image background -> transparent PNG (local rembg preferred).',
    parameters: { type: 'object', properties: { imagePath: str('Local input image path'), imageBase64: str('Base64 input image'), ...commonImage }, required: [] } } },
  { type: 'function', function: { name: 'media_video_gen', description: 'Generate a video from a prompt (local ComfyUI Wan/LTX workflow, or Venice/NanoGPT/Pollinations credit APIs). No truly free hosted video API exists; local GPU is the free route.',
    parameters: { type: 'object', properties: { prompt: str('Video prompt'), duration: numT('Seconds'), imagePath: str('Optional start-frame image (image-to-video)'), aspectRatio: str('e.g. 16:9'), ...commonImage }, required: ['prompt'] } } },
  { type: 'function', function: { name: 'media_video_edit', description: 'Edit video locally with ffmpeg: trim|concat|extract_frames|thumbnail|gif|scale|crop|fps|speed|mute|replace_audio|slideshow.',
    parameters: { type: 'object', properties: { action: str('trim|concat|extract_frames|thumbnail|gif|scale|crop|fps|speed|mute|replace_audio|slideshow'),
      inputPath: str('Local input video (or image for slideshow)'), inputs: { type: 'array', items: { type: 'string' }, description: 'concat inputs' },
      audioPath: str('replace_audio audio file'), start: numT('Start seconds'), end: numT('End seconds'), duration: numT('Duration seconds'),
      at: numT('thumbnail timestamp'), width: numT('Width'), height: numT('Height'), x: numT('crop x'), y: numT('crop y'),
      fps: numT('Frames per second'), factor: numT('speed factor') }, required: ['action'] } } },
  { type: 'function', function: { name: 'media_providers', description: 'List media providers: configured or not, operations, adult-allowed, free quota hints.',
    parameters: { type: 'object', properties: {} } } },
];
const TOOL_TO_OP = {
  media_image_gen: 'image_gen', media_image_edit: 'image_edit', media_inpaint: 'inpaint',
  media_upscale: 'upscale', media_bg_remove: 'bg_remove', media_video_gen: 'video_gen',
  media_video_edit: 'video_edit',
};
async function executeTool(client, name, args = {}, opts2 = {}) {
  if (name === 'media_providers') return { providers: client.providerStatus() };
  const op = TOOL_TO_OP[name];
  if (!op) throw new MediaError(`Unknown media tool: ${name}`, { code: 'bad_tool' });
  return client.run(op, args, opts2);
}

let defaultClient = null;
module.exports = {
  createMediaClient,
  get defaultClient() { if (!defaultClient) defaultClient = createMediaClient(); return defaultClient; },
  MediaError, PROVIDERS, OPS, DEFAULT_ORDER,
  assertPromptAllowed, buildFfmpegArgs, substituteVars, defaultComfyTxt2Img,
  TOOL_DEFINITIONS, TOOL_TO_OP, executeTool,
};
