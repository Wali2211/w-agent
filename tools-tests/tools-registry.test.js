'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const reg = require('../lib/tools-registry');

test('scan finds lib + server tools, deduped, no errors', () => {
  const r = reg.createRegistry({ env: {} });
  assert.ok(r.tools.length >= 150, `expected >=150 tools, got ${r.tools.length}`);
  assert.deepStrictEqual(r.errors, []);
  const names = r.tools.map((t) => t.name);
  assert.strictEqual(new Set(names).size, names.length, 'duplicate tool names');
  for (const n of ['browser_navigate', 'browser_fleet_takeover', 'media_image_gen',
    'reader_youtube_transcript', 'terminal_run', 'voice_call_start',
    'video_oembed', 'calculator', 'github_list_repos', 'film_render',
    'security_scan', 'subagent_spawn'])
    assert.ok(r.get(n), `missing ${n}`);
});

test('status: installed vs missing-key vs configured, no env values leaked', () => {
  const bare = reg.createRegistry({ env: {} });
  assert.strictEqual(bare.get('calculator').status, 'installed');
  assert.strictEqual(bare.get('browser_search').status, 'installed'); // keyless lite
  assert.strictEqual(bare.get('github_list_repos').status, 'missing-key');
  assert.ok(bare.get('github_list_repos').missing.includes('GITHUB_TOKEN'));
  const conf = reg.createRegistry({ env: { GITHUB_TOKEN: 'SECRET-VALUE', CHROMIUM_PATH: '/usr/bin/chromium' } });
  assert.strictEqual(conf.get('github_list_repos').status, 'configured');
  assert.strictEqual(conf.get('browser_navigate').status, 'configured');
  assert.strictEqual(conf.get('browser_fleet_takeover').dot, 'green');
  assert.ok(!JSON.stringify(conf.uiData()).includes('SECRET-VALUE'), 'env value leaked');
});

test('category/tier/approval/userOnly', () => {
  const r = reg.createRegistry({ env: {} });
  assert.strictEqual(r.get('browser_fleet_takeover').category, 'browser-fleet');
  assert.strictEqual(r.get('browser_fleet_takeover').tier, 'A');
  assert.strictEqual(r.get('run_code').tier, 'S');
  assert.strictEqual(r.get('github_create_pr').approval, true);
  assert.strictEqual(r.get('terminal_takeover').userOnly, true);
  assert.ok(r.categories().includes('voice-call'));
});

test('search + filter', () => {
  const r = reg.createRegistry({ env: {} });
  assert.strictEqual(r.search('browser screenshot')[0].name, 'browser_screenshot');
  assert.ok(r.search('voice').length >= 9);
  assert.ok(r.list({ category: 'reader' }).every((t) => t.category === 'reader'));
  assert.ok(r.list({ status: 'missing-key' }).every((t) => t.status === 'missing-key'));
  assert.strictEqual(r.search('zzz-no-such-tool').length, 0);
});

test('counts + uiData + apiHandler', () => {
  const r = reg.createRegistry({ env: {} });
  const c = r.counts();
  assert.strictEqual(c.total, r.tools.length);
  assert.strictEqual(Object.values(c.byStatus).reduce((a, b) => a + b, 0), c.total);
  const ui = r.uiData({ q: 'terminal' });
  assert.ok(ui.total >= 12 && ui.categories.length >= 1);
  let body = '';
  r.apiHandler({ url: '/api/tools?category=reader' },
    { writeHead() {}, end(b) { body = b; } });
  const parsed = JSON.parse(body);
  assert.ok(parsed.tools.every((t) => t.category === 'reader'));
});

test('flagship: Bloodshot profile + interactive fleet entries with status', () => {
  const r = reg.createRegistry({ env: { W_AGENT_MODE: 'vps', CHROMIUM_PATH: '/usr/bin/chromium' } });
  const f = r.uiData().flagship;
  assert.strictEqual(f.profile.bloodshot.repo, 'anomalyco/bloodshot');
  assert.strictEqual(f.profile.bloodshot.license, 'MIT');
  assert.ok(f.profile.bloodshot.renderRouting.length > 10);
  assert.ok(f.profile.bloodBrowser.name.includes('Blood Browser'));
  assert.strictEqual(f.profile.host.isVps, true);
  assert.strictEqual(f.profile.host.fleetProfile, '4gb');
  const names = f.tools.map((t) => t.name);
  for (const n of ['film_render', 'browser_fleet_takeover', 'browser_fleet_user_action',
    'browser_fleet_handback', 'browser_tabs', 'browser_snapshot'])
    assert.ok(names.includes(n), `flagship missing ${n}`);
  assert.ok(f.tools.every((t) => t.flagship && t.dot));
  assert.strictEqual(r.get('browser_fleet_takeover').status, 'configured');
});

test('client snippet is present and XSS-safe by construction', () => {
  assert.ok(reg.CLIENT_SNIPPET.includes('WAgentTools'));
  assert.ok(reg.CLIENT_SNIPPET.includes('Flagship'));
  assert.ok(!reg.CLIENT_SNIPPET.includes('innerHTML'), 'snippet must not use innerHTML');
});

test('scan helpers tolerate missing dirs', () => {
  assert.ok(reg.scanLibTools(path.join(__dirname, 'nope')).errors.length >= 1);
  assert.ok(reg.scanServerTools(path.join(__dirname, 'nope.js')).errors.length >= 1);
});
