# W Agent — free VPS + free domain (no card, no top-up)

Decision (Wali, 2026-12-29): **own free VPS only — Altare 4GiB first,
ClawCloud up to 8GB second. NOT Railway.** Full always-on Docker stack:
Chromium, per-chat containers, scheduler (node-cron inside w-agent),
Postgres, Redis, Caddy auto-HTTPS. Railway/Render = fallback note only.

Sources: `docs/FREE_VPS.md` (Dec 2026 hunt), parent deep-research ranking
2026-12-28 (Altare > ClawCloud > Railway > Cloudflare edge; DB
Neon/Turso/Upstash; domain EU.org/is-a.dev/DuckDNS). Note: the research
`report.md` on disk was an empty skeleton — figures below are from
FREE_VPS.md + parent ranking + live checks 2026-12-29; re-verify at signup.

## Ranked free VPS / hosting

| # | Host | RAM/CPU | Sleep | Card | Phone | Nigeria | Expiry/limit | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | **Altare Always Free** | 4GiB, 1.25 cores, 15GB, 1 slot/port | regular servers no sleep; idle games hibernate | No | **Yes — linked phone/mobile device until first purchase** | no region list; **already allocated to Wali, phone-link blocked** | 1 slot (SKY MD vs W Agent decision) | **Primary.** Real Chromium + workers fit. Blocker = Wali links phone in Altare app |
| 2 | **ClawCloud** | up to 8GB (parent research: $5/mo credit, GitHub account >180 days) | credit-bound | No (claimed) | No (claimed) | unverified — **check GitHub Wali2211 account age first** | $5/mo credit caps always-on hours; thin sources in FREE_VPS.md, verify at signup | **Second / primary signup target for parent+browser** while Altare blocked |
| 3 | Serv00 | 512MB shared FreeBSD, 3GB | login every ~3–9mo | No (email) | No | EU nodes | shared, no root/Docker | Emergency shell only |
| 4 | alwaysdata Free | 256MB, 1GB | — | No | No | unverified | non-commercial | Too small |
| — | Railway Free | 0.5GB/service, 1 vCPU, $5/mo usage, 1 project/3 services | sleeps 5–10min idle | No (GitHub verify; unverified = limited trial, restricted outbound) | No | unverified | credit spent = stops till next cycle; **no custom domain on Free** | **Fallback only (Wali: not Railway).** 512MB kills Chromium |
| — | Render Free (current fallback) | 512MB | sleeps 15min, ~1min wake, 750h/mo shared | No | No | yes, in use | shared hours with SKY MD | Fallback only; slim image, no Chromium |
| — | Koyeb Free | 512MB, 0.1 vCPU | scale-to-zero 1h | conflicting reports | No | unverified | — | Fallback only |
| — | Oracle Always Free / GCP e2-micro | 12GB ARM / 1GB | idle reclaim (Oracle) | **Yes** | Yes | capacity scarce | — | Excluded: card required |
| — | Northflank / Sealos / HF Spaces | — | — | Northflank yes; Sealos 7-day trial; HF compute now PRO | — | — | trial/paid | Excluded |
| — | Cloudflare Workers | edge, 10ms CPU/req | edge | No | No | yes | CPU cap kills agent loop | Edge helpers only, not the agent |

### Altare vs ClawCloud decision

| | Altare 4GiB | ClawCloud up to 8GB |
|---|---|---|
| Status | **Allocated already**; blocked on Wali linking mobile device | Not signed up; parent/browser signup target |
| Gate | Phone link (only Wali can do it, on his phone) | GitHub account age >180 days (check Wali2211 first) + OAuth |
| Always-on | Yes, regular servers don't sleep | While $5/mo credit lasts — always-on 8GB may burn credit before month end; size down (4GB profile) to stretch |
| Ports | **1 slot/port** — may not allow 80+443+3000; see single-port note below | Standard container ports (verify) |
| Stack fit | 4GB profile in compose | 8GB profile, or 4GB profile to save credit |
| Risk | One slot shared with SKY MD ambition | Thin/unverified sources; terms may change; Nigeria eligibility unconfirmed |

**Plan:** parent attempts ClawCloud signup now (GitHub OAuth, no card);
in parallel Wali links phone on Altare. Whichever lands first gets
`install.sh`; the other becomes backup. Do not create duplicate accounts.

### Single-port note (Altare)
If Altare gives only one public port: skip Caddy, expose the agent directly
— in `.env` set `AGENT_BIND=0.0.0.0`, `AGENT_PORT=<allocated port>`, then
`docker compose up -d w-agent postgres redis` (no caddy). HTTPS then needs
the platform's own domain/proxy if offered, or DuckDNS + that port
(`https://name.duckdns.org:<port>` won't get a Let's Encrypt cert without
80/443 — accept HTTP behind password, or put Cloudflare Tunnel in front).

## Resource profiles (compose, auto-set by install.sh from host RAM)

| Service | 4GB (Altare) | 8GB (ClawCloud) |
|---|---|---|
| w-agent (Node+Chromium) | 1536M, 1.25 CPU | 3072M, 2 CPU |
| chat-worker (each) | 512M | 1024M |
| Postgres | 384M | 768M |
| Redis | 192M (maxmemory 128mb) | 384M (maxmemory 256mb) |
| Caddy | 128M | 192M |
| Headroom for OS + extra workers | ~1.2GB (≈2 workers) | ~2.6GB (≈2–4 workers) |

DB: local Postgres+Redis in compose serve workers/future driver. Current
`server.js` persistence uses cloud REST env (Neon Postgres / Turso libSQL /
Upstash Redis / Mongo Atlas Data API) — keep one of those in `.env` too;
raw local `DATABASE_URL` is reported unsupported by server.js today.

## Free domain routes (ranked for this stack)

Caddy needs a hostname whose **A record points at the VPS IP** and ports
80+443 open; it then gets Let's Encrypt automatically. No TXT needed for
HTTP-01. Optional CAA: `0 issue "letsencrypt.org"`.

### 1. DuckDNS — fastest, do this first (minutes)
`w-agent.duckdns.org` style. Free, no card/phone, up to 5 subdomains,
A/AAAA + 1 TXT, 60s TTL, update via token URL. No expiry nag (keep IP
updated; install.sh can do it via `DUCKDNS_TOKEN`+`DUCKDNS_SUBDOMAIN`).
Steps for parent/browser with Wali's accounts:
1. Open duckdns.org → Sign in with **GitHub** (Wali2211; Google OAuth
   sometimes 502s — GitHub is the reliable route). ⚠️ OAuth consent screen.
2. Add subdomain e.g. `w-agent` (try `wagent`, `w-agent-wali` if taken).
3. Copy the account **token** (treat as password; store in Secure Vault,
   never in repo/chat). Set the IP field to the VPS IP, or run install.sh
   with `DUCKDNS_TOKEN=… DUCKDNS_SUBDOMAIN=w-agent`.
4. On VPS: `DOMAIN=w-agent.duckdns.org ./install.sh` → Caddy HTTPS.
Blockers: OAuth login only. No captcha expected, no phone, no card.

### 2. is-a.dev — prettiest name, PR-gated (hours–days)
`w-agent.is-a.dev`. Free for dev projects, no card/phone; registration =
GitHub PR adding `domains/w-agent.json` to is-a-dev/register with
`owner.username: "Wali2211"` and `records: {"A": ["<VPS IP>"]}`.
Steps:
1. Fork github.com/is-a-dev/register as Wali2211.
2. Create `domains/w-agent.json` (A record = VPS IP; add AAAA if IPv6).
3. Open PR, complete template checklist truthfully: software-dev project,
   non-commercial, site reachable + screenshot/link (site must be live
   first — use the DuckDNS URL as proof, then switch DOMAIN later).
4. Wait for maintainer merge (typically 24–72h, up to ~2 weeks).
Blockers: human review, can be denied; every DNS change = another PR.
Do after DuckDNS is live.

### 3. EU.org — real delegation, slowest (days–months)
`w-agent.eu.org`, free since 1996, no renewal, non-Europeans welcome, but:
manual volunteer validation, **bring your own nameservers** (create zone
first at a free DNS host that allows unregistered domains, e.g. Hostry,
or Cloudflare if it accepts the name), and ⚠️ **the contact form warns
Gmail addresses cannot receive the validation email** — Wali's Gmail may
fail; needs a non-Gmail mailbox. Steps:
1. Create DNS zone for `w-agent.eu.org` at DNS host; add A record → VPS IP;
   note the 2+ NS hostnames.
2. nic.eu.org → create contact (name, non-Gmail email, postal address,
   accept policy; password via Secure Vault) → activate via email link.
3. New Domain → `w-agent.eu.org` → enter NS records → submit until
   "No error, storing for validation…".
4. Wait for approval email (days to months). Then set DOMAIN + re-run.
Blockers: Gmail validation warning, manual review, no support desk.
Long-term nice-to-have only.

### 4. FreeDNS (afraid.org) — backup
5 free hostnames on shared-registry domains, dynamic-DNS update URL,
no card/phone. Steps: freedns.afraid.org/signup (name/email/password +
**image captcha** + activation email ⚠️ captcha for browser agent), then
Subdomain → pick a Shared:Public parent domain, A record → VPS IP, copy
the sync update URL for cron. Risks: parent-domain owner can remove the
name, shared-domain reputation, CNAMEs restricted on dynamic domains,
dated UI. Use only if DuckDNS fails.

Not recommended: No-IP free (30-day manual confirm nag), Freenom
successors (unreliable/seized history), js.org (GitHub Pages docs only).

## DNS records summary for Caddy HTTPS

| Record | Name | Value | Notes |
|---|---|---|---|
| A | `w-agent` (DuckDNS/is-a.dev/EU.org/FreeDNS host) | VPS IPv4 | Required. TTL 60–300 |
| AAAA | same | VPS IPv6 | Only if VPS has working IPv6, else omit (broken AAAA breaks cert + visits) |
| CAA | same | `0 issue "letsencrypt.org"` | Optional hardening; skip on DuckDNS (no CAA support) |
| TXT | — | — | Not needed (HTTP-01). Only for DNS-01/wildcard, not used here |

Firewall/security group: inbound 80/tcp, 443/tcp (+443/udp HTTP/3),
SSH restricted. Agent port 3000 stays loopback-only behind Caddy.

## Exact next steps for parent/browser

1. **ClawCloud signup (primary target):** check GitHub Wali2211 account
   age (>180 days?) → sign up with GitHub OAuth (Wali's Gmail/GitHub,
   password via Secure Vault if asked) → confirm no card demanded; if a
   card wall appears, stop and report (do not enter any card). Create
   app/VM sized ≤4GB first to stretch $5/mo credit; get public IP/SSH or
   Docker deploy route; run `install.sh` (see README/compose header).
2. **Altare (parallel, Wali-only):** Wali links his mobile device in the
   Altare app to unblock the allocated 4GiB server; then decide slot:
   W Agent vs SKY MD. If W Agent: SSH in, run install.sh; check how many
   public ports — if one, use single-port note above.
3. **DuckDNS (same session as either VPS):** GitHub OAuth → claim
   subdomain → token to Secure Vault → point at VPS IP →
   `DOMAIN=<name>.duckdns.org ./install.sh` → verify
   `https://<name>.duckdns.org/healthz`.
4. **is-a.dev PR** once site is live on DuckDNS (screenshot + link).
5. EU.org only if a non-Gmail mailbox exists; FreeDNS only as backup.
6. Keep Render fallback running until VPS healthz + login verified;
   then Render becomes standby (mind shared 750h with SKY MD).

## Honest limits
- ClawCloud terms/specs are the thinnest-sourced item here; $5/mo credit
  may not cover 24/7 at 8GB — measure burn in week 1, downsize if needed.
- Altare 1 slot/port + phone-link are hard gates no agent can bypass.
- Free subdomains are revocable by their operators; DuckDNS/is-a.dev/EU.org
  names are not owned domains. Keep PUBLIC_URL/.env easy to repoint.
- Chromium in the image is ready (`CHROMIUM_PATH=/usr/bin/chromium`) but
  current server.js browser-lite does not launch it yet — wiring is app-side.
- Local Postgres/Redis don't yet back server.js persistence (see DB note).
