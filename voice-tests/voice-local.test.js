'use strict';
/* Run: node --test "voice-tests/*.test.js"   (from ~/workspace/w-agent; mock servers only, no models/network) */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createVoiceLocal, VoiceLocalError, VOICE_PROFILES, _internals } = require('../lib/voice-local');

function mock(handler) {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        seen.push({ method: req.method, url: req.url, headers: req.headers, body });
        handler(req, res, body);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({
      server, seen, base: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((r) => server.close(r)),
    }));
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const wav = (payload) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(40), Buffer.from(payload)]);

test('internals: base/order/chunk parsing', () => {
  assert.equal(_internals.normalizeBase('http://localhost:8880/v1/'), 'http://localhost:8880/v1');
  assert.equal(_internals.normalizeBase('ftp://x'), null);
  assert.equal(_internals.normalizeBase(''), null);
  assert.equal(_internals.displayBase('http://user:pass@localhost:8880/v1'), 'http://localhost:8880/v1');
  assert.deepEqual(_internals.parseOrder('piper,kokoro,piper,bogus', _internals.TTS_PROVIDERS, []), ['piper', 'kokoro']);
  assert.deepEqual(_internals.parseOrder('', _internals.TTS_PROVIDERS, ['kokoro']), ['kokoro']);
  const chunks = _internals.chunkText('One sentence here. '.repeat(60), 200);
  assert.ok(chunks.length > 1 && chunks.every((c) => c.length <= 200));
  assert.deepEqual(_internals.chunkText('  '), []);
  assert.ok(VOICE_PROFILES.roast.speed > 1 && VOICE_PROFILES.female.voices.kokoro);
});

test('kokoro TTS: OpenAI shape, profile voice, cache hit', async () => {
  const m = await mock((req, res, body) => {
    if (req.url === '/v1/audio/speech') {
      const parsed = JSON.parse(body.toString());
      assert.equal(parsed.model, 'kokoro');
      assert.equal(parsed.voice, 'af_bella'); // female profile
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(Buffer.from('MP3DATA'));
    } else json(res, 404, {});
  });
  try {
    const v = createVoiceLocal({ env: {}, kokoro: { baseUrl: `${m.base}/v1` } });
    const out = await v.tts({ text: 'hello wali', profile: 'female' });
    assert.equal(out.provider, 'kokoro');
    assert.equal(out.audio.toString(), 'MP3DATA');
    assert.equal(out.mime, 'audio/mpeg');
    assert.equal(out.cached, false);
    const again = await v.tts({ text: 'hello wali', profile: 'female' });
    assert.equal(again.cached, true);
    assert.equal(m.seen.filter((s) => s.url === '/v1/audio/speech').length, 1, 'cache avoids 2nd call');
  } finally { await m.close(); }
});

test('fallback: kokoro 500 -> piper WAV; attempts recorded', async () => {
  const kokoro = await mock((req, res) => json(res, 500, { error: 'boom' }));
  const piper = await mock((req, res, body) => {
    assert.equal(req.url, '/synthesize');
    assert.equal(JSON.parse(body.toString()).text, 'fallback please');
    res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(wav('PIPER'));
  });
  try {
    const v = createVoiceLocal({ env: {}, kokoro: { baseUrl: kokoro.base }, piper: { baseUrl: piper.base } });
    const out = await v.tts({ text: 'fallback please' });
    assert.equal(out.provider, 'piper');
    assert.equal(out.format, 'wav');
    assert.ok(out.audio.includes(Buffer.from('PIPER')));
    assert.deepEqual(out.attempts.map((a) => [a.provider, a.ok]), [['kokoro', false], ['piper', true]]);
  } finally { await kokoro.close(); await piper.close(); }
});

test('fallback: unreachable kokoro -> qwen3; order env respected', async () => {
  const qwen = await mock((req, res) => {
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(Buffer.from('QWEN'));
  });
  try {
    const v = createVoiceLocal({
      env: { VOICE_LOCAL_TTS_ORDER: 'qwen3,kokoro' },
      kokoro: { baseUrl: 'http://127.0.0.1:1' }, qwen3: { baseUrl: `${qwen.base}/v1` },
    });
    const out = await v.tts({ text: 'hi' });
    assert.equal(out.provider, 'qwen3');
    assert.equal(qwen.seen[0].url, '/v1/audio/speech');
  } finally { await qwen.close(); }
});

test('400 does not fall through; all-fail error carries attempts', async () => {
  const bad = await mock((req, res) => json(res, 400, { error: 'bad voice' }));
  const piper = await mock((req, res) => { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(wav('X')); });
  try {
    const v = createVoiceLocal({ env: {}, kokoro: { baseUrl: bad.base }, piper: { baseUrl: piper.base } });
    await assert.rejects(v.tts({ text: 'hi' }), (err) => {
      assert.ok(err instanceof VoiceLocalError);
      assert.equal(err.code, 'all_failed');
      assert.equal(err.attempts.length, 1, 'stopped at 400, piper not tried');
      return true;
    });
    assert.equal(piper.seen.length, 0);
  } finally { await bad.close(); await piper.close(); }
});

test('guards: not configured, too long, cloning consent, unknown provider', async () => {
  const v = createVoiceLocal({ env: {} });
  await assert.rejects(v.tts({ text: 'hi' }), /no local TTS provider configured/);
  await assert.rejects(v.stt({ audio: Buffer.from('x') }), /WHISPER_BASE_URL/);
  const v2 = createVoiceLocal({ env: { VOICE_LOCAL_MAX_CHARS: '100' }, kokoro: { baseUrl: 'http://127.0.0.1:1' } });
  await assert.rejects(v2.tts({ text: 'x'.repeat(101) }), /exceeds/);
  await assert.rejects(v2.tts({ text: 'hi', refAudio: 'data:audio/wav;base64,AA==' }), /consent/);
  await assert.rejects(v2.tts({ text: 'hi', provider: 'nope' }), /unknown provider/);
  await assert.rejects(v2.tts({ text: '  ' }), /text is required/);
});

test('whisper STT: multipart OpenAI shape + whisper.cpp /inference fallback', async () => {
  const m = await mock((req, res, body) => {
    if (req.url === '/v1/audio/transcriptions') return json(res, 404, {});
    if (req.url === '/inference') {
      assert.match(req.headers['content-type'], /multipart\/form-data/);
      assert.ok(body.includes(Buffer.from('FAKEAUDIO')));
      return json(res, 200, { text: '  hello from whisper  ', language: 'en' });
    }
    return json(res, 404, {});
  });
  try {
    const v = createVoiceLocal({ env: {}, whisper: { baseUrl: m.base } });
    // base without /v1: first probe is /audio/transcriptions on this mock -> 404 -> /inference
    const out = await v.stt({ audio: Buffer.from('FAKEAUDIO'), filename: 'note.ogg', mime: 'audio/ogg' });
    assert.equal(out.text, 'hello from whisper');
    assert.equal(out.provider, 'whisper');
  } finally { await m.close(); }
});

test('health + status + voices never throw, report configured/up', async () => {
  const kokoro = await mock((req, res) => {
    if (req.url === '/v1/models') return json(res, 200, { data: [{ id: 'kokoro' }] });
    if (req.url === '/v1/audio/voices') return json(res, 200, { voices: [{ id: 'af_heart' }, 'am_adam'] });
    return json(res, 404, {});
  });
  try {
    const v = createVoiceLocal({ env: {}, kokoro: { baseUrl: `${kokoro.base}/v1` },
      whisper: { baseUrl: 'http://127.0.0.1:1' } });
    const h = await v.health({ timeoutMs: 1500 });
    assert.equal(h.ttsOk, true);
    assert.equal(h.sttOk, false);
    assert.equal(h.tts.find((t) => t.provider === 'kokoro').ok, true);
    assert.equal(h.tts.find((t) => t.provider === 'piper').configured, false);
    const s = v.status();
    assert.equal(s.local, true);
    assert.equal(s.providerFilter, false);
    assert.ok(s.profiles.includes('roast'));
    const voices = await v.voices('kokoro');
    assert.deepEqual(voices.kokoro.voices, ['af_heart', 'am_adam']);
  } finally { await kokoro.close(); }
});

test('long text chunks and concatenates (mp3)', async () => {
  let calls = 0;
  const m = await mock((req, res) => {
    calls += 1;
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(Buffer.from(`[${calls}]`));
  });
  try {
    const v = createVoiceLocal({ env: {}, kokoro: { baseUrl: m.base } });
    const out = await v.tts({ text: 'Sentence one is here. '.repeat(40), chunkChars: 200 });
    assert.ok(out.chunks > 1 && calls === out.chunks);
    assert.ok(out.audio.toString().startsWith('[1][2]'));
  } finally { await m.close(); }
});

test('env config: aliases and bearer key', async () => {
  const m = await mock((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer testkey');
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(Buffer.from('OK'));
  });
  try {
    const v = createVoiceLocal({ env: {
      QWEN3_TTS_BASE_URL: `${m.base}/v1/`, QWEN_TTS_API_KEY: 'testkey',
    } });
    const out = await v.tts({ text: 'hi', provider: 'qwen3' });
    assert.equal(out.audio.toString(), 'OK');
    assert.equal(v.providers().tts.find((t) => t.provider === 'qwen3').configured, true);
  } finally { await m.close(); }
});
