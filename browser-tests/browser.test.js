'use strict';
/* Run: node --test "browser-tests/*.test.js"   (no Chromium needed; network test skips offline) */
const { test } = require('node:test');
const assert = require('node:assert');
const { FilterEngine, BrowserManager, fetchReadable, assertUrlAllowed,
  toolDefinitions, dispatchTool, ApprovalRequiredError } = require('../lib/browser');

const LIST = `
! comment
||doubleclick.net^
||ads.example.com/banner/*
||tracker.example^$third-party
||only-script.example^$script
@@||doubleclick.net/allowed/*
@@||safe.example^
/ads/popunder.js
|https://banners.example.org/
example.com##.ad-banner
##.generic-ad
example.com##+js(noeval)
0.0.0.0 hosts-tracker.example
||domainopt.example^$domain=news.example|~sports.news.example
`;

test('filter engine: domain, path, exception, options, hosts, cosmetic', () => {
  const f = new FilterEngine(); f.addList(LIST, 'test');
  assert.equal(f.shouldBlock('https://doubleclick.net/ad.js', { pageUrl: 'https://news.example/' }).blocked, true);
  assert.equal(f.shouldBlock('https://sub.doubleclick.net/x.png', { pageUrl: 'https://news.example/' }).blocked, true);
  assert.equal(f.shouldBlock('https://doubleclick.net/allowed/ok.js', { pageUrl: 'https://news.example/' }).blocked, false, 'exception wins');
  assert.equal(f.shouldBlock('https://ads.example.com/banner/1.gif', {}).blocked, true);
  assert.equal(f.shouldBlock('https://ads.example.com/other.gif', {}).blocked, false);
  assert.equal(f.shouldBlock('https://safe.example/anything', {}).blocked, false);
  assert.equal(f.shouldBlock('https://hosts-tracker.example/pixel', {}).blocked, true);
  assert.equal(f.shouldBlock('https://cdn.site.example/ads/popunder.js', {}).blocked, true);
  assert.equal(f.shouldBlock('https://banners.example.org/x.jpg', {}).blocked, true);
  // third-party option
  assert.equal(f.shouldBlock('https://tracker.example/t.js', { pageUrl: 'https://news.example/' }).blocked, true);
  assert.equal(f.shouldBlock('https://tracker.example/t.js', { pageUrl: 'https://tracker.example/' }).blocked, false, 'first-party not blocked');
  // resource-type option
  assert.equal(f.shouldBlock('https://only-script.example/a.js', { resourceType: 'script' }).blocked, true);
  assert.equal(f.shouldBlock('https://only-script.example/a.png', { resourceType: 'image' }).blocked, false);
  // domain option
  assert.equal(f.shouldBlock('https://domainopt.example/a.js', { pageUrl: 'https://news.example/' }).blocked, true);
  assert.equal(f.shouldBlock('https://domainopt.example/a.js', { pageUrl: 'https://sports.news.example/' }).blocked, false);
  assert.equal(f.shouldBlock('https://domainopt.example/a.js', { pageUrl: 'https://other.example/' }).blocked, false);
  // cosmetic
  assert.ok(f.cosmeticSelectors('https://example.com/page').includes('.ad-banner'));
  assert.ok(f.cosmeticSelectors('https://example.com/page').includes('.generic-ad'));
  assert.ok(!f.cosmeticSelectors('https://other.example/').includes('.ad-banner'));
  assert.ok(f.size >= 8);
});

test('seed list blocks major trackers, not normal sites', () => {
  const m = new BrowserManager({ dataDir: '/tmp/w-agent-browser-test' });
  assert.equal(m.filters.shouldBlock('https://www.google-analytics.com/analytics.js', { pageUrl: 'https://example.com/' }).blocked, true);
  assert.equal(m.filters.shouldBlock('https://example.com/app.js', { pageUrl: 'https://example.com/' }).blocked, false);
  assert.equal(m.filters.shouldBlock('https://analytics.tiktok.com/i18n/pixel/events.js', { pageUrl: 'https://example.com/' }).blocked, true);
  assert.equal(m.status().adblock, true);
});

test('SSRF guard', () => {
  assert.throws(() => assertUrlAllowed('http://169.254.169.254/latest/meta-data/'));
  assert.throws(() => assertUrlAllowed('http://localhost:3000/admin'));
  assert.throws(() => assertUrlAllowed('file:///etc/passwd'));
  assert.ok(assertUrlAllowed('https://example.com/'));
  assert.ok(assertUrlAllowed('http://localhost:8080/', { allowPrivate: true }));
});

/* Mock page/request interception: verifies _setupPage wiring without Chromium */
test('request interception aborts ads, continues normal + document', async () => {
  const m = new BrowserManager({ dataDir: '/tmp/w-agent-browser-test' });
  const handlers = {};
  const mockPage = {
    setUserAgent: async () => {}, setViewport: async () => {}, emulateTimezone: async () => {},
    setExtraHTTPHeaders: async () => {}, evaluateOnNewDocument: async () => {},
    on: (ev, fn) => { handlers[ev] = fn; }, url: () => 'https://news.example/article',
    createCDPSession: async () => ({ send: async () => {} }), setRequestInterception: async () => {},
  };
  m.chats.set('c1', { id: 'c1', tabs: new Map(), downloadDir: '/tmp', downloads: [] });
  const tab = { id: 't1', page: mockPage, chatId: 'c1', blocked: 0, console: [] };
  await m._setupPage(tab);
  const mkReq = (url, type) => ({ url: () => url, resourceType: () => type,
    _r: null, abort() { this._r = 'abort'; }, continue() { this._r = 'continue'; } });
  let r = mkReq('https://doubleclick.net/ad.js', 'script'); handlers.request(r); assert.equal(r._r, 'abort');
  r = mkReq('https://news.example/app.js', 'script'); handlers.request(r); assert.equal(r._r, 'continue');
  r = mkReq('https://doubleclick.net/landing', 'document'); handlers.request(r); assert.equal(r._r, 'continue', 'main document never blocked');
  assert.equal(tab.blocked, 1);
});

test('approval gate: submit/password denied without approver, allowed with', async () => {
  const m = new BrowserManager({ dataDir: '/tmp/w-agent-browser-test' });
  const mockPage = { url: () => 'https://shop.example/checkout', title: async () => 'Checkout',
    evaluate: async () => {}, waitForSelector: async () => {}, click: async () => {}, type: async () => {},
    waitForNavigation: async () => null };
  m.chats.set('c1', { id: 'c1', tabs: new Map([['t1', { id: 't1', page: mockPage, chatId: 'c1', blocked: 0, console: [] }]]), downloadDir: '/tmp', downloads: [] });
  await assert.rejects(() => m.submit('c1', 't1'), (e) => e instanceof ApprovalRequiredError);
  await assert.rejects(() => m.fill('c1', 't1', [{ selector: '#pw', type: 'password', value: 'x' }]),
    (e) => e.code === 'APPROVAL_REQUIRED');
  await assert.rejects(() => m.click('c1', 't1', { text: 'Place order' }), (e) => e.code === 'APPROVAL_REQUIRED');
  let asked = [];
  m.opts.approve = async (a) => { asked.push(a.action); return true; };
  await m.submit('c1', 't1');
  assert.deepEqual(asked, ['form-submit']);
  m.opts.approve = async () => false;
  await assert.rejects(() => m.submit('c1', 't1'), (e) => e.code === 'APPROVAL_REQUIRED');
});

test('tool definitions + dispatch (status/fetch-shape)', async () => {
  assert.ok(toolDefinitions.length >= 12);
  assert.ok(toolDefinitions.every((t) => t.type === 'function' && t.function.name.startsWith('browser_')));
  const m = new BrowserManager({ dataDir: '/tmp/w-agent-browser-test' });
  const st = await dispatchTool(m, 'browser_status', {}, { chatId: 'c1' });
  assert.equal(typeof st.filterRules, 'number');
  await assert.rejects(() => dispatchTool(m, 'browser_nope', {}, {}), /Unknown browser tool/);
});

test('fallback fetch+readability example.com (skips offline)', async (t) => {
  let out;
  try { out = await fetchReadable('https://example.com/', { timeoutMs: 15000 }); }
  catch (e) { t.skip('network unavailable: ' + e.message); return; }
  assert.equal(out.status, 200);
  assert.match(out.title + out.text, /Example Domain/i);
  assert.equal(out.via, 'fetch+readability');
});
