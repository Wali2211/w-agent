'use strict';
/**
 * W Agent — Security Agent (lib/security-agent.js)
 *
 * Defensive / authorized security-research patterns ONLY, distilled from
 * public autonomous-pentest-agent projects (CAI, PentestAgent, Decepticon —
 * see docs/VIDEO_RESEARCH.md) without their offensive automation:
 *   - scope + written-authorization gate (fail-closed allowlist)
 *   - recon / hardening checklist generator
 *   - vuln-scan orchestration hooks for locally installed defensive
 *     scanners (nmap service detection, nuclei templates, trivy, gitleaks)
 *     — argv arrays only, never a shell, dry-run by default
 *   - approval gates per risk level, append-only audit log
 *   - findings normalisation + Markdown/JSON report generator
 *
 * Explicitly NOT here, by design: exploit automation, credential attacks,
 * C2, lateral movement, "evil mode" prompt packs, or any mode that targets
 * third parties. Intrusive actions are refused, not gated. A target that
 * is not on the allowlist, or an engagement without a written-authorization
 * record, cannot be scanned — there is no override flag.
 *
 * Zero dependencies. Node >= 18.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

class SecurityError extends Error {
  constructor(message, { code = 'security_error' } = {}) {
    super(message); this.name = 'SecurityError'; this.code = code;
  }
}

/* ------------------------------------------------------------ scope gate */
// Cloud metadata / link-local endpoints are never legitimate scan targets
// from an agent host; blocking them also blunts SSRF-by-scan.
const ALWAYS_DENIED = [
  '169.254.169.254', 'metadata.google.internal', 'metadata.goog',
  '100.100.100.200', 'fd00:ec2::254',
];
const WILDCARDS = new Set(['*', '0.0.0.0/0', '::/0', '0.0.0.0', '::', '']);

function normaliseTarget(raw) {
  let t = String(raw || '').trim().toLowerCase();
  if (!t) return '';
  t = t.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');       // strip scheme
  if (!/^\d+\.\d+\.\d+\.\d+\/\d{1,2}$/.test(t)) t = t.split('/')[0]; // strip path, keep CIDR
  t = t.replace(/:\d+$/, '');                          // strip port
  t = t.replace(/^\[(.*)\]$/, '$1');                   // strip v6 brackets
  return t.replace(/\.$/, '');
}
function ipv4ToInt(ip) {
  const p = ip.split('.');
  if (p.length !== 4 || p.some(x => !/^\d{1,3}$/.test(x) || +x > 255)) return null;
  return p.reduce((a, x) => (a * 256) + (+x), 0);
}
function inCidr(ip, cidr) {
  const [base, bitsRaw] = cidr.split('/');
  const bits = Number(bitsRaw);
  const a = ipv4ToInt(ip), b = ipv4ToInt(base);
  if (a === null || b === null || !(bits >= 0 && bits <= 32)) return false;
  if (bits === 0) return false; // /0 is a wildcard, never an allowlist entry
  const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}
function matchesAllowlist(target, entryRaw) {
  const entry = normaliseTarget(entryRaw);
  if (!entry || WILDCARDS.has(entry)) return false;
  if (entry.includes('/')) return inCidr(target, entry);
  if (entry.startsWith('*.')) {
    const suffix = entry.slice(1); // ".example.com"
    return target.endsWith(suffix) && target !== suffix.slice(1);
  }
  return target === entry;
}

/**
 * Validate an engagement. Fail-closed: every check must pass.
 * engagement = {
 *   targets: ['app.example.com', '10.0.0.0/24', 'localhost'],
 *   authorization: { written:true, authorizedBy:'Name/role',
 *                    scopeRef:'ticket/contract id', expiresAt:'2027-01-01' },
 *   // optional: window {notBefore, notAfter} ISO strings
 * }
 * Localhost / loopback still needs the authorization record (cheap, and it
 * keeps one code path), but is the recommended lab default.
 */
function assertInScope(targetRaw, engagement = {}, { now = new Date() } = {}) {
  const target = normaliseTarget(targetRaw);
  if (!target || WILDCARDS.has(target)) {
    throw new SecurityError(`Refused: empty/wildcard target "${targetRaw}".`, { code: 'scope_denied' });
  }
  if (ALWAYS_DENIED.includes(target)) {
    throw new SecurityError(`Refused: ${target} is a cloud-metadata endpoint, never a scan target.`,
      { code: 'scope_denied' });
  }
  const auth = engagement.authorization || {};
  if (auth.written !== true || !auth.authorizedBy || !auth.scopeRef) {
    throw new SecurityError(
      'Refused: no written-authorization record. Provide authorization:{written:true, authorizedBy, scopeRef, expiresAt} ' +
      'from the asset owner before any active check.', { code: 'authorization_required' });
  }
  if (auth.expiresAt && new Date(auth.expiresAt) < now) {
    throw new SecurityError(`Refused: authorization expired at ${auth.expiresAt}.`, { code: 'authorization_expired' });
  }
  const w = engagement.window || {};
  if (w.notBefore && new Date(w.notBefore) > now) throw new SecurityError('Refused: outside engagement window (not yet open).', { code: 'outside_window' });
  if (w.notAfter && new Date(w.notAfter) < now) throw new SecurityError('Refused: outside engagement window (closed).', { code: 'outside_window' });
  const allow = Array.isArray(engagement.targets) ? engagement.targets : [];
  if (!allow.length) throw new SecurityError('Refused: engagement has an empty target allowlist.', { code: 'scope_denied' });
  if (allow.some(e => WILDCARDS.has(normaliseTarget(e)))) {
    throw new SecurityError('Refused: wildcard entries are not allowed in the target allowlist.', { code: 'scope_denied' });
  }
  if (!allow.some(e => matchesAllowlist(target, e))) {
    throw new SecurityError(`Refused: ${target} is not on the engagement allowlist [${allow.join(', ')}].`,
      { code: 'scope_denied' });
  }
  return { target, authorizedBy: auth.authorizedBy, scopeRef: auth.scopeRef };
}
const isLoopback = (t) => ['localhost', '127.0.0.1', '::1'].includes(normaliseTarget(t)) ||
  /^127\.\d+\.\d+\.\d+$/.test(normaliseTarget(t));

/* ------------------------------------------------------------- audit log */
class AuditLog {
  constructor({ file = null } = {}) { this.file = file; this.entries = []; }
  record(event, detail = {}) {
    const entry = { ts: new Date().toISOString(), event, ...detail,
      id: crypto.randomBytes(6).toString('hex') };
    this.entries.push(entry);
    if (this.file) {
      fs.mkdirSync(path.dirname(path.resolve(this.file)), { recursive: true });
      fs.appendFileSync(this.file, JSON.stringify(entry) + '\n');
    }
    return entry;
  }
}

/* ---------------------------------------------------------- recon plan */
// Defensive checklist: what to verify on assets you own/are authorized for.
const RECON_CHECKLIST = [
  { id: 'inventory', phase: 'inventory', risk: 'passive', title: 'Asset inventory: hosts, domains, repos, cloud accounts in scope; owner per asset' },
  { id: 'dns-tls', phase: 'surface', risk: 'passive', title: 'DNS records + TLS cert expiry/chain, HSTS, downgrade paths' },
  { id: 'headers', phase: 'surface', risk: 'passive', title: 'Security headers (CSP, X-Content-Type-Options, frame-ancestors), cookie flags' },
  { id: 'ports', phase: 'surface', risk: 'active', title: 'Open-port + service-version scan of allowlisted hosts (nmap -sV, top ports)' },
  { id: 'templates', phase: 'vuln', risk: 'active', title: 'Known-vuln template scan (nuclei, severity >= medium) on allowlisted URLs' },
  { id: 'deps', phase: 'supply-chain', risk: 'passive', title: 'Dependency + container CVE scan (trivy fs/image), SBOM if available' },
  { id: 'secrets', phase: 'supply-chain', risk: 'passive', title: 'Secret scan of own repos/history (gitleaks), rotate anything found' },
  { id: 'authz', phase: 'app', risk: 'active', title: 'AuthN/AuthZ review with test accounts: session expiry, IDOR checks on own data, rate limits' },
  { id: 'backups', phase: 'resilience', risk: 'passive', title: 'Backups exist, are encrypted, and a restore has actually been tested' },
  { id: 'logging', phase: 'resilience', risk: 'passive', title: 'Audit logging + alerting on auth failures, admin actions, scan activity itself' },
  { id: 'patching', phase: 'resilience', risk: 'passive', title: 'Patch cadence + EOL software list; auto-updates where safe' },
  { id: 'report', phase: 'report', risk: 'passive', title: 'Findings triaged by severity, owner + due date each, retest after fix' },
];
function reconChecklist({ phases = null } = {}) {
  return RECON_CHECKLIST.filter(c => !phases || phases.includes(c.phase)).map(c => ({ ...c, done: false }));
}

/* ------------------------------------------------------- scanner hooks */
// Only defensive scanners, only safe fixed argv shapes. User input reaches
// argv as a single validated element (scope-checked target / local path);
// there is no shell and no free-form flags passthrough.
const SCANNERS = {
  nmap: {
    label: 'nmap service detection', risk: 'active', needsTarget: true,
    build: (target) => ['-sV', '--top-ports', '200', '-T3', '--open', '-oX', '-', target],
    parse: parseNmapXml,
  },
  nuclei: {
    label: 'nuclei template scan', risk: 'active', needsTarget: true,
    build: (target) => ['-u', target.includes('://') ? target : `https://${target}`,
      '-severity', 'medium,high,critical', '-jsonl', '-silent', '-rate-limit', '20'],
    parse: parseNucleiJsonl,
  },
  trivy: {
    label: 'trivy fs CVE scan (own code/deps)', risk: 'passive', needsTarget: false,
    build: (p) => ['fs', '--format', 'json', '--severity', 'MEDIUM,HIGH,CRITICAL', '--quiet', p || '.'],
    parse: parseTrivyJson,
  },
  gitleaks: {
    label: 'gitleaks secret scan (own repo)', risk: 'passive', needsTarget: false,
    build: (p) => ['detect', '--source', p || '.', '--report-format', 'json',
      '--report-path', '-', '--no-banner'],
    parse: parseGitleaksJson,
  },
};
function which(cmd, env = process.env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* keep looking */ }
  }
  return null;
}
function scannerStatus(env = process.env) {
  return Object.fromEntries(Object.entries(SCANNERS).map(([id, s]) =>
    [id, { label: s.label, risk: s.risk, installed: !!which(id, env), path: which(id, env) }]));
}

/* ------------------------------------------------------------ approvals */
// passive: log only. active: explicit approval callback must return true.
// intrusive: refused outright (no exploit/credential/C2 automation here).
async function assertApproved(action, { approve = null, audit = null } = {}) {
  const risk = action.risk || 'passive';
  if (risk === 'intrusive') {
    throw new SecurityError(`Refused: "${action.id}" is intrusive. This module does defensive/authorized checks only.`,
      { code: 'intrusive_refused' });
  }
  if (risk === 'active') {
    const ok = approve ? await approve(action) : false;
    if (audit) audit.record(ok ? 'approval_granted' : 'approval_denied', { action: action.id, target: action.target });
    if (!ok) throw new SecurityError(`Active check "${action.id}" needs explicit approval (approve callback).`,
      { code: 'approval_required' });
  }
  return true;
}

/* ------------------------------------------------------------ execution */
function defaultRunner(cmd, argv, { timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, argv, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({
        code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
        stdout: String(stdout || ''), stderr: String(stderr || ''),
        error: err && err.code === 'ENOENT' ? 'not_installed' : null,
      }));
  });
}

/**
 * Plan (and optionally run) one scanner hook.
 * opts: { engagement, approve, audit, dryRun=true, runner, env, localPath }
 * dryRun returns the exact argv without executing — the default, so an
 * agent must opt in twice (dryRun:false + approval for active scans).
 */
async function runScan(scannerId, targetRaw, opts = {}) {
  const scanner = SCANNERS[scannerId];
  if (!scanner) throw new SecurityError(`Unknown scanner: ${scannerId}`, { code: 'bad_scanner' });
  const audit = opts.audit || new AuditLog();
  let target = null;
  if (scanner.needsTarget) {
    target = assertInScope(targetRaw, opts.engagement || {}).target;
  } else if (opts.localPath) {
    // Local scans: path must exist; no scope gate (it is your own disk),
    // but record it in the audit trail.
    if (!fs.existsSync(opts.localPath)) throw new SecurityError(`Local path not found: ${opts.localPath}`, { code: 'bad_path' });
    target = opts.localPath;
  }
  const argv = scanner.build(scanner.needsTarget ? target : (opts.localPath || '.'));
  const action = { id: scannerId, risk: scanner.risk, target, argv };
  audit.record('scan_planned', { scanner: scannerId, target, risk: scanner.risk, dryRun: opts.dryRun !== false });
  if (opts.dryRun !== false) return { scanner: scannerId, target, argv, dryRun: true, findings: [] };
  await assertApproved(action, { approve: opts.approve, audit });
  const bin = which(scannerId, opts.env || process.env);
  if (!bin && !opts.runner) {
    audit.record('scan_skipped_not_installed', { scanner: scannerId });
    return { scanner: scannerId, target, argv, dryRun: false, skipped: 'not_installed', findings: [] };
  }
  const runner = opts.runner || defaultRunner;
  const res = await runner(bin || scannerId, argv, { timeoutMs: opts.timeoutMs });
  audit.record('scan_finished', { scanner: scannerId, target, code: res.code });
  let findings = [];
  try { findings = scanner.parse(res.stdout || ''); } catch { findings = []; }
  return { scanner: scannerId, target, argv, dryRun: false, code: res.code, findings,
    stderrTail: String(res.stderr || '').slice(-500) };
}

/* --------------------------------------------------------- output parsers */
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
function finding(f) {
  return { id: f.id || crypto.createHash('sha1')
      .update([f.title, f.target, f.location].join('|')).digest('hex').slice(0, 12),
    title: String(f.title || 'Untitled finding'), severity: SEVERITIES.includes(f.severity) ? f.severity : 'info',
    target: f.target || null, location: f.location || null, source: f.source || 'manual',
    evidence: f.evidence ? String(f.evidence).slice(0, 1000) : null,
    remediation: f.remediation || null, cwe: f.cwe || null, cve: f.cve || null };
}
function parseNmapXml(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<port[^>]*portid="(\d+)"[^>]*>([\s\S]*?)<\/port>/g)) {
    const svc = (m[2].match(/<service[^>]*name="([^"]*)"[^>]*(?:product="([^"]*)")?/) || []);
    const state = (m[2].match(/<state[^>]*state="([^"]*)"/) || [])[1];
    if (state && state !== 'open') continue;
    out.push(finding({ title: `Open port ${m[1]} (${svc[1] || 'unknown'}${svc[2] ? ' ' + svc[2] : ''})`,
      severity: 'info', source: 'nmap', location: `port ${m[1]}`,
      remediation: 'Confirm this service is intended to be exposed; patch + restrict by firewall/allowlist if not.' }));
  }
  return out;
}
function parseNucleiJsonl(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      out.push(finding({ title: j.info?.name || j['template-id'] || 'nuclei finding',
        severity: String(j.info?.severity || 'info').toLowerCase(), source: 'nuclei',
        target: j.host || j['matched-at'] || null, location: j['matched-at'] || null,
        evidence: j['extracted-results']?.join(', ') || j.matcher_name || null,
        remediation: j.info?.remediation || 'Review the template reference and patch/mitigate, then retest.' }));
    } catch { /* skip non-JSON noise */ }
  }
  return out;
}
function parseTrivyJson(text) {
  const out = [];
  try {
    const j = JSON.parse(text);
    for (const r of j.Results || []) for (const v of r.Vulnerabilities || []) {
      out.push(finding({ title: `${v.PkgName} ${v.InstalledVersion} — ${v.VulnerabilityID}`,
        severity: String(v.Severity || 'info').toLowerCase(), source: 'trivy',
        location: r.Target, cve: v.VulnerabilityID,
        remediation: v.FixedVersion ? `Upgrade ${v.PkgName} to ${v.FixedVersion}.` : 'No fixed version listed; mitigate or replace.' }));
    }
  } catch { /* empty */ }
  return out;
}
function parseGitleaksJson(text) {
  const out = [];
  try {
    for (const g of JSON.parse(text)) {
      out.push(finding({ title: `Possible secret: ${g.RuleID || g.Description || 'rule match'}`,
        severity: 'high', source: 'gitleaks', location: `${g.File || ''}:${g.StartLine || ''}`,
        evidence: 'Redacted by design — value not copied into the report.',
        remediation: 'Rotate/revoke the credential, purge from history, add pre-commit secret scanning.' }));
    }
  } catch { /* empty */ }
  return out;
}

/* -------------------------------------------------------------- reporting */
function dedupeFindings(findings) {
  const seen = new Map();
  for (const f of findings.map(finding)) if (!seen.has(f.id)) seen.set(f.id, f);
  return [...seen.values()].sort((a, b) =>
    SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.title.localeCompare(b.title));
}
function generateReport({ title = 'Security review', engagement = {}, findings = [],
  checklist = [], audit = null, generatedAt = new Date() } = {}) {
  const items = dedupeFindings(findings);
  const counts = Object.fromEntries(SEVERITIES.map(s => [s, items.filter(f => f.severity === s).length]));
  const auth = engagement.authorization || {};
  const lines = [
    `# ${title}`, '',
    `Generated: ${generatedAt.toISOString()} · Scope: ${(engagement.targets || []).join(', ') || '(local only)'}` +
    ` · Authorized by: ${auth.authorizedBy || '—'} · Ref: ${auth.scopeRef || '—'}`,
    '', '## Summary', '',
    `| Severity | Count |`, `|---|---|`,
    ...SEVERITIES.map(s => `| ${s} | ${counts[s]} |`),
    '', '## Findings', '',
  ];
  if (!items.length) lines.push('_No findings recorded. Absence of findings is not proof of absence of risk._', '');
  for (const f of items) {
    lines.push(`### [${f.severity.toUpperCase()}] ${f.title}`, '',
      `- Source: ${f.source}${f.target ? ` · Target: ${f.target}` : ''}${f.location ? ` · Location: ${f.location}` : ''}` +
      `${f.cve ? ` · ${f.cve}` : ''}${f.cwe ? ` · ${f.cwe}` : ''}`);
    if (f.evidence) lines.push(`- Evidence: ${f.evidence}`);
    if (f.remediation) lines.push(`- Remediation: ${f.remediation}`);
    lines.push('');
  }
  if (checklist.length) {
    lines.push('## Checklist', '',
      ...checklist.map(c => `- [${c.done ? 'x' : ' '}] (${c.phase}/${c.risk}) ${c.title}`), '');
  }
  if (audit?.entries?.length) {
    lines.push('## Audit trail', '',
      ...audit.entries.map(e => `- ${e.ts} ${e.event}${e.scanner ? ' ' + e.scanner : ''}${e.target ? ' → ' + e.target : ''}`), '');
  }
  lines.push('---', '_Defensive/authorized review only. Retest after remediation; keep this report with the authorization record._');
  return { markdown: lines.join('\n'), json: { title, generatedAt: generatedAt.toISOString(),
    scope: engagement.targets || [], counts, findings: items } };
}

module.exports = {
  SecurityError, ALWAYS_DENIED, normaliseTarget, matchesAllowlist, assertInScope, isLoopback,
  AuditLog, RECON_CHECKLIST, reconChecklist, SCANNERS, which, scannerStatus,
  assertApproved, runScan, parseNmapXml, parseNucleiJsonl, parseTrivyJson, parseGitleaksJson,
  finding, dedupeFindings, generateReport, SEVERITIES,
};
