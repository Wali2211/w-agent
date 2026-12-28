#!/usr/bin/env bash
# W Agent backup: Postgres dump + Redis snapshot + Docker volumes
# (agent data, Caddy certs, MinIO objects, Kuma, browser profile) + .env.
#
#   ./scripts/backup.sh                  # -> ./backups/<timestamp>/
#   BACKUP_DIR=/mnt/backups RETENTION_DAYS=14 ./scripts/backup.sh
#
# Cron (daily 03:17, keep 14 days) — `crontab -e` on the VPS:
#   17 3 * * * cd $HOME/w-agent && BACKUP_DIR=$HOME/w-agent-backups RETENTION_DAYS=14 ./scripts/backup.sh >> $HOME/w-agent-backups/backup.log 2>&1
#
# WARNING: the backup contains .env (all secrets) and chat data. Keep
# BACKUP_DIR private (chmod 700, applied below) and copy it off-box
# (e.g. rclone to R2/B2) — a backup on the same VPS dies with the VPS.
# Restore: ./scripts/restore.sh backups/<timestamp>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$BACKUP_DIR/$STAMP"

log()  { printf '[backup] %s\n' "$*"; }
warn() { printf '[backup] WARN: %s\n' "$*" >&2; }
die()  { printf '[backup] ERROR: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

have docker || die "docker not found"
if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif have docker-compose; then
  COMPOSE=(docker-compose)
else
  die "docker compose not found"
fi
# COMPOSE_CMD override, e.g. COMPOSE_CMD="sudo docker compose"
if [ -n "${COMPOSE_CMD:-}" ]; then read -ra COMPOSE <<< "$COMPOSE_CMD"; fi

running() { [ -n "$("${COMPOSE[@]}" ps -q "$1" 2>/dev/null)" ] && \
  [ "$("${COMPOSE[@]}" ps --status running -q "$1" 2>/dev/null | wc -l)" -gt 0 ]; }

# Resolve a compose volume's real name via its labels (project-agnostic).
volume_name() {
  docker volume ls -q \
    --filter "label=com.docker.compose.volume=$1" \
    --filter "label=com.docker.compose.project=$(basename "$ROOT" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')" \
    2>/dev/null | head -1
  # Fallback handled by caller if the project label guess missed.
}
find_volume() {
  local v
  v="$(volume_name "$1")"
  [ -n "$v" ] || v="$(docker volume ls -q --filter "label=com.docker.compose.volume=$1" 2>/dev/null | head -1)"
  printf '%s' "$v"
}

mkdir -p "$DEST"
chmod 700 "$BACKUP_DIR" "$DEST" 2>/dev/null || true
log "Backing up to $DEST"

# --- Postgres (logical dump; consistent while running) -------------------
if running postgres; then
  log "pg_dump (custom format)…"
  "${COMPOSE[@]}" exec -T postgres pg_dump -U wagent -d wagent -Fc \
    > "$DEST/postgres.dump"
else
  [ "${REQUIRE_PG:-0}" = 1 ] && die "postgres not running (REQUIRE_PG=1)"
  warn "postgres not running — skipping pg_dump (cloud DB? Neon/Turso keeps its own backups)"
fi

# --- Redis (force RDB snapshot, copy it out) ------------------------------
if running redis; then
  log "Redis BGSAVE…"
  before="$("${COMPOSE[@]}" exec -T redis redis-cli LASTSAVE | tr -d '\r')"
  "${COMPOSE[@]}" exec -T redis redis-cli BGSAVE >/dev/null
  for _ in $(seq 1 30); do
    now="$("${COMPOSE[@]}" exec -T redis redis-cli LASTSAVE | tr -d '\r')"
    [ "$now" != "$before" ] && break
    sleep 1
  done
  "${COMPOSE[@]}" cp redis:/data/dump.rdb "$DEST/redis-dump.rdb" \
    || warn "could not copy redis dump.rdb (AOF volume tar below still covers it)"
else
  warn "redis not running — skipping Redis snapshot"
fi

# --- Volumes (tar via throwaway alpine, read-only mount) ------------------
# minio-data tar = object storage backup. For a perfectly consistent
# MinIO snapshot set MINIO_QUIESCE=1 (stops minio during its tar, restarts).
backup_volume() {
  local vol="$1" real
  real="$(find_volume "$vol")"
  if [ -z "$real" ]; then
    warn "volume $vol not found — skipping (profile never started?)"
    return 0
  fi
  log "volume $vol ($real)…"
  docker run --rm \
    -v "$real:/src:ro" \
    -v "$DEST:/dst" \
    alpine:3 tar czf "/dst/$vol.tar.gz" -C /src .
}

backup_volume wagent-data
backup_volume caddy-data
backup_volume redis-data
if [ "${MINIO_QUIESCE:-0}" = 1 ] && running minio; then
  log "MINIO_QUIESCE=1: stopping minio for a consistent tar…"
  "${COMPOSE[@]}" --profile storage stop minio
  backup_volume minio-data
  "${COMPOSE[@]}" --profile storage start minio
else
  backup_volume minio-data
fi
backup_volume kuma-data
# Browser profile holds logged-in sessions: include, but allow opting out.
[ "${BACKUP_BROWSER:-1}" = 1 ] && backup_volume browser-data

# --- .env snapshot (secrets — hence chmod 700/600 everywhere) -------------
if [ "${BACKUP_ENV:-1}" = 1 ] && [ -f .env ]; then
  cp .env "$DEST/env.snapshot"
  chmod 600 "$DEST/env.snapshot"
  log ".env snapshot included (contains secrets — protect this backup)"
fi

# --- Manifest + checksums ---------------------------------------------------
{
  echo "w-agent backup $STAMP"
  echo "host: $(hostname 2>/dev/null || echo unknown)"
  echo "profile: $(grep -E '^WAGENT_PROFILE=' .env 2>/dev/null | tail -1 | cut -d= -f2- || echo unknown)"
  "${COMPOSE[@]}" ps 2>/dev/null || true
} > "$DEST/manifest.txt"
( cd "$DEST" && sha256sum -- * > SHA256SUMS 2>/dev/null || shasum -a 256 -- * > SHA256SUMS )

# --- Retention ---------------------------------------------------------------
case "$BACKUP_DIR" in
  /|/home|"$HOME"|"$ROOT") die "refusing retention cleanup in unsafe BACKUP_DIR=$BACKUP_DIR" ;;
esac
if [ "$RETENTION_DAYS" -gt 0 ]; then
  log "Pruning backups older than ${RETENTION_DAYS} days in $BACKUP_DIR"
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*' \
    -mtime "+$RETENTION_DAYS" -exec rm -rf {} +
fi

log "Done: $DEST ($(du -sh "$DEST" 2>/dev/null | cut -f1))"
log "Copy it off-box (rclone/scp) — same-VPS backups die with the VPS."
