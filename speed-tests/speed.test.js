'use strict';
/* Run: node --test speed-tests/   (from ~/workspace/w-agent) */
const { test } = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const {
  LatencyTracker, QuotaTracker, ResponseCache, SSEParser, Prefetcher, KeepWarm,
  rankProviders, runParallel, mapParallel, hedge, parseOpenAIStream,
  gzipJson, compressionMiddleware, keepWarmAllowed, warmProviders,
  prefetchCatalogHealth, createAgents, AGENT_CONFIG, createSpeed,
} = require('../lib/speed');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------- latency routing */
test('tracker: EWMA + p50/p95 + circuit breaker', () => {
  const t = new LatencyTracker();
  for (const ttft of [100, 200, 300, 400, 1000]) {
    t.record('p1', { ttftMs: ttft, totalMs: ttft + 1000, outputTokens: 100 });
  }
  const s = t.snapshot('p1');
  assert.equal(s.n, 5);
  assert.equal(s.ttftP50Ms, 300);
  assert.equal(s.ttftP95Ms, 1000);
  assert.ok(s.ttftEwmaMs > 300 && s.ttftEwmaMs < 1000, `ewma ${s.ttftEwmaMs}`);
  assert.ok(s.tokPerSec > 0);
  assert.equal(s.circuitOpen, false);
  for (let i = 0; i < 3; i++) t.record('p1', { ok: false, error: 'boom' });
  assert.equal(t.snapshot('p1').circuitOpen, true);
  assert.ok(t.predictMs('p1') > 60_000, 'circuit-open predicts last-resort');
  assert.equal(t.snapshot('never-seen').cold, true);
});

test('routing: fastest within tier, tier rules never violated', () => {
  const t = new LatencyTracker();
  const feed = (id, ttft, tokMs) => {
    for (let i = 0; i < 6; i++) t.record(id, { ttftMs: ttft, totalMs: ttft + tokMs, outputTokens: 400 });
  };
  feed('slowA', 3000, 20000); feed('fastA', 300, 4000);
  feed('midS', 1500, 8000); feed('fastB', 100, 1000);
  const providers = [
    { id: 'slowA', tier: 'A', power_rank: 1 },
    { id: 'fastA', tier: 'A', power_rank: 9 },
    { id: 'midS', tier: 'S', power_rank: 1 },
    { id: 'fastB', tier: 'B', power_rank: 1 },
  ];
  const sub = rankProviders(providers, { tracker: t, complexity: 'substantive' }).map((p) => p.id);
  assert.deepEqual(sub, ['midS', 'fastA', 'slowA', 'fastB'], 'S first, then A by speed, B last despite being fastest');
  const triv = rankProviders(providers, { tracker: t, complexity: 'trivial' }).map((p) => p.id);
  assert.deepEqual(triv, ['fastA', 'slowA', 'midS', 'fastB'], 'trivial: A workhorse by speed, S preserved, B last');
  // inputs not mutated
  assert.equal(providers[0]._speed, undefined);
});

test('routing: quota exhausted excluded, low quota penalised, all-exhausted keeps last resort', () => {
  const t = new LatencyTracker();
  for (let i = 0; i < 5; i++) {
    t.record('rich', { ttftMs: 500, totalMs: 5500, outputTokens: 400 });
    t.record('poor', { ttftMs: 400, totalMs: 4400, outputTokens: 400 });
    t.record('dead', { ttftMs: 100, totalMs: 1100, outputTokens: 400 });
  }
  const q = new QuotaTracker();
  q.set('rich', { limit: 1000, remaining: 900 });
  q.set('poor', { limit: 1000, remaining: 20 });   // 2% headroom
  q.set('dead', { limit: 1000, remaining: 0 });
  const ranked = rankProviders(
    [{ id: 'dead', tier: 'A' }, { id: 'poor', tier: 'A' }, { id: 'rich', tier: 'A' }],
    { tracker: t, quota: q }).map((p) => p.id);
  assert.deepEqual(ranked, ['rich', 'poor'], 'exhausted dropped; slightly-faster but 2%-quota provider demoted');
  q.set('rich', { limit: 1000, remaining: 0 });
  q.set('poor', { limit: 1000, remaining: 0 });
  const lastResort = rankProviders(
    [{ id: 'dead', tier: 'A' }, { id: 'rich', tier: 'A' }], { tracker: t, quota: q });
  assert.equal(lastResort.length, 2, 'all exhausted: keep candidates rather than return nobody');
  assert.ok(lastResort.every((p) => p._speed.exhausted));
});

/* ------------------------------------------------------------ cache */
test('cache: exact hit, per-chat isolation (exact AND semantic), context guard', () => {
  const c = new ResponseCache();
  c.put({ chatId: 'chatA', prompt: 'What is the capital of Nigeria?', value: { content: 'Abuja' } });
  assert.equal(c.get({ chatId: 'chatA', prompt: 'what is the capital of nigeria' }).value.content, 'Abuja');
  assert.equal(c.get({ chatId: 'chatA', prompt: 'what is the capital of nigeria' }).kind, 'exact');
  // isolation: another chat gets nothing, even semantically identical
  assert.equal(c.get({ chatId: 'chatB', prompt: 'What is the capital of Nigeria?' }), null);
  // semantic-lite within same chat
  const sem = c.get({ chatId: 'chatA', prompt: 'capital of Nigeria what is it?' });
  assert.ok(sem && sem.kind === 'semantic', JSON.stringify(sem));
  // context guard: same chat, different contextHash -> no semantic leak
  c.put({ chatId: 'chatA', contextHash: 'ctx1', prompt: 'summarize the document please now', value: { content: 'S1' } });
  assert.equal(c.get({ chatId: 'chatA', contextHash: 'ctx2', prompt: 'summarize the document please now' }), null);
  assert.equal(c.get({ chatId: 'chatA', contextHash: 'ctx1', prompt: 'summarize the document please now' }).value.content, 'S1');
  // chatId mandatory
  assert.throws(() => c.get({ prompt: 'x' }), /chatId/);
  assert.throws(() => c.put({ prompt: 'x', value: { content: 'y' } }), /chatId/);
  // tool calls / errors never cached
  assert.equal(c.put({ chatId: 'chatA', prompt: 'tool?', value: { content: '', tool_calls: [{ id: '1' }] } }), false);
  assert.equal(c.invalidateChat('chatA') >= 2, true);
  assert.equal(c.get({ chatId: 'chatA', prompt: 'What is the capital of Nigeria?' }), null);
});

test('cache: TTL expiry + LRU eviction', async () => {
  const c = new ResponseCache({ maxEntries: 3 });
  c.put({ chatId: 'a', prompt: 'short lived question one', value: { content: 'x' }, ttlMs: 30 });
  assert.ok(c.get({ chatId: 'a', prompt: 'short lived question one' }));
  await sleep(45);
  assert.equal(c.get({ chatId: 'a', prompt: 'short lived question one' }), null, 'expired');
  for (let i = 0; i < 5; i++) c.put({ chatId: 'a', prompt: `unique question number ${i} xyz`, value: { content: String(i) } });
  assert.ok(c.snapshot().entries <= 3);
  assert.ok(c.snapshot().evictions >= 2);
});

/* ------------------------------------------------------- parallel scheduler */
test('scheduler: concurrency cap + real parallelism speedup', async () => {
  let active = 0, peak = 0;
  const tasks = Array.from({ length: 8 }, (_, i) => ({
    id: `t${i}`,
    run: async () => { active++; peak = Math.max(peak, active); await sleep(40); active--; return i; },
  }));
  const t0 = Date.now();
  const recs = await runParallel(tasks, { concurrency: 4 });
  const ms = Date.now() - t0;
  assert.equal(peak, 4, 'cap respected and used');
  assert.ok(ms < 200, `8x40ms at conc 4 should be ~80ms, was ${ms}ms (serial=320ms)`);
  assert.deepEqual(recs.map((r) => r.value), [0, 1, 2, 3, 4, 5, 6, 7], 'input order preserved');
});

test('scheduler: dependency order, values passed, failure skips dependents', async () => {
  const order = [];
  const recs = await runParallel([
    { id: 'c', deps: ['a', 'b'], run: async ({ results }) => { order.push('c'); return results.get('a') + results.get('b'); } },
    { id: 'a', run: async () => { await sleep(20); order.push('a'); return 2; } },
    { id: 'b', run: async () => { order.push('b'); return 3; } },
    { id: 'bad', run: async () => { throw new Error('nope'); } },
    { id: 'child', deps: ['bad'], run: async () => { order.push('child'); return 1; } },
    { id: 'grandchild', deps: ['child'], run: async () => 1 },
  ], { concurrency: 3 });
  const byId = Object.fromEntries(recs.map((r) => [r.id, r]));
  assert.equal(byId.c.value, 5);
  assert.ok(order.indexOf('c') > order.indexOf('a') && order.indexOf('c') > order.indexOf('b'));
  assert.equal(byId.bad.status, 'error');
  assert.equal(byId.child.status, 'skipped');
  assert.equal(byId.grandchild.status, 'skipped', 'transitive skip');
  assert.ok(!order.includes('child'), 'dependent of failure never ran');
});

test('scheduler: cycle / unknown dep / timeout / mapParallel', async () => {
  await assert.rejects(() => runParallel([
    { id: 'a', deps: ['b'], run: async () => 1 },
    { id: 'b', deps: ['a'], run: async () => 1 },
  ]), /cycle/);
  await assert.rejects(() => runParallel([{ id: 'a', deps: ['ghost'], run: async () => 1 }]), /unknown/);
  const recs = await runParallel([
    { id: 'slow', timeoutMs: 30, run: () => sleep(200) },
    { id: 'after', deps: ['slow'], run: async () => 1 },
  ]);
  assert.equal(recs[0].status, 'timeout');
  assert.equal(recs[1].status, 'skipped');
  assert.deepEqual(await mapParallel([1, 2, 3], async (n) => n * 2, 2), [2, 4, 6]);
});

/* ----------------------------------------------------------------- hedging */
test('hedging: slow primary, fast hedge wins, loser aborted', async () => {
  const aborted = {};
  const attempt = (p, signal) => new Promise((resolve, reject) => {
    const ms = p.id === 'slow' ? 300 : 40;
    const timer = setTimeout(() => resolve({ content: p.id }), ms);
    signal.addEventListener('abort', () => {
      aborted[p.id] = true; clearTimeout(timer);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  });
  const t0 = Date.now();
  const r = await hedge(
    [{ id: 'slow', tier: 'A' }, { id: 'fast', tier: 'A' }],
    attempt, { hedgeDelayMs: 50 });
  const ms = Date.now() - t0;
  assert.equal(r.provider.id, 'fast');
  assert.equal(r.hedged, true);
  assert.ok(ms < 200, `hedged in ${ms}ms vs 300ms primary`);
  await sleep(10);
  assert.equal(aborted.slow, true, 'loser received abort');
});

test('hedging: quota-aware (no hedge into exhausted/low), B never raced, fast primary not hedged', async () => {
  let started = [];
  const attempt = async (p) => { started.push(p.id); await sleep(p.id === 'primary' ? 30 : 10); return { content: p.id }; };
  // primary fast enough: hedge timer never fires
  let r = await hedge([{ id: 'primary', tier: 'S' }, { id: 'second', tier: 'S' }], attempt, { hedgeDelayMs: 200 });
  assert.equal(r.provider.id, 'primary');
  assert.deepEqual(started, ['primary'], 'no wasted second call');
  // exhausted second: skipped even though primary is slow
  started = [];
  const slow = async (p) => { started.push(p.id); await sleep(80); return { content: p.id }; };
  r = await hedge(
    [{ id: 'primary', tier: 'A' }, { id: 'second', tier: 'A', quotaRemaining: 0, quotaLimit: 100 }],
    slow, { hedgeDelayMs: 10 });
  assert.equal(r.provider.id, 'primary');
  assert.deepEqual(started, ['primary'], 'exhausted provider never started');
  assert.ok(r.attempts.some((a) => a.status === 'skipped-quota-or-tier'));
  // B-tier second is fallback only
  started = [];
  r = await hedge([{ id: 'primary', tier: 'A' }, { id: 'second', tier: 'B' }], slow, { hedgeDelayMs: 10 });
  assert.deepEqual(started, ['primary']);
  // primary fails fast -> immediate failover without waiting hedgeDelay
  const t0 = Date.now();
  r = await hedge(
    [{ id: 'primary', tier: 'A' }, { id: 'second', tier: 'A' }],
    async (p) => { if (p.id === 'primary') throw new Error('500'); return { content: 'ok' }; },
    { hedgeDelayMs: 5000 });
  assert.equal(r.provider.id, 'second');
  assert.ok(Date.now() - t0 < 1000, 'failover immediate');
});

/* --------------------------------------------------------------------- SSE */
test('SSE: split chunks, CRLF, comments, tool calls, TTFT', async () => {
  const parser = new SSEParser();
  let events = [];
  events = events.concat(parser.push(': heartbeat\r\ndata: {"a":1}\r\n\r\nda'));
  events = events.concat(parser.push('ta: [DONE]\n\n'));
  assert.equal(events.length, 2);
  assert.equal(events[0].json.a, 1);
  assert.equal(events[1].done, true);

  const frames = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"calc","arguments":"{\\"x\\":"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":"tool_calls"}]}\n\n',
    'data: [DONE]\n\n',
  ].join('');
  async function* body() { // awkward 7-byte splits
    for (let i = 0; i < frames.length; i += 7) { yield Buffer.from(frames.slice(i, i + 7)); await sleep(1); }
  }
  const tokens = [];
  const r = await parseOpenAIStream(body(), { onToken: (t) => tokens.push(t) });
  assert.equal(r.content, 'Hello');
  assert.deepEqual(tokens, ['Hel', 'lo']);
  assert.equal(r.tool_calls[0].function.name, 'calc');
  assert.equal(r.tool_calls[0].function.arguments, '{"x":1}');
  assert.equal(r.finishReason, 'tool_calls');
  assert.ok(r.ttftMs != null && r.ttftMs <= r.totalMs);
});

/* ------------------------------------------- compression / pooling / misc */
test('compression: gzip roundtrip + middleware skips SSE, compresses JSON', async () => {
  const big = { messages: [{ role: 'user', content: 'x'.repeat(5000) }] };
  const gz = gzipJson(big);
  assert.equal(gz.compressed, true);
  assert.ok(gz.gzBytes < gz.rawBytes / 5);
  assert.equal(JSON.parse(zlib.gunzipSync(gz.body).toString()).messages[0].content.length, 5000);
  assert.equal(gzipJson({ a: 1 }).compressed, false, 'tiny bodies not compressed');

  const run = (contentType) => new Promise((resolve) => {
    const headers = {};
    const written = [];
    const res = {
      getHeader: (k) => headers[k.toLowerCase()],
      setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
      removeHeader: () => {},
      write: (chunk) => { written.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; },
      end: (buf) => resolve({ headers, buf: buf ? (Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf))) : Buffer.concat(written) }),
    };
    res.setHeader('Content-Type', contentType);
    compressionMiddleware()({ method: 'GET', headers: { 'accept-encoding': 'gzip' } }, res, () => {
      res.write('y'.repeat(3000));
      res.end();
    });
  });
  const json = await run('application/json');
  assert.equal(json.headers['content-encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(json.buf).toString().length, 3000);
  const sse = await run('text/event-stream');
  assert.equal(sse.headers['content-encoding'], undefined, 'SSE never compressed/buffered');
  assert.equal(sse.buf.toString().length, 3000);

  const { httpsAgent } = createAgents();
  assert.equal(AGENT_CONFIG.keepAlive, true);
  assert.equal(httpsAgent.options.keepAlive, true);
  httpsAgent.destroy();
});

test('keep-warm: opt-in only, Render hard-refused, private allowed', () => {
  assert.equal(keepWarmAllowed('https://sky-md-whatsapp-bot.onrender.com/healthz').ok, false);
  assert.match(keepWarmAllowed('https://x.onrender.com/').reason, /free-hours/);
  assert.equal(keepWarmAllowed('http://127.0.0.1:3000/healthz').ok, true);
  assert.equal(keepWarmAllowed('https://example.com/').ok, false);
  assert.equal(keepWarmAllowed('https://vps.example.com/', { SPEED_KEEP_WARM_HOSTS: 'vps.example.com' }).ok, true);
  const off = new KeepWarm({ env: {} });
  assert.equal(off.start().started, false, 'disabled by default');
  const render = new KeepWarm({ env: { SPEED_KEEP_WARM: '1', SPEED_KEEP_WARM_URL: 'https://a.onrender.com/healthz' } });
  assert.equal(render.start().started, false, 'even opt-in cannot warm Render');
});

test('prefetch + warm: dedupe, stale-while-revalidate, health/models', async () => {
  const pf = new Prefetcher({ ttlMs: 40 });
  let loads = 0;
  const loader = async () => { loads++; await sleep(10); return loads; };
  const [a, b] = await Promise.all([pf.get('k', loader), pf.get('k', loader)]);
  assert.equal(a, 1); assert.equal(b, 1); assert.equal(loads, 1, 'in-flight deduped');
  await sleep(50);
  assert.equal(await pf.get('k', loader), 1, 'stale served immediately');
  await sleep(30);
  assert.equal(await pf.get('k', loader), 2, 'background refresh landed');

  const fakeFetch = async (url) => ({
    ok: true, status: 200,
    json: async () => ({ data: [{ id: 'm1' }, { id: 'm2' }] }),
  });
  const { results } = await prefetchCatalogHealth(
    [{ id: 'p1', base: 'https://api.example.com/v1', key: 'k' },
     { id: 'local', base: 'http://localhost:11434/v1' }],
    { fetchFn: fakeFetch });
  assert.equal(results.length, 1, 'localhost skipped');
  assert.deepEqual(results[0].value.models, ['m1', 'm2']);

  const warmed = await warmProviders(
    [{ id: 'p1', base: 'https://api.example.com/v1' }, { id: 'p2', base: 'https://api.example.com/v1' }],
    { fetchFn: async () => ({ ok: true }) });
  assert.equal(warmed.length, 1, 'same origin warmed once');
  assert.equal(warmed[0].ok, true);
});

test('facade: createSpeed rank/hedge/stats wired together', async () => {
  const speed = createSpeed();
  speed.tracker.record('fastA', { ttftMs: 200, totalMs: 4200, outputTokens: 400 });
  speed.tracker.record('slowA', { ttftMs: 2500, totalMs: 22500, outputTokens: 400 });
  const ranked = speed.rank([{ id: 'slowA', tier: 'A' }, { id: 'fastA', tier: 'A' }]);
  assert.equal(ranked[0].id, 'fastA');
  const r = await speed.hedge(ranked, async (p) => ({ content: p.id, ttftMs: 100, outputTokens: 10 }), { hedgeDelayMs: 1000 });
  assert.equal(r.provider.id, 'fastA');
  const stats = speed.stats();
  assert.ok(stats.providers.length >= 2 && stats.cache && stats.prefetch);
});
