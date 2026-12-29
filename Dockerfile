# W Agent — production image (agent + chat-worker + browser-worker share it).
#
# Full (default, VPS / Altare 4GB / 8GB full): Node 20 + Chromium + fonts.
#   docker build -t w-agent .
# Slim (Render Free / Railway Free 512MB — no Chromium, browser-lite only):
#   docker build --build-arg WITH_CHROMIUM=false -t w-agent:slim .
# Render note: render.yaml currently uses runtime: node (no Docker). If you
# switch Render to Docker runtime, set build arg WITH_CHROMIUM=false or the
# image (~700MB+ with Chromium) will be slow to build/pull and Chromium
# itself will OOM in 512MB. Same for Railway Free (0.5GB/service cap).
# The browser-worker compose service needs the full image (Chromium binary).
# --- builder: native deps only here (node-pty for the v5.1 terminal) ---
# npm ci keeps --omit=optional so @huggingface/transformers (~1GB) stays
# out; node-pty is then installed EXPLICITLY in isolation (a plain
# `npm install node-pty` in-project would also pull transformers) and
# copied in. Slim builds (WITH_CHROMIUM=false) skip node-pty: terminal
# pipe fallback there. Compilers never reach the runtime image.
FROM node:20-slim AS build
ARG WITH_CHROMIUM=true
RUN if [ "$WITH_CHROMIUM" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends \
        python3 make g++ ca-certificates \
      && rm -rf /var/lib/apt/lists/*; \
    fi
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --no-audit --no-fund \
 && if [ "$WITH_CHROMIUM" = "true" ]; then \
      npm install --prefix /tmp/pty --no-audit --no-fund node-pty@^1.1.0 \
      && cp -r /tmp/pty/node_modules/node-pty /build/node_modules/ \
      && { chmod +x /build/node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true; }; \
    fi \
 && npm cache clean --force

FROM node:20-slim

ARG WITH_CHROMIUM=true
LABEL org.opencontainers.image.title="w-agent" \
      org.opencontainers.image.description="W Agent by Muhammed Wali — agent, chat-worker and Chromium browser-worker image"
ENV NODE_ENV=production \
    PORT=3000 \
    WORKSPACE_DIR=/data \
    HOME=/home/wagent \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PUPPETEER_SKIP_DOWNLOAD=true \
    CHROMIUM_PATH=/usr/bin/chromium \
    CHROME_BIN=/usr/bin/chromium

# System layer (cached unless WITH_CHROMIUM changes).
# tini = PID 1 signal handling; curl = healthcheck; git/python3 = agent tools;
# rclone (full builds) = v5.3 storage federation union/probes (docs/STORAGE_FEDERATION.md).
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl tini git python3 jq unzip procps \
    && if [ "$WITH_CHROMIUM" = "true" ]; then \
         apt-get install -y --no-install-recommends \
           chromium ffmpeg rclone fonts-liberation fonts-noto-core fonts-noto-color-emoji \
           fonts-freefont-ttf libnss3 libatk-bridge2.0-0 libgtk-3-0 \
           libasound2 libxkbcommon0 libgbm1; \
       fi \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies from builder (incl. explicit node-pty on full builds;
# transformers omitted via --omit=optional in the builder stage).
COPY package.json package-lock.json ./
COPY --from=build /build/node_modules ./node_modules

# App layer. lib/ holds lib/browser.js (CDP/local Chromium) used by the
# agent and available to workers; scripts/ is host-side (backup/restore)
# and deliberately not copied in.
COPY server.js catalog.json ./
COPY lib ./lib
COPY public ./public
COPY docs ./docs

# Non-root runtime user; /data is the persistent per-chat workspace volume
# (browser-worker reuses it for the Chromium profile).
RUN groupadd -g 10001 wagent \
 && useradd -u 10001 -g wagent -d /home/wagent -m -s /usr/sbin/nologin wagent \
 && mkdir -p /data \
 && chown -R wagent:wagent /app /data /home/wagent
USER wagent
VOLUME ["/data"]
EXPOSE 3000
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/healthz" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
