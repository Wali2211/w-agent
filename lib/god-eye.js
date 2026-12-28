'use strict';
/**
 * W Agent — God Eye (lib/god-eye.js)  v5.2, zero required deps (Node >=18)
 *
 * One observability eye over everything Wali runs: the VPS itself
 * (CPU/RAM/disk/load/uptime via os + /proc), Docker containers (API socket
 * or CLI, graceful when absent), GPU (nvidia-smi / rocm-smi, graceful when
 * absent), terminal sessions + browser-fleet status (hooks), tool-call
 * stats + audit tail, AI provider health/quota, a GitHub repo scanner
 * (public API, honest rate limits), self-running terminal tasks
 * (allowlist auto-runs; anything else needs human approval), threshold
 * health checks + alerts (webhook / Telegram), and dashboard data +
 * a vanilla client snippet (live cards + sparklines).
 *
 * Security posture (see docs/GOD_EYE.md):
 *  - No secret ever leaves: every string/object returned passes
 *    redactSecrets()/sanitize(); provider keys, env values, docker
 *    labels/env and process cmdlines are never collected.
 *  - SSRF: outbound fetches go only to fixed hosts (api.github.com,
 *    api.telegram.org) or URLs that pass assertPublicUrl() (https only,
 *    private/loopback/link-local/metadata hosts blocked, DNS answers
 *    checked). Local providers (e.g. Ollama) need explicit opt-in.
 *  - Self-run: commands run shell:false from a tokenised argv, env is an
 *    allowlist, output is capped + redacted. Only the read-only
 *    allowlist auto-runs on a schedule. Everything else is held for
 *    approval resolved by the UI (approveSelfRun) or opts.approve —
 *    an agent tool call can NEVER self-approve.
 *  - Docker socket access is root-equivalent on the host. God Eye only
 *    ever issues GET /containers/json; mounting the socket is Wali's
 *    explicit choice (docs/GOD_EYE.md §VPS).
 *
 * Integration sketch (server.js / public — owned by integration):
 *   const { createGodEye, TOOL_DEFS, dispatchTool, CLIENT_SNIPPET } =
 *     require('./lib/god-eye');
 *   const eye = createGodEye({ terminal: term, browserFleet: fleet,
 *     providers: [...], auditLogPath, workspaceRoot });
 *   eye.start();                       // sampler + alerts + self-run
 *   app.use(eye.httpHandler());        // BEHIND existing auth middleware
 *   // agent tool call: dispatchTool(eye, name, args)
 *   // on shutdown: eye.stop();
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const dns = require('dns');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { EventEmitter } = require('events');

/* ------------------------------------------------------------------ utils */
const now = () => Date.now();
const id = (n = 9) => crypto.randomBytes(n).toString('base64url');
const clamp = (v, lo, hi, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const round = (v, d = 1) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null;
};
const pct = (used, total) => (total > 0 ? round((used / total) * 100, 1) : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class GodEyeError extends Error {
  constructor(message, code) { super(message); this.code = code || 'GOD_EYE_ERROR'; }
}

/* --------------------------------------------------------- secret redaction */
/** Patterns for credentials that must never appear in any output. */
const SECRET_PATTERNS = [
  [/\bBearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer [redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted-github-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted-github-token]'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_\-]{16,}\b/g, '[redacted-api-key]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted-aws-key]'],
  [/\bxox[baprs]-[A-Za-z0-9\-]{10,}\b/g, '[redacted-slack-token]'],
  [/\b\d{8,10}:[A-Za-z0-9_\-]{30,}\b/g, '[redacted-telegram-token]'],
  [/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{5,}\b/g, '[redacted-jwt]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted-private-key]'],
  // key=value / "key": "value" for sensitive names
  [/\b(api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|password|passwd|secret|client[_-]?secret|private[_-]?key)["']?(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi,
    '$1$2[redacted]'],
  // sensitive query params in URLs
  [/([?&](?:api[_-]?key|access[_-]?token|token|password|secret|key)=)[^&\s"']+/gi, '$1[redacted]'],
  // url userinfo  https://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s"':]+:[^/@\s"']+@/gi, '$1[redacted]@'],
];
function redactSecrets(value) {
  if (value == null) return value;
  let s = String(value);
  for (const [re, rep] of SECRET_PATTERNS) s = s.replace(re, rep);
  return s;
}
const SENSITIVE_KEY = /(api[_-]?key|token|password|passwd|secret|credential|authorization|cookie|private[_-]?key|session[_-]?id)/i;
/** Deep-copy with sensitive keys dropped and strings redacted + capped. */
function sanitize(value, depth = 0) {
  if (depth > 6) return '[depth]';
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redactSecrets(value).slice(0, 2000);
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => sanitize(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 100)) {
      if (SENSITIVE_KEY.test(k)) continue;
      if (typeof v === 'function') continue;
      out[k] = sanitize(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/* ---------------------------------------------------------------- SSRF guard */
function isPrivateIp(ip) {
  if (!ip) return true;
  const s = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  if (s === '::1' || s === '::' || s.startsWith('fe80:') || s.startsWith('fc') || s.startsWith('fd')) return true;
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false; // not an IPv4 literal; hostname checks happen elsewhere
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
      h === 'metadata.google.internal') return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')) return isPrivateIp(h);
  return false;
}
/**
 * Validate a user/config supplied URL before fetching it.
 * opts: {allowPrivate, allowHttp} — both default false (explicit opt-in
 * for local providers / LAN webhooks on Wali's own VPS).
 * Returns URL or throws GodEyeError('SSRF_BLOCKED'|'BAD_URL').
 * NOTE: DNS is checked at call time in fetchPublic(); a hostname that
 * rebinds between check and connect is a residual risk documented in
 * docs/GOD_EYE.md — fixed-host APIs (GitHub/Telegram) don't use this.
 */
function assertPublicUrl(raw, opts = {}) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new GodEyeError('invalid URL', 'BAD_URL'); }
  if (u.protocol !== 'https:' && !(opts.allowHttp && u.protocol === 'http:')) {
    throw new GodEyeError(`blocked URL scheme ${u.protocol} (https required)`, 'SSRF_BLOCKED');
  }
  if (u.username || u.password) throw new GodEyeError('URLs with embedded credentials are blocked', 'SSRF_BLOCKED');
  if (!opts.allowPrivate && isPrivateHost(u.hostname)) {
    throw new GodEyeError(`blocked private/loopback host ${u.hostname}`, 'SSRF_BLOCKED');
  }
  return u;
}
async function assertDnsPublic(hostname, lookupImpl) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')) return; // literal already checked
  const lookup = lookupImpl || ((h) => dns.promises.lookup(h, { all: true }));
  let addrs;
  try { addrs = await lookup(hostname); } catch { throw new GodEyeError(`DNS lookup failed for ${hostname}`, 'SSRF_BLOCKED'); }
  for (const a of addrs || []) {
    if (isPrivateIp(a.address)) throw new GodEyeError(`host ${hostname} resolves to a private address`, 'SSRF_BLOCKED');
  }
}

/* ------------------------------------------------------------ exec helpers */
/** Promise execFile; resolves {code,stdout,stderr} — never throws on exit!=0. */
function defaultExecFile(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, {
      timeout: opts.timeoutMs || 3000, maxBuffer: opts.maxBuffer || 1024 * 1024,
      env: opts.env || process.env, cwd: opts.cwd, windowsHide: true,
    }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''), stderr: String(stderr || ''),
        error: err && err.code === 'ENOENT' ? 'ENOENT' : (err && err.killed ? 'TIMEOUT' : null),
      });
    });
  });
}
const cleanEnv = (extra = {}) => {
  const keep = ['PATH', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'HOME', 'USER', 'SHELL'];
  const env = {};
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  return { ...env, ...extra };
};

/* ------------------------------------------------------- /proc + os metrics */
function readProc(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }
function parseMeminfo(text) {
  const out = {};
  if (!text) return out;
  for (const line of text.split('\n')) {
    const m = line.match(/^(\w+):\s+(\d+)\s*kB/);
    if (m) out[m[1]] = Number(m[2]) * 1024;
  }
  return out;
}
function parseProcStatCpu(text) {
  if (!text) return null;
  const line = text.split('\n').find((l) => l.startsWith('cpu '));
  if (!line) return null;
  const n = line.trim().split(/\s+/).slice(1).map(Number);
  const idle = (n[3] || 0) + (n[4] || 0);
  const total = n.reduce((a, b) => a + (b || 0), 0);
  return { idle, total };
}
function cpuTimes() {
  const cpus = os.cpus() || [];
  let idle = 0, total = 0;
  for (const c of cpus) { for (const v of Object.values(c.times)) total += v; idle += c.times.idle; }
  return { idle, total, cores: cpus.length, model: cpus[0] ? cpus[0].model : null };
}
function diskFor(p) {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const s = fs.statfsSync(p);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { path: p, totalBytes: total, freeBytes: free, usedBytes: total - free, usedPct: pct(total - free, total) };
  } catch { return null; }
}
function netDev() {
  const text = readProc('/proc/net/dev');
  if (!text) return [];
  const out = [];
  for (const line of text.split('\n').slice(2)) {
    const m = line.match(/^\s*([^:]+):\s*(.*)$/);
    if (!m || m[1].trim() === 'lo') continue;
    const n = m[2].trim().split(/\s+/).map(Number);
    out.push({ iface: m[1].trim(), rxBytes: n[0] || 0, txBytes: n[8] || 0 });
  }
  return out.slice(0, 16); // names + counters only, never IP addresses
}
function processCount() {
  try { return fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).length; } catch { return null; }
}

/* ------------------------------------------------------------ docker / gpu */
function parseDockerPsJson(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const c = JSON.parse(line);
      out.push({
        id: String(c.ID || c.Id || '').slice(0, 12),
        name: String(c.Names || c.Name || '').replace(/^\//, ''),
        image: String(c.Image || ''), state: String(c.State || ''),
        status: String(c.Status || ''), ports: String(c.Ports || ''),
      });
    } catch { /* skip malformed line */ }
  }
  return out;
}
function dockerSocketContainers(socketPath, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath, path: '/containers/json?all=1', method: 'GET', timeout: timeoutMs,
    }, (res) => {
      let buf = '';
      res.on('data', (d) => { buf += d; if (buf.length > 2 * 1024 * 1024) req.destroy(); });
      res.on('end', () => {
        try {
          const arr = JSON.parse(buf);
          resolve((Array.isArray(arr) ? arr : []).map((c) => ({
            id: String(c.Id || '').slice(0, 12),
            name: String((c.Names && c.Names[0]) || '').replace(/^\//, ''),
            image: String(c.Image || ''), state: String(c.State || ''),
            status: String(c.Status || ''),
            ports: (c.Ports || []).filter((p) => p.PublicPort)
              .map((p) => `${p.PublicPort}->${p.PrivatePort}/${p.Type}`).join(', '),
            createdAt: c.Created ? new Date(c.Created * 1000).toISOString() : null,
            // labels/env deliberately NOT collected (may hold secrets)
          })));
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('docker socket timeout')));
    req.on('error', reject);
    req.end();
  });
}
function parseNvidiaSmiCsv(text) {
  return String(text || '').split('\n').filter((l) => l.trim()).map((line) => {
    const p = line.split(',').map((s) => s.trim());
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
    return {
      name: p[0] || 'GPU', utilPct: num(p[1]), memUsedMiB: num(p[2]), memTotalMiB: num(p[3]),
      memUsedPct: num(p[2]) != null && num(p[3]) ? pct(num(p[2]), num(p[3])) : null,
      tempC: num(p[4]), powerW: num(p[5]),
    };
  });
}
function parseRocmSmi(text) {
  try {
    const j = JSON.parse(text);
    return Object.entries(j).filter(([k]) => /^card\d+/i.test(k)).map(([, v]) => {
      const get = (...keys) => { for (const k of keys) if (v[k] != null) return parseFloat(v[k]); return null; };
      const used = get('VRAM Total Used Memory (B)', 'VRAM Total Used Memory');
      const total = get('VRAM Total Memory (B)', 'VRAM Total Memory');
      return {
        name: v['Card series'] || v['Card model'] || 'AMD GPU',
        utilPct: get('GPU use (%)'), tempC: get('Temperature (Sensor edge) (C)', 'Temperature (Sensor junction) (C)'),
        memUsedMiB: used != null ? round(used / 1048576, 0) : null,
        memTotalMiB: total != null ? round(total / 1048576, 0) : null,
        memUsedPct: used != null && total ? pct(used, total) : null, powerW: null,
      };
    });
  } catch { return []; }
}

/* ------------------------------------------------- self-run command policy */
/**
 * Read-only allowlist for auto-run. Anything not matching needs approval.
 * Matching is on the tokenised argv (no shell), so `ls; rm -rf /` can
 * never sneak through: shell metacharacters are rejected outright.
 */
const ALLOWLIST = [
  [/^uptime$/, 'uptime'], [/^date(\s+.*)?$/, 'date'], [/^whoami$/, 'whoami'],
  [/^hostname$/, 'hostname'], [/^id$/, 'id'], [/^pwd$/, 'pwd'],
  [/^df(\s+-[a-zA-Z]+)*(\s+\/\S*)?$/, 'df'], [/^free(\s+-[a-zA-Z]+)*$/, 'free'],
  [/^ls(\s+-[a-zA-Z]+)*(\s+[A-Za-z0-9_.\/-]+)*$/, 'ls'],
  [/^ps(\s+aux|\s+-ef|\s+-[a-zA-Z]+)?$/, 'ps'],
  [/^node\s+(-v|--version)$/, 'node version'], [/^npm\s+(-v|--version)$/, 'npm version'],
  [/^git\s+(status|log|branch|diff\s+--stat)(\s+.*)?$/, 'git read-only'],
  [/^docker\s+(ps|images|stats\s+--no-stream|version|info)(\s+.*)?$/, 'docker read-only'],
  [/^systemctl\s+(status|is-active|is-enabled|list-units)(\s+.*)?$/, 'systemctl read-only'],
  [/^journalctl\s+--no-pager(\s+-n\s+\d+)?(\s+-u\s+[A-Za-z0-9@_.\-]+)?$/, 'journalctl tail'],
  [/^nvidia-smi(\s+.*)?$/, 'nvidia-smi'], [/^echo(\s+.*)?$/, 'echo'],
  [/^du\s+-sh(\s+[A-Za-z0-9_.\/-]+)?$/, 'du'],
  [/^ss\s+-[a-zA-Z]+$/, 'ss'], [/^vmstat(\s+\d+\s+\d+)?$/, 'vmstat'],
];
const DESTRUCTIVE = [
  [/\brm\s+(?:-[a-zA-Z]*[rf])/, 'rm recursive/force'], [/\bmkfs\b/, 'mkfs'],
  [/\bdd\b[^|;&]*\bof=\/dev\//, 'dd to device'], [/\b(shutdown|poweroff|halt|reboot)\b/, 'shutdown/reboot'],
  [/\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, 'download piped to shell'],
  [/:\s*\(\s*\)\s*\{/, 'fork bomb'], [/\bdocker\s+(system\s+prune|volume\s+prune|rm|kill|stop)\b/, 'docker destructive'],
  [/\bsystemctl\s+(stop|restart|disable|mask|poweroff|reboot)\b/, 'systemctl state change'],
  [/\bchmod\s+(-R\s+)?0?777\s+\//, 'chmod 777 /'], [/\bkill\s+-9\s+-1\b/, 'kill all'],
  [/\b(userdel|groupdel|passwd)\b/, 'account change'], [/\biptables\s+-F\b/, 'flush firewall'],
  [/>\s*\/dev\/(sd|nvme|vd|hd)/, 'redirect to block device'],
];
function classifyCommand(command) {
  const raw = String(command || '');
  const stripped = raw.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""');
  const reasons = [];
  for (const [re, label] of DESTRUCTIVE) if (re.test(stripped)) reasons.push(label);
  return { destructive: reasons.length > 0, reasons };
}
/** Tokenise argv respecting single/double quotes; null on shell metachars. */
function tokenize(command) {
  const s = String(command || '').trim();
  if (!s || s.length > 2000 || /[\n\r;|&><`$\\]|\$\(|&&|\|\|/.test(s.replace(/'[^']*'/g, '').replace(/"[^"]*"/g, ''))) return null;
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out.length ? out : null;
}
function isAllowlisted(command, extra = []) {
  const s = String(command || '').trim().replace(/\s+/g, ' ');
  if (!tokenize(s)) return { allowed: false, reason: 'shell metacharacters / empty command' };
  const cls = classifyCommand(s);
  if (cls.destructive) return { allowed: false, reason: `destructive: ${cls.reasons.join(', ')}`, destructive: true };
  for (const [re, label] of ALLOWLIST) if (re.test(s)) return { allowed: true, rule: label };
  for (const rule of extra) {
    const re = rule instanceof RegExp ? rule : new RegExp(String(rule));
    if (re.test(s)) return { allowed: true, rule: 'custom allowlist' };
  }
  return { allowed: false, reason: 'not on read-only allowlist' };
}

/* ---------------------------------------------------------- GitHub scanner */
const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
function parseRepoRef(ref) {
  const s = String(ref || '').trim();
  const url = s.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:[/?#].*)?$/i);
  const plain = s.match(/^([^/\s]+)\/([^/\s]+?)(?:\.git)?$/);
  const m = url || plain;
  if (!m) return null;
  const [, owner, repo] = m;
  if (!REPO_RE.test(owner) || !REPO_NAME_RE.test(repo) || repo === '.' || repo === '..') return null;
  return { owner, repo, fullName: `${owner}/${repo}` };
}
function repoHealthScore(r) {
  // Transparent heuristic, factors returned so Wali sees WHY, not magic.
  const factors = [];
  let score = 0;
  const days = r.pushedAt ? (now() - Date.parse(r.pushedAt)) / 86400000 : 9999;
  const act = days <= 30 ? 35 : days <= 90 ? 28 : days <= 180 ? 20 : days <= 365 ? 12 : days <= 730 ? 5 : 0;
  score += act; factors.push(`activity ${Math.round(days)}d since push (+${act})`);
  const stars = Math.min(25, Math.round(Math.log10((r.stars || 0) + 1) * 8));
  score += stars; factors.push(`stars ${r.stars || 0} (+${stars})`);
  if (r.license) { score += 15; factors.push(`license ${r.license} (+15)`); } else factors.push('no license (+0)');
  const issueRatio = (r.openIssues || 0) / Math.max(1, (r.stars || 0) + (r.forks || 0));
  const iss = issueRatio < 0.05 ? 15 : issueRatio < 0.2 ? 10 : issueRatio < 0.5 ? 5 : 0;
  score += iss; factors.push(`open issues ${r.openIssues || 0} (+${iss})`);
  if (!r.archived && !r.disabled) { score += 10; factors.push('not archived (+10)'); }
  else factors.push('archived/disabled (+0)');
  return { score: Math.min(100, score), factors };
}

/* ------------------------------------------------------------- alert logic */
/** Pure: snapshot-ish metrics + thresholds -> firing alerts. Testable. */
function evaluateThresholds(m, thresholds = {}) {
  const t = { cpuPct: 90, memPct: 90, diskPct: 90, loadPerCore: 2, gpuTempC: 85, gpuMemPct: 95, ...thresholds };
  const alerts = [];
  const push = (key, level, message, value, threshold) => alerts.push({ key, level, message, value, threshold });
  if (m.cpuPct != null && m.cpuPct >= t.cpuPct) push('cpu', m.cpuPct >= 98 ? 'critical' : 'warning', `CPU ${m.cpuPct}% >= ${t.cpuPct}%`, m.cpuPct, t.cpuPct);
  if (m.memPct != null && m.memPct >= t.memPct) push('memory', m.memPct >= 97 ? 'critical' : 'warning', `RAM ${m.memPct}% >= ${t.memPct}%`, m.memPct, t.memPct);
  for (const d of m.disks || []) {
    if (d.usedPct != null && d.usedPct >= t.diskPct) {
      push(`disk:${d.path}`, d.usedPct >= 97 ? 'critical' : 'warning', `Disk ${d.path} ${d.usedPct}% >= ${t.diskPct}%`, d.usedPct, t.diskPct);
    }
  }
  if (m.loadPerCore != null && m.loadPerCore >= t.loadPerCore) {
    push('load', 'warning', `Load/core ${m.loadPerCore} >= ${t.loadPerCore}`, m.loadPerCore, t.loadPerCore);
  }
  for (const g of m.gpus || []) {
    if (g.tempC != null && g.tempC >= t.gpuTempC) push(`gpu-temp:${g.name}`, 'warning', `GPU ${g.name} ${g.tempC}C >= ${t.gpuTempC}C`, g.tempC, t.gpuTempC);
    if (g.memUsedPct != null && g.memUsedPct >= t.gpuMemPct) push(`gpu-mem:${g.name}`, 'warning', `GPU ${g.name} VRAM ${g.memUsedPct}% >= ${t.gpuMemPct}%`, g.memUsedPct, t.gpuMemPct);
  }
  for (const p of m.providers || []) {
    if (p.status === 'down') push(`provider:${p.name}`, 'warning', `Provider ${p.name} is down${p.error ? `: ${p.error}` : ''}`, p.status, 'up');
    if (p.quota && p.quota.usedPct != null && p.quota.usedPct >= 90) {
      push(`quota:${p.name}`, p.quota.usedPct >= 100 ? 'critical' : 'warning', `Provider ${p.name} quota ${p.quota.usedPct}% used`, p.quota.usedPct, 90);
    }
  }
  for (const c of m.containers || []) {
    if (/unhealthy/i.test(c.status || '')) push(`docker:${c.name}`, 'warning', `Container ${c.name} unhealthy`, c.status, 'healthy');
  }
  return alerts;
}

/* ---------------------------------------------------------------- GodEye */
class GodEye extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    this.execImpl = opts.execImpl || defaultExecFile;
    this.workspaceRoot = opts.workspaceRoot || process.cwd();
    this.thresholds = opts.thresholds || {};
    this.historySize = clamp(opts.historySize, 10, 2000, 180);
    this.history = [];
    this._prevCpu = null;
    this._timers = [];
    this._alertState = new Map(); // key -> {since, lastSentAt, level}
    this.alertCooldownMs = clamp(opts.alertCooldownMs, 0, 86400000, 15 * 60 * 1000);
    this.toolStatsMap = new Map();
    this.auditRing = [];
    this.auditRingSize = clamp(opts.auditRingSize, 10, 5000, 500);
    this.selfTasks = new Map();
    this.pendingApprovals = new Map();
    this._repoCache = new Map();
    this.repoCacheMs = clamp(opts.repoCacheMs, 0, 3600000, 5 * 60 * 1000);
    this.githubToken = opts.githubToken || process.env.GITHUB_TOKEN || null; // never returned
    this.startedAt = now();
    for (const t of opts.selfTasks || []) this.addSelfTask(t);
  }

  /* ---------------------------------------------------------- system */
  system() {
    const cpu = cpuTimes();
    let cpuPct = null;
    if (this._prevCpu && cpu.total > this._prevCpu.total) {
      const dTotal = cpu.total - this._prevCpu.total;
      const dIdle = cpu.idle - this._prevCpu.idle;
      cpuPct = round((1 - dIdle / dTotal) * 100, 1);
    } else if (cpu.total > 0) {
      cpuPct = round((1 - cpu.idle / cpu.total) * 100, 1); // since-boot average, first sample
    }
    this._prevCpu = cpu;
    const mem = parseMeminfo(readProc('/proc/meminfo'));
    const totalMem = mem.MemTotal || os.totalmem();
    const availMem = mem.MemAvailable != null ? mem.MemAvailable : os.freemem();
    const usedMem = totalMem - availMem;
    const load = os.loadavg();
    const paths = this.opts.diskPaths || ['/', this.workspaceRoot, '/data'];
    const seen = new Set(); const disks = [];
    for (const p of paths) {
      const d = diskFor(p);
      if (d && !seen.has(d.totalBytes + ':' + d.freeBytes + ':' + p)) { seen.add(d.totalBytes + ':' + d.freeBytes + ':' + p); disks.push(d); }
    }
    const proc = process.memoryUsage();
    return {
      ts: new Date().toISOString(),
      host: { hostname: os.hostname(), platform: os.platform(), arch: os.arch(), release: os.release() },
      uptimeSec: Math.round(os.uptime()),
      cpu: { model: cpu.model, cores: cpu.cores, usedPct: cpuPct,
        loadavg: load.map((v) => round(v, 2)), loadPerCore: cpu.cores ? round(load[0] / cpu.cores, 2) : null },
      memory: { totalBytes: totalMem, usedBytes: usedMem, availableBytes: availMem, usedPct: pct(usedMem, totalMem),
        swapTotalBytes: mem.SwapTotal || 0, swapUsedBytes: (mem.SwapTotal || 0) - (mem.SwapFree || 0) },
      disks,
      network: netDev(),
      processCount: processCount(),
      process: { pid: process.pid, node: process.version, uptimeSec: Math.round(process.uptime()),
        rssBytes: proc.rss, heapUsedBytes: proc.heapUsed, heapTotalBytes: proc.heapTotal },
    };
  }

  /* ---------------------------------------------------------- docker */
  async dockerStatus() {
    const timeoutMs = clamp(this.opts.dockerTimeoutMs, 200, 15000, 2500);
    const socket = this.opts.dockerSocket || process.env.DOCKER_SOCKET || '/var/run/docker.sock';
    if (this.opts.dockerSocketImpl) { // test seam
      try { const c = await this.opts.dockerSocketImpl(); return this._dockerShape(c, 'socket'); }
      catch (e) { return { available: false, reason: redactSecrets(e.message), containers: [] }; }
    }
    if (socket && fs.existsSync(socket)) {
      try { return this._dockerShape(await dockerSocketContainers(socket, timeoutMs), 'socket'); }
      catch (e) { /* fall through to CLI */ this._dockerSocketError = redactSecrets(e.message); }
    }
    const r = await this.execImpl('docker', ['ps', '-a', '--format', '{{json .}}'], { timeoutMs, env: cleanEnv() });
    if (r.error === 'ENOENT') return { available: false, reason: 'docker CLI not installed and no socket', containers: [] };
    if (r.code !== 0) {
      return { available: false, reason: redactSecrets((r.stderr || 'docker ps failed').trim().slice(0, 300)), containers: [] };
    }
    return this._dockerShape(parseDockerPsJson(r.stdout), 'cli');
  }
  _dockerShape(containers, via) {
    const list = (containers || []).map((c) => sanitize(c));
    return {
      available: true, via, total: list.length,
      running: list.filter((c) => /^up|running/i.test(c.status || c.state || '')).length,
      unhealthy: list.filter((c) => /unhealthy/i.test(c.status || '')).length,
      containers: list,
    };
  }

  /* ------------------------------------------------------------- gpu */
  async gpuStatus() {
    const timeoutMs = clamp(this.opts.gpuTimeoutMs, 200, 15000, 3000);
    const nv = await this.execImpl('nvidia-smi', [
      '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
      '--format=csv,noheader,nounits',
    ], { timeoutMs, env: cleanEnv() });
    if (nv.code === 0 && nv.stdout.trim()) {
      return { available: true, vendor: 'nvidia', gpus: parseNvidiaSmiCsv(nv.stdout) };
    }
    const rocm = await this.execImpl('rocm-smi', ['--showuse', '--showmeminfo', 'vram', '--showtemp', '--json'],
      { timeoutMs, env: cleanEnv() });
    if (rocm.code === 0 && rocm.stdout.trim()) {
      const gpus = parseRocmSmi(rocm.stdout);
      if (gpus.length) return { available: true, vendor: 'amd', gpus };
    }
    return { available: false, reason: 'no nvidia-smi / rocm-smi (no GPU on this host, or drivers absent)', gpus: [] };
  }

  /* ------------------------------------------- terminal / fleet hooks */
  _hookStatus(hook, methods) {
    if (!hook) return { available: false, reason: 'not wired' };
    try {
      const raw = typeof hook === 'function' ? hook()
        : (() => { for (const m of methods) if (typeof hook[m] === 'function') return hook[m](); return null; })();
      if (raw == null) return { available: false, reason: 'hook returned nothing' };
      return { available: true, ...sanitize(raw) };
    } catch (e) { return { available: false, reason: redactSecrets(e.message) }; }
  }
  terminalStatus() {
    return this._hookStatus(this.opts.terminal || this.opts.terminalManager, ['stats', 'status', 'listSessions']);
  }
  fleetStatus() {
    return this._hookStatus(this.opts.browserFleet || this.opts.fleet, ['status', 'metrics', 'stats']);
  }

  /* ---------------------------------------------- tool stats + audit */
  recordToolCall(name, info = {}) {
    const key = String(name || 'unknown').slice(0, 120);
    const s = this.toolStatsMap.get(key) || { name: key, calls: 0, errors: 0, totalMs: 0, lastAt: null, lastError: null };
    s.calls += 1;
    if (info.ok === false || info.error) { s.errors += 1; s.lastError = redactSecrets(String(info.error || 'error')).slice(0, 300); }
    if (Number.isFinite(info.ms)) s.totalMs += info.ms;
    s.lastAt = new Date().toISOString();
    this.toolStatsMap.set(key, s);
    return s;
  }
  recordAudit(entry) {
    const e = sanitize({ ts: new Date().toISOString(), ...(entry || {}) });
    this.auditRing.push(e);
    if (this.auditRing.length > this.auditRingSize) this.auditRing.splice(0, this.auditRing.length - this.auditRingSize);
    return e;
  }
  toolStats() {
    let external = [];
    try {
      const p = this.opts.toolStatsProvider;
      const raw = typeof p === 'function' ? p() : p;
      if (Array.isArray(raw)) external = raw;
      else if (raw && typeof raw === 'object') external = Object.entries(raw).map(([name, v]) => ({ name, ...(v || {}) }));
    } catch { /* external stats are best-effort */ }
    const merged = new Map();
    for (const s of [...external.map((x) => sanitize(x)), ...this.toolStatsMap.values()]) {
      if (!s || !s.name) continue;
      const prev = merged.get(s.name) || { name: s.name, calls: 0, errors: 0, totalMs: 0 };
      merged.set(s.name, { ...prev, ...s,
        calls: (prev.calls || 0) + (s.calls || 0), errors: (prev.errors || 0) + (s.errors || 0),
        totalMs: (prev.totalMs || 0) + (s.totalMs || 0) });
    }
    const tools = [...merged.values()].map((s) => ({
      ...s, errorPct: s.calls ? pct(s.errors, s.calls) : null,
      avgMs: s.calls && s.totalMs ? Math.round(s.totalMs / s.calls) : null,
    })).sort((a, b) => b.calls - a.calls);
    return { totalCalls: tools.reduce((a, s) => a + (s.calls || 0), 0),
      totalErrors: tools.reduce((a, s) => a + (s.errors || 0), 0), tools: tools.slice(0, 200) };
  }
  auditTail(n = 50) {
    const limit = clamp(n, 1, 500, 50);
    let fileEntries = [];
    const file = this.opts.auditLogPath;
    if (file) {
      try {
        const stat = fs.statSync(file);
        const readBytes = Math.min(stat.size, 256 * 1024);
        const fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(readBytes);
        fs.readSync(fd, buf, 0, readBytes, stat.size - readBytes);
        fs.closeSync(fd);
        fileEntries = buf.toString('utf8').split('\n').filter(Boolean).slice(-limit).map((line) => {
          try { return sanitize(JSON.parse(line)); } catch { return { raw: redactSecrets(line).slice(0, 500) }; }
        });
      } catch { fileEntries = []; }
    }
    const ring = this.auditRing.slice(-limit);
    return { entries: [...fileEntries, ...ring].slice(-limit), source: file ? 'file+ring' : 'ring' };
  }

  /* ------------------------------------------------------- providers */
  async providerHealth() {
    const providers = this.opts.providers || [];
    const out = await Promise.all(providers.slice(0, 50).map(async (p) => {
      const base = { name: String(p.name || 'provider').slice(0, 80), status: 'unknown', latencyMs: null, quota: null };
      try {
        if (typeof p.getQuota === 'function' || p.quota) {
          const q = typeof p.getQuota === 'function' ? await p.getQuota() : p.quota;
          if (q) {
            const used = q.used != null ? q.used : (q.limit != null && q.remaining != null ? q.limit - q.remaining : null);
            base.quota = sanitize({ limit: q.limit ?? null, used, remaining: q.remaining ?? null,
              usedPct: used != null && q.limit ? pct(used, q.limit) : (q.usedPct ?? null),
              resetAt: q.resetAt || null, unit: q.unit || null });
          }
        }
        const t0 = now();
        if (typeof p.check === 'function') {
          const r = await p.check();
          base.status = r === true || (r && r.ok) ? 'up' : 'down';
          if (r && r.error) base.error = redactSecrets(String(r.error)).slice(0, 200);
          if (r && r.detail) base.detail = redactSecrets(String(r.detail)).slice(0, 200);
        } else if (p.url) {
          const u = assertPublicUrl(p.url, { allowPrivate: !!p.allowPrivate, allowHttp: !!p.allowPrivate });
          if (!p.allowPrivate) await assertDnsPublic(u.hostname, this.opts.dnsLookupImpl);
          if (!this.fetchImpl) throw new Error('no fetch available');
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), clamp(p.timeoutMs, 200, 30000, 5000));
          try {
            const res = await this.fetchImpl(u.toString(), { method: p.method || 'GET', signal: ctl.signal,
              headers: { 'user-agent': 'W-Agent-GodEye/5.2' }, redirect: 'manual' });
            base.httpStatus = res.status;
            base.status = res.status < 500 ? 'up' : 'down'; // 401/429 = reachable, key/quota issue surfaces via quota
            if (res.status === 429) base.status = 'degraded';
            if (res.body && res.body.cancel) res.body.cancel().catch(() => {});
          } finally { clearTimeout(timer); }
        } else if (base.quota) {
          base.status = base.quota.usedPct != null && base.quota.usedPct >= 100 ? 'degraded' : 'up';
        }
        base.latencyMs = now() - t0;
      } catch (e) {
        base.status = e.code === 'SSRF_BLOCKED' || e.code === 'BAD_URL' ? 'blocked' : 'down';
        base.error = redactSecrets(e.message).slice(0, 200);
      }
      return base;
    }));
    return { providers: out, up: out.filter((p) => p.status === 'up').length, total: out.length };
  }

  /* ---------------------------------------------------- GitHub scanner */
  async _github(pathname) {
    if (!this.fetchImpl) throw new GodEyeError('no fetch available (Node >=18 required)', 'NO_FETCH');
    const headers = { accept: 'application/vnd.github+json', 'user-agent': 'W-Agent-GodEye/5.2',
      'x-github-api-version': '2022-11-28' };
    if (this.githubToken) headers.authorization = `Bearer ${this.githubToken}`;
    const res = await this.fetchImpl(`https://api.github.com${pathname}`, { headers, redirect: 'manual' });
    const h = (k) => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : null);
    const rate = { limit: h('x-ratelimit-limit') ? Number(h('x-ratelimit-limit')) : null,
      remaining: h('x-ratelimit-remaining') ? Number(h('x-ratelimit-remaining')) : null,
      resetAt: h('x-ratelimit-reset') ? new Date(Number(h('x-ratelimit-reset')) * 1000).toISOString() : null,
      authenticated: !!this.githubToken };
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body, rate };
  }
  _repoShape(r, rate) {
    const shape = {
      ok: true, fullName: r.full_name, url: r.html_url, description: r.description ? redactSecrets(r.description).slice(0, 500) : null,
      stars: r.stargazers_count, forks: r.forks_count, watchers: r.subscribers_count ?? r.watchers_count,
      openIssues: r.open_issues_count, language: r.language || null,
      license: r.license ? (r.license.spdx_id || r.license.name) : null,
      topics: (r.topics || []).slice(0, 20), defaultBranch: r.default_branch,
      sizeKB: r.size, archived: !!r.archived, disabled: !!r.disabled, fork: !!r.fork,
      createdAt: r.created_at, updatedAt: r.updated_at, pushedAt: r.pushed_at,
      owner: r.owner ? r.owner.login : null, rateLimit: rate,
    };
    shape.health = repoHealthScore(shape);
    return shape;
  }
  async scanRepo(ref, opts = {}) {
    const parsed = parseRepoRef(ref);
    if (!parsed) return { ok: false, error: 'invalid repo reference (expected owner/repo or github.com URL)', code: 'BAD_REPO_REF' };
    const cacheKey = parsed.fullName.toLowerCase();
    const cached = this._repoCache.get(cacheKey);
    if (!opts.fresh && cached && now() - cached.at < this.repoCacheMs) return { ...cached.value, cached: true };
    let result;
    try {
      const { status, body, rate } = await this._github(`/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`);
      if (status === 404) result = { ok: false, fullName: parsed.fullName, error: 'repo not found (or private without token)', code: 'NOT_FOUND', rateLimit: rate };
      else if (status === 403 || status === 429) {
        result = { ok: false, fullName: parsed.fullName, rateLimited: true, code: 'RATE_LIMITED',
          error: `GitHub rate limit hit (${rate.authenticated ? 'authenticated' : 'unauthenticated — set GITHUB_TOKEN for 5000/hr vs 60/hr'}); resets ${rate.resetAt || 'unknown'}`,
          rateLimit: rate };
      } else if (status !== 200 || !body) {
        result = { ok: false, fullName: parsed.fullName, error: `GitHub API HTTP ${status}`, code: 'GITHUB_ERROR', rateLimit: rate };
      } else result = this._repoShape(body, rate);
    } catch (e) {
      result = { ok: false, fullName: parsed.fullName, error: redactSecrets(e.message), code: e.code || 'FETCH_FAILED' };
    }
    if (result.ok) this._repoCache.set(cacheKey, { at: now(), value: result });
    return result;
  }
  async scanRepos(refs, opts = {}) {
    const list = (Array.isArray(refs) ? refs : []).slice(0, 20);
    const out = [];
    for (let i = 0; i < list.length; i += 3) { // gentle concurrency vs rate limit
      out.push(...await Promise.all(list.slice(i, i + 3).map((r) => this.scanRepo(r, opts))));
    }
    return { repos: out, scanned: out.length, ok: out.filter((r) => r.ok).length };
  }
  async searchRepos(query, opts = {}) {
    const q = String(query || '').trim().slice(0, 200);
    if (!q) return { ok: false, error: 'empty query', code: 'BAD_QUERY' };
    const perPage = clamp(opts.perPage, 1, 30, 10);
    const sort = ['stars', 'forks', 'updated'].includes(opts.sort) ? opts.sort : 'stars';
    try {
      const { status, body, rate } = await this._github(
        `/search/repositories?q=${encodeURIComponent(q)}&sort=${sort}&order=desc&per_page=${perPage}`);
      if (status === 403 || status === 429) return { ok: false, rateLimited: true, code: 'RATE_LIMITED', rateLimit: rate,
        error: `GitHub search rate limit hit; resets ${rate.resetAt || 'unknown'}` };
      if (status !== 200 || !body) return { ok: false, error: `GitHub API HTTP ${status}`, code: 'GITHUB_ERROR', rateLimit: rate };
      return { ok: true, total: body.total_count, rateLimit: rate,
        repos: (body.items || []).map((r) => this._repoShape(r, rate)) };
    } catch (e) { return { ok: false, error: redactSecrets(e.message), code: 'FETCH_FAILED' }; }
  }

  /* ---------------------------------------------- self-running tasks */
  addSelfTask(task = {}) {
    const command = String(task.command || '').trim();
    if (!command) throw new GodEyeError('self task needs a command', 'BAD_TASK');
    const t = {
      id: String(task.id || id()), name: String(task.name || command).slice(0, 120),
      command, intervalMs: clamp(task.intervalMs, 5000, 30 * 86400000, 3600000),
      enabled: task.enabled !== false, cwd: task.cwd || null,
      timeoutMs: clamp(task.timeoutMs, 500, 300000, 30000),
      lastRunAt: null, nextRunAt: now() + clamp(task.intervalMs, 5000, 30 * 86400000, 3600000),
      lastResult: null, runs: 0, failures: 0,
      allowlist: isAllowlisted(command, this.opts.extraAllowlist || []),
    };
    this.selfTasks.set(t.id, t);
    return this._taskShape(t);
  }
  _taskShape(t) {
    return { id: t.id, name: t.name, command: redactSecrets(t.command), intervalMs: t.intervalMs,
      enabled: t.enabled, autoRun: t.allowlist.allowed, allowlistReason: t.allowlist.rule || t.allowlist.reason,
      destructive: !!t.allowlist.destructive, lastRunAt: t.lastRunAt, nextRunAt: t.nextRunAt,
      runs: t.runs, failures: t.failures, lastResult: t.lastResult };
  }
  listSelfTasks() { return { tasks: [...this.selfTasks.values()].map((t) => this._taskShape(t)),
    pendingApprovals: [...this.pendingApprovals.values()].map((a) => ({ id: a.id, taskId: a.taskId,
      command: redactSecrets(a.command), reason: a.reason, createdAt: a.createdAt, expiresAt: a.expiresAt })) }; }
  removeSelfTask(taskId) { return this.selfTasks.delete(String(taskId)); }
  setSelfTaskEnabled(taskId, enabled) {
    const t = this.selfTasks.get(String(taskId));
    if (!t) return null;
    t.enabled = !!enabled;
    if (t.enabled) t.nextRunAt = now() + t.intervalMs;
    return this._taskShape(t);
  }
  /**
   * Run a task now. Allowlisted -> runs. Otherwise held for approval
   * UNLESS opts.approvedByUi is true — integration must only pass that
   * from an authenticated user action, never from agent tool args
   * (dispatchTool deliberately cannot set it).
   */
  async runSelfTask(taskId, opts = {}) {
    const t = this.selfTasks.get(String(taskId));
    if (!t) return { ok: false, error: 'unknown task', code: 'NOT_FOUND' };
    if (!t.allowlist.allowed && !opts.approvedByUi) {
      if (typeof this.opts.approve === 'function') {
        let approved = false;
        try { approved = await this.opts.approve({ taskId: t.id, command: t.command, reason: t.allowlist.reason }); }
        catch { approved = false; }
        if (!approved) return this._holdForApproval(t);
      } else return this._holdForApproval(t);
    }
    return this._execSelfTask(t, opts.approvedByUi ? 'ui-approved' : 'allowlist');
  }
  _holdForApproval(t) {
    const a = { id: id(), taskId: t.id, command: t.command, reason: t.allowlist.reason,
      createdAt: new Date().toISOString(), expiresAt: now() + 10 * 60 * 1000 };
    this.pendingApprovals.set(a.id, a);
    this.emit('approval', { approvalId: a.id, taskId: t.id, command: redactSecrets(t.command), reason: a.reason });
    this.recordAudit({ type: 'god-eye:self-run-held', taskId: t.id, command: t.command, reason: a.reason });
    return { ok: false, blocked: true, needsApproval: true, approvalId: a.id,
      reason: a.reason, error: `held for approval: ${a.reason}` };
  }
  /** UI-only: resolve a held run. Approved runs execute immediately. */
  async approveSelfRun(approvalId) {
    const a = this.pendingApprovals.get(String(approvalId));
    if (!a) return { ok: false, error: 'unknown approval', code: 'NOT_FOUND' };
    this.pendingApprovals.delete(a.id);
    if (now() > a.expiresAt) return { ok: false, error: 'approval expired', code: 'EXPIRED' };
    const t = this.selfTasks.get(a.taskId);
    if (!t) return { ok: false, error: 'task removed', code: 'NOT_FOUND' };
    return this._execSelfTask(t, 'ui-approved');
  }
  denySelfRun(approvalId) {
    const existed = this.pendingApprovals.delete(String(approvalId));
    return { ok: existed, denied: existed };
  }
  async _execSelfTask(t, via) {
    const argv = tokenize(t.command);
    if (!argv) { // approved but still no shell: metachars never execute
      const r = { ok: false, error: 'command contains shell metacharacters; God Eye runs argv only (no shell) — split it into a script file task instead', code: 'SHELL_METACHARS' };
      t.lastResult = r; t.lastRunAt = new Date().toISOString(); t.failures += 1;
      return r;
    }
    const cwd = t.cwd ? path.resolve(this.workspaceRoot, t.cwd) : this.workspaceRoot;
    if (!cwd.startsWith(path.resolve(this.workspaceRoot))) {
      return { ok: false, error: 'cwd outside workspace root', code: 'CWD_JAIL' };
    }
    const started = now();
    const result = await new Promise((resolve) => {
      let out = '', err = '', done = false;
      const cap = 64 * 1024;
      let child;
      try {
        child = spawn(argv[0], argv.slice(1), { cwd, env: cleanEnv(), shell: false, windowsHide: true });
      } catch (e) { return resolve({ code: 1, stdout: '', stderr: e.message }); }
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, t.timeoutMs);
      child.stdout.on('data', (d) => { if (out.length < cap) out += d.toString().slice(0, cap - out.length); });
      child.stderr.on('data', (d) => { if (err.length < cap) err += d.toString().slice(0, cap - err.length); });
      child.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); resolve({ code: 1, stdout: out, stderr: err || e.message }); } });
      child.on('close', (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code: code ?? 1, stdout: out, stderr: err }); } });
    });
    t.runs += 1;
    t.lastRunAt = new Date().toISOString();
    t.nextRunAt = now() + t.intervalMs;
    const shaped = { ok: result.code === 0, exitCode: result.code, via,
      durationMs: now() - started,
      output: redactSecrets(result.stdout).slice(0, 8000),
      stderr: redactSecrets(result.stderr).slice(0, 2000) };
    if (!shaped.ok) t.failures += 1;
    t.lastResult = shaped;
    this.recordAudit({ type: 'god-eye:self-run', taskId: t.id, command: t.command, via, exitCode: result.code });
    this.emit('self-run', { taskId: t.id, ...shaped });
    return shaped;
  }
  /** Scheduler tick: auto-run due ALLOWLISTED tasks only. */
  async runDueSelfTasks() {
    const results = [];
    for (const t of this.selfTasks.values()) {
      if (!t.enabled || now() < t.nextRunAt) continue;
      t.nextRunAt = now() + t.intervalMs; // advance first: no pile-up on slow tasks
      if (!t.allowlist.allowed) {
        results.push({ taskId: t.id, ...(await this._holdForApproval(t)) });
        continue;
      }
      results.push({ taskId: t.id, ...(await this._execSelfTask(t, 'schedule')) });
    }
    return results;
  }

  /* ------------------------------------------------- health + alerts */
  async health(opts = {}) {
    const sys = this.system();
    const [docker, gpu, providers] = await Promise.all([
      opts.docker === false ? { available: false, containers: [] } : this.dockerStatus(),
      opts.gpu === false ? { available: false, gpus: [] } : this.gpuStatus(),
      opts.providers === false ? { providers: [] } : this.providerHealth(),
    ]);
    const alerts = evaluateThresholds({
      cpuPct: sys.cpu.usedPct, memPct: sys.memory.usedPct, disks: sys.disks,
      loadPerCore: sys.cpu.loadPerCore, gpus: gpu.gpus,
      providers: providers.providers, containers: docker.containers,
    }, this.thresholds);
    const level = alerts.some((a) => a.level === 'critical') ? 'critical' : alerts.length ? 'warning' : 'ok';
    return { ok: level === 'ok', level, ts: sys.ts, alerts,
      summary: { cpuPct: sys.cpu.usedPct, memPct: sys.memory.usedPct,
        diskMaxPct: sys.disks.reduce((m, d) => Math.max(m, d.usedPct || 0), 0) || null,
        loadPerCore: sys.cpu.loadPerCore, dockerAvailable: docker.available,
        gpuAvailable: gpu.available, providersUp: `${providers.up ?? 0}/${providers.total ?? 0}` } };
  }
  /** Evaluate + notify (webhook/telegram) with per-key cooldown + recovery. */
  async checkAlerts(opts = {}) {
    const h = opts.health || await this.health(opts);
    const firing = new Map(h.alerts.map((a) => [a.key, a]));
    const sent = [];
    for (const [key, alert] of firing) {
      const prev = this._alertState.get(key);
      const due = !prev || now() - prev.lastSentAt >= this.alertCooldownMs || prev.level !== alert.level;
      this._alertState.set(key, { since: prev ? prev.since : now(), lastSentAt: due ? now() : prev.lastSentAt, level: alert.level });
      if (due) { await this._notify({ type: 'alert', ...alert }); sent.push(alert); }
    }
    for (const key of [...this._alertState.keys()]) {
      if (!firing.has(key)) {
        this._alertState.delete(key);
        await this._notify({ type: 'recovered', key, level: 'ok', message: `Recovered: ${key}` });
        sent.push({ key, recovered: true });
      }
    }
    return { ...h, notified: sent };
  }
  async _notify(event) {
    const payload = sanitize({ source: 'w-agent-god-eye', ts: new Date().toISOString(), ...event });
    this.emit('alert', payload);
    this.recordAudit({ type: 'god-eye:alert', ...payload });
    const jobs = [];
    const webhook = this.opts.alertWebhook || process.env.GOD_EYE_ALERT_WEBHOOK;
    if (webhook && this.fetchImpl) {
      jobs.push((async () => {
        const u = assertPublicUrl(webhook, { allowPrivate: !!this.opts.allowPrivateWebhook,
          allowHttp: !!this.opts.allowPrivateWebhook });
        if (!this.opts.allowPrivateWebhook) await assertDnsPublic(u.hostname, this.opts.dnsLookupImpl);
        const res = await this.fetchImpl(u.toString(), { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), redirect: 'manual' });
        if (res.body && res.body.cancel) res.body.cancel().catch(() => {});
        return res.status;
      })().catch((e) => { this.emit('alert-error', { channel: 'webhook', error: redactSecrets(e.message) }); }));
    }
    const tg = this.opts.telegram || {};
    const tgToken = tg.botToken || process.env.TELEGRAM_BOT_TOKEN;
    const tgChat = tg.chatId || process.env.TELEGRAM_CHAT_ID;
    if (tgToken && tgChat && this.fetchImpl) {
      jobs.push(this.fetchImpl(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: tgChat,
          text: `👁 God Eye ${payload.type}: ${payload.message || payload.key}`.slice(0, 1000) }),
        redirect: 'manual',
      }).then((res) => { if (res.body && res.body.cancel) res.body.cancel().catch(() => {}); })
        .catch((e) => this.emit('alert-error', { channel: 'telegram', error: 'send failed' })));
    }
    if (typeof this.opts.onAlert === 'function') {
      try { await this.opts.onAlert(payload); } catch { /* hook errors never break alerting */ }
    }
    await Promise.all(jobs);
    return payload;
  }

  /* ------------------------------------------- history / dashboard */
  sample() {
    const sys = this.system();
    const point = { ts: Date.now(), cpuPct: sys.cpu.usedPct, memPct: sys.memory.usedPct,
      diskMaxPct: sys.disks.reduce((m, d) => Math.max(m, d.usedPct || 0), 0) || null,
      loadPerCore: sys.cpu.loadPerCore, rssBytes: sys.process.rssBytes };
    this.history.push(point);
    if (this.history.length > this.historySize) this.history.splice(0, this.history.length - this.historySize);
    return point;
  }
  getHistory() { return { points: this.history.slice(), size: this.history.length }; }
  async snapshot(opts = {}) {
    const sys = this.system();
    const [docker, gpu, providers] = await Promise.all([
      opts.docker === false ? { available: false, containers: [] } : this.dockerStatus(),
      opts.gpu === false ? { available: false, gpus: [] } : this.gpuStatus(),
      opts.providers === false ? { providers: [], up: 0, total: 0 } : this.providerHealth(),
    ]);
    // Alerts computed from the parts already fetched (no double
    // docker/gpu/provider calls).
    const alerts = evaluateThresholds({ cpuPct: sys.cpu.usedPct, memPct: sys.memory.usedPct,
      disks: sys.disks, loadPerCore: sys.cpu.loadPerCore, gpus: gpu.gpus,
      providers: providers.providers, containers: docker.containers }, this.thresholds);
    return sanitize({
      ts: sys.ts, version: '5.2', system: sys, docker, gpu,
      terminal: this.terminalStatus(), fleet: this.fleetStatus(),
      tools: this.toolStats(), audit: this.auditTail(opts.auditN || 20),
      providers, selfTasks: this.listSelfTasks(),
      health: { ok: alerts.length === 0,
        level: alerts.some((a) => a.level === 'critical') ? 'critical' : alerts.length ? 'warning' : 'ok', alerts },
      history: this.history.slice(-60),
    });
  }
  dashboardData(opts) { return this.snapshot(opts); }

  /* ------------------------------------------------------ lifecycle */
  start(opts = {}) {
    this.stop();
    const sampleMs = clamp(opts.sampleMs || this.opts.sampleMs, 1000, 3600000, 15000);
    const alertMs = clamp(opts.alertMs || this.opts.alertMs, 5000, 3600000, 60000);
    this.sample();
    const t1 = setInterval(() => { try { this.sample(); } catch {} }, sampleMs);
    const t2 = setInterval(() => { this.checkAlerts().catch(() => {}); }, alertMs);
    const t3 = setInterval(() => { this.runDueSelfTasks().catch(() => {}); }, 5000);
    for (const t of [t1, t2, t3]) if (t.unref) t.unref();
    this._timers = [t1, t2, t3];
    return this;
  }
  stop() { for (const t of this._timers) clearInterval(t); this._timers = []; }

  /* ---------------------------------------------------------- HTTP */
  /**
   * Express-compatible (and plain http) handler. MOUNT BEHIND AUTH:
   * dashboard data is operational detail. Optional GOD_EYE_TOKEN /
   * opts.httpToken adds an x-god-eye-token check on top.
   * Routes (prefix opts.httpPrefix || '/api/god-eye'):
   *   GET  /            snapshot        GET /system /health /history
   *   GET  /docker /gpu /providers /tools /audit?n= /self-tasks
   *   POST /scan-repo {repo}           POST /search-repos {query}
   *   POST /self-tasks {name,command,intervalMs}
   *   POST /self-tasks/:id/run         (UI action: counts as approval
   *                                     ONLY because mount is authed)
   *   POST /approvals/:id/approve|deny
   */
  httpHandler() {
    const prefix = this.opts.httpPrefix || '/api/god-eye';
    const token = this.opts.httpToken || process.env.GOD_EYE_TOKEN || null;
    const send = (res, status, body) => {
      if (typeof res.status === 'function' && typeof res.json === 'function') return res.status(status).json(body);
      res.writeHead(status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(body));
    };
    return async (req, res, next) => {
      const url = new URL(req.url || '/', 'http://localhost');
      if (!url.pathname.startsWith(prefix)) return next ? next() : send(res, 404, { error: 'not found' });
      if (token) {
        const given = String(req.headers['x-god-eye-token'] || '');
        const a = Buffer.from(given), b = Buffer.from(token);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return send(res, 401, { error: 'unauthorized' });
      }
      const route = url.pathname.slice(prefix.length) || '/';
      const readBody = () => new Promise((resolve) => {
        if (req.body && typeof req.body === 'object') return resolve(req.body);
        let buf = '';
        req.on('data', (d) => { buf += d; if (buf.length > 65536) req.destroy(); });
        req.on('end', () => { try { resolve(JSON.parse(buf || '{}')); } catch { resolve({}); } });
        req.on('error', () => resolve({}));
      });
      try {
        if (req.method === 'GET') {
          if (route === '/' || route === '/snapshot') return send(res, 200, await this.snapshot());
          if (route === '/system') return send(res, 200, this.system());
          if (route === '/health') return send(res, 200, await this.health());
          if (route === '/history') return send(res, 200, this.getHistory());
          if (route === '/docker') return send(res, 200, await this.dockerStatus());
          if (route === '/gpu') return send(res, 200, await this.gpuStatus());
          if (route === '/providers') return send(res, 200, await this.providerHealth());
          if (route === '/tools') return send(res, 200, this.toolStats());
          if (route === '/audit') return send(res, 200, this.auditTail(Number(url.searchParams.get('n')) || 50));
          if (route === '/self-tasks') return send(res, 200, this.listSelfTasks());
        }
        if (req.method === 'POST') {
          const body = await readBody();
          if (route === '/scan-repo') return send(res, 200, await this.scanRepo(body.repo, { fresh: !!body.fresh }));
          if (route === '/search-repos') return send(res, 200, await this.searchRepos(body.query, body));
          if (route === '/self-tasks') return send(res, 201, this.addSelfTask(body));
          let m = route.match(/^\/self-tasks\/([^/]+)\/run$/);
          if (m) return send(res, 200, await this.runSelfTask(decodeURIComponent(m[1]), { approvedByUi: true }));
          m = route.match(/^\/approvals\/([^/]+)\/(approve|deny)$/);
          if (m) return send(res, 200, m[2] === 'approve'
            ? await this.approveSelfRun(decodeURIComponent(m[1])) : this.denySelfRun(decodeURIComponent(m[1])));
        }
        return send(res, 404, { error: 'unknown god-eye route' });
      } catch (e) {
        return send(res, e.code === 'BAD_TASK' ? 400 : 500, { error: redactSecrets(e.message), code: e.code || 'ERROR' });
      }
    };
  }
}
function createGodEye(opts) { return new GodEye(opts); }

/* ------------------------------------------------------------ tool defs */
const S = { type: 'string' }, N = { type: 'number' }, B = { type: 'boolean' };
const TOOL_DEFS = [
  { name: 'god_eye_snapshot', desc: 'God Eye: full observability snapshot — VPS CPU/RAM/disk/load/uptime, Docker containers, GPU, terminal + browser-fleet status, tool stats, provider health/quota, self-run tasks, active alerts, metric history', params: { type: 'object', properties: {}, required: [] } },
  { name: 'god_eye_system', desc: 'God Eye: system metrics only (CPU %, cores, load, RAM, disks, network counters, uptime, process memory)', params: { type: 'object', properties: {}, required: [] } },
  { name: 'god_eye_health', desc: 'God Eye: threshold health check — ok/warning/critical plus firing alerts (CPU/RAM/disk/load/GPU/provider/container)', params: { type: 'object', properties: {}, required: [] } },
  { name: 'god_eye_docker', desc: 'God Eye: Docker containers via socket/CLI (name, image, state, status, ports); graceful available:false when Docker is absent', params: { type: 'object', properties: {}, required: [] } },
  { name: 'god_eye_gpu', desc: 'God Eye: GPU status via nvidia-smi/rocm-smi (util, VRAM, temp, power); graceful available:false when no GPU', params: { type: 'object', properties: {}, required: [] } },
  { name: 'god_eye_providers', desc: 'God Eye: AI provider health + quota (up/down/degraded, latency, quota used %)', params: { type: 'object', properties: {}, required: [] } },
  { name: 'god_eye_tools', desc: 'God Eye: tool-call statistics (calls, errors, avg ms per tool) and recent audit tail', params: { type: 'object', properties: { audit_n: N }, required: [] } },
  { name: 'god_eye_scan_repo', desc: 'God Eye: scan a GitHub repo (owner/repo or github.com URL) — stars, forks, license, language, open issues, last push, health score with factors, honest rate-limit state', params: { type: 'object', properties: { repo: S, fresh: B }, required: ['repo'] } },
  { name: 'god_eye_search_repos', desc: 'God Eye: search GitHub repositories by query (sort stars/forks/updated), same repo shape as scan', params: { type: 'object', properties: { query: S, sort: S, per_page: N }, required: ['query'] } },
  { name: 'god_eye_self_tasks', desc: 'God Eye: list self-running terminal tasks, whether each auto-runs (read-only allowlist) or needs approval, last result, pending approvals', params: { type: 'object', properties: {}, required: [] } },
  { name: 'god_eye_self_task_add', desc: 'God Eye: schedule a self-running terminal task. Read-only allowlisted commands (uptime, df, free, docker ps, git status, ...) auto-run; anything else is held for Wali approval and never auto-runs', params: { type: 'object', properties: { name: S, command: S, interval_ms: N }, required: ['command'] } },
  { name: 'god_eye_self_task_run', desc: 'God Eye: run a self task now. Allowlisted commands execute; others are held for Wali approval (agent cannot self-approve)', params: { type: 'object', properties: { task_id: S }, required: ['task_id'] } },
  { name: 'god_eye_history', desc: 'God Eye: metric history points (CPU/RAM/disk/load over time) for sparklines/trends', params: { type: 'object', properties: {}, required: [] } },
];
async function dispatchTool(eye, name, args = {}) {
  const a = args || {};
  switch (name) {
    case 'god_eye_snapshot': return eye.snapshot();
    case 'god_eye_system': return eye.system();
    case 'god_eye_health': return eye.health();
    case 'god_eye_docker': return eye.dockerStatus();
    case 'god_eye_gpu': return eye.gpuStatus();
    case 'god_eye_providers': return eye.providerHealth();
    case 'god_eye_tools': return { ...eye.toolStats(), audit: eye.auditTail(a.audit_n || 20) };
    case 'god_eye_scan_repo': return eye.scanRepo(a.repo, { fresh: !!a.fresh });
    case 'god_eye_search_repos': return eye.searchRepos(a.query, { sort: a.sort, perPage: a.per_page });
    case 'god_eye_self_tasks': return eye.listSelfTasks();
    case 'god_eye_self_task_add': return eye.addSelfTask({ name: a.name, command: a.command, intervalMs: a.interval_ms });
    // NOTE: approvedByUi is intentionally NOT read from args — agent cannot self-approve.
    case 'god_eye_self_task_run': return eye.runSelfTask(a.task_id);
    case 'god_eye_history': return eye.getHistory();
    default: throw new GodEyeError(`Unknown god-eye tool: ${name}`, 'UNKNOWN_TOOL');
  }
}

/* --------------------------------------------------------- client snippet */
/**
 * Vanilla dashboard: live cards + SVG sparklines, no deps, theme-aware
 * via inherited CSS vars with dark fallbacks. Usage in public/:
 *   <div id="god-eye"></div><script>...snippet...</script>
 *   <script>WGodEye.mount(document.getElementById('god-eye'),
 *     { endpoint: '/api/god-eye', intervalMs: 5000 });</script>
 * All server strings are escaped before insertion.
 */
const CLIENT_SNIPPET = `
(function () {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtBytes(b) { if (b == null) return '-'; var u = ['B','KB','MB','GB','TB'], i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; } return b.toFixed(b >= 100 ? 0 : 1) + ' ' + u[i]; }
  function spark(points, key, color) {
    var vals = points.map(function (p) { return p[key]; }).filter(function (v) { return v != null; });
    if (vals.length < 2) return '';
    var max = Math.max.apply(null, vals.concat([100])), min = 0, w = 120, h = 28;
    var pts = vals.map(function (v, i) {
      return (i / (vals.length - 1) * w).toFixed(1) + ',' + (h - (v - min) / (max - min) * h).toFixed(1);
    }).join(' ');
    return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
      '<polyline fill="none" stroke="' + color + '" stroke-width="1.5" points="' + pts + '"/></svg>';
  }
  function card(title, value, sub, sparkHtml, level) {
    var color = level === 'critical' ? '#f87171' : level === 'warning' ? '#fbbf24' : 'var(--hatch-widget-accent,#38bdf8)';
    return '<div style="background:var(--hatch-widget-surface,#111827);border:1px solid var(--hatch-widget-border,#1f2937);' +
      'border-radius:12px;padding:12px;min-width:140px;flex:1">' +
      '<div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--hatch-widget-muted,#9ca3af)">' + esc(title) + '</div>' +
      '<div style="font-size:22px;font-weight:700;color:' + color + '">' + esc(value) + '</div>' +
      '<div style="font-size:12px;color:var(--hatch-widget-muted,#9ca3af)">' + esc(sub || '') + '</div>' + (sparkHtml || '') + '</div>';
  }
  function levelFor(pctVal) { return pctVal >= 97 ? 'critical' : pctVal >= 90 ? 'warning' : 'ok'; }
  function render(el, d) {
    var s = d.system || {}, cpu = s.cpu || {}, mem = s.memory || {};
    var disk = (s.disks || []).reduce(function (m, x) { return (x.usedPct || 0) > (m.usedPct || 0) ? x : m; }, {});
    var hist = d.history || [];
    var alerts = (d.health && d.health.alerts) || [];
    var html = '<div style="display:flex;flex-wrap:wrap;gap:10px;font-family:system-ui,sans-serif;color:var(--hatch-widget-text,#e5e7eb)">';
    html += card('CPU', (cpu.usedPct == null ? '-' : cpu.usedPct + '%'),
      (cpu.cores || '?') + ' cores · load ' + ((cpu.loadavg || [])[0] == null ? '-' : cpu.loadavg[0]),
      spark(hist, 'cpuPct', '#38bdf8'), levelFor(cpu.usedPct || 0));
    html += card('RAM', (mem.usedPct == null ? '-' : mem.usedPct + '%'),
      fmtBytes(mem.usedBytes) + ' / ' + fmtBytes(mem.totalBytes),
      spark(hist, 'memPct', '#a78bfa'), levelFor(mem.usedPct || 0));
    html += card('Disk ' + (disk.path || ''), (disk.usedPct == null ? '-' : disk.usedPct + '%'),
      fmtBytes(disk.freeBytes) + ' free', spark(hist, 'diskMaxPct', '#34d399'), levelFor(disk.usedPct || 0));
    html += card('Uptime', Math.floor((s.uptimeSec || 0) / 3600) + 'h ' + Math.floor(((s.uptimeSec || 0) % 3600) / 60) + 'm',
      esc((s.host || {}).hostname || '') + ' · ' + (s.processCount == null ? '?' : s.processCount) + ' procs', '');
    if (d.docker) html += card('Docker', d.docker.available ? d.docker.running + '/' + d.docker.total + ' up' : 'absent',
      d.docker.available ? (d.docker.unhealthy ? d.docker.unhealthy + ' unhealthy' : 'via ' + d.docker.via) : (d.docker.reason || ''),
      '', d.docker.unhealthy ? 'warning' : 'ok');
    if (d.gpu) html += card('GPU', d.gpu.available && d.gpu.gpus[0] ? d.gpu.gpus[0].utilPct + '%' : 'absent',
      d.gpu.available && d.gpu.gpus[0] ? d.gpu.gpus[0].name + ' · ' + d.gpu.gpus[0].tempC + 'C' : 'no GPU on this host', '');
    if (d.providers) html += card('Providers', d.providers.up + '/' + d.providers.total + ' up',
      (d.providers.providers || []).map(function (p) { return p.name + ':' + p.status; }).join(' · '), '');
    html += card('Health', (d.health || {}).level || 'ok', alerts.length + ' alert(s)', '',
      (d.health || {}).level === 'ok' ? 'ok' : (d.health || {}).level);
    html += '</div>';
    if (alerts.length) {
      html += '<div style="margin-top:10px;font-family:system-ui,sans-serif;font-size:13px">' + alerts.map(function (a) {
        return '<div style="color:' + (a.level === 'critical' ? '#f87171' : '#fbbf24') + '">⚠ ' + esc(a.message) + '</div>';
      }).join('') + '</div>';
    }
    var tasks = (d.selfTasks && d.selfTasks.tasks) || [];
    if (tasks.length) {
      html += '<div style="margin-top:10px;font-family:system-ui,sans-serif;font-size:12px;color:var(--hatch-widget-muted,#9ca3af)">' +
        tasks.map(function (t) {
          return '<div>⏱ ' + esc(t.name) + ' — ' + (t.autoRun ? 'auto' : 'approval') +
            (t.lastResult ? ' · last exit ' + esc(t.lastResult.exitCode) : ' · not run yet') + '</div>';
        }).join('') + '</div>';
    }
    el.innerHTML = html;
  }
  window.WGodEye = {
    mount: function (el, opts) {
      opts = opts || {};
      var endpoint = opts.endpoint || '/api/god-eye';
      var timer = null, stopped = false;
      function tick() {
        fetch(endpoint, { headers: opts.token ? { 'x-god-eye-token': opts.token } : {} })
          .then(function (r) { return r.json(); })
          .then(function (d) { if (!stopped) render(el, d); })
          .catch(function (e) { if (!stopped) el.innerHTML = '<div style="color:#f87171">God Eye unreachable: ' + esc(e.message) + '</div>'; });
      }
      tick();
      timer = setInterval(tick, opts.intervalMs || 5000);
      return { refresh: tick, stop: function () { stopped = true; clearInterval(timer); } };
    },
    render: render
  };
})();
`;

module.exports = {
  GodEye, createGodEye, GodEyeError,
  TOOL_DEFS, toolDefinitions: TOOL_DEFS, dispatchTool, CLIENT_SNIPPET,
  redactSecrets, sanitize, assertPublicUrl, isPrivateHost, isPrivateIp,
  classifyCommand, isAllowlisted, tokenize,
  parseRepoRef, repoHealthScore, evaluateThresholds,
  parseNvidiaSmiCsv, parseRocmSmi, parseDockerPsJson, parseMeminfo,
  ALLOWLIST,
};
