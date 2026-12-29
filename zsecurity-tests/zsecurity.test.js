'use strict';
const test = require('node:test');
const assert = require('node:assert');
const z = require('../lib/zsecurity');

const ENGAGEMENT = {
  targets: ['localhost', 'app.example.com', '*.lab.example.com', '192.168.56.0/24'],
  authorization: { written: true, authorizedBy: 'Wali (owner)', scopeRef: 'LAB-1', expiresAt: '2027-12-31' },
};

test('registry: catalog complete, licences/categories/risk on every tool, unique ids', () => {
  const c = z.counts();
  assert.ok(c.total >= 35, JSON.stringify(c));
  assert.strictEqual(new Set(z.TOOLS.map(t => t.id)).size, c.total);
  for (const t of z.TOOLS) {
    assert.ok(z.CATEGORIES.includes(t.category), t.id);
    assert.ok(z.RISK_LEVELS.includes(t.risk), t.id);
    assert.ok(z.AUTOMATION.includes(t.automation), t.id);
    assert.ok(t.license && t.defensiveUse && t.install.kali && t.install.debian && t.courses.length, t.id);
    // intrusive <=> refused automation, with the sole manual netcat exception
    if (t.risk === 'intrusive' && t.id !== 'netcat') assert.strictEqual(t.automation, 'refused', t.id);
    if (t.automation === 'dry-run-plan') assert.notStrictEqual(t.risk, 'intrusive', t.id);
  }
  // zSecurity curriculum core is present
  for (const id of ['kali-linux', 'nmap', 'bettercap', 'wireshark', 'owasp-zap', 'metasploit',
    'sqlmap', 'maltego', 'dirb', 'knockpy', 'aircrack-ng', 'burp-suite', 'hydra', 'weevely', 'beef', 'python']) {
    assert.strictEqual(z.getTool(id).source, 'zsecurity-course', id);
  }
  assert.match(z.getTool('owasp-zap').license, /Apache/);
  assert.match(z.getTool('metasploit').license, /BSD/);
  assert.match(z.getTool('burp-suite').license, /Proprietary/);
  assert.ok(z.listTools({ category: 'web' }).length >= 6);
  assert.ok(z.listTools({ course: 'website-hacking' }).every(t => t.courses.includes('website-hacking')));
  assert.ok(z.listTools({ q: 'subdomain' }).some(t => t.id === 'knockpy'));
  assert.throws(() => z.getTool('nope'), /Unknown/);
});

test('install guides: text only, platform-checked, refused tools flagged', () => {
  const g = z.installGuide('nmap', { platform: 'debian' });
  assert.strictEqual(g.executes, false);
  assert.ok(g.steps.some(s => /apt install -y nmap/.test(s)));
  assert.ok(g.steps.some(s => /snapshot/i.test(s)));
  assert.ok(z.installGuide('hydra').steps.some(s => /recognition\/defence only/.test(s)));
  assert.throws(() => z.installGuide('nmap', { platform: 'windows' }), /platform/);
});

test('dry-run plans: fixed argv for in-scope targets, nothing executes', async () => {
  const audit = new z.AuditLog();
  const nmap = await z.planTool('nmap', { target: 'localhost', engagement: ENGAGEMENT, audit });
  assert.strictEqual(nmap.dryRun, true); assert.strictEqual(nmap.executes, false);
  assert.deepStrictEqual(nmap.argv, ['nmap', '-sV', '--top-ports', '200', '-T3', '--open', '-oX', '-', 'localhost']);
  assert.strictEqual(nmap.approvalRequiredToExecute, true);
  const zap = await z.planTool('owasp-zap', { target: 'app.example.com', engagement: ENGAGEMENT });
  assert.deepStrictEqual(zap.argv, ['zaproxy', '-cmd', '-quickurl', 'https://app.example.com', '-quickprogress']);
  const amass = await z.planTool('amass', { target: 'app.example.com', engagement: ENGAGEMENT });
  assert.ok(amass.argv.includes('-passive'));
  const nd = await z.planTool('netdiscover', { target: '192.168.56.10', engagement: ENGAGEMENT });
  assert.deepStrictEqual(nd.argv, ['netdiscover', '-r', '192.168.56.0/24', '-P']);
  const tshark = await z.planTool('wireshark', { engagement: ENGAGEMENT });
  assert.deepStrictEqual(tshark.argv, ['tshark', '-i', 'lo', '-c', '100']);
  assert.ok(audit.entries.some(e => e.event === 'zsecurity_planned'));
  // manual-only tool: checklist, no argv, scope still checked
  const burp = await z.planTool('burp-suite', { target: 'app.example.com', engagement: ENGAGEMENT });
  assert.strictEqual(burp.argv, null); assert.strictEqual(burp.executes, false);
});

test('scope refusal: out-of-scope, wildcard, metadata, no/expired authorization, public netdiscover', async () => {
  await assert.rejects(() => z.planTool('nmap', { target: 'victim.example.org', engagement: ENGAGEMENT }), /allowlist/);
  await assert.rejects(() => z.planTool('nmap', { target: '*', engagement: ENGAGEMENT }), /wildcard/);
  await assert.rejects(() => z.planTool('nmap', { target: '169.254.169.254', engagement: ENGAGEMENT }), /metadata/);
  await assert.rejects(() => z.planTool('nmap', { target: 'localhost', engagement: { targets: ['localhost'] } }),
    /written-authorization/);
  const expired = { targets: ['localhost'],
    authorization: { written: true, authorizedBy: 'Wali', scopeRef: 'X', expiresAt: '2020-01-01' } };
  await assert.rejects(() => z.planTool('nmap', { target: 'localhost', engagement: expired }), /expired/);
  await assert.rejects(() => z.planTool('burp-suite', { target: 'victim.example.org', engagement: ENGAGEMENT }), /allowlist/);
  const pub = { targets: ['8.8.8.0/24'],
    authorization: { written: true, authorizedBy: 'Wali', scopeRef: 'X', expiresAt: '2027-12-31' } };
  await assert.rejects(() => z.planTool('netdiscover', { target: '8.8.8.8', engagement: pub }), /private\/lab/);
  await assert.rejects(() => z.planTool('wireshark', { engagement: ENGAGEMENT, iface: 'eth0' }), /ownNetworkAttested/);
  await assert.rejects(() => z.planTool('wireshark', { engagement: ENGAGEMENT, iface: 'eth0; rm -rf /' }), /interface/);
});

test('intrusive refusal: exploit/credential/wireless/phishing/payload never planned, even in scope', async () => {
  const audit = new z.AuditLog();
  for (const id of ['metasploit', 'sqlmap', 'hydra', 'hashcat', 'aircrack-ng', 'bettercap',
    'arpspoof', 'weevely', 'beef', 'veil', 'setoolkit', 'gophish', 'evilginx', 'crunch']) {
    await assert.rejects(
      () => z.planTool(id, { target: 'localhost', engagement: ENGAGEMENT, audit }),
      /intrusive|Refused/, id);
  }
  assert.ok(audit.entries.filter(e => e.event === 'zsecurity_refused').length >= 14);
});

test('execution gate: plan-only tools refuse to execute; scanner-backed need approval', async () => {
  await assert.rejects(
    () => z.planTool('owasp-zap', { target: 'localhost', engagement: ENGAGEMENT, dryRun: false }),
    /plan-only/);
  let ran = 0;
  const runner = async () => { ran++; return { code: 0, stdout: '', stderr: '' }; };
  await assert.rejects(
    () => z.planTool('nmap', { target: 'localhost', engagement: ENGAGEMENT, dryRun: false, runner,
      approve: async () => false }), /approval/);
  assert.strictEqual(ran, 0);
  const ok = await z.planTool('nmap', { target: 'localhost', engagement: ENGAGEMENT, dryRun: false, runner,
    approve: async () => true });
  assert.strictEqual(ran, 1); assert.strictEqual(ok.dryRun, false); assert.strictEqual(ok.executes, true);
  await assert.rejects(
    () => z.planTool('nmap', { target: 'victim.example.org', engagement: ENGAGEMENT, dryRun: false, runner,
      approve: async () => true }), /allowlist/);
  assert.strictEqual(ran, 1);
});

test('learning path + tool defs for parent wiring', () => {
  const path = z.learningPath();
  assert.strictEqual(path[0].stage, 'lab');
  assert.strictEqual(path.at(-1).stage, 'recognition-only');
  assert.ok(path.at(-1).tools.every(t => t.automation === 'refused'));
  assert.deepStrictEqual(z.TOOL_DEFS.map(t => t.name),
    ['zsecurity_catalog', 'zsecurity_install_guide', 'zsecurity_plan', 'zsecurity_learning_path']);
});
