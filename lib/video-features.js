'use strict';
/**
 * W Agent — Video Research Features (lib/video-features.js)
 *
 * The layer ABOVE lib/reader.js for "watch this video and mine it for
 * W Agent" tasks (see docs/VIDEO_RESEARCH_2.md). reader.js already fetches
 * caption transcripts; this module turns a video reference + whatever
 * metadata/description/transcript the caller could legitimately obtain
 * into a verifiable research dossier:
 *
 *   - parseVideoRef: youtu.be / watch / shorts / live / embed / bare id,
 *     with ?t= / ?start= timestamps. Invalid refs fail closed (null).
 *   - oEmbed metadata (title/channel/thumbnail, no API key): URL builder,
 *     response normaliser, and a SINGLE-ATTEMPT fetcher with an injected
 *     fetchFn. HTTP 401/403/404/429 map to honest codes; 429 surfaces
 *     Retry-After and is never retried in a loop by this module.
 *   - Channel back-catalogue: public Atom feed URL builder
 *     (feeds/videos.xml?channel_id=UC…) + parser (latest ~15 uploads).
 *   - extractResources: URLs + GitHub owner/repo refs from a description
 *     or transcript, de-duplicated, tracking params stripped, classified.
 *   - extractClaims: sentences carrying checkable claims (free / unlimited
 *     / no-card / uncensored / pricing / stars / quotas …), topic-tagged
 *     for W Agent (agent, free-api, vps, browser, media, voice,
 *     automation, uncensored), with boundary flags. Anything advertising
 *     cracked/leaked keys, account farming, bypasses or exploitation is
 *     flagged `reject-boundary` — it is recorded, never actioned.
 *   - buildDossier: JSON + Markdown dossier with a per-resource
 *     verification checklist (GitHub: licence/archived/stars/activity;
 *     vendor: official pricing/free-tier/card terms) so no video claim
 *     enters the catalog unverified.
 *   - catalogEntry / dedupeAgainstCatalog: catalog.json-schema entries
 *     with safe defaults (models: [], tier "B", uncensored: false) until
 *     a human/agent verifies otherwise.
 *
 * Zero dependencies. Node >= 18. No shelling out, no scraping loops,
 * no credential handling. Network only via caller-injected fetchFn.
 */

class VideoFeatureError extends Error {
  constructor(message, { code = 'video_feature_error', status = null, retryAfterSec = null } = {}) {
    super(message);
    this.name = 'VideoFeatureError';
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;

function parseTimestamp(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (m && (m[1] || m[2] || m[3])) return (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  return null;
}

/** Accepts a bare 11-char id or any common YouTube URL shape. */
function parseVideoRef(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  if (VIDEO_ID_RE.test(s)) return { videoId: s, url: `https://www.youtube.com/watch?v=${s}`, startSec: null, kind: 'id' };
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  let id = null; let kind = null;
  if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
    id = u.pathname.split('/').filter(Boolean)[0] || null; kind = 'shortlink';
  } else if (/(^|\.)youtube(-nocookie)?\.com$/.test(host)) {
    if (u.searchParams.get('v')) { id = u.searchParams.get('v'); kind = 'watch'; }
    else {
      const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/);
      if (m) { kind = m[1]; id = m[2]; }
    }
  } else return null;
  if (!id || !VIDEO_ID_RE.test(id)) return null;
  return {
    videoId: id,
    url: `https://www.youtube.com/watch?v=${id}`,
    startSec: parseTimestamp(u.searchParams.get('t') || u.searchParams.get('start')),
    kind,
  };
}

/* ---------------------------------------------------------------- oEmbed */

function oembedUrl(input) {
  const ref = parseVideoRef(input);
  if (!ref) throw new VideoFeatureError(`Not a YouTube video reference: ${input}`, { code: 'bad_ref' });
  return `https://www.youtube.com/oembed?url=${encodeURIComponent(ref.url)}&format=json`;
}

/**
 * Normalise an oEmbed JSON body. Title/author are OPTIONAL in the oEmbed
 * spec (e.g. a scheduled live stream may omit them) — missing fields come
 * back null, never invented. author_url may be a relative /channel/UC…
 * path (playlists); it is absolutised. The embed `html` is dropped: W
 * Agent never injects third-party iframe markup from a video description.
 */
function normalizeOembed(body, input) {
  const ref = parseVideoRef(input);
  const b = (body && typeof body === 'object') ? body : {};
  let authorUrl = typeof b.author_url === 'string' ? b.author_url : null;
  if (authorUrl && authorUrl.startsWith('/')) authorUrl = 'https://www.youtube.com' + authorUrl;
  const channelId = authorUrl && authorUrl.match(/\/channel\/(UC[A-Za-z0-9_-]{22})/)
    ? authorUrl.match(/\/channel\/(UC[A-Za-z0-9_-]{22})/)[1] : null;
  return {
    videoId: ref ? ref.videoId : null,
    url: ref ? ref.url : null,
    title: typeof b.title === 'string' && b.title.trim() ? b.title.trim() : null,
    channelName: typeof b.author_name === 'string' && b.author_name.trim() ? b.author_name.trim() : null,
    channelUrl: authorUrl,
    channelId,
    thumbnailUrl: typeof b.thumbnail_url === 'string' ? b.thumbnail_url : null,
    provider: typeof b.provider_name === 'string' ? b.provider_name : null,
    identified: Boolean(typeof b.title === 'string' && b.title.trim()),
  };
}

function parseRetryAfter(headers, now = Date.now()) {
  if (!headers) return null;
  const raw = typeof headers.get === 'function' ? headers.get('retry-after') : headers['retry-after'];
  if (!raw) return null;
  if (/^\d+$/.test(String(raw).trim())) return Number(raw);
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : Math.max(0, Math.round((t - now) / 1000));
}

const OEMBED_STATUS = {
  400: ['bad_ref', 'oEmbed rejected the reference (malformed or unknown id)'],
  401: ['embed_disabled', 'embedding disabled for this video; title/channel not disclosed via oEmbed'],
  403: ['private', 'video is private or otherwise forbidden via oEmbed'],
  404: ['not_found', 'video not found via oEmbed (deleted, private, or bad id)'],
  429: ['rate_limited', 'YouTube rate-limited the request (HTTP 429); back off, do not retry in a loop'],
};

/**
 * One attempt only. fetchFn(url) must resolve to a fetch-like
 * { status, headers?, json() } (global fetch qualifies). Rate limiting is
 * reported, never fought: no retries, no header spoofing, no mirrors.
 */
async function fetchOembed(input, { fetchFn = globalThis.fetch } = {}) {
  if (typeof fetchFn !== 'function') throw new VideoFeatureError('fetchOembed needs an injected fetchFn', { code: 'no_fetch' });
  const url = oembedUrl(input);
  let res;
  try { res = await fetchFn(url); }
  catch (e) { throw new VideoFeatureError(`oEmbed request failed: ${e && e.message}`, { code: 'fetch_failed' }); }
  const status = res && res.status;
  if (status !== 200) {
    const [code, msg] = OEMBED_STATUS[status] || ['fetch_failed', `oEmbed returned HTTP ${status}`];
    throw new VideoFeatureError(msg, { code, status: status || null, retryAfterSec: parseRetryAfter(res && res.headers) });
  }
  let body;
  try { body = await res.json(); }
  catch { throw new VideoFeatureError('oEmbed returned non-JSON body', { code: 'bad_response', status }); }
  return normalizeOembed(body, input);
}

/* ------------------------------------------------------- channel feed */

function channelFeedUrl(channelId) {
  if (!CHANNEL_ID_RE.test(String(channelId || '')))
    throw new VideoFeatureError(`Not a YouTube channel id (UC + 22 chars): ${channelId}`, { code: 'bad_channel_id' });
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .trim();
}

function xmlTag(block, tag) {
  const m = String(block).match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? decodeEntities(m[1].replace(/<[^>]+>/g, ' ')) : null;
}

/**
 * Parse a channel Atom feed (feeds/videos.xml) into the channel's recent
 * public uploads (~15 newest; the feed cannot page further back — a full
 * back-catalogue needs the Data API). Pure string parsing, no XML deps;
 * entries without a valid video id are dropped.
 */
function parseChannelFeed(xml) {
  const text = String(xml || '');
  const head = text.split(/<entry[\s>]/i)[0];
  const channel = {
    channelId: xmlTag(head, 'yt:channelId'),
    name: (() => { const a = head.match(/<author>([\s\S]*?)<\/author>/i); return a ? xmlTag(a[1], 'name') : xmlTag(head, 'title'); })(),
  };
  const videos = [];
  for (const block of text.split(/<entry[\s>]/i).slice(1)) {
    const videoId = xmlTag(block, 'yt:videoId');
    if (!videoId || !VIDEO_ID_RE.test(videoId)) continue;
    const linkM = block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i)
      || block.match(/<link[^>]*href=["']([^"']+)["']/i);
    const viewsM = block.match(/<media:statistics[^>]*views=["'](\d+)["']/i);
    videos.push({
      videoId,
      title: xmlTag(block, 'title'),
      url: linkM ? decodeEntities(linkM[1]) : `https://www.youtube.com/watch?v=${videoId}`,
      publishedAt: xmlTag(block, 'published'),
      updatedAt: xmlTag(block, 'updated'),
      description: xmlTag(block, 'media:description'),
      views: viewsM ? Number(viewsM[1]) : null,
    });
  }
  return { channel, videos };
}

/* ---------------------------------------------------------- resources */

const TRACKING_PARAMS = /^(utm_|fbclid$|gclid$|si$|feature$|ref$|igshid$)/i;

function cleanUrl(raw) {
  try {
    const u = new URL(raw.replace(/[),.;\]]+$/, ''));
    if (!/^https?:$/.test(u.protocol)) return null;
    for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(k)) u.searchParams.delete(k);
    u.hash = '';
    return u.toString().replace(/\/$/, '') || u.toString();
  } catch { return null; }
}

function classifyResource(url) {
  let u; try { u = new URL(url); } catch { return 'other'; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'github.com') return 'github';
  if (host === 'youtu.be' || host.endsWith('youtube.com')) return 'youtube';
  if (/(^|\.)(huggingface\.co)$/.test(host)) return 'model-hub';
  if (/docs\.|developer\.|developers\.|api\./.test(host) || /\/(docs|documentation|api)(\/|$)/.test(u.pathname)) return 'docs';
  if (/(discord\.gg|discord\.com|t\.me|telegram\.me)$/.test(host)) return 'community';
  if (/(drive\.google\.com|mega\.nz|mediafire\.com|anonfiles|gofile\.io)$/.test(host)) return 'file-host';
  return 'web';
}

/**
 * Extract candidate resources from description/transcript text.
 * Shortlinks (share.google, bit.ly …) are kept but flagged `shortlink`
 * so a verifier resolves them deliberately instead of blindly following.
 * File-host links are flagged `unverified-download` — never auto-fetched.
 */
function extractResources(text) {
  const src = String(text || '');
  const found = new Map();
  const add = (rawUrl) => {
    const url = cleanUrl(rawUrl);
    if (!url || found.has(url)) return;
    const kind = classifyResource(url);
    const entry = { url, kind, flags: [] };
    if (kind === 'github') {
      const m = new URL(url).pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/);
      if (m && !/^(orgs|topics|search|sponsors|marketplace)$/.test(m[1]))
        entry.repo = `${m[1]}/${m[2].replace(/\.git$/, '')}`;
    }
    if (/(^|\.)(bit\.ly|tinyurl\.com|t\.co|share\.google|goo\.gl|rb\.gy|shorturl\.at)$/i.test(new URL(url).hostname))
      entry.flags.push('shortlink');
    if (kind === 'file-host') entry.flags.push('unverified-download');
    found.set(url, entry);
  };
  for (const m of src.matchAll(/https?:\/\/[^\s<>"']+/gi)) add(m[0]);
  // Bare github.com/owner/repo mentions (common in spoken transcripts).
  for (const m of src.matchAll(/(?:^|[\s(])github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/gi)) add('https://github.com/' + m[1]);
  return [...found.values()];
}

/* ------------------------------------------------------------- claims */

const TOPICS = [
  ['agent', /\b(agent|agentic|subagent|autonomous|planner|mcp|tool[- ]?use|multi[- ]?agent)\b/i],
  ['free-api', /\b(api key|free tier|free api|rate limit|quota|tokens?\/(day|month)|credits?)\b/i],
  ['vps', /\b(vps|virtual (private )?server|hosting|deploy|render|railway|fly\.io|oracle cloud|hetzner)\b/i],
  ['browser', /\b(browser|playwright|puppeteer|headless|scrap(e|ing)|crawl(er|ing)?)\b/i],
  ['media', /\b(image|video|film|render(ing)?|diffusion|text[- ]to[- ](image|video)|upscal)/i],
  ['voice', /\b(voice|tts|stt|speech|whisper|clone[sd]? (a |your )?voice)\b/i],
  ['automation', /\b(automat(e|ion|ed)|workflow|n8n|cron|webhook|pipeline)\b/i],
  ['uncensored', /\b(uncensored|abliterat|no refusals?|permissive model|jailbreak)\b/i],
];

const CLAIM_MARKERS = /\b(free|unlimited|no card|without (a )?card|no sign[- ]?up|open[- ]source|self[- ]host|uncensored|\$\s?\d|stars?\b|per (day|month)|quota|rate limit|faster|beats?|outperform|100%|lifetime|forever free)\b/i;

/** Boundary: recorded for the report, never actioned or catalogued. */
const BOUNDARY_MARKERS = /\b(cracked|leaked (api )?keys?|stolen|key ?farming|mass (account|sign[- ]?up)|duplicate accounts?|bypass(ing)? (paywall|ban|rate limit|verification)|exploit(ing)? (vulnerabilit|users?)|credential stuffing|account (generator|creator bot)|free premium (hack|trick)|mod apk)\b/i;

function splitSentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
}

/**
 * Pull checkable claims out of description/transcript text (or reader.js
 * segments: [{startSec, text}]). Every claim starts life `unverified`;
 * boundary claims are `reject-boundary`. This module never upgrades a
 * claim to verified — that takes the checklist in buildDossier.
 */
function extractClaims(input, { max = 60 } = {}) {
  const units = Array.isArray(input)
    ? input.map((s) => ({ text: String((s && s.text) || ''), startSec: s && s.startSec != null ? s.startSec : null }))
    : splitSentences(input).map((text) => ({ text, startSec: null }));
  const claims = [];
  const seen = new Set();
  for (const unit of units) {
    for (const sentence of (Array.isArray(input) ? [unit.text] : [unit.text])) {
      const text = sentence.trim();
      // Boundary content is always recorded, even without a marketing claim.
      if (text.length < 12 || (!CLAIM_MARKERS.test(text) && !BOUNDARY_MARKERS.test(text))) continue;
      const key = text.toLowerCase().slice(0, 120);
      if (seen.has(key)) continue;
      seen.add(key);
      const boundary = BOUNDARY_MARKERS.test(text);
      claims.push({
        text: text.slice(0, 400),
        startSec: unit.startSec,
        topics: TOPICS.filter(([, re]) => re.test(text)).map(([t]) => t),
        status: boundary ? 'reject-boundary' : 'unverified',
        ...(boundary ? { note: 'Boundary content: record only, do not action or catalogue.' } : {}),
      });
      if (claims.length >= max) return claims;
    }
  }
  return claims;
}

/* ------------------------------------------------------------ dossier */

function verificationChecklist(resource) {
  if (resource.kind === 'github' && resource.repo) return [
    `Open github.com/${resource.repo}: licence file (commercial use allowed?)`,
    'Archived / read-only? Last commit date? Open-issue health?',
    'Star/fork counts today vs the video claim (dated snapshot, they move)',
    'README requirements: paid key, GPU, OS limits, authorization warnings',
    'Release/version pinning: pre-1.0 breaking changes?',
  ];
  if (resource.flags.includes('shortlink')) return [
    'Resolve the shortlink deliberately and record the real destination before trusting it',
    'Then apply the checklist for the destination kind',
  ];
  if (resource.flags.includes('unverified-download')) return [
    'Do NOT download/run: file-host payloads from video descriptions are unverified',
    'Find the same artefact from its official source instead',
  ];
  return [
    'Official pricing / free-tier page: allowance, renewal, card required?',
    'Terms: may the free tier be used via API / in another app, or playground-only?',
    'Rate limits and quota reset period; what happens when exhausted?',
    'Data policy: training on inputs? Region availability (Nigeria)?',
  ];
}

/**
 * Build a research dossier from whatever was legitimately obtained.
 * Any field may be missing (e.g. oEmbed 429) — the dossier says so
 * plainly under `gaps` instead of papering over it.
 */
function buildDossier({ video = null, oembed = null, description = '', transcript = null, channelFeed = null, checkedAt = null } = {}) {
  const ref = parseVideoRef(video || (oembed && (oembed.url || oembed.videoId)) || '');
  const text = [description, typeof transcript === 'string' ? transcript : ''].filter(Boolean).join('\n');
  const resources = extractResources(text);
  const claims = extractClaims(Array.isArray(transcript) ? transcript : text);
  const gaps = [];
  if (!oembed || !oembed.identified) gaps.push('Video title/channel not identified (oEmbed unavailable or title omitted).');
  if (!description) gaps.push('No description obtained; description links/claims unchecked.');
  if (!transcript) gaps.push('No transcript obtained; spoken claims unchecked (try reader.js captions, then voice-local STT).');
  if (!channelFeed) gaps.push('Channel back-catalogue not checked (needs channel id for the Atom feed, or Data API).');
  const dossier = {
    videoId: ref ? ref.videoId : null,
    url: ref ? ref.url : null,
    title: oembed ? oembed.title : null,
    channelName: oembed ? oembed.channelName : null,
    channelUrl: oembed ? oembed.channelUrl : null,
    checkedAt: checkedAt || new Date().toISOString().slice(0, 10),
    resources: resources.map((r) => ({ ...r, verify: verificationChecklist(r) })),
    claims,
    channelRecent: channelFeed && Array.isArray(channelFeed.videos)
      ? channelFeed.videos.map((v) => ({ videoId: v.videoId, title: v.title, publishedAt: v.publishedAt }))
      : [],
    gaps,
    counts: {
      resources: resources.length,
      claims: claims.length,
      boundaryClaims: claims.filter((c) => c.status === 'reject-boundary').length,
      topics: [...new Set(claims.flatMap((c) => c.topics))],
    },
  };
  dossier.markdown = dossierMarkdown(dossier);
  return dossier;
}

function dossierMarkdown(d) {
  const lines = [
    `## ${d.title || '(unidentified video)'} — ${d.url || d.videoId || '?'}`,
    '',
    `- Channel: ${d.channelName || 'unknown'}${d.channelUrl ? ` (${d.channelUrl})` : ''}`,
    `- Checked: ${d.checkedAt}`,
    `- Resources: ${d.counts.resources} · Claims: ${d.counts.claims} (${d.counts.boundaryClaims} boundary) · Topics: ${d.counts.topics.join(', ') || 'none'}`,
    '',
  ];
  if (d.gaps.length) lines.push('### Gaps', ...d.gaps.map((g) => `- ${g}`), '');
  if (d.claims.length) {
    lines.push('### Claims (all unverified until checked)', '',
      '| Claim | Topics | Status |', '|---|---|---|',
      ...d.claims.map((c) => `| ${c.text.replace(/\|/g, '\\|')} | ${c.topics.join(', ') || '—'} | ${c.status} |`), '');
  }
  if (d.resources.length) {
    lines.push('### Resources + verification checklist', '');
    for (const r of d.resources) {
      lines.push(`- **${r.repo || r.url}** (${r.kind}${r.flags.length ? ', ' + r.flags.join(', ') : ''})`,
        ...r.verify.map((v) => `  - [ ] ${v}`));
    }
    lines.push('');
  }
  if (d.channelRecent.length) {
    lines.push('### Channel recent uploads (Atom feed, newest ~15)', '',
      ...d.channelRecent.map((v) => `- ${v.publishedAt ? v.publishedAt.slice(0, 10) + ' ' : ''}${v.title || v.videoId}`), '');
  }
  return lines.join('\n');
}

/* ------------------------------------------------------------ catalog */

/**
 * Catalog-ready entry in catalog.json's schema. Safe defaults: a resource
 * mined from a video is tier B / models [] / uncensored false /
 * verify-first until the dossier checklist is actually done.
 */
function catalogEntry(resource, opts = {}) {
  const url = typeof resource === 'string' ? resource : resource.url;
  const kind = (resource && resource.kind) || classifyResource(url);
  const repo = resource && resource.repo;
  const slug = (opts.id || repo || new URL(url).hostname.replace(/^www\./, ''))
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const date = opts.verifiedDate || new Date().toISOString().slice(0, 10);
  return {
    id: slug,
    provider: opts.provider || (repo ? repo.split('/')[0] : new URL(url).hostname.replace(/^www\./, '')),
    name: opts.name || repo || slug,
    type: opts.type || 'tool',
    base: url, base_url: url,
    models: [], model_examples: opts.modelExamples || [],
    free: opts.free || 'Unverified video claim — see dossier checklist before relying on any free tier',
    free_allowance: opts.freeAllowance || 'Unknown until official pricing/free-tier page is checked',
    signup: opts.signup || url, signup_route: opts.signupRoute || url,
    env: opts.env || '', env_var: opts.env || '',
    card_required: opts.cardRequired != null ? opts.cardRequired : null,
    risk: opts.risk || 'med: mined from a video, claims unverified; do not route until checked',
    gpu: Boolean(opts.gpu), category: opts.category || (kind === 'github' ? 'selfhost' : 'free'),
    uncensored: Boolean(opts.uncensoredVerified),
    verified: date, verified_date: date,
    tier: opts.tier || 'B',
    signup_priority: opts.signupPriority || 'verify-first',
  };
}

/** Split candidate entries into {fresh, duplicates} against catalog ids. */
function dedupeAgainstCatalog(entries, catalog) {
  const ids = new Set((Array.isArray(catalog) ? catalog : (catalog && catalog.providers) || [])
    .map((p) => String(p.id || '').toLowerCase()));
  const fresh = []; const duplicates = [];
  for (const e of entries || []) (ids.has(String(e.id).toLowerCase()) ? duplicates : fresh).push(e);
  return { fresh, duplicates };
}

/* -------------------------------------------------------------- tools */

const str = (description) => ({ type: 'string', description });
const TOOLS = [
  { type: 'function', function: { name: 'video_parse_ref', description: 'Parse a YouTube URL/id into videoId, canonical URL and start timestamp. Fails closed on non-YouTube refs.',
    parameters: { type: 'object', properties: { ref: str('YouTube URL or 11-char video id') }, required: ['ref'] } } },
  { type: 'function', function: { name: 'video_oembed', description: 'Identify a video (title, channel, thumbnail) via keyless oEmbed. Single attempt; 429/private/embed-disabled reported honestly, never retried in a loop.',
    parameters: { type: 'object', properties: { ref: str('YouTube URL or video id') }, required: ['ref'] } } },
  { type: 'function', function: { name: 'video_dossier', description: 'Build a claim/resource verification dossier from a video description and/or transcript (reader.js segments). Boundary claims (cracked/leaked keys, farming, bypasses) are flagged reject-boundary.',
    parameters: { type: 'object', properties: { ref: str('YouTube URL or video id'), description: str('Video description text'), transcript: str('Transcript text (or pass segments via handler opts)') }, required: ['ref'] } } },
  { type: 'function', function: { name: 'video_channel_feed', description: 'Parse a channel Atom feed XML (feeds/videos.xml?channel_id=UC…) into recent public uploads for back-catalogue checks.',
    parameters: { type: 'object', properties: { channelId: str('UC… channel id (builds feed URL)'), xml: str('Feed XML if already fetched') }, required: [] } } },
];

/** Handlers for TOOLS. opts: { fetchFn } injected by the host server. */
function createHandlers(opts = {}) {
  return {
    async video_parse_ref({ ref } = {}) {
      const parsed = parseVideoRef(ref);
      if (!parsed) throw new VideoFeatureError(`Not a YouTube video reference: ${ref}`, { code: 'bad_ref' });
      return parsed;
    },
    async video_oembed({ ref } = {}) { return fetchOembed(ref, opts); },
    async video_dossier({ ref, description, transcript } = {}) {
      return buildDossier({ video: ref, description: description || '', transcript: transcript || null });
    },
    async video_channel_feed({ channelId, xml } = {}) {
      if (xml) return parseChannelFeed(xml);
      if (channelId) return { feedUrl: channelFeedUrl(channelId), note: 'Fetch this URL with the guarded reader, then pass xml back to parse.' };
      throw new VideoFeatureError('video_channel_feed needs channelId or xml', { code: 'bad_args' });
    },
  };
}

module.exports = {
  VideoFeatureError, parseVideoRef, parseTimestamp,
  oembedUrl, normalizeOembed, fetchOembed, parseRetryAfter,
  channelFeedUrl, parseChannelFeed,
  extractResources, classifyResource, extractClaims, TOPICS,
  verificationChecklist, buildDossier, dossierMarkdown,
  catalogEntry, dedupeAgainstCatalog, TOOLS, createHandlers,
};
