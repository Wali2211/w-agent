# Storage Federation — one pool over VPS + S3 + drives + Telegram

`lib/storage-federation.js` (zero deps, Node ≥18) · tests `storage-tests/`
· tools `storage_*` (12) · dashboard data + `CLIENT_SNIPPET`

## 1. The video, verified

**"I Tried the Viral Telegram Storage Hack So You Don't Have To"** —
Techworthy (`@watchtechworthy`), https://www.youtube.com/watch?v=tXFJCOH8280
(title/channel via YouTube oEmbed, one request, HTTP 200; description via
search index). **It is not about connecting VPSes.** The "unlimited
storage" is Telegram: free apps **Tele2Drive** (adds a Telegram drive to
Windows File Explorer) and **TeleDrive** (open source, Windows/Android/
Linux/Mac, folder backup; github.com/Mahmud0808/TeleDrive) store files as
messages in a private channel on your own Telegram account, using your own
free `api_id`/`api_hash`. Companion guide:
https://techworthy.co/telegram-cloud-storage/

Channel context: Techworthy is a small tech-explainer channel; its other
recent videos are the same "viral claim, tested" format (e.g. the FlowOS
"128 MB OS" pair, https://www.youtube.com/watch?v=Iko-OeIt1wE). The
Telegram video itself is unusually honest for the genre — chapters include
"Is Telegram storage safe?", and the guide states the limits below.

### Claim-by-claim verdict

| Claim | Verdict |
|---|---|
| "Unlimited" total storage | **Mostly true today, not a promise.** Telegram publishes no total cap and calls its cloud storage unlimited; each file is capped at **2 GB free / 4 GB Premium**. Telegram can change terms, throttle, or restrict accounts — unofficial API clients are explicitly watched for abuse. |
| Won't affect phone storage | **True for the stored copy** — files live in Telegram's cloud; the phone streams/downloads on demand. But apps cache: TeleDrive's cache starts at 1 GB, and uploading does not delete the local original until you free it. |
| Free alternative to Drive/iCloud/SSD | **As a cold extra copy, yes. As your drive, no.** No E2E encryption in cloud chats (Telegram holds the keys — encrypt before upload), no SLA, slow large uploads (one measured 2.2 GB file: split into 5 parts, ~50 min as speed fell 10→1 MB/s), account/phone loss = drive loss, Bot API route caps at 50 MB up / 20 MB down (user-session MTProto is how the 2 GB apps work). |
| Safe? | Files sit in a private channel only you can see, *unless* the account is compromised. `api_hash` is a password. Never keep the only copy there. |

So W Agent treats Telegram as **one cold replica backend** in a federation
whose hot/streaming tier is storage Wali controls (VPS disks, MinIO, R2/B2).
That gives the video's benefit (huge cheap cold space, phone stays empty)
without betting everything on one revocable account.

## 2. Architecture

```
phone (thin client: stream/view, no copies kept)
   │  presigned URL ───────────────► R2 / B2 / MinIO / S3   (direct, Range)
   │  GET /storage/stream?key= ────► W Agent ──Range──► local disk / WebDAV
   ▼                                     │
W Agent lib/storage-federation.js        ├─ placement planner (score+replicas)
   ├─ registry (env)                     ├─ manifest key -> replicas (+sha256)
   ├─ capacity accounting                ├─ quota + health (429-disciplined)
   └─ rclone runner (allowlisted)        └─ 3-2-1 backup planner
backends: local · minio · s3 · r2 · b2 · webdav · rclone remotes ·
          gdrive/onedrive/dropbox · VPS pool nodes · telegram (cold)
```

Key rules baked in:

- **Capacity honesty:** totals sum only backends with known capacity.
  Telegram is listed as "no published cap", rclone remotes as "unknown"
  until `rclone about` fills them — never summed as infinite.
- **Placement:** score = free-ratio after headroom reserve (10% local/VPS,
  2% cloud) + zero-egress bonus + health + streamable; penalties for
  egress price and cold-only Telegram on hot files. Replicas prefer
  **distinct providers** (anti-affinity); same-provider fill is flagged.
  Files over a backend's per-object cap get a chunk plan (Telegram 2/4 GB,
  B2-via-S3 10 GB, S3/R2 5 TB).
- **Phone thin-client:** `storage_stream_plan` picks presigned redirect
  (R2/B2/MinIO — phone streams direct, zero VPS double-egress) over
  `/storage/stream` Range proxying (local/WebDAV; WebDAV credentials stay
  server-side). RFC 9110 single-range: 206 + `Content-Range`, 416,
  `Accept-Ranges`, ETag/`If-Range`, HEAD, `inline` disposition. Multi-range
  requests get the full body (documented, RFC-legal). The phone keeps only
  a playback cache — data/battery still spent.
- **Quota/health:** 85%/95% warnings, monthly egress budgets, single-attempt
  probes with timeout, `429` → degraded + `Retry-After` surfaced, no retry
  storms. Only operator-registered backends are probed (tool args can't
  supply URLs — no SSRF-by-tool).
- **Secrets:** env values live in private fields; every output passes
  redaction/sanitising (tested: R2/B2/WebDAV/Telegram secrets never appear
  in dashboard JSON). Presigned URLs are bearer secrets until expiry
  (clamped ≤7 days, default 1 h).

## 3. Configuration (env)

| Backend | Env | Notes |
|---|---|---|
| Local | `STORAGE_LOCAL_DIR` (+`STORAGE_LOCAL_CAPACITY_BYTES`/`_USED_BYTES`) | capacity auto-read via `statfs` |
| MinIO | `MINIO_ENDPOINT` (default `http://minio:9000`), `MINIO_ROOT_USER/PASSWORD` or `S3_ACCESS_KEY_ID/SECRET`, `MINIO_BUCKET` | matches existing compose `S3_*` convention (CLOUD_STACK.md) |
| R2 | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | 10 GB free default, zero egress — best streaming target; card may be required |
| B2 | `B2_KEY_ID`/`B2_ACCESS_KEY_ID`, `B2_APPLICATION_KEY`, `B2_BUCKET`, `B2_ENDPOINT` | 10 GB free; egress free to 3× stored |
| S3 | `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, keys | egress ~$0.09/GB — archive, don't stream |
| WebDAV | `WEBDAV_URL`, `WEBDAV_USERNAME`, `WEBDAV_PASSWORD` | Nextcloud etc.; quota via PROPFIND parsing helper |
| Drives | `GDRIVE_REFRESH_TOKEN` / `ONEDRIVE_*` / `DROPBOX_ACCESS_TOKEN` | presence-gated; move bytes via rclone; free 15/5/2 GB |
| rclone | `RCLONE_REMOTES=gdrive,b2remote` | `storage_rclone action=about` fills capacity |
| VPS pool | `STORAGE_VPS_NODES=[{"id":"altare","url":"https://…","capacityBytes":…,"usedBytes":…}]` | each node = W Agent/MinIO/WebDAV on another VPS; health via `/healthz` |
| Telegram | `TELEGRAM_STORAGE=1` or `TELEGRAM_API_ID`+`TELEGRAM_API_HASH`, `TELEGRAM_PREMIUM=1` | hash value is never stored, only presence; MTProto session owned by TeleDrive/Teldrive, not this module |

Per-backend overrides: `<PREFIX>_CAPACITY_BYTES`, `<PREFIX>_USED_BYTES`.

## 4. Pooling everything with rclone (the "connect all VPS" part)

rclone's **union** backend joins remotes/local paths into one view;
`create_policy=mfs` writes new files to the upstream with most free space
(https://rclone.org/union/). Generate the config with
`storage_rclone action=union-config upstreams=["vps1:pool","r2:pool","gdrive:pool"]`:

```ini
[pool]
type = union
upstreams = vps1:pool r2:pool gdrive:pool
action_policy = epall
create_policy = mfs
search_policy = ff
cache_time = 120
```

⚠️ rclone treats unknown free space as unlimited — an upstream that can't
report space (some drives/Telegram bridges) will absorb everything. Set
quotas there. `combine` (https://rclone.org/combine/) is the alternative
when you want each backend as its own top-level folder instead of pooled.

Serve the pool to the phone without a FUSE mount cache filling the VPS:
`rclone serve http pool: --addr 127.0.0.1:8080 --read-only` (behind Caddy
+ auth), or `serve webdav`/`serve s3`. `storage_rclone action=commands`
returns the full command set. The runner is allowlisted
(listremotes/about/lsd/ls/size/check/copy/sync/serve/config), `shell:false`,
and `sync` (mirror-delete) requires `confirm:true` after a `--dry-run`.

VPS nodes join three ways, pick per node: (a) SFTP/WebDAV rclone remote →
union upstream; (b) MinIO on the node → S3 backend here; (c) W Agent on the
node → `STORAGE_VPS_NODES` entry for health/capacity. All three can coexist.

## 5. Telegram tier (using the hack safely)

1. Manual, zero setup: send files **as files** (not photos — compression)
   to Saved Messages or a private channel. ≤2 GB each.
2. App tier: TeleDrive/Tele2Drive with your own `api_id`/`api_hash` from
   my.telegram.org; enable its upload encryption; set cache limit small on
   the phone; chunking is automatic (512 MB parts observed).
3. Server tier: Teldrive-style self-hosted gateway if W Agent must push
   programmatically — still a user session, still revocable.

Rules: encrypt sensitive files before upload (cloud chats aren't E2E),
keep the manifest + sha256 in the federation, replicate anything important
to B2/R2/VPS as well, and expect throttling on bulk moves.

## 6. Backup (3-2-1)

`storage_backup_plan sizeBytes=…` checks: 3 placeable copies, ≥2 providers,
≥1 cold/offsite (B2/R2 preferred; Telegram only as an *extra*), and
"restore tested" — which is always reported **false** until a human
restores a file and compares sha256. Nightly pattern:
`rclone copy <data> pool:backups/$(date +%F)` + `rclone check`; prune with
retention, never blind `sync`.

## 7. Integration (parent/integration worker)

```js
const { createFederation, TOOL_DEFS, dispatchTool, CLIENT_SNIPPET } =
  require('./lib/storage-federation');
const fed = createFederation({ manifestPath: 'data/storage-manifest.json' });
app.use(fed.httpHandler({ authorize: (req) => isAuthed(req) })); // MUST be behind auth
// agent tools: dispatchTool(fed, name, args)  ·  UI: CLIENT_SNIPPET + GET /storage/dashboard
```

Routes: `GET /storage/dashboard`, `GET /storage/backends`,
`GET|HEAD /storage/stream?key=…[&proxy=1]`. Without `authorize` the handler
401s (unless `allowUnauthenticated:true` is explicit). Tools auto-register
in `lib/tools-registry.js` (verified: 12 `storage_*`, no scan errors);
category falls to `other`/tier B until integration adds a `storage_` rule.

## 8. Honest limits

- No true unlimited anywhere: finite disks/quotas, throttles, revocable
  accounts, ToS. Pooling many accounts of one provider to dodge quotas can
  get all of them closed.
- Egress is the real cost: S3 ~$0.09/GB, B2 free only to 3× stored, VPS
  bandwidth caps; R2 zero-egress is the exception.
- MinIO community edition is EOL (AIStor single-node free now) — fine
  single-node, but plan updates/migration.
- Federation ≠ backup until replicas are on different providers **and** a
  restore is tested. A manifest loss without per-backend listing is painful:
  keep `manifestPath` itself backed up (it's small JSON).
- This module plans/presigns/streams/probes and writes local files; bulk
  transfers to cloud/Telegram run through rclone/TeleDrive/Teldrive —
  deliberately, they're the maintained tools for those protocols.

## 9. Verification

```
node --check lib/storage-federation.js
node --test 'storage-tests/*.test.js'   # 11 tests, no network
```

Covered: env intake + secret non-leakage, capacity accounting (unknown ≠
infinite), placement scoring/anti-affinity/chunking/shortfall, quota
warnings + egress budget, Range parsing, real-HTTP 206/416/HEAD/ETag/auth/
traversal, SigV4 presign determinism + expiry clamp, health 429 discipline
(exactly one attempt), rclone union/parsers/allowlist/sync-confirm,
3-2-1 plan, tool dispatch, snippet syntax, manifest persistence.

## Sources (checked 2026-12-28/29)

- Video + guide: https://www.youtube.com/watch?v=tXFJCOH8280 ·
  https://techworthy.co/telegram-cloud-storage/
- Telegram limits cross-check: https://limitlesscloud.org/telegram-cloud-storage ·
  https://www.makeuseof.com/cloud-trick-gives-unlimited-photo-storage-free
- rclone union/combine: https://rclone.org/union/ · https://rclone.org/combine/
- R2/B2/MinIO pricing & free tiers: https://agentdeals.dev/storage-comparison-2026 ·
  https://geekflare.com/guides/best-object-storage/
- Existing project context: docs/UNLIMITED_STACK.md, docs/CLOUD_STACK.md
