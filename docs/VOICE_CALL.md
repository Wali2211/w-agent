# W Agent — LIVE VOICE CALL

"Agent can call, mute/unmute like Muse." Implemented in `lib/voice-call.js`
(+ `voice-call-tests/`). Core owns `server.js`/`public/` wiring; this doc is
the integration contract. Builds on `docs/VOICE.md` (providers/quotas) and
`lib/voice-local.js` (Kokoro/Piper/Whisper self-host). Realtime conventions
(auth token, reconnect backoff) mirror `lib/realtime.js`.

## Architecture

```
Browser (WVoiceCall snippet)
  getUserMedia (AEC/noiseSuppression/AGC) -> AudioWorklet (fallback
  ScriptProcessor) -> downsample 16kHz pcm16, 20ms frames
        |  WS binary frames (16B header + payload)   ^  WS binary agent audio
        |  WS JSON control (mute/ptt/hold/voice...)  |  WS JSON state/transcript
        v                                            |
CallManager.attach(httpServer, {path:'/api/voice/call', verifyToken})
  CallSession state machine: idle -> connecting -> live <-> muted
                             live/muted <-> on-hold, any -> ended,
                             live/muted/on-hold -> connecting (reconnect)
  mic gate (muted/PTT/hold dropped server-side) -> energy VAD
    (RMS dBFS threshold + min-speech + hangover endpoint)
  -> STT hook -> final transcript event
  -> LLM hook (token stream) -> SentenceSplitter
  -> TTS hook per sentence -> binary frames (seq, jitter-buffered client)
  barge-in: VAD speech_start (or STT partial) while agentSpeaking
    -> AbortSignal + generation bump, client flushes playback instantly
```

### Pipeline hooks (injectable; env defaults if core injects none)

| Stage | Primary | Fallback | Contract |
|---|---|---|---|
| STT | Deepgram streaming WS (`createDeepgramStt`, Nova-3, interim+final) | Groq Whisper chunked (`createGroqChunkedStt`: buffer utterance → WAV upload on VAD endpoint; batch-only, adds ~0.3–1s), voice-local Whisper | `start({onPartial,onFinal,onError,sampleRate}) / send(pcm) / flush() / stop()` |
| LLM | core router callback | — | `async ({text,history,signal,onToken,callId}) -> string \| AsyncIterable<string> \| void` |
| TTS | Cartesia Sonic ("Kartesia", raw pcm16, lowest latency) | ElevenLabs Flash stream (mp3), Kokoro/Piper via voice-local (`createLocalTts`, pcm) | `async ({text,profile,voice,speed,signal}) -> {audio,format,sampleRate?,provider}` per sentence |

Auto-selection (`defaultPipeline`): STT Deepgram → Groq → local Whisper;
TTS Cartesia → ElevenLabs → local. Missing pieces land in
`session.pipelineNotes` / `welcome.pipelineNotes` — the call still opens,
typed `{type:"text"}` fallback works, errors surface as `{type:"error"}`.

### Wire protocol

Binary frame (both directions): 16-byte header — `ver=1, codec
(1=pcm16le 2=opus 3=mp3 4=wav), flags (bit0 final, bit1 agent), seq u32le,
tsMs u32le, sampleRate u32le` + payload. Headerless raw pcm16 from a minimal
client is tolerated. Opus frames pass through to STT untouched (Deepgram
accepts opus) but VAD/barge-in then rely on STT partials — pcm16 is the
default and recommended uplink (16kHz mono ≈ 256kbps, fine on Nigerian
mobile data; opus would be ~24kbps if bandwidth bites).

JSON client→server: `start {voice,mode,speaker,sampleRate,codec,
recordingConsent,greeting}`, `resume {callId,resumeToken}`, `mute`,
`unmute`, `toggle_mute`, `hold`, `resume_call`, `ptt {pressed}`,
`set_mode {mode:open|ptt}`, `set_speaker {speaker}`, `set_voice {voice}`,
`consent {recordingConsent}`, `interrupt`, `text {text}` (typed fallback),
`say {text}`, `status`, `export_transcript {format}`, `end`, `ping`.

JSON server→client: `welcome {callId,resumeToken,state,muted,speaker,voice,
mode,sampleRate,codec,jitterBufferMs,elapsedMs,recordingConsent,
pipelineNotes}`, `state {...,elapsedMs}`, `transcript {role,text,final,ts,
elapsedMs}` (partials `final:false`, live captions), `agent_speaking
{speaking}`, `interrupted {reason}` (flush playback NOW), `speaker`,
`voice`, `mode`, `recording`, `status`, `transcript_export`, `ended
{reason,elapsedMs}`, `pong`, `error {code,message}`.

### Call features

- **Mute/unmute** first-class state; client also disables mic tracks, and
  the server drops muted audio regardless (never trust client mute).
- **Push-to-talk**: `mode:'ptt'`, hold-to-talk; release endpoints the
  utterance immediately.
- **Hold/resume**: timer excludes held time; resume returns to pre-hold
  live/muted.
- **Speaker toggle**: client `setSpeaker(on, deviceId?)` — real routing via
  `AudioContext.setSinkId` where Chrome supports it, else gain hint. True
  earpiece/speaker switching is OS-level; browsers mostly can't force it.
- **Timer**: server `elapsedMs` authoritative, client ticks locally.
- **Voice selection**: profiles `default|female|male|narrator|roast|fast`
  (Kokoro names mirror voice-local; hosted IDs from env), switchable mid-call.
- **Reconnect**: socket drop → `connecting`, session kept
  `VOICE_CALL_RECONNECT_GRACE_MS` (60s); client auto-reconnects with
  backoff and resumes via `callId+resumeToken` (timing-safe compare).
- **Recording consent**: OFF by default. Only with explicit
  `recordingConsent:true` is mic pcm buffered (capped); revoking wipes the
  buffer; `exportRecording()` refuses without consent. Transcript export
  (`text|md|json`) is separate and always available to the call owner.
- **Latency**: `LatencyTracker` marks speech_end → stt_final →
  llm_first_token → agent_audio_first per turn; `status().latency`
  avg/p95 vs budget.

### Latency budget (mouth-to-ear target ≤1.5s)

capture 20ms + uplink ~60ms + VAD endpoint 350ms + STT final ~300ms +
LLM first token ~600ms + TTS first audio ~250ms + jitter 120ms, overlapped
by sentence streaming (agent starts speaking sentence 1 while the LLM is
still writing sentence 3). Real numbers from Nigeria to EU/US providers
will often exceed this; Groq chunked STT and Kokoro-on-CPU are the slow
legs, Deepgram+Cartesia the fast path. `VOICE_CALL_VAD_HANGOVER_MS` trades
snappiness vs cutting Wali off mid-thought.

## WebRTC vs WebSocket — honest choice

**Chosen: WebSocket.** Works through Render/Caddy/VPS with zero extra infra
(no STUN/TURN, no UDP ports, same auth token as realtime), trivially
debuggable, and the browser's AEC + our jitter buffer cover the common
case. Costs: TCP head-of-line blocking on lossy links (a lost packet stalls
later audio — audible gaps/freezes on bad mobile data), no built-in Opus
negotiation/FEC/NACK, no native echo-path handling beyond getUserMedia.

WebRTC (LiveKit Cloud/self-host, Daily, mediasoup on the VPS) would give
UDP + Opus + adaptive jitter/FEC and phone-grade loss resilience, at the
price of a media server, TURN for NAT, and much more moving parts on a
4GB box. Upgrade trigger: multi-party calls, or measured WS dropouts
making calls unusable. The session/pipeline layer here is transport-
agnostic (`handleConnection(socket)`) so a WebRTC data/audio bridge can
reuse it.

## Env vars (all optional; stack degrades with notes, never crashes)

```bash
# providers (see docs/VOICE.md for quotas; keys server-side only)
DEEPGRAM_API_KEY=            # streaming STT primary
GROQ_API_KEY=                # Whisper chunked STT fallback
ELEVENLABS_API_KEY=  ELEVENLABS_VOICE_ID=
CARTESIA_API_KEY=    CARTESIA_VOICE_ID=     # KARTESIA_* aliases accepted
KOKORO_BASE_URL=     WHISPER_BASE_URL=      # voice-local legs
# behaviour
VOICE_CALL_STT=auto          # auto|deepgram|groq|local
VOICE_CALL_TTS=auto          # auto|cartesia|kartesia|elevenlabs|kokoro|local
VOICE_CALL_VOICE=default     # default|female|male|narrator|roast|fast
VOICE_CALL_SAMPLE_RATE=16000
VOICE_CALL_VAD_DB=-45        # RMS dBFS speech threshold (raise in noise)
VOICE_CALL_VAD_HANGOVER_MS=350
VOICE_CALL_VAD_MIN_SPEECH_MS=120
VOICE_CALL_BARGE_IN=1        # 0 disables interrupt-on-speech
VOICE_CALL_JITTER_MS=120
VOICE_CALL_MAX_MS=3600000
VOICE_CALL_RECONNECT_GRACE_MS=60000
VOICE_CALL_MAX_CONCURRENT=4
VOICE_CALL_MAX_RECORDING_BYTES=33554432
```

## Core integration (server.js/public — not done here)

```js
const { createCallManager, CLIENT_SNIPPET, TOOL_DEFINITIONS, createToolHandlers }
  = require('./lib/voice-call');
const calls = createCallManager({
  llm: async ({ text, history, signal, onToken }) => { /* router stream */ },
  verifyToken, // same session gate as realtime
  // sttFactory/tts optional — env defaults otherwise. NOTE: pass
  // sttFactory (fresh STT per call), not a shared stt instance.
});
calls.attach(httpServer); // WS /api/voice/call?token=...
// serve CLIENT_SNIPPET at /voice-call-client.js; register TOOL_DEFINITIONS
// with createToolHandlers(calls) in the agent tool registry.
```

Browser: `new WVoiceCall({token, voice, onTranscript, onState, onTimer})`,
`await call.start()`, `call.toggleMute()`, `call.setSpeaker(false)`,
`call.ptt(true/false)`, `call.end()`. Mic needs HTTPS (or localhost).

Agent tools: `voice_call_start/end/mute/hold/interrupt/say/set_voice/
status/export_transcript`.

## Limits (honest)

- **Not a phone call**: no PSTN, no ringing Wali's number, no WhatsApp
  voice. It's an in-app browser call; the tab must stay open (mobile
  browsers suspend mic/AudioContext in background — screen-on required).
- Energy VAD ≠ ML VAD: loud TV/music/fan above threshold counts as speech
  and can false-barge-in; tune `VOICE_CALL_VAD_DB`, or swap in Silero later.
- One user + agent per call; no multi-party, no screen share, no video.
- Hosted STT/TTS are provider-filtered (docs/VOICE.md); only local
  Whisper/Kokoro legs are filter-free. Free-tier quotas burn fast on a
  live call (ElevenLabs ~10min/mo total) — Cartesia/Deepgram/local first.
- Speaker/earpiece routing is best-effort in browsers (above).
- Recording is mic-side pcm only (not agent audio), in-memory, capped.
- Not yet live-tested against real Deepgram/Cartesia/ElevenLabs keys or a
  real browser mic — adapters are unit-tested with injected fetch/WS only.

## Verify

```bash
node --check lib/voice-call.js
node --test "voice-call-tests/*.test.js"
```
