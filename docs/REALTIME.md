# W Agent — Realtime / sockets (unlimited, self-hosted)

**Goal:** unlimited sockets for W Agent on Wali's own VPS (Altare 4GB) —
no hosted pub/sub vendor metering connections or messages.

**Chosen stack (now):** in-process WebSockets via `lib/realtime.js`,
using the `ws` package already in `package.json` (`ws@^8.23.4`, zero new
dependencies), with a built-in zero-dep RFC 6455 fallback if `ws` is ever
absent. Optional Redis pub/sub adapter for multi-instance. Optional
Centrifugo sidecar profile (below) only if/when connection counts outgrow
one Node process — not needed for a personal agent.

**Honest meaning of "unlimited":** no vendor cap, no per-message bill,
no MAU limit. The real limits become yours: RAM per connection, CPU per
message, file descriptors, and VPS bandwidth. Those are generous on 4GB
(see scaling) but they are not infinite, and a single Node process is a
single point of failure — a restart drops sockets, clients reconnect.

---

## 1. Comparison (checked Dec 2026)

### Hosted — all free tiers are hard-capped

| Service | Free tier | First paid | Catch |
|---|---|---|---|
| Pusher Channels | 100 concurrent conns, 200k msgs/day, 10KB max msg | $49/mo (500 conns, 1M/day) | Fixed tiers; outgrow either axis = upgrade |
| Ably | 500 MAU, ~500 conns, 6M msgs/mo, 64KiB max | $29/mo annual (1,000 MAU) | Best hosted option, but MAU-metered; over free = restricted till next month |
| Supabase Realtime | 200 peak conns, 2M msgs/mo, 100 msgs/sec, 256KB | $25/mo Pro (500 conns, 5M) | Great if data already in Supabase; free project pauses after 1 week idle; broadcast counts 1 + 1/recipient |
| Cloudflare Durable Objects + WS Hibernation | 100k requests/day (incoming WS msgs count 20:1, outgoing free), 13k GB-s/day | $5/mo Workers Paid | You write/operate the room code; idle hibernated sockets are ~free; still a metered quota, state per-object in one location |

Verdict: hosted free is fine for a demo, wrong for "unlimited". Ably is
the fallback if Wali ever wants global edge + SLA and accepts metering.

### Self-hosted — unlimited within your box

| Option | What it is | Strengths | Weaknesses / verdict |
|---|---|---|---|
| **`ws` in-process (chosen)** | Raw WebSocket lib for Node, MIT, no deps | Already installed; ~3KB heap/idle conn in Nov-2026 same-machine runs (1,000 idle ≈ +3MB heap); rooms/presence/replay are ~600 lines we own in `lib/realtime.js`; zero extra RAM/container/port — critical on single-port Altare | You own reconnect/rooms/presence (done); one process = one core for fan-out |
| Socket.IO | Protocol + framework on top of ws, MIT, v4.8.4 (Sep 2026) | Rooms, acks, auto-reconnect, polling fallback, Redis adapters out of the box | ~4× idle heap of ws (1,000 idle ≈ +12MB), polling-first handshake, sticky sessions to scale, connection-state-recovery doesn't work with the plain Redis pub/sub adapter. We already built the bits we need on raw ws; adding it buys little |
| **Centrifugo (optional sidecar)** | Go realtime server, Apache-2.0, actively released (v6.x through 2026) | Purpose-built fan-out, WS/SSE/HTTP-stream/gRPC/WebTransport, channel history + recovery, presence, Redis/NATS/Postgres broker for multi-node; Go efficiency (far more conns per GB than Node) | Another container + config + JWT/token plumbing + its own client SDK/protocol; PRO features (analytics, push, SSO) are paid. **Best scale-out path when needed** |
| Soketi | Node Pusher-protocol clone, AGPL-3.0 | Drop-in for Pusher SDKs, Redis adapter | **Not recommended for new work:** last release 1.6.1, 25 Mar 2024; stalled (no merged PRs since Oct 2023 per 2026 surveys). Only if Pusher-protocol compatibility becomes a requirement |
| Supabase Realtime (self-hosted) | Elixir/Phoenix, part of self-hosted Supabase | Broadcast + presence + Postgres-changes in one | Means running the whole Supabase stack (Postgres, Auth, Kong…) — far too heavy next to the agent on 4GB for sockets alone |
| MQTT — Mosquitto | Tiny C broker, EPL/EDL, v2.1.2 (Feb 2026) | Featherweight, MQTT 5 + WS transport, QoS, retained msgs; ~100k+ conns/node claimed, single-threaded, no clustering | MQTT semantics (topics/QoS) are overkill/mismatch for chat/task events; browser needs MQTT-over-WS client lib. Right tool if IoT devices arrive |
| MQTT — EMQX | Erlang broker, v6.x 2026 | Millions of conns/node, clustering, rule engine, MQTT over QUIC | Heavy; since 5.9 (May 2025) BSL 1.1 — production single-node free, **clusters need a commercial licence**. Overkill here |

Sources (Dec 2026): vendor pricing/limits pages via
[devage.dev comparison](https://www.devage.dev/guides/what-is-pusher-pusher-vs-ably-vs-supabase-realtime),
[Ably vs Pusher pricing](https://ably.com/compare/ably-vs-pusher/pricing),
[gregale.dev, checked 25 Dec 2026](https://gregale.dev/articles/pusher-ably-alternatives-websockets-scale-to-zero),
[shipgarden Soketi vs Centrifugo](https://www.shipgarden.com/gallery/soketi-vs-centrifugo-vs-pusher-vs-ably-realtime-websockets-nextjs-2026),
[ossalt Pusher alternatives 2026](https://ossalt.com/guides/best-open-source-alternatives-to-pusher-2026),
[techloghub Socket.IO vs ws, Nov 2026 runs](https://techloghub.com/compare/socket-io-vs-ws),
[EMQX vs Mosquitto](https://www.emqx.com/en/blog/emqx-vs-mosquitto-2023-mqtt-broker-comparison).
Prices/limits move — recheck before paying anyone.

## 2. What shipped: `lib/realtime.js`

- `attach(httpServer)` on `/ws` (configurable); coexists with other
  upgrade handlers. `ws` transport when available, raw RFC 6455 fallback
  (`REALTIME_RAW=1` / `forceRaw:true`) with identical API.
- Channels/rooms: `chat:<id>`, `task:<id>`, `subagent:<id>`,
  `user:<id>` (auto-joined on connect → multi-device sync), custom names.
- Presence: per-channel, user-level and device-aware (phone + laptop =
  one entry, `devices:2`), join/leave/update events, presence meta
  (typing/status) via `{type:'presence', meta}`.
- Event bus for core: `publish / broadcast / toUser / chatEvent /
  taskEvent / subagentEvent` (task/subagent events can mirror to the
  owner's user channel so every device sees progress).
- Auth: `verifyToken(token, req)` callback — token from `?token=`,
  `Authorization: Bearer`, or cookie. Per-channel `authorizeChannel`
  callback; default policy makes `user:<id>` private to that user
  (core should also gate `chat:`/`task:` ownership).
- Reliability: heartbeat ping/pong + dead-socket termination; bundled
  browser client (`CLIENT_SNIPPET`) reconnects with backoff + jitter,
  resubscribes, and replays missed messages from a per-channel ring
  buffer (`historySize`, default 100) using `since` sequence numbers.
- Backpressure & abuse: volatile events dropped for slow consumers,
  hard buffered-bytes cap closes them (1013) instead of OOM; per-client
  inbound rate limit (default 100/s); max payload 256KB; optional
  `maxConnections` (default 0 = unlimited).
- Redis adapter hook: `REALTIME_REDIS_URL=redis://redis:6379/0`
  (or `REALTIME_REDIS=1` to reuse `REDIS_URL`) enables a zero-dep RESP
  pub/sub bridge so multiple w-agent instances share channels. Local
  delivery never depends on Redis; it reconnects with backoff.
  At-most-once delivery, like every option above — the DB stays the
  system of record, sockets are delivery + recent catch-up.

### Core integration (for server.js owner — not wired yet)

```js
const { createRealtime, CLIENT_SNIPPET } = require('./lib/realtime');
const rt = createRealtime({
  // server.js verify() returns the signed payload; owner role only:
  verifyToken: (t) => { const s = verify(t);
    return s && s.role === 'owner' ? { id: 'owner', sid: s.sid } : null; },
  // authorizeChannel: async (client, channel) => /* chat/task ownership */,
});
rt.attach(server);                       // after http.createServer(...)
rt.taskEvent(taskId, 'progress', { pct: 40 }, { userId: 'owner' });
rt.subagentEvent(subId, 'done', { summary }, { taskId, userId: 'owner' });
rt.chatEvent(chatId, 'token', { text }); // stream to whoever watches chat
rt.toUser('owner', 'sync', { theme });   // all devices at once
rt.stats();                              // for /healthz or admin UI
// serve CLIENT_SNIPPET at /realtime-client.js, then in the page:
//   const rt = new WRealtime({ token, deviceId });
//   rt.subscribe('chat:' + chatId); rt.on('token', d => append(d.text));
```

Env: `REALTIME_RAW=1`, `REALTIME_REDIS_URL`, `REALTIME_REDIS=1`,
`REALTIME_REDIS_CHANNEL` (default `wagent:realtime`).

## 3. Scaling on Altare 4GB — honest numbers

Current compose budget: w-agent 1536M (heap cap 1024M), Caddy 128M,
Postgres 384M, Redis 192M → 2240M always-on, ~1856M headroom.

Per idle connection, budget **10–30KB** all-in (JS heap ~3KB measured
for bare ws; plus our client/channel/presence objects, TLS state in
Caddy, kernel socket buffers). Local sanity check on this dev box:
~1,900 idle conns added ~70MB RSS with client+server in one process
(≈36KB/conn counting both ends — server-only is less), and 100
broadcasts to those ~1,900 clients (189k deliveries) completed in ~4s
sharing one CPU with the clients. Treat as order-of-magnitude, not a
benchmark of the VPS.

| Concurrent sockets | Extra RAM (est.) | Reality check |
|---|---|---|
| 10–100 (Wali + devices + a few users) | <5MB | Trivial. This is the actual workload |
| 1,000 | 10–30MB | Fine inside the 1536M agent limit |
| 10,000 | 100–300MB | Fine RAM-wise; watch event-loop CPU if chatty |
| 25,000–50,000 | 0.5–1.5GB | Squeezes the agent; raise `AGENT_MEM` using headroom, raise `ulimit -n`, expect CPU/bandwidth to bind first |
| >50,000 chatty | — | Move fan-out to the Centrifugo sidecar (Go) or shard w-agent instances behind Redis adapter |

Bandwidth binds before RAM for active rooms: fan-out bytes =
publishers × msg size × subscribers. E.g. 1,000 subscribers receiving
1KB/s each = 8 Mbps sustained; a 100-person room at 10 msgs/s × 500B
to everyone = 4 Mbps. Check Altare's actual bandwidth allowance —
that's the true "unlimited" ceiling.

Tuning checklist when counts grow: `ulimit -n 65535` (container +
host), `net.core.somaxconn`, keep `perMessageDeflate` off unless
payloads are large JSON (CPU trade), heartbeat 30s default (shorter =
more wakeups/battery), token streaming as `volatile:true` where a
dropped chunk is acceptable, and put Caddy in front for TLS (it proxies
WebSocket upgrades natively; single-port Altare: `/ws` rides the same
port as HTTP — no extra port needed, which is a key reason in-process
ws beats a sidecar today).

## 4. Compose sidecar options (for the stack worker — do not add yet)

Only if sockets outgrow one Node process. Both fit the existing
profile pattern; neither is in `docker-compose.yml` today. On 4GB, add
**one** at a time and watch the RAM table in the compose header.

Centrifugo (preferred scale-out; ~256M limit is plenty to start):

```yaml
  centrifugo:
    image: centrifugo/centrifugo:v6   # pin exact patch after checking docs
    profiles: ["realtime"]
    restart: unless-stopped
    command: centrifugo --config /centrifugo/config.json
    volumes:
      - ./centrifugo.json:/centrifugo/config.json:ro
    environment:
      # v6 config: client token HMAC secret + API key + redis broker;
      # generate secrets into .env, never commit. Verify key names
      # against the pinned version's docs before first run.
      CENTRIFUGO_CLIENT_TOKEN_HMAC_SECRET_KEY: "${CENTRIFUGO_SECRET:-}"
      CENTRIFUGO_HTTP_API_KEY: "${CENTRIFUGO_API_KEY:-}"
    networks: [edge, backend]  # edge: Caddy /connection/* ; backend: redis + publish API
    deploy:
      resources:
        limits: { memory: "${CENTRIFUGO_MEM:-256M}", cpus: "0.50" }
    logging: *default-logging
```

Caddy would route `/connection/*` (WS/SSE) to `centrifugo:8000`;
w-agent publishes via its HTTP API and mints client JWTs with the same
HMAC secret. Client code switches to Centrifugo's JS SDK — channel
names (`chat:`, `task:`…) carry over unchanged.

Soketi (only for Pusher-protocol compatibility; stalled upstream, AGPL):

```yaml
  soketi:
    image: quay.io/soketi/soketi:latest
    profiles: ["realtime-pusher"]
    restart: unless-stopped
    environment:
      SOKETI_DEFAULT_APP_ID: "${SOKETI_APP_ID:-wagent}"
      SOKETI_DEFAULT_APP_KEY: "${SOKETI_APP_KEY:-}"
      SOKETI_DEFAULT_APP_SECRET: "${SOKETI_APP_SECRET:-}"
      SOKETI_ADAPTER_DRIVER: redis
      SOKETI_ADAPTER_REDIS_HOST: redis
    networks: [edge, backend]
    deploy:
      resources:
        limits: { memory: "${SOKETI_MEM:-256M}", cpus: "0.50" }
    logging: *default-logging
```

## 5. Verification

`node --check lib/realtime.js` clean.
`node --test realtime-tests/realtime.test.js` — 8/8 pass: auth reject,
welcome/auto-join, channel publish + isolation, device-aware presence,
client publish, multi-device `toUser`, task/subagent bus mirroring,
private `user:` channel, ping/pong, stats, history replay via `since`,
heartbeat termination, backpressure drop/close, Redis cross-instance
delivery (fake RESP broker), client-snippet validity — each core flow
run on **both** the `ws` transport and the raw RFC 6455 fallback.

## 6. Limits / not done

- Not wired into `server.js`/`public/` (core worker owns those) —
  snippet in §2 is the whole integration.
- Delivery is at-most-once + ring-buffer replay (100 msgs/channel);
  durable history belongs in Postgres, fetched over HTTP on reconnect
  gaps larger than the ring.
- Presence/history are per-instance unless the Redis adapter is on;
  with Redis, presence still reflects local sockets only (publish
  fan-out is shared). Fine for 1 instance; revisit if sharding.
- No binary protocol / compression by default; JSON text frames only
  (binary frames are accepted and surfaced, not interpreted).
- Auth default allows any authenticated user into any `chat:`/`task:`
  channel — core must pass `authorizeChannel` once chats are multi-user.
