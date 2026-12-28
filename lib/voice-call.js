'use strict';
/**
 * W Agent — LIVE VOICE CALL (lib/voice-call.js)
 *
 * "Agent can call, mute/unmute like Muse": a full-duplex voice-call session
 * layer on top of docs/VOICE.md providers + lib/voice-local.js (Kokoro/Piper)
 * + lib/realtime.js transport conventions. Core owns server.js/public/;
 * this module is transport-agnostic and zero-dependency (uses `ws` only if
 * already installed, else realtime.js's raw RFC 6455 fallback).
 *
 * Pipeline:  mic PCM16/opus frames (WS binary)
 *   -> VAD (energy + hangover) -> STT hook
 *        Deepgram streaming WS  |  Groq Whisper chunked (WAV upload)
 *        | voice-local Whisper | any injected opts.stt
 *   -> final transcript -> LLM hook (token stream callback / async iterable)
 *   -> sentence splitter -> TTS hook per sentence
 *        ElevenLabs Flash | Cartesia Sonic ("Kartesia") | Kokoro via
 *        voice-local | any injected opts.tts
 *   -> binary audio frames back, jitter-buffered client playback.
 * Barge-in: user speech (VAD) while agent is speaking cancels the current
 * LLM/TTS generation (AbortSignal + generation id) and tells the client to
 * flush playback immediately.
 *
 * Honest transport choice (see docs/VOICE_CALL.md): WebSocket, not WebRTC.
 * WS/TCP head-of-line blocking hurts on lossy links and there is no built-in
 * AEC/jitter/Opus negotiation — the browser's getUserMedia AEC + our jitter
 * buffer cover the common case, and WS works through Render/VPS/Caddy with
 * no TURN/STUN/UDP. WebRTC (LiveKit/Daily/self-host mediasoup) is the upgrade
 * path if multi-party or phone-grade loss resilience is ever needed.
 *
 * Security: keys server-side only (env), verifyToken gate in attach(),
 * recording OFF unless explicit consent, consent revocation wipes buffers,
 * transcript/audio never logged by this module.
 */
const crypto = require('crypto');
const { EventEmitter } = require('events');

let WS = null;
try { WS = require('ws'); } catch { WS = null; }

/* ------------------------------------------------------------------ errors */
class VoiceCallError extends Error {
  constructor(message, { code = 'voice_call_error' } = {}) {
    super(message); this.name = 'VoiceCallError'; this.code = code;
  }
}
const id = (n = 12) => crypto.randomBytes(n).toString('base64url');
const now = () => Date.now();
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ------------------------------------------------------------ state machine */
const STATES = ['idle', 'connecting', 'live', 'muted', 'on-hold', 'ended'];
/** Allowed transitions. `muted` is a first-class state (like Muse's call UI)
 *  but the pre-mute state is remembered so unmute returns correctly. */
const TRANSITIONS = {
  idle:       ['connecting', 'ended'],
  connecting: ['live', 'muted', 'on-hold', 'ended'],
  live:       ['muted', 'on-hold', 'connecting', 'ended'], // connecting = reconnect
  muted:      ['live', 'on-hold', 'connecting', 'ended'],
  'on-hold':  ['live', 'muted', 'connecting', 'ended'],
  ended:      [],
};
const canTransition = (from, to) => Boolean(TRANSITIONS[from] && TRANSITIONS[from].includes(to));

/* ----------------------------------------------------------- voice profiles */
/**
 * Selection profiles. Hosted voice IDs are account-specific, so they come
 * from env (ELEVENLABS_VOICE_ID / CARTESIA_VOICE_ID / DEEPGRAM_TTS_MODEL);
 * Kokoro names mirror lib/voice-local.js VOICE_PROFILES. A profile is a
 * preference — a provider without that voice falls back to its default.
 */
const VOICE_PROFILES = {
  default:  { label: 'Default',  speed: 1.0,  kokoro: 'af_heart',   deepgram: 'aura-2-thalia-en', elevenlabs: null, cartesia: null },
  female:   { label: 'Female',   speed: 1.0,  kokoro: 'af_bella',   deepgram: 'aura-2-thalia-en', elevenlabs: null, cartesia: null },
  male:     { label: 'Male',     speed: 1.0,  kokoro: 'am_adam',    deepgram: null,               elevenlabs: null, cartesia: null },
  narrator: { label: 'Narrator', speed: 0.92, kokoro: 'bm_george',  deepgram: null,               elevenlabs: null, cartesia: null },
  roast:    { label: 'Roast',    speed: 1.12, kokoro: 'am_michael', deepgram: null,               elevenlabs: null, cartesia: null },
  fast:     { label: 'Fast',     speed: 1.25, kokoro: 'af_sky',     deepgram: null,               elevenlabs: null, cartesia: null },
};

/* ------------------------------------------------------------- latency plan */
/** Mouth-to-ear budget (ms). Targets, not guarantees — see docs. */
const LATENCY_BUDGET = {
  captureFrameMs: 20,       // client worklet frame
  uplinkMs: 60,             // WS to VPS/Render (Nigeria->EU/US varies)
  vadEndpointMs: 350,       // silence hangover before finalising utterance
  sttFinalMs: 300,          // Deepgram streaming final after endpoint
  llmFirstTokenMs: 600,     // router-dependent; sentence streaming hides rest
  ttsFirstAudioMs: 250,     // Cartesia/ElevenLabs Flash; Kokoro CPU slower
  jitterBufferMs: 120,      // client playback cushion
  totalTargetMs: 1500,      // user stops talking -> agent audio starts
};

/* ------------------------------------------------------------------- config */
function configFromEnv(env = process.env) {
  const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
  return {
    sampleRate: int(env.VOICE_CALL_SAMPLE_RATE, 16000),
    frameMs: int(env.VOICE_CALL_FRAME_MS, 20),
    vadThresholdDb: Number(env.VOICE_CALL_VAD_DB) || -45,   // RMS dBFS speech gate
    vadHangoverMs: int(env.VOICE_CALL_VAD_HANGOVER_MS, 350),
    vadMinSpeechMs: int(env.VOICE_CALL_VAD_MIN_SPEECH_MS, 120),
    bargeIn: env.VOICE_CALL_BARGE_IN !== '0',
    jitterBufferMs: int(env.VOICE_CALL_JITTER_MS, LATENCY_BUDGET.jitterBufferMs),
    maxCallMs: int(env.VOICE_CALL_MAX_MS, 60 * 60 * 1000),
    reconnectGraceMs: int(env.VOICE_CALL_RECONNECT_GRACE_MS, 60000),
    maxConcurrent: int(env.VOICE_CALL_MAX_CONCURRENT, 4),
    maxRecordingBytes: int(env.VOICE_CALL_MAX_RECORDING_BYTES, 32 * 1024 * 1024),
    sttProvider: (env.VOICE_CALL_STT || 'auto').toLowerCase(),   // auto|deepgram|groq|local
    ttsProvider: (env.VOICE_CALL_TTS || 'auto').toLowerCase(),   // auto|elevenlabs|cartesia|kartesia|kokoro|local
    defaultVoice: VOICE_PROFILES[env.VOICE_CALL_VOICE] ? env.VOICE_CALL_VOICE : 'default',
    deepgramApiKey: env.DEEPGRAM_API_KEY || null,
    groqApiKey: env.GROQ_API_KEY || null,
    elevenLabsApiKey: env.ELEVENLABS_API_KEY || null,
    elevenLabsVoiceId: env.ELEVENLABS_VOICE_ID || null,
    cartesiaApiKey: env.CARTESIA_API_KEY || env.KARTESIA_API_KEY || null,
    cartesiaVoiceId: env.CARTESIA_VOICE_ID || env.KARTESIA_VOICE_ID || null,
  };
}

/* -------------------------------------------------------------- PCM helpers */
function floatToPcm16(floats) {
  const buf = Buffer.alloc(floats.length * 2);
  for (let i = 0; i < floats.length; i++) {
    buf.writeInt16LE(Math.round(clamp(floats[i], -1, 1) * 32767), i * 2);
  }
  return buf;
}
function pcm16ToFloat(buf) {
  const n = Math.floor(buf.length / 2); const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}
/** RMS level in dBFS (-Infinity for silence/empty). */
function rmsDb(pcm) {
  if (!pcm || pcm.length < 2) return -Infinity;
  let sum = 0; const n = Math.floor(pcm.length / 2);
  for (let i = 0; i < n; i++) { const s = pcm.readInt16LE(i * 2) / 32768; sum += s * s; }
  const rms = Math.sqrt(sum / n);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}
function pcm16ToWav(pcm, sampleRate = 16000, channels = 1) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22); head.writeUInt32LE(sampleRate, 24);
  head.writeUInt32LE(sampleRate * channels * 2, 28); head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/* -------------------------------------------------------- binary wire frame */
/**
 * 16-byte header + payload. Codecs: 1=pcm16le, 2=opus, 3=mp3, 4=wav.
 * flags bit0 = final chunk of an utterance, bit1 = agent audio.
 */
const CODECS = { pcm16: 1, opus: 2, mp3: 3, wav: 4 };
const CODEC_NAMES = Object.fromEntries(Object.entries(CODECS).map(([k, v]) => [v, k]));
function encodeAudioFrame({ codec = 'pcm16', seq = 0, tsMs = 0, sampleRate = 16000, final = false, agent = false, payload }) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  const head = Buffer.alloc(16);
  head[0] = 1; head[1] = CODECS[codec] || 1;
  head[2] = (final ? 1 : 0) | (agent ? 2 : 0); head[3] = 0;
  head.writeUInt32LE(seq >>> 0, 4);
  head.writeUInt32LE(tsMs >>> 0, 8);
  head.writeUInt32LE(sampleRate >>> 0, 12);
  return Buffer.concat([head, body]);
}
function decodeAudioFrame(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < 16 || b[0] !== 1) {
    // Tolerate raw PCM from a minimal client: treat whole buffer as pcm16.
    return { codec: 'pcm16', seq: null, tsMs: null, sampleRate: 16000, final: false, agent: false, payload: b, raw: true };
  }
  return {
    codec: CODEC_NAMES[b[1]] || 'pcm16', seq: b.readUInt32LE(4), tsMs: b.readUInt32LE(8),
    sampleRate: b.readUInt32LE(12) || 16000, final: Boolean(b[2] & 1), agent: Boolean(b[2] & 2),
    payload: b.subarray(16), raw: false,
  };
}

/* ---------------------------------------------------------------------- VAD */
/**
 * Energy VAD with hangover. feed(pcm, tsMs) -> events array drawn from
 * 'speech_start' | 'speech' | 'speech_end'. Not ML VAD (no Silero): loud
 * noise above threshold counts as speech — threshold is tunable and the
 * browser's noiseSuppression helps. Honest limit, documented.
 */
class Vad {
  constructor({ thresholdDb = -45, hangoverMs = 350, minSpeechMs = 120, frameMs = 20 } = {}) {
    this.thresholdDb = thresholdDb; this.hangoverMs = hangoverMs;
    this.minSpeechMs = minSpeechMs; this.frameMs = frameMs;
    this.speaking = false; this.speechMs = 0; this.silenceMs = 0; this.lastDb = -Infinity;
  }
  feed(pcm, frameMs) {
    const ms = frameMs || this.frameMs;
    this.lastDb = rmsDb(pcm);
    const loud = this.lastDb >= this.thresholdDb;
    const events = [];
    if (loud) {
      this.silenceMs = 0; this.speechMs += ms;
      if (!this.speaking && this.speechMs >= this.minSpeechMs) {
        this.speaking = true; events.push('speech_start');
      } else if (this.speaking) events.push('speech');
    } else if (this.speaking) {
      this.silenceMs += ms;
      if (this.silenceMs >= this.hangoverMs) {
        this.speaking = false; this.speechMs = 0; this.silenceMs = 0;
        events.push('speech_end');
      }
    } else { this.speechMs = 0; }
    return events;
  }
  reset() { this.speaking = false; this.speechMs = 0; this.silenceMs = 0; }
}

/* ------------------------------------------------------------- jitter buffer */
/** Seq-ordered playback cushion: push frames, pop those due after targetMs. */
class JitterBuffer {
  constructor({ targetMs = 120, maxFrames = 250 } = {}) {
    this.targetMs = targetMs; this.maxFrames = maxFrames;
    this.frames = new Map(); this.nextSeq = null; this.stats = { pushed: 0, popped: 0, droppedLate: 0, droppedOverflow: 0, gaps: 0 };
  }
  push(frame, arrivedMs = now()) {
    this.stats.pushed++;
    if (frame.seq != null && this.nextSeq != null && this.stats.popped > 0 && frame.seq < this.nextSeq) { this.stats.droppedLate++; return false; }
    if (this.frames.size >= this.maxFrames) { this.stats.droppedOverflow++; return false; }
    const key = frame.seq != null ? frame.seq : `t${arrivedMs}-${this.stats.pushed}`;
    this.frames.set(key, { ...frame, arrivedMs });
    // Before first pop, out-of-order arrivals lower the start seq.
    if (frame.seq != null && (this.nextSeq == null
      || (this.stats.popped === 0 && frame.seq < this.nextSeq))) this.nextSeq = frame.seq;
    return true;
  }
  /** Frames ready to play at atMs: in seq order, held >= targetMs, gap-tolerant. */
  popDue(atMs = now()) {
    const due = [...this.frames.values()]
      .filter((f) => atMs - f.arrivedMs >= this.targetMs)
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    for (const f of due) {
      this.frames.delete(f.seq != null ? f.seq : [...this.frames.entries()].find(([, v]) => v === f)[0]);
      if (f.seq != null) {
        if (this.nextSeq != null && f.seq > this.nextSeq) this.stats.gaps += f.seq - this.nextSeq;
        this.nextSeq = f.seq + 1;
      }
      this.stats.popped++;
    }
    return due;
  }
  clear() { this.frames.clear(); this.nextSeq = null; }
  get size() { return this.frames.size; }
}

/* --------------------------------------------------------- sentence splitter */
/** Streaming LLM tokens -> speakable sentences (TTS starts on sentence 1). */
class SentenceSplitter {
  constructor({ minChars = 8, maxChars = 280 } = {}) {
    this.buf = ''; this.minChars = minChars; this.maxChars = maxChars;
  }
  push(token) {
    this.buf += String(token || '');
    const out = [];
    let pending = ''; // short sentences ("Yes.") merge with the next one
    for (;;) {
      const m = this.buf.match(/^([\s\S]*?[.!?…]+["')\]]*)(\s+|$)/);
      if (m) {
        pending = pending ? `${pending} ${m[1].trim()}` : m[1].trim();
        this.buf = this.buf.slice(m[0].length);
        if (pending.length >= this.minChars) { out.push(pending); pending = ''; }
        continue;
      }
      if (pending) { this.buf = `${pending} ${this.buf}`.trim(); pending = ''; }
      if (this.buf.length >= this.maxChars) { // no punctuation: cut at a space
        let cut = this.buf.lastIndexOf(' ', this.maxChars);
        if (cut < this.maxChars * 0.5) cut = this.maxChars;
        out.push(this.buf.slice(0, cut).trim()); this.buf = this.buf.slice(cut).trimStart(); continue;
      }
      break;
    }
    if (pending) this.buf = pending;
    return out.filter(Boolean);
  }
  flush() { const rest = this.buf.trim(); this.buf = ''; return rest ? [rest] : []; }
}
function splitSentences(text) {
  const s = new SentenceSplitter({ minChars: 1 });
  return [...s.push(String(text || '')), ...s.flush()];
}

/* ------------------------------------------------------------- latency marks */
class LatencyTracker {
  constructor(budget = LATENCY_BUDGET) { this.budget = budget; this.turns = []; this.current = null; }
  mark(stage, atMs = now()) {
    if (!this.current || stage === 'user_speech_end') this.current = { marks: {} };
    this.current.marks[stage] = atMs;
    if (stage === 'agent_audio_first') {
      const m = this.current.marks;
      this.current.totalMs = m.user_speech_end != null ? atMs - m.user_speech_end : null;
      this.current.withinBudget = this.current.totalMs != null
        ? this.current.totalMs <= this.budget.totalTargetMs : null;
      this.turns.push(this.current); this.current = null;
      if (this.turns.length > 100) this.turns.shift();
    }
    return this.current;
  }
  summary() {
    const totals = this.turns.map((t) => t.totalMs).filter((v) => v != null);
    if (!totals.length) return { turns: 0, avgMs: null, p95Ms: null, budgetMs: this.budget.totalTargetMs };
    const sorted = [...totals].sort((a, b) => a - b);
    return {
      turns: totals.length,
      avgMs: Math.round(totals.reduce((a, b) => a + b, 0) / totals.length),
      p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
      budgetMs: this.budget.totalTargetMs,
    };
  }
}

/* -------------------------------------------------------------- STT adapters */
/**
 * STT hook contract (inject any object with this shape as opts.stt):
 *   start({onPartial(text), onFinal(text), onError(err), sampleRate})
 *   send(pcmBuffer)   // gated mic audio, pcm16le mono
 *   flush()           // utterance ended (VAD endpoint) — finalise now
 *   stop()
 */
function createDeepgramStt({ apiKey, model = 'nova-3', language, WebSocketImpl } = {}) {
  if (!apiKey) throw new VoiceCallError('Deepgram STT: DEEPGRAM_API_KEY missing', { code: 'not_configured' });
  let ws = null; let cbs = {};
  return {
    provider: 'deepgram-streaming',
    start(cb = {}) {
      cbs = cb;
      const Impl = WebSocketImpl || WS || globalThis.WebSocket;
      if (!Impl) throw new VoiceCallError('Deepgram STT: no WebSocket implementation (install ws)', { code: 'no_ws' });
      const q = new URLSearchParams({
        model, encoding: 'linear16', sample_rate: String(cb.sampleRate || 16000),
        channels: '1', interim_results: 'true', smart_format: 'true',
        endpointing: '300', utterance_end_ms: '1000', vad_events: 'true',
        ...(language ? { language } : {}),
      });
      const url = `wss://api.deepgram.com/v1/listen?${q}`;
      // ws pkg takes headers; browser-style WebSocket takes subprotocols.
      ws = Impl === WS
        ? new Impl(url, { headers: { Authorization: `Token ${apiKey}` } })
        : new Impl(url, ['token', apiKey]);
      const onMsg = (data) => {
        let msg; try { msg = JSON.parse(String(data)); } catch { return; }
        const alt = msg.channel && msg.channel.alternatives && msg.channel.alternatives[0];
        const text = alt && alt.transcript ? alt.transcript.trim() : '';
        if (!text) return;
        if (msg.is_final || msg.speech_final) { if (cbs.onFinal) cbs.onFinal(text); }
        else if (cbs.onPartial) cbs.onPartial(text);
      };
      if (typeof ws.on === 'function') {
        ws.on('message', onMsg);
        ws.on('error', (e) => cbs.onError && cbs.onError(e));
      } else {
        ws.onmessage = (e) => onMsg(e.data);
        ws.onerror = (e) => cbs.onError && cbs.onError(e);
      }
      return this;
    },
    send(pcm) { if (ws && ws.readyState === 1) ws.send(pcm); },
    flush() { // Deepgram: Finalize asks for a final result for buffered audio
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'Finalize' }));
    },
    stop() {
      if (!ws) return;
      try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'CloseStream' })); } catch { /* gone */ }
      try { ws.close(); } catch { /* gone */ }
      ws = null;
    },
  };
}

/** Groq Whisper is batch-only: buffer the utterance, upload WAV on flush. */
function createGroqChunkedStt({ apiKey, model = 'whisper-large-v3-turbo', language, fetchImpl, sampleRate = 16000, minBytes = 3200 } = {}) {
  if (!apiKey) throw new VoiceCallError('Groq STT: GROQ_API_KEY missing', { code: 'not_configured' });
  const doFetch = fetchImpl || globalThis.fetch;
  let chunks = []; let bytes = 0; let cbs = {}; let stopped = false;
  async function transcribe() {
    if (bytes < minBytes) { chunks = []; bytes = 0; return; } // <0.1s: click/noise
    const pcm = Buffer.concat(chunks); chunks = []; bytes = 0;
    try {
      const form = new FormData();
      form.append('file', new Blob([pcm16ToWav(pcm, sampleRate)], { type: 'audio/wav' }), 'utterance.wav');
      form.append('model', model);
      if (language) form.append('language', language);
      form.append('response_format', 'json');
      const res = await doFetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form,
      });
      if (!res.ok) throw new VoiceCallError(`Groq STT HTTP ${res.status}`, { code: 'http_error' });
      const data = await res.json();
      const text = String((data && data.text) || '').trim();
      if (text && !stopped && cbs.onFinal) cbs.onFinal(text);
    } catch (err) { if (cbs.onError) cbs.onError(err); }
  }
  return {
    provider: 'groq-whisper-chunked',
    start(cb = {}) { cbs = cb; stopped = false; return this; },
    send(pcm) { chunks.push(Buffer.from(pcm)); bytes += pcm.length; },
    flush() { return transcribe(); },
    stop() { stopped = true; chunks = []; bytes = 0; },
  };
}

/** voice-local Whisper leg (self-host, no provider filter). */
function createLocalStt(voiceLocal, { sampleRate = 16000 } = {}) {
  let chunks = []; let cbs = {}; let stopped = false;
  return {
    provider: 'local-whisper',
    start(cb = {}) { cbs = cb; stopped = false; return this; },
    send(pcm) { chunks.push(Buffer.from(pcm)); },
    async flush() {
      if (!chunks.length) return;
      const pcm = Buffer.concat(chunks); chunks = [];
      try {
        const out = await voiceLocal.stt({ audio: pcm16ToWav(pcm, sampleRate), mime: 'audio/wav' });
        if (out.text && !stopped && cbs.onFinal) cbs.onFinal(out.text);
      } catch (err) { if (cbs.onError) cbs.onError(err); }
    },
    stop() { stopped = true; chunks = []; },
  };
}

/* -------------------------------------------------------------- TTS adapters */
/**
 * TTS hook contract: async tts({text, profile, voice, speed, signal})
 *   -> {audio:Buffer, format:'mp3'|'wav'|'opus'|'pcm16', provider, sampleRate?}
 * Called once per sentence by the session (sentence streaming).
 */
function createElevenLabsTts({ apiKey, voiceId, modelId = 'eleven_flash_v2_5', fetchImpl } = {}) {
  if (!apiKey) throw new VoiceCallError('ElevenLabs TTS: ELEVENLABS_API_KEY missing', { code: 'not_configured' });
  const doFetch = fetchImpl || globalThis.fetch;
  return async function elevenLabsTts({ text, voice, signal } = {}) {
    const vid = voice || voiceId;
    if (!vid) throw new VoiceCallError('ElevenLabs TTS: set ELEVENLABS_VOICE_ID', { code: 'not_configured' });
    const res = await doFetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(vid)}/stream?output_format=mp3_22050_32`,
      { method: 'POST', signal, headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model_id: modelId }) });
    if (!res.ok) throw new VoiceCallError(`ElevenLabs TTS HTTP ${res.status}`, { code: 'http_error' });
    return { audio: Buffer.from(await res.arrayBuffer()), format: 'mp3', provider: 'elevenlabs-flash', sampleRate: 22050 };
  };
}
function createCartesiaTts({ apiKey, voiceId, modelId = 'sonic-3', fetchImpl, version = '2025-04-16' } = {}) {
  if (!apiKey) throw new VoiceCallError('Cartesia TTS: CARTESIA_API_KEY missing', { code: 'not_configured' });
  const doFetch = fetchImpl || globalThis.fetch;
  return async function cartesiaTts({ text, voice, speed, signal } = {}) {
    const vid = voice || voiceId;
    if (!vid) throw new VoiceCallError('Cartesia TTS: set CARTESIA_VOICE_ID', { code: 'not_configured' });
    const res = await doFetch('https://api.cartesia.ai/tts/bytes', {
      method: 'POST', signal,
      headers: { 'X-API-Key': apiKey, 'Cartesia-Version': version, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_id: modelId, transcript: text, language: 'en',
        voice: { mode: 'id', id: vid },
        output_format: { container: 'raw', encoding: 'pcm_s16le', sample_rate: 22050 },
        ...(speed && speed !== 1 ? { speed } : {}),
      }),
    });
    if (!res.ok) throw new VoiceCallError(`Cartesia TTS HTTP ${res.status}`, { code: 'http_error' });
    return { audio: Buffer.from(await res.arrayBuffer()), format: 'pcm16', provider: 'cartesia-sonic', sampleRate: 22050 };
  };
}
const createKartesiaTts = createCartesiaTts; // Wali's spelling, same provider
/** Kokoro/Piper/Qwen3 via lib/voice-local.js — format pcm keeps playback simple. */
function createLocalTts(voiceLocal) {
  return async function localTts({ text, profile, voice, speed } = {}) {
    const out = await voiceLocal.tts({ text, profile, voice, speed, format: 'pcm' });
    return { audio: out.audio, format: out.format === 'pcm' ? 'pcm16' : out.format,
      provider: `local-${out.provider}`, sampleRate: 24000 };
  };
}

/** Pick hooks from env when core injects none. Returns {stt, tts, notes}. */
function defaultPipeline(cfg, { voiceLocal = null, fetchImpl } = {}) {
  const notes = [];
  let stt = null; let tts = null;
  // voice-local module is always requireable; only use it if a server is
  // actually configured (injected test doubles without status() count as on).
  let localTtsOn = false; let localSttOn = false;
  if (voiceLocal) {
    try {
      const st = typeof voiceLocal.status === 'function' ? voiceLocal.status() : null;
      localTtsOn = st ? st.tts.some((p) => p.configured) : typeof voiceLocal.tts === 'function';
      localSttOn = st ? st.stt.some((p) => p.configured) : typeof voiceLocal.stt === 'function';
    } catch { localTtsOn = localSttOn = false; }
  }
  const wantStt = cfg.sttProvider;
  if ((wantStt === 'auto' || wantStt === 'deepgram') && cfg.deepgramApiKey) stt = createDeepgramStt({ apiKey: cfg.deepgramApiKey });
  else if ((wantStt === 'auto' || wantStt === 'groq') && cfg.groqApiKey) stt = createGroqChunkedStt({ apiKey: cfg.groqApiKey, fetchImpl });
  else if (localSttOn) stt = createLocalStt(voiceLocal);
  if (!stt) notes.push('no STT configured (DEEPGRAM_API_KEY | GROQ_API_KEY | WHISPER_BASE_URL)');
  const wantTts = cfg.ttsProvider;
  if ((wantTts === 'auto' || wantTts === 'cartesia' || wantTts === 'kartesia') && cfg.cartesiaApiKey && cfg.cartesiaVoiceId) {
    tts = createCartesiaTts({ apiKey: cfg.cartesiaApiKey, voiceId: cfg.cartesiaVoiceId, fetchImpl });
  } else if ((wantTts === 'auto' || wantTts === 'elevenlabs') && cfg.elevenLabsApiKey && cfg.elevenLabsVoiceId) {
    tts = createElevenLabsTts({ apiKey: cfg.elevenLabsApiKey, voiceId: cfg.elevenLabsVoiceId, fetchImpl });
  } else if (localTtsOn) tts = createLocalTts(voiceLocal);
  if (!tts) notes.push('no TTS configured (CARTESIA_* | ELEVENLABS_* | KOKORO_BASE_URL)');
  return { stt, tts, notes };
}

/* --------------------------------------------------------------- CallSession */
/**
 * One call. Events: state, transcript, agent_speaking, audio (encoded frame
 * Buffer for the client), interrupted, error, ended, consent, timer.
 * opts: {id, userId, voice, mode:'open'|'ptt', recordingConsent, cfg, env,
 *        stt, tts, llm, voiceLocal, onSend(objOrBuffer), nowFn}
 * llm contract: async ({text, history, signal, onToken}) -> string |
 *   AsyncIterable<string> | void (when it only calls onToken).
 */
class CallSession extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.cfg = { ...configFromEnv(opts.env || process.env), ...(opts.cfg || {}) };
    this.id = opts.id || `call_${id(10)}`;
    this.userId = opts.userId || null;
    this.resumeToken = id(24);
    this.state = 'idle';
    this._preMuteState = 'live';
    this.mode = opts.mode === 'ptt' ? 'ptt' : 'open'; // open mic | push-to-talk
    this.pttPressed = false;
    this.speaker = opts.speaker !== false; // loudspeaker vs earpiece (client-side)
    this.voice = VOICE_PROFILES[opts.voice] ? opts.voice : this.cfg.defaultVoice;
    this.sampleRate = opts.sampleRate || this.cfg.sampleRate;
    this.codec = CODECS[opts.codec] ? opts.codec : 'pcm16';
    this.vad = new Vad({
      thresholdDb: this.cfg.vadThresholdDb, hangoverMs: this.cfg.vadHangoverMs,
      minSpeechMs: this.cfg.vadMinSpeechMs, frameMs: this.cfg.frameMs,
    });
    this.latency = new LatencyTracker();
    this.transcript = []; // {role:'user'|'agent'|'system', text, final, ts, elapsedMs}
    this.agentSpeaking = false;
    this.generation = 0; // bumped on barge-in/end; stale TTS is dropped
    this._abort = null;
    this._seqOut = 0; this._seqIn = -1;
    this.stats = { framesIn: 0, framesDroppedMuted: 0, framesDroppedPtt: 0,
      framesDroppedHold: 0, framesOut: 0, bargeIns: 0, reconnects: 0, turns: 0 };
    this.recordingConsent = opts.recordingConsent === true;
    this._recording = []; this._recordingBytes = 0;
    this.createdAt = now(); this.startedAt = null; this.endedAt = null;
    this._holdStartedAt = null; this._heldMs = 0;
    this.endReason = null;
    this.socket = null; this._detachTimer = null;
    this.onSend = typeof opts.onSend === 'function' ? opts.onSend : null;

    let { stt, tts } = opts;
    if (!stt || !tts) {
      let voiceLocal = opts.voiceLocal || null;
      if (!voiceLocal) { try { voiceLocal = require('./voice-local'); } catch { voiceLocal = null; } }
      const pipe = defaultPipeline(this.cfg, { voiceLocal, fetchImpl: opts.fetchImpl });
      stt = stt || pipe.stt; tts = tts || pipe.tts; this.pipelineNotes = pipe.notes;
    } else this.pipelineNotes = [];
    this.stt = stt || null; this.tts = tts || null;
    this.llm = typeof opts.llm === 'function' ? opts.llm : null;
    this._sttStarted = false;
  }

  /* ------------------------------------------------------------ state/timer */
  _setState(next, reason) {
    if (next === this.state) return this.state;
    if (!canTransition(this.state, next)) {
      throw new VoiceCallError(`invalid transition ${this.state} -> ${next}`, { code: 'bad_transition' });
    }
    const prev = this.state; this.state = next;
    if (next === 'live' && !this.startedAt) this.startedAt = now();
    if (next === 'on-hold') this._holdStartedAt = now();
    if (prev === 'on-hold' && this._holdStartedAt) {
      this._heldMs += now() - this._holdStartedAt; this._holdStartedAt = null;
    }
    if (next === 'ended') this.endedAt = now();
    this.emit('state', { callId: this.id, state: next, prev, reason: reason || null, elapsedMs: this.elapsedMs() });
    this.send({ type: 'state', callId: this.id, state: next, muted: this.muted,
      speaker: this.speaker, voice: this.voice, mode: this.mode, elapsedMs: this.elapsedMs() });
    return next;
  }
  get muted() { return this.state === 'muted'; }
  /** Call timer: wall time since live, excluding on-hold. */
  elapsedMs(atMs = now()) {
    if (!this.startedAt) return 0;
    const end = this.endedAt || atMs;
    const held = this._heldMs + (this._holdStartedAt ? end - this._holdStartedAt : 0);
    return Math.max(0, end - this.startedAt - held);
  }
  timer() {
    const ms = this.elapsedMs();
    const s = Math.floor(ms / 1000);
    return { elapsedMs: ms, display: `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` };
  }

  connect() { if (this.state === 'idle') this._setState('connecting', 'dial'); return this; }
  /** Transport + pipeline ready: go live (or straight to muted if requested). */
  accept({ muted = false } = {}) {
    if (this.state === 'idle') this.connect();
    this._startStt();
    if (this.cfg.maxCallMs > 0 && !this._maxTimer) {
      this._maxTimer = setTimeout(() => this.end('max_duration'), this.cfg.maxCallMs);
      if (this._maxTimer.unref) this._maxTimer.unref();
    }
    this._setState(muted ? 'muted' : 'live', 'connected');
    this._addTranscript('system', 'Call started', true);
    return this;
  }
  mute() {
    if (this.state === 'live') { this._preMuteState = 'live'; this._setState('muted', 'mute'); }
    return this.muted;
  }
  unmute() {
    if (this.state === 'muted') this._setState('live', 'unmute');
    return this.muted;
  }
  toggleMute() { return this.muted ? this.unmute() : this.mute(); }
  hold() {
    if (this.state === 'live' || this.state === 'muted') {
      this._preMuteState = this.state; this.interrupt('hold'); this._setState('on-hold', 'hold');
    }
    return this.state;
  }
  resume() {
    if (this.state === 'on-hold') this._setState(this._preMuteState === 'muted' ? 'muted' : 'live', 'resume');
    return this.state;
  }
  setMode(mode) { this.mode = mode === 'ptt' ? 'ptt' : 'open'; if (this.mode === 'open') this.pttPressed = false; return this.mode; }
  setPttPressed(pressed) {
    this.pttPressed = Boolean(pressed);
    if (!this.pttPressed && this.vad.speaking) { this.vad.reset(); this._flushStt(); }
    return this.pttPressed;
  }
  setSpeaker(on) { this.speaker = Boolean(on); this.send({ type: 'speaker', speaker: this.speaker }); return this.speaker; }
  setVoice(voice) {
    if (!VOICE_PROFILES[voice]) throw new VoiceCallError(`unknown voice profile "${voice}"`, { code: 'bad_voice' });
    this.voice = voice; this.send({ type: 'voice', voice }); return voice;
  }
  end(reason = 'hangup') {
    if (this.state === 'ended') return this;
    this.endReason = reason;
    this.interrupt('ended');
    if (this.stt) { try { this.stt.stop(); } catch { /* ignore */ } }
    clearTimeout(this._detachTimer); clearTimeout(this._maxTimer);
    this._setState('ended', reason);
    this._addTranscript('system', `Call ended (${reason})`, true);
    this.emit('ended', { callId: this.id, reason, elapsedMs: this.elapsedMs(), transcript: this.transcript });
    this.send({ type: 'ended', callId: this.id, reason, elapsedMs: this.elapsedMs() });
    return this;
  }

  /* --------------------------------------------------------------- transport */
  send(msg) {
    const payload = Buffer.isBuffer(msg) ? msg : JSON.stringify(msg);
    if (this.socket && this.socket.readyState === 1) {
      try { this.socket.send(payload); return true; } catch { /* fall through */ }
    }
    if (this.onSend) { try { this.onSend(payload); return true; } catch { return false; } }
    return false;
  }
  attachSocket(socket) {
    this.socket = socket; clearTimeout(this._detachTimer);
    if (this.state === 'connecting' && this.startedAt) { // reconnect resume
      this.stats.reconnects++;
      this._setState(this._preMuteState === 'muted' ? 'muted' : 'live', 'reconnected');
    }
    this.send({ type: 'welcome', callId: this.id, resumeToken: this.resumeToken,
      state: this.state, muted: this.muted, speaker: this.speaker, voice: this.voice,
      mode: this.mode, sampleRate: this.sampleRate, codec: this.codec,
      jitterBufferMs: this.cfg.jitterBufferMs, elapsedMs: this.elapsedMs(),
      recordingConsent: this.recordingConsent, pipelineNotes: this.pipelineNotes });
    return this;
  }
  /** Socket dropped: keep the call resumable for reconnectGraceMs. */
  detachSocket(socket) {
    if (socket && this.socket !== socket) return;
    this.socket = null;
    if (this.state === 'ended' || this.state === 'idle') return;
    this._preMuteState = this.state === 'muted' ? 'muted' : this._preMuteState;
    try { this._setState('connecting', 'disconnected'); } catch { /* already connecting */ }
    clearTimeout(this._detachTimer);
    this._detachTimer = setTimeout(() => this.end('reconnect_timeout'), this.cfg.reconnectGraceMs);
    if (this._detachTimer.unref) this._detachTimer.unref();
  }
  verifyResume(token) {
    return typeof token === 'string' && token.length === this.resumeToken.length
      && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(this.resumeToken));
  }

  /* ------------------------------------------------------------------- audio */
  /** Mic gate: is audio allowed through right now? Returns drop reason|null. */
  audioGate() {
    if (this.state === 'muted') return 'muted';
    if (this.state === 'on-hold') return 'hold';
    if (this.state !== 'live') return 'not_live';
    if (this.mode === 'ptt' && !this.pttPressed) return 'ptt';
    return null;
  }
  /**
   * Ingest one client audio frame (Buffer: encoded header or raw pcm16).
   * Muted/PTT/hold audio is dropped server-side too — never trust the
   * client mute alone. Returns {accepted, reason?, vad:[...]}.
   */
  ingestAudio(frame) {
    const decoded = decodeAudioFrame(frame);
    const drop = this.audioGate();
    if (drop) {
      if (drop === 'muted') this.stats.framesDroppedMuted++;
      else if (drop === 'ptt') this.stats.framesDroppedPtt++;
      else if (drop === 'hold') this.stats.framesDroppedHold++;
      return { accepted: false, reason: drop, vad: [] };
    }
    this.stats.framesIn++;
    if (decoded.seq != null) this._seqIn = decoded.seq;
    if (this.recordingConsent && decoded.codec === 'pcm16') this._record(decoded.payload);
    // VAD only understands pcm16; opus frames pass through to STT untouched
    // (Deepgram accepts opus; barge-in then relies on STT partials — docs).
    let events = [];
    if (decoded.codec === 'pcm16') {
      const frameMs = Math.max(1, Math.round((decoded.payload.length / 2 / (decoded.sampleRate || this.sampleRate)) * 1000));
      events = this.vad.feed(decoded.payload, frameMs);
      for (const ev of events) {
        if (ev === 'speech_start') {
          this.emit('speech_start', { callId: this.id, db: this.vad.lastDb });
          if (this.agentSpeaking && this.cfg.bargeIn) this.interrupt('barge_in');
        }
        if (ev === 'speech_end') {
          this.latency.mark('user_speech_end');
          this.emit('speech_end', { callId: this.id });
          this._flushStt();
        }
      }
    }
    if (this.stt) { try { this.stt.send(decoded.payload); } catch (err) { this._error(err); } }
    if (decoded.final) this._flushStt();
    return { accepted: true, vad: events, db: this.vad.lastDb };
  }
  _record(pcm) {
    if (this._recordingBytes + pcm.length > this.cfg.maxRecordingBytes) return; // cap, keep call alive
    this._recording.push(Buffer.from(pcm)); this._recordingBytes += pcm.length;
  }
  setRecordingConsent(consent) {
    this.recordingConsent = consent === true;
    if (!this.recordingConsent) { this._recording = []; this._recordingBytes = 0; } // revoke = wipe
    this.emit('consent', { callId: this.id, recordingConsent: this.recordingConsent });
    this.send({ type: 'recording', recordingConsent: this.recordingConsent });
    return this.recordingConsent;
  }

  /* ---------------------------------------------------------------- pipeline */
  _startStt() {
    if (!this.stt || this._sttStarted) return;
    this._sttStarted = true;
    try {
      this.stt.start({
        sampleRate: this.sampleRate,
        onPartial: (text) => {
          this._addTranscript('user', text, false);
          if (this.agentSpeaking && this.cfg.bargeIn && text.trim().length >= 3) this.interrupt('barge_in_partial');
        },
        onFinal: (text) => { this.handleUserText(text).catch((e) => this._error(e)); },
        onError: (err) => this._error(err),
      });
    } catch (err) { this._error(err); }
  }
  _flushStt() { if (this.stt && this.stt.flush) { try { this.stt.flush(); } catch (e) { this._error(e); } } }
  _error(err) {
    const e = err instanceof Error ? err : new Error(String(err));
    this.emit('error', e);
    this.send({ type: 'error', code: e.code || 'pipeline_error', message: e.message });
  }
  _addTranscript(role, text, final) {
    const entry = { role, text: String(text || ''), final: Boolean(final), ts: now(), elapsedMs: this.elapsedMs() };
    if (final) this.transcript.push(entry);
    this.emit('transcript', entry);
    this.send({ type: 'transcript', ...entry });
    return entry;
  }
  /** Stop agent speech NOW (barge-in / hold / hangup). Safe when idle. */
  interrupt(reason = 'interrupt') {
    if (!this.agentSpeaking && !this._abort) return false;
    this.generation++;
    if (this._abort) { try { this._abort.abort(); } catch { /* ignore */ } this._abort = null; }
    const wasSpeaking = this.agentSpeaking;
    this.agentSpeaking = false;
    if (reason.startsWith('barge_in')) this.stats.bargeIns++;
    this.emit('interrupted', { callId: this.id, reason, wasSpeaking });
    this.send({ type: 'interrupted', reason }); // client flushes playback queue
    return true;
  }

  /**
   * One conversational turn: final user text -> LLM token stream ->
   * sentence TTS -> audio frames. Returns {text, sentences, interrupted}.
   */
  async handleUserText(text) {
    const clean = String(text || '').trim();
    if (!clean || this.state === 'ended') return { text: '', sentences: 0, interrupted: false };
    this._addTranscript('user', clean, true);
    this.latency.mark('stt_final');
    if (!this.llm) { this._error(new VoiceCallError('no LLM hook configured (opts.llm)', { code: 'not_configured' })); return { text: '', sentences: 0, interrupted: false }; }
    if (!this.tts) { this._error(new VoiceCallError('no TTS hook configured', { code: 'not_configured' })); return { text: '', sentences: 0, interrupted: false }; }

    const gen = ++this.generation;
    const ctrl = new AbortController(); this._abort = ctrl;
    this.stats.turns++;
    const splitter = new SentenceSplitter();
    const history = this.transcript.filter((t) => t.final && t.role !== 'system')
      .map((t) => ({ role: t.role === 'agent' ? 'assistant' : 'user', content: t.text }));
    let full = ''; let sentences = 0; let firstToken = true; let firstAudio = true;
    const speak = async (sentence) => {
      if (gen !== this.generation || ctrl.signal.aborted) return;
      const profile = VOICE_PROFILES[this.voice];
      const out = await this.tts({ text: sentence, profile: this.voice,
        voice: profile[this._ttsProviderKey()] || undefined, speed: profile.speed, signal: ctrl.signal });
      if (gen !== this.generation || !out || !out.audio || !out.audio.length) return; // barged-in mid-TTS
      if (firstAudio) { firstAudio = false; this.latency.mark('agent_audio_first'); }
      const frame = encodeAudioFrame({ codec: out.format === 'pcm16' ? 'pcm16' : out.format,
        seq: this._seqOut++, tsMs: this.elapsedMs(), sampleRate: out.sampleRate || 22050,
        agent: true, payload: out.audio });
      this.stats.framesOut++;
      this.emit('audio', frame);
      this.send(frame);
      sentences++;
    };
    const queue = [];
    let speaking = Promise.resolve();
    const enqueue = (sentence) => { queue.push(sentence); speaking = speaking.then(() => speak(queue.shift())); };
    const onToken = (token) => {
      if (firstToken) { firstToken = false; this.latency.mark('llm_first_token'); }
      full += String(token || '');
      this._addTranscript('agent', full, false);
      for (const s of splitter.push(token)) enqueue(s);
    };
    this.agentSpeaking = true;
    this.emit('agent_speaking', { callId: this.id, speaking: true });
    this.send({ type: 'agent_speaking', speaking: true });
    try {
      const result = await this.llm({ text: clean, history, signal: ctrl.signal, onToken, callId: this.id });
      if (result && typeof result === 'object' && Symbol.asyncIterator in result) {
        for await (const token of result) { if (ctrl.signal.aborted) break; onToken(token); }
      } else if (typeof result === 'string' && result && !full) onToken(result);
      for (const s of splitter.flush()) enqueue(s);
      await speaking;
    } catch (err) {
      if (!ctrl.signal.aborted) this._error(err);
    } finally {
      if (gen === this.generation) {
        this.agentSpeaking = false; this._abort = null;
        this.emit('agent_speaking', { callId: this.id, speaking: false });
        this.send({ type: 'agent_speaking', speaking: false });
      }
    }
    const interrupted = gen !== this.generation;
    if (full.trim()) this._addTranscript('agent', full.trim(), true);
    return { text: full.trim(), sentences, interrupted, latency: this.latency.summary() };
  }
  _ttsProviderKey() {
    const p = this.cfg.ttsProvider;
    if (p === 'elevenlabs') return 'elevenlabs';
    if (p === 'cartesia' || p === 'kartesia') return 'cartesia';
    if (p === 'kokoro' || p === 'local') return 'kokoro';
    if (this.cfg.cartesiaApiKey) return 'cartesia';
    if (this.cfg.elevenLabsApiKey) return 'elevenlabs';
    return 'kokoro';
  }
  /** Agent speaks unprompted (greeting/alert) through the same TTS path. */
  async say(text) {
    const clean = String(text || '').trim();
    if (!clean || !this.tts || this.state === 'ended') return { sentences: 0 };
    const gen = ++this.generation;
    this.agentSpeaking = true;
    let sentences = 0;
    for (const sentence of splitSentences(clean)) {
      if (gen !== this.generation) break;
      const profile = VOICE_PROFILES[this.voice];
      const out = await this.tts({ text: sentence, profile: this.voice, speed: profile.speed });
      if (gen !== this.generation || !out || !out.audio) break;
      const frame = encodeAudioFrame({ codec: out.format === 'pcm16' ? 'pcm16' : out.format,
        seq: this._seqOut++, tsMs: this.elapsedMs(), sampleRate: out.sampleRate || 22050, agent: true, payload: out.audio });
      this.stats.framesOut++; sentences++;
      this.emit('audio', frame); this.send(frame);
    }
    if (gen === this.generation) this.agentSpeaking = false;
    this._addTranscript('agent', clean, true);
    return { sentences };
  }

  /* ------------------------------------------------------------------ export */
  exportTranscript(format = 'text') {
    const lines = this.transcript.filter((t) => t.final);
    if (format === 'json') {
      return JSON.stringify({ callId: this.id, startedAt: this.startedAt, endedAt: this.endedAt,
        elapsedMs: this.elapsedMs(), voice: this.voice, recordingConsent: this.recordingConsent,
        latency: this.latency.summary(), transcript: lines }, null, 2);
    }
    const stamp = (ms) => { const s = Math.floor(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
    const body = lines.map((t) => `[${stamp(t.elapsedMs)}] ${t.role === 'agent' ? 'W Agent' : t.role === 'user' ? 'Wali' : 'System'}: ${t.text}`).join('\n');
    return format === 'md'
      ? `# Voice call ${this.id}\n\nDuration: ${this.timer().display} · Voice: ${this.voice}\n\n${body}\n`
      : body;
  }
  /** WAV of the user's mic audio — only ever with explicit consent. */
  exportRecording() {
    if (!this.recordingConsent) {
      throw new VoiceCallError('recording export refused: no recording consent for this call', { code: 'consent_required' });
    }
    return { audio: pcm16ToWav(Buffer.concat(this._recording), this.sampleRate),
      format: 'wav', mime: 'audio/wav', bytes: this._recordingBytes };
  }
  status() {
    return { callId: this.id, state: this.state, muted: this.muted, mode: this.mode,
      pttPressed: this.pttPressed, speaker: this.speaker, voice: this.voice,
      agentSpeaking: this.agentSpeaking, timer: this.timer(), elapsedMs: this.elapsedMs(),
      recordingConsent: this.recordingConsent, stats: { ...this.stats },
      latency: this.latency.summary(), transcriptTurns: this.transcript.length,
      pipelineNotes: this.pipelineNotes };
  }
}

/* --------------------------------------------------------------- CallManager */
class CallManager extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.cfg = { ...configFromEnv(opts.env || process.env), ...(opts.cfg || {}) };
    this.sessions = new Map();
  }
  create(sessionOpts = {}) {
    const active = [...this.sessions.values()].filter((s) => s.state !== 'ended').length;
    if (active >= this.cfg.maxConcurrent) {
      throw new VoiceCallError(`max concurrent calls (${this.cfg.maxConcurrent}) reached`, { code: 'too_many_calls' });
    }
    const session = new CallSession({
      cfg: this.cfg, env: this.opts.env,
      stt: this.opts.sttFactory ? this.opts.sttFactory() : this.opts.stt,
      tts: this.opts.tts, llm: this.opts.llm, voiceLocal: this.opts.voiceLocal,
      fetchImpl: this.opts.fetchImpl, ...sessionOpts,
    });
    this.sessions.set(session.id, session);
    session.on('ended', () => {
      this.emit('ended', session);
      // Keep ended sessions briefly for transcript export, then forget.
      const t = setTimeout(() => this.sessions.delete(session.id), 10 * 60 * 1000);
      if (t.unref) t.unref();
    });
    this.emit('created', session);
    return session;
  }
  get(callId) { return this.sessions.get(callId) || null; }
  list() { return [...this.sessions.values()].map((s) => s.status()); }
  end(callId, reason) { const s = this.get(callId); if (s) s.end(reason || 'hangup'); return Boolean(s); }

  /**
   * Wire one WebSocket-like socket (ws WebSocket or realtime RawSocket:
   * EventEmitter, send(data), close(), readyState) to a call session.
   * JSON text = control, binary = audio frames. Returns the session.
   */
  handleConnection(socket, { userId = null, query = {} } = {}) {
    let session = null;
    const sendJson = (obj) => { try { socket.send(JSON.stringify(obj)); } catch { /* gone */ } };
    const bind = (s) => {
      session = s; s.attachSocket(socket);
      if (s.state === 'idle' || s.state === 'connecting') {
        if (!s.startedAt) s.accept({ muted: query.muted === '1' });
      }
    };
    // Resume straight from query: ?callId=&resumeToken=
    if (query.callId && query.resumeToken) {
      const s = this.get(query.callId);
      if (s && s.state !== 'ended' && s.verifyResume(query.resumeToken)) bind(s);
      else sendJson({ type: 'error', code: 'resume_failed', message: 'call not resumable' });
    }
    socket.on('message', (data, isBinary) => {
      // ws passes isBinary (data is Buffer even for text); RawSocket emits
      // string for text / Buffer for binary with no second arg.
      const binary = typeof isBinary === 'boolean' ? isBinary : Buffer.isBuffer(data);
      if (binary) {
        if (!session) { sendJson({ type: 'error', code: 'no_call', message: 'send {type:"start"} first' }); return; }
        session.ingestAudio(Buffer.isBuffer(data) ? data : Buffer.from(data));
        return;
      }
      let msg; try { msg = JSON.parse(String(data)); } catch { sendJson({ type: 'error', code: 'bad_json' }); return; }
      try { this._control(socket, msg, { userId, get session() { return session; }, bind, sendJson }); }
      catch (err) { sendJson({ type: 'error', code: err.code || 'error', message: err.message }); }
    });
    socket.on('close', () => { if (session) session.detachSocket(socket); });
    return () => session;
  }
  _control(socket, msg, ctx) {
    const s = ctx.session;
    switch (msg.type) {
      case 'start': {
        if (s) { ctx.sendJson({ type: 'error', code: 'already_started' }); return; }
        const session = this.create({
          userId: ctx.userId, voice: msg.voice, mode: msg.mode,
          speaker: msg.speaker, sampleRate: msg.sampleRate, codec: msg.codec,
          recordingConsent: msg.recordingConsent === true,
        });
        ctx.bind(session);
        if (msg.greeting) session.say(msg.greeting).catch((e) => session._error(e));
        return;
      }
      case 'resume': {
        const target = this.get(msg.callId);
        if (target && target.state !== 'ended' && target.verifyResume(msg.resumeToken)) ctx.bind(target);
        else ctx.sendJson({ type: 'error', code: 'resume_failed', message: 'call not resumable' });
        return;
      }
      case 'ping': ctx.sendJson({ type: 'pong', ts: msg.ts || null, serverTs: now() }); return;
      default: break;
    }
    if (!s) { ctx.sendJson({ type: 'error', code: 'no_call', message: 'send {type:"start"} first' }); return; }
    switch (msg.type) {
      case 'mute': s.mute(); break;
      case 'unmute': s.unmute(); break;
      case 'toggle_mute': s.toggleMute(); break;
      case 'hold': s.hold(); break;
      case 'resume_call': s.resume(); break;
      case 'ptt': s.setMode('ptt'); s.setPttPressed(msg.pressed); break;
      case 'set_mode': s.setMode(msg.mode); ctx.sendJson({ type: 'mode', mode: s.mode }); break;
      case 'set_speaker': s.setSpeaker(msg.speaker); break;
      case 'set_voice': s.setVoice(msg.voice); break;
      case 'consent': s.setRecordingConsent(msg.recordingConsent === true); break;
      case 'interrupt': s.interrupt('client'); break;
      case 'text': s.handleUserText(msg.text).catch((e) => s._error(e)); break; // typed fallback
      case 'say': s.say(msg.text).catch((e) => s._error(e)); break;
      case 'status': ctx.sendJson({ type: 'status', ...s.status() }); break;
      case 'export_transcript':
        ctx.sendJson({ type: 'transcript_export', format: msg.format || 'text', body: s.exportTranscript(msg.format) });
        break;
      case 'end': s.end(msg.reason || 'hangup'); try { socket.close(1000); } catch { /* gone */ } break;
      default: ctx.sendJson({ type: 'error', code: 'unknown_type', message: String(msg.type || '') });
    }
  }

  /**
   * Attach to an http.Server at path (default /api/voice/call).
   * opts.verifyToken(token, req) -> user|true|null (same gate as realtime).
   * Other upgrade handlers are left alone.
   */
  attach(server, { path = '/api/voice/call', verifyToken } = {}) {
    const verify = verifyToken || this.opts.verifyToken || null;
    server.on('upgrade', (req, socket, head) => {
      let url; try { url = new URL(req.url, 'http://localhost'); } catch { return; }
      if (url.pathname !== path) return; // not ours
      const token = url.searchParams.get('token')
        || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      Promise.resolve(verify ? verify(token, req) : true).then((user) => {
        if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
        const userId = typeof user === 'object' ? (user.id || user.userId || null) : null;
        const query = Object.fromEntries(url.searchParams.entries());
        if (WS) {
          if (!this._wss) this._wss = new WS.Server({ noServer: true });
          this._wss.handleUpgrade(req, socket, head, (ws) => this.handleConnection(ws, { userId, query }));
        } else {
          // Zero-dep fallback: realtime.js raw RFC 6455 socket.
          const { RawSocket } = require('./realtime')._internals;
          const key = req.headers['sec-websocket-key'];
          if (!key) { socket.destroy(); return; }
          const accept = crypto.createHash('sha1')
            .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
          socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n'
            + `Connection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
          this.handleConnection(new RawSocket(socket, 1024 * 1024), { userId, query });
        }
      }).catch(() => { try { socket.destroy(); } catch { /* gone */ } });
    });
    return this;
  }
  close() {
    for (const s of this.sessions.values()) if (s.state !== 'ended') s.end('server_shutdown');
    if (this._wss) { try { this._wss.close(); } catch { /* ignore */ } }
  }
}
function createCallManager(opts) { return new CallManager(opts); }

/* ------------------------------------------------------------- browser client */
/**
 * Dependency-free browser client. Core: serve at /voice-call-client.js or
 * inline, then:
 *   const call = new WVoiceCall({ token, voice:'female',
 *     onTranscript:(e)=>..., onState:(s)=>..., onTimer:(t)=>... });
 *   await call.start();          // getUserMedia + WS + live
 *   call.mute(); call.unmute(); call.toggleMute();
 *   call.setSpeaker(false);      // earpiece-ish (setSinkId where supported)
 *   call.ptt(true/false);        // push-to-talk hold/release
 *   call.end();
 * Capture: AudioWorklet (Blob module) downsampling to 16k pcm16, fallback
 * ScriptProcessorNode. Playback: seq/jitter-scheduled PCM16; mp3 frames via
 * decodeAudioData. Interrupt flushes scheduled sources instantly.
 */
const CLIENT_SNIPPET = `
class WVoiceCall {
  constructor(opts) {
    opts = opts || {}; this.opts = opts;
    this.handlers = {}; this.state = 'idle'; this.muted = false;
    this.speaker = opts.speaker !== false; this.mode = opts.mode || 'open';
    this.pttPressed = false; this.seq = 0; this.callId = null; this.resumeToken = null;
    this.startedAt = null; this.elapsedBase = 0; this.attempt = 0; this.closed = false;
    this.playAt = 0; this.sources = []; this.jitterMs = opts.jitterMs || 120;
    this.sampleRate = 16000;
  }
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); return this; }
  _emit(ev, data) {
    var list = this.handlers[ev] || [];
    for (var i = 0; i < list.length; i++) { try { list[i](data); } catch (e) {} }
    var cb = this.opts['on' + ev.charAt(0).toUpperCase() + ev.slice(1)];
    if (typeof cb === 'function') { try { cb(data); } catch (e) {} }
  }
  url() {
    if (this.opts.url) return this.opts.url;
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    var q = new URLSearchParams();
    var token = typeof this.opts.token === 'function' ? this.opts.token() : this.opts.token;
    if (token) q.set('token', token);
    if (this.callId && this.resumeToken) { q.set('callId', this.callId); q.set('resumeToken', this.resumeToken); }
    return proto + '//' + location.host + (this.opts.path || '/api/voice/call') + '?' + q;
  }
  async start() {
    this.closed = false;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      channelCount: 1 } });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    await this.ctx.resume();
    await this._capture();
    this._connect();
    this._timer = setInterval(() => this._emit('timer', this.timer()), 500);
    return this;
  }
  async _capture() {
    var self = this;
    var src = this.ctx.createMediaStreamSource(this.stream);
    this._src = src;
    var send = function (floats, inRate) { self._sendPcm(floats, inRate); };
    if (this.ctx.audioWorklet) {
      try {
        var code = 'class P extends AudioWorkletProcessor{process(i){var c=i[0][0];'
          + 'if(c)this.port.postMessage(c.slice(0));return true}}'
          + 'registerProcessor("w-voice-capture",P)';
        var blob = new Blob([code], { type: 'application/javascript' });
        await this.ctx.audioWorklet.addModule(URL.createObjectURL(blob));
        var node = new AudioWorkletNode(this.ctx, 'w-voice-capture');
        node.port.onmessage = function (e) { send(e.data, self.ctx.sampleRate); };
        src.connect(node); this._captureNode = node; return;
      } catch (e) { /* fall through to ScriptProcessor */ }
    }
    var sp = this.ctx.createScriptProcessor(4096, 1, 1);
    sp.onaudioprocess = function (e) { send(e.inputBuffer.getChannelData(0), self.ctx.sampleRate); };
    src.connect(sp); sp.connect(this.ctx.destination); this._captureNode = sp;
  }
  _sendPcm(floats, inRate) {
    if (this.muted || this.state === 'on-hold' || this.state === 'ended') return;
    if (this.mode === 'ptt' && !this.pttPressed) return;
    if (!this.ws || this.ws.readyState !== 1 || !this.callId) return;
    var ratio = inRate / this.sampleRate;
    var n = Math.floor(floats.length / ratio);
    var buf = new ArrayBuffer(16 + n * 2); var v = new DataView(buf);
    v.setUint8(0, 1); v.setUint8(1, 1); v.setUint8(2, 0); v.setUint8(3, 0);
    v.setUint32(4, this.seq++, true); v.setUint32(8, this.timer().elapsedMs, true);
    v.setUint32(12, this.sampleRate, true);
    for (var i = 0; i < n; i++) {
      var s = Math.max(-1, Math.min(1, floats[Math.floor(i * ratio)]));
      v.setInt16(16 + i * 2, Math.round(s * 32767), true);
    }
    this.ws.send(buf);
  }
  _connect() {
    var self = this;
    this.ws = new WebSocket(this.url());
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = function () {
      self.attempt = 0;
      if (!self.callId) self._send({ type: 'start', voice: self.opts.voice,
        mode: self.mode, speaker: self.speaker, sampleRate: self.sampleRate,
        recordingConsent: self.opts.recordingConsent === true,
        greeting: self.opts.greeting });
    };
    this.ws.onmessage = function (e) {
      if (e.data instanceof ArrayBuffer) { self._playFrame(e.data); return; }
      var m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.type === 'welcome') {
        self.callId = m.callId; self.resumeToken = m.resumeToken;
        self.jitterMs = m.jitterBufferMs || self.jitterMs;
        self.elapsedBase = m.elapsedMs || 0; self.startedAt = Date.now();
      }
      if (m.type === 'state') {
        self.state = m.state; self.muted = !!m.muted;
        if (m.elapsedMs != null) { self.elapsedBase = m.elapsedMs; self.startedAt = Date.now(); }
        self._emit('state', m);
      }
      else if (m.type === 'transcript') self._emit('transcript', m);
      else if (m.type === 'agent_speaking') self._emit('agentSpeaking', m.speaking);
      else if (m.type === 'interrupted') { self._flushPlayback(); self._emit('interrupted', m); }
      else if (m.type === 'ended') { self.state = 'ended'; self._emit('ended', m); }
      else if (m.type === 'error') self._emit('error', m);
      else self._emit(m.type, m);
    };
    this.ws.onclose = function () {
      if (self.closed || self.state === 'ended') return;
      self._emit('state', { state: 'connecting', reason: 'reconnect' });
      var base = Math.min(15000, 500 * Math.pow(2, self.attempt++));
      setTimeout(function () { if (!self.closed) self._connect(); }, base / 2 + Math.random() * base / 2);
    };
    this.ws.onerror = function () { try { self.ws.close(); } catch (e) {} };
  }
  _send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }
  _playFrame(buf) {
    var v = new DataView(buf);
    if (buf.byteLength < 16 || v.getUint8(0) !== 1) return;
    var codec = v.getUint8(1); var rate = v.getUint32(12, true) || 22050;
    var payload = buf.slice(16);
    if (codec === 1) { // pcm16le
      var n = Math.floor(payload.byteLength / 2);
      var audio = this.ctx.createBuffer(1, n, rate);
      var ch = audio.getChannelData(0); var pv = new DataView(payload);
      for (var i = 0; i < n; i++) ch[i] = pv.getInt16(i * 2, true) / 32768;
      this._schedule(audio);
    } else { // mp3/wav/opus container: decode then schedule
      var self = this;
      this.ctx.decodeAudioData(payload.slice(0)).then(function (audio) { self._schedule(audio); })
        .catch(function () {});
    }
  }
  _schedule(audio) {
    var src = this.ctx.createBufferSource(); src.buffer = audio;
    if (!this._gain) { this._gain = this.ctx.createGain(); this._gain.connect(this.ctx.destination); }
    src.connect(this._gain);
    var earliest = this.ctx.currentTime + this.jitterMs / 1000;
    this.playAt = Math.max(this.playAt, earliest);
    src.start(this.playAt); this.playAt += audio.duration;
    this.sources.push(src);
    var self = this;
    src.onended = function () { self.sources = self.sources.filter(function (s) { return s !== src; }); };
  }
  _flushPlayback() {
    for (var i = 0; i < this.sources.length; i++) { try { this.sources[i].stop(); } catch (e) {} }
    this.sources = []; this.playAt = 0;
  }
  timer() {
    var ms = this.elapsedBase + (this.startedAt && this.state !== 'ended' ? Date.now() - this.startedAt : 0);
    var s = Math.floor(ms / 1000);
    var mm = String(Math.floor(s / 60)).padStart(2, '0');
    var ss = String(s % 60).padStart(2, '0');
    return { elapsedMs: ms, display: mm + ':' + ss };
  }
  mute() { this.muted = true; this._setTracks(false); this._send({ type: 'mute' }); }
  unmute() { this.muted = false; this._setTracks(true); this._send({ type: 'unmute' }); }
  toggleMute() { if (this.muted) this.unmute(); else this.mute(); return this.muted; }
  _setTracks(on) {
    if (!this.stream) return;
    var tracks = this.stream.getAudioTracks();
    for (var i = 0; i < tracks.length; i++) tracks[i].enabled = on;
  }
  hold() { this._send({ type: 'hold' }); }
  resume() { this._send({ type: 'resume_call' }); }
  ptt(pressed) {
    this.mode = 'ptt'; this.pttPressed = !!pressed; this._setTracks(!!pressed);
    this._send({ type: 'ptt', pressed: !!pressed });
  }
  setMode(mode) { this.mode = mode; this._send({ type: 'set_mode', mode: mode }); }
  setVoice(voice) { this._send({ type: 'set_voice', voice: voice }); }
  setRecordingConsent(on) { this._send({ type: 'consent', recordingConsent: !!on }); }
  interrupt() { this._flushPlayback(); this._send({ type: 'interrupt' }); }
  sendText(text) { this._send({ type: 'text', text: text }); }
  async setSpeaker(on, deviceId) {
    this.speaker = !!on;
    this._send({ type: 'set_speaker', speaker: this.speaker });
    // Real earpiece/speaker routing is OS-level; setSinkId (Chrome) can pick
    // an output device, otherwise speaker off = lower gain as a hint only.
    if (deviceId && this.ctx && typeof this.ctx.setSinkId === 'function') {
      try { await this.ctx.setSinkId(deviceId); return { routed: true }; } catch (e) {}
    }
    if (this._gain) this._gain.gain.value = this.speaker ? 1 : 0.35;
    return { routed: false, note: 'setSinkId unavailable; gain hint applied' };
  }
  end() {
    this.closed = true; this._send({ type: 'end' }); this._flushPlayback();
    clearInterval(this._timer);
    if (this.stream) this.stream.getTracks().forEach(function (t) { t.stop(); });
    if (this.ws) try { this.ws.close(); } catch (e) {}
    if (this.ctx) this.ctx.close().catch(function () {});
    this.state = 'ended';
  }
}
if (typeof window !== 'undefined') window.WVoiceCall = WVoiceCall;
`;

/* ---------------------------------------------------------------- agent tools */
const TOOL_DEFINITIONS = [
  { name: 'voice_call_start', description: 'Start a live voice call session (returns callId + WS path for the client to join).',
    parameters: { type: 'object', properties: {
      voice: { type: 'string', enum: Object.keys(VOICE_PROFILES) },
      mode: { type: 'string', enum: ['open', 'ptt'] },
      greeting: { type: 'string' },
      recordingConsent: { type: 'boolean', description: 'Only true with explicit user consent to record.' },
    } } },
  { name: 'voice_call_end', description: 'End a live voice call.',
    parameters: { type: 'object', required: ['callId'], properties: { callId: { type: 'string' }, reason: { type: 'string' } } } },
  { name: 'voice_call_mute', description: 'Mute or unmute the user mic on a call (server-side gate).',
    parameters: { type: 'object', required: ['callId', 'muted'], properties: { callId: { type: 'string' }, muted: { type: 'boolean' } } } },
  { name: 'voice_call_hold', description: 'Put a call on hold or resume it.',
    parameters: { type: 'object', required: ['callId', 'hold'], properties: { callId: { type: 'string' }, hold: { type: 'boolean' } } } },
  { name: 'voice_call_interrupt', description: 'Stop the agent speaking immediately (barge-in).',
    parameters: { type: 'object', required: ['callId'], properties: { callId: { type: 'string' } } } },
  { name: 'voice_call_say', description: 'Speak text aloud on a live call via TTS.',
    parameters: { type: 'object', required: ['callId', 'text'], properties: { callId: { type: 'string' }, text: { type: 'string' } } } },
  { name: 'voice_call_set_voice', description: 'Change the agent voice profile mid-call.',
    parameters: { type: 'object', required: ['callId', 'voice'],
      properties: { callId: { type: 'string' }, voice: { type: 'string', enum: Object.keys(VOICE_PROFILES) } } } },
  { name: 'voice_call_status', description: 'Call state, timer, mute/speaker, latency and stats (omit callId to list all).',
    parameters: { type: 'object', properties: { callId: { type: 'string' } } } },
  { name: 'voice_call_export_transcript', description: 'Export the call transcript as text, md or json.',
    parameters: { type: 'object', required: ['callId'],
      properties: { callId: { type: 'string' }, format: { type: 'string', enum: ['text', 'md', 'json'] } } } },
];
function createToolHandlers(manager, { wsPath = '/api/voice/call' } = {}) {
  const need = (callId) => {
    const s = manager.get(callId);
    if (!s) throw new VoiceCallError(`no such call "${callId}"`, { code: 'no_call' });
    return s;
  };
  return {
    async voice_call_start({ voice, mode, greeting, recordingConsent } = {}) {
      const s = manager.create({ voice, mode, recordingConsent: recordingConsent === true });
      s.connect();
      return { callId: s.id, wsPath, resumeToken: s.resumeToken, state: s.state,
        note: 'client joins WS and sends {type:"resume",callId,resumeToken} or start' };
    },
    async voice_call_end({ callId, reason } = {}) { need(callId).end(reason || 'agent_hangup'); return { ok: true }; },
    async voice_call_mute({ callId, muted } = {}) { const s = need(callId); if (muted) s.mute(); else s.unmute(); return s.status(); },
    async voice_call_hold({ callId, hold } = {}) { const s = need(callId); if (hold) s.hold(); else s.resume(); return s.status(); },
    async voice_call_interrupt({ callId } = {}) { return { interrupted: need(callId).interrupt('agent') }; },
    async voice_call_say({ callId, text } = {}) { return need(callId).say(text); },
    async voice_call_set_voice({ callId, voice } = {}) { need(callId).setVoice(voice); return { voice }; },
    async voice_call_status({ callId } = {}) { return callId ? need(callId).status() : manager.list(); },
    async voice_call_export_transcript({ callId, format } = {}) {
      return { format: format || 'text', body: need(callId).exportTranscript(format) };
    },
  };
}

module.exports = {
  CallSession, CallManager, createCallManager, VoiceCallError,
  STATES, TRANSITIONS, canTransition, VOICE_PROFILES, LATENCY_BUDGET,
  Vad, JitterBuffer, SentenceSplitter, splitSentences, LatencyTracker,
  encodeAudioFrame, decodeAudioFrame, CODECS,
  floatToPcm16, pcm16ToFloat, rmsDb, pcm16ToWav,
  createDeepgramStt, createGroqChunkedStt, createLocalStt,
  createElevenLabsTts, createCartesiaTts, createKartesiaTts, createLocalTts,
  defaultPipeline, configFromEnv, CLIENT_SNIPPET,
  TOOL_DEFINITIONS, createToolHandlers,
};
