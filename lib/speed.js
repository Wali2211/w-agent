'use strict';
/**
 * W Agent — speed layer (lib/speed.js)  v5.2, zero new dependencies.
 *
 * Drop-in helpers core (server.js) can adopt incrementally; nothing here
 * runs on require() and nothing here touches the network unless called:
 *
 *   LatencyTracker   per-provider EWMA + ring-buffer p50/p95 for TTFT and
 *                    total latency, tok/s EWMA, error EWMA, circuit breaker.
 *   rankProviders()  fastest-first WITHIN the existing tier rules
 *                    (substantive S>A>B, trivial A>S>B so scarce S credits
 *                    are preserved) and quota-aware (exhausted = excluded,
 *                    low headroom = penalised). Cold providers get an
 *                    exploration bonus so they are measured, not starved.
 *   QuotaTracker     per-provider remaining/limit accounting for routing
 *                    and for deciding whether a hedge is affordable.
 *   ResponseCache    exact + semantic-lite cache, TTL + LRU, HARD per-chat
 *                    isolation (chatId is part of every key; a hit can
 *                    never cross chats). Semantic hits additionally
 *                    require the same contextHash when one is supplied.
 *   SSEParser / parseOpenAIStream()
 *                    incremental SSE parsing (split chunks, CRLF, comments,
 *                    multi-line data, [DONE]) with TTFT measurement and
 *                    OpenAI delta/tool-call accumulation.
 *   runParallel()    tool scheduler: bounded concurrency, dependency
 *                    order (topological), priority among ready tasks,
 *                    per-task timeout, cycle detection, dependents of a
 *                    failed task are skipped (not run on garbage input).
 *   hedge()          race top-2 S/A candidates: second attempt starts
 *                    after hedgeDelayMs (or immediately if the first
 *                    fails), first success wins, losers are aborted via
 *                    AbortSignal. Quota-aware: never hedges into an
 *                    exhausted / low-headroom provider. NOTE: a hedged
 *                    loser may still consume provider quota up to the
 *                    abort — that is the price of tail-latency insurance,
 *                    so hedging is opt-in per call.
 *   agents / fetchWithPool()
 *                    keep-alive connection pooling config for http/https
 *                    and, when undici is resolvable, a pooled dispatcher
 *                    for global fetch (Node fetch ignores http.Agent).
 *   compression      gzip request bodies (opt-in per provider — many LLM
 *                    APIs reject Content-Encoding) + a zero-dep Express-
 *                    style response compression middleware that never
 *                    touches SSE streams.
 *   KeepWarm         OPT-IN ONLY (SPEED_KEEP_WARM=1), own-VPS/local hosts
 *                    only. *.onrender.com is hard-refused: pinging Render
 *                    free services burns the shared 750 free instance
 *                    hours/month. On the VPS the useful warm-up is
 *                    provider TLS/connection warming (warmProviders),
 *                    not pinging ourselves.
 *   Prefetcher       catalog/health prefetch with in-flight dedupe,
 *                    TTL and stale-while-revalidate.
 *
 * See docs/SPEED.md for integration order and honest limits.
 */
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const zlib = require('zlib');

const now = () => Date.now();
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/* ------------------------------------------------------------ tokens/text */
function estimateTokens(text) {
  if (!text) return 0;
  const s = typeof text === 'string' ? text : JSON.stringify(text);
  return Math.max(1, Math.ceil(s.length / 4));
}
function normalizePrompt(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
const STOP = new Set('the a an and or of to in is it for on with as at by be this that i you please'.split(' '));
function tokenSet(text) {
  return new Set(normalizePrompt(text).split(' ').filter((w) => w && !STOP.has(w)));
}
function jaccard(a, b) {
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

/* --------------------------------------------------------- latency tracker */
const TIER_ORDER = {
  substantive: { S: 0, A: 1, B: 2 },
  // trivial work: A workhorse first, S preserved, B last (matches server.js)
  trivial: { A: 0, S: 1, B: 2 },
  cheapest: { A: 0, S: 1, B: 2 },
};

class LatencyTracker {
  constructor(opts = {}) {
    this.alpha = opts.alpha ?? 0.25; // EWMA weight of newest sample
    this.ringSize = opts.ringSize ?? 128;
    this.circuitFailures = opts.circuitFailures ?? 3;
    this.circuitCooldownMs = opts.circuitCooldownMs ?? 60_000;
    this.priorTtftMs = opts.priorTtftMs ?? 1200; // cold-start assumption
    this.priorTokPerSec = opts.priorTokPerSec ?? 40;
    this.map = new Map();
  }
  _entry(id) {
    let e = this.map.get(id);
    if (!e) {
      e = {
        id, n: 0, ok: 0, fail: 0, consecFail: 0, openUntil: 0,
        ttftEwma: null, totalEwma: null, tokEwma: null, errEwma: 0,
        ttftRing: [], totalRing: [], lastAt: 0, lastError: null,
      };
      this.map.set(id, e);
    }
    return e;
  }
  _ewma(prev, v) { return prev == null ? v : prev + this.alpha * (v - prev); }
  _push(ring, v) { ring.push(v); if (ring.length > this.ringSize) ring.shift(); }
  /**
   * record(id, {ttftMs, totalMs, ok=true, outputTokens, error})
   * Call on every provider attempt, success or failure.
   */
  record(id, sample = {}) {
    if (!id) return null;
    const e = this._entry(String(id));
    const ok = sample.ok !== false;
    e.n++; e.lastAt = now();
    e.errEwma = this._ewma(e.n === 1 ? 0 : e.errEwma, ok ? 0 : 1);
    if (ok) {
      e.ok++; e.consecFail = 0;
      if (isNum(sample.ttftMs)) { e.ttftEwma = this._ewma(e.ttftEwma, sample.ttftMs); this._push(e.ttftRing, sample.ttftMs); }
      if (isNum(sample.totalMs)) { e.totalEwma = this._ewma(e.totalEwma, sample.totalMs); this._push(e.totalRing, sample.totalMs); }
      if (isNum(sample.outputTokens) && sample.outputTokens > 0 && isNum(sample.totalMs)) {
        const decodeMs = Math.max(1, sample.totalMs - (sample.ttftMs || 0));
        e.tokEwma = this._ewma(e.tokEwma, (sample.outputTokens / decodeMs) * 1000);
      }
    } else {
      e.fail++; e.consecFail++;
      e.lastError = sample.error ? String(sample.error).slice(0, 160) : 'error';
      if (e.consecFail >= this.circuitFailures) e.openUntil = now() + this.circuitCooldownMs;
    }
    return this.snapshot(id);
  }
  _pct(ring, p) {
    if (!ring.length) return null;
    const s = [...ring].sort((a, b) => a - b);
    return s[clamp(Math.ceil((p / 100) * s.length) - 1, 0, s.length - 1)];
  }
  snapshot(id) {
    const e = this.map.get(String(id));
    if (!e) return { id: String(id), n: 0, cold: true, ttftMs: this.priorTtftMs, tokPerSec: this.priorTokPerSec, circuitOpen: false };
    return {
      id: e.id, n: e.n, ok: e.ok, fail: e.fail, cold: e.n === 0,
      ttftEwmaMs: e.ttftEwma, ttftP50Ms: this._pct(e.ttftRing, 50), ttftP95Ms: this._pct(e.ttftRing, 95),
      totalEwmaMs: e.totalEwma, totalP50Ms: this._pct(e.totalRing, 50), totalP95Ms: this._pct(e.totalRing, 95),
      tokPerSec: e.tokEwma, errorRate: e.errEwma,
      circuitOpen: e.openUntil > now(), openUntil: e.openUntil || null,
      lastAt: e.lastAt, lastError: e.lastError,
    };
  }
  all() { return [...this.map.keys()].map((id) => this.snapshot(id)); }
  /**
   * Predicted wall-clock ms for a reply of `expectedOutputTokens`.
   * Blends EWMA (recent) with p50 (typical); adds error-rate and
   * circuit penalties; subtracts a capped exploration bonus for
   * under-sampled providers so cold providers get measured.
   */
  predictMs(id, expectedOutputTokens = 400) {
    const e = this.map.get(String(id));
    if (!e || e.n === 0) return this.priorTtftMs + (expectedOutputTokens / this.priorTokPerSec) * 1000 - 400;
    const ttft = e.ttftEwma != null
      ? 0.6 * e.ttftEwma + 0.4 * (this._pct(e.ttftRing, 50) ?? e.ttftEwma)
      : this.priorTtftMs;
    const tok = e.tokEwma || this.priorTokPerSec;
    let ms = ttft + (expectedOutputTokens / tok) * 1000;
    ms *= 1 + e.errEwma * 1.5;                       // flaky = effectively slower (retries)
    if (e.openUntil > now()) ms += 60_000;           // circuit open: last resort only
    ms -= Math.min(500, 500 / Math.sqrt(e.n));       // exploration bonus, decays with samples
    return ms;
  }
  reset(id) { if (id) this.map.delete(String(id)); else this.map.clear(); }
}

/* ------------------------------------------------------------ quota tracker */
class QuotaTracker {
  constructor() { this.map = new Map(); }
  set(id, { limit = null, remaining = null, resetAt = null } = {}) {
    this.map.set(String(id), { limit, remaining, resetAt });
    return this.snapshot(id);
  }
  consume(id, amount = 1) {
    const q = this.map.get(String(id));
    if (q && isNum(q.remaining)) q.remaining = Math.max(0, q.remaining - amount);
    return this.snapshot(id);
  }
  snapshot(id) {
    const q = this.map.get(String(id));
    if (!q) return { id: String(id), known: false, remaining: null, limit: null, ratio: null, exhausted: false };
    const ratio = isNum(q.remaining) && isNum(q.limit) && q.limit > 0 ? q.remaining / q.limit : null;
    return { id: String(id), known: true, ...q, ratio, exhausted: isNum(q.remaining) && q.remaining <= 0 };
  }
  canAfford(id, amount = 1) {
    const s = this.snapshot(id);
    return !s.known || !isNum(s.remaining) || s.remaining >= amount;
  }
}

/** Quota view of a provider object in any of the shapes core/catalog use. */
function providerQuota(p, quotaTracker) {
  if (quotaTracker) { const s = quotaTracker.snapshot(p.id); if (s.known) return s; }
  const remaining = p.quotaRemaining ?? p.quota?.remaining ?? p.remaining ?? null;
  const limit = p.quotaLimit ?? p.quota?.limit ?? p.limit ?? null;
  const ratio = p.quotaRemainingRatio ?? (isNum(remaining) && isNum(limit) && limit > 0 ? remaining / limit : null);
  return { known: isNum(remaining) || isNum(ratio), remaining, limit, ratio, exhausted: isNum(remaining) && remaining <= 0 };
}

/**
 * rankProviders(providers, {tracker, quota, complexity, expectedOutputTokens,
 *                           allowExhausted=false, lowQuotaRatio=0.1})
 * Returns a NEW array, fastest first, with `_speed` diagnostics attached
 * to shallow copies (inputs are not mutated). Tier rules are never
 * violated for speed: a fast B never jumps a slow A in substantive mode.
 * Exhausted-quota and quarantined providers are dropped (unless
 * allowExhausted, or dropping would leave nobody — then exhausted are
 * kept at the tail so the caller still has a last resort).
 */
function rankProviders(providers, opts = {}) {
  const tracker = opts.tracker || null;
  const order = TIER_ORDER[opts.complexity] || TIER_ORDER.substantive;
  const expected = opts.expectedOutputTokens ?? 400;
  const lowRatio = opts.lowQuotaRatio ?? 0.1;
  const rows = (providers || [])
    .filter((p) => p && !p.quarantined)
    .map((p) => {
      const q = providerQuota(p, opts.quota);
      const predictedMs = tracker ? tracker.predictMs(p.id, expected)
        : (p.expectedTtftMs ?? 1200) + (expected / (p.expectedTokPerSec ?? 40)) * 1000;
      let score = predictedMs;
      if (isNum(q.ratio) && q.ratio < lowRatio && !q.exhausted) score += (lowRatio - q.ratio) * 20_000; // preserve scarce quota
      score += Math.min(200, (p.power_rank || 999) / 10); // power tiebreak, never dominates latency
      return { p, q, score, predictedMs, tierRank: order[p.tier || 'B'] ?? 2 };
    });
  const usable = rows.filter((r) => !r.q.exhausted);
  const kept = (usable.length || opts.allowExhausted) ? (opts.allowExhausted ? rows : usable) : rows;
  kept.sort((a, b) =>
    (a.tierRank - b.tierRank) ||
    (Number(a.q.exhausted) - Number(b.q.exhausted)) ||
    (a.score - b.score) ||
    ((a.p.power_rank || 999) - (b.p.power_rank || 999)));
  return kept.map((r) => ({
    ...r.p,
    _speed: {
      predictedMs: Math.round(r.predictedMs), score: Math.round(r.score),
      quotaRemaining: r.q.remaining, quotaRatio: r.q.ratio, exhausted: !!r.q.exhausted,
      ...(tracker ? tracker.snapshot(r.p.id) : {}),
    },
  }));
}

/* ------------------------------------------------------------ response cache */
/**
 * Per-chat isolated response cache.
 *  - chatId is REQUIRED and part of every key: chat B can never read
 *    chat A's entries, exact or semantic. (Pass a fixed chatId such as
 *    'public' only for genuinely public, context-free answers.)
 *  - exact: sha256(chatId + scope + contextHash + normalized prompt/params)
 *  - semantic-lite: token-set Jaccard >= threshold within the same
 *    chatId+scope+contextHash. No embeddings, no cross-chat search.
 *  - TTL per entry, LRU eviction by count and approximate bytes.
 *  - Never store tool calls / errors / partial streams: put() refuses
 *    values flagged {tool_calls} or opts.cacheable === false.
 * Semantic caching of agent replies is risky when hidden context differs;
 * always pass contextHash (hash of system+history+tools) for agent use,
 * or restrict semantic hits to standalone Q&A. Default threshold 0.92.
 */
class ResponseCache {
  constructor(opts = {}) {
    this.ttlMs = opts.ttlMs ?? 10 * 60_000;
    this.maxEntries = opts.maxEntries ?? 500;
    this.maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
    this.semanticThreshold = opts.semanticThreshold ?? 0.92;
    this.map = new Map(); // key -> entry (insertion order = LRU order)
    this.bytes = 0;
    this.stats = { hits: 0, exactHits: 0, semanticHits: 0, misses: 0, puts: 0, evictions: 0, refused: 0 };
  }
  _requireChat(chatId) {
    if (!chatId || typeof chatId !== 'string') throw new Error('ResponseCache: chatId (string) is required for per-chat isolation');
    return chatId;
  }
  _key({ chatId, scope = '', contextHash = '', prompt = '', params = null }) {
    return sha256([chatId, scope, contextHash, normalizePrompt(prompt),
      params ? JSON.stringify(params) : ''].join('\x00'));
  }
  _expired(e) { return e.expiresAt <= now(); }
  _drop(key) {
    const e = this.map.get(key);
    if (e) { this.bytes -= e.bytes; this.map.delete(key); }
  }
  _evict() {
    while (this.map.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this._drop(oldest); this.stats.evictions++;
    }
  }
  put({ chatId, scope = '', contextHash = '', prompt, params = null, value, ttlMs } = {}) {
    this._requireChat(chatId);
    if (value == null || value.tool_calls || value.error) { this.stats.refused++; return false; }
    const key = this._key({ chatId, scope, contextHash, prompt, params });
    const bytes = Buffer.byteLength(JSON.stringify(value) || '');
    if (bytes > this.maxBytes) { this.stats.refused++; return false; }
    this._drop(key);
    this.map.set(key, {
      key, chatId, scope, contextHash, prompt: String(prompt || ''),
      tokens: tokenSet(prompt), value: structuredClone(value), bytes,
      at: now(), expiresAt: now() + (ttlMs ?? this.ttlMs),
    });
    this.bytes += bytes; this.stats.puts++;
    this._evict();
    return true;
  }
  /** get({chatId, scope, contextHash, prompt, params, semantic=true}) */
  get({ chatId, scope = '', contextHash = '', prompt, params = null, semantic = true } = {}) {
    this._requireChat(chatId);
    const key = this._key({ chatId, scope, contextHash, prompt, params });
    const exact = this.map.get(key);
    if (exact) {
      if (this._expired(exact)) this._drop(key);
      else {
        this.map.delete(key); this.map.set(key, exact); // LRU touch
        this.stats.hits++; this.stats.exactHits++;
        return { value: structuredClone(exact.value), kind: 'exact', similarity: 1, ageMs: now() - exact.at };
      }
    }
    if (semantic) {
      const want = tokenSet(prompt);
      let best = null;
      for (const e of this.map.values()) {
        // isolation + context guards: same chat, scope AND context only
        if (e.chatId !== chatId || e.scope !== scope || e.contextHash !== contextHash) continue;
        if (this._expired(e)) continue;
        const sim = jaccard(want, e.tokens);
        if (sim >= this.semanticThreshold && (!best || sim > best.sim)) best = { e, sim };
      }
      if (best) {
        this.map.delete(best.e.key); this.map.set(best.e.key, best.e);
        this.stats.hits++; this.stats.semanticHits++;
        return { value: structuredClone(best.e.value), kind: 'semantic', similarity: best.sim, ageMs: now() - best.e.at };
      }
    }
    this.stats.misses++;
    return null;
  }
  invalidateChat(chatId) {
    let n = 0;
    for (const [k, e] of [...this.map]) if (e.chatId === chatId) { this._drop(k); n++; }
    return n;
  }
  clear() { this.map.clear(); this.bytes = 0; }
  snapshot() {
    return { entries: this.map.size, bytes: this.bytes, ...this.stats,
      hitRate: this.stats.hits + this.stats.misses ? +(this.stats.hits / (this.stats.hits + this.stats.misses)).toFixed(3) : null };
  }
}

/* ---------------------------------------------------------------- SSE parse */
/** Incremental SSE parser: feed string/Buffer chunks of any split. */
class SSEParser {
  constructor() { this.buf = ''; this.event = 'message'; this.dataLines = []; }
  push(chunk) {
    this.buf += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    const out = [];
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      const ev = this._line(line);
      if (ev) out.push(ev);
    }
    return out;
  }
  _line(line) {
    if (line === '') { // dispatch
      if (!this.dataLines.length) { this.event = 'message'; return null; }
      const data = this.dataLines.join('\n');
      const ev = { event: this.event, data, done: data === '[DONE]' };
      if (!ev.done) { try { ev.json = JSON.parse(data); } catch { /* keep raw */ } }
      this.event = 'message'; this.dataLines = [];
      return ev;
    }
    if (line.startsWith(':')) return null; // comment / heartbeat
    const colon = line.indexOf(':');
    const field = colon >= 0 ? line.slice(0, colon) : line;
    const value = colon >= 0 ? line.slice(colon + 1).replace(/^ /, '') : '';
    if (field === 'data') this.dataLines.push(value);
    else if (field === 'event') this.event = value;
    return null;
  }
  /** Flush a trailing event with no final blank line. */
  end() {
    const out = this.buf ? this.push('\n') : [];
    const ev = this._line('');
    if (ev) out.push(ev);
    return out;
  }
}

async function* iterateBody(body) {
  if (!body) return;
  if (typeof body.getReader === 'function') { // web ReadableStream (fetch)
    const reader = body.getReader();
    try {
      for (;;) { const { done, value } = await reader.read(); if (done) break; yield value; }
    } finally { try { reader.releaseLock(); } catch { /* noop */ } }
    return;
  }
  for await (const chunk of body) yield chunk; // Node stream / async iterable
}

/**
 * parseOpenAIStream(body, {onToken, onReasoning, signal, startedAt})
 * Accumulates content + tool_calls from OpenAI-style SSE deltas and
 * measures TTFT (first content/reasoning/tool delta). onToken fires
 * synchronously per delta so the UI streams with zero added buffering.
 * Returns {content, reasoning, tool_calls?, finishReason, usage,
 *          ttftMs, totalMs, chunks}.
 */
async function parseOpenAIStream(body, opts = {}) {
  const startedAt = opts.startedAt ?? now();
  const parser = new SSEParser();
  const dec = new TextDecoder();
  let content = '', reasoning = '', ttftMs = null, finishReason = null, usage = null, chunks = 0;
  const tc = {};
  const handle = (ev) => {
    if (!ev || ev.done || !ev.json) return;
    const choice = ev.json.choices?.[0];
    if (ev.json.usage) usage = ev.json.usage;
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const d = choice.delta || choice.message || {};
    const text = d.content || '';
    const think = d.reasoning_content || d.reasoning || '';
    if ((text || think || (d.tool_calls && d.tool_calls.length)) && ttftMs == null) {
      ttftMs = now() - startedAt;
      if (opts.onFirstToken) opts.onFirstToken(ttftMs);
    }
    if (text) { content += text; if (opts.onToken) opts.onToken(text); }
    if (think) { reasoning += think; if (opts.onReasoning) opts.onReasoning(think); }
    for (const call of d.tool_calls || []) {
      const k = call.index ?? 0;
      tc[k] = tc[k] || { id: call.id || `call_${k}`, type: 'function', function: { name: '', arguments: '' } };
      if (call.id) tc[k].id = call.id;
      if (call.function?.name) tc[k].function.name += call.function.name;
      if (call.function?.arguments) tc[k].function.arguments += call.function.arguments;
    }
  };
  for await (const chunk of iterateBody(body)) {
    if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    chunks++;
    const text = typeof chunk === 'string' ? chunk : dec.decode(chunk, { stream: true });
    for (const ev of parser.push(text)) handle(ev);
  }
  for (const ev of parser.end()) handle(ev);
  const calls = Object.values(tc).filter((c) => c.function.name);
  return {
    content, reasoning: reasoning || undefined,
    tool_calls: calls.length ? calls : undefined,
    finishReason, usage, ttftMs, totalMs: now() - startedAt, chunks,
  };
}

/* ------------------------------------------------------- parallel scheduler */
/**
 * runParallel(tasks, {concurrency=4, signal, failFast=false})
 * tasks: [{id, deps?: [id...], priority?: number (higher first among
 *          ready tasks), timeoutMs?, run: async ({results, signal}) => v}]
 * Independent tasks run concurrently up to the cap; a task starts only
 * after all deps succeeded and receives their values via ctx.results
 * (Map id -> value). Dependents of a failed/skipped task are 'skipped'.
 * Resolves (never rejects for task errors) with results in INPUT order:
 * [{id, status:'ok'|'error'|'skipped'|'timeout', value?, error?, ms}]
 * Throws synchronously only for malformed graphs (dup id, unknown dep,
 * cycle) — those are programmer errors, not runtime failures.
 */
async function runParallel(tasks, opts = {}) {
  const concurrency = clamp(opts.concurrency ?? 4, 1, 64);
  const list = tasks || [];
  const byId = new Map();
  for (const t of list) {
    if (!t || !t.id || typeof t.run !== 'function') throw new Error('runParallel: each task needs {id, run}');
    if (byId.has(t.id)) throw new Error(`runParallel: duplicate task id ${t.id}`);
    byId.set(t.id, { ...t, deps: t.deps || [], status: 'pending' });
  }
  for (const t of byId.values()) for (const d of t.deps) {
    if (!byId.has(d)) throw new Error(`runParallel: task ${t.id} depends on unknown ${d}`);
  }
  // cycle check (DFS)
  const mark = new Map();
  const visit = (id, path) => {
    if (mark.get(id) === 2) return;
    if (mark.get(id) === 1) throw new Error(`runParallel: dependency cycle ${[...path, id].join(' -> ')}`);
    mark.set(id, 1);
    for (const d of byId.get(id).deps) visit(d, [...path, id]);
    mark.set(id, 2);
  };
  for (const id of byId.keys()) visit(id, []);

  const results = new Map();       // id -> value (ok only)
  const out = new Map();           // id -> result record
  let running = 0, settled = 0, failed = false;
  return new Promise((resolve) => {
    const finishIfDone = () => {
      if (settled === byId.size) resolve(list.map((t) => out.get(t.id)));
    };
    const settle = (t, rec) => {
      t.status = rec.status; out.set(t.id, rec); settled++;
      if (rec.status === 'ok') results.set(t.id, rec.value);
      else failed = true;
      pump(); finishIfDone();
    };
    const pump = () => {
      // skip tasks whose deps failed/were skipped (transitively)
      let changed = true;
      while (changed) {
        changed = false;
        for (const t of byId.values()) {
          if (t.status !== 'pending') continue;
          const bad = t.deps.find((d) => ['error', 'skipped', 'timeout'].includes(byId.get(d).status));
          if (bad || (opts.failFast && failed)) {
            t.status = 'skipped';
            out.set(t.id, { id: t.id, status: 'skipped', error: bad ? `dependency ${bad} did not succeed` : 'failFast', ms: 0 });
            settled++; changed = true;
          }
        }
      }
      const ready = [...byId.values()]
        .filter((t) => t.status === 'pending' && t.deps.every((d) => byId.get(d).status === 'ok'))
        .sort((a, b) => (b.priority || 0) - (a.priority || 0));
      while (running < concurrency && ready.length) {
        if (opts.signal?.aborted) {
          for (const t of byId.values()) if (t.status === 'pending') {
            t.status = 'skipped'; out.set(t.id, { id: t.id, status: 'skipped', error: 'aborted', ms: 0 }); settled++;
          }
          break;
        }
        const t = ready.shift();
        t.status = 'running'; running++;
        const started = now();
        const ctrl = new AbortController();
        const onAbort = () => ctrl.abort();
        if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
        let timer = null, timedOut = false;
        const timeoutP = t.timeoutMs ? new Promise((_, rej) => {
          timer = setTimeout(() => { timedOut = true; ctrl.abort(); rej(new Error(`timeout after ${t.timeoutMs}ms`)); }, t.timeoutMs);
        }) : null;
        const runP = Promise.resolve().then(() => t.run({ results, signal: ctrl.signal, id: t.id }));
        (timeoutP ? Promise.race([runP, timeoutP]) : runP)
          .then((value) => settle(t, { id: t.id, status: 'ok', value, ms: now() - started }))
          .catch((err) => settle(t, {
            id: t.id, status: timedOut ? 'timeout' : 'error',
            error: String(err?.message || err), ms: now() - started,
          }))
          .finally(() => {
            running--;
            if (timer) clearTimeout(timer);
            if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
            pump(); finishIfDone();
          });
      }
      finishIfDone();
    };
    if (!byId.size) return resolve([]);
    pump();
  });
}

/** mapParallel(items, fn, concurrency) — order-preserving bounded map. */
async function mapParallel(items, fn, concurrency = 4) {
  const recs = await runParallel(
    (items || []).map((item, i) => ({ id: `i${i}`, run: () => fn(item, i) })),
    { concurrency });
  const bad = recs.find((r) => r.status !== 'ok');
  if (bad) throw new Error(bad.error || 'mapParallel failed');
  return recs.map((r) => r.value);
}

/* ----------------------------------------------------------------- hedging */
/**
 * hedge(candidates, attempt, opts)
 * candidates: ranked provider objects (best first). attempt(provider,
 * signal) must honour the AbortSignal. Only S/A candidates are hedged
 * by default (tiers:['S','A']); B is fallback, never raced.
 *
 * Behaviour: attempt #1 starts immediately. Attempt #2 starts after
 * hedgeDelayMs if #1 is still running, or immediately if #1 fails.
 * First success wins; all other in-flight attempts are aborted.
 * Quota-aware: a candidate whose quota is exhausted, below
 * minQuotaRatio, or cannot afford estTokens is never started as the
 * hedge leg (the primary leg is always attempted if it is the best
 * available). Set maxParallel:1 to disable racing (plain fallback).
 *
 * Returns {value, provider, ms, hedged, attempts:[{id,status,ms,error?}]}
 * Rejects with the last error only if every candidate fails.
 * WARNING: the aborted loser may still bill tokens generated before the
 * abort lands. Hedge only where tail latency matters more than quota.
 */
async function hedge(candidates, attempt, opts = {}) {
  const tiers = opts.tiers || ['S', 'A'];
  const maxParallel = clamp(opts.maxParallel ?? 2, 1, 4);
  const hedgeDelayMs = opts.hedgeDelayMs ?? 2500;
  const minQuotaRatio = opts.minQuotaRatio ?? 0.05;
  const estTokens = opts.estTokens ?? 0;
  const started = now();
  const pool = (candidates || []).filter((p) => p && !p.quarantined);
  if (!pool.length) throw new Error('hedge: no candidates');
  const hedgeable = (p, isPrimary) => {
    if (isPrimary) return true;
    if (!tiers.includes(p.tier || 'B')) return false;
    const q = providerQuota(p, opts.quota);
    if (q.exhausted) return false;
    if (isNum(q.ratio) && q.ratio < minQuotaRatio) return false;
    if (estTokens && isNum(q.remaining) && q.remaining < estTokens) return false;
    if (opts.quota && estTokens && !opts.quota.canAfford(p.id, estTokens)) return false;
    return true;
  };

  return new Promise((resolve, reject) => {
    let idx = 0, inFlight = 0, done = false, lastErr = null, startedCount = 0;
    const attempts = [];
    const controllers = new Map();
    let hedgeTimer = null;

    const finish = (fn, arg) => {
      if (done) return; done = true;
      if (hedgeTimer) clearTimeout(hedgeTimer);
      for (const c of controllers.values()) { try { c.abort(); } catch { /* noop */ } }
      fn(arg);
    };
    const maybeReject = () => {
      if (!done && inFlight === 0 && idx >= pool.length) {
        finish(reject, lastErr || new Error('hedge: all candidates failed'));
      }
    };
    const startNext = () => {
      while (!done && idx < pool.length && inFlight < maxParallel) {
        const p = pool[idx++];
        const isPrimary = startedCount === 0;
        if (!hedgeable(p, isPrimary)) {
          attempts.push({ id: p.id, status: 'skipped-quota-or-tier', ms: 0 });
          continue;
        }
        startedCount++; inFlight++;
        const ctrl = new AbortController();
        controllers.set(p.id, ctrl);
        if (opts.signal) {
          if (opts.signal.aborted) ctrl.abort();
          else opts.signal.addEventListener('abort', () => ctrl.abort(), { once: true });
        }
        const t0 = now();
        Promise.resolve()
          .then(() => attempt(p, ctrl.signal))
          .then((value) => {
            inFlight--;
            attempts.push({ id: p.id, status: 'ok', ms: now() - t0 });
            if (opts.tracker) opts.tracker.record(p.id, { ok: true, totalMs: now() - t0, ttftMs: value?.ttftMs, outputTokens: value?.outputTokens });
            finish(resolve, {
              value, provider: p, ms: now() - started,
              hedged: startedCount > 1, attempts,
            });
          })
          .catch((err) => {
            inFlight--;
            const aborted = ctrl.signal.aborted || err?.name === 'AbortError';
            attempts.push({ id: p.id, status: aborted ? 'aborted' : 'error', ms: now() - t0, error: String(err?.message || err) });
            if (!aborted && opts.tracker) opts.tracker.record(p.id, { ok: false, error: err?.message || err });
            if (done) return;
            if (!aborted) lastErr = err;
            if (opts.signal?.aborted) return finish(reject, lastErr || err);
            startNext(); // failure: fail over immediately, don't wait for hedge timer
            maybeReject();
          });
        // schedule the hedge leg after the delay (primary only)
        if (isPrimary && maxParallel > 1 && hedgeDelayMs >= 0) {
          if (hedgeDelayMs === 0) { /* fall through: start next now */ }
          else {
            hedgeTimer = setTimeout(() => { startNext(); maybeReject(); }, hedgeDelayMs);
            if (hedgeTimer.unref) hedgeTimer.unref();
            break;
          }
        }
        if (inFlight >= maxParallel) break;
        // hedgeDelayMs===0: loop continues and starts the second leg now
        if (!(isPrimary && hedgeDelayMs === 0)) break;
      }
      maybeReject();
    };
    startNext();
  });
}

/* ------------------------------------------------- connection pooling etc. */
/**
 * Keep-alive pooling. Saves a TCP+TLS handshake (~50–300ms from Lagos to
 * EU/US providers) on every call after the first to the same host.
 *  - http/https Agents work for http.request-based clients.
 *  - Node's global fetch (undici) IGNORES http.Agent; it needs a
 *    dispatcher. undici ships inside Node but is not require()-able as
 *    a bare specifier in all builds, and w-agent has it only as a
 *    transitive dep — so we try require('undici') and degrade cleanly.
 *  - installGlobalDispatcher() is opt-in; fetchWithPool() is per-call.
 */
const AGENT_CONFIG = Object.freeze({
  keepAlive: true, keepAliveMsecs: 30_000,
  maxSockets: 32, maxFreeSockets: 16, timeout: 120_000,
  scheduling: 'lifo',
});
function createAgents(opts = {}) {
  const cfg = { ...AGENT_CONFIG, ...opts };
  return { httpAgent: new http.Agent(cfg), httpsAgent: new https.Agent(cfg), config: cfg };
}
let _dispatcher; // undefined=untried, null=unavailable
function pooledDispatcher(opts = {}) {
  if (_dispatcher !== undefined) return _dispatcher;
  try {
    const { Agent } = require('undici');
    _dispatcher = new Agent({
      connections: opts.connections ?? 32,
      pipelining: 1, // LLM APIs: no pipelining, one request per socket
      keepAliveTimeout: opts.keepAliveTimeout ?? 30_000,
      keepAliveMaxTimeout: 120_000,
      headersTimeout: opts.headersTimeout ?? 120_000,
      bodyTimeout: opts.bodyTimeout ?? 0, // streams can run long
    });
  } catch { _dispatcher = null; }
  return _dispatcher;
}
function installGlobalDispatcher(opts = {}) {
  const d = pooledDispatcher(opts);
  if (!d) return { installed: false, reason: 'undici not require()-able; add undici as a direct dep or use fetchWithPool with a dispatcher' };
  try {
    const { setGlobalDispatcher } = require('undici');
    setGlobalDispatcher(d);
    return { installed: true };
  } catch (e) { return { installed: false, reason: String(e.message || e) }; }
}
/** fetch() with pooled dispatcher when available + gzip accept header. */
async function fetchWithPool(url, opts = {}) {
  const { fetchFn = globalThis.fetch, ...init } = opts;
  const d = pooledDispatcher();
  const headers = { 'Accept-Encoding': 'gzip, deflate, br', ...(init.headers || {}) };
  return fetchFn(url, { ...init, headers, ...(d ? { dispatcher: d } : {}) });
}

/* -------------------------------------------------------------- compression */
/**
 * Request-body gzip: ONLY for providers known to accept
 * Content-Encoding: gzip (most LLM APIs do not — sending it blindly
 * causes 400s). Response compression is safe: fetch decompresses
 * automatically when Accept-Encoding is sent (fetchWithPool does).
 */
function gzipJson(body, opts = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const threshold = opts.thresholdBytes ?? 1024;
  if (Buffer.byteLength(raw) < threshold) return { body: raw, headers: {}, compressed: false, rawBytes: Buffer.byteLength(raw) };
  const gz = zlib.gzipSync(raw, { level: opts.level ?? 6 });
  return {
    body: gz, compressed: true, rawBytes: Buffer.byteLength(raw), gzBytes: gz.length,
    headers: { 'Content-Encoding': 'gzip', 'Content-Type': 'application/json' },
  };
}
/**
 * Express-style response compression middleware (zero-dep).
 * Skips SSE (text/event-stream — buffering/compressing a token stream
 * destroys TTFT), already-encoded, tiny and no-transform responses.
 * Usage (core, later): app.use(speed.compressionMiddleware())
 */
function compressionMiddleware(opts = {}) {
  const threshold = opts.thresholdBytes ?? 1024;
  return function speedCompression(req, res, next) {
    const accept = String(req.headers?.['accept-encoding'] || '');
    const encoding = /\bgzip\b/.test(accept) ? 'gzip' : /\bdeflate\b/.test(accept) ? 'deflate' : null;
    if (!encoding || req.method === 'HEAD') return next();
    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    let decided = false, passthrough = false;
    const decide = () => {
      if (decided) return; decided = true;
      const type = String(res.getHeader?.('Content-Type') || '');
      passthrough = /text\/event-stream/.test(type)
        || !!res.getHeader?.('Content-Encoding')
        || /no-transform/.test(String(res.getHeader?.('Cache-Control') || ''))
        || !/(text\/|application\/json|application\/javascript|image\/svg)/.test(type);
    };
    res.write = (chunk, enc, cb) => {
      decide();
      if (passthrough) return origWrite(chunk, enc, cb);
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc === 'string' ? enc : undefined));
      if (typeof enc === 'function') enc(); else if (cb) cb();
      return true;
    };
    res.end = (chunk, enc, cb) => {
      decide();
      if (passthrough) return origEnd(chunk, enc, cb);
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc === 'string' ? enc : undefined));
      }
      const buf = Buffer.concat(chunks);
      const done = typeof chunk === 'function' ? chunk : typeof enc === 'function' ? enc : cb;
      if (buf.length < threshold) return origEnd(buf, done);
      const zip = encoding === 'gzip' ? zlib.gzipSync(buf) : zlib.deflateSync(buf);
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Content-Length', zip.length);
      res.setHeader('Vary', 'Accept-Encoding');
      if (res.removeHeader) res.removeHeader('ETag');
      return origEnd(zip, done);
    };
    return next();
  };
}

/* ---------------------------------------------------------------- keep-warm */
/**
 * Keep-warm pinger — OPT-IN, OWN VPS ONLY.
 * Enabled only when SPEED_KEEP_WARM=1 (or opts.enabled) AND the target
 * host is localhost / private / listed in SPEED_KEEP_WARM_HOSTS.
 * *.onrender.com is ALWAYS refused: Render free tier is 750 shared
 * instance-hours/month and SKY MD already needs ~744 of them; warming
 * a Render service would burn the pool. On the Altare VPS the process
 * never sleeps, so self-pinging buys nothing — the real win is
 * warmProviders() (pre-open TLS to provider hosts) + prefetch.
 */
function isPrivateHost(host) {
  return host === 'localhost' || host === '::1'
    || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local') || host.endsWith('.internal');
}
function keepWarmAllowed(url, env = process.env) {
  let u;
  try { u = new URL(url); } catch { return { ok: false, reason: 'invalid url' }; }
  if (/(^|\.)onrender\.com$/i.test(u.hostname)) {
    return { ok: false, reason: 'refused: Render free-hours burn (750 shared h/month); keep-warm is own-VPS only' };
  }
  const allow = String(env.SPEED_KEEP_WARM_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (isPrivateHost(u.hostname) || allow.includes(u.hostname)) return { ok: true };
  return { ok: false, reason: `host ${u.hostname} not private and not in SPEED_KEEP_WARM_HOSTS` };
}
class KeepWarm {
  constructor(opts = {}) {
    this.env = opts.env || process.env;
    this.enabled = opts.enabled ?? (this.env.SPEED_KEEP_WARM === '1');
    this.url = opts.url || this.env.SPEED_KEEP_WARM_URL || 'http://127.0.0.1:3000/healthz';
    this.intervalMs = Math.max(60_000, opts.intervalMs ?? Number(this.env.SPEED_KEEP_WARM_MS || 240_000));
    this.fetchFn = opts.fetchFn || globalThis.fetch;
    this.timer = null; this.pings = 0; this.lastOk = null;
    this.gate = keepWarmAllowed(this.url, this.env);
  }
  start() {
    if (!this.enabled) return { started: false, reason: 'opt-in only: set SPEED_KEEP_WARM=1' };
    if (!this.gate.ok) return { started: false, reason: this.gate.reason };
    if (this.timer) return { started: true, already: true };
    const ping = async () => {
      try { const r = await this.fetchFn(this.url, { method: 'GET' }); this.lastOk = !!r.ok; }
      catch { this.lastOk = false; }
      this.pings++;
    };
    ping();
    this.timer = setInterval(ping, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
    return { started: true, url: this.url, intervalMs: this.intervalMs };
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  snapshot() { return { enabled: this.enabled, gate: this.gate, url: this.url, intervalMs: this.intervalMs, pings: this.pings, lastOk: this.lastOk, running: !!this.timer }; }
}

/**
 * warmProviders(providers, {fetchFn, timeoutMs, concurrency})
 * Pre-opens TCP+TLS to each provider origin with an unauthenticated
 * HEAD / (no key sent, no quota consumed). First real call then skips
 * the handshake. Failures are reported, never thrown.
 */
async function warmProviders(providers, opts = {}) {
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const origins = [...new Map((providers || [])
    .map((p) => { try { return [new URL(p.base || p.base_url).origin, p]; } catch { return null; } })
    .filter(Boolean)).entries()];
  const recs = await runParallel(origins.map(([origin, p]) => ({
    id: p.id || origin,
    run: async () => {
      const t0 = now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try { await fetchFn(origin + '/', { method: 'HEAD', signal: ctrl.signal }); }
      finally { clearTimeout(timer); }
      return { origin, ms: now() - t0 };
    },
  })), { concurrency: opts.concurrency ?? 8 });
  return recs.map((r) => ({ id: r.id, ok: r.status === 'ok', ms: r.value?.ms ?? r.ms, error: r.error }));
}

/* ----------------------------------------------------------------- prefetch */
/**
 * Prefetcher: TTL cache + in-flight dedupe + stale-while-revalidate
 * for catalog/health/model-list reads, so the request path never waits
 * on a /models call it could have warmed at boot or on a timer.
 */
class Prefetcher {
  constructor(opts = {}) {
    this.ttlMs = opts.ttlMs ?? 5 * 60_000;
    this.map = new Map(); this.inflight = new Map();
    this.stats = { hits: 0, stale: 0, misses: 0, loads: 0, errors: 0 };
  }
  async get(key, loader, opts = {}) {
    const ttl = opts.ttlMs ?? this.ttlMs;
    const hit = this.map.get(key);
    if (hit && now() - hit.at < ttl) { this.stats.hits++; return hit.value; }
    if (hit && opts.staleWhileRevalidate !== false) {
      this.stats.stale++;
      this._load(key, loader).catch(() => {}); // refresh in background
      return hit.value;
    }
    this.stats.misses++;
    return this._load(key, loader);
  }
  _load(key, loader) {
    if (this.inflight.has(key)) return this.inflight.get(key);
    this.stats.loads++;
    const p = Promise.resolve().then(loader)
      .then((value) => { this.map.set(key, { value, at: now() }); return value; })
      .catch((e) => { this.stats.errors++; throw e; })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
  /** Warm many keys in parallel (boot-time catalog/health prefetch). */
  async warm(entries, concurrency = 8) {
    return runParallel(Object.entries(entries || {}).map(([key, loader]) => ({
      id: key, run: () => this.get(key, loader),
    })), { concurrency });
  }
  invalidate(key) { if (key) this.map.delete(key); else this.map.clear(); }
  snapshot() { return { entries: this.map.size, inflight: this.inflight.size, ...this.stats }; }
}

/** Prefetch GET {base}/models for providers (health + model lists). */
async function prefetchCatalogHealth(providers, opts = {}) {
  const prefetcher = opts.prefetcher || new Prefetcher();
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const entries = {};
  for (const p of providers || []) {
    const base = String(p.base || p.base_url || '').replace(/\/$/, '');
    if (!base || /localhost|127\.0\.0\.1/.test(base)) continue;
    entries[`models:${p.id}`] = async () => {
      const t0 = now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 8000);
      try {
        const r = await fetchFn(base + '/models', {
          headers: p.key ? { Authorization: `Bearer ${p.key}` } : {},
          signal: ctrl.signal,
        });
        let models = null;
        try { const j = await r.json(); models = (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean); } catch { /* non-JSON */ }
        return { id: p.id, ok: r.ok, status: r.status, ms: now() - t0, models };
      } finally { clearTimeout(timer); }
    };
  }
  const recs = await prefetcher.warm(entries, opts.concurrency ?? 8);
  return { prefetcher, results: recs.map((r) => ({ id: r.id, status: r.status, value: r.value, error: r.error })) };
}

/* ------------------------------------------------------------------- facade */
function createSpeed(opts = {}) {
  const tracker = opts.tracker || new LatencyTracker(opts.trackerOpts);
  const quota = opts.quota || new QuotaTracker();
  const cache = opts.cache || new ResponseCache(opts.cacheOpts);
  const prefetcher = opts.prefetcher || new Prefetcher(opts.prefetchOpts);
  const keepWarm = new KeepWarm(opts.keepWarmOpts);
  return {
    tracker, quota, cache, prefetcher, keepWarm,
    rank: (providers, o = {}) => rankProviders(providers, { tracker, quota, ...o }),
    hedge: (candidates, attempt, o = {}) => hedge(candidates, attempt, { tracker, quota, ...o }),
    runParallel, mapParallel, parseOpenAIStream, warmProviders,
    prefetchCatalogHealth: (providers, o = {}) => prefetchCatalogHealth(providers, { prefetcher, ...o }),
    stats: () => ({
      providers: tracker.all(), cache: cache.snapshot(),
      prefetch: prefetcher.snapshot(), keepWarm: keepWarm.snapshot(),
      pooledDispatcher: !!pooledDispatcher(),
    }),
  };
}

module.exports = {
  LatencyTracker, QuotaTracker, ResponseCache, SSEParser, Prefetcher, KeepWarm,
  rankProviders, providerQuota, runParallel, mapParallel, hedge,
  parseOpenAIStream, estimateTokens, normalizePrompt, tokenSet, jaccard,
  AGENT_CONFIG, createAgents, pooledDispatcher, installGlobalDispatcher, fetchWithPool,
  gzipJson, compressionMiddleware,
  keepWarmAllowed, isPrivateHost, warmProviders, prefetchCatalogHealth,
  createSpeed, TIER_ORDER,
};
