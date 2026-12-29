'use strict';
/**
 * W Agent — Storage Federation (lib/storage-federation.js) v5.2
 * Zero required deps (Node >= 18: global fetch, fs.statfsSync).
 *
 * One pool over every place Wali already has bytes:
 *   local disk · MinIO / S3 / Cloudflare R2 / Backblaze B2 (S3 API) ·
 *   WebDAV (Nextcloud etc.) · rclone remotes (+ union pooling) ·
 *   cloud drives via API env (Drive/OneDrive/Dropbox, normally through
 *   rclone) · a pool of VPS nodes · Telegram (the viral "unlimited
 *   storage" hack — see docs/STORAGE_FEDERATION.md for the verdict).
 *
 * What it actually does (no theatre):
 *   - backend registry from env, secrets kept server-side, never in output
 *   - capacity accounting that never sums "unknown" as "infinite"
 *   - placement/replication planner: free-space ratio, egress cost,
 *     health, anti-affinity (replicas on different providers/nodes),
 *     headroom reserve, chunking when a file exceeds a backend's
 *     per-object cap (Telegram 2 GB free / 4 GB Premium, B2-S3 10 GB…)
 *   - real S3 SigV4 presigned URLs (phone streams straight from R2/B2/
 *     MinIO — zero phone storage, no VPS double-egress)
 *   - Range streaming handler (RFC 9110 single-range, 206/416, ETag,
 *     If-Range, HEAD) for local files + WebDAV proxying, so the phone
 *     is a thin client: it plays/views, it does not store
 *   - quota checks + threshold warnings, health probes (single attempt,
 *     Retry-After honoured — no retry storms, 429 discipline)
 *   - rclone command builder/runner (shell:false, allowlisted verbs)
 *     incl. `union` config that pools remotes and `serve` for streaming
 *   - 3-2-1 backup-target planner across distinct providers
 *   - manifest index (key -> replicas) with optional atomic JSON persist
 *   - storage_* tools + dashboard data + vanilla client snippet
 *
 * Honest limits (also in dashboard output): there is no true unlimited.
 * Telegram publishes no total cap today but caps each file, can throttle
 * or restrict accounts, cloud chats are NOT end-to-end encrypted, and an
 * account/phone-number loss loses the "drive". Free tiers (R2/B2 10 GB,
 * Drive 15 GB…) are finite, egress can cost money (S3), VPS disks fill,
 * and pooling N accounts of one provider can breach that provider's ToS.
 * This module therefore treats Telegram/drives as extra replicas or cold
 * copies — never the only copy of anything that matters.
 *
 * Integration sketch (server.js / public — owned by integration):
 *   const { createFederation, TOOL_DEFS, dispatchTool, CLIENT_SNIPPET } =
 *     require('./lib/storage-federation');
 *   const fed = createFederation({ manifestPath: 'data/storage-manifest.json' });
 *   app.use(fed.httpHandler({ authorize: req => isAuthed(req) })); // auth!
 *   // agent tool call: dispatchTool(fed, name, args)
 *   // dashboard: fed.dashboardData()  ·  snippet: CLIENT_SNIPPET
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

/* ------------------------------------------------------------------ utils */
const GB = 1e9, GiB = 1024 ** 3;
const now = () => Date.now();
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const num = (v, d = null) => { if (v == null || v === '' || typeof v === 'boolean') return d;
  const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; };
const round = (v, d = 1) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null; };
function human(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return 'unknown';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let n = bytes, i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${round(n, n >= 100 ? 0 : 1)} ${u[i]}`;
}
class StorageError extends Error { constructor(m, code) { super(m); this.code = code || 'STORAGE_ERROR'; } }

/* --------------------------------------------------------- secret redaction */
const SECRET_RE = [
  [/\bBearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer [redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted-aws-key]'],
  [/([?&](?:X-Amz-Signature|api[_-]?key|access[_-]?token|token|password|secret|key)=)[^&\s"']+/gi, '$1[redacted]'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s"':]+:[^/@\s"']+@/gi, '$1[redacted]@'],
  [/\b(api[_-]?hash|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret(?:[_-]?access)?[_-]?key|client[_-]?secret)["']?(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi, '$1$2[redacted]'],
];
function redactSecrets(v) { if (v == null) return v; let s = String(v); for (const [re, r] of SECRET_RE) s = s.replace(re, r); return s; }
const SENSITIVE_KEY = /(secret|password|passwd|token|api[_-]?hash|api[_-]?key|credential|authorization|cookie|private[_-]?key|access[_-]?key)/i;
function sanitize(v, depth = 0) {
  if (depth > 6) return '[depth]';
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return redactSecrets(v).slice(0, 2000);
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => sanitize(x, depth + 1));
  if (typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v).slice(0, 100)) {
      if (SENSITIVE_KEY.test(k) || typeof x === 'function') continue;
      o[k] = sanitize(x, depth + 1);
    }
    return o;
  }
  return String(v);
}

/* ------------------------------------------------------------ backend types
 * Figures are published free-tier / list facts checked 2026-12-28/29
 * (docs/STORAGE_FEDERATION.md §Sources). They are defaults for accounting
 * only — every capacity is overridable per backend, and "unbounded" means
 * "no published total cap", never a guarantee. */
const BACKEND_TYPES = {
  local:    { label: 'Local disk', family: 'disk', maxObjectBytes: null, egressUsdPerGB: 0, streamable: true, presign: false,
              note: 'The VPS/Render disk itself. Fills up; wiped on ephemeral hosts — replica, not archive.' },
  minio:    { label: 'MinIO (self-hosted S3)', family: 's3', maxObjectBytes: null, egressUsdPerGB: 0, streamable: true, presign: true,
              note: 'Capacity = your disk. Community MinIO is EOL (AIStor now); still fine single-node, watch updates.' },
  s3:       { label: 'Amazon S3', family: 's3', maxObjectBytes: 5e12, egressUsdPerGB: 0.09, streamable: true, presign: true,
              note: 'Egress is the bill: ~$0.09/GB after 100 GB/mo free. Prefer R2/B2 for phone streaming.' },
  r2:       { label: 'Cloudflare R2', family: 's3', maxObjectBytes: 5e12, egressUsdPerGB: 0, streamable: true, presign: true,
              freeBytes: 10 * GB, note: '10 GB-mo free, zero egress fees — best phone-streaming target. Card may be required at signup.' },
  b2:       { label: 'Backblaze B2', family: 's3', maxObjectBytes: 10 * GB, egressUsdPerGB: 0.01, streamable: true, presign: true,
              freeBytes: 10 * GB, note: 'First 10 GB free; egress free to 3× stored, then ~$0.01/GB. 10 GB/object via S3 API (chunk bigger).' },
  webdav:   { label: 'WebDAV (Nextcloud etc.)', family: 'webdav', maxObjectBytes: null, egressUsdPerGB: 0, streamable: true, presign: false,
              note: 'Range GET proxied server-side so credentials never reach the phone.' },
  rclone:   { label: 'rclone remote', family: 'rclone', maxObjectBytes: null, egressUsdPerGB: null, streamable: true, presign: false,
              note: 'Any rclone backend; `union` pools several remotes into one view (create_policy=mfs).' },
  drive:    { label: 'Cloud drive (API/rclone)', family: 'drive', maxObjectBytes: null, egressUsdPerGB: 0, streamable: true, presign: false,
              note: 'Google Drive 15 GB / OneDrive 5 GB / Dropbox 2 GB free. Pooling many accounts can breach ToS.' },
  vps:      { label: 'VPS pool node', family: 'vps', maxObjectBytes: null, egressUsdPerGB: 0, streamable: true, presign: false,
              note: 'Another VPS running W Agent/MinIO/WebDAV. Capacity = its disk; watch its bandwidth cap.' },
  telegram: { label: 'Telegram (Saved Messages/private channel)', family: 'telegram', maxObjectBytes: 2 * GB, egressUsdPerGB: 0,
              streamable: false, presign: false, unboundedPublished: true,
              note: 'No published total cap, but 2 GB/file free (4 GB Premium), cloud chats not E2E-encrypted, ' +
                    'throttling/account restriction possible, loss of account = loss of drive. Cold replica only.' },
};
const HONEST_LIMITS = [
  'No true unlimited: every backend is finite, throttled, or revocable — "unbounded" here only means no published total cap today.',
  'Telegram: 2 GB/file free (4 GB Premium), not end-to-end encrypted in cloud chats, unofficial clients are watched for abuse, account loss = data loss. Never the only copy.',
  'Free tiers end: R2/B2 10 GB, Drive 15 GB, OneDrive 5 GB, Dropbox 2 GB. Pooling multiple accounts to dodge quotas can breach provider ToS and get all of them closed.',
  'Egress costs: S3 ~$0.09/GB; B2 free only to 3× stored; VPS nodes have bandwidth caps. R2 (zero egress) or LAN MinIO are the cheap streaming sources.',
  'Phone thin-client still uses phone data/battery and a small streaming cache; "no phone storage" means no full copy kept, not zero bytes ever.',
  'A federation is not a backup until replicas sit on different providers AND a restore has been tested (3-2-1).',
];

/* --------------------------------------------------------------- env intake
 * Presence/config only in output; secret values stay in private fields. */
function envBackends(env = process.env) {
  const out = []; const has = (...ks) => ks.some((k) => typeof env[k] === 'string' && env[k].length > 0);
  const cap = (prefix, dflt) => num(env[`${prefix}_CAPACITY_BYTES`], dflt);
  const used = (prefix) => num(env[`${prefix}_USED_BYTES`], null);

  if (has('STORAGE_LOCAL_DIR')) out.push({ id: 'local', type: 'local', root: env.STORAGE_LOCAL_DIR,
    capacityBytes: cap('STORAGE_LOCAL', null), usedBytes: used('STORAGE_LOCAL') });
  if (has('MINIO_ROOT_USER', 'MINIO_ENDPOINT')) out.push({ id: 'minio', type: 'minio',
    endpoint: env.MINIO_ENDPOINT || 'http://minio:9000', bucket: env.MINIO_BUCKET || env.S3_BUCKET || 'w-agent',
    region: env.MINIO_REGION || 'us-east-1', accessKey: env.S3_ACCESS_KEY_ID || env.MINIO_ROOT_USER,
    secretKey: env.S3_SECRET_ACCESS_KEY || env.MINIO_ROOT_PASSWORD,
    capacityBytes: cap('MINIO', null), usedBytes: used('MINIO') });
  if (has('R2_ACCESS_KEY_ID', 'R2_ACCOUNT_ID')) out.push({ id: 'r2', type: 'r2',
    endpoint: env.R2_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : null),
    bucket: env.R2_BUCKET || 'w-agent', region: 'auto', accessKey: env.R2_ACCESS_KEY_ID, secretKey: env.R2_SECRET_ACCESS_KEY,
    capacityBytes: cap('R2', BACKEND_TYPES.r2.freeBytes), usedBytes: used('R2') });
  if (has('B2_ACCESS_KEY_ID', 'B2_KEY_ID')) out.push({ id: 'b2', type: 'b2',
    endpoint: env.B2_ENDPOINT || 'https://s3.us-west-004.backblazeb2.com', bucket: env.B2_BUCKET || 'w-agent',
    region: env.B2_REGION || 'us-west-004', accessKey: env.B2_ACCESS_KEY_ID || env.B2_KEY_ID,
    secretKey: env.B2_SECRET_ACCESS_KEY || env.B2_APPLICATION_KEY,
    capacityBytes: cap('B2', BACKEND_TYPES.b2.freeBytes), usedBytes: used('B2') });
  // Generic S3_* only when it is not already the MinIO pair above.
  if (has('S3_ENDPOINT') && !out.some((b) => b.type === 'minio')) out.push({ id: 's3', type: 's3',
    endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET || 'w-agent', region: env.S3_REGION || 'us-east-1',
    accessKey: env.S3_ACCESS_KEY_ID, secretKey: env.S3_SECRET_ACCESS_KEY,
    capacityBytes: cap('S3', null), usedBytes: used('S3') });
  if (has('WEBDAV_URL')) out.push({ id: 'webdav', type: 'webdav', url: env.WEBDAV_URL,
    username: env.WEBDAV_USERNAME || env.WEBDAV_USER, password: env.WEBDAV_PASSWORD,
    capacityBytes: cap('WEBDAV', null), usedBytes: used('WEBDAV') });
  for (const [id, keys, free] of [
    ['gdrive', ['GOOGLE_DRIVE_ACCESS_TOKEN', 'GDRIVE_REFRESH_TOKEN'], 15 * GB],
    ['onedrive', ['ONEDRIVE_ACCESS_TOKEN', 'ONEDRIVE_REFRESH_TOKEN'], 5 * GB],
    ['dropbox', ['DROPBOX_ACCESS_TOKEN'], 2 * GB],
  ]) if (has(...keys)) out.push({ id, type: 'drive', provider: id, viaRclone: true,
    capacityBytes: cap(id.toUpperCase(), free), usedBytes: used(id.toUpperCase()) });
  if (has('RCLONE_REMOTES')) for (const name of env.RCLONE_REMOTES.split(/[,\s]+/).filter(Boolean))
    out.push({ id: `rclone:${name}`, type: 'rclone', remote: name.replace(/:$/, ''),
      capacityBytes: null, usedBytes: null });
  if (has('STORAGE_VPS_NODES')) {
    try {
      const nodes = JSON.parse(env.STORAGE_VPS_NODES);
      if (Array.isArray(nodes)) for (const n of nodes.slice(0, 32)) {
        if (!n || !n.url) continue;
        out.push({ id: `vps:${String(n.id || n.url).replace(/[^a-z0-9._-]/gi, '-').slice(0, 40)}`, type: 'vps',
          url: String(n.url), region: n.region || null, healthPath: n.healthPath || '/healthz',
          capacityBytes: num(n.capacityBytes, null), usedBytes: num(n.usedBytes, null),
          readOnly: !!n.readOnly });
      }
    } catch { /* malformed JSON: ignored, dashboard shows no vps nodes */ }
  }
  if (has('TELEGRAM_STORAGE', 'TELEGRAM_API_ID')) out.push({ id: 'telegram', type: 'telegram',
    premium: /^(1|true|yes)$/i.test(env.TELEGRAM_PREMIUM || ''),
    apiConfigured: has('TELEGRAM_API_ID') && has('TELEGRAM_API_HASH'), // hash value never stored
    capacityBytes: null, usedBytes: used('TELEGRAM'), coldOnly: true });
  return out;
}

/* ------------------------------------------------------------------- ranges
 * RFC 9110 §14 single-range. Returns {start,end,length} | {unsatisfiable}
 * | {multi:true} | null (no/invalid header -> serve full body, per RFC a
 * server MAY ignore Range; invalid syntax is ignored, unsatisfiable 416). */
function parseRange(header, size) {
  if (!header || typeof header !== 'string') return null;
  const m = header.trim().match(/^bytes=(.+)$/i); if (!m) return null;
  const parts = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  if (parts.length > 1) return { multi: true }; // caller: serve first or 200; we serve full (documented)
  const r = parts[0].match(/^(\d*)-(\d*)$/); if (!r || (r[1] === '' && r[2] === '')) return null;
  if (!Number.isFinite(size) || size <= 0) return { unsatisfiable: true };
  let start, end;
  if (r[1] === '') { const suffix = Number(r[2]); if (suffix <= 0) return { unsatisfiable: true };
    start = Math.max(0, size - suffix); end = size - 1; }
  else { start = Number(r[1]); end = r[2] === '' ? size - 1 : Math.min(Number(r[2]), size - 1); }
  if (start >= size || end < start) return { unsatisfiable: true };
  return { start, end, length: end - start + 1 };
}

/* -------------------------------------------------------------- S3 presigning
 * AWS SigV4 query-string signing, path-style (MinIO/R2/B2/S3 all accept).
 * Deterministic when opts.date is given (tests). Secret never returned. */
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s, 'utf8').digest();
function presignS3({ endpoint, bucket, key, method = 'GET', expiresSec = 3600, region = 'us-east-1',
                     accessKey, secretKey, date = new Date() } = {}) {
  if (!endpoint || !bucket || !key) throw new StorageError('presignS3 needs endpoint, bucket, key', 'BAD_INPUT');
  if (!accessKey || !secretKey) throw new StorageError('presignS3 needs accessKey + secretKey (server-side env)', 'MISSING_KEY');
  const exp = Math.round(clamp(expiresSec, 1, 7 * 24 * 3600, 3600));
  const u = new URL(endpoint);
  const encKey = String(key).split('/').map(encodeURIComponent).join('/');
  const canonicalUri = `/${encodeURIComponent(bucket)}/${encKey}`;
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const params = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${accessKey}/${scope}`,
    'X-Amz-Date': amzDate, 'X-Amz-Expires': String(exp), 'X-Amz-SignedHeaders': 'host',
  });
  const canonicalQs = [...params.entries()].sort(([a], [b]) => a < b ? -1 : 1)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const canonicalReq = [method.toUpperCase(), canonicalUri, canonicalQs,
    `host:${u.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalReq)].join('\n');
  let k = hmac('AWS4' + secretKey, day); k = hmac(k, region); k = hmac(k, 's3'); k = hmac(k, 'aws4_request');
  const signature = crypto.createHmac('sha256', k).update(stringToSign, 'utf8').digest('hex');
  return { url: `${u.origin}${canonicalUri}?${canonicalQs}&X-Amz-Signature=${signature}`,
           method: method.toUpperCase(), expiresSec: exp, expiresAt: new Date(date.getTime() + exp * 1000).toISOString() };
}

/* ------------------------------------------------------------------- rclone */
const RCLONE_VERBS = new Set(['listremotes', 'about', 'lsd', 'ls', 'size', 'check', 'copy', 'sync', 'serve', 'config']);
function rcloneCommands(remote = 'pool', pathInRemote = '') {
  const r = `${String(remote).replace(/:$/, '')}:${pathInRemote || ''}`;
  return {
    listRemotes: ['rclone', 'listremotes'],
    about: ['rclone', 'about', r, '--json'],
    list: ['rclone', 'lsd', r],
    size: ['rclone', 'size', r, '--json'],
    check: ['rclone', 'check', '<src>', r],
    copyTo: ['rclone', 'copy', '<local-or-remote-src>', r, '--progress'],
    syncTo: ['rclone', 'sync', '<src>', r, '--progress'], // destructive mirror: confirm first
    serveHttp: ['rclone', 'serve', 'http', r, '--addr', '127.0.0.1:8080', '--read-only'],
    serveWebdav: ['rclone', 'serve', 'webdav', r, '--addr', '127.0.0.1:8080', '--read-only'],
    serveS3: ['rclone', 'serve', 's3', r, '--addr', '127.0.0.1:8080'],
    mountNote: 'rclone mount needs FUSE + a VFS cache on the VPS disk; prefer serve http/webdav for phone streaming (no cache fill).',
  };
}
/** rclone.conf snippet pooling remotes into one union (most-free-space). */
function rcloneUnionConfig(upstreams, name = 'pool') {
  const ups = (upstreams || []).map((u) => String(u).includes(':') ? String(u) : `${u}:`).filter(Boolean);
  if (!ups.length) throw new StorageError('rcloneUnionConfig needs at least one upstream remote', 'BAD_INPUT');
  return [`[${name}]`, 'type = union', `upstreams = ${ups.join(' ')}`,
    'action_policy = epall', 'create_policy = mfs', 'search_policy = ff', 'cache_time = 120', '',
    '# create_policy=mfs writes new files to the upstream with most free space;',
    '# unknown free space counts as unlimited in rclone — set quotas/capacities',
    '# on upstreams that cannot report space, or they will absorb everything.'].join('\n');
}
function parseRcloneListRemotes(stdout) {
  return String(stdout || '').split(/\r?\n/).map((s) => s.trim().replace(/:$/, '')).filter(Boolean);
}
function parseRcloneAbout(stdout) {
  try { const j = JSON.parse(stdout); return { totalBytes: num(j.total), usedBytes: num(j.used),
    freeBytes: num(j.free), trashedBytes: num(j.trashed), otherBytes: num(j.other) }; }
  catch { return null; }
}

/* ------------------------------------------------------------------ webdav */
function parseWebDavQuota(xml) {
  const grab = (tag) => { const m = String(xml || '').match(new RegExp(`<[^>]*${tag}[^>]*>\\s*(\\d+)\\s*<`, 'i')); return m ? Number(m[1]) : null; };
  return { availableBytes: grab('quota-available-bytes'), usedBytes: grab('quota-used-bytes') };
}

/* ------------------------------------------------------------- chunk planner */
function chunkPlan(sizeBytes, maxObjectBytes) {
  const size = num(sizeBytes, 0);
  if (!maxObjectBytes || size <= maxObjectBytes) return { chunks: 1, chunkBytes: size, needsChunking: false };
  const chunks = Math.ceil(size / maxObjectBytes);
  return { chunks, chunkBytes: maxObjectBytes, lastChunkBytes: size - maxObjectBytes * (chunks - 1),
           needsChunking: true,
           note: `split into ${chunks} parts ≤ ${human(maxObjectBytes)} (manifest must record part order + sha256 per part)` };
}

/* --------------------------------------------------------------- federation */
function normalizeBackend(b) {
  if (!b || !b.id || !BACKEND_TYPES[b.type]) throw new StorageError(`unknown backend type: ${b && b.type}`, 'BAD_BACKEND');
  const t = BACKEND_TYPES[b.type];
  const maxObjectBytes = b.type === 'telegram'
    ? (b.premium ? 4 * GB : 2 * GB) : (b.maxObjectBytes !== undefined ? b.maxObjectBytes : t.maxObjectBytes);
  return {
    id: String(b.id), type: b.type, label: b.label || t.label, provider: b.provider || b.type,
    endpoint: b.endpoint || null, bucket: b.bucket || null, region: b.region || null,
    url: b.url || null, root: b.root || null, remote: b.remote || null,
    healthPath: b.healthPath || null, premium: !!b.premium, apiConfigured: !!b.apiConfigured,
    viaRclone: !!b.viaRclone, coldOnly: !!b.coldOnly, readOnly: !!b.readOnly,
    capacityBytes: num(b.capacityBytes, null), usedBytes: num(b.usedBytes, null),
    reservePct: clamp(b.reservePct, 0, 50, b.type === 'local' || b.type === 'vps' ? 10 : 2),
    egressUsdPerGB: b.egressUsdPerGB !== undefined ? b.egressUsdPerGB : t.egressUsdPerGB,
    maxObjectBytes, streamable: t.streamable, presign: t.presign,
    unboundedPublished: !!t.unboundedPublished && num(b.capacityBytes, null) == null,
    health: b.health || 'unknown', lastHealthAt: null, lastHealthDetail: null,
    egressBudgetBytesPerMonth: num(b.egressBudgetBytesPerMonth, null),
    egressUsedBytesThisMonth: num(b.egressUsedBytesThisMonth, 0),
    // secrets: held for server-side use, stripped by publicBackend()/sanitize()
    _accessKey: b.accessKey || null, _secretKey: b.secretKey || null,
    _username: b.username || null, _password: b.password || null,
  };
}
function publicBackend(b) {
  const cap = capacityOf(b);
  return sanitize({ id: b.id, type: b.type, label: b.label, provider: b.provider,
    endpoint: b.endpoint, bucket: b.bucket, region: b.region, url: b.url, remote: b.remote,
    premium: b.premium || undefined, apiConfigured: b.apiConfigured || undefined,
    viaRclone: b.viaRclone || undefined, coldOnly: b.coldOnly, readOnly: b.readOnly,
    configured: backendConfigured(b), health: b.health, lastHealthAt: b.lastHealthAt,
    lastHealthDetail: b.lastHealthDetail, maxObjectBytes: b.maxObjectBytes,
    maxObjectHuman: b.maxObjectBytes ? human(b.maxObjectBytes) : null,
    streamable: b.streamable, presign: b.presign, egressUsdPerGB: b.egressUsdPerGB,
    note: BACKEND_TYPES[b.type].note, ...cap });
}
function backendConfigured(b) {
  if (b.type === 'telegram') return true; // Saved Messages needs no key; API apps need api_id/hash
  if (BACKEND_TYPES[b.type].family === 's3') return !!(b.endpoint && b.bucket && b._accessKey && b._secretKey);
  if (b.type === 'webdav') return !!b.url;
  if (b.type === 'local') return !!b.root;
  if (b.type === 'rclone') return !!b.remote;
  if (b.type === 'vps') return !!b.url;
  if (b.type === 'drive') return true; // token presence was the env gate
  return false;
}
/** Capacity accounting for one backend. Unknown stays unknown. */
function capacityOf(b) {
  const reserveBytes = b.capacityBytes != null ? Math.floor(b.capacityBytes * b.reservePct / 100) : null;
  const usedBytes = b.usedBytes;
  const freeBytes = (b.capacityBytes != null && usedBytes != null)
    ? Math.max(0, b.capacityBytes - usedBytes - reserveBytes) : null;
  const usedPct = (b.capacityBytes > 0 && usedBytes != null) ? round(usedBytes / b.capacityBytes * 100, 1) : null;
  return { capacityBytes: b.capacityBytes, capacityHuman: b.capacityBytes != null ? human(b.capacityBytes) : (b.unboundedPublished ? 'no published cap' : 'unknown'),
    usedBytes, usedHuman: usedBytes != null ? human(usedBytes) : 'unknown', usedPct,
    reserveBytes, reservePct: b.reservePct, freeBytes, freeHuman: freeBytes != null ? human(freeBytes) : 'unknown',
    unboundedPublished: b.unboundedPublished };
}

function createFederation(opts = {}) {
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const execImpl = opts.execImpl || null; // (argv) => Promise<{code,stdout,stderr}>
  const backends = new Map();
  for (const b of (opts.backends || envBackends(env))) { const n = normalizeBackend(b); backends.set(n.id, n); }
  // Local disk: fill capacity/used from statfs when not declared.
  for (const b of backends.values()) if (b.type === 'local' && b.root && b.capacityBytes == null) {
    try { const s = fs.statfsSync(b.root); b.capacityBytes = s.blocks * s.bsize;
      if (b.usedBytes == null) b.usedBytes = (s.blocks - s.bfree) * s.bsize; } catch { /* root may not exist yet */ }
  }

  /* manifest: key -> {size, contentType, sha256, createdAt, replicas[]} */
  const manifest = new Map();
  const manifestPath = opts.manifestPath || null;
  if (manifestPath) { try { const j = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const [k, v] of Object.entries(j.files || {})) manifest.set(k, v); } catch { /* fresh */ } }
  function persistManifest() {
    if (!manifestPath) return;
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    const tmp = `${manifestPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, files: Object.fromEntries(manifest) }, null, 1));
    fs.renameSync(tmp, manifestPath); // atomic on same fs
  }
  const safeKey = (key) => {
    const k = String(key || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!k || k.split('/').some((p) => p === '..' || p === '')) throw new StorageError(`unsafe key: ${key}`, 'BAD_KEY');
    return k.slice(0, 512);
  };

  const fed = {
    backends,
    addBackend(b) { const n = normalizeBackend(b); backends.set(n.id, n); return publicBackend(n); },
    removeBackend(id) { return backends.delete(String(id)); },
    getBackend(id) { return backends.get(String(id)) || null; },
    listBackends() { return [...backends.values()].map(publicBackend); },

    /** Aggregate capacity. Unknown/unbounded are listed, never summed as ∞. */
    capacity() {
      const list = [...backends.values()].map(publicBackend);
      const known = list.filter((b) => b.capacityBytes != null);
      const total = known.reduce((a, b) => a + b.capacityBytes, 0);
      const usedKnown = known.filter((b) => b.usedBytes != null);
      const used = usedKnown.reduce((a, b) => a + b.usedBytes, 0);
      const free = known.filter((b) => b.freeBytes != null).reduce((a, b) => a + b.freeBytes, 0);
      return { backends: list.length, knownCapacityBackends: known.length,
        unknownCapacityBackends: list.filter((b) => b.capacityBytes == null && !b.unboundedPublished).map((b) => b.id),
        unboundedPublishedBackends: list.filter((b) => b.unboundedPublished).map((b) => b.id),
        totalKnownBytes: total, totalKnownHuman: human(total),
        usedKnownBytes: used, usedKnownHuman: human(used),
        freeKnownBytes: free, freeKnownHuman: human(free),
        usedPctOfKnown: total > 0 ? round(used / total * 100, 1) : null,
        note: 'Totals cover only backends with a known capacity. Unbounded-published (Telegram) and unknown backends add headroom that is real today but not guaranteed — do not plan as if it were infinite.' };
    },

    /** Quota verdict for writing sizeBytes × replicas, plus threshold warnings. */
    quota(sizeBytes, replicas = 1) {
      const size = num(sizeBytes, 0); const warnings = [];
      for (const b of backends.values()) {
        const c = capacityOf(b);
        if (c.usedPct != null && c.usedPct >= 95) warnings.push({ backend: b.id, level: 'critical', message: `${b.id} at ${c.usedPct}% — writes will start failing` });
        else if (c.usedPct != null && c.usedPct >= 85) warnings.push({ backend: b.id, level: 'warning', message: `${b.id} at ${c.usedPct}%` });
        if (b.egressBudgetBytesPerMonth != null && b.egressUsedBytesThisMonth >= b.egressBudgetBytesPerMonth)
          warnings.push({ backend: b.id, level: 'critical', message: `${b.id} egress budget exhausted this month` });
      }
      const plan = fed.place({ sizeBytes: size, replicas, dryRun: true });
      return { sizeBytes: size, sizeHuman: human(size), replicas,
        fits: plan.placements.length >= Math.min(replicas, plan.requestedReplicas) && plan.placements.length > 0,
        placements: plan.placements.map((p) => p.backend), shortfall: plan.shortfall, warnings };
    },

    /**
     * Placement/replication planner (pure — writes nothing).
     * Score: free-ratio headroom, zero-egress bonus, health, configured;
     * penalties: coldOnly (Telegram) unless purpose=cold/backup, egress
     * price, unknown capacity (usable, ranked below known-free).
     * Anti-affinity: later replicas avoid providers already chosen.
     */
    place({ sizeBytes, replicas = 2, purpose = 'hot', exclude = [], key = null } = {}) {
      const size = num(sizeBytes, null);
      if (size == null) throw new StorageError('place needs sizeBytes', 'BAD_INPUT');
      const want = Math.round(clamp(replicas, 1, 8, 2));
      const excluded = new Set(exclude.map(String));
      const scored = [];
      for (const b of backends.values()) {
        if (excluded.has(b.id) || b.readOnly) continue;
        const c = capacityOf(b); const reasons = []; let score = 0; let eligible = true;
        if (!backendConfigured(b)) { eligible = false; reasons.push('not configured (missing endpoint/keys)'); }
        if (b.health === 'down') { eligible = false; reasons.push('health=down'); }
        if (c.freeBytes != null && c.freeBytes < size) { eligible = false; reasons.push(`only ${human(c.freeBytes)} free after reserve`); }
        if (b.coldOnly && purpose === 'hot') { score -= 40; reasons.push('cold-only backend (Telegram): last resort for hot files'); }
        if (c.freeBytes != null && b.capacityBytes > 0) { const r = c.freeBytes / b.capacityBytes; score += r * 50; reasons.push(`${round(r * 100)}% free after reserve`); }
        else if (b.unboundedPublished) { score += 10; reasons.push('no published total cap (not guaranteed)'); }
        else { score += 5; reasons.push('capacity unknown — ranked below known-free'); }
        if (b.egressUsdPerGB === 0) { score += 15; reasons.push('zero egress'); }
        else if (b.egressUsdPerGB > 0) { score -= Math.min(30, b.egressUsdPerGB * 300); reasons.push(`egress $${b.egressUsdPerGB}/GB`); }
        if (b.health === 'up') score += 10; else if (b.health === 'degraded') score -= 15;
        if (purpose === 'hot' && b.streamable) score += 10;
        if (purpose === 'backup' && b.coldOnly) score += 20;
        scored.push({ backend: b.id, type: b.type, provider: b.provider, eligible, score: round(score, 1),
          freeBytes: c.freeBytes, chunk: chunkPlan(size, b.maxObjectBytes), reasons });
      }
      scored.sort((a, b2) => b2.score - a.score);
      const placements = []; const usedProviders = new Set();
      for (const s of scored) { // pass 1: distinct providers
        if (placements.length >= want) break;
        if (!s.eligible || usedProviders.has(s.provider)) continue;
        placements.push(s); usedProviders.add(s.provider);
      }
      for (const s of scored) { // pass 2: fill remaining from any eligible
        if (placements.length >= want) break;
        if (!s.eligible || placements.some((p) => p.backend === s.backend)) continue;
        placements.push({ ...s, reasons: [...s.reasons, 'same provider as another replica — weaker failure isolation'] });
      }
      return { key: key ? safeKey(key) : null, sizeBytes: size, sizeHuman: human(size), purpose,
        requestedReplicas: want, placements,
        shortfall: Math.max(0, want - placements.length),
        candidates: scored,
        verdict: placements.length >= want ? 'ok'
          : placements.length ? `only ${placements.length}/${want} replicas placeable — add a backend or free space`
          : 'nowhere to place this file — every backend is full, down, read-only or unconfigured' };
    },

    /* ---------------------------------------------------------- manifest */
    recordFile(key, meta = {}) {
      const k = safeKey(key);
      const entry = { size: num(meta.size, null), contentType: meta.contentType || null,
        sha256: meta.sha256 || null, createdAt: meta.createdAt || new Date().toISOString(),
        replicas: (meta.replicas || []).map((r) => ({ backend: String(r.backend), path: r.path || k,
          chunks: r.chunks || 1 })) };
      manifest.set(k, entry); persistManifest(); return { key: k, ...entry };
    },
    locate(key) { const k = safeKey(key); const e = manifest.get(k); return e ? { key: k, ...e } : null; },
    listFiles(limit = 200) { return [...manifest.entries()].slice(0, clamp(limit, 1, 5000, 200))
      .map(([key, e]) => ({ key, size: e.size, sizeHuman: human(e.size), replicas: e.replicas.length,
        backends: e.replicas.map((r) => r.backend) })); },
    forgetFile(key) { const ok = manifest.delete(safeKey(key)); if (ok) persistManifest(); return ok; },

    /** Write small payload to a local backend (real bytes, traversal-safe). */
    async putLocal(key, data, { backendId = 'local', contentType = null } = {}) {
      const b = backends.get(backendId);
      if (!b || b.type !== 'local' || !b.root) throw new StorageError(`no local backend '${backendId}'`, 'NO_BACKEND');
      const k = safeKey(key); const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
      const dest = path.join(b.root, k);
      if (!dest.startsWith(path.resolve(b.root) + path.sep)) throw new StorageError('key escapes local root', 'BAD_KEY');
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      await fs.promises.writeFile(dest, buf);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const prev = manifest.get(k);
      const replicas = [...(prev ? prev.replicas.filter((r) => r.backend !== backendId) : []),
        { backend: backendId, path: k }];
      return fed.recordFile(k, { size: buf.length, contentType, sha256, replicas });
    },
    localPath(backendId, key) {
      const b = backends.get(backendId); if (!b || !b.root) return null;
      const dest = path.join(b.root, safeKey(key));
      return dest.startsWith(path.resolve(b.root) + path.sep) ? dest : null;
    },

    /** Presigned URL for a file on an S3-family backend (phone-direct). */
    presign(backendId, key, opts2 = {}) {
      const b = backends.get(String(backendId));
      if (!b) throw new StorageError(`unknown backend ${backendId}`, 'NO_BACKEND');
      if (!b.presign) throw new StorageError(`${b.id} (${b.type}) cannot presign — stream via /storage/stream instead`, 'NO_PRESIGN');
      return { backend: b.id, key: safeKey(key),
        ...presignS3({ endpoint: b.endpoint, bucket: b.bucket, key: safeKey(key),
          region: b.region || 'us-east-1', accessKey: b._accessKey, secretKey: b._secretKey,
          method: opts2.method || 'GET', expiresSec: opts2.expiresSec || 3600, date: opts2.date }) };
    },

    /** Best streaming route for a manifest file: presign > local > webdav proxy. */
    streamPlan(key, opts2 = {}) {
      const entry = fed.locate(key);
      if (!entry) throw new StorageError(`not in manifest: ${key}`, 'NOT_FOUND');
      const ranked = entry.replicas.map((r) => ({ r, b: backends.get(r.backend) }))
        .filter((x) => x.b && x.b.health !== 'down')
        .sort((a, b2) => ((b2.b.presign ? 2 : b2.b.streamable ? 1 : 0) - (a.b.presign ? 2 : a.b.streamable ? 1 : 0))
          || ((a.b.egressUsdPerGB || 0) - (b2.b.egressUsdPerGB || 0)));
      if (!ranked.length) return { key: entry.key, mode: 'unavailable',
        note: 'replicas exist only on down/non-streamable backends (e.g. Telegram cold copy — restore it to a streamable backend first)' };
      const { r, b } = ranked[0];
      if (b.presign && backendConfigured(b) && !opts2.proxy) {
        const p = fed.presign(b.id, r.path, { expiresSec: opts2.expiresSec || 3600 });
        return { key: entry.key, mode: 'presigned-redirect', backend: b.id, url: p.url, expiresAt: p.expiresAt,
          phoneStorage: 'none kept — player streams with Range requests, small cache only' };
      }
      return { key: entry.key, mode: b.type === 'local' ? 'local-range' : 'proxied-range', backend: b.id,
        url: `/storage/stream?key=${encodeURIComponent(entry.key)}`,
        phoneStorage: 'none kept — Range streaming through W Agent, small cache only' };
    },

    /* ------------------------------------------------------------- health
     * Single attempt per backend, short timeout, Retry-After surfaced.
     * Only operator-registered backends are probed — tool args can never
     * supply an arbitrary URL (no SSRF-by-tool). */
    async health(backendId = null) {
      const targets = backendId ? [backends.get(String(backendId))].filter(Boolean) : [...backends.values()];
      if (backendId && !targets.length) throw new StorageError(`unknown backend ${backendId}`, 'NO_BACKEND');
      const results = [];
      for (const b of targets) {
        const t0 = now(); let status = 'unknown', detail = '';
        try {
          if (b.type === 'local') {
            const s = fs.statfsSync(b.root); b.capacityBytes = s.blocks * s.bsize;
            b.usedBytes = (s.blocks - s.bfree) * s.bsize; status = 'up'; detail = `${human((s.bavail) * s.bsize)} available`;
          } else if (b.type === 'telegram') {
            status = b.apiConfigured ? 'degraded' : 'unknown';
            detail = b.apiConfigured ? 'api_id/hash present; MTProto session not probed by this module (TeleDrive/Teldrive owns it)'
                                     : 'Saved-Messages only (no api_id/hash) — manual uploads, no automation';
          } else if (b.type === 'drive' || b.type === 'rclone') {
            status = 'unknown'; detail = 'probe via rclone about (storage_rclone action=about) — token presence only here';
          } else if (!fetchImpl) { status = 'unknown'; detail = 'no fetch implementation'; }
          else {
            const url = b.type === 'webdav' ? b.url
              : b.type === 'vps' ? new URL(b.healthPath || '/healthz', b.url).toString()
              : b.type === 'minio' ? new URL('/minio/health/live', b.endpoint).toString()
              : b.endpoint; // s3/r2/b2: endpoint reachability (unsigned HEAD may 403 = reachable)
            const headers = {};
            if (b.type === 'webdav' && b._username) headers.Authorization =
              'Basic ' + Buffer.from(`${b._username}:${b._password || ''}`).toString('base64');
            const res = await fetchImpl(url, { method: b.type === 'webdav' ? 'OPTIONS' : 'HEAD',
              headers, signal: AbortSignal.timeout(6000), redirect: 'manual' });
            const retryAfter = res.headers && res.headers.get ? res.headers.get('retry-after') : null;
            if (res.status === 429) { status = 'degraded'; detail = `429 rate-limited${retryAfter ? `, Retry-After ${retryAfter}s — backing off, not retrying` : ''}`; }
            else if (res.status < 500) { status = 'up'; detail = `HTTP ${res.status}`; }
            else { status = 'down'; detail = `HTTP ${res.status}`; }
            if (res.body && res.body.cancel) { try { await res.body.cancel(); } catch { /* noop */ } }
          }
        } catch (e) { status = 'down'; detail = redactSecrets(String(e && e.message || e)).slice(0, 200); }
        b.health = status; b.lastHealthAt = new Date().toISOString(); b.lastHealthDetail = detail;
        results.push({ backend: b.id, type: b.type, status, ms: now() - t0, detail });
      }
      return { checkedAt: new Date().toISOString(), results,
        up: results.filter((r) => r.status === 'up').length,
        down: results.filter((r) => r.status === 'down').length };
    },

    /* ------------------------------------------------------------- rclone */
    async runRclone(argv, { confirm = false } = {}) {
      if (!Array.isArray(argv) || argv[0] !== 'rclone' || !RCLONE_VERBS.has(argv[1]))
        throw new StorageError(`rclone verb not allowlisted: ${argv && argv[1]}`, 'NOT_ALLOWED');
      if ((argv[1] === 'sync') && !confirm)
        throw new StorageError('rclone sync mirrors deletions — pass confirm:true after a dry run (--dry-run)', 'NEEDS_CONFIRM');
      if (argv.some((a) => /[\n\r\0]/.test(String(a)))) throw new StorageError('bad rclone argument', 'BAD_INPUT');
      const run = execImpl || ((a) => new Promise((resolve) => {
        execFile(a[0], a.slice(1), { shell: false, timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
          (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0,
            stdout: String(stdout || ''), stderr: String(stderr || (err && err.message) || '') }));
      }));
      const r = await run(argv.map(String));
      return { argv, code: r.code, stdout: redactSecrets(r.stdout).slice(0, 20000),
        stderr: redactSecrets(r.stderr).slice(0, 4000) };
    },
    async rcloneRemotes() {
      const r = await fed.runRclone(['rclone', 'listremotes']);
      return { available: r.code === 0, remotes: parseRcloneListRemotes(r.stdout),
        error: r.code === 0 ? null : (r.stderr || 'rclone not installed on this host').slice(0, 300) };
    },
    async rcloneAbout(remote) {
      const r = await fed.runRclone(['rclone', 'about', `${String(remote).replace(/:$/, '')}:`, '--json']);
      const about = parseRcloneAbout(r.stdout);
      const b = backends.get(`rclone:${String(remote).replace(/:$/, '')}`);
      if (about && b) { if (about.totalBytes != null) b.capacityBytes = about.totalBytes;
        if (about.usedBytes != null) b.usedBytes = about.usedBytes; b.health = 'up'; }
      return { remote, about, code: r.code, error: r.code === 0 ? null : r.stderr.slice(0, 300) };
    },

    /* -------------------------------------------------------- backup plan
     * 3-2-1: 3 copies, 2 media/providers, 1 offsite/cold. Evaluates the
     * current pool and names concrete targets for a payload size. */
    backupPlan(sizeBytes = 0) {
      const plan = fed.place({ sizeBytes, replicas: 3, purpose: 'backup' });
      const providers = new Set([...backends.values()].filter(backendConfigured).map((b) => b.provider));
      const hasCold = [...backends.values()].some((b) => b.coldOnly || b.type === 'b2' || b.type === 'r2');
      const checks = [
        { rule: '3 copies placeable', ok: plan.placements.length >= 3,
          detail: `${plan.placements.length}/3 targets for ${human(sizeBytes)}` },
        { rule: '2+ distinct providers configured', ok: providers.size >= 2, detail: [...providers].join(', ') || 'none' },
        { rule: '1 cold/offsite copy (B2/R2/Telegram-as-extra)', ok: hasCold,
          detail: hasCold ? 'cold target present' : 'add B2/R2 (preferred) — Telegram only as an extra, never sole cold copy' },
        { rule: 'restore tested', ok: false, detail: 'manual: restore one file from each target and compare sha256; record the date' },
      ];
      return { sizeBytes, sizeHuman: human(sizeBytes), targets: plan.placements.map((p) => p.backend),
        checks, ready: checks.slice(0, 3).every((c) => c.ok),
        scheduleHint: 'nightly: rclone copy <data> pool:backups/$(date +%F) then rclone check; weekly prune with retention, never sync-delete without --dry-run first' };
    },

    /* ----------------------------------------------------------- dashboard */
    dashboardData() {
      const cap = fed.capacity();
      return { ts: new Date().toISOString(), capacity: cap, backends: fed.listBackends(),
        files: { indexed: manifest.size, recent: fed.listFiles(20) },
        quotaWarnings: fed.quota(0, 1).warnings, honestLimits: HONEST_LIMITS,
        phoneThinClient: 'Stream, do not store: presigned R2/B2/MinIO URLs or /storage/stream Range responses; ' +
          'the phone keeps only a playback cache. Uploads go phone -> W Agent/VPS -> federation, not phone disk.' };
    },

    /* --------------------------------------------------------- HTTP handler
     * Mount BEHIND auth. authorize(req) must return true; without it the
     * handler refuses (401) unless allowUnauthenticated is explicit.
     * Routes: GET /storage/dashboard · GET /storage/backends ·
     *         GET|HEAD /storage/stream?key=…  (Range-aware) */
    httpHandler({ authorize = null, allowUnauthenticated = false } = {}) {
      return async (req, res, next) => {
        let u; try { u = new URL(req.url, 'http://w-agent.local'); } catch { return next && next(); }
        if (!u.pathname.startsWith('/storage/')) return next && next();
        const sendJson = (code, obj) => { const body = JSON.stringify(sanitize(obj));
          res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }); res.end(body); };
        if (!allowUnauthenticated && !(authorize && authorize(req))) return sendJson(401, { error: 'unauthorized — mount storage behind W Agent auth' });
        try {
          if (u.pathname === '/storage/dashboard') return sendJson(200, fed.dashboardData());
          if (u.pathname === '/storage/backends') return sendJson(200, { backends: fed.listBackends(), capacity: fed.capacity() });
          if (u.pathname === '/storage/stream' && (req.method === 'GET' || req.method === 'HEAD')) {
            const key = u.searchParams.get('key') || '';
            const entry = fed.locate(key);
            if (!entry) return sendJson(404, { error: `not in manifest: ${key}` });
            const plan = fed.streamPlan(key, { proxy: u.searchParams.get('proxy') === '1' });
            if (plan.mode === 'presigned-redirect') { res.writeHead(302, { Location: plan.url, 'Cache-Control': 'private, no-store' }); return res.end(); }
            if (plan.mode === 'unavailable') return sendJson(503, plan);
            const replica = entry.replicas.find((r) => r.backend === plan.backend);
            const b = backends.get(plan.backend);
            if (plan.mode === 'local-range') {
              const file = fed.localPath(b.id, replica.path);
              const st = file && fs.existsSync(file) ? fs.statSync(file) : null;
              if (!st) return sendJson(404, { error: 'local replica missing on disk' });
              return serveRange(req, res, { size: st.size, etag: entry.sha256 ? `"${entry.sha256.slice(0, 32)}"` : `W/"${st.size}-${Math.floor(st.mtimeMs)}"`,
                contentType: entry.contentType || mimeOf(key),
                open: (start, end) => fs.createReadStream(file, { start, end }) });
            }
            // proxied-range: WebDAV (credentials stay server-side) or S3 presign fetch
            if (!fetchImpl) return sendJson(503, { error: 'no fetch implementation for proxy streaming' });
            const range = parseRange(req.headers.range, entry.size || 0);
            if (range && range.unsatisfiable) { res.writeHead(416, { 'Content-Range': `bytes */${entry.size || 0}` }); return res.end(); }
            let upstreamUrl, headers = {};
            if (b.type === 'webdav') { upstreamUrl = new URL(replica.path.split('/').map(encodeURIComponent).join('/'),
                b.url.endsWith('/') ? b.url : b.url + '/').toString();
              if (b._username) headers.Authorization = 'Basic ' + Buffer.from(`${b._username}:${b._password || ''}`).toString('base64'); }
            else if (b.presign) upstreamUrl = fed.presign(b.id, replica.path).url;
            else return sendJson(503, { error: `${b.type} replica is not streamable through W Agent` });
            if (req.headers.range && range && !range.multi) headers.Range = `bytes=${range.start}-${range.end}`;
            const up = await fetchImpl(upstreamUrl, { method: req.method, headers, redirect: 'follow' });
            if (up.status === 429) { const ra = up.headers.get && up.headers.get('retry-after');
              res.writeHead(429, ra ? { 'Retry-After': ra } : {}); return res.end('upstream rate-limited'); }
            const outHeaders = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
              'Content-Type': entry.contentType || (up.headers.get && up.headers.get('content-type')) || mimeOf(key),
              'Content-Disposition': `inline; filename="${path.basename(key).replace(/"/g, '')}"` };
            for (const h of ['content-length', 'content-range', 'etag']) {
              const v = up.headers.get && up.headers.get(h); if (v) outHeaders[h.replace(/(^|-)\w/g, (m) => m.toUpperCase())] = v; }
            res.writeHead(up.status === 206 ? 206 : 200, outHeaders);
            if (req.method === 'HEAD' || !up.body) return res.end();
            const { Readable } = require('stream');
            const nodeStream = typeof up.body.pipe === 'function' ? up.body : Readable.fromWeb(up.body);
            nodeStream.pipe(res); return undefined;
          }
          return sendJson(404, { error: 'unknown /storage route' });
        } catch (e) { return sendJson(e.code === 'NOT_FOUND' ? 404 : 400, { error: redactSecrets(e.message), code: e.code }); }
      };
    },
  };
  return fed;
}

function mimeOf(key) {
  const ext = String(key).split('.').pop().toLowerCase();
  return { mp4: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
    pdf: 'application/pdf', txt: 'text/plain', json: 'application/json', zip: 'application/zip' }[ext] || 'application/octet-stream';
}
/** Serve a byte range from open(start,end)->Readable. Exported for tests. */
function serveRange(req, res, { size, etag, contentType, open }) {
  const ifRange = req.headers['if-range'];
  const range = (!ifRange || ifRange === etag) ? parseRange(req.headers.range, size) : null;
  const base = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', ETag: etag,
    'Content-Type': contentType || 'application/octet-stream', 'Content-Disposition': 'inline' };
  if (range && range.unsatisfiable) { res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` }); res.end(); return 416; }
  if (range && !range.multi) {
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Content-Length': String(range.length) });
    if (req.method === 'HEAD') { res.end(); return 206; }
    open(range.start, range.end).pipe(res); return 206;
  }
  res.writeHead(200, { ...base, 'Content-Length': String(size) });
  if (req.method === 'HEAD' || size === 0) { res.end(); return 200; }
  open(0, size - 1).pipe(res); return 200;
}

/* -------------------------------------------------------------------- tools */
const TOOL_DEFS = [
  { name: 'storage_status', desc: 'Storage federation: backends, known capacity/free (unknown never summed as infinite), quota warnings, honest limits', params: { type: 'object', properties: {}, required: [] } },
  { name: 'storage_backends', desc: 'List storage backends (local/MinIO/S3/R2/B2/WebDAV/rclone/drives/VPS pool/Telegram) with capacity, health, per-object caps, egress cost — secrets never shown', params: { type: 'object', properties: {}, required: [] } },
  { name: 'storage_capacity', desc: 'Aggregate capacity accounting across the federation', params: { type: 'object', properties: {}, required: [] } },
  { name: 'storage_place', desc: 'Plan placement/replication for a file (sizeBytes, replicas, purpose hot|cold|backup): scored backends, chunking for per-object caps, anti-affinity. Plans only, writes nothing', params: { type: 'object', properties: { sizeBytes: { type: 'number' }, replicas: { type: 'number' }, purpose: { type: 'string' }, key: { type: 'string' } }, required: ['sizeBytes'] } },
  { name: 'storage_quota', desc: 'Quota check: does sizeBytes × replicas fit, plus 85%/95% and egress-budget warnings', params: { type: 'object', properties: { sizeBytes: { type: 'number' }, replicas: { type: 'number' } }, required: ['sizeBytes'] } },
  { name: 'storage_health', desc: 'Probe backend health (single attempt, 429/Retry-After honoured). Optional backendId', params: { type: 'object', properties: { backendId: { type: 'string' } }, required: [] } },
  { name: 'storage_presign', desc: 'S3 SigV4 presigned URL for a key on MinIO/S3/R2/B2 so the phone streams/downloads direct (no phone storage kept, no VPS egress). Treat URL as a secret until expiry', params: { type: 'object', properties: { backendId: { type: 'string' }, key: { type: 'string' }, expiresSec: { type: 'number' }, method: { type: 'string' } }, required: ['backendId', 'key'] } },
  { name: 'storage_stream_plan', desc: 'Best streaming route for an indexed file: presigned redirect vs /storage/stream Range proxy (phone thin-client)', params: { type: 'object', properties: { key: { type: 'string' }, proxy: { type: 'boolean' } }, required: ['key'] } },
  { name: 'storage_files', desc: 'List indexed files and which backends hold replicas', params: { type: 'object', properties: { limit: { type: 'number' } }, required: [] } },
  { name: 'storage_rclone', desc: 'rclone: action remotes|about|commands|union-config. Commands are built, not run, except remotes/about probes', params: { type: 'object', properties: { action: { type: 'string' }, remote: { type: 'string' }, upstreams: { type: 'array', items: { type: 'string' } } }, required: ['action'] } },
  { name: 'storage_backup_plan', desc: '3-2-1 backup-target plan for a payload size across distinct providers', params: { type: 'object', properties: { sizeBytes: { type: 'number' } }, required: [] } },
  { name: 'storage_dashboard', desc: 'Dashboard data: capacity bars data, backends, files, warnings, honest limits, phone thin-client note', params: { type: 'object', properties: {}, required: [] } },
];
async function dispatchTool(fed, name, args = {}) {
  switch (name) {
    case 'storage_status': return { capacity: fed.capacity(), warnings: fed.quota(0, 1).warnings, honestLimits: HONEST_LIMITS };
    case 'storage_backends': return { backends: fed.listBackends() };
    case 'storage_capacity': return fed.capacity();
    case 'storage_place': return fed.place(args);
    case 'storage_quota': return fed.quota(args.sizeBytes, args.replicas || 1);
    case 'storage_health': return fed.health(args.backendId || null);
    case 'storage_presign': return fed.presign(args.backendId, args.key, args);
    case 'storage_stream_plan': return fed.streamPlan(args.key, args);
    case 'storage_files': return { files: fed.listFiles(args.limit || 200) };
    case 'storage_backup_plan': return fed.backupPlan(args.sizeBytes || 0);
    case 'storage_dashboard': return fed.dashboardData();
    case 'storage_rclone': {
      if (args.action === 'remotes') return fed.rcloneRemotes();
      if (args.action === 'about') return fed.rcloneAbout(args.remote || 'pool');
      if (args.action === 'union-config') return { config: rcloneUnionConfig(args.upstreams || [], args.remote || 'pool') };
      return { commands: rcloneCommands(args.remote || 'pool') };
    }
    default: throw new StorageError(`unknown storage tool: ${name}`, 'UNKNOWN_TOOL');
  }
}

/* ------------------------------------------------------------- client snippet */
const CLIENT_SNIPPET = `
/* W Agent storage federation — vanilla, theme-agnostic.
   Usage: WAgentStorage.render(el, '/storage/dashboard')  (behind auth) */
window.WAgentStorage = (() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  async function render(el, url) {
    el.innerHTML = '<p>Loading storage…</p>';
    let d; try { d = await (await fetch(url)).json(); }
    catch (e) { el.innerHTML = '<p>Storage dashboard unavailable: ' + esc(e.message) + '</p>'; return; }
    const cap = d.capacity || {};
    const rows = (d.backends || []).map((b) => {
      const pct = b.usedPct == null ? null : Math.min(100, b.usedPct);
      const bar = pct == null ? '<em>' + esc(b.capacityHuman) + '</em>'
        : '<div style="background:#8883;border-radius:6px;height:10px;min-width:120px">' +
          '<div style="height:10px;border-radius:6px;width:' + pct + '%;background:' +
          (pct >= 95 ? '#e5484d' : pct >= 85 ? '#f5a524' : '#30a46c') + '"></div></div>';
      return '<tr><td>' + esc(b.id) + '<br><small>' + esc(b.label) + '</small></td>' +
        '<td>' + esc(b.health) + '</td><td>' + esc(b.usedHuman) + ' / ' + esc(b.capacityHuman) +
        '<br><small>free ' + esc(b.freeHuman) + '</small></td><td>' + bar + '</td></tr>';
    }).join('');
    el.innerHTML = '<h3>Storage federation</h3><p>Known capacity ' + esc(cap.totalKnownHuman) +
      ' · used ' + esc(cap.usedKnownHuman) + ' · free ' + esc(cap.freeKnownHuman) +
      (cap.unboundedPublishedBackends?.length ? ' · plus no-published-cap: ' + esc(cap.unboundedPublishedBackends.join(', ')) + ' (not guaranteed)' : '') +
      '</p><table>' + rows + '</table><p><small>' + esc(d.phoneThinClient || '') + '</small></p>' +
      '<details><summary>Honest limits</summary><ul>' +
      (d.honestLimits || []).map((h) => '<li>' + esc(h) + '</li>').join('') + '</ul></details>';
  }
  return { render };
})();
`;

module.exports = { createFederation, envBackends, BACKEND_TYPES, HONEST_LIMITS, TOOL_DEFS,
  toolDefinitions: TOOL_DEFS, dispatchTool, CLIENT_SNIPPET, parseRange, serveRange, presignS3,
  chunkPlan, capacityOf, publicBackend, rcloneCommands, rcloneUnionConfig, parseRcloneListRemotes,
  parseRcloneAbout, parseWebDavQuota, redactSecrets, sanitize, human, StorageError };
