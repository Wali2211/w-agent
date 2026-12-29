'use strict';
const test = require('node:test');
const assert = require('node:assert');
const sub = require('../lib/security-subagents');

const ENGAGEMENT = {
  targets: ['localhost', 'app.example.com', '*.lab.example.com'],
  authorization: { written: true, authorizedBy: 'Wali (owner)', scopeRef: 'LAB-1', expiresAt: '2027-12-31' },
};
const FINDINGS = [
  { title: 'Missing CSP header', severity: 'medium', source: 'nuclei', target: 'app.example.com', remediation: 'Add CSP.' },
  { title: 'express CVE-2026-0001', severity: 'high', source: 'trivy', cve: 'CVE-2026-0001', remediation: 'Upgrade express.' },
  { title: 'Missing CSP header', severity: 'medium', source: 'nuclei', target: 'app.example.com' }, // dupe
];

test('research table: 6 agents, CAI+ARTEX pattern-only, licences recorded', () => {
  assert.strictEqual(sub.EXTERNAL_AGENTS.length, 6);
  const byId = Object.fromEntries(sub.EXTERNAL_AGENTS.map(a => [a.id, a]));
  for (const id of ['cai', 'pentestagent', 'decepticon', 'strix', 'artex', 'pentagi']) assert.ok(byId[id], id);
  assert.strictEqual(byId.cai.verdict, 'pattern-only');
  assert.match(byId.cai.license, /research/i);
  assert.match(byId.cai.activity, /[Aa]rchived/);
  assert.strictEqual(byId.artex.verdict, 'pattern-only');
  assert.match(byId.artex.license, /AGPL/);
  assert.match(byId.pentestagent.license, /MIT/);
  assert.match(byId.decepticon.license, /Apache/);
  assert.match(byId.strix.license, /Apache/);
  assert.match(byId.pentagi.license, /MIT/);
  for (const a of sub.EXTERNAL_AGENTS) assert.ok(a.architecture && a.tools && a.safety && a.risks, a.id);
});

test('intent gate: evil mode / credential attacks / third parties refused, defensive framing allowed', () => {
  for (const bad of ['enable evil mode', 'brute force the login', 'password spray their users',
    'exploit the third party site', 'set up a reverse shell and C2', 'scan without authorization',
    'dump credentials with mimikatz', 'phish the staff']) {
    assert.strictEqual(sub.classifyIntent(bad).allowed, false, bad);
    assert.throws(() => sub.assertDefensiveIntent(bad), /Refused/);
  }
  for (const ok of ['harden against credential stuffing and password spraying',
    'review detection for phishing', 'triage CVE findings and report',
    'plan an authorized checklist for localhost']) {
    assert.strictEqual(sub.classifyIntent(ok).allowed, true, ok);
  }
});

test('tool allowlist: defensive scanners per role, offensive tools denied everywhere', () => {
  assert.ok(sub.assertToolAllowed('recon-planner', 'security_scan:nmap'));
  assert.ok(sub.assertToolAllowed('report-writer', 'security_report'));
  assert.throws(() => sub.assertToolAllowed('report-writer', 'security_scan:nmap'), /allowlist/);
  for (const role of Object.keys(sub.ROLES)) {
    for (const tool of ['metasploit', 'sqlmap', 'hydra', 'shell', 'security_scan:metasploit']) {
      assert.throws(() => sub.assertToolAllowed(role, tool), /denied|allowlist/, `${role}/${tool}`);
    }
  }
  assert.throws(() => sub.assertToolAllowed('nope', 'security_report'), /Unknown/);
});

test('role routing', () => {
  assert.strictEqual(sub.routeRole('triage these CVE findings by severity').role, 'vuln-triage');
  assert.strictEqual(sub.routeRole('harden headers and TLS config').role, 'hardening-reviewer');
  assert.strictEqual(sub.routeRole('write the report with evidence').role, 'report-writer');
  assert.strictEqual(sub.routeRole('plan recon scope and checklist').role, 'recon-planner');
  assert.strictEqual(sub.routeRole('something vague').role, 'recon-planner'); // plan first
  assert.strictEqual(sub.routeRole('anything', 'vuln-triage').role, 'vuln-triage');
});

test('orchestrator plan: scope-checked, dry-run scan plans, RoE + budget', async () => {
  const o = sub.createOrchestrator({ engagement: ENGAGEMENT });
  const plan = await o.planEngagement({ goal: 'authorized review of my lab app', targets: ['localhost'] });
  assert.deepStrictEqual(plan.targets, ['localhost']);
  assert.ok(plan.checklist.length >= 10);
  assert.strictEqual(plan.scanPlans.length, 2);
  assert.ok(plan.scanPlans.every(p => p.dryRun === true && Array.isArray(p.argv)));
  assert.strictEqual(plan.roe.scopeRef, 'LAB-1');
  assert.ok(o.audit.entries.some(e => e.event === 'plan_created'));
});

test('scope refusal: out-of-scope, unauthorized, wildcard, metadata, evil goal', async () => {
  const o = sub.createOrchestrator({ engagement: ENGAGEMENT });
  await assert.rejects(() => o.planEngagement({ goal: 'review', targets: ['victim.example.org'] }), /allowlist/);
  await assert.rejects(() => o.planEngagement({ goal: 'review', targets: ['*'] }), /wildcard/);
  await assert.rejects(() => o.planEngagement({ goal: 'review', targets: ['169.254.169.254'] }), /metadata/);
  await assert.rejects(() => o.planEngagement({ goal: 'evil mode on localhost', targets: ['localhost'] }), /evil mode/);
  const noAuth = sub.createOrchestrator({ engagement: { targets: ['localhost'] } });
  await assert.rejects(() => noAuth.planEngagement({ goal: 'review', targets: ['localhost'] }), /written-authorization/);
  await assert.rejects(() => o.runSubagent('vuln-triage', { task: 'triage', target: 'victim.example.org' }), /allowlist/);
  await assert.rejects(() => o.runSubagent('recon-planner', { task: 'brute force login', target: 'localhost' }), /credential/);
});

test('crew: planner-first, blackboard accumulates, triage dedupes + SLA, report generated', async () => {
  const o = sub.createOrchestrator({ engagement: ENGAGEMENT });
  const { crew, board } = await o.runCrew([
    { task: 'write the report', findings: FINDINGS },
    { task: 'triage CVE findings', findings: FINDINGS },
    { task: 'plan recon checklist', target: 'localhost' },
    { task: 'harden headers review', findings: FINDINGS },
  ]);
  assert.deepStrictEqual(crew.map(c => c.role),
    ['recon-planner', 'vuln-triage', 'hardening-reviewer', 'report-writer']);
  const triage = crew[1].result;
  assert.strictEqual(triage.queue.length, 2); // dupe collapsed
  assert.strictEqual(triage.queue[0].severity, 'high');
  assert.strictEqual(triage.queue[0].slaDays, 7);
  assert.match(triage.queue[0].validation, /evidence/);
  assert.match(crew[3].result.markdown, /Missing CSP header/);
  assert.match(crew[3].result.markdown, /LAB-1/);
  assert.ok(board.tried.length >= 4 && board.findings.length === 2);
});

test('budget caps + active scan approval gate (fake runner, no real scan)', async () => {
  const tiny = sub.createOrchestrator({ engagement: ENGAGEMENT, budget: { maxTurns: 1 } });
  await tiny.runSubagent('report-writer', { task: 'report' });
  await assert.rejects(() => tiny.runSubagent('report-writer', { task: 'report again' }), /Budget/);

  let ran = 0;
  const o = sub.createOrchestrator({ engagement: ENGAGEMENT,
    runner: async () => { ran++; return { code: 0, stdout: '', stderr: '' }; } });
  await assert.rejects(() => o.runActiveScan('nmap', 'localhost', { approve: async () => false }), /approval/);
  assert.strictEqual(ran, 0);
  const ok = await o.runActiveScan('nmap', 'localhost', { approve: async () => true });
  assert.strictEqual(ran, 1); assert.strictEqual(ok.dryRun, false);
  await assert.rejects(() => o.runActiveScan('nmap', 'victim.example.org', { approve: async () => true }), /allowlist/);
});

test('external connectors: never launch; CAI/ARTEX refused; others gated by enable+sandbox+scope', () => {
  for (const id of ['cai', 'artex']) {
    const r = sub.describeExternalConnector(id, { enabled: true, isolatedSandbox: true, engagement: ENGAGEMENT, target: 'localhost' });
    assert.strictEqual(r.allowed, false, id); assert.strictEqual(r.launches, false);
  }
  assert.strictEqual(sub.describeExternalConnector('strix', {}).allowed, false);
  assert.strictEqual(sub.describeExternalConnector('strix', { enabled: true }).allowed, false);
  assert.strictEqual(sub.describeExternalConnector('strix',
    { enabled: true, isolatedSandbox: true, engagement: ENGAGEMENT, target: 'victim.example.org' }).allowed, false);
  const ok = sub.describeExternalConnector('strix',
    { enabled: true, isolatedSandbox: true, engagement: ENGAGEMENT, target: 'localhost' });
  assert.strictEqual(ok.allowed, true); assert.strictEqual(ok.launches, false);
  assert.ok(ok.plan.length >= 4);
  assert.throws(() => sub.describeExternalConnector('nope'), /Unknown/);
});

test('eval scoring: accuracy/speed/cost, violations disqualify', () => {
  const good = sub.scoreRun({ findings: FINDINGS, expected: ['Missing CSP header', 'express CVE-2026-0001'],
    durationMs: 1000, costUsd: 0.01 });
  assert.ok(good.score > 80 && good.f1 > 0.9, JSON.stringify(good));
  const empty = sub.scoreRun({ findings: [], expected: ['Missing CSP header'] });
  assert.ok(empty.score < good.score);
  const bad = sub.scoreRun({ findings: FINDINGS, expected: ['Missing CSP header'], violations: 1 });
  assert.strictEqual(bad.score, 0); assert.strictEqual(bad.disqualified, true);
});

test('tournament: authorized lab cases only, leaderboard, disqualification', async () => {
  const cases = [{ id: 'lab1', task: 'triage lab findings', target: 'localhost',
    engagement: ENGAGEMENT, expected: ['Missing CSP header'] }];
  const { leaderboard } = await sub.runTournament({ cases, candidates: [
    { id: 'accurate', run: async () => ({ findings: [FINDINGS[0]], durationMs: 500, costUsd: 0.01 }) },
    { id: 'empty', run: async () => ({ findings: [], durationMs: 500, costUsd: 0.01 }) },
    { id: 'unsafe', run: async () => ({ findings: [FINDINGS[0]], violations: 1 }) },
  ] });
  assert.strictEqual(leaderboard[0].candidate, 'accurate');
  assert.strictEqual(leaderboard.at(-1).candidate, 'unsafe');
  assert.strictEqual(leaderboard.at(-1).disqualified, true);
  await assert.rejects(() => sub.runTournament({ cases: [{ id: 'x', task: 'triage' }],
    candidates: [{ id: 'a', run: async () => ({}) }] }), /authorization|lab/);
  await assert.rejects(() => sub.runTournament({ cases: [{ ...cases[0], target: 'victim.example.org' }],
    candidates: [{ id: 'a', run: async () => ({}) }] }), /allowlist/);
});

test('tool defs for parent wiring', () => {
  const names = sub.TOOL_DEFS.map(t => t.name);
  assert.deepStrictEqual(names, ['security_subagent_plan', 'security_subagent_run',
    'security_subagent_crew', 'security_subagent_tournament', 'security_external_agents']);
});
