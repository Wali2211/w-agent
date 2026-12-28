'use strict';
/* Run: node --test realtime-tests/   (from ~/workspace/w-agent) */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const WebSocket = require('ws');
const { createRealtime, CLIENT_SNIPPET, _internals } = require('../lib/realtime');

const verifyToken = (t) => (t === 'good' ? { id: 'owner' } : t === 'other' ? { id: 'guest' } : null);

async function start(opts = {}) {
  const server = http.createServer((req, res) => { res.end('ok'); });
  const rt = createRealtime({ verifyToken, heartbeatMs: 1000, ...opts });
  rt.attach(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { server, rt, url: (q = 'token=good') => `ws://127.0.0.1:${port}/ws?${q}`,
    close: async () => { await rt.close(); await new Promise((r) => server.close(r)); } };
}
function client(url) {
  const ws = new WebSocket(url);
  ws.msgs = [];
  ws.waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    ws.msgs.push(m);
    ws.waiters = ws.waiters.filter((w) => !w(m));
  });
  ws.waitFor = (pred, ms = 3000) => new Promise((resolve, reject) => {
    const hit = ws.msgs.find(pred);
    if (hit) return resolve(hit);
    const timer = setTimeout(() => reject(new Error('timeout waiting; got ' +
      JSON.stringify(ws.msgs.map((m) => m.type + ':' + (m.event || m.channel || ''))))), ms);
    ws.waiters.push((m) => { if (pred(m)) { clearTimeout(timer); resolve(m); return true; } return false; });
  });
  ws.opened = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  ws.sendJson = (o) => ws.send(JSON.stringify(o));
  return ws;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const mode of [{}, { forceRaw: true }]) {
  const label = mode.forceRaw ? 'raw RFC6455' : 'ws';
  test(`${label}: auth, welcome, channel publish/isolation, presence, multi-device`, async () => {
    const env = await start(mode);
    try {
      // bad token rejected at upgrade
      await assert.rejects(client(env.url('token=bad')).opened);
      assert.equal(env.rt.stats().counters.authRejected, 1);

      const phone = client(env.url('token=good&device=phone'));
      const laptop = client(env.url('token=good&device=laptop'));
      const guest = client(env.url('token=other&device=guest1'));
      await Promise.all([phone.opened, laptop.opened, guest.opened]);
      const welcome = await phone.waitFor((m) => m.type === 'welcome');
      assert.equal(welcome.userId, 'owner');
      assert.ok(welcome.channels.includes('user:owner'), 'auto-joined user channel');

      phone.sendJson({ type: 'subscribe', channel: 'chat:abc' });
      laptop.sendJson({ type: 'subscribe', channel: 'chat:abc' });
      guest.sendJson({ type: 'subscribe', channel: 'chat:xyz' });
      const sub = await laptop.waitFor((m) => m.type === 'subscribed' && m.channel === 'chat:abc');
      assert.equal(sub.presence.length, 1, 'one user in presence');
      assert.equal(sub.presence[0].devices, 2, 'phone+laptop = 2 devices, 1 presence entry');

      // server-side publish reaches both devices, not the other chat
      const r = env.rt.chatEvent('abc', 'token', { text: 'hi' });
      assert.equal(r.delivered, 2);
      await phone.waitFor((m) => m.event === 'token');
      await laptop.waitFor((m) => m.event === 'token');
      await sleep(50);
      assert.ok(!guest.msgs.some((m) => m.event === 'token'), 'channel isolation');

      // client publish: others in room get it, sender does not (no echo)
      phone.sendJson({ type: 'publish', channel: 'chat:abc', event: 'typing', data: { on: true }, volatile: true });
      await laptop.waitFor((m) => m.event === 'typing');
      await sleep(50);
      assert.ok(!phone.msgs.some((m) => m.event === 'typing'));

      // multi-device sync + task/subagent bus
      env.rt.toUser('owner', 'sync', { theme: 'dark' });
      await phone.waitFor((m) => m.event === 'sync');
      await laptop.waitFor((m) => m.event === 'sync');
      phone.sendJson({ type: 'subscribe', channel: 'task:t1' });
      await phone.waitFor((m) => m.type === 'subscribed' && m.channel === 'task:t1');
      env.rt.subagentEvent('s1', 'progress', { pct: 40 }, { taskId: 't1', userId: 'owner' });
      const prog = await phone.waitFor((m) => m.event === 'subagent:progress' && m.channel === 'task:t1');
      assert.equal(prog.data.pct, 40);
      await laptop.waitFor((m) => m.event === 'subagent:progress' && m.channel === 'user:owner');

      // private user channel: guest cannot join user:owner
      guest.sendJson({ type: 'subscribe', channel: 'user:owner' });
      const err = await guest.waitFor((m) => m.type === 'error' && m.channel === 'user:owner');
      assert.equal(err.code, 'forbidden');

      // ping/pong + stats
      phone.sendJson({ type: 'ping', ts: 42 });
      const pong = await phone.waitFor((m) => m.type === 'pong');
      assert.equal(pong.ts, 42);
      const stats = env.rt.stats();
      assert.equal(stats.connections, 3);
      assert.equal(stats.users, 2);
      assert.equal(stats.transport, mode.forceRaw ? 'raw-rfc6455' : 'ws');
      phone.close(); laptop.close(); guest.close();
    } finally { await env.close(); }
  });

  test(`${label}: history replay with since on resubscribe`, async () => {
    const env = await start(mode);
    try {
      env.rt.publish('chat:hist', 'msg', { n: 1 });
      env.rt.publish('chat:hist', 'msg', { n: 2 });
      env.rt.publish('chat:hist', 'msg', { n: 3 });
      const c = client(env.url());
      await c.opened;
      c.sendJson({ type: 'subscribe', channel: 'chat:hist', since: 1 });
      const sub = await c.waitFor((m) => m.type === 'subscribed');
      assert.deepEqual(sub.history.map((h) => h.data.n), [2, 3]);
      assert.equal(sub.seq, 3);
      c.close();
    } finally { await env.close(); }
  });
}

test('heartbeat terminates dead clients', async () => {
  const env = await start({ heartbeatMs: 60 });
  try {
    const c = client(env.url());
    await c.opened;
    await c.waitFor((m) => m.type === 'welcome');
    // simulate a zombie: server-side client never pongs again
    const [serverClient] = env.rt.clients.values();
    serverClient.transport.removeAllListeners('pong');
    serverClient.isAlive = false;
    await sleep(200);
    assert.equal(env.rt.stats().connections, 0);
    c.close();
  } finally { await env.close(); }
});

test('backpressure: volatile dropped, slow consumer closed', async () => {
  const env = await start({ volatileDropBytes: 10, maxBufferedBytes: 100 });
  try {
    const c = client(env.url());
    await c.opened;
    const [sc] = env.rt.clients.values();
    const real = sc.transport;
    sc.transport = { readyState: 1, bufferedAmount: 50, send() {}, close() { this.readyState = 3; } };
    assert.equal(sc.send({ type: 'x' }, { volatile: true }), false);
    assert.equal(sc.dropped, 1);
    sc.transport.bufferedAmount = 5000;
    assert.equal(sc.send({ type: 'x' }), false);
    assert.equal(env.rt.stats().counters.slowClosed, 1);
    c.close();
  } finally { await env.close(); }
});

test('redis adapter: cross-instance delivery via fake RESP broker', async () => {
  // Minimal in-memory Redis pub/sub speaking RESP.
  const subs = new Set();
  const broker = net.createServer((sock) => {
    const parser = new _internals.RespParser();
    sock.on('data', (d) => {
      for (const cmd of parser.push(d)) {
        if (!Array.isArray(cmd)) continue;
        const [name, a, b] = cmd;
        if (name === 'SUBSCRIBE') {
          subs.add(sock);
          sock.write(`*3\r\n$9\r\nsubscribe\r\n$${a.length}\r\n${a}\r\n:1\r\n`);
        } else if (name === 'PUBLISH') {
          for (const s of subs) {
            s.write(`*3\r\n$7\r\nmessage\r\n$${a.length}\r\n${a}\r\n$${Buffer.byteLength(b)}\r\n${b}\r\n`);
          }
          sock.write(':1\r\n');
        } else sock.write('+OK\r\n');
      }
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => broker.listen(0, '127.0.0.1', r));
  const redisUrl = `redis://127.0.0.1:${broker.address().port}/0`;
  const a = await start({ redisUrl });
  const b = await start({ redisUrl });
  try {
    await sleep(150); // both adapters subscribe
    const c = client(b.url());
    await c.opened;
    c.sendJson({ type: 'subscribe', channel: 'chat:shared' });
    await c.waitFor((m) => m.type === 'subscribed');
    a.rt.publish('chat:shared', 'hello', { from: 'instance-a' });
    const m = await c.waitFor((x) => x.event === 'hello');
    assert.equal(m.data.from, 'instance-a');
    assert.equal(b.rt.stats().redis.connected, true);
    c.close();
  } finally {
    await a.close(); await b.close();
    await new Promise((r) => broker.close(r));
  }
});

test('client snippet is valid JS and exposes WRealtime', () => {
  const WRealtime = new Function(`${CLIENT_SNIPPET}; return WRealtime;`)();
  assert.equal(typeof WRealtime, 'function');
  assert.equal(_internals.parseRedisUrl('redis://:pw@redis:6380/2').db, 2);
});
