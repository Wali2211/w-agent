#!/usr/bin/env bash
# W Agent — one-command install on Wali's own free VPS
# (Altare 4GiB first, 8GB host second). Idempotent: safe to re-run;
# existing .env secrets are never overwritten. No secrets live in the repo —
# SESSION_SECRET / POSTGRES_PASSWORD / MINIO_ROOT_PASSWORD are generated
# locally on the VPS. Full stack reference: docs/CLOUD_STACK.md
#
#   ./install.sh            # auto profile by host RAM (>=6GiB full, else core)
#   ./install.sh --core     # 4GB: w-agent + caddy + postgres + redis
#   ./install.sh --full     # 8GB: core + minio + browser-worker + uptime-kuma
#   curl -fsSL https://raw.githubusercontent.com/Wali2211/w-agent/main/install.sh | bash -s -- --core
# Non-interactive: DOMAIN=w-agent.duckdns.org AGENT_PASSWORD=... ./install.sh --core
# --full on <6GiB RAM is refused unless FORCE_FULL=1 (limits would OOM).
set -euo pipefail

PROFILE=""            # core|full; empty = auto by RAM
PROFILE_EXPLICIT=0
for arg in "$@"; do
  case "$arg" in
    --core) PROFILE=core; PROFILE_EXPLICIT=1 ;;
    --full) PROFILE=full; PROFILE_EXPLICIT=1 ;;
    -h|--help)
      sed -n '2,16p' "$0" 2>/dev/null || true
      echo "Usage: $0 [--core|--full]"; exit 0 ;;
    *) echo "Unknown argument: $arg (use --core, --full or --help)" >&2; exit 2 ;;
  esac
done

REPO_URL="${REPO_URL:-https://github.com/Wali2211/w-agent.git}"
INSTALL_DIR="${INSTALL_DIR:-$HOME/w-agent}"
DOMAIN="${DOMAIN:-}"
ACME_EMAIL="${ACME_EMAIL:-}"

log()  { printf '\033[1;36m[w-agent]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[w-agent]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[w-agent]\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
SUDO=""; [ "$(id -u)" -ne 0 ] && have sudo && SUDO="sudo"

# ---------- 1. Docker ----------
if ! have docker; then
  log "Docker not found — installing via get.docker.com (needs root/sudo)…"
  have curl || die "curl is required. Install curl/git first, then re-run."
  curl -fsSL https://get.docker.com | $SUDO sh
fi
$SUDO docker info >/dev/null 2>&1 || die "Docker daemon not reachable. Start it (sudo systemctl start docker) or add your user to the docker group, then re-run."
if $SUDO docker compose version >/dev/null 2>&1; then
  COMPOSE="$SUDO docker compose"
elif have docker-compose; then
  COMPOSE="$SUDO docker-compose"
else
  die "Docker Compose plugin missing. Install docker-compose-plugin, then re-run."
fi
log "Docker OK ($($SUDO docker --version))"

# ---------- 2. Source ----------
if [ -f "./docker-compose.yml" ] && [ -f "./server.js" ]; then
  INSTALL_DIR="$(pwd)"; log "Using current directory: $INSTALL_DIR"
elif [ -d "$INSTALL_DIR/.git" ]; then
  log "Updating existing clone in $INSTALL_DIR"
  git -C "$INSTALL_DIR" pull --ff-only || warn "git pull failed (local changes?) — continuing with existing code."
else
  have git || die "git is required to clone $REPO_URL"
  log "Cloning $REPO_URL -> $INSTALL_DIR"
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi
cd "$INSTALL_DIR"

# ---------- 3. Profile (auto by RAM) ----------
RAM_MB="$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 4096)"
[ -n "$RAM_MB" ] || RAM_MB=4096
if [ -z "$PROFILE" ]; then
  if [ "$RAM_MB" -ge 6144 ]; then PROFILE=full; else PROFILE=core; fi
  log "Host RAM ${RAM_MB}MB -> auto profile: $PROFILE"
else
  log "Host RAM ${RAM_MB}MB -> requested profile: $PROFILE"
fi
if [ "$PROFILE" = full ] && [ "$RAM_MB" -lt 6144 ] && [ "${FORCE_FULL:-0}" != 1 ]; then
  die "--full needs >=6GiB RAM (full limits total 5312M + OS); this host has ${RAM_MB}MB. Use --core (add one extra profile later), or FORCE_FULL=1 to override."
fi
if [ "$RAM_MB" -le 4608 ] && ! awk '/SwapTotal/{exit !($2>0)}' /proc/meminfo 2>/dev/null; then
  warn "No swap on a ~4GB host: a Chromium spike can OOM-kill the agent. If you have root, add swap (see docs/CLOUD_STACK.md). Continuing."
fi

# ---------- 4. .env (generate locally, never overwrite secrets) ----------
gen() { if have openssl; then openssl rand -hex 32; else head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; fi; }
[ -f .env ] || { [ -f .env.example ] && cp .env.example .env || : > .env; log "Created .env"; }
chmod 600 .env

# set_key KEY VALUE — only fills when missing/empty, so re-runs keep secrets.
set_key() {
  local k="$1" v="$2" cur=""
  cur="$(grep -E "^${k}=" .env | tail -1 | cut -d= -f2- || true)"
  [ -n "$cur" ] && return 0
  set_key_force "$k" "$v"
}
# set_key_force — sizing/profile keys only, never secrets.
set_key_force() {
  local k="$1" v="$2"
  if grep -qE "^${k}=" .env; then
    # portable in-place edit (BSD/GNU sed differ on -i)
    awk -v k="$k" -v v="$v" 'BEGIN{FS=OFS="="} $1==k{$0=k"="v} {print}' .env > .env.tmp && mv .env.tmp .env
  else
    printf '%s=%s\n' "$k" "$v" >> .env
  fi
  chmod 600 .env
}
# Sizing is forced only when the profile was explicit or changed, so a
# plain re-run never clobbers hand-tuned limits.
PREV_PROFILE="$(grep -E '^WAGENT_PROFILE=' .env | tail -1 | cut -d= -f2- || true)"
size_key() {
  if [ "$PROFILE_EXPLICIT" = 1 ] || [ "$PREV_PROFILE" != "$PROFILE" ]; then
    set_key_force "$1" "$2"
  else
    set_key "$1" "$2"
  fi
}

set_key SESSION_SECRET "$(gen)"
set_key POSTGRES_PASSWORD "$(gen)"
set_key MINIO_ROOT_USER "wagent"
set_key MINIO_ROOT_PASSWORD "$(gen)"
set_key S3_BUCKET "w-agent"
set_key_force WAGENT_PROFILE "$PROFILE"

# Resource limits per profile (exact table: docs/CLOUD_STACK.md).
#   4GB core total 2240M | 8GB core 4416M | 8GB full 5312M (+128M init)
if [ "$PROFILE" = full ]; then
  size_key AGENT_MEM 2048M;  size_key AGENT_CPUS 2.00
  size_key NODE_OPTIONS "--max-old-space-size=1536"
  size_key PG_MEM 512M;      size_key REDIS_MEM 256M
  size_key REDIS_MAXMEMORY 192mb; size_key CADDY_MEM 192M
  size_key MINIO_MEM 512M;   size_key BROWSER_MEM 1536M
  size_key BROWSER_SHM 512m; size_key BROWSER_CPUS 1.50
  size_key KUMA_MEM 256M;    size_key WORKER_MEM 1024M
elif [ "$RAM_MB" -ge 6144 ]; then
  # 8GB host, core only: give the agent the room instead of extras.
  size_key AGENT_MEM 3072M;  size_key AGENT_CPUS 2.00
  size_key NODE_OPTIONS "--max-old-space-size=2048"
  size_key PG_MEM 768M;      size_key REDIS_MEM 384M
  size_key REDIS_MAXMEMORY 256mb; size_key CADDY_MEM 192M
  size_key MINIO_MEM 512M;   size_key BROWSER_MEM 1536M
  size_key BROWSER_SHM 512m; size_key BROWSER_CPUS 1.50
  size_key KUMA_MEM 256M;    size_key WORKER_MEM 1024M
else
  # 4GB core (Altare). Extra-profile limits are sized so ONE extra fits:
  # +browser 1024M, +minio 512M or +kuma 256M — never all three at once.
  size_key AGENT_MEM 1536M;  size_key AGENT_CPUS 1.25
  size_key NODE_OPTIONS "--max-old-space-size=1024"
  size_key PG_MEM 384M;      size_key REDIS_MEM 192M
  size_key REDIS_MAXMEMORY 128mb; size_key CADDY_MEM 128M
  size_key MINIO_MEM 512M;   size_key BROWSER_MEM 1024M
  size_key BROWSER_SHM 256m; size_key BROWSER_CPUS 1.00
  size_key KUMA_MEM 256M;    size_key WORKER_MEM 512M
fi

# ---------- 5. Prompts (skipped when env vars set or no TTY) ----------
ask() { # ask VAR "prompt" [silent]
  local var="$1" prompt="$2" silent="${3:-}" val=""
  [ -n "${!var:-}" ] && return 0
  [ -t 0 ] || return 0
  if [ "$silent" = silent ]; then read -rsp "$prompt" val; echo; else read -rp "$prompt" val; fi
  printf -v "$var" '%s' "$val"
}
ask DOMAIN "Free domain for HTTPS (e.g. w-agent.duckdns.org, blank = plain HTTP on :80): "
ask ACME_EMAIL "Email for Let's Encrypt notices (blank = none): "
ask AGENT_PASSWORD "Agent login password (blank = generate one): " silent
if [ -z "${AGENT_PASSWORD:-}" ] && ! grep -qE '^AGENT_PASSWORD=.+' .env; then
  AGENT_PASSWORD="$(gen | cut -c1-20)"
  warn "Generated AGENT_PASSWORD (shown once, save it): $AGENT_PASSWORD"
fi
[ -n "${DOMAIN:-}" ] && set_key DOMAIN "$DOMAIN"
[ -n "${ACME_EMAIL:-}" ] && set_key ACME_EMAIL "$ACME_EMAIL"
[ -n "${AGENT_PASSWORD:-}" ] && set_key AGENT_PASSWORD "$AGENT_PASSWORD"
# API keys / cloud fallbacks: paste into .env later (.env.example), or
# export them before running install.sh and they are picked up here.
for k in INFERWAY_API_KEY UNCENSOREDLABS_API_KEY NEON_DATABASE_URL \
         DATABASE_URL TURSO_DATABASE_URL TURSO_AUTH_TOKEN \
         UPSTASH_REDIS_REST_URL UPSTASH_REDIS_REST_TOKEN SUPABASE_URL \
         SUPABASE_KEY MONGODB_DATA_API_URL MONGODB_DATA_API_KEY \
         S3_ENDPOINT S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY \
         BROWSER_WS_ENDPOINT PUBLIC_URL; do
  [ -n "${!k:-}" ] && set_key "$k" "${!k}"
done
DOMAIN="$(grep -E '^DOMAIN=' .env | tail -1 | cut -d= -f2- || true)"

# Optional DuckDNS pointer update (token stays in env, never printed).
if [ -n "${DUCKDNS_TOKEN:-}" ] && [ -n "${DUCKDNS_SUBDOMAIN:-}" ]; then
  log "Updating DuckDNS ${DUCKDNS_SUBDOMAIN}.duckdns.org to this host's IP…"
  curl -fsS "https://www.duckdns.org/update?domains=${DUCKDNS_SUBDOMAIN}&token=${DUCKDNS_TOKEN}&ip=" >/dev/null \
    && log "DuckDNS updated." || warn "DuckDNS update failed — check token/subdomain."
fi

# ---------- 6. Firewall (only if ufw already active) ----------
# Only 80/443 are public. Agent/MinIO/Kuma/CDP stay loopback, DBs unpublished.
if have ufw && $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then
  log "Opening 80/443 in ufw (SSH untouched)…"
  $SUDO ufw allow 80/tcp >/dev/null; $SUDO ufw allow 443/tcp >/dev/null
fi

# ---------- 7. Up + health ----------
log "Building and starting '$PROFILE' stack (first build pulls Chromium — a few minutes)…"
if [ "$PROFILE" = full ]; then
  $COMPOSE --profile full up -d --build
else
  $COMPOSE up -d --build
fi
log "Waiting for /healthz…"
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${AGENT_PORT:-3000}/healthz" >/dev/null 2>&1; then
    log "Healthy after ${i} tries."
    break
  fi
  [ "$i" = 60 ] && { $COMPOSE ps; $COMPOSE logs --tail=50 w-agent; die "w-agent did not become healthy. Logs above."; }
  sleep 3
done
if [ "$PROFILE" = full ]; then
  # Extras are warn-only: agent health above is the install gate.
  for check in "MinIO http://127.0.0.1:${MINIO_PORT:-9000}/minio/health/live" \
               "browser-worker http://127.0.0.1:${BROWSER_CDP_PORT:-9222}/json/version" \
               "uptime-kuma http://127.0.0.1:${KUMA_PORT:-3001}/"; do
    name="${check%% *}"; url="${check#* }"
    ok=0
    for i in $(seq 1 20); do
      curl -fsS --max-time 3 "$url" >/dev/null 2>&1 && { ok=1; break; }
      sleep 3
    done
    [ "$ok" = 1 ] && log "$name healthy ($url)" \
      || warn "$name not answering yet ($url) — check: $COMPOSE --profile full ps / logs"
  done
fi
$COMPOSE ps

IP="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo '<server-ip>')"
echo
log "W Agent is up (profile: $PROFILE)."
if [ -n "${DOMAIN:-}" ] && [ "$DOMAIN" != ":80" ]; then
  log "URL: https://${DOMAIN}   (Caddy fetches the Let's Encrypt cert automatically; DNS A record must point to ${IP})"
else
  log "URL: http://${IP}/   (no domain set — add DOMAIN=... to .env and re-run for HTTPS)"
fi
log "Local check: curl http://127.0.0.1:3000/healthz"
if [ "$PROFILE" = full ]; then
  log "MinIO console + Kuma are loopback-only: ssh -L 9001:127.0.0.1:9001 -L 3001:127.0.0.1:3001 <vps>"
  log "Then MinIO http://127.0.0.1:9001 (user/pass in .env) · Kuma http://127.0.0.1:3001 (create admin)"
else
  log "Add ONE extra on 4GB if needed: docker compose --profile browser|storage|monitoring up -d"
fi
log "Per-chat worker: docker compose --profile worker run --rm -e CHAT_ID=abc -v chat-abc:/data chat-worker"
log "Backup: ./scripts/backup.sh   (cron example in docs/CLOUD_STACK.md)"
log "Add API keys in $INSTALL_DIR/.env then: docker compose up -d"
