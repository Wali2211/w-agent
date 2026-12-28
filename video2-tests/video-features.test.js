'use strict';
/* Video-research features: ref parsing, oEmbed (injected fetch, no network),
   channel Atom feed, resource/claim extraction, dossier, catalog entries.
   Run: node --test video2-tests/ */
const { test } = require('node:test');
const assert = require('node:assert');
const vf = require('../lib/video-features');

test('parseVideoRef: all URL shapes + timestamps, fails closed otherwise', () => {
  assert.strictEqual(vf.parseVideoRef('https://youtu.be/Z3rKyVfNsjQ').videoId, 'Z3rKyVfNsjQ');
  assert.strictEqual(vf.parseVideoRef('https://youtu.be/JoK3FwmJwEI?t=1m30s').startSec, 90);
  assert.strictEqual(vf.parseVideoRef('https://www.youtube.com/watch?v=Z3rKyVfNsjQ&list=PLx').kind, 'watch');
  assert.strictEqual(vf.parseVideoRef('https://www.youtube.com/shorts/Z3rKyVfNsjQ').kind, 'shorts');
  assert.strictEqual(vf.parseVideoRef('Z3rKyVfNsjQ').url, 'https://www.youtube.com/watch?v=Z3rKyVfNsjQ');
  assert.strictEqual(vf.parseVideoRef('https://vimeo.com/Z3rKyVfNsjQ'), null);
  assert.strictEqual(vf.parseVideoRef('https://www.youtube.com/watch?v=short'), null);
  assert.strictEqual(vf.parseVideoRef('javascript:alert(1)'), null);
  assert.strictEqual(vf.parseVideoRef(''), null);
});

test('oEmbed: URL, normalisation (missing title, relative author), status mapping, no retries', async () => {
  assert.match(vf.oembedUrl('https://youtu.be/Z3rKyVfNsjQ'),
    /^https:\/\/www\.youtube\.com\/oembed\?url=https%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3DZ3rKyVfNsjQ&format=json$/);
  const ok = vf.normalizeOembed({ title: 'T', author_name: 'Chan', author_url: '/channel/UC1234567890123456789012', html: '<iframe>' }, 'Z3rKyVfNsjQ');
  assert.strictEqual(ok.identified, true);
  assert.strictEqual(ok.channelId, 'UC1234567890123456789012');
  assert.strictEqual(ok.channelUrl, 'https://www.youtube.com/channel/UC1234567890123456789012');
  assert.ok(!('html' in ok));
  const bare = vf.normalizeOembed({}, 'Z3rKyVfNsjQ');
  assert.strictEqual(bare.identified, false);
  assert.strictEqual(bare.title, null);

  let calls = 0;
  const limited = async () => { calls++; return { status: 429, headers: new Map([['retry-after', '120']]), json: async () => ({}) }; };
  // fetch-like headers.get shim
  const fetchFn = async (url) => { const r = await limited(url); return { ...r, headers: { get: (k) => r.headers.get(k) } }; };
  await assert.rejects(vf.fetchOembed('Z3rKyVfNsjQ', { fetchFn }),
    (e) => e.code === 'rate_limited' && e.retryAfterSec === 120);
  assert.strictEqual(calls, 1); // single attempt, never a retry loop
  await assert.rejects(vf.fetchOembed('Z3rKyVfNsjQ', { fetchFn: async () => ({ status: 401, json: async () => ({}) }) }),
    (e) => e.code === 'embed_disabled');
  await assert.rejects(vf.fetchOembed('Z3rKyVfNsjQ', { fetchFn: async () => ({ status: 404, json: async () => ({}) }) }),
    (e) => e.code === 'not_found');
  const good = await vf.fetchOembed('JoK3FwmJwEI', {
    fetchFn: async () => ({ status: 200, json: async () => ({ title: 'Hello', author_name: 'C', author_url: 'https://www.youtube.com/@c' }) }),
  });
  assert.strictEqual(good.title, 'Hello');
});

const FEED = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
<yt:channelId>UC1234567890123456789012</yt:channelId><title>Chan</title>
<author><name>Chan &amp; Co</name></author>
<entry><yt:videoId>Z3rKyVfNsjQ</yt:videoId><title>Free VPS &lt;guide&gt;</title>
<link rel="alternate" href="https://www.youtube.com/watch?v=Z3rKyVfNsjQ"/>
<published>2026-12-20T00:00:00+00:00</published>
<media:group><media:description>desc</media:description>
<media:community><media:statistics views="1234"/></media:community></media:group></entry>
<entry><yt:videoId>bad</yt:videoId><title>dropped</title></entry></feed>`;

test('channel feed: URL validation + Atom parsing', () => {
  assert.strictEqual(vf.channelFeedUrl('UC1234567890123456789012'),
    'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012');
  assert.throws(() => vf.channelFeedUrl('@handle'), /channel id/);
  const feed = vf.parseChannelFeed(FEED);
  assert.strictEqual(feed.channel.name, 'Chan & Co');
  assert.strictEqual(feed.videos.length, 1);
  assert.strictEqual(feed.videos[0].title, 'Free VPS <guide>');
  assert.strictEqual(feed.videos[0].views, 1234);
});

test('extractResources: dedupe, tracking strip, github/shortlink/file-host flags', () => {
  const res = vf.extractResources(
    'Repo https://github.com/yt-dlp/yt-dlp?utm_source=x and github.com/yt-dlp/yt-dlp again. ' +
    'Docs https://example.com/docs/start. Short https://bit.ly/abc. File https://drive.google.com/file/d/1/view.');
  const byKind = Object.fromEntries(res.map((r) => [r.kind, r]));
  assert.strictEqual(res.filter((r) => r.repo === 'yt-dlp/yt-dlp').length, 1);
  assert.ok(!byKind.github.url.includes('utm_'));
  assert.ok(byKind.web.flags.includes('shortlink'));
  assert.ok(byKind['file-host'].flags.includes('unverified-download'));
});

test('extractClaims: topics, unverified default, boundary flagged', () => {
  const claims = vf.extractClaims(
    'This free API gives unlimited tokens per day with no card required for your agent. ' +
    'It is an uncensored model with no refusals for voice cloning. ' +
    'Download the cracked version with leaked API keys inside. ' +
    'The weather is nice today and we went for a long walk together.');
  assert.strictEqual(claims.length, 3);
  assert.ok(claims[0].topics.includes('free-api') && claims[0].topics.includes('agent'));
  assert.strictEqual(claims[0].status, 'unverified');
  assert.ok(claims[1].topics.includes('uncensored') && claims[1].topics.includes('voice'));
  assert.strictEqual(claims[2].status, 'reject-boundary');
  const seg = vf.extractClaims([{ startSec: 42, text: 'Get a free VPS forever, no card needed at all.' }]);
  assert.strictEqual(seg[0].startSec, 42);
  assert.ok(seg[0].topics.includes('vps'));
});

test('buildDossier: honest gaps, checklist, markdown; catalog entry safe defaults + dedupe', () => {
  const d = vf.buildDossier({
    video: 'https://youtu.be/Z3rKyVfNsjQ', oembed: null,
    description: 'Free unlimited API, no card. https://github.com/yt-dlp/yt-dlp',
    checkedAt: '2026-12-29',
  });
  assert.strictEqual(d.videoId, 'Z3rKyVfNsjQ');
  assert.strictEqual(d.title, null);
  assert.ok(d.gaps.some((g) => /not identified/.test(g)));
  assert.ok(d.gaps.some((g) => /transcript/i.test(g)));
  assert.ok(d.resources[0].verify.some((v) => /licence/i.test(v)));
  assert.match(d.markdown, /unidentified video/);
  assert.match(d.markdown, /Claims \(all unverified/);

  const entry = vf.catalogEntry(d.resources[0], { verifiedDate: '2026-12-29' });
  assert.strictEqual(entry.id, 'yt-dlp-yt-dlp');
  assert.deepStrictEqual(entry.models, []);
  assert.strictEqual(entry.tier, 'B');
  assert.strictEqual(entry.uncensored, false);
  assert.strictEqual(entry.signup_priority, 'verify-first');
  const { fresh, duplicates } = vf.dedupeAgainstCatalog([entry, { id: 'venice' }], { providers: [{ id: 'venice' }] });
  assert.strictEqual(fresh.length, 1);
  assert.strictEqual(duplicates.length, 1);
});

test('tools + handlers wired, bad refs fail closed', async () => {
  assert.deepStrictEqual(vf.TOOLS.map((t) => t.function.name),
    ['video_parse_ref', 'video_oembed', 'video_dossier', 'video_channel_feed']);
  const h = vf.createHandlers({ fetchFn: async () => ({ status: 200, json: async () => ({ title: 'X', author_name: 'Y' }) }) });
  assert.strictEqual((await h.video_parse_ref({ ref: 'https://youtu.be/JoK3FwmJwEI' })).videoId, 'JoK3FwmJwEI');
  assert.strictEqual((await h.video_oembed({ ref: 'JoK3FwmJwEI' })).title, 'X');
  await assert.rejects(h.video_parse_ref({ ref: 'https://example.com/x' }), /Not a YouTube/);
  assert.match((await h.video_channel_feed({ channelId: 'UC1234567890123456789012' })).feedUrl, /videos\.xml/);
});
