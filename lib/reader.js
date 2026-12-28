'use strict';
/**
 * W Agent — deep web/document reader (lib/reader.js)  v5.1
 * Standalone CommonJS. Zero NEW hard dependencies:
 *   Present in package.json and used lazily: @mozilla/readability + jsdom
 *   (article extraction), cheerio (tables/metadata fallback), mammoth
 *   (DOCX), turndown (HTML->Markdown). Every one is optional at runtime:
 *   if a require() fails, a built-in fallback runs instead.
 *   Lazy/optional, NOT in package.json (install to upgrade, see
 *   docs/READER.md): pdf-parse or pdfjs-dist (PDF), xlsx (spreadsheets),
 *   tesseract.js (OCR). Built-in fallbacks cover simple PDFs, XLSX
 *   (shared-strings/sheet XML), EPUB/DOCX (own ZIP reader: store+deflate).
 *
 * Capabilities: URL readability extraction, PDF/EPUB/DOCX/XLSX/CSV text,
 * YouTube caption transcripts (no API key), RSS/Atom, OCR hook
 * (tesseract.js lazy / OCR_API_* env / injected fn), vision screenshot
 * reading hook (injected model callback / VISION_API_* env, OpenAI-compat),
 * table extraction to JSON/CSV, citation mode (source spans + footnotes),
 * chunking for memory/RAG, lite language detection, SSRF guard.
 *
 * Safety: SSRF guard blocks cloud-metadata, loopback, private/LAN and
 * non-http(s) targets (incl. every redirect hop and DNS answers) unless
 * allowPrivate / READER_ALLOW_PRIVATE=1 (own-VPS use). Metadata hosts are
 * blocked even then unless READER_ALLOW_METADATA=1. Size/time caps on all
 * fetches; ZIP entry/count/uncompressed caps (zip-bomb guard); XML
 * DOCTYPE/entity declarations stripped before parsing. Reading a page is
 * not executing it: no scripts run (jsdom without runScripts).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const dns = require('dns').promises;
const net = require('net');

class ReaderError extends Error {
  constructor(msg, opts = {}) { super(msg); this.name = 'ReaderError'; this.code = opts.code || 'reader_error'; if (opts.cause) this.cause = opts.cause; }
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const clamp = (n, lo, hi, dflt) => { n = Number(n); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };
function lazyRequire(name) { try { return require(name); } catch { return null; } }
function cleanText(s) {
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', deg: '°', middot: '·', laquo: '«', raquo: '»' };
function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCp(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCp(parseInt(d, 10)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (m, n) => (n in NAMED_ENTITIES ? NAMED_ENTITIES[n] : m));
}
function safeCp(n) { try { return (n > 0 && n <= 0x10ffff) ? String.fromCodePoint(n) : ''; } catch { return ''; } }
function stripTags(html) {
  return cleanText(decodeEntities(String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|form|nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')));
}
function wordCount(s) { const m = String(s || '').match(/\S+/g); return m ? m.length : 0; }
function readingMinutes(s) { return Math.max(1, Math.round(wordCount(s) / 220)); }

/* ---------------------------------------------------------------- SSRF */
const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata.google', 'instance-data']);
function isPrivateIp(ip) {
  if (!net.isIP(ip)) return false;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) || a >= 240;
  }
  const v = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (v === '::1' || v === '::') return true;
  if (v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb')) return true; // link-local
  if (/^f[cd]/.test(v)) return true; // unique-local
  const mapped = v.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return false;
}
function isMetadataIp(ip) { return ip === '169.254.169.254' || ip === 'fd00:ec2::254' || ip === '100.100.100.200'; }
/**
 * Validate a URL for fetching. Sync checks always; DNS check async unless
 * opts.skipDns (tests / injected fetch). Throws ReaderError code 'ssrf_blocked'.
 */
async function assertUrlAllowed(rawUrl, opts = {}) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new ReaderError(`Invalid URL: ${rawUrl}`, { code: 'bad_url' }); }
  if (!/^https?:$/.test(u.protocol)) throw new ReaderError(`Blocked protocol: ${u.protocol}`, { code: 'ssrf_blocked' });
  if (u.username || u.password) throw new ReaderError('URLs with embedded credentials are blocked', { code: 'ssrf_blocked' });
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const allowPrivate = opts.allowPrivate ?? (process.env.READER_ALLOW_PRIVATE === '1');
  const allowMetadata = opts.allowMetadata ?? (process.env.READER_ALLOW_METADATA === '1');
  if ((METADATA_HOSTS.has(host) || isMetadataIp(host)) && !allowMetadata)
    throw new ReaderError(`Blocked cloud-metadata target: ${host}`, { code: 'ssrf_blocked' });
  if (!allowPrivate) {
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa'))
      throw new ReaderError(`Blocked local hostname: ${host}`, { code: 'ssrf_blocked' });
    if (net.isIP(host) && isPrivateIp(host))
      throw new ReaderError(`Blocked private/loopback IP: ${host}`, { code: 'ssrf_blocked' });
    if (!net.isIP(host) && !opts.skipDns) {
      let addrs = [];
      try { addrs = await dns.lookup(host, { all: true, verbatim: true }); }
      catch (e) { throw new ReaderError(`DNS lookup failed for ${host}: ${e.message}`, { code: 'dns_failed', cause: e }); }
      for (const a of addrs) {
        if ((isMetadataIp(a.address) && !allowMetadata) || isPrivateIp(a.address))
          throw new ReaderError(`Blocked: ${host} resolves to private/metadata IP ${a.address}`, { code: 'ssrf_blocked' });
      }
    }
  }
  return u;
}

/* ---------------------------------------------------------------- fetch */
const DEFAULT_UA = 'Mozilla/5.0 (compatible; WAgentReader/5.1; +https://example.invalid/w-agent) AppleWebKit/537.36 Chrome/124 Safari/537.36';
/**
 * SSRF-guarded fetch with manual redirects (each hop re-validated),
 * timeout and byte cap. opts.fetchFn injectable for tests.
 * Returns { buffer, text(), url (final), status, contentType, headers }.
 */
async function fetchGuarded(rawUrl, opts = {}) {
  const maxBytes = clamp(opts.maxBytes, 1024, 200 * 1024 * 1024, 25 * 1024 * 1024);
  const timeoutMs = clamp(opts.timeoutMs, 1000, 120000, 30000);
  const fetchFn = opts.fetchFn || globalThis.fetch;
  if (!fetchFn) throw new ReaderError('No fetch available (Node >=18 required)', { code: 'no_fetch' });
  let url = String(rawUrl);
  for (let hop = 0; hop <= 5; hop++) {
    await assertUrlAllowed(url, opts);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchFn(url, {
        method: opts.method || 'GET', redirect: 'manual', signal: ctrl.signal,
        headers: { 'user-agent': opts.userAgent || DEFAULT_UA, accept: opts.accept || '*/*', 'accept-language': opts.acceptLanguage || 'en;q=0.9,*;q=0.5', ...(opts.headers || {}) },
        body: opts.body,
      });
    } catch (e) {
      clearTimeout(timer);
      throw new ReaderError(`Fetch failed for ${url}: ${e.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : e.message}`, { code: 'fetch_failed', cause: e });
    }
    clearTimeout(timer);
    const status = res.status;
    const location = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : null;
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      if (hop === 5) throw new ReaderError('Too many redirects', { code: 'fetch_failed' });
      url = new URL(location, url).toString();
      continue;
    }
    if (status < 200 || status >= 300) throw new ReaderError(`HTTP ${status} for ${url}`, { code: 'http_error' });
    const declared = Number(res.headers && res.headers.get && res.headers.get('content-length'));
    if (declared && declared > maxBytes) throw new ReaderError(`Response too large (${declared} > ${maxBytes} bytes)`, { code: 'too_large' });
    let buffer;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader(); const chunks = []; let total = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > maxBytes) { try { await reader.cancel(); } catch {} throw new ReaderError(`Response exceeded ${maxBytes} bytes`, { code: 'too_large' }); } chunks.push(Buffer.from(value)); }
      buffer = Buffer.concat(chunks);
    } else if (typeof res.arrayBuffer === 'function') {
      buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > maxBytes) throw new ReaderError(`Response exceeded ${maxBytes} bytes`, { code: 'too_large' });
    } else if (typeof res.text === 'function') buffer = Buffer.from(await res.text());
    else throw new ReaderError('Unreadable fetch response', { code: 'fetch_failed' });
    const contentType = ((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
    return { buffer, text: () => buffer.toString('utf8'), url, status, contentType, headers: res.headers };
  }
  throw new ReaderError('Too many redirects', { code: 'fetch_failed' });
}

/* ------------------------------------------------------------- ZIP (own) */
/** Minimal ZIP reader (store + deflate). Zip-bomb caps enforced. */
function unzip(buffer, opts = {}) {
  const maxEntries = clamp(opts.maxEntries, 1, 10000, 2000);
  const maxTotal = clamp(opts.maxUncompressedBytes, 1, 1024 * 1024 * 1024, 200 * 1024 * 1024);
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ReaderError('Not a ZIP file (no end-of-central-directory)', { code: 'bad_zip' });
  const count = buf.readUInt16LE(eocd + 10);
  if (count > maxEntries) throw new ReaderError(`ZIP has ${count} entries (cap ${maxEntries})`, { code: 'too_large' });
  let off = buf.readUInt32LE(eocd + 16);
  const files = new Map(); let total = 0;
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const rawSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    off += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    total += rawSize;
    if (total > maxTotal) throw new ReaderError(`ZIP uncompressed size exceeds cap ${maxTotal}`, { code: 'too_large' });
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) { try { data = zlib.inflateRawSync(comp, { maxOutputLength: maxTotal }); } catch (e) { throw new ReaderError(`ZIP inflate failed for ${name}: ${e.message}`, { code: 'bad_zip' }); } }
    else continue; // unsupported method (bzip2/lzma): skip entry
    files.set(name.replace(/\\/g, '/'), data);
  }
  return files;
}
/* XML helpers: strip DOCTYPE/entities first (XXE / billion-laughs guard). */
function safeXml(s) {
  return String(s || '').replace(/<!DOCTYPE[\s\S]*?(\[[\s\S]*?\])?>/gi, '').replace(/<!ENTITY[\s\S]*?>/gi, '');
}
function xmlAttr(tag, name) {
  const m = String(tag).match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  return m ? decodeEntities(m[1] ?? m[2] ?? '') : null;
}
function xmlInner(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i');
  const m = String(xml).match(re);
  if (!m) return null;
  const cdata = m[1].match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  return cleanText(decodeEntities(cdata ? cdata[1] : m[1].replace(/<[^>]+>/g, ' ')));
}

/* -------------------------------------------------------- HTML reading */
function htmlMetadata(html, baseUrl) {
  const meta = {};
  const grab = (re) => { const m = html.match(re); return m ? decodeEntities(m[1]).trim() : null; };
  meta.title = grab(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const metaTag = (key, attr = 'name') => {
    const re = new RegExp(`<meta[^>]+${attr}\\s*=\\s*["']${key}["'][^>]*>`, 'i');
    const m = html.match(re); return m ? xmlAttr(m[0], 'content') : null;
  };
  meta.description = metaTag('description') || metaTag('og:description', 'property');
  meta.author = metaTag('author') || metaTag('article:author', 'property');
  meta.publishedAt = metaTag('article:published_time', 'property') || metaTag('date') || metaTag('DC.date');
  meta.siteName = metaTag('og:site_name', 'property');
  meta.image = metaTag('og:image', 'property');
  meta.lang = grab(/<html[^>]+lang\s*=\s*["']([^"']+)["']/i);
  const canon = html.match(/<link[^>]+rel\s*=\s*["']canonical["'][^>]*>/i);
  meta.canonical = canon ? xmlAttr(canon[0], 'href') : null;
  if (baseUrl) { try { if (meta.canonical) meta.canonical = new URL(meta.canonical, baseUrl).toString(); if (meta.image) meta.image = new URL(meta.image, baseUrl).toString(); } catch {} }
  // JSON-LD (first Article-ish block, best effort)
  const ld = html.match(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
  if (ld) {
    try {
      let j = JSON.parse(ld[1].trim()); if (Array.isArray(j)) j = j[0];
      if (j && typeof j === 'object') {
        meta.title = meta.title || j.headline || j.name || null;
        meta.publishedAt = meta.publishedAt || j.datePublished || null;
        const a = Array.isArray(j.author) ? j.author[0] : j.author;
        meta.author = meta.author || (a && (a.name || a)) || null;
      }
    } catch {}
  }
  return meta;
}
function extractLinks(html, baseUrl, limit = 200) {
  const out = []; const seen = new Set();
  const re = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    let href = decodeEntities(m[1] ?? m[2] ?? '').trim();
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(href)) continue;
    try { if (baseUrl) href = new URL(href, baseUrl).toString(); } catch { continue; }
    if (seen.has(href)) continue; seen.add(href);
    out.push({ href, text: stripTags(m[3]).slice(0, 200) });
  }
  return out;
}
function extractHeadings(html) {
  const out = []; const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi; let m;
  while ((m = re.exec(html)) && out.length < 200) { const t = stripTags(m[2]); if (t) out.push({ level: Number(m[1]), text: t }); }
  return out;
}
/**
 * Extract readable article from HTML.
 * Readability+jsdom -> cheerio main/article -> tag-strip fallback.
 * opts: { url, markdown=true, tables=true, links=true }
 */
function extractHtml(html, opts = {}) {
  const url = opts.url || null;
  const metadata = htmlMetadata(html, url);
  let title = metadata.title, byline = metadata.author, excerpt = metadata.description;
  let contentHtml = null, text = '', engine = 'strip';
  const Readability = lazyRequire('@mozilla/readability');
  const jsdom = lazyRequire('jsdom');
  if (Readability && jsdom && Readability.Readability && jsdom.JSDOM) {
    try {
      const dom = new jsdom.JSDOM(html, { url: url || 'https://example.invalid/' });
      const article = new Readability.Readability(dom.window.document, { charThreshold: 200 }).parse();
      if (article && article.textContent && article.textContent.trim().length >= 200) {
        engine = 'readability'; title = article.title || title; byline = article.byline || byline;
        excerpt = article.excerpt || excerpt; contentHtml = article.content; text = cleanText(article.textContent);
        metadata.lang = metadata.lang || article.lang || null;
        metadata.siteName = metadata.siteName || article.siteName || null;
        metadata.publishedAt = metadata.publishedAt || article.publishedTime || null;
      }
    } catch { /* fall through */ }
  }
  if (!text) {
    const cheerio = lazyRequire('cheerio');
    if (cheerio) {
      try {
        const $ = cheerio.load(html);
        $('script,style,noscript,nav,footer,header,aside,form,iframe,svg').remove();
        const main = $('article').first().length ? $('article').first() : ($('main').first().length ? $('main').first() : $('body'));
        contentHtml = main.html() || '';
        main.find('p,li,h1,h2,h3,h4,blockquote,pre').each((_, el) => { $(el).append('\n\n'); });
        text = cleanText(main.text());
        if (text) engine = 'cheerio';
      } catch { /* fall through */ }
    }
  }
  if (!text) { text = stripTags(html); contentHtml = html; }
  let markdown = null;
  if (opts.markdown !== false && contentHtml) {
    const Turndown = lazyRequire('turndown');
    if (Turndown) { try { markdown = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced' }).turndown(contentHtml).trim(); } catch {} }
    if (!markdown) markdown = text;
  }
  return {
    kind: 'html', engine, url, title: title || null, byline: byline || null,
    excerpt: excerpt || null, metadata, text, markdown,
    headings: extractHeadings(contentHtml || html),
    links: opts.links === false ? [] : extractLinks(contentHtml || html, url),
    tables: opts.tables === false ? [] : extractTables(html),
    language: detectLanguage(text),
    wordCount: wordCount(text), readingMinutes: readingMinutes(text),
  };
}

/* --------------------------------------------------------------- tables */
function tableRowsFromHtml(tableHtml) {
  const rows = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi; let tr;
  while ((tr = trRe.exec(tableHtml))) {
    const cells = []; const cellRe = /<t([hd])\b[^>]*>([\s\S]*?)<\/t\1>/gi; let c;
    while ((c = cellRe.exec(tr[1]))) cells.push(stripTags(c[2]));
    if (cells.length) rows.push(cells);
  }
  return rows;
}
/** All <table>s in HTML -> [{caption, headers, rows, json, csv}] */
function extractTables(html, opts = {}) {
  const tables = [];
  const cheerio = lazyRequire('cheerio');
  const push = (caption, rows) => {
    if (!rows.length) return;
    const width = Math.max(...rows.map((r) => r.length));
    const norm = rows.map((r) => [...r, ...Array(width - r.length).fill('')]);
    const headers = norm[0].map((h, i) => h || `col_${i + 1}`);
    tables.push({ caption: caption || null, headers, rows: norm.slice(1), json: rowsToJson(headers, norm.slice(1)), csv: toCsv(norm) });
  };
  if (cheerio) {
    try {
      const $ = cheerio.load(html);
      $('table').each((_, el) => {
        if (tables.length >= (opts.maxTables || 50)) return false;
        const rows = [];
        $(el).find('tr').each((__, tr) => {
          const cells = $(tr).find('th,td').map((___, c) => cleanText($(c).text())).get();
          if (cells.length) rows.push(cells);
        });
        push(cleanText($(el).find('caption').first().text()) || null, rows);
      });
      return tables;
    } catch { /* fallback below */ }
  }
  const re = /<table\b[^>]*>([\s\S]*?)<\/table>/gi; let m;
  while ((m = re.exec(html)) && tables.length < (opts.maxTables || 50)) {
    const cap = m[1].match(/<caption[^>]*>([\s\S]*?)<\/caption>/i);
    push(cap ? stripTags(cap[1]) : null, tableRowsFromHtml(m[1]));
  }
  return tables;
}
function rowsToJson(headers, rows) {
  return rows.map((r) => { const o = {}; headers.forEach((h, i) => { o[h] = coerceCell(r[i] ?? ''); }); return o; });
}
function coerceCell(v) {
  if (v === '' || v == null) return v === '' ? '' : v;
  if (/^-?\d+$/.test(v)) return parseInt(v, 10);
  if (/^-?\d*\.\d+$/.test(v)) return parseFloat(v);
  if (/^(true|false)$/i.test(v)) return /^true$/i.test(v);
  return v;
}
function csvEscape(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function toCsv(rows) { return rows.map((r) => r.map(csvEscape).join(',')).join('\n'); }

/* ------------------------------------------------------------------ CSV */
function parseCsv(text, opts = {}) {
  const src = String(text || '').replace(/^﻿/, '');
  const firstLine = src.split('\n')[0] || '';
  const delimiter = opts.delimiter || (['\t', ';', '|', ','].sort((a, b) =>
    (firstLine.split(b).length) - (firstLine.split(a).length))[0]);
  const rows = []; let row = [], field = '', inQ = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); field = ''; if (row.some((x) => x.trim() !== '')) rows.push(row.map((x) => x.trim())); row = []; }
    else if (c !== '\r') field += c;
  }
  row.push(field); if (row.some((x) => x.trim() !== '')) rows.push(row.map((x) => x.trim()));
  const headers = rows.length ? rows[0].map((h, i) => h || `col_${i + 1}`) : [];
  return { kind: 'csv', delimiter, headers, rows: rows.slice(1), json: rowsToJson(headers, rows.slice(1)), csv: toCsv(rows) };
}

/* ------------------------------------------------------------- documents */
async function extractPdf(buffer, opts = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  // 1) pdf-parse (lazy, if installed)
  const pdfParse = lazyRequire('pdf-parse');
  if (pdfParse) {
    try {
      const fn = typeof pdfParse === 'function' ? pdfParse : (pdfParse.default || pdfParse.PDFParse);
      if (typeof fn === 'function' && fn.length <= 1) {
        const r = await fn(buf);
        if (r && r.text) return { kind: 'pdf', engine: 'pdf-parse', text: cleanText(r.text), pages: r.numpages || null, metadata: r.info || {}, title: (r.info && r.info.Title) || null };
      }
    } catch { /* fall through */ }
  }
  // 2) pdfjs-dist (lazy, if installed)
  const pdfjs = lazyRequire('pdfjs-dist/legacy/build/pdf.mjs') || lazyRequire('pdfjs-dist');
  if (pdfjs && pdfjs.getDocument) {
    try {
      const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
      const pages = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const tc = await page.getTextContent();
        pages.push(tc.items.map((i) => i.str).join(' '));
      }
      const meta = await doc.getMetadata().catch(() => null);
      return { kind: 'pdf', engine: 'pdfjs-dist', text: cleanText(pages.join('\n\n')), pages: doc.numPages, metadata: (meta && meta.info) || {}, title: (meta && meta.info && meta.info.Title) || null };
    } catch { /* fall through */ }
  }
  // 3) Built-in naive extractor: inflate FlateDecode streams, pull Tj/TJ/'/"
  const latin = buf.toString('latin1');
  const pageCount = (latin.match(/\/Type\s*\/Page[^s]/g) || []).length || null;
  const titleM = latin.match(/\/Title\s*\(([^)]*)\)/);
  const chunks = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g; let m;
  while ((m = streamRe.exec(latin))) {
    let data = Buffer.from(m[1], 'latin1');
    try { data = zlib.inflateSync(data); } catch { try { data = zlib.inflateRawSync(data); } catch { /* keep raw */ } }
    const s = data.toString('latin1');
    if (!/(Tj|TJ|BT)/.test(s)) continue;
    chunks.push(pdfContentText(s));
  }
  const text = cleanText(chunks.join('\n'));
  if (!text) throw new ReaderError('PDF text extraction failed (scanned/encrypted/complex PDF). Install pdf-parse (`npm i pdf-parse`) or OCR the pages.', { code: 'pdf_unreadable' });
  return { kind: 'pdf', engine: 'builtin', text, pages: pageCount, metadata: {}, title: titleM ? decodePdfString(titleM[1]) : null,
    note: 'Built-in extractor: simple text PDFs only. Install pdf-parse for full fidelity.' };
}
function decodePdfString(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const n = s[++i];
      out += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' })[n] ??
        (/[0-7]/.test(n) ? String.fromCharCode(parseInt((n + (s[i + 1] || '') + (s[i + 2] || '')).match(/^[0-7]{1,3}/)[0], 8)) : n);
      if (/[0-7]/.test(n)) i += ((n + (s[i + 1] || '') + (s[i + 2] || '')).match(/^[0-7]{1,3}/)[0].length - 1);
    } else out += s[i];
  }
  if (out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) { // UTF-16BE
    let u = ''; for (let i = 2; i + 1 < out.length; i += 2) u += String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1)); return u;
  }
  return out;
}
function pdfContentText(s) {
  const parts = [];
  const re = /\((?:\\.|[^()\\])*\)\s*(?:Tj|'|")|\[(?:[^\]])*\]\s*TJ|T\*|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Td/g;
  let m;
  while ((m = re.exec(s))) {
    const tok = m[0];
    if (tok === 'T*' || /Td$/.test(tok)) { parts.push('\n'); continue; }
    if (/TJ$/.test(tok)) {
      const strs = tok.match(/\((?:\\.|[^()\\])*\)/g) || [];
      parts.push(strs.map((x) => decodePdfString(x.slice(1, -1))).join(''));
    } else parts.push(decodePdfString(tok.slice(1, tok.lastIndexOf(')'))));
    parts.push(' ');
  }
  return parts.join('');
}
async function extractDocx(buffer, opts = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const mammoth = lazyRequire('mammoth');
  if (mammoth && mammoth.extractRawText) {
    try {
      const r = await mammoth.extractRawText({ buffer: buf });
      let markdown = null;
      if (mammoth.convertToMarkdown) { try { markdown = (await mammoth.convertToMarkdown({ buffer: buf })).value; } catch {} }
      return { kind: 'docx', engine: 'mammoth', text: cleanText(r.value), markdown, warnings: (r.messages || []).map((x) => x.message) };
    } catch { /* fall through to builtin */ }
  }
  const files = unzip(buf, opts);
  const doc = files.get('word/document.xml');
  if (!doc) throw new ReaderError('DOCX missing word/document.xml', { code: 'bad_docx' });
  const xml = safeXml(doc.toString('utf8'));
  const paras = [...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map((p) =>
    [...p[1].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((t) => decodeEntities(t[1])).join(''));
  const core = files.get('docProps/core.xml');
  const coreXml = core ? safeXml(core.toString('utf8')) : '';
  return { kind: 'docx', engine: 'builtin', text: cleanText(paras.join('\n\n')), markdown: null,
    title: xmlInner(coreXml, 'dc:title'), author: xmlInner(coreXml, 'dc:creator') };
}
function extractEpub(buffer, opts = {}) {
  const files = unzip(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer), opts);
  const container = files.get('META-INF/container.xml');
  let opfPath = null;
  if (container) { const m = safeXml(container.toString('utf8')).match(/full-path\s*=\s*"([^"]+)"/); if (m) opfPath = m[1]; }
  if (!opfPath) opfPath = [...files.keys()].find((k) => k.endsWith('.opf'));
  if (!opfPath || !files.get(opfPath)) throw new ReaderError('EPUB missing OPF package document', { code: 'bad_epub' });
  const opf = safeXml(files.get(opfPath).toString('utf8'));
  const base = path.posix.dirname(opfPath) === '.' ? '' : path.posix.dirname(opfPath) + '/';
  const manifest = new Map();
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) { const id = xmlAttr(m[0], 'id'); const href = xmlAttr(m[0], 'href'); if (id && href) manifest.set(id, decodeURIComponent(href)); }
  const spine = [...opf.matchAll(/<itemref\b[^>]*>/g)].map((m) => xmlAttr(m[0], 'idref')).filter(Boolean);
  const order = spine.length ? spine.map((id) => manifest.get(id)).filter(Boolean)
    : [...files.keys()].filter((k) => /\.(x?html?)$/i.test(k)).sort();
  const chapters = [];
  for (const href of order) {
    const data = files.get(base + href) || files.get(href);
    if (!data) continue;
    const html = data.toString('utf8');
    const h = html.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i) || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    chapters.push({ href, title: h ? stripTags(h[1]) : null, text: stripTags(html) });
  }
  return { kind: 'epub', engine: 'builtin', title: xmlInner(opf, 'dc:title'), author: xmlInner(opf, 'dc:creator'),
    language: xmlInner(opf, 'dc:language'), chapters,
    text: cleanText(chapters.map((c) => (c.title ? c.title + '\n\n' : '') + c.text).join('\n\n---\n\n')) };
}
function extractXlsx(buffer, opts = {}) {
  const xlsx = lazyRequire('xlsx');
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (xlsx && xlsx.read) {
    try {
      const wb = xlsx.read(buf, { type: 'buffer' });
      const sheets = wb.SheetNames.map((name) => {
        const rows = xlsx.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
        const headers = (rows[0] || []).map((h, i) => String(h || `col_${i + 1}`));
        return { name, headers, rows: rows.slice(1), json: rowsToJson(headers, rows.slice(1)), csv: toCsv(rows) };
      });
      return { kind: 'xlsx', engine: 'xlsx', sheets, text: sheets.map((s) => `# ${s.name}\n${s.csv}`).join('\n\n') };
    } catch { /* builtin */ }
  }
  const files = unzip(buf, opts);
  const shared = [];
  const ss = files.get('xl/sharedStrings.xml');
  if (ss) for (const m of safeXml(ss.toString('utf8')).matchAll(/<si>([\s\S]*?)<\/si>/g))
    shared.push([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeEntities(t[1])).join(''));
  const wbXml = files.get('xl/workbook.xml') ? safeXml(files.get('xl/workbook.xml').toString('utf8')) : '';
  const names = [...wbXml.matchAll(/<sheet\b[^>]*>/g)].map((m) => xmlAttr(m[0], 'name')).filter(Boolean);
  const sheetFiles = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort();
  if (!sheetFiles.length) throw new ReaderError('XLSX has no worksheets', { code: 'bad_xlsx' });
  const sheets = sheetFiles.map((file, idx) => {
    const xml = safeXml(files.get(file).toString('utf8'));
    const rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g)) {
        const attrs = cm[1] || cm[3] || ''; const inner = cm[2] || '';
        const ref = xmlAttr('<c ' + attrs + '>', 'r') || '';
        const col = ref ? colIndex(ref.replace(/\d+/g, '')) : cells.length;
        const type = xmlAttr('<c ' + attrs + '>', 't');
        const v = xmlInner(inner, 'v');
        const is = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeEntities(t[1])).join('');
        let val = '';
        if (type === 's') val = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') val = is;
        else if (type === 'str') val = v ?? '';
        else if (type === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else val = v ?? '';
        while (cells.length < col) cells.push('');
        cells[col] = val;
      }
      rows.push(cells);
    }
    const width = Math.max(0, ...rows.map((r) => r.length));
    const norm = rows.map((r) => [...r, ...Array(width - r.length).fill('')]);
    const headers = (norm[0] || []).map((h, i) => h || `col_${i + 1}`);
    return { name: names[idx] || `Sheet${idx + 1}`, headers, rows: norm.slice(1), json: rowsToJson(headers, norm.slice(1)), csv: toCsv(norm) };
  });
  return { kind: 'xlsx', engine: 'builtin', sheets, text: sheets.map((s) => `# ${s.name}\n${s.csv}`).join('\n\n'),
    note: 'Built-in XLSX reads cached cell values (formulas are not recalculated). Install `xlsx` for full fidelity.' };
}
function colIndex(letters) { let n = 0; for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }

/* --------------------------------------------------------------- RSS/Atom */
function parseFeed(xmlText, opts = {}) {
  const xml = safeXml(String(xmlText || ''));
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const channel = xml.match(/<channel>([\s\S]*?)<\/channel>/i);
  const head = channel ? channel[1].split(/<item[\s>]/i)[0] : xml.split(/<entry[\s>]/i)[0];
  const feed = {
    kind: isAtom ? 'atom' : 'rss',
    title: xmlInner(head, 'title'),
    link: isAtom ? atomLink(head) : xmlInner(head, 'link'),
    description: xmlInner(head, 'description') || xmlInner(head, 'subtitle'),
    language: xmlInner(head, 'language'),
    items: [],
  };
  const itemRe = isAtom ? /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi : /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) && feed.items.length < (opts.maxItems || 100)) {
    const it = m[1];
    feed.items.push({
      title: xmlInner(it, 'title'),
      link: isAtom ? atomLink(it) : xmlInner(it, 'link'),
      guid: xmlInner(it, 'guid') || xmlInner(it, 'id'),
      publishedAt: xmlInner(it, 'pubDate') || xmlInner(it, 'published') || xmlInner(it, 'updated') || xmlInner(it, 'dc:date'),
      author: xmlInner(it, 'author') || xmlInner(it, 'dc:creator') || xmlInner(it, 'name'),
      summary: stripTags(xmlInner(it, 'description') || xmlInner(it, 'summary') || ''),
      content: stripTags(xmlInner(it, 'content:encoded') || xmlInner(it, 'content') || ''),
      categories: [...it.matchAll(/<category\b[^>]*(?:>([\s\S]*?)<\/category>|\/>)/gi)]
        .map((c) => cleanText(decodeEntities(c[1] || xmlAttr(c[0], 'term') || ''))).filter(Boolean),
    });
  }
  feed.text = cleanText(feed.items.map((i) => [i.title, i.publishedAt, i.link, i.summary || i.content].filter(Boolean).join('\n')).join('\n\n---\n\n'));
  return feed;
}
function atomLink(xml) {
  const links = [...String(xml).matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  const alt = links.find((l) => /rel\s*=\s*["']alternate["']/i.test(l)) || links.find((l) => !/rel\s*=/i.test(l)) || links[0];
  return alt ? xmlAttr(alt, 'href') : null;
}

/* --------------------------------------------------------------- YouTube */
function youtubeVideoId(input) {
  const s = String(input || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (/(^|\.)youtu\.be$/.test(u.hostname)) return u.pathname.slice(1).split('/')[0] || null;
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(u.hostname)) {
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/);
      if (m) return m[2];
    }
  } catch {}
  return null;
}
function extractJsonArrayAfter(html, key) {
  const idx = html.indexOf(key);
  if (idx < 0) return null;
  const start = html.indexOf('[', idx);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { depth--; if (depth === 0) { try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; } } }
  }
  return null;
}
function parseCaptionJson3(json) {
  const events = (typeof json === 'string' ? JSON.parse(json) : json).events || [];
  return events.filter((e) => e.segs).map((e) => ({
    startSec: (e.tStartMs || 0) / 1000, durSec: (e.dDurationMs || 0) / 1000,
    text: cleanText(e.segs.map((s) => s.utf8 || '').join('')),
  })).filter((s) => s.text);
}
function parseCaptionXml(xml) {
  return [...safeXml(xml).matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)].map((m) => ({
    startSec: Number(xmlAttr('<t ' + m[1] + '>', 'start')) || 0,
    durSec: Number(xmlAttr('<t ' + m[1] + '>', 'dur')) || 0,
    text: cleanText(decodeEntities(decodeEntities(m[2].replace(/<[^>]+>/g, ' ')))),
  })).filter((s) => s.text);
}
function fmtTimestamp(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}
/**
 * YouTube transcript via public caption tracks (no API key): fetch watch
 * page, read captionTracks from ytInitialPlayerResponse, fetch timedtext.
 * opts: { lang='en', fetchFn, allowPrivate, skipDns }
 * Note: YouTube sometimes serves consent/bot walls or requires a PO token
 * for timedtext; then this throws code 'no_captions'/'fetch_failed' and the
 * caller should fall back to audio transcription (voice-local) instead.
 */
async function youtubeTranscript(input, opts = {}) {
  const id = youtubeVideoId(input);
  if (!id) throw new ReaderError(`Not a YouTube URL/id: ${input}`, { code: 'bad_url' });
  const watchUrl = `https://www.youtube.com/watch?v=${id}&hl=${encodeURIComponent(opts.lang || 'en')}`;
  const page = await fetchGuarded(watchUrl, { ...opts, headers: { ...(opts.headers || {}), cookie: 'CONSENT=YES+cb' } });
  const html = page.text();
  const tracks = extractJsonArrayAfter(html, '"captionTracks"');
  const titleM = html.match(/<title>([^<]*)<\/title>/i);
  const title = titleM ? decodeEntities(titleM[1]).replace(/ - YouTube$/, '') : null;
  if (!tracks || !tracks.length)
    throw new ReaderError(`No caption tracks for video ${id} (captions disabled, private, or bot wall)`, { code: 'no_captions' });
  const want = (opts.lang || 'en').toLowerCase();
  const track = tracks.find((t) => (t.languageCode || '').toLowerCase() === want && t.kind !== 'asr')
    || tracks.find((t) => (t.languageCode || '').toLowerCase().startsWith(want))
    || tracks.find((t) => t.kind !== 'asr') || tracks[0];
  let capUrl = String(track.baseUrl || '').replace(/\\u0026/g, '&');
  if (!capUrl) throw new ReaderError('Caption track has no baseUrl', { code: 'no_captions' });
  capUrl += (capUrl.includes('?') ? '&' : '?') + 'fmt=json3';
  const cap = await fetchGuarded(capUrl, opts);
  let segments;
  try { segments = parseCaptionJson3(cap.text()); }
  catch { segments = parseCaptionXml(cap.text()); }
  if (!segments.length) throw new ReaderError(`Caption track empty for ${id} (timedtext may require PO token)`, { code: 'no_captions' });
  return {
    kind: 'youtube', videoId: id, url: `https://www.youtube.com/watch?v=${id}`, title,
    language: track.languageCode || null, autoGenerated: track.kind === 'asr',
    availableLanguages: tracks.map((t) => ({ lang: t.languageCode, kind: t.kind || 'manual', name: t.name && t.name.simpleText })),
    segments,
    text: cleanText(segments.map((s) => s.text).join(' ')),
    timestamped: segments.map((s) => `[${fmtTimestamp(s.startSec)}] ${s.text}`).join('\n'),
  };
}

/* ------------------------------------------------------- OCR + vision */
async function inputToBuffer(input, opts = {}) {
  if (Buffer.isBuffer(input)) return { buffer: input, mime: opts.mime || 'image/png' };
  if (typeof input === 'string' && /^data:/.test(input)) {
    const m = input.match(/^data:([^;]+);base64,(.*)$/s);
    if (!m) throw new ReaderError('Bad data URI', { code: 'bad_input' });
    return { buffer: Buffer.from(m[2], 'base64'), mime: m[1] };
  }
  if (typeof input === 'string' && /^https?:\/\//i.test(input)) {
    const r = await fetchGuarded(input, opts);
    return { buffer: r.buffer, mime: (r.contentType || 'image/png').split(';')[0] };
  }
  if (typeof input === 'string') { // local path
    const buffer = await fs.promises.readFile(input);
    const ext = path.extname(input).toLowerCase();
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.pdf': 'application/pdf' }[ext] || 'application/octet-stream';
    return { buffer, mime };
  }
  if (input && typeof input === 'object' && input.base64) return { buffer: Buffer.from(input.base64, 'base64'), mime: input.mime || 'image/png' };
  throw new ReaderError('Expected Buffer, data URI, URL, local path, or {base64}', { code: 'bad_input' });
}
/**
 * OCR hook. Order: opts.ocrFn(buffer,{lang,mime}) -> tesseract.js (lazy,
 * if installed) -> OCR_API_URL/OCR_API_KEY env (ocr.space-compatible
 * multipart: file + apikey + language; JSON ParsedResults) -> throw
 * 'ocr_unavailable' with install hint. lang default 'eng'.
 */
async function ocrImage(input, opts = {}) {
  const { buffer, mime } = await inputToBuffer(input, opts);
  const lang = opts.lang || 'eng';
  if (typeof opts.ocrFn === 'function') {
    const r = await opts.ocrFn(buffer, { lang, mime });
    return { kind: 'ocr', engine: 'injected', lang, text: cleanText(typeof r === 'string' ? r : r.text), confidence: r && r.confidence != null ? r.confidence : null };
  }
  const tesseract = lazyRequire('tesseract.js');
  if (tesseract && (tesseract.recognize || tesseract.createWorker)) {
    const r = tesseract.recognize
      ? await tesseract.recognize(buffer, lang)
      : await (async () => { const w = await tesseract.createWorker(lang); const out = await w.recognize(buffer); await w.terminate(); return out; })();
    const data = r.data || r;
    return { kind: 'ocr', engine: 'tesseract.js', lang, text: cleanText(data.text), confidence: data.confidence ?? null, words: (data.words || []).length };
  }
  const apiUrl = opts.apiUrl || process.env.OCR_API_URL;
  const apiKey = opts.apiKey || process.env.OCR_API_KEY;
  if (apiUrl) {
    const fetchFn = opts.fetchFn || globalThis.fetch;
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime }), 'image');
    if (apiKey) form.append('apikey', apiKey);
    form.append('language', lang); form.append('OCREngine', '2'); form.append('scale', 'true');
    const res = await fetchFn(apiUrl, { method: 'POST', body: form, headers: apiKey ? { apikey: apiKey } : {} });
    if (!res.ok) throw new ReaderError(`OCR API HTTP ${res.status}`, { code: 'ocr_failed' });
    const j = await res.json();
    const parsed = (j.ParsedResults && j.ParsedResults[0] && j.ParsedResults[0].ParsedText) || j.text || '';
    if (!parsed) throw new ReaderError(`OCR API returned no text: ${JSON.stringify(j).slice(0, 300)}`, { code: 'ocr_failed' });
    return { kind: 'ocr', engine: 'ocr-api', lang, text: cleanText(parsed), confidence: null };
  }
  throw new ReaderError('OCR unavailable: install tesseract.js (`npm i tesseract.js`, ~2MB + lang data) or set OCR_API_URL/OCR_API_KEY (e.g. ocr.space free key), or pass opts.ocrFn', { code: 'ocr_unavailable' });
}
/**
 * Vision screenshot reading hook. Order: opts.visionFn({buffer,mime,prompt})
 * (server wires its vision model here) -> VISION_API_URL/VISION_API_KEY/
 * VISION_MODEL env (OpenAI-compatible /chat/completions with image_url
 * data URI) -> throw 'vision_unavailable'.
 */
async function readScreenshot(input, opts = {}) {
  const { buffer, mime } = await inputToBuffer(input, opts);
  const prompt = opts.prompt || 'Read this screenshot. Transcribe all visible text exactly, describe layout/UI elements, tables (as markdown), and any numbers. Do not invent text that is not visible.';
  if (typeof opts.visionFn === 'function') {
    const r = await opts.visionFn({ buffer, mime, prompt });
    return { kind: 'screenshot', engine: 'injected', text: cleanText(typeof r === 'string' ? r : r.text) };
  }
  const apiUrl = opts.apiUrl || process.env.VISION_API_URL;
  const apiKey = opts.apiKey || process.env.VISION_API_KEY;
  const model = opts.model || process.env.VISION_MODEL;
  if (apiUrl && model) {
    const fetchFn = opts.fetchFn || globalThis.fetch;
    const url = apiUrl.replace(/\/$/, '') + (apiUrl.includes('/chat/completions') ? '' : '/chat/completions');
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: `data:${mime};base64,${buffer.toString('base64')}` } },
      ] }] }),
    });
    if (!res.ok) throw new ReaderError(`Vision API HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, { code: 'vision_failed' });
    const j = await res.json();
    const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!text) throw new ReaderError('Vision API returned no content', { code: 'vision_failed' });
    return { kind: 'screenshot', engine: 'vision-api', model, text: cleanText(text) };
  }
  throw new ReaderError('Vision unavailable: pass opts.visionFn (server model callback) or set VISION_API_URL + VISION_MODEL (+ VISION_API_KEY)', { code: 'vision_unavailable' });
}

/* ------------------------------------------------------- language (lite) */
const STOPWORDS = {
  en: 'the of and a to in is you that it he was for on are as with his they i at be this have from or one had by words but not what all were we when your can said there use an each which she do how their if will up other about out many then them these so some her would make like him into time has look two more write go see number no way could people my than first water been call who oil its now find long down day did get come made may part'.split(' '),
  es: 'el la de que y en un es se no te lo le da su por son con para al como está pero más ya o este sí porque esta entre cuando muy sin sobre también me hasta hay donde quien desde todo nos durante uno les ni contra otros ese eso ante ellos esto mí antes algunos qué unos yo otro otras otra él tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo nosotros mi mis tú te ti tu tus ellas nosotras vosotros vosotras os mío mía tuyo suyo'.split(' '),
  fr: 'le la de des un une est et à je tu il nous vous ils ce dans que qui sur plus pas pour au avec se son aux mais par ont être comme tout aussi faire peut leur ou bien où quand même très sans sous entre après chez depuis pendant contre vers avant pendant'.split(' '),
  de: 'der die und in den von zu mit sich des auf für ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach wird bei einer um am sind noch wie einem über einen so zum haben nur oder aber vor sehr bis mehr durch man war sei ich war'.split(' '),
  pt: 'o a de que e do da em um para é com não uma os no se na por mais as dos como mas foi ao ele das tem à seu sua ou ser quando muito há nos já está eu também só pelo pela até isso ela entre era depois sem mesmo aos ter seus quem nas me esse eles estão você tinha foram essa num nem suas meu às minha têm numa pelos elas havia seja qual será nós tenho lhe deles essas esses pelas este fosse dele tu te vocês vos lhes meus minhas teu tua teus tuas nosso nossa nossos nossas dela delas esta estes estas aquele aquela aqueles aquelas isto aquilo'.split(' '),
  it: 'il lo la i gli le di che e è un una uno in con per non si più anche ma da come io tu lui lei noi voi loro questo questa questi queste quello quella quelli quelle mio mia miei mie tuo tua tuoi tue suo sua suoi sue nostro nostra nostri nostre vostro vostra vostri vostre loro essere avere fare dire potere volere sapere stare vedere andare venire dovere parlare trovare lasciare prendere guardare mettere pensare sentire tenere lasciare seguire rispondere vivere aprire vincere'.split(' '),
  nl: 'de het een van ik te dat die in een hij het niet zijn is wel op aan met als voor had er maar om hem door over ze uit dan zou of wat mijn men dit zo door aan hun dit wordt toch zeer nog zal mij aan bij ook tot je deze aan er maar om hem door over ze uit dan'.split(' '),
  ha: 'da na ne ce ba a ya ta sun ni mu ku su shi ita wanda wadda wannan wancan inda lokacin domin amma kuma ko idan sai har daga zuwa cikin kan tsakanin bayan gaban karkashin bisa kamar yadda'.split(' '),
  yo: 'ni ti pe àti sí láti fún pẹ̀lú nígbà tí ó jẹ́ pé àwọn ènìyàn ilẹ̀ ọmọ ìlú ọba ìjọba àgbáyé'.split(' '),
  ig: 'na nke bụ ya ha anyị unu m ọ dị ka ma ọ bụ site n\'ime n\'elu n\'okpuru mgbe ebe onye ndị mmadụ obodo'.split(' '),
  pcm: 'na dey don go come wetin how far abeg no be so dem una waka chop sabi fit wan make because since before after'.split(' '),
};
const SCRIPTS = [
  ['ar', /[؀-ۿ]/g], ['he', /[֐-׿]/g], ['ru', /[Ѐ-ӿ]/g], ['el', /[Ͱ-Ͽ]/g],
  ['zh', /[一-鿿]/g], ['ja', /[぀-ヿ]/g], ['ko', /[가-힯]/g], ['hi', /[ऀ-ॿ]/g],
  ['th', /[฀-๿]/g], ['am', /[ሀ-፿]/g],
];
/** Lite language detection: script first, then stopword scoring. */
function detectLanguage(text) {
  const s = String(text || '');
  if (s.trim().length < 20) return { lang: 'und', confidence: 0, method: 'too-short' };
  const letters = (s.match(/\p{L}/gu) || []).length || 1;
  for (const [lang, re] of SCRIPTS) {
    const n = (s.match(re) || []).length;
    if (n / letters > 0.3) return { lang, confidence: Math.min(1, n / letters), method: 'script' };
  }
  const words = s.toLowerCase().match(/[\p{L}']+/gu) || [];
  if (!words.length) return { lang: 'und', confidence: 0, method: 'no-words' };
  const freq = new Map(); for (const w of words) freq.set(w, (freq.get(w) || 0) + 1);
  let best = 'und', bestScore = 0, totalHits = 0;
  for (const [lang, stops] of Object.entries(STOPWORDS)) {
    let hits = 0; for (const w of stops) hits += freq.get(w) || 0;
    totalHits += hits;
    if (hits > bestScore) { bestScore = hits; best = lang; }
  }
  if (!bestScore) return { lang: 'und', confidence: 0, method: 'stopwords' };
  return { lang: best, confidence: Math.min(1, bestScore / Math.max(1, totalHits)), hits: bestScore, method: 'stopwords' };
}

/* ------------------------------------------------- citations + chunking */
/**
 * Citation mode: split text into source spans (paragraphs, or sentences
 * with granularity:'sentence'), each with exact char offsets into the
 * source text, a [n] marker, and markdown footnotes. Verify any span with
 * verifySpan(sourceText, span) — offsets must reproduce span.text.
 */
function citeText(text, opts = {}) {
  const src = String(text || '');
  const source = { title: opts.title || null, url: opts.url || null, author: opts.author || null, publishedAt: opts.publishedAt || null };
  const spans = [];
  const pushSpan = (start, end) => {
    const t = src.slice(start, end);
    if (!t.trim()) return;
    const lead = t.length - t.trimStart().length;
    const trimmed = t.trim();
    spans.push({ id: spans.length + 1, marker: `[${spans.length + 1}]`, text: trimmed, start: start + lead, end: start + lead + trimmed.length, source });
  };
  if (opts.granularity === 'sentence') {
    const re = /[^.!?…\n]+[.!?…]+["')\]]*\s*|\n+/g; let m, last = 0;
    while ((m = re.exec(src))) { if (m[0].trim()) pushSpan(m.index, m.index + m[0].length); last = re.lastIndex; }
    if (last < src.length) pushSpan(last, src.length);
  } else {
    let idx = 0;
    for (const para of src.split(/\n\s*\n/)) {
      const at = src.indexOf(para, idx);
      pushSpan(at < 0 ? idx : at, (at < 0 ? idx : at) + para.length);
      idx = (at < 0 ? idx : at) + para.length;
    }
  }
  const label = [source.title, source.author, source.publishedAt, source.url].filter(Boolean).join(' — ') || 'source';
  const footnotes = spans.map((s) => `${s.marker} ${label} (chars ${s.start}–${s.end}): "${s.text.slice(0, 160)}${s.text.length > 160 ? '…' : ''}"`).join('\n');
  const cited = spans.map((s) => `${s.text} ${s.marker}`).join('\n\n');
  return { source, spans, footnotes, citedText: cited + (footnotes ? `\n\n---\n${footnotes}` : '') };
}
function verifySpan(sourceText, span) {
  return !!span && String(sourceText).slice(span.start, span.end) === span.text;
}
/** Merge citeText() results from several sources, renumbering markers. */
function mergeCitations(results) {
  const spans = []; const sources = [];
  for (const r of results) {
    sources.push(r.source);
    for (const s of r.spans) spans.push({ ...s, id: spans.length + 1, marker: `[${spans.length + 1}]` });
  }
  const footnotes = spans.map((s) => {
    const label = [s.source.title, s.source.url].filter(Boolean).join(' — ') || 'source';
    return `${s.marker} ${label} (chars ${s.start}–${s.end}): "${s.text.slice(0, 160)}${s.text.length > 160 ? '…' : ''}"`;
  }).join('\n');
  return { sources, spans, footnotes };
}
/**
 * Chunking for memory/RAG: paragraph-aware packing to maxChars (default
 * 2000 ≈ 500 tokens), sentence split for oversized paragraphs, char
 * overlap carried from previous chunk tail. Each chunk: index, text,
 * start/end offsets in source, sha256, token estimate, source metadata.
 */
function chunkText(text, opts = {}) {
  const src = String(text || '');
  const maxChars = clamp(opts.maxChars, 200, 100000, 2000);
  const overlap = clamp(opts.overlap, 0, Math.floor(maxChars / 2), 200);
  const units = [];
  let cursor = 0;
  for (const para of src.split(/\n\s*\n/)) {
    const at = src.indexOf(para, cursor); const start = at < 0 ? cursor : at;
    if (para.length <= maxChars) { if (para.trim()) units.push({ text: para, start, end: start + para.length }); }
    else {
      let sCursor = start;
      for (const sent of para.match(/[^.!?…]+[.!?…]+["')\]]*\s*|\S[^.!?…]*$/g) || [para]) {
        const sAt = src.indexOf(sent, sCursor); const ss = sAt < 0 ? sCursor : sAt;
        if (sent.length > maxChars) { // hard split very long sentence
          for (let i = 0; i < sent.length; i += maxChars) units.push({ text: sent.slice(i, i + maxChars), start: ss + i, end: ss + Math.min(sent.length, i + maxChars) });
        } else if (sent.trim()) units.push({ text: sent, start: ss, end: ss + sent.length });
        sCursor = ss + sent.length;
      }
    }
    cursor = start + para.length;
  }
  const chunks = []; let cur = null;
  const flush = () => { if (cur && cur.text.trim()) chunks.push(cur); cur = null; };
  for (const u of units) {
    if (!cur) cur = { text: u.text, start: u.start, end: u.end };
    else if (cur.text.length + 2 + u.text.length <= maxChars) { cur.text += '\n\n' + u.text; cur.end = u.end; }
    else { flush(); cur = { text: u.text, start: u.start, end: u.end }; }
  }
  flush();
  return chunks.map((c, i) => {
    let text = c.text;
    if (i > 0 && overlap > 0) {
      const prev = chunks[i - 1].text;
      text = prev.slice(-overlap).trimStart() + '\n…\n' + text;
    }
    return { index: i, text, start: c.start, end: c.end, chars: text.length,
      estTokens: Math.ceil(text.length / 4), hash: sha256(text),
      source: opts.source || null, title: opts.title || null, url: opts.url || null };
  });
}

/* ------------------------------------------------------------ dispatch */
function sniffKind(buffer, contentType = '', nameOrUrl = '') {
  const ct = String(contentType).toLowerCase();
  const ext = (String(nameOrUrl).split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  const head = buffer.subarray(0, 8);
  if (head.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (head[0] === 0x50 && head[1] === 0x4b) { // PK zip family
    if (ext === 'docx' || ct.includes('wordprocessingml')) return 'docx';
    if (ext === 'xlsx' || ct.includes('spreadsheetml')) return 'xlsx';
    if (ext === 'epub' || ct.includes('epub')) return 'epub';
    try { const f = unzip(buffer, { maxEntries: 50 }); if (f.has('word/document.xml')) return 'docx'; if ([...f.keys()].some((k) => k.startsWith('xl/worksheets/'))) return 'xlsx'; if (f.has('META-INF/container.xml')) return 'epub'; } catch {}
    return 'zip';
  }
  if (ct.includes('text/html') || ext === 'html' || ext === 'htm') return 'html';
  if (ct.includes('rss') || ct.includes('atom') || ext === 'rss' || ext === 'atom') return 'feed';
  if (ct.includes('xml') || ext === 'xml') {
    const s = buffer.subarray(0, 2048).toString('utf8');
    return /<(rss|feed)[\s>]/i.test(s) ? 'feed' : 'xml';
  }
  if (ct.includes('csv') || ext === 'csv' || ext === 'tsv') return 'csv';
  if (ct.includes('json') || ext === 'json') return 'json';
  if (ct.startsWith('image/')) return 'image';
  if (ct.startsWith('text/') || ['txt', 'md', 'markdown', 'log'].includes(ext)) return 'text';
  const s = buffer.subarray(0, 512).toString('utf8').trimStart();
  if (/^<!doctype html|^<html[\s>]/i.test(s)) return 'html';
  if (/^<\?xml/i.test(s) && /<(rss|feed)[\s>]/i.test(buffer.subarray(0, 4096).toString('utf8'))) return 'feed';
  return 'text';
}
async function readBuffer(buffer, opts = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const kind = opts.kind || sniffKind(buf, opts.contentType, opts.name || opts.url || '');
  const base = { url: opts.url || null, source: opts.url || opts.name || null, bytes: buf.length };
  let result;
  switch (kind) {
    case 'html': result = extractHtml(buf.toString('utf8'), opts); break;
    case 'pdf': result = await extractPdf(buf, opts); break;
    case 'docx': result = await extractDocx(buf, opts); break;
    case 'epub': result = extractEpub(buf, opts); break;
    case 'xlsx': result = extractXlsx(buf, opts); break;
    case 'csv': { const c = parseCsv(buf.toString('utf8'), opts); result = { ...c, text: c.csv }; break; }
    case 'feed': result = parseFeed(buf.toString('utf8'), opts); break;
    case 'json': { const t = buf.toString('utf8'); let j = null; try { j = JSON.parse(t); } catch {} result = { kind: 'json', text: t, json: j }; break; }
    case 'image': result = await ocrImage(buf, opts); break;
    case 'zip': { const files = unzip(buf, opts); result = { kind: 'zip', entries: [...files.keys()], text: [...files.keys()].join('\n') }; break; }
    default: result = { kind: 'text', text: cleanText(buf.toString('utf8')) };
  }
  result = { ...base, ...result };
  if (result.text) {
    result.wordCount = result.wordCount ?? wordCount(result.text);
    result.readingMinutes = result.readingMinutes ?? readingMinutes(result.text);
    if (!result.language || typeof result.language === 'string') result.language = result.language && typeof result.language === 'object' ? result.language : detectLanguage(result.text);
    if (opts.cite) result.citation = citeText(result.text, { title: result.title, url: result.url, author: result.byline || result.author, granularity: opts.citeGranularity });
    if (opts.chunk) result.chunks = chunkText(result.text, { maxChars: opts.chunkChars, overlap: opts.chunkOverlap, title: result.title, url: result.url, source: result.source });
    if (opts.maxChars && result.text.length > opts.maxChars) { result.text = result.text.slice(0, opts.maxChars); result.truncated = true; }
  }
  return result;
}
/** Read any URL: YouTube -> transcript; else guarded fetch + dispatch. */
async function readUrl(url, opts = {}) {
  if (youtubeVideoId(url) && /(youtube\.com|youtu\.be)/i.test(String(url))) return youtubeTranscript(url, opts);
  const r = await fetchGuarded(url, opts);
  return readBuffer(r.buffer, { ...opts, url: r.url, contentType: r.contentType, name: r.url });
}
async function readFile(filePath, opts = {}) {
  const buffer = await fs.promises.readFile(filePath);
  return readBuffer(buffer, { ...opts, name: path.basename(filePath) });
}

/* --------------------------------------------------------- tool surface */
const str = (description) => ({ type: 'string', description });
const numT = (description) => ({ type: 'number', description });
const boolT = (description) => ({ type: 'boolean', description });
const TOOL_DEFINITIONS = [
  { type: 'function', function: { name: 'reader_read_url', description: 'Deep-read a URL: article extraction (Readability), PDF/EPUB/DOCX/XLSX/CSV, RSS/Atom, YouTube transcript. Returns clean text/markdown, metadata, tables, language. SSRF-guarded.',
    parameters: { type: 'object', properties: { url: str('http(s) URL to read'), cite: boolT('Include citation spans + footnotes'), chunk: boolT('Include RAG/memory chunks'), maxChars: numT('Truncate text to N chars') }, required: ['url'] } } },
  { type: 'function', function: { name: 'reader_read_file', description: 'Read a local file (PDF/EPUB/DOCX/XLSX/CSV/HTML/TXT/JSON/image-via-OCR) to text + structure.',
    parameters: { type: 'object', properties: { path: str('Local file path'), cite: boolT('Include citations'), chunk: boolT('Include chunks') }, required: ['path'] } } },
  { type: 'function', function: { name: 'reader_youtube_transcript', description: 'YouTube captions transcript (no API key) with timestamps and available languages.',
    parameters: { type: 'object', properties: { url: str('YouTube URL or 11-char video id'), lang: str('Preferred caption language, e.g. en') }, required: ['url'] } } },
  { type: 'function', function: { name: 'reader_rss', description: 'Fetch and parse an RSS/Atom feed into items (title/link/date/author/summary/content).',
    parameters: { type: 'object', properties: { url: str('Feed URL'), maxItems: numT('Max items (default 100)') }, required: ['url'] } } },
  { type: 'function', function: { name: 'reader_tables', description: 'Extract HTML tables from a URL (or raw html) as JSON rows + CSV.',
    parameters: { type: 'object', properties: { url: str('Page URL'), html: str('Raw HTML instead of URL') }, required: [] } } },
  { type: 'function', function: { name: 'reader_ocr', description: 'OCR an image (path/URL/base64) via tesseract.js if installed, else OCR_API_* env. Throws ocr_unavailable with install hint otherwise.',
    parameters: { type: 'object', properties: { path: str('Local image path'), url: str('Image URL'), base64: str('Base64 image'), lang: str('OCR language, e.g. eng') }, required: [] } } },
  { type: 'function', function: { name: 'reader_screenshot', description: 'Read a screenshot with a vision model (server callback or VISION_API_* env): transcribe text, tables, UI.',
    parameters: { type: 'object', properties: { path: str('Local screenshot path'), url: str('Screenshot URL'), base64: str('Base64 screenshot'), prompt: str('What to extract') }, required: [] } } },
  { type: 'function', function: { name: 'reader_chunk', description: 'Chunk text for memory/RAG (paragraph-aware, overlap, offsets, hashes, token estimates).',
    parameters: { type: 'object', properties: { text: str('Text to chunk'), maxChars: numT('Max chars per chunk (default 2000)'), overlap: numT('Overlap chars (default 200)') }, required: ['text'] } } },
  { type: 'function', function: { name: 'reader_cite', description: 'Citation mode: source spans with exact char offsets + [n] markers + markdown footnotes.',
    parameters: { type: 'object', properties: { text: str('Source text'), title: str('Source title'), url: str('Source URL'), granularity: str('paragraph|sentence') }, required: ['text'] } } },
  { type: 'function', function: { name: 'reader_detect_language', description: 'Lite language detection (script + stopwords; en/es/fr/de/pt/it/nl/ha/yo/ig/pcm + major scripts).',
    parameters: { type: 'object', properties: { text: str('Text sample') }, required: ['text'] } } },
];
async function executeTool(name, args = {}, opts = {}) {
  switch (name) {
    case 'reader_read_url': return readUrl(args.url, { ...opts, cite: args.cite, chunk: args.chunk, maxChars: args.maxChars });
    case 'reader_read_file': return readFile(args.path, { ...opts, cite: args.cite, chunk: args.chunk });
    case 'reader_youtube_transcript': return youtubeTranscript(args.url, { ...opts, lang: args.lang });
    case 'reader_rss': { const r = await fetchGuarded(args.url, opts); return { ...parseFeed(r.text(), { maxItems: args.maxItems }), url: r.url }; }
    case 'reader_tables': {
      if (args.html) return { tables: extractTables(args.html) };
      const r = await fetchGuarded(args.url, opts);
      return { url: r.url, tables: extractTables(r.text()) };
    }
    case 'reader_ocr': return ocrImage(args.base64 ? { base64: args.base64 } : (args.url || args.path), { ...opts, lang: args.lang });
    case 'reader_screenshot': return readScreenshot(args.base64 ? { base64: args.base64 } : (args.url || args.path), { ...opts, prompt: args.prompt });
    case 'reader_chunk': return { chunks: chunkText(args.text, { maxChars: args.maxChars, overlap: args.overlap }) };
    case 'reader_cite': return citeText(args.text, { title: args.title, url: args.url, granularity: args.granularity });
    case 'reader_detect_language': return detectLanguage(args.text);
    default: throw new ReaderError(`Unknown reader tool: ${name}`, { code: 'bad_tool' });
  }
}

module.exports = {
  ReaderError, assertUrlAllowed, isPrivateIp, fetchGuarded,
  extractHtml, htmlMetadata, extractLinks, extractHeadings, extractTables, tableRowsFromHtml,
  parseCsv, toCsv, rowsToJson, extractPdf, extractDocx, extractEpub, extractXlsx, unzip,
  parseFeed, youtubeVideoId, youtubeTranscript, parseCaptionJson3, parseCaptionXml, extractJsonArrayAfter, fmtTimestamp,
  ocrImage, readScreenshot, inputToBuffer, detectLanguage,
  citeText, verifySpan, mergeCitations, chunkText,
  sniffKind, readBuffer, readUrl, readFile,
  stripTags, decodeEntities, cleanText, wordCount, readingMinutes,
  TOOL_DEFINITIONS, executeTool,
};
