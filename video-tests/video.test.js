'use strict';
/* Security-agent scope gate/report + film-studio DSL/render-plan tests.
   Run: node --test video-tests/   (no network, no real scanners/renders) */
const { test } = require('node:test');
const assert = require('node:assert');
const sec = require('../lib/security-agent');
const film = require('../lib/film-studio');

const ENG = { targets: ['app.example.com', '*.example.com', '10.0.0.0/24', 'localhost'],
  authorization: { written: true, authorizedBy: 'Asset owner', scopeRef: 'ENG-1', expiresAt: '2099-01-01' } };

test('scope gate: allowlist, wildcard-subdomain, CIDR pass; others fail closed', () => {
  assert.strictEqual(sec.assertInScope('https://app.example.com:443/x', ENG).target, 'app.example.com');
  assert.strictEqual(sec.assertInScope('api.example.com', ENG).target, 'api.example.com');
  assert.strictEqual(sec.assertInScope('10.0.0.7', ENG).target, '10.0.0.7');
  assert.throws(() => sec.assertInScope('evil.example.org', ENG), /not on the engagement allowlist/);
  assert.throws(() => sec.assertInScope('10.0.1.7', ENG), /allowlist/);
  assert.throws(() => sec.assertInScope('example.com', ENG), /allowlist/); // *.example.com != apex
  assert.throws(() => sec.assertInScope('169.254.169.254',
    { ...ENG, targets: ['169.254.169.254'] }), /metadata/);
  assert.throws(() => sec.assertInScope('app.example.com', { targets: ['*'], authorization: ENG.authorization }), /wildcard/);
  assert.throws(() => sec.assertInScope('*', ENG), /wildcard/);
});

test('scope gate: written authorization required, expiry + window enforced', () => {
  assert.throws(() => sec.assertInScope('localhost', { targets: ['localhost'] }), /written-authorization/);
  assert.throws(() => sec.assertInScope('localhost',
    { targets: ['localhost'], authorization: { written: true, authorizedBy: 'x', scopeRef: 'y', expiresAt: '2020-01-01' } }), /expired/);
  assert.throws(() => sec.assertInScope('localhost',
    { ...ENG, window: { notAfter: '2020-01-01' } }), /window/);
});

test('runScan: dry-run default returns argv, executes nothing; intrusive refused', async () => {
  const audit = new sec.AuditLog();
  const plan = await sec.runScan('nmap', 'app.example.com', { engagement: ENG, audit });
  assert.strictEqual(plan.dryRun, true);
  assert.deepStrictEqual(plan.argv.slice(-1), ['app.example.com']);
  assert.ok(!plan.argv.join(' ').match(/[;&|`$]/)); // no shell metachars in fixed argv
  await assert.rejects(sec.runScan('nuclei', 'not-allowed.example.org', { engagement: ENG }), /allowlist/);
  await assert.rejects(sec.assertApproved({ id: 'x', risk: 'intrusive' }), /intrusive/);
  await assert.rejects(sec.runScan('nmap', 'app.example.com',
    { engagement: ENG, dryRun: false, runner: async () => ({ code: 0, stdout: '' }) }), /approval/);
});

test('runScan: approved active scan parses findings via injected runner', async () => {
  const xml = '<port protocol="tcp" portid="443"><state state="open"/><service name="https" product="nginx"/></port>' +
    '<port protocol="tcp" portid="22"><state state="closed"/><service name="ssh"/></port>';
  const res = await sec.runScan('nmap', 'localhost', { engagement: ENG, dryRun: false,
    approve: async () => true, runner: async () => ({ code: 0, stdout: xml, stderr: '' }) });
  assert.strictEqual(res.findings.length, 1);
  assert.match(res.findings[0].title, /443/);
  const st = sec.scannerStatus({ PATH: '' });
  assert.strictEqual(st.nmap.installed, false);
});

test('parsers + report generation (dedupe, counts, redaction)', () => {
  const nuclei = sec.parseNucleiJsonl(JSON.stringify({ 'template-id': 't1', host: 'app.example.com',
    info: { name: 'Exposed panel', severity: 'high' } }));
  const trivy = sec.parseTrivyJson(JSON.stringify({ Results: [{ Target: 'package.json',
    Vulnerabilities: [{ PkgName: 'lodash', InstalledVersion: '1.0', VulnerabilityID: 'CVE-0000-1',
      Severity: 'CRITICAL', FixedVersion: '2.0' }] }] }));
  const leaks = sec.parseGitleaksJson(JSON.stringify([{ RuleID: 'aws-key', File: 'a.js', StartLine: 3, Secret: 'SHOULD-NOT-APPEAR' }]));
  const rep = sec.generateReport({ engagement: ENG,
    findings: [...nuclei, ...trivy, ...leaks, ...nuclei], checklist: sec.reconChecklist() });
  assert.strictEqual(rep.json.counts.critical, 1);
  assert.strictEqual(rep.json.counts.high, 2); // nuclei deduped + gitleaks
  assert.match(rep.markdown, /Upgrade lodash to 2\.0/);
  assert.ok(!rep.markdown.includes('SHOULD-NOT-APPEAR'));
  assert.match(rep.markdown, /ENG-1/);
});

const SCRIPT = `film "Copper Relay" fps=30 width=1920 height=1080 bpm=120
scene intro duration=2.5 transition=fade
  shot lamp kind=2d prompt="copper lamp fading on, dark room" duration=2.5
  text title "COPPER RELAY" at=0.5 duration=1.5
  beat at=0 cue=lamp-on
  beat at=1 cue=title-in
  audio theme src="audio/theme.wav" gain=-6
scene outro duration=2
  shot cup kind=3d prompt="path-traced ceramic cup" duration=2
  camera move=dolly-in`;

test('film DSL: parse, timing, shot list, beat grid, frame lookup', () => {
  const f = film.parseSceneScript(SCRIPT);
  assert.strictEqual(f.title, 'Copper Relay');
  assert.strictEqual(f.duration, 4.5);
  assert.strictEqual(f.frames, 135);
  const shots = film.shotList(f);
  assert.deepStrictEqual(shots.map(s => [s.shot, s.start, s.end]),
    [['lamp', 0, 2.5], ['cup', 2.5, 4.5]]);
  const beats = film.beatGrid(f);
  assert.strictEqual(beats.secondsPerBeat, 0.5);
  assert.deepStrictEqual(beats.cues.map(c => c.cue), ['lamp-on', 'title-in']);
  assert.strictEqual(beats.cues[1].frame, 30);
  assert.strictEqual(film.frameAt(f, 3).scene, 'outro');
  assert.throws(() => film.parseSceneScript('scene a duration=1\n  beat at=5 cue=x'), /exceeds scene/);
  assert.throws(() => film.parseSceneScript('bogus thing'), /unknown directive/);
  assert.throws(() => film.parseSceneScript('scene a duration=1\n  shot s kind=9d'), /unknown shot kind/);
});

test('render plan: routing bloodshot vs media fallback, audio markers, assembly', async () => {
  const f = film.parseSceneScript(SCRIPT);
  const native = film.renderPlan(f, { bloodshotAvailable: true });
  assert.ok(native.jobs.some(j => j.engine === 'bloodshot' && j.id === 'render-cup'));
  const fallback = film.renderPlan(f, { bloodshotAvailable: false });
  assert.ok(fallback.jobs.some(j => j.engine === 'media' && j.op === 'video_gen'));
  assert.ok(fallback.jobs.some(j => j.engine === 'media' && j.op === 'image_gen'));
  const mix = fallback.jobs.find(j => j.id === 'audio-mix');
  assert.ok(mix && mix.markers.length === 2 && mix.argv.includes('audio/theme.wav'));
  const asm = fallback.jobs[fallback.jobs.length - 1];
  assert.strictEqual(asm.id, 'assemble');
  assert.ok(asm.dependsOn.includes('audio-mix'));
  const dry = await film.executeRenderPlan(fallback);
  assert.strictEqual(dry.dryRun, true);
  await assert.rejects(film.executeRenderPlan(fallback, { dryRun: false }), /media\.js client|argv executor/);
  const ran = await film.executeRenderPlan(fallback, { dryRun: false,
    mediaClient: { run: async (op) => ({ op }) }, executor: async (argv) => ({ argv0: argv[0] }) });
  assert.strictEqual(ran.results.length, fallback.jobs.length);
});

test('project layout export: OpenCode-style files, scene files, plan', () => {
  const f = film.parseSceneScript(SCRIPT);
  const { slug, files } = film.exportProjectLayout(f, SCRIPT);
  assert.strictEqual(slug, 'copper-relay');
  for (const p of ['AGENTS.md', 'film.film', 'shots.json', 'render-plan.json',
    'opencode.json', 'scenes/intro.json', 'scenes/outro.json']) assert.ok(files[p], p);
  assert.match(files['AGENTS.md'], /one clock/);
  assert.strictEqual(JSON.parse(files['shots.json']).shots.length, 2);
});
