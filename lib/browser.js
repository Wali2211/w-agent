'use strict';
/**
 * W Agent — browser stack (lib/browser.js)
 * Standalone CommonJS module. No new hard dependencies:
 *   - puppeteer-core (already in package.json) drives system Chromium lazily.
 *   - @mozilla/readability + jsdom (already in package.json) power the
 *     no-Chromium fallback; both are require()d lazily and are optional.
 *   - Ad/tracker blocking is a built-in EasyList/uBlock-format subset engine
 *     (network rules + exceptions + cosmetic hiding). If @ghostery/adblocker
 *     is installed later it can replace FilterEngine behind the same API —
 *     see docs/BROWSER.md. We do NOT bundle filter lists (GPL/CC-BY-SA);
 *     lists are downloaded at runtime to a cache dir, or use the small
 *     built-in seed of well-known tracker hosts below.
 *
 * Safety model (unchanged by "uncensored" content policy):
 *   - No CAPTCHA-solving / bypass services, no credential stuffing.
 *   - Form submit / login / purchase actions require an approval callback.
 *     Without one, sensitive actions throw ApprovalRequiredError.
 *   - Cloud-metadata endpoints are blocked by default (SSRF guard);
 *     private/LAN targets need BROWSER_ALLOW_PRIVATE=1 (own-VPS use).
 *   - Per-chat BrowserContext isolation: cookies/storage never leak
 *     between chats. Downloads land in a per-chat directory.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* ------------------------------------------------------------------ utils */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
function safeId(s) { return String(s || 'default').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80) || 'default'; }
function hostOf(u) { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } }
function registrable(host) { const p = host.split('.'); return p.length <= 2 ? host : p.slice(-2).join('.'); }
class ApprovalRequiredError extends Error {
  constructor(action, detail) { super(`Approval required: ${action}${detail ? ' — ' + detail : ''}`); this.code = 'APPROVAL_REQUIRED'; this.action = action; this.detail = detail; }
}
class BrowserUnavailableError extends Error {
  constructor(msg) { super(msg); this.code = 'BROWSER_UNAVAILABLE'; }
}

/* ------------------------------------------------- ad/tracker filter engine
 * Supported subset of EasyList / uBlock Origin syntax:
 *   ||example.com^            domain-anchored (host + subdomains)
 *   ||example.com/ads/*       domain + path pattern (* wildcard, ^ separator)
 *   |https://example.com/x    start-anchored URL pattern
 *   /ads/banner               substring / wildcard URL pattern
 *   /regex/                   regex rule
 *   @@||example.com^          exception (allow) — wins over block rules
 *   example.com##.ad-banner   cosmetic (element hiding, injected as CSS)
 *   ##.ad-banner              generic cosmetic
 *   $script,image,third-party,domain=a.com|~b.com   options subset
 *   0.0.0.0 tracker.example   hosts-file format
 * Unsupported (ignored, counted): scriptlets (##+js), procedural cosmetic
 * (:has-text etc.), $csp/$redirect/$removeparam, extended CSS.
 */
const RESOURCE_TYPES = { script: 'script', image: 'image', stylesheet: 'stylesheet', font: 'font',
  media: 'media', xhr: 'xmlhttprequest', xmlhttprequest: 'xmlhttprequest', fetch: 'xmlhttprequest',
  websocket: 'websocket', subdocument: 'subdocument', frame: 'subdocument', document: 'document',
  doc: 'document', other: 'other', ping: 'ping', object: 'other' };

function literalToken(pat) {
  const toks = String(pat).toLowerCase().match(/[a-z0-9][a-z0-9_-]{3,}/g);
  return toks ? toks.sort((a, b) => b.length - a.length)[0] : null;
}
function patternToRegExp(pat, anchoredStart) {
  // Convert ABP pattern to RegExp. ^ = separator [^a-zA-Z0-9_\-.%] or end.
  let re = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') re += '.*';
    else if (c === '^') re += '(?:[^a-zA-Z0-9_\\-.%]|$)';
    else if ('.+?()|[]{} \\'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp((anchoredStart ? '^' : '') + re, 'i');
}

class FilterEngine {
  constructor() {
    this.domainRules = new Map(); // host -> [rule]  (fast path for ||host^)
    this.urlRules = [];           // [{re, rule}]
    this.exceptions = [];         // [{host?, re?, rule}]
    this.exceptionHosts = new Set();
    this.cosmetic = new Map();    // host|'*' -> [selector]
    this.stats = { parsed: 0, ignored: 0, cosmetic: 0, exceptions: 0 };
  }
  _pushDomain(host, rule) {
    if (!this.domainRules.has(host)) this.domainRules.set(host, []);
    this.domainRules.get(host).push(rule);
  }
  addList(text, sourceName = 'list') {
    for (let line of String(text).split(/\r?\n/)) {
      line = line.trim();
      if (!line || line.startsWith('!') || line.startsWith('[')) continue;
      try { this._addRule(line, sourceName); this.stats.parsed++; }
      catch { this.stats.ignored++; }
    }
    return this.stats;
  }
  _addRule(line, source) {
    // hosts-file format
    const hosts = line.match(/^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([a-z0-9.-]+\.[a-z]{2,})$/i);
    if (hosts) { this._pushDomain(hosts[1].toLowerCase(), { raw: line, source, options: null }); return; }
    // cosmetic
    const cos = line.match(/^([^#]*)##(.+)$/);
    if (cos && !line.includes('##+js') && !line.includes('#@#')) {
      const sel = cos[2].trim();
      if (/:(has|has-text|contains|matches-css|xpath|upward|remove)/.test(sel)) { this.stats.ignored++; return; }
      const hostsPart = cos[1].trim();
      const targets = hostsPart ? hostsPart.split(',').map((h) => h.trim().toLowerCase()).filter((h) => h && !h.startsWith('~')) : ['*'];
      for (const t of targets) {
        if (!this.cosmetic.has(t)) this.cosmetic.set(t, []);
        this.cosmetic.get(t).push(sel);
      }
      this.stats.cosmetic++; return;
    }
    if (line.includes('#@#') || line.includes('##+js') || line.includes('#$#')) { this.stats.ignored++; return; }
    let exception = false;
    if (line.startsWith('@@')) { exception = true; line = line.slice(2); }
    // options
    let options = null;
    const dollar = line.lastIndexOf('$');
    if (dollar > 0 && !line.startsWith('/')) {
      const optStr = line.slice(dollar + 1); line = line.slice(0, dollar);
      options = { types: null, thirdParty: null, domains: null, negDomains: null };
      for (const opt of optStr.split(',')) {
        const o = opt.trim().toLowerCase();
        if (!o) continue;
        if (o.startsWith('domain=')) {
          options.domains = []; options.negDomains = [];
          for (const d of o.slice(7).split('|')) (d.startsWith('~') ? options.negDomains : options.domains).push(d.replace(/^~/, ''));
        } else if (o === 'third-party' || o === '3p') options.thirdParty = true;
        else if (o === '~third-party' || o === 'first-party' || o === '1p') options.thirdParty = false;
        else if (RESOURCE_TYPES[o]) { (options.types = options.types || new Set()).add(RESOURCE_TYPES[o]); }
        else if (['important', 'match-case', 'genericblock', 'generichide', 'elemhide'].includes(o)) { /* tolerated */ }
        else { this.stats.ignored++; return; } // unknown/unsupported option -> drop, never misapply
      }
    }
    const rule = { raw: (exception ? '@@' : '') + line, source, options };
    // regex rule /.../ 
    if (line.length > 2 && line.startsWith('/') && line.endsWith('/')) {
      const entry = { re: new RegExp(line.slice(1, -1), 'i'), rule, token: null };
      (exception ? this.exceptions : this.urlRules).push(entry);
      if (exception) this.stats.exceptions++;
      return;
    }
    // domain-anchored ||host[/path]
    const dom = line.match(/^\|\|([a-z0-9.*-]+)(.*)$/i);
    if (dom) {
      const hostPat = dom[1].toLowerCase().replace(/^\*\./, '');
      const rest = dom[2] || '';
      const pureHost = rest === '' || rest === '^' || rest === '^$' ;
      if (pureHost && !hostPat.includes('*')) {
        if (exception) { this.exceptions.push({ host: hostPat, rule }); this.stats.exceptions++; }
        else this._pushDomain(hostPat, rule);
        return;
      }
      // host + path: regex over scheme://(sub.)host + rest
      const hostRe = hostPat.split('*').map((s) => s.replace(/[.+?()|[\]{}]/g, '\\$&')).join('[^/]*');
      const pathRe = patternToRegExp(rest.replace(/^\^/, '(?:[^a-zA-Z0-9_\\-.]|$)') === rest ? rest : rest, false).source;
      const re = new RegExp(`^[a-z][a-z0-9+.-]*://(?:[^/]*\\.)?${hostRe}${rest === '^' ? '(?:[^a-zA-Z0-9_\\-.]|$)' : pathRe}`, 'i');
      (exception ? this.exceptions : this.urlRules).push({ re, rule, token: literalToken(hostPat) });
      if (exception) this.stats.exceptions++;
      return;
    }
    // start-anchored |url  or plain pattern
    const anchored = line.startsWith('|');
    const pat = anchored ? line.slice(1) : line;
    if (!pat) { this.stats.ignored++; return; }
    const entry = { re: patternToRegExp(pat, anchored), rule, token: literalToken(pat) };
    (exception ? this.exceptions : this.urlRules).push(entry);
    if (exception) this.stats.exceptions++;
  }
  _optionsMatch(options, url, pageUrl, resourceType) {
    if (!options) return true;
    if (options.types && resourceType && !options.types.has(resourceType)) return false;
    const pageHost = hostOf(pageUrl || '');
    if (options.thirdParty !== null && pageHost) {
      const third = registrable(hostOf(url)) !== registrable(pageHost);
      if (third !== options.thirdParty) return false;
    }
    if (options.domains && options.domains.length) {
      if (!options.domains.some((d) => pageHost === d || pageHost.endsWith('.' + d))) return false;
    }
    if (options.negDomains && options.negDomains.some((d) => pageHost === d || pageHost.endsWith('.' + d))) return false;
    return true;
  }
  /** @returns {{blocked:boolean, rule?:string, exception?:string}} */
  shouldBlock(url, { pageUrl = '', resourceType = '' } = {}) {
    const host = hostOf(url);
    if (!host) return { blocked: false };
    // exceptions first (host exceptions still respect $options)
    const lowerUrl = url.toLowerCase();
    for (const e of this.exceptions) {
      if (e.host) {
        if ((host === e.host || host.endsWith('.' + e.host)) &&
            this._optionsMatch(e.rule.options, url, pageUrl, resourceType))
          return { blocked: false, exception: e.rule.raw };
      } else if (e.re && (!e.token || lowerUrl.includes(e.token)) && e.re.test(url) &&
          this._optionsMatch(e.rule.options, url, pageUrl, resourceType)) {
        return { blocked: false, exception: e.rule.raw };
      }
    }
    let h = host;
    while (h.includes('.')) {
      const rules = this.domainRules.get(h);
      if (rules) for (const r of rules)
        if (this._optionsMatch(r.options, url, pageUrl, resourceType)) return { blocked: true, rule: r.raw };
      h = h.split('.').slice(1).join('.');
    }
    for (const e of this.urlRules) {
      if ((!e.token || lowerUrl.includes(e.token)) && e.re.test(url) && this._optionsMatch(e.rule.options, url, pageUrl, resourceType))
        return { blocked: true, rule: e.rule.raw };
    }
    return { blocked: false };
  }
  cosmeticSelectors(pageUrl) {
    const host = hostOf(pageUrl); const out = [...(this.cosmetic.get('*') || [])];
    let h = host;
    while (h.includes('.')) { out.push(...(this.cosmetic.get(h) || [])); h = h.split('.').slice(1).join('.'); }
    return [...new Set(out)].slice(0, 2000);
  }
  get size() { let n = this.urlRules.length + this.exceptions.length; for (const v of this.domainRules.values()) n += v.length; return n; }
}

/** Small seed so blocking works before/without list downloads. Hosts only. */
const SEED_HOSTS = [
  'doubleclick.net','googlesyndication.com','googleadservices.com','google-analytics.com',
  'googletagmanager.com','connect.facebook.net','graph.facebook.com','ads.yahoo.com',
  'amazon-adsystem.com','adnxs.com','criteo.com','criteo.net','taboola.com','outbrain.com',
  'scorecardresearch.com','quantserve.com','hotjar.com','fullstory.com','mixpanel.com',
  'segment.io','amplitude.com','sentry.io','newrelic.com','nr-data.net','clarity.ms',
  'bat.bing.com','ads.linkedin.com','snap.licdn.com','analytics.twitter.com','ads-twitter.com',
  'tiktok.com'.replace('tiktok','analytics.tiktok'), // analytics.tiktok.com only, not the site
  'mc.yandex.ru','counter.yadro.ru','adservice.google.com','pagead2.googlesyndication.com',
  'fundingchoicesmessages.google.com','cookiebot.com','onetrust.com','quantcast.com',
  'pubmatic.com','rubiconproject.com','openx.net','casalemedia.com','smartadserver.com',
  'teads.tv','sharethrough.com','indexww.com','33across.com','yieldmo.com','gumgum.com',
];
const DEFAULT_LISTS = [
  { name: 'EasyList', urls: ['https://easylist-downloads.adblockplus.org/easylist.txt', 'https://easylist.to/easylist/easylist.txt'] },
  { name: 'EasyPrivacy', urls: ['https://easylist-downloads.adblockplus.org/easyprivacy.txt', 'https://easylist.to/easylist/easyprivacy.txt'] },
  { name: 'uBlock filters', url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt' },
  { name: 'uBlock badware', url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt' },
  { name: 'Peter Lowe', url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0' },
];

/* ------------------------------------------------------------- SSRF guard */
function assertUrlAllowed(urlStr, { allowPrivate = process.env.BROWSER_ALLOW_PRIVATE === '1' } = {}) {
  let u; try { u = new URL(urlStr); } catch { throw new Error(`Invalid URL: ${urlStr}`); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error(`Blocked protocol: ${u.protocol}`);
  const h = u.hostname.toLowerCase();
  if (h === 'metadata.google.internal' || h === '169.254.169.254' || h === 'fd00:ec2::254')
    throw new Error('Blocked: cloud metadata endpoint');
  if (!allowPrivate) {
    const priv = h === 'localhost' || h.endsWith('.local') || h === '::1' ||
      /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h);
    if (priv) throw new Error(`Blocked private/local target ${h} (set BROWSER_ALLOW_PRIVATE=1 on your own VPS to allow)`);
  }
  return u;
}

/* --------------------------------------------------- fallback: fetch+read */
function stripHtml(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
}
async function fetchReadable(urlStr, { timeoutMs = 20000, maxChars = 30000, userAgent } = {}) {
  assertUrlAllowed(urlStr);
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(urlStr, { signal: ctrl.signal, redirect: 'follow',
      headers: { 'user-agent': userAgent || DEFAULT_UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
    const html = await res.text();
    let title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || '';
    let text = ''; let byline = null;
    try { // Readability + JSDOM if present (they are in package.json)
      const { JSDOM } = require('jsdom');
      const { Readability } = require('@mozilla/readability');
      const dom = new JSDOM(html, { url: res.url || urlStr });
      const article = new Readability(dom.window.document).parse();
      if (article && article.textContent && article.textContent.trim().length > 200) {
        text = article.textContent.replace(/\s+\n/g, '\n').trim();
        title = article.title || title; byline = article.byline || null;
      }
    } catch { /* fall through to strip */ }
    if (!text) text = stripHtml(html);
    const links = [...html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .slice(0, 200).map((m) => { try { return { href: new URL(m[1], res.url || urlStr).href, text: stripHtml(m[2]).slice(0, 120) }; } catch { return null; } })
      .filter(Boolean);
    return { url: res.url || urlStr, status: res.status, title, byline,
      text: text.slice(0, maxChars), truncated: text.length > maxChars, links, via: 'fetch+readability' };
  } finally { clearTimeout(t); }
}

const DEFAULT_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ---------------------------------------------------------- BrowserManager */
const SENSITIVE_RE = /(pay|checkout|purchase|buy now|place order|confirm order|sign in|log in|login|submit|send|transfer|delete account)/i;

class BrowserManager {
  /**
   * @param {object} [opts]
   * @param {string} [opts.chromiumPath] default env CHROMIUM_PATH/CHROME_BIN/PUPPETEER_EXECUTABLE_PATH or /usr/bin/chromium
   * @param {string} [opts.wsEndpoint]   connect to remote CDP (Steel/Browserless/self-host) instead of launching; env BROWSER_WS_ENDPOINT
   * @param {string} [opts.dataDir]      downloads + filter cache root (default env WORKSPACE_DIR or ./data)/browser
   * @param {number} [opts.maxTabs=6]    global tab cap (4GB VPS: keep <=8)
   * @param {number} [opts.idleMs=300000] close browser after idle
   * @param {boolean} [opts.adblock=true]
   * @param {boolean} [opts.blockMedia=false] block image/media/font for speed+RAM
   * @param {Function} [opts.approve]    async ({action, chatId, url, detail}) => boolean
   * @param {Array} [opts.filterLists]   [{name,url}] default DEFAULT_LISTS
   */
  constructor(opts = {}) {
    this.opts = {
      chromiumPath: opts.chromiumPath || process.env.CHROMIUM_PATH || process.env.CHROME_BIN ||
        process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium',
      wsEndpoint: opts.wsEndpoint || process.env.BROWSER_WS_ENDPOINT || process.env.BROWSER_CDP_URL || '',
      dataDir: opts.dataDir || path.join(process.env.WORKSPACE_DIR || path.join(process.cwd(), 'data'), 'browser'),
      maxTabs: opts.maxTabs || Number(process.env.BROWSER_MAX_TABS || 6),
      idleMs: opts.idleMs ?? 5 * 60 * 1000,
      adblock: opts.adblock !== false && process.env.BROWSER_ADBLOCK !== '0',
      blockMedia: !!opts.blockMedia,
      approve: opts.approve || null,
      filterLists: opts.filterLists || DEFAULT_LISTS,
      userAgent: opts.userAgent || process.env.BROWSER_UA || DEFAULT_UA,
      viewport: opts.viewport || { width: 1365, height: 900 },
      locale: opts.locale || process.env.BROWSER_LOCALE || 'en-NG',
      timezone: opts.timezone || process.env.BROWSER_TZ || 'Africa/Lagos',
    };
    this.browser = null; this.launching = null;
    this.chats = new Map(); // chatId -> {context, tabs:Map<tabId,tab>, downloads:[]}
    this.filters = new FilterEngine();
    this.filters.addList(SEED_HOSTS.map((h) => `||${h}^`).join('\n'), 'seed');
    this.filtersLoaded = false; this.blockedTotal = 0; this.idleTimer = null;
  }

  status() {
    let tabs = 0; for (const c of this.chats.values()) tabs += c.tabs.size;
    return { running: !!this.browser, mode: this.opts.wsEndpoint ? 'remote-cdp' : 'local-chromium',
      chromiumPath: this.opts.chromiumPath, chromiumExists: fs.existsSync(this.opts.chromiumPath),
      chats: this.chats.size, tabs, maxTabs: this.opts.maxTabs,
      adblock: this.opts.adblock, filterRules: this.filters.size,
      filterStats: this.filters.stats, listsLoaded: this.filtersLoaded, blockedTotal: this.blockedTotal };
  }

  /** Download + cache filter lists (24h). Never throws — seed list remains. */
  async loadFilterLists({ force = false } = {}) {
    if (this.filtersLoaded && !force) return this.filters.stats;
    const cacheDir = path.join(this.opts.dataDir, 'filterlists');
    try { fs.mkdirSync(cacheDir, { recursive: true }); } catch {}
    for (const list of this.opts.filterLists) {
      const file = path.join(cacheDir, safeId(list.name) + '.txt');
      let text = null;
      try {
        const st = fs.statSync(file);
        if (!force && now() - st.mtimeMs < 24 * 3600 * 1000) text = fs.readFileSync(file, 'utf8');
      } catch {}
      if (!text) {
        for (const url of list.urls || [list.url]) {
          try {
            const res = await fetch(url, { headers: { 'user-agent': this.opts.userAgent },
              signal: AbortSignal.timeout(30000) });
            if (res.ok) { text = await res.text(); try { fs.writeFileSync(file, text); } catch {} break; }
          } catch { /* try next mirror */ }
        }
        if (!text) { try { text = fs.readFileSync(file, 'utf8'); } catch {} }
      }
      if (text) this.filters.addList(text, list.name);
    }
    this.filtersLoaded = true;
    return this.filters.stats;
  }

  async _ensureBrowser() {
    this._touch();
    if (this.browser && this.browser.connected !== false) return this.browser;
    if (this.launching) return this.launching;
    this.launching = (async () => {
      let puppeteer;
      try { puppeteer = require('puppeteer-core'); }
      catch { throw new BrowserUnavailableError('puppeteer-core not installed'); }
      if (this.opts.adblock) this.loadFilterLists().catch(() => {}); // async, seed covers meanwhile
      if (this.opts.wsEndpoint) {
        this.browser = await puppeteer.connect({ browserWSEndpoint: this.opts.wsEndpoint, defaultViewport: this.opts.viewport });
      } else {
        if (!fs.existsSync(this.opts.chromiumPath))
          throw new BrowserUnavailableError(`Chromium not found at ${this.opts.chromiumPath} — install chromium or set CHROMIUM_PATH / BROWSER_WS_ENDPOINT. Fallback fetch+readability still works via readUrl().`);
        this.browser = await puppeteer.launch({
          executablePath: this.opts.chromiumPath, headless: true,
          defaultViewport: this.opts.viewport,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
            '--disable-gpu', '--no-first-run', '--disable-extensions',
            '--disable-background-networking', '--mute-audio',
            '--disable-blink-features=AutomationControlled',
            `--lang=${this.opts.locale}`, '--window-size=1365,900'],
        });
      }
      this.browser.on('disconnected', () => { this.browser = null; this.chats.clear(); });
      return this.browser;
    })();
    try { return await this.launching; } finally { this.launching = null; }
  }
  _touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.opts.idleMs > 0) this.idleTimer = setTimeout(() => this.close().catch(() => {}), this.opts.idleMs);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  async _chat(chatId) {
    const id = safeId(chatId);
    if (this.chats.has(id)) return this.chats.get(id);
    const browser = await this._ensureBrowser();
    const context = await browser.createBrowserContext(); // isolated cookies/storage
    const downloadDir = path.join(this.opts.dataDir, 'downloads', id);
    fs.mkdirSync(downloadDir, { recursive: true });
    const chat = { id, context, tabs: new Map(), downloadDir, downloads: [], createdAt: now() };
    this.chats.set(id, chat);
    return chat;
  }
  _tabCount() { let n = 0; for (const c of this.chats.values()) n += c.tabs.size; return n; }

  async openTab(chatId, url) {
    const chat = await this._chat(chatId);
    if (this._tabCount() >= this.opts.maxTabs)
      throw new Error(`Tab limit reached (${this.opts.maxTabs}) — close a tab first (RAM guard for 4GB VPS)`);
    const page = await chat.context.newPage();
    const tabId = crypto.randomBytes(4).toString('hex');
    const tab = { id: tabId, page, chatId: chat.id, blocked: 0, createdAt: now(), console: [] };
    chat.tabs.set(tabId, tab);
    await this._setupPage(tab);
    if (url) await this.navigate(chatId, tabId, url);
    return { tabId, url: page.url(), title: await page.title().catch(() => '') };
  }
  async _setupPage(tab) {
    const { page } = tab;
    await page.setUserAgent(this.opts.userAgent);
    await page.setViewport(this.opts.viewport);
    try { await page.emulateTimezone(this.opts.timezone); } catch {}
    try { await page.setExtraHTTPHeaders({ 'Accept-Language': `${this.opts.locale},en;q=0.9` }); } catch {}
    // Mild, honest fingerprint hygiene: normal UA (no HeadlessChrome), normal
    // viewport/locale. NOT a bot-detection bypass / captcha solver.
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'languages', { get: () => ['en-NG', 'en'] });
    }).catch(() => {});
    page.on('console', (m) => { tab.console.push(m.text().slice(0, 300)); if (tab.console.length > 50) tab.console.shift(); });
    page.on('dialog', async (d) => { tab.lastDialog = { type: d.type(), message: d.message() }; await d.dismiss().catch(() => {}); });
    // downloads -> per-chat dir
    try {
      const client = await page.createCDPSession();
      await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: this.chats.get(tab.chatId).downloadDir }).catch(() => {});
      tab.cdp = client;
    } catch {}
    // ad/tracker + optional media blocking via request interception.
    // NOTE: interception disables HTTP cache in Chromium — acceptable tradeoff.
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      try {
        const url = req.url(); const type = req.resourceType();
        if (/^(data|blob|about):/.test(url)) return req.continue();
        if (this.opts.blockMedia && ['image', 'media', 'font'].includes(type)) { tab.blocked++; this.blockedTotal++; return req.abort('blockedbyclient'); }
        if (this.opts.adblock && type !== 'document') {
          const verdict = this.filters.shouldBlock(url, { pageUrl: page.url(), resourceType: type });
          if (verdict.blocked) { tab.blocked++; this.blockedTotal++; tab.lastBlocked = verdict; return req.abort('blockedbyclient'); }
        }
        return req.continue();
      } catch { try { return req.continue(); } catch {} }
    });
  }
  _getTab(chatId, tabId) {
    const chat = this.chats.get(safeId(chatId));
    if (!chat) throw new Error(`No browser session for chat ${chatId} — open a tab first`);
    const tab = tabId ? chat.tabs.get(tabId) : [...chat.tabs.values()].at(-1);
    if (!tab) throw new Error(`No tab ${tabId || '(any)'} for chat ${chatId}`);
    this._touch(); return tab;
  }
  listTabs(chatId) {
    const chat = this.chats.get(safeId(chatId));
    if (!chat) return [];
    return [...chat.tabs.values()].map((t) => ({ tabId: t.id, url: t.page.url(), blocked: t.blocked }));
  }
  async closeTab(chatId, tabId) {
    const tab = this._getTab(chatId, tabId);
    await tab.page.close().catch(() => {});
    this.chats.get(tab.chatId).tabs.delete(tab.id);
    return { closed: tab.id };
  }
  async closeChat(chatId) {
    const chat = this.chats.get(safeId(chatId));
    if (!chat) return { closed: false };
    await chat.context.close().catch(() => {});
    this.chats.delete(chat.id);
    return { closed: true, chatId: chat.id };
  }
  async close() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    for (const id of [...this.chats.keys()]) await this.closeChat(id).catch(() => {});
    if (this.browser) { await this.browser.close().catch(() => {}); this.browser = null; }
  }

  async navigate(chatId, tabId, url, { waitUntil = 'domcontentloaded', timeoutMs = 45000 } = {}) {
    assertUrlAllowed(url);
    const tab = this._getTab(chatId, tabId);
    const res = await tab.page.goto(url, { waitUntil, timeout: timeoutMs });
    await this._applyCosmetic(tab).catch(() => {});
    return { tabId: tab.id, url: tab.page.url(), status: res ? res.status() : null,
      title: await tab.page.title().catch(() => ''), blocked: tab.blocked };
  }
  async _applyCosmetic(tab) {
    if (!this.opts.adblock) return;
    const sels = this.filters.cosmeticSelectors(tab.page.url());
    if (!sels.length) return;
    await tab.page.addStyleTag({ content: sels.map((s) => `${s}{display:none!important}`).join('\n') }).catch(() => {});
  }
  async back(chatId, tabId) { const t = this._getTab(chatId, tabId); await t.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); return { url: t.page.url() }; }
  async reload(chatId, tabId) { const t = this._getTab(chatId, tabId); await t.page.reload({ waitUntil: 'domcontentloaded' }); return { url: t.page.url() }; }

  async _approve(action, chatId, tab, detail) {
    if (!this.opts.approve) throw new ApprovalRequiredError(action, detail);
    const ok = await this.opts.approve({ action, chatId, url: tab ? tab.page.url() : '', detail });
    if (!ok) throw new ApprovalRequiredError(action, 'denied by approver: ' + detail);
  }
  /** Click by CSS selector, visible text, or a11y ref index from snapshot(). */
  async click(chatId, tabId, { selector, text, ref } = {}) {
    const tab = this._getTab(chatId, tabId); const page = tab.page;
    let label = selector || text || `ref:${ref}`;
    if (ref !== undefined && tab.refs && tab.refs[ref]) { selector = tab.refs[ref].selector; label = tab.refs[ref].name || selector; }
    if (SENSITIVE_RE.test(String(label))) await this._approve('click-sensitive', chatId, tab, String(label));
    if (selector) {
      await page.waitForSelector(selector, { timeout: 10000, visible: true });
      await Promise.allSettled([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8000 }), page.click(selector)]);
    } else if (text) {
      const clicked = await page.evaluate((txt) => {
        const els = [...document.querySelectorAll('a,button,[role=button],input[type=submit],input[type=button]')];
        const el = els.find((e) => (e.innerText || e.value || '').trim().toLowerCase().includes(txt.toLowerCase()));
        if (!el) return false; el.scrollIntoView(); el.click(); return true;
      }, text);
      if (!clicked) throw new Error(`No clickable element with text "${text}"`);
      await sleep(600);
    } else throw new Error('click needs selector, text, or ref');
    await this._applyCosmetic(tab).catch(() => {});
    return { url: page.url(), title: await page.title().catch(() => '') };
  }
  /** Fill fields: [{selector|label|name, value, type?}]. Password => approval. */
  async fill(chatId, tabId, fields) {
    const tab = this._getTab(chatId, tabId); const page = tab.page;
    for (const f of fields) {
      const isPassword = f.type === 'password' || /pass/i.test(f.selector || f.name || f.label || '');
      if (isPassword) await this._approve('fill-password', chatId, tab, f.selector || f.name || f.label);
      const sel = f.selector || (f.name ? `[name="${f.name}"]` : null);
      if (sel) {
        await page.waitForSelector(sel, { timeout: 10000, visible: true });
        await page.click(sel, { clickCount: 3 }).catch(() => {});
        await page.type(sel, String(f.value), { delay: 15 });
      } else if (f.label) {
        const ok = await page.evaluate(({ label, value }) => {
          const lab = [...document.querySelectorAll('label')].find((l) => l.innerText.toLowerCase().includes(label.toLowerCase()));
          const input = lab && (lab.htmlFor ? document.getElementById(lab.htmlFor) : lab.querySelector('input,textarea,select'));
          if (!input) return false;
          input.focus(); input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }, f);
        if (!ok) throw new Error(`No field labelled "${f.label}"`);
      } else throw new Error('field needs selector, name, or label');
    }
    return { filled: fields.length, url: page.url() };
  }
  async type(chatId, tabId, selector, text, { pressEnter = false } = {}) {
    const r = await this.fill(chatId, tabId, [{ selector, value: text }]);
    if (pressEnter) { const t = this._getTab(chatId, tabId); await t.page.keyboard.press('Enter'); await sleep(800); }
    return r;
  }
  /** Submit a form — ALWAYS approval-gated. */
  async submit(chatId, tabId, selector) {
    const tab = this._getTab(chatId, tabId);
    await this._approve('form-submit', chatId, tab, selector || 'form');
    const page = tab.page;
    if (selector) {
      await Promise.allSettled([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }), page.click(selector)]);
    } else {
      await page.evaluate(() => { const f = document.querySelector('form'); if (f) f.requestSubmit ? f.requestSubmit() : f.submit(); });
      await sleep(1000);
    }
    return { url: page.url(), title: await page.title().catch(() => '') };
  }
  async pressKey(chatId, tabId, key) { const t = this._getTab(chatId, tabId); await t.page.keyboard.press(key); await sleep(300); return { url: t.page.url() }; }
  async scroll(chatId, tabId, { y = 800, selector } = {}) {
    const t = this._getTab(chatId, tabId);
    await t.page.evaluate(({ y, selector }) => selector ? document.querySelector(selector)?.scrollIntoView() : window.scrollBy(0, y), { y, selector });
    await sleep(300); return { url: t.page.url() };
  }
  async waitFor(chatId, tabId, { selector, text, timeoutMs = 15000 } = {}) {
    const t = this._getTab(chatId, tabId);
    if (selector) await t.page.waitForSelector(selector, { timeout: timeoutMs });
    else if (text) await t.page.waitForFunction((x) => document.body.innerText.includes(x), { timeout: timeoutMs }, text);
    else await sleep(Math.min(timeoutMs, 5000));
    return { url: t.page.url() };
  }
  async evaluate(chatId, tabId, fnSource) {
    const t = this._getTab(chatId, tabId);
    // Caller is the agent core (trusted code path), page context is sandboxed by Chromium.
    return t.page.evaluate(`(${fnSource})()`);
  }

  async screenshot(chatId, tabId, { fullPage = false, format = 'png', saveTo } = {}) {
    const tab = this._getTab(chatId, tabId);
    const buf = Buffer.from(await tab.page.screenshot({ fullPage, type: format === 'jpeg' ? 'jpeg' : 'png', quality: format === 'jpeg' ? 80 : undefined }));
    if (saveTo) { fs.mkdirSync(path.dirname(saveTo), { recursive: true }); fs.writeFileSync(saveTo, buf); return { path: saveTo, bytes: buf.length }; }
    return { base64: buf.toString('base64'), mime: `image/${format}`, bytes: buf.length };
  }
  async pdf(chatId, tabId, saveTo) {
    const tab = this._getTab(chatId, tabId);
    const buf = Buffer.from(await tab.page.pdf({ format: 'A4', printBackground: true }));
    if (saveTo) { fs.mkdirSync(path.dirname(saveTo), { recursive: true }); fs.writeFileSync(saveTo, buf); return { path: saveTo, bytes: buf.length }; }
    return { base64: buf.toString('base64'), mime: 'application/pdf', bytes: buf.length };
  }
  /** DOM text + links + interactive elements (cheap, model-friendly). */
  async domText(chatId, tabId, { maxChars = 30000 } = {}) {
    const tab = this._getTab(chatId, tabId);
    const data = await tab.page.evaluate(() => {
      const clone = document.body ? document.body.cloneNode(true) : null;
      if (clone) clone.querySelectorAll('script,style,noscript,svg,iframe').forEach((e) => e.remove());
      const links = [...document.querySelectorAll('a[href]')].slice(0, 200)
        .map((a) => ({ text: (a.innerText || '').trim().slice(0, 120), href: a.href }));
      const controls = [...document.querySelectorAll('button,input,select,textarea,[role=button]')].slice(0, 100)
        .map((e) => ({ tag: e.tagName.toLowerCase(), type: e.type || '', name: e.name || '',
          label: (e.innerText || e.placeholder || e.getAttribute('aria-label') || e.value || '').trim().slice(0, 80),
          selector: e.id ? '#' + e.id : (e.name ? `${e.tagName.toLowerCase()}[name="${e.name}"]` : e.tagName.toLowerCase()) }));
      return { title: document.title, text: clone ? clone.innerText : '', links, controls };
    });
    return { url: tab.page.url(), title: data.title, text: data.text.slice(0, maxChars),
      truncated: data.text.length > maxChars, links: data.links, controls: data.controls, blocked: tab.blocked, via: 'chromium-dom' };
  }
  /** Accessibility-tree snapshot with numbered refs usable in click({ref}). */
  async snapshot(chatId, tabId, { maxNodes = 400 } = {}) {
    const tab = this._getTab(chatId, tabId);
    let tree = null;
    try { tree = await tab.page.accessibility.snapshot({ interestingOnly: true }); } catch {}
    const lines = []; const refs = {};
    const walk = (node, depth) => {
      if (!node || lines.length >= maxNodes) return;
      const role = node.role || ''; const name = (node.name || '').trim();
      if (role && role !== 'none' && role !== 'generic') {
        let refMark = '';
        if (['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'menuitem', 'tab', 'searchbox'].includes(role)) {
          const idx = Object.keys(refs).length;
          refs[idx] = { role, name, selector: null }; refMark = ` [ref=${idx}]`;
        }
        lines.push(`${'  '.repeat(Math.min(depth, 8))}- ${role}${name ? ` "${name.slice(0, 100)}"` : ''}${node.value ? ` = ${String(node.value).slice(0, 60)}` : ''}${refMark}`);
      }
      for (const c of node.children || []) walk(c, depth + 1);
    };
    walk(tree, 0);
    // Resolve refs to selectors by matching accessible name in DOM (best effort).
    try {
      const resolved = await tab.page.evaluate((items) => items.map(({ name }) => {
        const els = [...document.querySelectorAll('a,button,input,select,textarea,[role=button],[role=link],[role=textbox]')];
        const el = els.find((e) => ((e.innerText || e.getAttribute('aria-label') || e.placeholder || e.value || '').trim().toLowerCase() === String(name).toLowerCase()));
        if (!el) return null;
        return el.id ? '#' + el.id : (el.name ? `${el.tagName.toLowerCase()}[name="${el.name}"]` : null);
      }), Object.values(refs));
      Object.values(refs).forEach((r, i) => { r.selector = resolved[i]; });
    } catch {}
    tab.refs = refs;
    return { url: tab.page.url(), title: await tab.page.title().catch(() => ''),
      snapshot: lines.join('\n'), refs, via: 'chromium-a11y' };
  }
  async cookies(chatId, tabId) { const t = this._getTab(chatId, tabId); return t.page.cookies(); }
  async setCookies(chatId, tabId, cookies) { const t = this._getTab(chatId, tabId); await t.page.setCookie(...cookies); return { set: cookies.length }; }
  async clearStorage(chatId, tabId) {
    const t = this._getTab(chatId, tabId);
    const client = t.cdp || await t.page.createCDPSession();
    await client.send('Network.clearBrowserCookies').catch(() => {});
    await t.page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} }).catch(() => {});
    return { cleared: true };
  }
  /** Wait for a download to appear/finish in the chat's download dir. */
  async waitDownload(chatId, { timeoutMs = 60000 } = {}) {
    const chat = this.chats.get(safeId(chatId));
    if (!chat) throw new Error('No session for chat ' + chatId);
    const before = new Set(fs.readdirSync(chat.downloadDir));
    const start = now();
    while (now() - start < timeoutMs) {
      const files = fs.readdirSync(chat.downloadDir).filter((f) => !before.has(f) && !f.endsWith('.crdownload'));
      if (files.length) {
        const p = path.join(chat.downloadDir, files[0]);
        const s1 = fs.statSync(p).size; await sleep(500);
        if (fs.statSync(p).size === s1) { chat.downloads.push(p); return { path: p, bytes: s1, name: files[0] }; }
      }
      await sleep(500);
    }
    throw new Error('Download timed out');
  }
  listDownloads(chatId) {
    const chat = this.chats.get(safeId(chatId));
    if (!chat) return [];
    return fs.readdirSync(chat.downloadDir).map((f) => ({ name: f, path: path.join(chat.downloadDir, f) }));
  }

  /** Read a URL: real Chromium if available, else fetch+readability. */
  async readUrl(chatId, url, opts = {}) {
    try {
      const { tabId } = await this.openTab(chatId, url);
      try { return opts.mode === 'snapshot' ? await this.snapshot(chatId, tabId) : await this.domText(chatId, tabId, opts); }
      finally { if (!opts.keepTab) await this.closeTab(chatId, tabId).catch(() => {}); }
    } catch (e) {
      if (e.code === 'BROWSER_UNAVAILABLE' || /Chromium not found/.test(e.message))
        return fetchReadable(url, opts);
      throw e;
    }
  }
}

/* --------------------------------------------------------- tool definitions
 * OpenAI-function-calling shape; core can adapt to its own registry.
 * dispatchTool(manager, name, args, {chatId}) executes one call. */
const toolDefinitions = [
  ['browser_open', 'Open a URL in a new tab (ad/tracker blocking on). Returns tabId.', { url: 'string' }, ['url']],
  ['browser_navigate', 'Navigate an existing tab to a URL.', { tabId: 'string', url: 'string' }, ['url']],
  ['browser_read', 'Read current page as clean text + links + controls (DOM mode).', { tabId: 'string' }, []],
  ['browser_snapshot', 'Accessibility-tree snapshot with [ref=N] for clicking/filling.', { tabId: 'string' }, []],
  ['browser_screenshot', 'Screenshot current tab (base64 PNG/JPEG).', { tabId: 'string', fullPage: 'boolean' }, []],
  ['browser_click', 'Click by CSS selector, visible text, or snapshot ref. Sensitive clicks need approval.', { tabId: 'string', selector: 'string', text: 'string', ref: 'number' }, []],
  ['browser_fill', 'Fill form fields [{selector|name|label,value}]. Password fields need approval.', { tabId: 'string', fields: 'array' }, ['fields']],
  ['browser_submit', 'Submit a form. ALWAYS requires user approval.', { tabId: 'string', selector: 'string' }, []],
  ['browser_scroll', 'Scroll page down (y px) or to selector.', { tabId: 'string', y: 'number', selector: 'string' }, []],
  ['browser_wait', 'Wait for selector or text.', { tabId: 'string', selector: 'string', text: 'string' }, []],
  ['browser_tabs', 'List open tabs for this chat.', {}, []],
  ['browser_close_tab', 'Close a tab.', { tabId: 'string' }, []],
  ['browser_fetch', 'Fetch+readability read without Chromium (fast, no JS).', { url: 'string' }, ['url']],
  ['browser_status', 'Browser/adblock status and stats.', {}, []],
].map(([name, description, props, required]) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object',
    properties: Object.fromEntries(Object.entries(props).map(([k, t]) => [k, { type: t }])),
    required } },
}));

async function dispatchTool(manager, name, args = {}, { chatId = 'default' } = {}) {
  switch (name) {
    case 'browser_open': return manager.openTab(chatId, args.url);
    case 'browser_navigate': return manager.navigate(chatId, args.tabId, args.url);
    case 'browser_read': return manager.domText(chatId, args.tabId, args);
    case 'browser_snapshot': return manager.snapshot(chatId, args.tabId, args);
    case 'browser_screenshot': return manager.screenshot(chatId, args.tabId, args);
    case 'browser_click': return manager.click(chatId, args.tabId, args);
    case 'browser_fill': return manager.fill(chatId, args.tabId, args.fields);
    case 'browser_submit': return manager.submit(chatId, args.tabId, args.selector);
    case 'browser_scroll': return manager.scroll(chatId, args.tabId, args);
    case 'browser_wait': return manager.waitFor(chatId, args.tabId, args);
    case 'browser_tabs': return manager.listTabs(chatId);
    case 'browser_close_tab': return manager.closeTab(chatId, args.tabId);
    case 'browser_fetch': return fetchReadable(args.url, args);
    case 'browser_status': return manager.status();
    default: throw new Error(`Unknown browser tool: ${name}`);
  }
}

module.exports = { BrowserManager, FilterEngine, fetchReadable, assertUrlAllowed, stripHtml,
  toolDefinitions, dispatchTool, ApprovalRequiredError, BrowserUnavailableError,
  DEFAULT_LISTS, SEED_HOSTS, DEFAULT_UA };
