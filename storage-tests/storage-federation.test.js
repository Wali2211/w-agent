'use strict';
/* Run: node --test storage-tests/   (from ~/workspace/w-agent)
   No network: fetch/exec are mocked; local streaming uses a real tmp file
   through a real http server on an ephemeral port. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const vm = require('vm');
const {
  createFederation, envBackends, dispatchTool, TOOL_DEFS, CLIENT_SNIPPET,
  parseRange, presignS3, chunkPlan, rcloneUnionConfig, rcloneCommands,
  parseRcloneListRemotes, parseRcloneAbout, parseWebDavQuota, human,
} = require('../lib/storage-federation');

const GB = 1e9;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wstore-'));
function pool(extra = []) {
  return createFederation({ env: {}, backends: [
    { id: 'r2', type: 'r2', endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'w',
      accessKey: 'AKIDEXAMPLE', secretKey: 'test-secret-value', capacityBytes: 10 * GB, usedBytes: 2 * GB, health: 'up' },
    { id: 'b2', type: 'b2', endpoint: 'https://s3.us-west-004.backblazeb2.com', bucket: 'w',
      accessKey: 'k2', secretKey: 's2', capacityBytes: 10 * GB, usedBytes: 9.5 * GB, health: 'up' },
    { id: 'vps:altare', type: 'vps', url: 'https://vps.example', capacityBytes: 40 * GB, usedBytes: 10 * GB, health: 'up' },
    { id: 'telegram', type: 'telegram', coldOnly: true },
    ...extra,
  ] });
}

/* ------------------------------------------------------------- env intake */
test('envBackends: S3 family, webdav, drives, vps nodes, telegram; no secret in output', () => {
  const env = { R2_ACCOUNT_ID: 'acct123', R2_ACCESS_KEY_ID: 'ak', R2_SECRET_ACCESS_KEY: 'shh-secret',
    B2_KEY_ID: 'bk', B2_APPLICATION_KEY: 'bshh', WEBDAV_URL: 'https://nc.example/dav', WEBDAV_USERNAME: 'wali', WEBDAV_PASSWORD: 'pw123',
    GDRIVE_REFRESH_TOKEN: 'rt', RCLONE_REMOTES: 'gdrive, b2remote',
    STORAGE_VPS_NODES: JSON.stringify([{ id: 'altare', url: 'https://a.example', capacityBytes: 40 * GB, usedBytes: 5 * GB }]),
    TELEGRAM_API_ID: '12345', TELEGRAM_API_HASH: 'hashsecret', TELEGRAM_PREMIUM: '0' };
  const fed = createFederation({ env });
  const ids = fed.listBackends().map((b) => b.id);
  for (const id of ['r2', 'b2', 'webdav', 'gdrive', 'rclone:gdrive', 'rclone:b2remote', 'vps:altare', 'telegram'])
    assert.ok(ids.includes(id), id);
  const blob = JSON.stringify(fed.dashboardData());
  for (const s of ['shh-secret', 'bshh', 'pw123', 'hashsecret']) assert.ok(!blob.includes(s), `leaked ${s}`);
  const tg = fed.listBackends().find((b) => b.id === 'telegram');
  assert.equal(tg.maxObjectBytes, 2 * GB); assert.equal(tg.unboundedPublished, true);
  assert.equal(envBackends({ STORAGE_VPS_NODES: '{broken' }).length, 0); // malformed JSON ignored
});

/* ---------------------------------------------------------------- capacity */
test('capacity: known summed, unknown/unbounded listed never as infinite', () => {
  const fed = pool([{ id: 'rclone:x', type: 'rclone', remote: 'x' }]);
  const c = fed.capacity();
  assert.equal(c.totalKnownBytes, 60 * GB);
  assert.equal(c.usedKnownBytes, 21.5 * GB);
  assert.ok(c.freeKnownBytes < 60 * GB - 21.5 * GB); // reserves subtracted
  assert.deepEqual(c.unboundedPublishedBackends, ['telegram']);
  assert.deepEqual(c.unknownCapacityBackends, ['rclone:x']);
  assert.match(c.note, /not guaranteed/);
  assert.equal(human(2.5 * GB), '2.5 GB'); assert.equal(human(null), 'unknown');
});

/* --------------------------------------------------------------- placement */
test('placement: free ratio + zero egress wins, anti-affinity, full backend excluded', () => {
  const fed = pool();
  const plan = fed.place({ sizeBytes: 1 * GB, replicas: 2, purpose: 'hot' });
  assert.equal(plan.verdict, 'ok');
  assert.equal(plan.placements.length, 2);
  assert.notEqual(plan.placements[0].provider, plan.placements[1].provider);
  // b2 has only ~0.3GB free after reserve -> ineligible for 1GB
  const b2 = plan.candidates.find((c) => c.backend === 'b2');
  assert.equal(b2.eligible, false);
  // telegram is cold-only: not chosen for hot while real backends fit
  assert.ok(!plan.placements.some((p) => p.backend === 'telegram'));
  // huge file: only telegram (unbounded, chunked) can take it -> shortfall honest
  const big = fed.place({ sizeBytes: 500 * GB, replicas: 2, purpose: 'backup' });
  assert.equal(big.placements.length, 1);
  assert.equal(big.placements[0].backend, 'telegram');
  assert.equal(big.shortfall, 1);
  assert.equal(big.placements[0].chunk.needsChunking, true);
  assert.equal(big.placements[0].chunk.chunks, 250);
  // down / read-only excluded
  const fed2 = pool([{ id: 'dead', type: 'vps', url: 'https://d.example', capacityBytes: 999 * GB, usedBytes: 0, health: 'down' }]);
  assert.ok(!fed2.place({ sizeBytes: GB, replicas: 3 }).placements.some((p) => p.backend === 'dead'));
});

test('chunkPlan: telegram 2GB / premium 4GB / b2-s3 10GB caps', () => {
  assert.deepEqual(chunkPlan(1 * GB, 2 * GB).chunks, 1);
  const c = chunkPlan(2.2 * GB, 512e6); assert.equal(c.chunks, 5); // like TeleDrive parts
  assert.equal(chunkPlan(9 * GB, 4 * GB).chunks, 3);
  assert.equal(chunkPlan(50 * GB, null).needsChunking, false);
});

/* ------------------------------------------------------------------- quota */
test('quota: fits verdict + 85/95% warnings + egress budget', () => {
  const fed = pool();
  const q = fed.quota(1 * GB, 2);
  assert.equal(q.fits, true);
  assert.ok(q.warnings.some((w) => w.backend === 'b2' && w.level === 'critical')); // 95%
  assert.equal(fed.quota(500 * GB, 2).fits, false);
  const fed2 = createFederation({ env: {}, backends: [
    { id: 's3', type: 's3', endpoint: 'https://s3.amazonaws.com', bucket: 'w', accessKey: 'a', secretKey: 'b',
      capacityBytes: 100 * GB, usedBytes: 0, egressBudgetBytesPerMonth: 10 * GB, egressUsedBytesThisMonth: 11 * GB }] });
  assert.ok(fed2.quota(GB, 1).warnings.some((w) => /egress budget/.test(w.message)));
});

/* ------------------------------------------------------------------ ranges */
test('parseRange: open, closed, suffix, clamp, unsatisfiable, multi, invalid', () => {
  assert.deepEqual(parseRange('bytes=0-99', 1000), { start: 0, end: 99, length: 100 });
  assert.deepEqual(parseRange('bytes=900-', 1000), { start: 900, end: 999, length: 100 });
  assert.deepEqual(parseRange('bytes=-100', 1000), { start: 900, end: 999, length: 100 });
  assert.deepEqual(parseRange('bytes=0-99999', 1000), { start: 0, end: 999, length: 1000 });
  assert.deepEqual(parseRange('bytes=1000-', 1000), { unsatisfiable: true });
  assert.deepEqual(parseRange('bytes=-0', 1000), { unsatisfiable: true });
  assert.deepEqual(parseRange('bytes=0-9,20-29', 1000), { multi: true });
  assert.equal(parseRange('items=0-9', 1000), null);
  assert.equal(parseRange(null, 1000), null);
});

test('streaming: real HTTP Range 206/416/HEAD/ETag, auth required, traversal blocked', async () => {
  const dir = tmp();
  const fed = createFederation({ env: {}, backends: [{ id: 'local', type: 'local', root: dir }] });
  const payload = Buffer.alloc(10000); for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
  await fed.putLocal('media/clip.mp4', payload, { contentType: 'video/mp4' });
  await assert.rejects(() => fed.putLocal('../escape.txt', 'x'), /unsafe key/);
  const handler = fed.httpHandler({ authorize: (req) => req.headers['x-auth'] === 'yes' });
  const server = http.createServer((req, res) => handler(req, res, () => { res.writeHead(404); res.end(); }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let res = await fetch(`${base}/storage/stream?key=media/clip.mp4`);
    assert.equal(res.status, 401); await res.text();
    res = await fetch(`${base}/storage/stream?key=media/clip.mp4`,
      { headers: { 'x-auth': 'yes', Range: 'bytes=100-199' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes 100-199/10000');
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(body.length, 100); assert.ok(body.equals(payload.subarray(100, 200)));
    res = await fetch(`${base}/storage/stream?key=media/clip.mp4`,
      { headers: { 'x-auth': 'yes', Range: 'bytes=99999-' } });
    assert.equal(res.status, 416); assert.equal(res.headers.get('content-range'), 'bytes */10000'); await res.text();
    res = await fetch(`${base}/storage/stream?key=media/clip.mp4`, { method: 'HEAD', headers: { 'x-auth': 'yes' } });
    assert.equal(res.status, 200); assert.equal(res.headers.get('content-length'), '10000');
    assert.ok(res.headers.get('etag'));
    res = await fetch(`${base}/storage/dashboard`, { headers: { 'x-auth': 'yes' } });
    const dash = await res.json();
    assert.equal(dash.files.indexed, 1); assert.ok(dash.honestLimits.length >= 5);
  } finally { server.close(); }
});

/* ----------------------------------------------------------------- presign */
test('presignS3: SigV4 shape, deterministic, expiry clamp, secret absent', () => {
  const args = { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'w', key: 'a b/clip.mp4',
    region: 'auto', accessKey: 'AKIDEXAMPLE', secretKey: 'test-secret-value',
    date: new Date('2026-12-29T00:00:00Z'), expiresSec: 3600 };
  const p1 = presignS3(args); const p2 = presignS3(args);
  assert.equal(p1.url, p2.url);
  assert.match(p1.url, /^https:\/\/acct\.r2\.cloudflarestorage\.com\/w\/a%20b\/clip\.mp4\?/);
  assert.match(p1.url, /X-Amz-Algorithm=AWS4-HMAC-SHA256/);
  assert.match(p1.url, /X-Amz-Signature=[0-9a-f]{64}$/);
  assert.ok(!p1.url.includes('test-secret-value'));
  assert.equal(presignS3({ ...args, expiresSec: 99999999 }).expiresSec, 7 * 24 * 3600);
  const fed = pool();
  fed.recordFile('clip.mp4', { size: GB, replicas: [{ backend: 'telegram' }, { backend: 'r2' }] });
  const plan = fed.streamPlan('clip.mp4');
  assert.equal(plan.mode, 'presigned-redirect'); assert.equal(plan.backend, 'r2'); // not telegram
  assert.throws(() => fed.presign('telegram', 'clip.mp4'), /cannot presign/);
});

/* ------------------------------------------------------------- health/rclone */
test('health: single attempt, 429 degraded with Retry-After, down on 5xx', async () => {
  let calls = 0;
  const fetchImpl = async (url) => { calls++;
    if (String(url).includes('nc.example')) return { status: 429, headers: { get: (h) => h === 'retry-after' ? '120' : null }, body: { cancel: async () => {} } };
    return { status: 503, headers: { get: () => null }, body: { cancel: async () => {} } }; };
  const fed = createFederation({ env: {}, fetchImpl, backends: [
    { id: 'webdav', type: 'webdav', url: 'https://nc.example/dav', username: 'u', password: 'p' },
    { id: 'vps:x', type: 'vps', url: 'https://x.example', capacityBytes: GB, usedBytes: 0 }] });
  const h = await fed.health();
  assert.equal(calls, 2); // exactly one attempt each — no retry storm
  assert.equal(h.results.find((r) => r.backend === 'webdav').status, 'degraded');
  assert.match(h.results.find((r) => r.backend === 'webdav').detail, /Retry-After 120s/);
  assert.equal(h.results.find((r) => r.backend === 'vps:x').status, 'down');
  await assert.rejects(() => fed.health('nope'), /unknown backend/);
});

test('rclone: union config, commands, parsers, allowlist + sync confirm', async () => {
  const cfg = rcloneUnionConfig(['gdrive:pool', 'b2'], 'pool');
  assert.match(cfg, /type = union/); assert.match(cfg, /create_policy = mfs/);
  assert.match(cfg, /upstreams = gdrive:pool b2:/);
  assert.deepEqual(parseRcloneListRemotes('gdrive:\nb2:\n'), ['gdrive', 'b2']);
  assert.equal(parseRcloneAbout('{"total":100,"used":40,"free":60}').freeBytes, 60);
  assert.deepEqual(parseWebDavQuota('<d:quota-available-bytes>123</d:quota-available-bytes><d:quota-used-bytes>45</d:quota-used-bytes>'),
    { availableBytes: 123, usedBytes: 45 });
  assert.ok(rcloneCommands('pool').serveHttp.includes('serve'));
  const fed = createFederation({ env: {}, backends: [], execImpl: async (argv) => ({ code: 0, stdout: 'gdrive:\n', stderr: '' }) });
  assert.deepEqual((await fed.rcloneRemotes()).remotes, ['gdrive']);
  await assert.rejects(() => fed.runRclone(['rclone', 'purge', 'x:']), /not allowlisted/);
  await assert.rejects(() => fed.runRclone(['rclone', 'sync', 'a', 'b:']), /confirm/);
  await assert.rejects(() => fed.runRclone(['sh', '-c', 'id']), /not allowlisted/);
});

/* ------------------------------------------------------------ backup/tools */
test('backupPlan 3-2-1 + tools dispatch + snippet parses', async () => {
  const fed = pool();
  const bp = fed.backupPlan(1 * GB);
  assert.equal(bp.checks.length, 4);
  assert.ok(bp.targets.length >= 2);
  assert.equal(bp.checks.find((c) => c.rule === 'restore tested').ok, false); // never faked
  assert.ok(TOOL_DEFS.every((t) => t.name.startsWith('storage_')));
  assert.equal(TOOL_DEFS.length, 12);
  const st = await dispatchTool(fed, 'storage_status');
  assert.ok(st.honestLimits.some((h) => /No true unlimited/.test(h)));
  const placed = await dispatchTool(fed, 'storage_place', { sizeBytes: GB, replicas: 2 });
  assert.equal(placed.placements.length, 2);
  const uni = await dispatchTool(fed, 'storage_rclone', { action: 'union-config', upstreams: ['a:', 'b:'] });
  assert.match(uni.config, /\[pool\]/);
  await assert.rejects(() => dispatchTool(fed, 'storage_nope'), /unknown storage tool/);
  new vm.Script(CLIENT_SNIPPET); // syntax-valid vanilla JS
  // manifest persistence round-trip
  const dir = tmp(); const mp = path.join(dir, 'manifest.json');
  const f1 = createFederation({ env: {}, backends: [], manifestPath: mp });
  f1.recordFile('a/b.txt', { size: 3, replicas: [{ backend: 'r2' }] });
  const f2 = createFederation({ env: {}, backends: [], manifestPath: mp });
  assert.equal(f2.locate('a/b.txt').replicas[0].backend, 'r2');
});
