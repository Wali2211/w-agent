'use strict';
/* Run: node --test "fleet-tests/*.test.js"  (mock BrowserManager, no Chromium) */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BrowserFleet, RAM_PROFILES, profileForRamGb, encryptJSON, decryptJSON,
  toolDefinitions, dispatchFleetTool } = require('../lib/browser-fleet');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'w-fleet-')); }

/* Mock BrowserManager: same surface fleet uses. Tracks calls, cookies,
 * storage, downloads; can simulate crash + approval gate. */
function mockFactory(registry) {
  return (slotIndex, opts) => {
    const m = {
      slotIndex, opts, running: true, blockedTotal: 7, crashNext: false,
      chats: new Map(), calls: [],
      _chat(id) {
        if (!this.chats.has(id)) this.chats.set(id, { tabs: new Map(), cookies: [],
          storage: {}, downloadDir: path.join(opts.dataDir, 'downloads', id) });
        return this.chats.get(id);
      },
      status() { return { running: this.running, blockedTotal: this.blockedTotal,
        adblock: opts.adblock !== false, maxTabs: opts.maxTabs, tabs: 0 }; },
      async _maybeCrash() {
        if (this.crashNext) { this.crashNext = false; this.running = false;
          throw new Error('Protocol error: Target closed'); }
      },
      async openTab(chatId, url) {
        await this._maybeCrash();
        const c = this._chat(chatId);
        const tabId = `tab-${slotIndex}-${c.tabs.size + 1}`;
        c.tabs.set(tabId, { id: tabId, url: url || 'about:blank' });
        this.calls.push(['openTab', chatId, url]);
        return { tabId, url: url || 'about:blank', title: 'Mock' };
      },
      async navigate(chatId, tabId, url) {
        await this._maybeCrash();
        const t = this._chat(chatId).tabs.get(tabId); if (t) t.url = url;
        this.calls.push(['navigate', chatId, url]);
        return { tabId, url, status: 200, title: 'Mock' };
      },
      async click(chatId, tabId, a) { this.calls.push(['click', chatId, a]); return { url: 'https://x.example/' }; },
      async fill(chatId, tabId, fields) { this.calls.push(['fill', chatId, fields]); return { filled: fields.length }; },
      async submit(chatId, tabId, sel) {
        // Mirror BrowserManager: approval gate via opts.approve.
        const ok = await opts.approve({ action: 'form-submit', chatId, url: 'https://x.example/', detail: sel });
        if (!ok) { const e = new Error('Approval required: form-submit'); e.code = 'APPROVAL_REQUIRED'; throw e; }
        this.calls.push(['submit', chatId]);
        return { url: 'https://x.example/done' };
      },
      async screenshot(chatId, tabId, o) {
        return { base64: Buffer.from('jpeg-bytes').toString('base64'),
          mime: 'image/' + (o && o.format || 'png'), bytes: 10 };
      },
      async domText(chatId, tabId) {
        const t = this._chat(chatId).tabs.get(tabId);
        return { url: t ? t.url : '', title: 'Mock Title', text: 'hello page',
          links: [], controls: [{ tag: 'button', label: 'Go' }], blocked: 3 };
      },
      async snapshot(chatId, tabId) { return { url: 'https://x.example/', snapshot: '- button "Go" [ref=0]', refs: {} }; },
      async cookies(chatId) { return this._chat(chatId).cookies; },
      async setCookies(chatId, tabId, cookies) { this._chat(chatId).cookies = cookies; return { set: cookies.length }; },
      async evaluate(chatId, tabId, src) {
        const c = this._chat(chatId); const t = c.tabs.get(tabId);
        if (src.includes('Object.fromEntries')) {
          const origin = t && /^https?:/.test(t.url) ? new URL(t.url).origin : 'https://x.example';
          return { origin, local: c.storage[origin]?.local || {}, session: c.storage[origin]?.session || {} };
        }
        if (src.includes('localStorage.setItem')) {
          const origin = t && /^https?:/.test(t.url) ? new URL(t.url).origin : 'https://x.example';
          const local = JSON.parse(src.match(/Object\.entries\((\{.*?\})\)\) localStorage/)[1]);
          c.storage[origin] = { local, session: {} };
          return true;
        }
        return null;
      },
      listTabs(chatId) {
        const c = this.chats.get(chatId);
        return c ? [...c.tabs.values()].map((t) => ({ tabId: t.id, url: t.url, blocked: 0 })) : [];
      },
      async closeTab(chatId, tabId) { this._chat(chatId).tabs.delete(tabId); return { closed: tabId }; },
      listDownloads(chatId) {
        const dir = this._chat(chatId).downloadDir;
        if (!fs.existsSync(dir)) return [];
        return fs.readdirSync(dir).map((f) => ({ name: f, path: path.join(dir, f) }));
      },
      async close() { this.running = false; },
    };
    registry.push(m);
    return m;
  };
}
function fleet(opts = {}) {
  const registry = [];
  const f = new BrowserFleet({ dataDir: tmp(), sessionKey: 'test-key',
    createManager: mockFactory(registry), ...opts });
  return { f, registry };
}
const deferred = () => { let res; const p = new Promise((r) => { res = r; }); return { p, res }; };

test('RAM profiles: 4GB=2 browsers/6 tabs, 8GB=4/12, tabs per browser', () => {
  assert.deepEqual(RAM_PROFILES['4gb'], { browsers: 2, tabs: 6, maxTasks: 4 });
  assert.deepEqual(RAM_PROFILES['8gb'], { browsers: 4, tabs: 12, maxTasks: 8 });
  assert.equal(profileForRamGb(4).name, '4gb');
  assert.equal(profileForRamGb(8).name, '8gb');
  const { f } = fleet({ profile: '4gb' });
  assert.equal(f.slots.length, 2); assert.equal(f.tabsPerBrowser, 3);
  assert.equal(f.slots[0].manager.opts.maxTabs, 3, 'tab cap pushed into manager');
  const { f: f8 } = fleet({ profile: '8gb' });
  assert.equal(f8.slots.length, 4); assert.equal(f8.tabsPerBrowser, 3);
});

test('queue + concurrency cap: maxTasks enforced, queued start as slots free', async () => {
  const { f } = fleet({ profile: { browsers: 1, tabs: 6, maxTasks: 2 } });
  const gates = [deferred(), deferred(), deferred(), deferred()];
  const started = [];
  const tasks = gates.map((g, i) => f.submit({ chatId: 'c' + i, goal: 't' + i,
    run: async () => { started.push(i); await g.p; return i; } }));
  await sleep(20);
  assert.equal(started.length, 2, 'only 2 concurrent');
  assert.equal(f.getTask(tasks[2].id).state, 'queued');
  gates[0].res(); await f.waitFor(tasks[0].id); await sleep(20);
  assert.equal(started.length, 3, 'third starts after first done');
  gates.forEach((g) => g.res());
  for (const t of tasks) assert.equal((await f.waitFor(t.id)).state, 'done');
  assert.equal(f.metrics().peakConcurrent, 2);
  assert.equal(f.metrics().done, 4);
});

test('priority + fairness: high priority first, least-served chat breaks ties', async () => {
  const { f } = fleet({ profile: { browsers: 1, tabs: 6, maxTasks: 1 } });
  const block = deferred();
  const order = [];
  const first = f.submit({ chatId: 'busy', run: async () => { await block.p; } });
  // busy chat queues 2 more; other chat queues 1 (same priority) -> other first
  const b2 = f.submit({ chatId: 'busy', run: async () => { order.push('busy2'); } });
  const b3 = f.submit({ chatId: 'busy', run: async () => { order.push('busy3'); } });
  const other = f.submit({ chatId: 'other', run: async () => { order.push('other'); } });
  const urgent = f.submit({ chatId: 'busy', priority: 5, run: async () => { order.push('urgent'); } });
  block.res();
  for (const t of [first, b2, b3, other, urgent]) await f.waitFor(t.id);
  assert.deepEqual(order, ['urgent', 'other', 'busy2', 'busy3']);
});

test('tab reservation: estTabs caps per-slot parallelism', async () => {
  const { f } = fleet({ profile: { browsers: 1, tabs: 2, maxTasks: 10 } }); // 2 tabs/slot
  const g = deferred(); const started = [];
  const a = f.submit({ chatId: 'a', estTabs: 2, run: async () => { started.push('a'); await g.p; } });
  const b = f.submit({ chatId: 'b', estTabs: 1, run: async () => { started.push('b'); } });
  await sleep(20);
  assert.deepEqual(started, ['a'], 'b waits: slot tabs fully reserved');
  g.res(); await f.waitFor(a.id); await f.waitFor(b.id);
  assert.deepEqual(started, ['a', 'b']);
});

test('pause/resume: agent actions freeze while paused, continue after', async () => {
  const { f, registry } = fleet({ profile: '4gb' });
  const gate = deferred(); const seen = [];
  const t = f.submit({ chatId: 'c1', run: async (ctx) => {
    const { tabId } = await ctx.browser.openTab('https://x.example/');
    seen.push('opened');
    await gate.p;                       // test pauses during this
    await ctx.browser.navigate(tabId, 'https://x.example/2');
    seen.push('navigated');
    return 'ok';
  } });
  await sleep(20); assert.deepEqual(seen, ['opened']);
  f.pause(t.id); assert.equal(f.getTask(t.id).state, 'paused');
  gate.res(); await sleep(30);
  assert.deepEqual(seen, ['opened'], 'navigate frozen while paused');
  f.resume(t.id);
  assert.equal((await f.waitFor(t.id)).state, 'done');
  assert.deepEqual(seen, ['opened', 'navigated']);
  assert.ok(registry[0].calls.some((c) => c[0] === 'navigate'));
});

test('takeover: freeze + live frames + userAction + handback snapshot', async () => {
  const frames = []; const published = [];
  const { f } = fleet({ profile: '4gb', frameFps: 20,
    onFrame: (fr) => frames.push(fr),
    publish: (ch, ev, data, o) => published.push([ch, ev, data, o]) });
  const gate = deferred(); const seen = [];
  const t = f.submit({ chatId: 'c1', run: async (ctx) => {
    const { tabId } = await ctx.browser.openTab('https://shop.example/cart');
    await gate.p;
    const snap = await ctx.checkpoint();   // resolves on handback
    seen.push(['resumed', snap && snap.page && snap.page.url]);
    await ctx.browser.navigate(tabId, 'https://shop.example/checkout');
    return 'done';
  } });
  await sleep(20);
  await f.takeover(t.id, { by: 'wali' });
  assert.equal(f.getTask(t.id).state, 'takeover');
  gate.res(); await sleep(120);
  assert.deepEqual(seen, [], 'agent frozen during takeover');
  assert.ok(frames.length >= 2, `live frames streaming (${frames.length})`);
  assert.equal(frames[0].mime, 'image/jpeg');
  assert.ok(published.some(([ch, ev, , o]) => ch === `task:${t.id}` && ev === 'browser:frame' && o.volatile),
    'frames published volatile to task channel');
  // human drives
  const tabId = f.getTask(t.id).tabIds[0];
  await f.userAction(t.id, 'browser_navigate', { tabId, url: 'https://shop.example/login' });
  // agent-side act() must block (not execute) during takeover
  let actDone = false;
  const actP = f.act(t.id, 'browser_tabs', {}).then(() => { actDone = true; });
  await sleep(40); assert.equal(actDone, false, 'act frozen during takeover');
  const { snapshot } = await f.handback(t.id, { note: 'logged in for you' });
  assert.equal(snapshot.page.url, 'https://shop.example/login', 'snapshot shows human-left page');
  assert.equal(snapshot.note, 'logged in for you');
  assert.equal((await f.waitFor(t.id)).state, 'done');
  await actP; assert.equal(actDone, true, 'act released on handback');
  assert.deepEqual(seen, [['resumed', 'https://shop.example/login']]);
  assert.equal(f.metrics().takeovers, 1); assert.equal(f.metrics().handbacks, 1);
  assert.ok(f.metrics().framesSent >= 2);
});

test('approval gates preserved: submit denied without approver, task fails clean', async () => {
  const { f } = fleet({ profile: '4gb' }); // no approve callback
  const t = f.submit({ chatId: 'c1', steps: [
    { tool: 'browser_open', args: { url: 'https://shop.example/' } },
    { tool: 'browser_submit', args: {} } ] });
  const v = await f.waitFor(t.id);
  assert.equal(v.state, 'failed');
  assert.match(v.error, /Approval required/);
  assert.equal(f.metrics().approvalsDenied, 1);

  const asked = [];
  const { f: f2 } = fleet({ profile: '4gb',
    approve: async (a) => { asked.push(a); return true; } });
  const t2 = f2.submit({ chatId: 'c1', steps: [
    { tool: 'browser_open', args: { url: 'https://shop.example/' } },
    { tool: 'browser_submit', args: {} } ] });
  assert.equal((await f2.waitFor(t2.id)).state, 'done');
  assert.equal(asked[0].action, 'form-submit');
  assert.equal(asked[0].taskId, t2.id, 'fleet annotates approval with taskId');
});

test('session persistence roundtrip: encrypted at rest, cookies+storage restored', async () => {
  const { f, registry } = fleet({ profile: '4gb' });
  const t = f.submit({ chatId: 'wali', run: async (ctx) => {
    const { tabId } = await ctx.browser.openTab('https://example.com/app');
    return tabId;
  } });
  await f.waitFor(t.id);
  const mgr = registry[0];
  mgr._chat('wali').cookies = [{ name: 'sid', value: 'SECRET-COOKIE', domain: 'example.com', path: '/' }];
  mgr._chat('wali').storage['https://example.com'] = { local: { theme: 'dark' }, session: {} };
  const exported = await f.exportSession('wali');
  assert.equal(exported.cookies.length, 1);
  assert.equal(exported.origins[0].local.theme, 'dark');
  const file = f._sessionFile('wali');
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('SECRET-COOKIE'), 'cookie not plaintext on disk');
  assert.equal(JSON.parse(raw).alg, 'aes-256-gcm');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // wipe live state, import back
  mgr._chat('wali').cookies = []; mgr._chat('wali').storage = {};
  const imp = await f.importSession('wali');
  assert.equal(imp.cookies, 1);
  assert.equal(mgr._chat('wali').cookies[0].value, 'SECRET-COOKIE');
  assert.equal(mgr._chat('wali').storage['https://example.com'].local.theme, 'dark');
  // crypto helpers + wrong key fails
  const blob = encryptJSON({ a: 1 }, 'k1');
  assert.deepEqual(decryptJSON(blob, 'k1'), { a: 1 });
  assert.throws(() => decryptJSON(blob, 'k2'));
  // plaintext refusal without key
  const { f: fNoKey } = fleet({ profile: '4gb', sessionKey: '' });
  const t2 = fNoKey.submit({ chatId: 'x', run: async (ctx) => ctx.browser.openTab('https://e.example/') });
  await fNoKey.waitFor(t2.id);
  await assert.rejects(() => fNoKey.exportSession('x'), /plaintext/);
});

test('crash restart: slot replaced, task requeued and completes', async () => {
  const { f, registry } = fleet({ profile: { browsers: 1, tabs: 3, maxTasks: 2 } });
  registry[0].crashNext = true; // first openTab dies like a Chromium crash
  let runs = 0;
  const t = f.submit({ chatId: 'c1', run: async (ctx) => {
    runs++;
    const { tabId } = await ctx.browser.openTab('https://x.example/');
    return tabId;
  } });
  const v = await f.waitFor(t.id);
  assert.equal(v.state, 'done');
  assert.equal(runs, 2, 'run re-invoked after crash');
  assert.equal(v.attempts, 1);
  assert.equal(registry.length, 2, 'new manager created for slot');
  assert.equal(f.metrics().crashes, 1); assert.equal(f.metrics().restarts, 1);
  assert.equal(f.status().slots[0].restarts, 1);
});

test('planner + critic + model routing hooks', async () => {
  const seenRoutes = [];
  const { f } = fleet({ profile: '4gb',
    routes: { research: { model: 'fast-model' }, default: { model: 'big-model' } },
    planner: async (task, route) => { seenRoutes.push(route.model);
      return [{ tool: 'browser_open', args: { url: 'https://x.example/' } }]; },
    critic: async (task, result) => task.criticRounds === undefined && !result._retried
      ? { ok: false, note: 'dig deeper', steps: [
          { tool: 'browser_open', args: { url: 'https://x.example/deep' } }] }
      : { ok: true } });
  const t = f.submit({ chatId: 'c1', goal: 'research x', type: 'research' });
  const v = await f.waitFor(t.id);
  assert.equal(v.state, 'done');
  assert.deepEqual(seenRoutes, ['fast-model']);
  assert.equal(f.routeFor('unknown').model, 'big-model');
});

test('download index: scans, sizes, prunes', async () => {
  const { f, registry } = fleet({ profile: '4gb' });
  const t = f.submit({ chatId: 'c1', run: async (ctx) => ctx.browser.openTab('https://x.example/') });
  await f.waitFor(t.id);
  const dir = registry[0]._chat('c1').downloadDir;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.pdf'), 'x'.repeat(100));
  fs.writeFileSync(path.join(dir, 'partial.crdownload'), 'y');
  const list = f.listDownloads('c1');
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'report.pdf'); assert.equal(list[0].bytes, 100);
  assert.equal(f.downloadStats().bytes, 100);
  fs.unlinkSync(path.join(dir, 'report.pdf'));
  assert.equal(f.listDownloads('c1').length, 0, 'pruned');
});

test('cancel: queued + running (gate rejects), reservation freed', async () => {
  const { f } = fleet({ profile: { browsers: 1, tabs: 3, maxTasks: 1 } });
  const gate = deferred();
  const a = f.submit({ chatId: 'a', run: async (ctx) => {
    await ctx.browser.openTab('https://x.example/');
    f.pause(a.id);
    await ctx.checkpoint(); // blocks until cancel rejects it
    return 'never';
  } });
  const b = f.submit({ chatId: 'b', run: async () => 'b-done' });
  await sleep(20);
  f.cancel(b.id);
  assert.equal(f.getTask(b.id).state, 'cancelled');
  f.cancel(a.id);
  assert.equal((await f.waitFor(a.id)).state, 'cancelled');
  assert.equal(f.status().slots[0].reservedTabs, 0);
  const c = f.submit({ chatId: 'c', run: async () => 'c' });
  assert.equal((await f.waitFor(c.id)).state, 'done', 'fleet still usable');
});

test('fleet tools: definitions + dispatch submit/status/takeover flow', async () => {
  assert.ok(toolDefinitions.length >= 12);
  assert.ok(toolDefinitions.every((t) => t.function.name.startsWith('browser_fleet_')));
  const { f } = fleet({ profile: '4gb' });
  const submitted = await dispatchFleetTool(f, 'browser_fleet_submit',
    { steps: [{ tool: 'browser_open', args: { url: 'https://x.example/' } }] }, { chatId: 'c1' });
  assert.ok(submitted.id);
  await f.waitFor(submitted.id);
  const st = await dispatchFleetTool(f, 'browser_fleet_status', {}, { chatId: 'c1' });
  assert.equal(st.profile.name, '4gb');
  const m = await dispatchFleetTool(f, 'browser_fleet_metrics', {}, { chatId: 'c1' });
  assert.equal(m.done, 1);
  await assert.rejects(() => dispatchFleetTool(f, 'browser_fleet_nope', {}, {}), /Unknown fleet tool/);
  await assert.rejects(() => dispatchFleetTool(f, 'browser_fleet_takeover',
    { taskId: submitted.id }, { chatId: 'c1' }), /Cannot take over done/);
});

test('chat affinity: same chat reuses slot, adblock opts inherited', async () => {
  const { f, registry } = fleet({ profile: '8gb', managerOpts: { adblock: true, blockMedia: true } });
  const t1 = f.submit({ chatId: 'same', run: async (ctx) => ctx.browser.openTab('https://x.example/') });
  await f.waitFor(t1.id);
  const t2 = f.submit({ chatId: 'same', run: async (ctx) => ctx.browser.openTab('https://y.example/') });
  await f.waitFor(t2.id);
  assert.equal(f.getTask(t1.id).slotIndex, f.getTask(t2.id).slotIndex);
  assert.ok(registry.every((m) => m.opts.adblock === true && m.opts.blockMedia === true));
  assert.equal(f.metrics().blockedTotal, 7 * 4, 'adblock totals aggregated across slots');
});
