# W Agent — full VPS/cloud stack

"Install a lot of it: VPS servers and cloud." This is the whole stack:
one Docker Compose file, two RAM profiles, cloud fallbacks for every
stateful piece. Host/domain choice lives in `docs/VPS_DOMAIN.md`
(Altare 4GiB primary, 8GB host second; Railway/Render fallback only).

## Install

```bash
./install.sh            # auto: >=6GiB RAM -> full, else core
./install.sh --core     # 4GB (Altare): agent + Caddy + Postgres + Redis
./install.sh --full     # 8GB: core + MinIO + browser-worker + Uptime Kuma
DOMAIN=w-agent.duckdns.org ./install.sh --core   # non-interactive + HTTPS
```

`--full` on <6GiB is refused (limits alone total 5312M) unless
`FORCE_FULL=1`. Install is idempotent; `.env` secrets are generated on
the VPS and never overwritten. Re-running with an explicit different
profile rewrites only the sizing keys, never secrets.

## Services & profiles

| Service | Profile(s) | Image | Published | Purpose |
|---|---|---|---|---|
| `w-agent` | core+full | built (Node 20 + Chromium) | loopback 3000 | agent API/UI, scheduler, per-chat workspaces on `wagent-data` |
| `caddy` | core+full | `caddy:2-alpine` | **80/443 public** | auto-HTTPS reverse proxy (only public service) |
| `postgres` | core+full | `postgres:16-alpine` | none | local DB for workers/future driver |
| `redis` | core+full | `redis:7-alpine` | none | cache/queue, AOF + LRU cap |
| `minio` | `storage`, `full` | `minio/minio` | loopback 9000/9001 | S3-compatible object storage |
| `minio-init` | `storage`, `full` | `minio/mc` | none | one-shot: creates bucket + versioning, exits |
| `browser-worker` | `browser`, `full` | agent image | loopback 9222 | headless Chromium, CDP for `lib/browser.js` |
| `uptime-kuma` | `monitoring`, `full` | `louislam/uptime-kuma:1` | loopback 3001 | monitoring + alerts |
| `chat-worker` | `worker` | agent image | none (`network_mode: none`) | per-chat sandbox, on-demand only |
| `ollama` | `gpu` | `ollama/ollama` | loopback 11434 | local LLM, NVIDIA hosts only |

`chat-worker` and `ollama` are deliberately **not** in `full`: the
worker is spawned per chat (`docker compose --profile worker run --rm
-e CHAT_ID=abc -v chat-abc:/data chat-worker`), and a CPU Ollama model
would eat the full profile's headroom. On 8GB CPU-only, stop
`browser-worker` before trying Ollama.

Networks: `edge` (Caddy↔agent only) and `backend`
(agent↔Postgres/Redis/MinIO/browser/Kuma). Caddy cannot reach the
databases. Everything except Caddy is loopback or unpublished —
MinIO console, Kuma and CDP are reached by SSH tunnel:

```bash
ssh -L 9001:127.0.0.1:9001 -L 3001:127.0.0.1:3001 -L 9222:127.0.0.1:9222 <vps>
# MinIO console http://127.0.0.1:9001 · Kuma http://127.0.0.1:3001
```

CDP (9222) has **no authentication** — never publish it publicly.
Optional public MinIO/Kuma subdomains are commented in `Caddyfile`
(they require adding `backend` to Caddy's networks + DNS records).

## RAM profiles (exact limits, MiB)

| Service | 4GB core | 8GB core | 8GB full |
|---|---:|---:|---:|
| w-agent | 1536 | 3072 | 2048 |
| caddy | 128 | 192 | 192 |
| postgres | 384 | 768 | 512 |
| redis | 192 | 384 | 256 |
| minio | — | — | 512 |
| browser-worker | — | — | 1536 |
| uptime-kuma | — | — | 256 |
| **Always-on total** | **2240** | **4416** | **5312** |
| Host RAM | 4096 | 8192 | 8192 |
| **Headroom (OS, page cache, spikes)** | **1856** | **3776** | **2880** |
| chat-worker (each, on-demand) | 512 | 1024 | 1024 |
| minio-init (one-shot, transient) | — | — | 128 |

All limits are env-tunable in `.env` (`AGENT_MEM`, `PG_MEM`,
`REDIS_MEM`/`REDIS_MAXMEMORY`, `CADDY_MEM`, `MINIO_MEM`, `BROWSER_MEM`,
`KUMA_MEM`, `WORKER_MEM`, `NODE_OPTIONS` heap cap, `*_CPUS`).
`install.sh` writes the profile's values; compose defaults are the
4GB-core column, so a bare `docker compose up -d` is 4GB-safe.

**4GB extras rule:** core (2240M) + ONE extra fits — browser +1024M
(→3264M), MinIO +512M (→2752M) or Kuma +256M (→2496M). All three
(→4032M before the OS) will OOM. Add one:

```bash
docker compose --profile browser up -d     # or storage / monitoring
```

**Swap:** on a 4GB host with root, 2GB swap turns Chromium spikes from
OOM-kills into slowdowns:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

(Container-style hosts like Altare may not allow this — install.sh
warns and continues.)

## Cloud fallback wiring (env only, no code change)

Local services are the default; every stateful piece can point at a
free cloud service instead by setting `.env` keys (install.sh picks
these up from the environment too). Honest status: `server.js` today
persists via the cloud REST DBs; local Postgres/Redis and `S3_*` are
wired in compose for workers/future driver support and are **not yet
consumed by server.js** — a raw local `DATABASE_URL` is reported
"unsupported (needs driver)".

| Piece | Local default | Cloud fallback env | Notes |
|---|---|---|---|
| Postgres | `postgres:5432` via `DATABASE_URL` default | `NEON_DATABASE_URL`, or set `DATABASE_URL` to the cloud URL (wins over local) | Neon free tier; keep local Postgres running for workers or stop it to save 384M |
| KV/DB | — | `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`, `SUPABASE_URL` + `SUPABASE_KEY`, `MONGODB_DATA_API_URL/KEY/SOURCE` | already read by server.js via `env_file` |
| Redis | `redis://redis:6379` via `REDIS_URL` | `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (REST, server.js), or `REDIS_URL=rediss://…` for a TCP cloud Redis | Upstash free tier |
| Object storage | MinIO `S3_ENDPOINT=http://minio:9000`, bucket `w-agent` | `S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com` (R2) / Backblaze B2 S3 endpoint + `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`/`S3_BUCKET`/`S3_REGION` | same S3 API; use a dedicated bucket-scoped key in cloud, not root |
| Browser | in-process Chromium, or `browser-worker` via `BROWSER_CDP_URL=http://browser-worker:9222` | `BROWSER_WS_ENDPOINT`, `BROWSERBASE_API_KEY`, `BROWSERLESS_API_KEY`, `STEEL_API_KEY`… (see `.env.example`) | cloud browser = the 512MB-host escape hatch |
| LLM | catalog APIs in `.env`; `ollama` GPU profile | `OLLAMA_BASE_URL`, `VLLM_BASE_URL`, provider keys | unchanged by this stack |
| Whole agent | Altare/8GB VPS | Render/Railway slim image (`WITH_CHROMIUM=false`), sleeps, 512MB | fallback only, see VPS_DOMAIN.md |

Recommended combos:

- **Altare 4GB (primary):** `--core` + Neon/Turso/Upstash env (cloud
  persistence survives VPS loss) + `--profile browser` only if local
  Chromium in the agent proves tight. Single public port? See the
  single-port note in `docs/VPS_DOMAIN.md` (skip Caddy).
- **8GB host:** `--full` — everything local, cloud DB env as backup
  persistence, backups copied off-box.
- **No VPS yet:** Render slim + cloud DBs + cloud browser keys.

## MinIO

Bucket `w-agent` (versioning on) is created by `minio-init`. Root
user/password are generated into `.env` (`MINIO_ROOT_USER` /
`MINIO_ROOT_PASSWORD`); the agent gets them as `S3_ACCESS_KEY_ID` /
`S3_SECRET_ACCESS_KEY` unless dedicated `S3_*` keys are set. For
anything beyond personal use, create a bucket-scoped MinIO user and
put its keys in `S3_*` instead of sharing root. Manual ops:

```bash
docker compose --profile storage run --rm minio-init   # re-create bucket
docker compose exec minio mc ls local/w-agent          # if mc present
```

## Browser worker

Headless Chromium (agent image, read-only rootfs, caps dropped,
profile on `browser-data` volume) exposing CDP on the backend network.
`lib/browser.js` attaches via `BROWSER_CDP_URL` (set by compose) or
falls back to launching local Chromium / cloud endpoints. Health:
`curl http://127.0.0.1:9222/json/version` on the VPS. The profile
volume holds logged-in sessions — treat backups of it as secrets.

## Monitoring

Uptime Kuma (loopback 3001; first visit creates the admin). Suggested
monitors — from inside the backend network these names resolve:

- `http://w-agent:3000/healthz` (60s) and public `https://<DOMAIN>/healthz`
- `http://minio:9000/minio/health/live`
- `http://browser-worker:9222/json/version`
- TCP `postgres:5432`, TCP `redis:6379`
- Push monitor for the backup cron (Kuma gives a push URL; append
  `curl -fsS <push-url>` to the cron line) so silent backup failure alerts.

Every service also has a Docker healthcheck (`docker compose ps`
shows `(healthy)`); `restart: unless-stopped` everywhere always-on.

## Backup & restore

```bash
./scripts/backup.sh                      # -> backups/<timestamp>/
BACKUP_DIR=/mnt/backups RETENTION_DAYS=14 ./scripts/backup.sh
./scripts/restore.sh backups/<timestamp> # confirm prompt; --yes to skip
RESTORE_ENV=1 ./scripts/restore.sh backups/<timestamp> --yes
```

Backup contents: `postgres.dump` (pg_dump custom format),
`redis-dump.rdb` (forced BGSAVE) + `redis-data` volume tar,
`wagent-data` / `caddy-data` / `minio-data` / `kuma-data` /
`browser-data` volume tars, `env.snapshot` (chmod 600),
`manifest.txt`, `SHA256SUMS`. Options: `MINIO_QUIESCE=1` (stop MinIO
during its tar for a perfectly consistent snapshot), `BACKUP_BROWSER=0`,
`BACKUP_ENV=0`, `REQUIRE_PG=1`. Retention prunes timestamp dirs older
than `RETENTION_DAYS` (default 14; 0 = keep forever).

Cron (daily 03:17):

```cron
17 3 * * * cd $HOME/w-agent && BACKUP_DIR=$HOME/w-agent-backups RETENTION_DAYS=14 ./scripts/backup.sh >> $HOME/w-agent-backups/backup.log 2>&1
```

Backups contain **all secrets and chat data** — the script chmods
700/600, but you must still copy them off-box (rclone to R2/B2, scp
home) or they die with the VPS. Restore verifies checksums, stops
writers, restores volumes + `pg_restore --clean`, restarts per the
recorded `WAGENT_PROFILE`, and waits for `/healthz`.

## Day-2 ops

```bash
docker compose ps                                   # status + health
docker compose logs -f w-agent                      # tail agent
docker compose --profile full up -d --build         # update (full)
docker compose pull && docker compose up -d         # update sidecars
docker stats                                        # live RAM vs limits
./install.sh --core                                 # shrink full -> core sizing
docker compose --profile full down                  # stop extras+core (volumes kept)
```

Never `docker compose down -v` unless you mean to delete all data.
Log rotation is capped per service (10MB × 3) in compose.
