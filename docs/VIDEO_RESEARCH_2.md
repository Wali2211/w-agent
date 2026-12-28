# Video Research 2 — two unidentified videos + video-mining pipeline

Checked 2026-12-29 (WAT). Videos assigned:
`https://youtu.be/Z3rKyVfNsjQ` and `https://youtu.be/JoK3FwmJwEI`.

## Honest headline: neither video could be identified in this run

| Video | Title | Channel | Description | Transcript |
|---|---|---|---|---|
| `Z3rKyVfNsjQ` | **unknown** | **unknown** | not obtained | not obtained |
| `JoK3FwmJwEI` | **unknown** | **unknown** | not obtained | not obtained |

What was actually tried, and what happened:

- Direct page fetch of both `youtu.be` links: **HTTP 429 (rate limited)**
  on both, after the fetcher's own retries. Per rate-limit discipline the
  requests were **not** repeated through another endpoint/tool in this
  run — hammering YouTube through mirrors to defeat a 429 is exactly how
  an IP gets properly blocked, and it would poison W Agent's own reader.
- Web search for both IDs (plain and quoted): **no indexed results** for
  either video — consistent with very recent uploads. Search snippets
  returned were unrelated noise and were discarded, not guessed from.
- `yt-dlp` is **not installed** on this VM (`command not found`), so the
  yt-dlp metadata/subtitle route was unavailable here.
- No local trace: neither ID appears in `docs/`, `README.md`, or memory
  notes, so there was no prior identification to fall back on.

Therefore: **no channel back-catalogue check, no claim verification, and
no feature extraction from these two videos was possible.** Anything
written here about their content would be invention. This is a stated
limit, not a negative finding about the videos.

### Exact re-run recipe (parent / next worker, once 429 cools down)

1. Identify (cheapest, keyless, one attempt each — now implemented in
   `lib/video-features.js` as `video_oembed`):
   `GET https://www.youtube.com/oembed?url=<watch-url>&format=json`
   → `title`, `author_name`, `author_url`, `thumbnail_url`.
   401 = embedding disabled, 403 = private, 404 = gone/bad id,
   429 = still rate-limited: stop and wait, do not loop.
2. Transcript/description: existing `lib/reader.js`
   `reader_youtube_transcript` (caption tracks, no key); if captions are
   absent/bot-walled, fall back to audio + `lib/voice-local.js` STT.
   Optional VPS-side backup: install `yt-dlp` (see catalog entry below)
   and use `--skip-download --write-subs --write-auto-subs
   --write-info-json` — metadata/subtitles only, no media download.
3. Channel back-catalogue: resolve the `UC…` channel id (oEmbed
   `author_url` sometimes carries it; otherwise the channel page), then
   `https://www.youtube.com/feeds/videos.xml?channel_id=UC…`
   (Atom, newest ~15 uploads; parser: `video_channel_feed`).
   A deeper catalogue needs the YouTube Data API (key + quota).
4. Mine + verify: `video_dossier` extracts resources/claims with a
   per-resource verification checklist; verify GitHub claims
   (licence/archived/stars/activity) and vendor claims (official
   pricing/free-tier/card/terms) before anything enters `catalog.json`.
   Boundary content (cracked/leaked keys, key/account farming, bypasses,
   exploitation) is flagged `reject-boundary` and never actioned.

## What was built instead (`lib/video-features.js`, zero deps)

The failure above is itself the feature gap: W Agent had a transcript
reader but no disciplined video-mining layer. Built and tested
(`node --test "video2-tests/*.test.js"` — 7 passing, no network):

- `parseVideoRef` — youtu.be/watch/shorts/live/embed/bare-id + `?t=`
  timestamps; non-YouTube refs fail closed.
- `fetchOembed` / `normalizeOembed` — keyless identification, single
  attempt via injected fetch, 401/403/404/429 mapped to honest codes,
  `Retry-After` surfaced, **never retries in a loop**; missing
  title/author (legal in oEmbed) returned as `null`, never invented;
  third-party embed HTML dropped.
- `channelFeedUrl` / `parseChannelFeed` — public Atom back-catalogue
  (validates `UC` + 22-char ids; handles alone cannot build a feed).
- `extractResources` — URLs + bare `github.com/owner/repo` mentions,
  de-duplicated, tracking params stripped, shortlinks and file-host
  downloads flagged (`unverified-download` = never auto-fetch).
- `extractClaims` — checkable-claim sentences from description or
  reader.js transcript segments, topic-tagged (agent / free-api / vps /
  browser / media / voice / automation / uncensored), all starting
  `unverified`; boundary claims `reject-boundary` even without a
  marketing marker.
- `buildDossier` — JSON + Markdown dossier with explicit `gaps`
  (unidentified video, missing transcript, unchecked channel…) and a
  per-resource verification checklist, so no video claim can silently
  become a catalog fact.
- `catalogEntry` / `dedupeAgainstCatalog` — catalog-schema entries with
  safe defaults (`models: []`, tier `B`, `uncensored: false`,
  `verify-first`) until verification is actually done.
- Agent tools: `video_parse_ref`, `video_oembed`, `video_dossier`,
  `video_channel_feed` (+ `createHandlers({fetchFn})`).

Parent wiring suggestion (not done here — parallel v5.1 integration owns
`server.js`/`package.json`): register the four tools beside the reader
tools, pass the server's guarded fetch as `fetchFn`, add
`video2-tests/*.test.js` to the `test` script glob, and route
"watch/mine this video" requests through oEmbed → reader transcript →
dossier → checklist → catalog proposal (human/agent approval before merge).

## Verified backup resources (the identification stack itself)

Verified 2026-12-29 against public sources; none of these were in
`catalog.json` (172 entries checked — no youtube/yt-dlp/oembed/rss ids):

| Resource | Verdict |
|---|---|
| YouTube oEmbed (`youtube.com/oembed`) | **Keyless and real**, though undocumented in Google's developer docs; advertised on watch pages and in the oEmbed provider registry. Returns only title/author/thumbnail/embed — no description, duration, views, or date. Title/author are optional fields. Errors: 401 embed-disabled, 403 private, 404 unknown. Recently re-verified live by independent write-ups (Nov–Dec 2026). |
| YouTube channel Atom feed (`feeds/videos.xml?channel_id=UC…`) | **Works, undocumented.** Newest ~15 uploads with title/link/date/description/views; no transcript. Needs the `UC…` id — `@handles` do not work. Undocumented = could change; treat as backup, not foundation. |
| `yt-dlp/yt-dlp` | **Unlicense** (public-domain dedication; PyInstaller bundles add GPLv3+ components), extremely active (~184k★ Aug 2026 snapshot, higher since). `--skip-download --write-subs/--write-auto-subs --write-info-json` gets metadata + captions without media. Caveats: downloading media can violate YouTube ToS (use metadata/captions for research; media only where rights allow); timedtext 429s happen — throttle (`--sleep-subtitles`), don't cookie-farm or rotate identities to defeat limits. Not installed on this VM; install on the Altare VPS if adopted. |
| YouTube Data API v3 | Official route to description/duration/views/search/full back-catalogue. Needs a Google Cloud project + API key and has a daily quota — a legitimate backup when oEmbed/feed are insufficient, not a first resort. |

## Catalog-ready entries (parent/catalog worker merges)

Non-LLM entries keep `models: []` per catalog convention; `type:"tool"`
entries are reference/selfhost only and must never enter LLM routing.

```json
[
  {"id":"youtube-oembed","provider":"YouTube (Google)","name":"YouTube oEmbed metadata","type":"tool",
   "base":"https://www.youtube.com/oembed","base_url":"https://www.youtube.com/oembed",
   "models":[],"model_examples":["title/author_name/author_url/thumbnail_url only"],
   "free":"Keyless public endpoint; no API key, no quota documented; undocumented by Google",
   "free_allowance":"Per-request metadata; 401 embed-disabled, 403 private, 404 unknown, 429 rate-limited",
   "signup":"https://www.youtube.com/oembed","signup_route":"none (keyless GET with url= + format=json)",
   "env":"","env_var":"","card_required":false,
   "risk":"low-med: undocumented endpoint, fields optional, no description/duration/views; single-attempt + backoff on 429",
   "gpu":false,"category":"free","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"A","signup_priority":"claim-when-ready"},
  {"id":"youtube-channel-rss","provider":"YouTube (Google)","name":"YouTube channel Atom feed","type":"tool",
   "base":"https://www.youtube.com/feeds/videos.xml","base_url":"https://www.youtube.com/feeds/videos.xml",
   "models":[],"model_examples":["newest ~15 uploads per channel_id=UC..."],
   "free":"Keyless public Atom feed per channel/playlist; undocumented",
   "free_allowance":"~15 newest uploads; no paging, no transcript; @handles do not work, UC id required",
   "signup":"https://www.youtube.com/feeds/videos.xml","signup_route":"none (keyless GET)",
   "env":"","env_var":"","card_required":false,
   "risk":"med: undocumented, could change or error for stretches; back-catalogue beyond 15 needs Data API",
   "gpu":false,"category":"free","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"B","signup_priority":"claim-when-ready"},
  {"id":"yt-dlp","provider":"yt-dlp","name":"yt-dlp (metadata/subtitles)","type":"tool",
   "base":"https://github.com/yt-dlp/yt-dlp","base_url":"https://github.com/yt-dlp/yt-dlp",
   "models":[],"model_examples":["--skip-download --write-subs --write-auto-subs --write-info-json"],
   "free":"Unlicense open source; self-hosted CLI (PyInstaller bundles include GPLv3+ components)",
   "free_allowance":"Self-hosted, no quota; timedtext may 429 — throttle, do not defeat limits",
   "signup":"https://github.com/yt-dlp/yt-dlp","signup_route":"pip install yt-dlp / official release binary (verify checksums)",
   "env":"","env_var":"","card_required":false,
   "risk":"med: media downloading can violate YouTube ToS — research use is metadata/captions; not installed on current VM",
   "gpu":false,"category":"selfhost","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"A","signup_priority":"claim-when-ready"},
  {"id":"youtube-data-api","provider":"Google","name":"YouTube Data API v3","type":"tool",
   "base":"https://developers.google.com/youtube/v3","base_url":"https://www.googleapis.com/youtube/v3",
   "models":[],"model_examples":["videos.list, channels.list, search.list, playlistItems.list"],
   "free":"Free with Google Cloud project + API key, daily quota units apply",
   "free_allowance":"Quota-limited; official route to description/duration/views/full back-catalogue",
   "signup":"https://console.cloud.google.com","signup_route":"Google Cloud project + enable YouTube Data API v3 + API key",
   "env":"YOUTUBE_API_KEY","env_var":"YOUTUBE_API_KEY","card_required":false,
   "risk":"low: official but quota-bound; use only when oEmbed/feed/reader are insufficient",
   "gpu":false,"category":"free","uncensored":false,"verified":"2026-12-29","verified_date":"2026-12-29",
   "tier":"B","signup_priority":"verify-first"}
]
```

## Limits

- **Both assigned videos remain unidentified** (429 + unindexed +
  no yt-dlp). No titles, channels, claims, or back-catalogues are
  reported for them, because none were obtained. Re-run recipe above.
- Backup-resource verdicts rest on Dec-2026 public write-ups and repo
  data surfaced in search, not on live calls from this VM (the 429 made
  live YouTube calls inappropriate in this run).
- `lib/video-features.js` claim extraction is heuristic sentence
  mining, not comprehension: it surfaces claims for verification, it
  does not verify them. Verification stays a checklist + human/agent step.
