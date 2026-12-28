#!/usr/bin/env bash
# W Agent restore — DESTRUCTIVE: overwrites current DB/volumes with a
# backup made by scripts/backup.sh. Take a fresh backup first if the
# current state might matter.
#
#   ./scripts/restore.sh backups/20261229-031700          # asks to confirm
#   ./scripts/restore.sh backups/20261229-031700 --yes    # no prompt (cron/CI)
#   RESTORE_ENV=1 ./scripts/restore.sh <dir> --yes        # also restore .env
#                                                         # (current .env kept
#                                                         #  as .env.pre-restore)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
SRC="${1:-}"
YES=0
[ "${2:-}" = "--yes" ] && YES=1
[ -n "$SRC" ] || { echo "Usage: $0 <backup-dir> [--yes]" >&2; exit 2; }
[ -d "$SRC" ] || { echo "Not a directory: $SRC" >&2; exit 2; }
SRC="$(cd "$SRC" && pwd)"

log()  { printf '[restore] %s\n' "$*"; }
warn() { printf '[restore] WARN: %s\n' "$*" >&2; }
die()  { printf '[restore] ERROR: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

have docker || die "docker not found"
if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif have docker-compose; then
  COMPOSE=(docker-compose)
else
  die "docker compose not found"
fi
if [ -n "${COMPOSE_CMD:-}" ]; then read -ra COMPOSE <<< "$COMPOSE_CMD"; fi

# --- Verify checksums before touching anything -----------------------------
if [ -f "$SRC/SHA256SUMS" ]; then
  log "Verifying checksums…"
  ( cd "$SRC" && { sha256sum -c SHA256SUMS >/dev/null 2>&1 || shasum -a 256 -c SHA256SUMS >/dev/null; } ) \
    || die "checksum verification failed — backup is corrupt, aborting"
  log "Checksums OK"
else
  warn "no SHA256SUMS in backup — continuing unverified"
fi
[ -f "$SRC/manifest.txt" ] && { log "Manifest:"; sed 's/^/  /' "$SRC/manifest.txt" | head -5; }

if [ "$YES" != 1 ]; then
  [ -t 0 ] || die "non-interactive shell: pass --yes to confirm destructive restore"
  printf 'Restore %s over the CURRENT stack? Type yes: ' "$SRC"
  read -r answer
  [ "$answer" = yes ] || die "aborted"
fi

find_volume() {
  docker volume ls -q --filter "label=com.docker.compose.volume=$1" 2>/dev/null | head -1
}
restore_volume() {
  local vol="$1" tar="$SRC/$1.tar.gz" real
  [ -f "$tar" ] || { warn "no $vol.tar.gz in backup — skipping"; return 0; }
  real="$(find_volume "$vol")"
  if [ -z "$real" ]; then
    # Create via compose naming so the stack picks it up on next up.
    warn "volume $vol does not exist yet — creating it via compose"
    "${COMPOSE[@]}" --profile full up --no-start >/dev/null 2>&1 || true
    real="$(find_volume "$vol")"
    [ -n "$real" ] || die "could not create volume $vol"
  fi
  log "restoring volume $vol ($real)…"
  docker run --rm \
    -v "$real:/dst" \
    -v "$SRC:/backup:ro" \
    alpine:3 sh -c "rm -rf /dst/* /dst/.[!.]* 2>/dev/null; tar xzf /backup/$vol.tar.gz -C /dst"
}

# --- Stop writers (DBs stay up for pg_restore; redis restarted after) -----
log "Stopping w-agent/caddy/minio/browser/kuma…"
"${COMPOSE[@]}" --profile full stop w-agent caddy minio browser-worker uptime-kuma 2>/dev/null || true

# --- .env (opt-in) ------------------------------------------------------------
if [ "${RESTORE_ENV:-0}" = 1 ] && [ -f "$SRC/env.snapshot" ]; then
  [ -f .env ] && cp .env .env.pre-restore && chmod 600 .env.pre-restore
  cp "$SRC/env.snapshot" .env && chmod 600 .env
  log ".env restored (previous kept as .env.pre-restore)"
fi

# --- Volumes -------------------------------------------------------------------
restore_volume wagent-data
restore_volume caddy-data
restore_volume minio-data
restore_volume kuma-data
restore_volume browser-data
restore_volume redis-data

# --- Postgres ------------------------------------------------------------------
if [ -f "$SRC/postgres.dump" ]; then
  log "Starting postgres for pg_restore…"
  "${COMPOSE[@]}" up -d postgres
  for _ in $(seq 1 30); do
    "${COMPOSE[@]}" exec -T postgres pg_isready -U wagent -d wagent >/dev/null 2>&1 && break
    sleep 2
  done
  log "pg_restore (--clean --if-exists)…"
  "${COMPOSE[@]}" exec -T postgres \
    pg_restore -U wagent -d wagent --clean --if-exists --no-owner \
    < "$SRC/postgres.dump" || warn "pg_restore reported errors (often benign with --clean on a fresh DB) — check output above"
else
  warn "no postgres.dump in backup — skipping Postgres restore"
fi

# --- Redis ---------------------------------------------------------------------
# redis-data volume tar already restored AOF/RDB; a standalone dump.rdb
# only matters if the volume tar was missing.
if [ ! -f "$SRC/redis-data.tar.gz" ] && [ -f "$SRC/redis-dump.rdb" ]; then
  log "Restoring standalone redis dump.rdb…"
  "${COMPOSE[@]}" up -d redis
  "${COMPOSE[@]}" cp "$SRC/redis-dump.rdb" redis:/data/dump.rdb
  "${COMPOSE[@]}" restart redis
fi

# --- Back up, per recorded profile ---------------------------------------------
PROFILE="$(grep -E '^WAGENT_PROFILE=' .env 2>/dev/null | tail -1 | cut -d= -f2- || true)"
log "Starting stack (profile: ${PROFILE:-core})…"
if [ "$PROFILE" = full ]; then
  "${COMPOSE[@]}" --profile full up -d
else
  "${COMPOSE[@]}" up -d
fi
log "Waiting for /healthz…"
for i in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:${AGENT_PORT:-3000}/healthz" >/dev/null 2>&1; then
    log "Healthy after ${i} tries. Restore complete."
    "${COMPOSE[@]}" ps
    exit 0
  fi
  sleep 3
done
"${COMPOSE[@]}" ps
die "stack started but /healthz did not answer — check: ${COMPOSE[*]} logs --tail=50 w-agent"
