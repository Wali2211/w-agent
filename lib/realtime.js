'use strict';
/**
 * W Agent — realtime / sockets (lib/realtime.js)
 *
 * Self-hosted, unlimited-by-us WebSockets on Wali's own VPS (Altare 4GB).
 * No hosted pub/sub vendor, no per-connection / per-message cap: the only
 * limits are this process's RAM, CPU, file descriptors and bandwidth.
 * See docs/REALTIME.md for the Dec-2026 comparison and scaling maths.
 *
 * Transport: uses the `ws` package when present (already a dependency,
 * ws@^8.23.4 in package.json — zero new deps). If `ws` is missing (or
 * opts.forceRaw / REALTIME_RAW=1) it falls back to a built-in minimal
 * RFC 6455 implementation (handshake, masked-frame parsing, fragmentation,
 * ping/pong/close) so the module works with literally zero dependencies.
 *
 * Features
 *   - attach(httpServer) on a path (default /ws); other upgrade handlers
 *     on the same server are left alone.
 *   - channels/rooms per chat/task:  chat:<id>  task:<id>  subagent:<id>
 *     user:<id> (auto-joined, multi-device sync) + any custom channel.
 *   - presence per channel (user-level, device-aware: phone + laptop of
 *     the same user = one presence entry with devices:2).
 *   - subagent/task event bus: rt.taskEvent(), rt.subagentEvent(),
 *     rt.chatEvent(), rt.toUser(), rt.publish(), rt.broadcast().
 *   - auth via session-token callback: opts.verifyToken(token, req)
 *     -> user object | true | null. Token read from ?token=, Authorization:
 *     Bearer, or cookie (wagent_token / token / session).
 *   - per-channel authorize callback; default: user:<id> is private to
 *     that user, everything else allowed (core should tighten chat/task).
 *   - heartbeat ping/pong with dead-connection termination; the bundled
 *     client snippet reconnects with exponential backoff + jitter and
 *     resubscribes, replaying missed messages from a per-channel ring
 *     buffer via `since` sequence numbers.
 *   - backpressure: volatile events dropped for slow consumers, hard
 *     buffered-bytes cap closes them (1013) instead of OOMing the agent.
 *   - per-client message rate limit + max payload.
 *   - optional Redis pub/sub adapter (zero-dep RESP client) for running
 *     >1 w-agent instance: set REALTIME_REDIS_URL=redis://redis:6379/0
 *     (or REALTIME_REDIS=1 to reuse REDIS_URL). Local delivery never
 *     depends on Redis being up; it reconnects with backoff.
 *
 * Wire protocol (JSON text frames)
 *   client -> server:
 *     {type:'subscribe',   channel, since?}     since = last seq seen
 *     {type:'unsubscribe', channel}
 *     {type:'publish',     channel, event, data, volatile?}
 *     {type:'presence',    channel?, meta}      update own presence meta
 *     {type:'hello',       deviceId?, meta?}
 *     {type:'ping',        ts?}
 *   server -> client:
 *     {type:'welcome', clientId, userId, deviceId, heartbeatMs, channels}
 *     {type:'subscribed', channel, seq, presence:[...], history:[...]}
 *     {type:'unsubscribed', channel}
 *     {type:'message', channel, event, data, from, seq, ts}
 *     {type:'presence', channel, action:'join'|'leave'|'update', userId,
 *      presence:[...]}
 *     {type:'pong', ts, serverTs}
 *     {type:'error', code, message, channel?}
 */
const crypto = require('crypto');
const net = require('net');
const { EventEmitter } = require('events');
const { URL } = require('url');

let WS = null;
try { WS = require('ws'); } catch { WS = null; }

/* ------------------------------------------------------------------ utils */
const id = (n = 12) => crypto.randomBytes(n).toString('base64url');
const now = () => Date.now();
const CHANNEL_RE = /^[A-Za-z0-9][A-Za-z0-9:_.\-/]{0,127}$/;
const validChannel = (c) => typeof c === 'string' && CHANNEL_RE.test(c);
const chatChannel = (chatId) => `chat:${chatId}`;
const taskChannel = (taskId) => `task:${taskId}`;
const subagentChannel = (subId) => `subagent:${subId}`;
const userChannel = (userId) => `user:${userId}`;

function tokenFromReq(req, url) {
  const q = url && url.searchParams.get('token');
  if (q) return q;
  const auth = req.headers && req.headers.authorization;
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '');
  const cookie = (req.headers && req.headers.cookie) || '';
  for (const part of cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (['wagent_token', 'token', 'session'].includes(k) && v.length) {
      try { return decodeURIComponent(v.join('=')); } catch { return v.join('='); }
    }
  }
  return '';
}

/* ------------------------------------------------- raw RFC 6455 fallback */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function rawAcceptKey(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}
function encodeFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x80 | opcode; // FIN + opcode; server frames are never masked
  return Buffer.concat([head, payload]);
}
/** Minimal server-side WebSocket over a net.Socket. Emits message/pong/close. */
class RawSocket extends EventEmitter {
  constructor(socket, maxPayload) {
    super();
    this.socket = socket;
    this.maxPayload = maxPayload;
    this.readyState = 1; // OPEN
    this._buf = Buffer.alloc(0);
    this._frag = null; // {opcode, parts:[], size}
    socket.on('data', (d) => this._onData(d));
    socket.on('close', () => this._closed());
    socket.on('error', () => this._closed());
  }
  get bufferedAmount() { return this.socket.writableLength || 0; }
  send(data) {
    if (this.readyState !== 1) return;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    this.socket.write(encodeFrame(Buffer.isBuffer(data) ? 2 : 1, payload));
  }
  ping() { if (this.readyState === 1) this.socket.write(encodeFrame(9, Buffer.alloc(0))); }
  close(code = 1000) {
    if (this.readyState !== 1) return;
    this.readyState = 2;
    const p = Buffer.alloc(2); p.writeUInt16BE(code);
    try { this.socket.end(encodeFrame(8, p)); } catch { /* already gone */ }
    this._closed();
  }
  terminate() { try { this.socket.destroy(); } catch { /* noop */ } this._closed(); }
  _closed() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
  _onData(chunk) {
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    for (;;) {
      const frame = this._parseFrame();
      if (!frame) return; // need more bytes
      if (frame === 'error') { this.close(1002); return; }
      const { fin, opcode, payload } = frame;
      if (opcode === 9) { // ping -> pong, same payload
        if (this.readyState === 1) this.socket.write(encodeFrame(10, payload));
      } else if (opcode === 10) {
        this.emit('pong');
      } else if (opcode === 8) {
        this.close(1000); return;
      } else if (opcode === 1 || opcode === 2 || opcode === 0) {
        if (opcode !== 0) this._frag = { opcode, parts: [], size: 0 };
        if (!this._frag) { this.close(1002); return; }
        this._frag.parts.push(payload);
        this._frag.size += payload.length;
        if (this._frag.size > this.maxPayload) { this.close(1009); return; }
        if (fin) {
          const msg = Buffer.concat(this._frag.parts);
          const isBinary = this._frag.opcode === 2;
          this._frag = null;
          this.emit('message', isBinary ? msg : msg.toString('utf8'));
        }
      } else { this.close(1002); return; }
    }
  }
  _parseFrame() {
    const b = this._buf;
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) { if (b.length < off + 2) return null; len = b.readUInt16BE(off); off += 2; }
    else if (len === 127) {
      if (b.length < off + 8) return null;
      const big = b.readBigUInt64BE(off); off += 8;
      if (big > BigInt(this.maxPayload)) return 'error';
      len = Number(big);
    }
    if (!masked) return 'error'; // RFC 6455: client frames MUST be masked
    if (b.length < off + 4 + len) return null;
    const mask = b.subarray(off, off + 4); off += 4;
    const payload = Buffer.from(b.subarray(off, off + len));
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    this._buf = b.subarray(off + len);
    return { fin, opcode, payload };
  }
}

/* --------------------------------------------------- zero-dep Redis RESP */
function parseRedisUrl(u) {
  const url = new URL(u);
  return {
    host: url.hostname || '127.0.0.1',
    port: Number(url.port || 6379),
    password: url.password ? decodeURIComponent(url.password) : '',
    username: url.username ? decodeURIComponent(url.username) : '',
    db: Number((url.pathname || '/0').slice(1)) || 0,
    tls: url.protocol === 'rediss:',
  };
}
function respEncode(args) {
  let out = `*${args.length}\r\n`;
  for (const a of args) { const s = String(a); out += `$${Buffer.byteLength(s)}\r\n${s}\r\n`; }
  return out;
}
/** Incremental RESP parser: yields JS values (arrays/strings/numbers/null). */
class RespParser {
  constructor() { this.buf = Buffer.alloc(0); }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    for (;;) {
      const r = this._parse(this.buf, 0);
      if (!r) break;
      out.push(r.value);
      this.buf = this.buf.subarray(r.next);
    }
    return out;
  }
  _line(b, off) {
    const i = b.indexOf('\r\n', off);
    return i === -1 ? null : { text: b.toString('utf8', off, i), next: i + 2 };
  }
  _parse(b, off) {
    if (off >= b.length) return null;
    const type = String.fromCharCode(b[off]);
    if (type === '+' || type === '-' || type === ':') {
      const l = this._line(b, off + 1); if (!l) return null;
      return { value: type === ':' ? Number(l.text) : l.text, next: l.next };
    }
    if (type === '$') {
      const l = this._line(b, off + 1); if (!l) return null;
      const len = Number(l.text);
      if (len === -1) return { value: null, next: l.next };
      if (b.length < l.next + len + 2) return null;
      return { value: b.toString('utf8', l.next, l.next + len), next: l.next + len + 2 };
    }
    if (type === '*') {
      const l = this._line(b, off + 1); if (!l) return null;
      const count = Number(l.text);
      if (count === -1) return { value: null, next: l.next };
      const arr = []; let cur = l.next;
      for (let i = 0; i < count; i++) {
        const r = this._parse(b, cur); if (!r) return null;
        arr.push(r.value); cur = r.next;
      }
      return { value: arr, next: cur };
    }
    return null;
  }
}
class RedisAdapter extends EventEmitter {
  constructor(redisUrl, channel, onMessage) {
    super();
    this.cfg = parseRedisUrl(redisUrl);
    this.channel = channel;
    this.onMessage = onMessage;
    this.connected = false;
    this.closed = false;
    this._backoff = 500;
    this._connect();
  }
  _open(onReady) {
    const { host, port, password, username, db, tls } = this.cfg;
    const sock = tls
      ? require('tls').connect({ host, port, servername: host })
      : net.connect({ host, port });
    sock.setNoDelay(true);
    const parser = new RespParser();
    sock.on('data', (d) => {
      for (const v of parser.push(d)) {
        if (Array.isArray(v) && v[0] === 'message' && v[1] === this.channel) {
          try { this.onMessage(JSON.parse(v[2])); } catch { /* bad payload */ }
        }
      }
    });
    sock.on('error', () => { /* close handler does reconnect */ });
    sock.on('connect', () => {
      if (password) sock.write(respEncode(username ? ['AUTH', username, password] : ['AUTH', password]));
      if (db) sock.write(respEncode(['SELECT', db]));
      onReady(sock);
    });
    return sock;
  }
  _connect() {
    if (this.closed) return;
    let ready = 0;
    const both = () => { if (++ready === 2) { this.connected = true; this._backoff = 500; this.emit('ready'); } };
    this.pub = this._open(both);
    this.sub = this._open((s) => { s.write(respEncode(['SUBSCRIBE', this.channel])); both(); });
    const onDown = () => {
      if (this.closed || this._reconnecting) return;
      this._reconnecting = true;
      this.connected = false;
      try { this.pub.destroy(); } catch { /* noop */ }
      try { this.sub.destroy(); } catch { /* noop */ }
      this._timer = setTimeout(() => { this._reconnecting = false; this._connect(); }, this._backoff);
      if (this._timer.unref) this._timer.unref();
      this._backoff = Math.min(this._backoff * 2, 30000);
    };
    this.pub.on('close', onDown);
    this.sub.on('close', onDown);
  }
  publish(payload) {
    if (!this.connected || !this.pub || this.pub.destroyed) return false;
    try { this.pub.write(respEncode(['PUBLISH', this.channel, JSON.stringify(payload)])); return true; }
    catch { return false; }
  }
  close() {
    this.closed = true;
    clearTimeout(this._timer);
    try { this.pub.destroy(); } catch { /* noop */ }
    try { this.sub.destroy(); } catch { /* noop */ }
  }
}

/* ----------------------------------------------------------------- client */
class Client {
  constructor(rt, transport, user, req, url) {
    this.rt = rt;
    this.transport = transport; // ws WebSocket | RawSocket (same surface)
    this.id = id();
    this.user = user || null;
    this.userId = user ? String(user.id ?? user.userId ?? user.sub ?? 'owner') : null;
    this.deviceId = (url && url.searchParams.get('device')) ||
      (req.headers && req.headers['x-device-id']) || id(6);
    this.meta = (user && user.meta) || {};
    this.channels = new Set();
    this.connectedAt = now();
    this.lastSeen = now();
    this.isAlive = true;
    this.dropped = 0;
    this._rate = { tokens: rt.opts.ratePerSec, at: now() };
    this.ip = (req.headers && req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
      (req.socket && req.socket.remoteAddress) || '';
  }
  get bufferedAmount() { return this.transport.bufferedAmount || 0; }
  get open() { return this.transport.readyState === 1; }
  /** Send an object (JSON) or string. Returns false if dropped/closed. */
  send(obj, opts = {}) {
    if (!this.open) return false;
    const buffered = this.bufferedAmount;
    if (opts.volatile && buffered > this.rt.opts.volatileDropBytes) {
      this.dropped++; this.rt.counters.droppedVolatile++; return false;
    }
    if (buffered > this.rt.opts.maxBufferedBytes) {
      this.rt.counters.slowClosed++;
      this.close(1013, 'slow consumer');
      return false;
    }
    try {
      this.transport.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
      return true;
    } catch { return false; }
  }
  close(code = 1000, reason = '') {
    try { this.transport.close(code, reason); } catch { /* noop */ }
  }
  rateOk() {
    const t = now();
    const refill = ((t - this._rate.at) / 1000) * this.rt.opts.ratePerSec;
    this._rate.tokens = Math.min(this.rt.opts.ratePerSec, this._rate.tokens + refill);
    this._rate.at = t;
    if (this._rate.tokens < 1) return false;
    this._rate.tokens -= 1;
    return true;
  }
}

/* ----------------------------------------------------------------- server */
class Realtime extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.opts = {
      path: '/ws',
      verifyToken: null,        // async (token, req) -> user | true | null
      authorizeChannel: null,   // async (client, channel) -> bool
      requireAuth: !!opts.verifyToken,
      heartbeatMs: 30000,
      maxPayload: 256 * 1024,
      maxConnections: 0,        // 0 = unlimited (RAM/bandwidth bound only)
      maxChannelsPerClient: 200,
      historySize: 100,         // per-channel replay ring buffer
      ratePerSec: 100,          // inbound messages per client
      volatileDropBytes: 256 * 1024,
      maxBufferedBytes: 4 * 1024 * 1024,
      perMessageDeflate: false, // off: saves CPU/RAM; enable for fat JSON
      forceRaw: process.env.REALTIME_RAW === '1',
      redisUrl: process.env.REALTIME_REDIS_URL ||
        (process.env.REALTIME_REDIS === '1' ? process.env.REDIS_URL : null) || null,
      redisChannel: process.env.REALTIME_REDIS_CHANNEL || 'wagent:realtime',
      ...opts,
    };
    this.instanceId = id(8);
    this.clients = new Map();       // clientId -> Client
    this.channels = new Map();      // channel -> Set<Client>
    this._history = new Map();      // channel -> {seq, items:[]}
    this.counters = { connections: 0, messagesIn: 0, messagesOut: 0,
      droppedVolatile: 0, slowClosed: 0, authRejected: 0, rateLimited: 0 };
    this._wss = null;
    this._heartbeat = null;
    this._redis = null;
    if (this.opts.redisUrl) {
      this._redis = new RedisAdapter(this.opts.redisUrl, this.opts.redisChannel,
        (msg) => this._fromRedis(msg));
      this._redis.on('ready', () => this.emit('redis:ready'));
    }
  }

  get usingWs() { return !!WS && !this.opts.forceRaw; }

  /** Attach to an existing http.Server. Returns this (chainable). */
  attach(server) {
    if (this.usingWs) {
      this._wss = new WS.WebSocketServer({
        noServer: true,
        maxPayload: this.opts.maxPayload,
        perMessageDeflate: this.opts.perMessageDeflate,
      });
    }
    server.on('upgrade', (req, socket, head) => {
      let url;
      try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
      if (url.pathname !== this.opts.path) {
        // Leave other upgrade handlers (e.g. CDP) alone; if we are the only
        // one, answer 404 instead of hanging the socket.
        if (server.listenerCount('upgrade') <= 1) {
          socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy();
        }
        return;
      }
      this._handleUpgrade(req, socket, head, url).catch(() => socket.destroy());
    });
    this._startHeartbeat();
    return this;
  }

  async _handleUpgrade(req, socket, head, url) {
    if (this.opts.maxConnections && this.clients.size >= this.opts.maxConnections) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n'); socket.destroy(); return;
    }
    let user = null;
    if (this.opts.verifyToken) {
      const token = tokenFromReq(req, url);
      let result = null;
      try { result = await this.opts.verifyToken(token, req); } catch { result = null; }
      if (!result) {
        this.counters.authRejected++;
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return;
      }
      user = result === true ? { id: 'owner' } : result;
    } else if (this.opts.requireAuth) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return;
    }
    if (this.usingWs) {
      this._wss.handleUpgrade(req, socket, head, (ws) => this._addClient(ws, user, req, url));
    } else {
      const key = req.headers['sec-websocket-key'];
      if (!key) { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); socket.destroy(); return; }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${rawAcceptKey(key)}\r\n\r\n`);
      socket.setNoDelay(true);
      const raw = new RawSocket(socket, this.opts.maxPayload);
      this._addClient(raw, user, req, url);
      if (head && head.length) raw._onData(head);
    }
  }

  _addClient(transport, user, req, url) {
    const client = new Client(this, transport, user, req, url);
    this.clients.set(client.id, client);
    this.counters.connections++;
    transport.on('message', (data) => this._onMessage(client, data));
    transport.on('pong', () => { client.isAlive = true; client.lastSeen = now(); });
    transport.on('close', () => this._removeClient(client));
    transport.on('error', () => this._removeClient(client));
    if (client.userId) this._join(client, userChannel(client.userId), { silent: true });
    client.send({ type: 'welcome', clientId: client.id, userId: client.userId,
      deviceId: client.deviceId, heartbeatMs: this.opts.heartbeatMs,
      serverTime: now(), channels: [...client.channels] });
    this.emit('connection', client);
    return client;
  }

  _removeClient(client) {
    if (!this.clients.delete(client.id)) return;
    for (const channel of [...client.channels]) this._leave(client, channel);
    this.emit('disconnect', client);
  }

  /* ---------------------------------------------------------- presence */
  presence(channel) {
    const set = this.channels.get(channel);
    if (!set) return [];
    const byUser = new Map();
    for (const c of set) {
      const key = c.userId || `anon:${c.id}`;
      const entry = byUser.get(key) ||
        { userId: c.userId, devices: 0, deviceIds: [], meta: c.meta, since: c.connectedAt };
      entry.devices++;
      entry.deviceIds.push(c.deviceId);
      entry.meta = c.meta;
      entry.since = Math.min(entry.since, c.connectedAt);
      byUser.set(key, entry);
    }
    return [...byUser.values()];
  }
  _presenceEvent(channel, action, client) {
    const msg = { type: 'presence', channel, action, userId: client.userId,
      deviceId: client.deviceId, presence: this.presence(channel), ts: now() };
    const set = this.channels.get(channel);
    if (set) for (const c of set) if (c !== client) c.send(msg, { volatile: true });
  }
  _userInChannel(channel, userId, except) {
    const set = this.channels.get(channel);
    if (!set || !userId) return false;
    for (const c of set) if (c !== except && c.userId === userId) return true;
    return false;
  }

  /* ------------------------------------------------------------ rooms */
  async _canJoin(client, channel) {
    if (!validChannel(channel)) return false;
    if (this.opts.authorizeChannel) {
      try { return !!(await this.opts.authorizeChannel(client, channel)); }
      catch { return false; }
    }
    // Default policy: user:<id> is private; core should pass
    // authorizeChannel to also gate chat:/task: ownership.
    if (channel.startsWith('user:')) return channel === userChannel(client.userId);
    return true;
  }
  _join(client, channel, { silent = false } = {}) {
    let set = this.channels.get(channel);
    if (!set) { set = new Set(); this.channels.set(channel, set); }
    const firstDevice = !this._userInChannel(channel, client.userId, client);
    set.add(client);
    client.channels.add(channel);
    if (!silent && firstDevice) this._presenceEvent(channel, 'join', client);
    return set;
  }
  _leave(client, channel) {
    const set = this.channels.get(channel);
    if (!set || !set.delete(client)) return;
    client.channels.delete(channel);
    const stillPresent = this._userInChannel(channel, client.userId, client);
    if (!stillPresent) this._presenceEvent(channel, 'leave', client);
    if (!set.size) this.channels.delete(channel);
  }

  /* ----------------------------------------------------------- publish */
  _channelState(channel) {
    let s = this._history.get(channel);
    if (!s) { s = { seq: 0, items: [] }; this._history.set(channel, s); }
    return s;
  }
  /**
   * Publish an event to a channel (all subscribed clients, all devices).
   * opts: {except:Client, volatile:bool, from:string, skipRedis:bool}
   * Returns {seq, delivered}.
   */
  publish(channel, event, data, opts = {}) {
    const state = this._channelState(channel);
    const msg = { type: 'message', channel, event, data,
      from: opts.from || null, seq: ++state.seq, ts: now() };
    if (this.opts.historySize > 0 && !opts.volatile) {
      state.items.push(msg);
      if (state.items.length > this.opts.historySize) state.items.shift();
    }
    let delivered = 0;
    const set = this.channels.get(channel);
    if (set) {
      const wire = JSON.stringify(msg); // serialize once for the whole room
      for (const c of set) {
        if (opts.except && c === opts.except) continue;
        if (c.send(wire, { volatile: !!opts.volatile })) delivered++;
      }
    }
    this.counters.messagesOut += delivered;
    if (this._redis && !opts.skipRedis) {
      this._redis.publish({ origin: this.instanceId, channel, event, data,
        from: msg.from, volatile: !!opts.volatile });
    }
    return { seq: msg.seq, delivered };
  }
  _fromRedis(msg) {
    if (!msg || msg.origin === this.instanceId || !validChannel(msg.channel)) return;
    this.publish(msg.channel, msg.event, msg.data,
      { from: msg.from, volatile: msg.volatile, skipRedis: true });
  }
  /** Every connected device of a user (multi-device sync). */
  toUser(userId, event, data, opts = {}) {
    return this.publish(userChannel(userId), event, data, opts);
  }
  chatEvent(chatId, event, data, opts = {}) {
    return this.publish(chatChannel(chatId), event, data, opts);
  }
  /** Task lifecycle: taskEvent(id,'progress',{pct:40}) etc. Also mirrored
   *  to the owner's user channel when opts.userId is given. */
  taskEvent(taskId, event, data, opts = {}) {
    const r = this.publish(taskChannel(taskId), event, data, opts);
    if (opts.userId) this.toUser(opts.userId, `task:${event}`, { taskId, ...data }, opts);
    return r;
  }
  subagentEvent(subId, event, data, opts = {}) {
    const r = this.publish(subagentChannel(subId), event, data, opts);
    if (opts.taskId) this.publish(taskChannel(opts.taskId), `subagent:${event}`,
      { subagentId: subId, ...data }, opts);
    if (opts.userId) this.toUser(opts.userId, `subagent:${event}`,
      { subagentId: subId, ...data }, opts);
    return r;
  }
  broadcast(event, data, opts = {}) {
    let delivered = 0;
    const wire = JSON.stringify({ type: 'message', channel: '*', event, data,
      from: opts.from || null, seq: 0, ts: now() });
    for (const c of this.clients.values()) {
      if (opts.except && c === opts.except) continue;
      if (c.send(wire, { volatile: !!opts.volatile })) delivered++;
    }
    this.counters.messagesOut += delivered;
    return { delivered };
  }

  /* -------------------------------------------------------- inbound */
  async _onMessage(client, raw) {
    client.isAlive = true;
    client.lastSeen = now();
    this.counters.messagesIn++;
    if (!client.rateOk()) {
      this.counters.rateLimited++;
      client.send({ type: 'error', code: 'rate_limited', message: 'slow down' },
        { volatile: true });
      return;
    }
    let msg;
    try { msg = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)); }
    catch {
      client.send({ type: 'error', code: 'bad_json', message: 'expected JSON' });
      return;
    }
    switch (msg.type) {
      case 'ping':
        client.send({ type: 'pong', ts: msg.ts || null, serverTs: now() }, { volatile: true });
        break;
      case 'hello':
        if (msg.deviceId) client.deviceId = String(msg.deviceId).slice(0, 64);
        if (msg.meta && typeof msg.meta === 'object') client.meta = msg.meta;
        client.send({ type: 'welcome', clientId: client.id, userId: client.userId,
          deviceId: client.deviceId, heartbeatMs: this.opts.heartbeatMs,
          serverTime: now(), channels: [...client.channels] });
        break;
      case 'subscribe': {
        const channel = msg.channel;
        if (client.channels.size >= this.opts.maxChannelsPerClient &&
            !client.channels.has(channel)) {
          client.send({ type: 'error', code: 'too_many_channels', channel });
          break;
        }
        if (!(await this._canJoin(client, channel))) {
          client.send({ type: 'error', code: 'forbidden', channel,
            message: 'not allowed to join channel' });
          break;
        }
        this._join(client, channel);
        const state = this._channelState(channel);
        const since = Number(msg.since) || 0;
        const history = since > 0
          ? state.items.filter((m) => m.seq > since)
          : [];
        client.send({ type: 'subscribed', channel, seq: state.seq,
          presence: this.presence(channel), history });
        this.emit('subscribe', client, channel);
        break;
      }
      case 'unsubscribe':
        if (validChannel(msg.channel)) {
          this._leave(client, msg.channel);
          client.send({ type: 'unsubscribed', channel: msg.channel });
          this.emit('unsubscribe', client, msg.channel);
        }
        break;
      case 'publish': {
        const channel = msg.channel;
        if (!client.channels.has(channel)) {
          client.send({ type: 'error', code: 'not_subscribed', channel,
            message: 'subscribe before publishing' });
          break;
        }
        const r = this.publish(channel, String(msg.event || 'message').slice(0, 128),
          msg.data, { except: msg.echo ? null : client,
            from: client.userId || client.id, volatile: !!msg.volatile });
        if (msg.ack) client.send({ type: 'ack', channel, seq: r.seq, id: msg.id || null });
        this.emit('publish', client, channel, msg.event, msg.data);
        break;
      }
      case 'presence': {
        if (msg.meta && typeof msg.meta === 'object') client.meta = msg.meta;
        const targets = msg.channel ? [msg.channel] : [...client.channels];
        for (const channel of targets) {
          if (client.channels.has(channel)) this._presenceEvent(channel, 'update', client);
        }
        break;
      }
      default:
        client.send({ type: 'error', code: 'unknown_type', message: String(msg.type || '') });
    }
  }

  /* --------------------------------------------------------- lifecycle */
  _startHeartbeat() {
    if (this._heartbeat || !this.opts.heartbeatMs) return;
    this._heartbeat = setInterval(() => {
      for (const client of this.clients.values()) {
        if (!client.isAlive) {
          try { client.transport.terminate(); } catch { client.close(1001); }
          this._removeClient(client);
          continue;
        }
        client.isAlive = false;
        try {
          if (typeof client.transport.ping === 'function') client.transport.ping();
        } catch { /* next tick terminates */ }
      }
    }, this.opts.heartbeatMs);
    if (this._heartbeat.unref) this._heartbeat.unref();
  }
  stats() {
    let buffered = 0;
    for (const c of this.clients.values()) buffered += c.bufferedAmount;
    return {
      transport: this.usingWs ? 'ws' : 'raw-rfc6455',
      instanceId: this.instanceId,
      connections: this.clients.size,
      channels: this.channels.size,
      users: new Set([...this.clients.values()].map((c) => c.userId).filter(Boolean)).size,
      bufferedBytes: buffered,
      redis: this._redis ? { connected: this._redis.connected } : null,
      counters: { ...this.counters },
    };
  }
  async close() {
    clearInterval(this._heartbeat);
    this._heartbeat = null;
    for (const client of [...this.clients.values()]) client.close(1001, 'server shutdown');
    this.clients.clear();
    this.channels.clear();
    if (this._redis) this._redis.close();
    if (this._wss) await new Promise((r) => this._wss.close(r));
  }
}

function createRealtime(opts) { return new Realtime(opts); }

/* ------------------------------------------------------- browser client */
/**
 * Dependency-free browser client. Core integration: serve this string at
 * /realtime-client.js or inline it in public/index.html, then:
 *   const rt = new WRealtime({ token, deviceId });
 *   rt.on('task:progress', d => ...); rt.subscribe('chat:abc');
 * Auto-reconnects (backoff + jitter), resubscribes with `since` replay.
 */
const CLIENT_SNIPPET = `
class WRealtime {
  constructor(opts = {}) {
    this.opts = opts;
    this.handlers = new Map();
    this.channels = new Set(opts.channels || []);
    this.lastSeq = new Map();
    this.presence = new Map();
    this.attempt = 0;
    this.closed = false;
    this.connect();
  }
  url() {
    if (this.opts.url) return this.opts.url;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams();
    const token = typeof this.opts.token === 'function' ? this.opts.token() : this.opts.token;
    if (token) q.set('token', token);
    if (this.opts.deviceId) q.set('device', this.opts.deviceId);
    return proto + '//' + location.host + (this.opts.path || '/ws') + '?' + q;
  }
  connect() {
    if (this.closed) return;
    this.ws = new WebSocket(this.url());
    this.ws.onopen = () => {
      this.attempt = 0;
      for (const ch of this.channels) this._send({ type: 'subscribe', channel: ch, since: this.lastSeq.get(ch) || 0 });
      this._emit('_open', {});
    };
    this.ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'message') {
        if (m.seq) this.lastSeq.set(m.channel, Math.max(this.lastSeq.get(m.channel) || 0, m.seq));
        this._emit(m.event, m.data, m);
        this._emit('*', m.data, m);
      } else if (m.type === 'subscribed') {
        this.presence.set(m.channel, m.presence);
        for (const h of m.history || []) {
          this.lastSeq.set(m.channel, Math.max(this.lastSeq.get(m.channel) || 0, h.seq || 0));
          this._emit(h.event, h.data, h);
        }
        this._emit('_subscribed', m, m);
      } else if (m.type === 'presence') {
        this.presence.set(m.channel, m.presence);
        this._emit('_presence', m, m);
      } else {
        this._emit('_' + m.type, m, m);
      }
    };
    this.ws.onclose = () => {
      this._emit('_close', {});
      if (this.closed) return;
      const base = Math.min(30000, 500 * 2 ** this.attempt++);
      setTimeout(() => this.connect(), base / 2 + Math.random() * base / 2);
    };
    this.ws.onerror = () => { try { this.ws.close(); } catch {} };
  }
  _send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }
  _emit(event, data, raw) {
    for (const fn of this.handlers.get(event) || []) { try { fn(data, raw); } catch {} }
  }
  on(event, fn) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event).add(fn);
    return () => this.handlers.get(event).delete(fn);
  }
  subscribe(channel) {
    this.channels.add(channel);
    this._send({ type: 'subscribe', channel, since: this.lastSeq.get(channel) || 0 });
  }
  unsubscribe(channel) {
    this.channels.delete(channel);
    this._send({ type: 'unsubscribe', channel });
  }
  publish(channel, event, data, opts = {}) {
    this._send({ type: 'publish', channel, event, data, volatile: !!opts.volatile, ack: !!opts.ack });
  }
  setPresence(meta, channel) { this._send({ type: 'presence', meta, channel }); }
  close() { this.closed = true; try { this.ws.close(); } catch {} }
}
if (typeof window !== 'undefined') window.WRealtime = WRealtime;
`;

module.exports = {
  Realtime,
  createRealtime,
  CLIENT_SNIPPET,
  chatChannel,
  taskChannel,
  subagentChannel,
  userChannel,
  validChannel,
  // exported for tests / advanced use
  _internals: { RawSocket, RespParser, parseRedisUrl, respEncode, tokenFromReq },
};
