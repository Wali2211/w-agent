# W Agent VOICE stack — design for core/integration

Verified 2026-12-29 against provider pricing/docs as reported that week
(quotas change fast; re-verify in console at signup, Nigeria eligibility
untested). Legitimate only: one account per provider for Wali, no farming,
no leaked/shared keys, no card/top-up unless Wali approves that provider.
Keys ONLY in Render env / VPS `.env` (chmod 600) or encrypted vault — never
chat/repo. This file is design only; core owns `server.js`/`public/`/
`.env.example` implementation.

## Honest shape

Voice is neutral infra, not "uncensored": every hosted TTS/STT below is
filtered by its provider's terms (hate/harassment/sexual content, impersonation
rules still apply at the provider). The uncensored part is the LLM brain
feeding it; the voice layer must never be marketed as abliterated. Only
self-host (Kokoro/Piper/Whisper) has no provider filter — and even there,
voice-cloning consent law/terms below still apply.

## Providers (free allowance, env var)

### STT (speech → text)
| # | Provider | Free allowance | Env | Notes |
|---|---|---|---|---|
| 1 | **Deepgram Nova-3/Flux** | **$200 credit, no card, no expiry** (~43K Nova-3 min; pre-recorded $0.0043/min, streaming $0.0048 promo) | `DEEPGRAM_API_KEY` | Primary. Streaming + diarization + smart format. Parent signup running. |
| 2 | **Groq Whisper** | Free plan: 10 RPM/100 RPD, 1,800 audio-sec/hr, **7,200/day (2h/day)** per model (`whisper-large-v3-turbo`/`-v3`), no card | `GROQ_API_KEY` | Renewable daily — best long-run free STT. Batch only. Caps were cut Dec 2026, watch console limits. |
| 3 | AssemblyAI | $50 credit (~185h pre-recorded reported), no card | `ASSEMBLYAI_API_KEY` | One-time. |
| 4 | Speechmatics | $100 credit new self-serve | `SPEECHMATICS_API_KEY` | One-time; also TTS (first 1M chars free reported). |
| 5 | Gladia | €50 credit reported | `GLADIA_API_KEY` | One-time; live translation. |
| 6 | ElevenLabs Scribe | Shares 10K credits/mo (~30 min at 330 credits/min reported) | `ELEVENLABS_API_KEY` | Shared pool with TTS — spend on TTS first. |
| 7 | Cartesia Ink | Shares 20K credits/mo with Sonic TTS (~11h batch reported) | `CARTESIA_API_KEY` | Shared pool — see TTS. |
| 8 | Rev AI | ~5h one-time credits reported | `REV_AI_ACCESS_TOKEN` | Verify at signup. |
| 9 | Pollinations STT | Pollen balance (daily grants/quests), **key required — NOT keyless** | `POLLINATIONS_API_KEY` | `POST gen.pollinations.ai/v1/audio/transcriptions`, models whisper-large-v3/scribe. 402 = balance exhausted. |
| 10 | Self-host Whisper | Unlimited, own hardware | `WHISPER_BASE_URL` | faster-whisper/whisper.cpp, turbo model CPU-viable. Ultimate fallback. |

Dead/no-free STT (do not queue): Soniox (free credits ended Oct 2025),
OpenAI Whisper API (no free allowance).

### TTS (text → speech)
| # | Provider | Free allowance | Env | Notes |
|---|---|---|---|---|
| 1 | **Deepgram Aura-2/Flux** | Same $200 credit (~6.6M Aura-2 chars at $0.030/1K; Aura-1 $0.015/1K, Flux $0.045/1K) | `DEEPGRAM_API_KEY` | Primary bulk TTS. 7 Aura languages. REST + WebSocket streaming. |
| 2 | **ElevenLabs** | **10,000 credits/mo** (~10 min; ~20K chars on Turbo/Flash API at 0.5 credit/char), no card, **non-commercial + attribution on free** | `ELEVENLABS_API_KEY` | Best quality/cloning audition. Parent signup running. Commercial = Starter $6/mo (Wali decision). |
| 3 | **Cartesia Sonic** | **20,000 credits/mo** (~27 min, 1 credit/char), no card, non-commercial, no cloning on free | `CARTESIA_API_KEY` | Lowest latency; realtime agent voice. Pro $5/mo adds cloning+commercial. |
| 4 | Inworld TTS-2 | $0 On-Demand: up to 70 min included, commercial licence listed | `INWORLD_API_KEY` | Verify whether 70 min renews. |
| 5 | Unreal Speech | 250K chars free plan (period unstated), attribution when publishing | `UNREAL_SPEECH_API_KEY` | Verify period/commercial terms. |
| 6 | Groq Orpheus | Free 10 RPM/100 RPD, 3,600 TPD (`canopylabs/orpheus-v1-english`) | `GROQ_API_KEY` | Tiny; English/Arabic only. |
| 7 | Murf Falcon | $10 credit / ~100K chars reported, no card | `MURF_API_KEY` | One-time. |
| 8 | Smallest.ai Lightning | $10 credits reported, status changed Dec 2026 | `SMALLEST_API_KEY` | Verify before queueing. |
| 9 | Rime / Speechify | In catalog (`RIME_API_KEY`, `SPEECHIFY_API_KEY`) | — | Speechify Simba free chars reported large — verify in console. |
| 10 | Pollinations TTS | Pollen balance, **key required — NOT keyless** | `POLLINATIONS_API_KEY` | `GET gen.pollinations.ai/audio/{text}?voice=nova` or `POST /v1/audio/speech`; voices alloy/echo/nova/… + ElevenLabs voices; models elevenlabs/tts-1/qwen-tts. |
| 11 | AI Horde | Anon key `0000000000` (text/image; voice models sparse/volunteer) | `AIHORDE_API_KEY` | Treat voice as best-effort only; volunteers can see prompts — never private audio/text. |
| 12 | Self-host Kokoro/Piper | Unlimited, own CPU | `KOKORO_BASE_URL` / `PIPER_BASE_URL` | Kokoro-82M (Apache) via Kokoro-FastAPI OpenAI-compatible `/v1/audio/speech`; Piper for tiny footprint. Ultimate fallback. |

Dead TTS (do not queue): PlayHT/PlayAI (shut down 2025-12-31 after Meta
acquisition), Hume Octave (sunset Nov 2026). Fish Audio free = web only
(8K credits/mo, personal, no free API).

## Env vars core must add to `.env.example` (placeholders only)

```bash
# Voice STT/TTS (all optional; stack degrades gracefully)
DEEPGRAM_API_KEY=            # $200 credit, primary STT+TTS
ELEVENLABS_API_KEY=          # 10K credits/mo, quality TTS
CARTESIA_API_KEY=            # 20K credits/mo, realtime TTS + Ink STT
GROQ_API_KEY=                # Whisper STT 2h/day + Orpheus TTS (filtered LLM stays quarantined)
ASSEMBLYAI_API_KEY=
SPEECHMATICS_API_KEY=
GLADIA_API_KEY=
INWORLD_API_KEY=
UNREAL_SPEECH_API_KEY=
MURF_API_KEY=
SMALLEST_API_KEY=
RIME_API_KEY=
SPEECHIFY_API_KEY=
REV_AI_ACCESS_TOKEN=
POLLINATIONS_API_KEY=        # Pollen balance; audio is NOT keyless
AIHORDE_API_KEY=0000000000   # anon default ok
# Self-host voice (VPS/GPU)
WHISPER_BASE_URL=            # e.g. http://localhost:9000
KOKORO_BASE_URL=             # e.g. http://localhost:8880/v1
PIPER_BASE_URL=
# Voice behaviour
VOICE_TTS_PROVIDER=auto      # auto|deepgram|elevenlabs|cartesia|inworld|kokoro|pollinations
VOICE_STT_PROVIDER=auto      # auto|deepgram|groq|assemblyai|whisper
VOICE_TTS_VOICE=             # provider voice id/name, blank = provider default
VOICE_MAX_CHARS=2000         # hard cap per TTS request (credit protection)
VOICE_MAX_AUDIO_SEC=600      # hard cap per STT upload
```

## Integration API for core (proposed, core implements)

Auth: same session/agent-password gate as other `/api/*`. Never expose keys
to browser; all provider calls server-side. Rate-limit per session; log
provider + chars/audio-sec spent (no transcript/text content in logs by
default).

- `GET /api/voice/status` → `{stt:[{provider,configured,free_allowance}],
  tts:[...], defaults:{stt,tts}}` (configured = env/vault key present).
- `POST /api/voice/tts` `{text, voice?, provider?, format?:"mp3"|"wav"|"opus",
  speed?}` → audio bytes (`audio/mpeg` etc.) + headers
  `x-voice-provider`, `x-voice-chars`. Chunk text > provider limit at
  sentence boundaries; enforce `VOICE_MAX_CHARS`.
- `POST /api/voice/stt` multipart `file` (or JSON `{audio_url}` server-fetched
  with SSRF guard) + `{provider?, language?, diarise?}` →
  `{text, language, duration_sec, provider, segments?}`.
  Enforce `VOICE_MAX_AUDIO_SEC` + size cap; delete temp audio after.
- `WS /api/voice/stream` (phase 2, realtime): browser mic → Deepgram Flux /
  Cartesia Ink streaming STT → LLM router → Cartesia Sonic / Deepgram Aura
  streaming TTS. Barge-in = cancel TTS on STT partial. Do not build until
  batch endpoints are live-tested.
- Agent tools (mirror endpoints): `voice_tts(text, voice?)`,
  `voice_stt(audio_ref)`, `voice_status()` — so the agent can speak a reply
  or transcribe an uploaded voice note on request.

Provider call shapes (server-side):
- Deepgram STT: `POST https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true`
  `Authorization: Token $DEEPGRAM_API_KEY`, raw audio body.
  TTS: `POST https://api.deepgram.com/v1/speak?model=aura-2-thalia-en`
  `{text}` → mp3.
- ElevenLabs TTS: `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}`
  `xi-api-key: $ELEVENLABS_API_KEY`, `{text, model_id:"eleven_flash_v2_5"}`
  (Flash = half credits). STT: `POST /v1/speech-to-text` multipart, Scribe.
- Cartesia TTS: `POST https://api.cartesia.ai/tts/bytes`
  `X-API-Key` + `Cartesia-Version` header, `{model_id:"sonic-3", transcript,
  voice:{mode:"id",id}, output_format}`. Verify version header in docs.
- Groq STT: OpenAI-compatible `POST https://api.groq.com/openai/v1/audio/transcriptions`
  multipart `file`+`model=whisper-large-v3-turbo`. TTS:
  `POST /v1/audio/speech` model `canopylabs/orpheus-v1-english`.
- Pollinations: `POST https://gen.pollinations.ai/v1/audio/speech` /
  `/v1/audio/transcriptions`, `Authorization: Bearer $POLLINATIONS_API_KEY`.
  Handle 401 (bad key) vs 402 (Pollen exhausted → fall through, don't retry).

## Fallback chains (auto mode)

TTS: Deepgram Aura (bulk, $200 pool) → Cartesia Sonic (realtime/low-latency
or Deepgram down) → ElevenLabs Flash (quality/cloned voice, conserve 10K/mo:
only when user picks ElevenLabs voice or `quality:"high"`) → Inworld →
Unreal → Groq Orpheus → Pollinations (if Pollen > 0) → Kokoro self-host →
browser `speechSynthesis` (client-side last resort, zero server cost).
STT: Groq Whisper (renewable 2h/day, spend first) → Deepgram Nova-3
(streaming/diarisation/long files) → AssemblyAI → Speechmatics → Gladia →
Cartesia Ink → Pollinations → self-host Whisper → browser Web Speech API
(client-side, Chrome-only, last resort).

Rules: fall through on 401/402/429/5xx/timeout (no retry storm: 1 retry,
then next provider); never fall through on content-policy refusal to a
provider with weaker policy for the same text (that is evasion — surface the
refusal); cache TTS by hash(text+voice+provider) in workspace to save credits;
show provider used in UI.

## Uncensored notes + voice-cloning consent (hard rules)

- Hosted voice = filtered. Roast/profanity text may be refused or flagged by
  ElevenLabs/Cartesia/Deepgram terms; self-host Kokoro/Piper is the only
  no-provider-filter TTS. Do not route around a provider refusal (above).
- **Cloning: only Wali's own voice, or a voice with documented explicit
  consent of the speaker.** No cloning celebrities, private individuals,
  minors, or voices scraped from social media. ElevenLabs/Cartesia/Inworld
  require consent attestation; free tiers mostly exclude cloning anyway
  (Cartesia free: no cloning; ElevenLabs free: no instant clone).
- No impersonation/deception: cloned-voice output must not be presented as
  the real person speaking; label AI-generated audio where published.
  No voice phishing, fake emergency/family calls, or fraud — ever.
- Free-tier licence: ElevenLabs + Cartesia free output is non-commercial
  (ElevenLabs also attribution). Monetised video/ads/client work needs a
  paid plan or Deepgram/Inworld/self-host output. Track which provider made
  each file (header/log) so licence is provable.
- Privacy: audio sent to hosted STT leaves the box. Warn in UI; prefer
  self-host Whisper for sensitive recordings. AI Horde volunteers can see
  prompts — never private content there.

## Signup queue order (parent/browser, Wali's Gmail)

1. Deepgram (running) → `DEEPGRAM_API_KEY`. Blocker: captcha/email verify.
2. ElevenLabs (running) → `ELEVENLABS_API_KEY`.
3. Cartesia https://cartesia.ai → `CARTESIA_API_KEY` (20K/mo).
4. Groq https://console.groq.com → `GROQ_API_KEY` (Whisper+Orpheus; LLM
   stays quarantined/filtered).
5. Inworld, Unreal Speech, Murf (verify offers at signup).
6. AssemblyAI / Speechmatics / Gladia (one-time STT credits — claim when
   Deepgram pool runs low, not all at once if expiry applies).
Stop at captcha/phone/card and report; do not evade.
