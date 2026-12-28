'use strict';
/**
 * W Agent — local voice client (lib/voice-local.js)
 *
 * Self-hosted TTS/STT on Wali's own hardware: no hosted-provider content
 * filter, no per-character billing, no audio leaving the box. This module
 * is only an HTTP client for voice servers the operator runs; it bundles
 * no models and has ZERO npm dependencies (Node >= 18 global fetch).
 *
 * Providers (all optional, env-configured, tried in fallback order):
 *   kokoro  Kokoro-82M via Kokoro-FastAPI — OpenAI-compatible
 *           POST {KOKORO_BASE_URL}/audio/speech   (Apache-2.0, CPU, ~1-2GB)
 *           e.g. KOKORO_BASE_URL=http://localhost:8880/v1
 *   piper   Piper HTTP server — POST {PIPER_BASE_URL}/synthesize {text}
 *           -> WAV. Tiny/fast CPU (GPL-3.0 code, per-voice licences).
 *           e.g. PIPER_BASE_URL=http://localhost:5000
 *   qwen3   Qwen3-TTS behind an OpenAI-compatible wrapper —
 *           POST {QWEN_TTS_BASE_URL}/audio/speech (Apache-2.0, GPU for
 *           cloning; 0.6B/1.7B — does NOT fit beside the full stack on
 *           a 4GB host, see docs/UNLIMITED_STACK.md)
 *   whisper Whisper STT (faster-whisper-server / whisper.cpp wrapper /
 *           any OpenAI-compatible transcription endpoint) —
 *           POST {WHISPER_BASE_URL}/audio/transcriptions (multipart),
 *           falling back to whisper.cpp-style POST {base}/inference.
 *           e.g. WHISPER_BASE_URL=http://localhost:9000/v1
 *
 * Env:
 *   KOKORO_BASE_URL / PIPER_BASE_URL / QWEN_TTS_BASE_URL (alias
 *   QWEN3_TTS_BASE_URL) / WHISPER_BASE_URL
 *   KOKORO_API_KEY / PIPER_API_KEY / QWEN_TTS_API_KEY / WHISPER_API_KEY
 *     (optional bearer tokens if the local server sits behind auth)
 *   KOKORO_MODEL / QWEN_TTS_MODEL / WHISPER_MODEL
 *   VOICE_LOCAL_TTS_ORDER   e.g. "kokoro,piper,qwen3" (default below)
 *   VOICE_LOCAL_STT_ORDER   e.g. "whisper"
 *   VOICE_LOCAL_TIMEOUT_MS  per-attempt timeout (default 60000)
 *   VOICE_LOCAL_MAX_CHARS   hard cap per tts() call (default 5000)
 *   VOICE_LOCAL_CACHE       TTS cache entries, 0 = off (default 64)
 *
 * Security: base URLs come from env/operator config ONLY — never pass
 * user-supplied URLs here (that would be an SSRF hole). Voice cloning
 * (Qwen3 refAudio) requires explicit consent attestation, see tts().
 * Hosted-voice design/fallbacks live in docs/VOICE.md; this file is the
 * local, no-provider-filter leg of that stack.
 */
const crypto = require('crypto');

/* ---------------------------------------------------------------- errors */
class VoiceLocalError extends Error {
  constructor(message, { code = 'voice_local_error', provider = null, status = null, attempts = null } = {}) {
    super(message);
    this.name = 'VoiceLocalError';
    this.code = code;
    this.provider = provider;
    this.status = status;
    if (attempts) this.attempts = attempts;
  }
}

/* ---------------------------------------------------------------- helpers */
const TTS_PROVIDERS = ['kokoro', 'piper', 'qwen3'];
const STT_PROVIDERS = ['whisper'];
const DEFAULT_TTS_ORDER = ['kokoro', 'piper', 'qwen3']; // quality CPU -> tiny CPU -> GPU
const DEFAULT_STT_ORDER = ['whisper'];

/** Trim trailing slashes; strip embedded credentials for display. */
function normalizeBase(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (!/^https?:$/.test(u.protocol)) return null;
    return trimmed;
  } catch { return null; }
}
function displayBase(url) {
  if (!url) return null;
  try { const u = new URL(url); return `${u.protocol}//${u.host}${u.pathname.replace(/\/$/, '')}`; }
  catch { return null; }
}
function parseOrder(value, allowed, fallback) {
  if (!value) return [...fallback];
  const list = (Array.isArray(value) ? value : String(value).split(','))
    .map((s) => String(s).trim().toLowerCase())
    .filter((s, i, a) => allowed.includes(s) && a.indexOf(s) === i);
  return list.length ? list : [...fallback];
}
/** Split long text at sentence boundaries, each chunk <= maxChars. */
function chunkText(text, maxChars = 500) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const sentences = clean.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) || [clean];
  const chunks = [];
  let cur = '';
  const push = () => { if (cur.trim()) chunks.push(cur.trim()); cur = ''; };
  for (const s of sentences) {
    if (s.length > maxChars) { // one giant sentence: hard-split on spaces
      push();
      let rest = s.trim();
      while (rest.length > maxChars) {
        let cut = rest.lastIndexOf(' ', maxChars);
        if (cut < maxChars * 0.5) cut = maxChars;
        chunks.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      cur = rest;
    } else if ((cur + s).length > maxChars) { push(); cur = s; }
    else cur += s;
  }
  push();
  return chunks;
}
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/ogg', ogg: 'audio/ogg', flac: 'audio/flac', pcm: 'audio/pcm' };
function mimeFor(format, contentType) {
  if (contentType && /^audio\//.test(contentType)) return contentType.split(';')[0].trim();
  return MIME[format] || 'application/octet-stream';
}

/* ------------------------------------------------------- voice profiles */
/**
 * Named profiles -> per-provider voice + speed. A profile is a preference,
 * not a guarantee: if a provider lacks that voice the server default is
 * used (pass an explicit `voice` to override per call). "roast" is just a
 * faster, punchier delivery of whatever text the LLM produced — local
 * TTS has no provider filter, which is the point of this module.
 */
const VOICE_PROFILES = {
  default:  { speed: 1.0,  voices: { kokoro: 'af_heart',  piper: null,                      qwen3: null } },
  female:   { speed: 1.0,  voices: { kokoro: 'af_bella',  piper: 'en_US-amy-medium',       qwen3: null } },
  male:     { speed: 1.0,  voices: { kokoro: 'am_adam',   piper: 'en_US-ryan-high',        qwen3: null } },
  narrator: { speed: 0.92, voices: { kokoro: 'bm_george', piper: 'en_GB-alan-medium',      qwen3: null } },
  roast:    { speed: 1.12, voices: { kokoro: 'am_michael', piper: 'en_US-lessac-medium',   qwen3: null } },
  fast:     { speed: 1.25, voices: { kokoro: 'af_sky',    piper: 'en_US-lessac-medium',   qwen3: null } },
};

/* ---------------------------------------------------------------- client */
function configFromEnv(env = process.env) {
  return {
    kokoro:  { baseUrl: normalizeBase(env.KOKORO_BASE_URL), apiKey: env.KOKORO_API_KEY || null, model: env.KOKORO_MODEL || 'kokoro' },
    piper:   { baseUrl: normalizeBase(env.PIPER_BASE_URL), apiKey: env.PIPER_API_KEY || null, model: env.PIPER_MODEL || null },
    qwen3:   { baseUrl: normalizeBase(env.QWEN_TTS_BASE_URL || env.QWEN3_TTS_BASE_URL), apiKey: env.QWEN_TTS_API_KEY || env.QWEN3_TTS_API_KEY || null, model: env.QWEN_TTS_MODEL || env.QWEN3_TTS_MODEL || 'qwen3-tts' },
    whisper: { baseUrl: normalizeBase(env.WHISPER_BASE_URL), apiKey: env.WHISPER_API_KEY || null, model: env.WHISPER_MODEL || 'whisper-1' },
    ttsOrder: parseOrder(env.VOICE_LOCAL_TTS_ORDER, TTS_PROVIDERS, DEFAULT_TTS_ORDER),
    sttOrder: parseOrder(env.VOICE_LOCAL_STT_ORDER, STT_PROVIDERS, DEFAULT_STT_ORDER),
    timeoutMs: Math.max(1000, parseInt(env.VOICE_LOCAL_TIMEOUT_MS, 10) || 60000),
    maxChars: Math.max(100, parseInt(env.VOICE_LOCAL_MAX_CHARS, 10) || 5000),
    cacheSize: env.VOICE_LOCAL_CACHE === undefined ? 64 : Math.max(0, parseInt(env.VOICE_LOCAL_CACHE, 10) || 0),
  };
}

function createVoiceLocal(opts = {}) {
  const envCfg = configFromEnv(opts.env || process.env);
  const cfg = { ...envCfg, ...opts };
  for (const p of [...TTS_PROVIDERS, ...STT_PROVIDERS]) {
    cfg[p] = { ...envCfg[p], ...(opts[p] || {}) };
    if (opts[`${p}BaseUrl`]) cfg[p].baseUrl = normalizeBase(opts[`${p}BaseUrl`]);
    else cfg[p].baseUrl = normalizeBase(cfg[p].baseUrl);
  }
  cfg.ttsOrder = parseOrder(opts.ttsOrder || cfg.ttsOrder, TTS_PROVIDERS, DEFAULT_TTS_ORDER);
  cfg.sttOrder = parseOrder(opts.sttOrder || cfg.sttOrder, STT_PROVIDERS, DEFAULT_STT_ORDER);
  const fetchImpl = opts.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new VoiceLocalError('global fetch unavailable (need Node >= 18)', { code: 'no_fetch' });
  const cache = new Map(); // sha256 -> {audio, format, mime, provider, voice}

  const configured = (p) => Boolean(cfg[p] && cfg[p].baseUrl);
  function providers() {
    const one = (p, kind) => ({ provider: p, kind, configured: configured(p),
      baseUrl: displayBase(cfg[p].baseUrl), model: cfg[p].model || null });
    return { tts: cfg.ttsOrder.map((p) => one(p, 'tts')), stt: cfg.sttOrder.map((p) => one(p, 'stt')),
      profiles: Object.keys(VOICE_PROFILES) };
  }

  async function request(provider, path, init = {}, timeoutMs = cfg.timeoutMs) {
    const url = cfg[provider].baseUrl + path;
    const headers = { ...(init.headers || {}) };
    if (cfg[provider].apiKey) headers.Authorization = `Bearer ${cfg[provider].apiKey}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...init, headers, signal: ctrl.signal });
    } catch (err) {
      const timedOut = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      throw new VoiceLocalError(
        timedOut ? `${provider} timed out after ${timeoutMs}ms` : `${provider} unreachable: ${err && err.message}`,
        { code: timedOut ? 'timeout' : 'unreachable', provider });
    } finally { clearTimeout(timer); }
  }
  async function readError(provider, res) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch { /* ignore */ }
    return new VoiceLocalError(`${provider} HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
      { code: 'http_error', provider, status: res.status });
  }
  // Fall through on network/timeout/429/5xx (and 404 = wrong wrapper path);
  // a 400/422 is our request being wrong — surface it, don't mask it.
  const retryable = (err) => !err.status || err.status === 404 || err.status === 429 || err.status >= 500;

  /* -------------------------------------------------------------- health */
  const HEALTH_PATHS = {
    kokoro: ['/models', '/health', '/'],
    piper: ['/voices', '/health', '/'],
    qwen3: ['/models', '/health', '/'],
    whisper: ['/models', '/health', '/'],
  };
  async function healthOne(provider, timeoutMs = 4000) {
    if (!configured(provider)) return { provider, configured: false, ok: false, latencyMs: null, error: 'not configured' };
    const started = Date.now();
    let lastErr = null;
    for (const path of HEALTH_PATHS[provider]) {
      try {
        const res = await request(provider, path, { method: 'GET' }, timeoutMs);
        if (res.status < 500) { // any answer <500 proves the server is up
          try { await res.arrayBuffer(); } catch { /* drain best-effort */ }
          return { provider, configured: true, ok: true, latencyMs: Date.now() - started,
            baseUrl: displayBase(cfg[provider].baseUrl), probe: path, status: res.status };
        }
        lastErr = new VoiceLocalError(`${provider} HTTP ${res.status}`, { provider, status: res.status });
      } catch (err) { lastErr = err; if (err.code === 'timeout') break; }
    }
    return { provider, configured: true, ok: false, latencyMs: Date.now() - started,
      baseUrl: displayBase(cfg[provider].baseUrl), error: lastErr ? lastErr.message : 'unreachable' };
  }
  /** Never throws. {ok, tts:[...], stt:[...]} — ok = at least one of each configured kind is up. */
  async function health(opts2 = {}) {
    const names = [...new Set([...cfg.ttsOrder, ...cfg.sttOrder])];
    const results = await Promise.all(names.map((p) => healthOne(p, opts2.timeoutMs)));
    const byName = Object.fromEntries(results.map((r) => [r.provider, r]));
    const tts = cfg.ttsOrder.map((p) => byName[p]);
    const stt = cfg.sttOrder.map((p) => byName[p]);
    const anyUp = (list) => list.some((r) => r.ok);
    return { ok: anyUp(tts) || anyUp(stt), ttsOk: anyUp(tts), sttOk: anyUp(stt), tts, stt };
  }
  const status = () => ({ ...providers(), local: true, providerFilter: false });

  /* ----------------------------------------------------------------- TTS */
  async function ttsOnce(provider, { text, voice, format, speed, language, refAudio, refText }) {
    if (provider === 'piper') {
      // Piper http_server: POST /synthesize {text, voice?} -> WAV.
      // Some wrappers expose POST /api/tts instead; try it on 404.
      let res = await request(provider, '/synthesize', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, ...(voice ? { voice } : {}),
          ...(speed && speed !== 1 ? { length_scale: 1 / speed } : {}) }),
      });
      if (res.status === 404) {
        res = await request(provider, '/api/tts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, ...(voice ? { voice } : {}) }),
        });
      }
      if (!res.ok) throw await readError(provider, res);
      const audio = Buffer.from(await res.arrayBuffer());
      return { audio, format: 'wav', mime: mimeFor('wav', res.headers.get('content-type')) };
    }
    // kokoro / qwen3: OpenAI-compatible speech endpoint.
    const body = { model: cfg[provider].model, input: text, response_format: format,
      ...(voice ? { voice } : {}), ...(speed ? { speed } : {}),
      ...(language ? { language } : {}),
      ...(refAudio ? { ref_audio: refAudio, ...(refText ? { ref_text: refText } : {}) } : {}) };
    const res = await request(provider, '/audio/speech', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!res.ok) throw await readError(provider, res);
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new VoiceLocalError(`${provider} returned empty audio`, { code: 'empty_audio', provider });
    return { audio, format, mime: mimeFor(format, res.headers.get('content-type')) };
  }

  /**
   * tts({text, profile?, voice?, provider?, format='mp3', speed?, language?,
   *      refAudio?, refText?, consent?})
   * -> {audio:Buffer, format, mime, provider, voice, profile, chars, cached, attempts}
   * Long text is chunked at sentence boundaries and concatenated
   * (WAV: later chunks' 44-byte RIFF headers are stripped — best effort;
   * prefer mp3/opus for long text).
   */
  async function tts(input = {}) {
    const text = String(input.text || '').trim();
    if (!text) throw new VoiceLocalError('tts: text is required', { code: 'bad_request' });
    if (text.length > cfg.maxChars) {
      throw new VoiceLocalError(`tts: text ${text.length} chars exceeds VOICE_LOCAL_MAX_CHARS=${cfg.maxChars}`,
        { code: 'too_long' });
    }
    if (input.refAudio && input.consent !== true) {
      throw new VoiceLocalError(
        'tts: voice cloning (refAudio) requires consent:true — only Wali\'s own voice or a speaker with documented explicit consent',
        { code: 'consent_required' });
    }
    const profileName = VOICE_PROFILES[input.profile] ? input.profile : 'default';
    const profile = VOICE_PROFILES[profileName];
    const format = ['mp3', 'wav', 'opus', 'flac', 'pcm'].includes(input.format) ? input.format : 'mp3';
    const speed = Number(input.speed) > 0 ? Number(input.speed) : profile.speed;
    const order = input.provider
      ? parseOrder([input.provider], TTS_PROVIDERS, [])
      : cfg.ttsOrder.filter(configured);
    if (input.provider && !order.length) {
      throw new VoiceLocalError(`tts: unknown provider "${input.provider}"`, { code: 'bad_request' });
    }
    if (!order.length || (input.provider && !configured(order[0]))) {
      throw new VoiceLocalError(
        'tts: no local TTS provider configured (set KOKORO_BASE_URL, PIPER_BASE_URL or QWEN_TTS_BASE_URL)',
        { code: 'not_configured' });
    }

    const cacheKey = crypto.createHash('sha256')
      .update(JSON.stringify([text, profileName, input.voice || '', format, speed, order.join(',')]))
      .digest('hex');
    if (cfg.cacheSize > 0 && !input.refAudio && cache.has(cacheKey)) {
      const hit = cache.get(cacheKey);
      cache.delete(cacheKey); cache.set(cacheKey, hit); // LRU touch
      return { ...hit, cached: true, attempts: [] };
    }

    const chunks = chunkText(text, input.chunkChars || 500);
    const attempts = [];
    let lastErr = null;
    for (const provider of order) {
      if (!configured(provider)) { attempts.push({ provider, ok: false, error: 'not configured' }); continue; }
      const voice = input.voice || profile.voices[provider] || undefined;
      try {
        const parts = [];
        let mime = null; let outFormat = format;
        for (const chunk of chunks) {
          const part = await ttsOnce(provider, { text: chunk, voice, format, speed,
            language: input.language, refAudio: input.refAudio, refText: input.refText });
          parts.push(part.audio); mime = part.mime; outFormat = part.format;
        }
        let audio;
        if (parts.length === 1) audio = parts[0];
        else if (outFormat === 'wav') {
          audio = Buffer.concat([parts[0], ...parts.slice(1).map((b) =>
            (b.length > 44 && b.toString('ascii', 0, 4) === 'RIFF' ? b.subarray(44) : b))]);
        } else audio = Buffer.concat(parts);
        attempts.push({ provider, ok: true });
        const result = { audio, format: outFormat, mime, provider, voice: voice || null,
          profile: profileName, chars: text.length, chunks: chunks.length, cached: false, attempts };
        if (cfg.cacheSize > 0 && !input.refAudio) {
          cache.set(cacheKey, result);
          while (cache.size > cfg.cacheSize) cache.delete(cache.keys().next().value);
        }
        return result;
      } catch (err) {
        lastErr = err;
        attempts.push({ provider, ok: false, error: err.message, status: err.status || null });
        if (!retryable(err)) break;
      }
    }
    throw new VoiceLocalError(`tts: all local providers failed (${attempts.map((a) => a.provider).join(', ')})`,
      { code: 'all_failed', provider: lastErr && lastErr.provider, status: lastErr && lastErr.status, attempts });
  }

  /* ----------------------------------------------------------------- STT */
  /**
   * stt({audio:Buffer|Uint8Array, filename?, mime?, language?, provider?, model?})
   * -> {text, language, provider, segments?, attempts}
   */
  async function stt(input = {}) {
    const audio = input.audio ? Buffer.from(input.audio) : null;
    if (!audio || !audio.length) throw new VoiceLocalError('stt: audio buffer is required', { code: 'bad_request' });
    const order = input.provider
      ? parseOrder([input.provider], STT_PROVIDERS, [])
      : cfg.sttOrder.filter(configured);
    if (!order.length || (input.provider && !configured(order[0]))) {
      throw new VoiceLocalError('stt: no local STT provider configured (set WHISPER_BASE_URL)',
        { code: 'not_configured' });
    }
    const filename = input.filename || 'audio.wav';
    const mime = input.mime || 'audio/wav';
    const attempts = [];
    let lastErr = null;
    for (const provider of order) {
      try {
        const form = new FormData();
        form.append('file', new Blob([audio], { type: mime }), filename);
        form.append('model', input.model || cfg[provider].model || 'whisper-1');
        if (input.language) form.append('language', input.language);
        form.append('response_format', 'json');
        let res = await request(provider, '/audio/transcriptions', { method: 'POST', body: form });
        if (res.status === 404) { // whisper.cpp server shape
          const form2 = new FormData();
          form2.append('file', new Blob([audio], { type: mime }), filename);
          if (input.language) form2.append('language', input.language);
          form2.append('response_format', 'json');
          res = await request(provider, '/inference', { method: 'POST', body: form2 });
        }
        if (!res.ok) throw await readError(provider, res);
        const data = await res.json().catch(() => null);
        const text = data && (data.text || data.transcription);
        if (typeof text !== 'string') {
          throw new VoiceLocalError(`${provider} returned no transcript text`, { code: 'bad_response', provider });
        }
        attempts.push({ provider, ok: true });
        return { text: text.trim(), language: (data && data.language) || input.language || null,
          provider, segments: (data && data.segments) || undefined, attempts };
      } catch (err) {
        lastErr = err;
        attempts.push({ provider, ok: false, error: err.message, status: err.status || null });
        if (!retryable(err)) break;
      }
    }
    throw new VoiceLocalError('stt: all local providers failed',
      { code: 'all_failed', provider: lastErr && lastErr.provider, status: lastErr && lastErr.status, attempts });
  }

  /** List voices from a provider when it supports it; never throws. */
  async function voices(provider) {
    const names = provider ? [provider] : cfg.ttsOrder.filter(configured);
    const out = {};
    for (const p of names) {
      if (!configured(p)) { out[p] = { configured: false, voices: [] }; continue; }
      try {
        const path = p === 'piper' ? '/voices' : '/audio/voices';
        const res = await request(p, path, { method: 'GET' }, 4000);
        if (!res.ok) { out[p] = { configured: true, voices: [], error: `HTTP ${res.status}` }; continue; }
        const data = await res.json().catch(() => null);
        const list = Array.isArray(data) ? data : (data && (data.voices || data.data)) || [];
        out[p] = { configured: true, voices: list.map((v) => (typeof v === 'string' ? v : v.id || v.name || v)) };
      } catch (err) { out[p] = { configured: true, voices: [], error: err.message }; }
    }
    return out;
  }

  return { tts, stt, health, status, providers, voices, config: cfg };
}

/* ------------------------------------------------------- env singleton */
let singleton = null;
const envClient = () => (singleton || (singleton = createVoiceLocal()));

module.exports = {
  createVoiceLocal,
  VoiceLocalError,
  VOICE_PROFILES,
  tts: (input) => envClient().tts(input),
  stt: (input) => envClient().stt(input),
  health: (opts) => envClient().health(opts),
  status: () => envClient().status(),
  voices: (provider) => envClient().voices(provider),
  _internals: { normalizeBase, displayBase, parseOrder, chunkText, configFromEnv,
    TTS_PROVIDERS, STT_PROVIDERS, DEFAULT_TTS_ORDER, DEFAULT_STT_ORDER },
};
