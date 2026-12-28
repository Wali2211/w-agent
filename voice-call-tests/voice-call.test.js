'use strict';
/* Run: node --test "voice-call-tests/*.test.js"  (mock pipeline only, no network/keys) */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { EventEmitter } = require('events');
const vc = require('../lib/voice-call');
const {
  CallSession, createCallManager, canTransition, Vad, JitterBuffer,
  SentenceSplitter, encodeAudioFrame, decodeAudioFrame, floatToPcm16,
  rmsDb, CLIENT_SNIPPET, TOOL_DEFINITIONS, createToolHandlers,
} = vc;

const loudPcm = (ms = 20, rate = 16000, amp = 0.5) =>
  floatToPcm16(new Float32Array(Math.round(rate * ms / 1000)).fill(amp));
const quietPcm = (ms = 20, rate = 16000) =>
  floatToPcm16(new Float32Array(Math.round(rate * ms / 1000)).fill(0.0001));
const frame = (pcm, seq = 0) => encodeAudioFrame({ payload: pcm, seq, sampleRate: 16000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mockStt() {
  return { provider: 'mock', sent: [], flushes: 0, stopped: false, cbs: null,
    start(cbs) { this.cbs = cbs; }, send(p) { this.sent.push(p); },
    flush() { this.flushes++; }, stop() { this.stopped = true; } };
}
function mockSession(over = {}) {
  const sent = [];
  const stt = over.stt || mockStt();
  const session = new CallSession({
    env: {}, stt,
    tts: over.tts || (async ({ text }) => ({ audio: Buffer.from(`AUDIO:${text}`), format: 'pcm16', sampleRate: 22050 })),
    llm: over.llm || (async ({ onToken }) => { onToken('Hello Wali. '); onToken('I can hear you clearly now.'); }),
    onSend: (p) => sent.push(p),
    cfg: { vadMinSpeechMs: 40, vadHangoverMs: 60, ...(over.cfg || {}) },
    ...(over.session || {}),
  });
  return { session, stt, sent, json: () => sent.filter((p) => !Buffer.isBuffer(p)).map((p) => JSON.parse(p)) };
}

test('state machine: legal path + illegal transitions rejected', () => {
  assert.ok(canTransition('idle', 'connecting') && canTransition('live', 'muted'));
  assert.ok(!canTransition('idle', 'live') && !canTransition('ended', 'live'));
  const { session } = mockSession();
  assert.equal(session.state, 'idle');
  session.connect(); assert.equal(session.state, 'connecting');
  session.accept(); assert.equal(session.state, 'live');
  session.mute(); assert.equal(session.state, 'muted'); assert.equal(session.muted, true);
  session.unmute(); assert.equal(session.state, 'live');
  session.toggleMute(); assert.equal(session.state, 'muted');
  session.hold(); assert.equal(session.state, 'on-hold');
  session.resume(); assert.equal(session.state, 'muted', 'resume returns to pre-hold muted');
  session.unmute(); session.end('test');
  assert.equal(session.state, 'ended');
  assert.throws(() => session._setState('live'), /invalid transition/);
  assert.ok(session.timer().display.match(/^\d\d:\d\d$/));
});

test('mute gate: muted/PTT/hold audio dropped server-side, never reaches STT', () => {
  const { session, stt } = mockSession();
  session.accept();
  assert.equal(session.ingestAudio(frame(loudPcm())).accepted, true);
  session.mute();
  const dropped = session.ingestAudio(frame(loudPcm()));
  assert.deepEqual([dropped.accepted, dropped.reason], [false, 'muted']);
  session.unmute(); session.setMode('ptt');
  assert.equal(session.ingestAudio(frame(loudPcm())).reason, 'ptt');
  session.setPttPressed(true);
  assert.equal(session.ingestAudio(frame(loudPcm())).accepted, true);
  session.setPttPressed(false); session.setMode('open'); session.hold();
  assert.equal(session.ingestAudio(frame(loudPcm())).reason, 'hold');
  assert.equal(stt.sent.length, 2, 'only live+ptt-pressed frames reached STT');
  assert.equal(session.stats.framesDroppedMuted, 1);
  session.end();
});

test('VAD: speech_start after min speech, speech_end after hangover, flushes STT', () => {
  const vad = new Vad({ thresholdDb: -45, minSpeechMs: 40, hangoverMs: 60, frameMs: 20 });
  assert.ok(rmsDb(loudPcm()) > -45 && rmsDb(quietPcm()) < -45);
  assert.deepEqual(vad.feed(loudPcm()), []);
  assert.deepEqual(vad.feed(loudPcm()), ['speech_start']);
  assert.deepEqual(vad.feed(quietPcm()), []);
  assert.deepEqual(vad.feed(quietPcm()), []);
  assert.deepEqual(vad.feed(quietPcm()), ['speech_end']);

  const { session, stt } = mockSession();
  session.accept();
  for (let i = 0; i < 3; i++) session.ingestAudio(frame(loudPcm(), i));
  for (let i = 0; i < 4; i++) session.ingestAudio(frame(quietPcm(), 10 + i));
  assert.ok(stt.flushes >= 1, 'endpoint flushed STT');
  session.end();
});

test('mock pipeline: STT final -> LLM tokens -> sentence TTS frames + transcript + latency', async () => {
  const { session, stt, sent } = mockSession();
  const transcripts = [];
  session.on('transcript', (e) => { if (e.final) transcripts.push(e); });
  session.accept();
  // simulate user speech then endpoint (sets latency start), then STT final
  for (let i = 0; i < 3; i++) session.ingestAudio(frame(loudPcm(), i));
  for (let i = 0; i < 4; i++) session.ingestAudio(frame(quietPcm(), 10 + i));
  stt.cbs.onPartial('hel');
  stt.cbs.onFinal('hello agent');
  await sleep(30);
  const audio = sent.filter((p) => Buffer.isBuffer(p)).map(decodeAudioFrame);
  assert.equal(audio.length, 2, 'one TTS frame per sentence');
  assert.ok(audio.every((f) => f.agent && f.codec === 'pcm16'));
  assert.equal(audio[0].payload.toString(), 'AUDIO:Hello Wali.');
  assert.deepEqual(transcripts.map((t) => [t.role, t.text]), [
    ['system', 'Call started'], ['user', 'hello agent'],
    ['agent', 'Hello Wali. I can hear you clearly now.'],
  ]);
  const lat = session.latency.summary();
  assert.equal(lat.turns, 1);
  assert.ok(lat.avgMs < 1500 && lat.budgetMs === 1500, `mock latency ${lat.avgMs}ms within budget`);
  assert.equal(session.agentSpeaking, false);
  const md = session.exportTranscript('md');
  assert.match(md, /Wali: hello agent/);
  assert.match(session.exportTranscript('json'), /"callId"/);
  session.end();
});

test('barge-in: user speech while agent speaks cancels generation + flushes client', async () => {
  let releaseLlm;
  const llm = ({ signal, onToken }) => new Promise((resolve) => {
    onToken('This is a very long answer that keeps going. ');
    releaseLlm = () => resolve();
    signal.addEventListener('abort', () => resolve());
  });
  const ttsCalls = [];
  const { session, sent } = mockSession({
    llm,
    tts: async ({ text }) => { ttsCalls.push(text); await sleep(5); return { audio: Buffer.from('A'), format: 'pcm16' }; },
  });
  session.accept();
  const turn = session.handleUserText('tell me everything');
  await sleep(20);
  assert.equal(session.agentSpeaking, true);
  for (let i = 0; i < 3; i++) session.ingestAudio(frame(loudPcm(), i)); // user talks over agent
  assert.equal(session.stats.bargeIns, 1);
  assert.equal(session.agentSpeaking, false);
  const json = sent.filter((p) => !Buffer.isBuffer(p)).map((p) => JSON.parse(p));
  assert.ok(json.some((m) => m.type === 'interrupted' && m.reason === 'barge_in'));
  const result = await turn;
  assert.equal(result.interrupted, true);
  session.end();
});

test('jitter buffer: holds to target, orders by seq, drops late', () => {
  const jb = new JitterBuffer({ targetMs: 100 });
  jb.push({ seq: 2, payload: Buffer.from('c') }, 1000);
  jb.push({ seq: 1, payload: Buffer.from('b') }, 1000);
  jb.push({ seq: 0, payload: Buffer.from('a') }, 1000);
  assert.deepEqual(jb.popDue(1050), [], 'held inside jitter window');
  assert.deepEqual(jb.popDue(1101).map((f) => f.seq), [0, 1, 2]);
  assert.equal(jb.push({ seq: 1, payload: Buffer.from('late') }, 1200), false);
  assert.equal(jb.stats.droppedLate, 1);
});

test('sentence splitter + frame codec roundtrip', () => {
  const s = new SentenceSplitter();
  assert.deepEqual(s.push('Hello there. How are'), ['Hello there.']);
  assert.deepEqual(s.push(' you today? Fine'), ['How are you today?']);
  assert.deepEqual(s.flush(), ['Fine']);
  const f = decodeAudioFrame(encodeAudioFrame({ codec: 'opus', seq: 7, tsMs: 42, sampleRate: 48000, agent: true, payload: Buffer.from('xy') }));
  assert.deepEqual([f.codec, f.seq, f.tsMs, f.sampleRate, f.agent, f.payload.toString()], ['opus', 7, 42, 48000, true, 'xy']);
  assert.equal(decodeAudioFrame(Buffer.from('rawpcm')).raw, true);
});

test('recording consent: off by default, export refused, revoke wipes', () => {
  const { session } = mockSession();
  session.accept();
  session.ingestAudio(frame(loudPcm()));
  assert.throws(() => session.exportRecording(), /consent/);
  session.setRecordingConsent(true);
  session.ingestAudio(frame(loudPcm()));
  const rec = session.exportRecording();
  assert.equal(rec.audio.toString('ascii', 0, 4), 'RIFF');
  assert.ok(rec.bytes > 0);
  session.setRecordingConsent(false);
  assert.throws(() => session.exportRecording(), /consent/);
  session.end();
});

test('voice profiles + speaker toggle + say()', async () => {
  const { session, sent } = mockSession();
  session.accept();
  assert.equal(session.setVoice('roast'), 'roast');
  assert.throws(() => session.setVoice('nope'), /unknown voice/);
  assert.equal(session.setSpeaker(false), false);
  const out = await session.say('Wake up. Time to work.');
  assert.equal(out.sentences, 2);
  assert.equal(sent.filter((p) => Buffer.isBuffer(p)).length, 2);
  session.end();
});

test('Groq chunked STT + ElevenLabs/Cartesia TTS adapters (injected fetch)', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('groq')) return { ok: true, json: async () => ({ text: ' chunked hello ' }) };
    return { ok: true, arrayBuffer: async () => Buffer.from('AUD').buffer };
  };
  const groq = vc.createGroqChunkedStt({ apiKey: 'test', fetchImpl });
  let final = null;
  groq.start({ onFinal: (t) => { final = t; } });
  groq.send(loudPcm(200));
  await groq.flush();
  assert.equal(final, 'chunked hello');
  assert.match(calls[0].url, /api\.groq\.com/);

  const el = vc.createElevenLabsTts({ apiKey: 'test', voiceId: 'v1', fetchImpl });
  const elOut = await el({ text: 'hi' });
  assert.equal(elOut.format, 'mp3'); assert.match(calls[1].url, /elevenlabs.*v1\/stream/);
  assert.match(JSON.parse(calls[1].init.body).model_id, /flash/);

  const ct = vc.createKartesiaTts({ apiKey: 'test', voiceId: 'v2', fetchImpl });
  const ctOut = await ct({ text: 'hi' });
  assert.equal(ctOut.format, 'pcm16'); assert.match(calls[2].url, /cartesia/);
  assert.equal(calls[2].init.headers['Cartesia-Version'], '2025-04-16');
});

test('Deepgram streaming STT adapter (injected WebSocket)', () => {
  class FakeWs extends EventEmitter {
    constructor(url, opts) { super(); this.url = url; this.opts = opts; this.readyState = 1; this.sent = []; FakeWs.last = this; }
    send(d) { this.sent.push(d); } close() { this.readyState = 3; }
  }
  const dg = vc.createDeepgramStt({ apiKey: 'test', WebSocketImpl: FakeWs });
  const seen = [];
  dg.start({ sampleRate: 16000, onPartial: (t) => seen.push(['p', t]), onFinal: (t) => seen.push(['f', t]) });
  assert.match(FakeWs.last.url, /api\.deepgram\.com\/v1\/listen\?.*encoding=linear16/);
  dg.send(loudPcm());
  FakeWs.last.emit('message', JSON.stringify({ is_final: false, channel: { alternatives: [{ transcript: 'hel' }] } }));
  FakeWs.last.emit('message', JSON.stringify({ is_final: true, channel: { alternatives: [{ transcript: 'hello' }] } }));
  assert.deepEqual(seen, [['p', 'hel'], ['f', 'hello']]);
  dg.flush(); assert.match(FakeWs.last.sent.at(-1), /Finalize/);
  dg.stop(); assert.match(FakeWs.last.sent.at(-1), /CloseStream/);
});

test('manager + WS protocol over mock socket: start/mute/text/end + reconnect resume', async () => {
  const manager = createCallManager({
    env: {}, sttFactory: () => mockStt(),
    tts: async ({ text }) => ({ audio: Buffer.from(`A:${text}`), format: 'pcm16' }),
    llm: async ({ onToken }) => onToken('Copy that, done.'),
  });
  const mkSocket = () => {
    const s = new EventEmitter();
    s.readyState = 1; s.sent = [];
    s.send = (d) => s.sent.push(d);
    s.close = () => { s.readyState = 3; s.emit('close'); };
    s.json = () => s.sent.filter((p) => !Buffer.isBuffer(p)).map((p) => JSON.parse(p));
    return s;
  };
  const sock = mkSocket();
  const getSession = manager.handleConnection(sock, { userId: 'wali' });
  sock.emit('message', JSON.stringify({ type: 'start', voice: 'female' }), false);
  const session = getSession();
  assert.ok(session && session.state === 'live' && session.voice === 'female');
  const welcome = sock.json().find((m) => m.type === 'welcome');
  assert.ok(welcome.callId && welcome.resumeToken);
  sock.emit('message', frame(loudPcm()), true);
  sock.emit('message', JSON.stringify({ type: 'mute' }), false);
  assert.equal(session.state, 'muted');
  sock.emit('message', frame(loudPcm()), true);
  assert.equal(session.stats.framesDroppedMuted, 1);
  sock.emit('message', JSON.stringify({ type: 'unmute' }), false);
  sock.emit('message', JSON.stringify({ type: 'text', text: 'status?' }), false);
  await sleep(20);
  assert.ok(sock.sent.some((p) => Buffer.isBuffer(p)), 'agent audio frame sent');
  // drop + resume with token
  sock.emit('close');
  assert.equal(session.state, 'connecting');
  const sock2 = mkSocket();
  manager.handleConnection(sock2, { userId: 'wali', query: { callId: session.id, resumeToken: welcome.resumeToken } });
  assert.equal(session.state, 'live');
  assert.equal(session.stats.reconnects, 1);
  // bad token refused
  const sock3 = mkSocket();
  manager.handleConnection(sock3, { query: { callId: session.id, resumeToken: 'wrong-token-wrong-token' } });
  assert.ok(sock3.json().some((m) => m.code === 'resume_failed'));
  sock2.emit('message', JSON.stringify({ type: 'end' }), false);
  assert.equal(session.state, 'ended');
  manager.close();
});

test('attach() on real http server: auth gate + ws call end-to-end', async () => {
  const WebSocket = require('ws');
  const manager = createCallManager({
    env: {}, sttFactory: () => mockStt(),
    tts: async () => ({ audio: Buffer.from('A'), format: 'pcm16' }),
    llm: async ({ onToken }) => onToken('Live and clear.'),
    verifyToken: (t) => (t === 'good' ? { id: 'wali' } : null),
  });
  const server = http.createServer();
  manager.attach(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(new Promise((resolve, reject) => {
      const bad = new WebSocket(`ws://127.0.0.1:${port}/api/voice/call?token=bad`);
      bad.on('open', resolve); bad.on('error', reject);
    }), /401/);
    const messages = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/call?token=good`);
    await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
    ws.on('message', (d, isBinary) => messages.push(isBinary ? 'BINARY' : JSON.parse(d.toString()).type));
    ws.send(JSON.stringify({ type: 'start' }));
    await sleep(30);
    ws.send(frame(loudPcm()));
    ws.send(JSON.stringify({ type: 'mute' }));
    ws.send(JSON.stringify({ type: 'text', text: 'hi' }));
    await sleep(50);
    assert.ok(messages.includes('welcome') && messages.includes('state'));
    assert.ok(messages.includes('BINARY'), 'tts audio over real ws');
    ws.send(JSON.stringify({ type: 'end' }));
    await sleep(20); ws.close();
  } finally {
    manager.close();
    await new Promise((r) => server.close(r));
  }
});

test('tools: definitions + handlers drive a call', async () => {
  assert.ok(TOOL_DEFINITIONS.every((t) => t.name.startsWith('voice_call_')));
  const manager = createCallManager({
    env: {}, sttFactory: () => mockStt(),
    tts: async () => ({ audio: Buffer.from('A'), format: 'pcm16' }),
    llm: async ({ onToken }) => onToken('ok.'),
  });
  const tools = createToolHandlers(manager);
  const started = await tools.voice_call_start({ voice: 'male' });
  assert.ok(started.callId && started.wsPath === '/api/voice/call');
  const s = manager.get(started.callId); s.accept();
  assert.equal((await tools.voice_call_mute({ callId: started.callId, muted: true })).muted, true);
  await tools.voice_call_mute({ callId: started.callId, muted: false });
  await tools.voice_call_say({ callId: started.callId, text: 'Announcement.' });
  assert.match((await tools.voice_call_export_transcript({ callId: started.callId })).body, /Announcement/);
  assert.equal((await tools.voice_call_status({})).length, 1);
  await tools.voice_call_end({ callId: started.callId });
  assert.equal(s.state, 'ended');
  await assert.rejects(tools.voice_call_status({ callId: 'nope' }), /no such call/);
  manager.close();
});

test('client snippet: valid JS, has mute/ptt/speaker/worklet+fallback/reconnect', () => {
  const WVoiceCall = new Function(`${CLIENT_SNIPPET}; return WVoiceCall;`)();
  assert.equal(typeof WVoiceCall, 'function');
  for (const needle of ['getUserMedia', 'echoCancellation', 'AudioWorkletNode',
    'createScriptProcessor', 'toggleMute', 'setSpeaker', 'setSinkId', 'ptt(',
    '_flushPlayback', 'resumeToken', 'decodeAudioData']) {
    assert.ok(CLIENT_SNIPPET.includes(needle), `snippet missing ${needle}`);
  }
  const c = new WVoiceCall({ url: 'ws://x' });
  assert.equal(c.timer().display, '00:00');
});

test('no pipeline configured: honest notes, no crash', () => {
  const s = new CallSession({ env: {} });
  assert.ok(s.pipelineNotes.length >= 1, s.pipelineNotes.join(';'));
  s.accept(); s.end();
});
