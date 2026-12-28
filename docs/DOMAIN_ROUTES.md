# W Agent — domain routes: DuckDNS → is-a.dev → EU.org

Wali wants a stable domain. No owned domain is being bought (no card),
so stability = stacking free subdomains in order of speed, each one a
fallback for the next, with `DOMAIN`/`PUBLIC_URL` in `.env` as the only
switch. Caddy gets Let's Encrypt automatically for whichever hostname
points at the VPS (A record, ports 80+443 open, HTTP-01 — no TXT
needed). Background/ranking context: `docs/VPS_DOMAIN.md`.

**Availability warning:** `w-agent` is the target label everywhere
below, but availability on each service is unconfirmed until claimed.
Fallback labels, in order: `wagent`, `w-agent-wali`, `wali-agent`.
Parent/browser is claiming DuckDNS now; this file is the playbook for
that and the two slower routes. One account per service for Wali, no
squatting extra names "just in case" beyond the one fallback chain.

## Stability ranking (read this first)

| Rank (stability) | Route | Speed to live | Who can revoke it | DNS control |
|---|---|---|---|---|
| 1 | **EU.org** `w-agent.eu.org` | Days–months (manual review) | EU.org volunteers, policy breach | **Full delegation** — own nameservers (Cloudflare), any record, wildcard, email |
| 2 | **is-a.dev** `w-agent.is-a.dev` | Hours–days (PR review) | Maintainers, non-commercial/dev rules | Records via PR only; every change = new PR |
| 3 | **DuckDNS** `w-agent.duckdns.org` | **Minutes** | DuckDNS operator | A/AAAA + 1 TXT, 60s TTL, dynamic-IP updater |
| 4 | FreeDNS (afraid.org) shared parent | Minutes–hours (captcha) | Parent-domain owner + FreeDNS | A/CNAME on someone else's domain |

Speed order is exactly reverse. Plan: **live on DuckDNS today, pretty
name via is-a.dev this week, permanent delegation via EU.org whenever
it lands.** Keep all three pointing at the VPS; promote by changing
`DOMAIN` + `PUBLIC_URL`, never by deleting the old name.

## 1. DuckDNS — claim now (parent/browser)

Free, no card/phone, up to 5 subdomains, dynamic DNS with 60s TTL.

1. Open `https://www.duckdns.org` → sign in with **GitHub** (Wali2211;
   Google OAuth there sometimes 502s — GitHub is the reliable route).
   OAuth consent screen is Wali's approval to give.
2. In "add domain", enter `w-agent` → **add domain**. If taken, try
   `wagent`, then `w-agent-wali`, then `wali-agent` — stop at the
   first success and report which label was claimed.
3. Copy the account **token** shown at the top of the page. It is a
   password: Secure Vault only, never chat/repo/screenshot. On the VPS
   it goes in `.env` as `DUCKDNS_TOKEN` (+ `DUCKDNS_SUBDOMAIN`).
4. Set the subdomain's IP field to the VPS IPv4 (or leave it and let
   the updater below set it). IPv6 field only if the VPS has working
   IPv6 — a broken AAAA breaks certs and visits.
5. On the VPS: `DOMAIN=w-agent.duckdns.org ./install.sh` → Caddy
   issues HTTPS. Verify `https://w-agent.duckdns.org/healthz`.
6. Dynamic-IP updater (survives VPS IP changes), cron every 5 min:
   ```cron
   */5 * * * * curl -fsS "https://www.duckdns.org/update?domains=$DUCKDNS_SUBDOMAIN&token=$DUCKDNS_TOKEN&ip=" >/dev/null
   ```
   (Empty `ip=` = DuckDNS uses the caller's IP. Keep the token out of
   shell history: source it from `.env` in a small script, chmod 600.)
   Backup updater: a cron-job.org job hitting the same URL if the VPS
   cron dies — token then lives in cron-job.org too, Wali's call.
7. Blockers to stop-and-report: OAuth failure loop, label taken on all
   four tries, captcha. No card/phone should ever be asked.

Altare single-port caveat: if only one public port is allocated,
DuckDNS + that port won't get a Let's Encrypt cert (needs 80/443).
Options in order: platform proxy/domain if offered → Cloudflare Tunnel
(no inbound ports, `*.trycloudflare.com` quick tunnel is ephemeral;
named tunnel needs a Cloudflare zone = EU.org route below) → HTTP
behind agent password as a temporary measure. See VPS_DOMAIN.md.

## 2. is-a.dev — PR ready to submit

Free developer subdomain, Cloudflare-backed DNS, human PR review.
Rules that matter: site must be **live with real content** before the
PR (DuckDNS URL is the proof), personal/non-commercial software-dev
project, one subdomain per project, owner = Wali's GitHub `Wali2211`.

### Record choice: CNAME to DuckDNS (recommended)

Point `w-agent.is-a.dev` at `w-agent.duckdns.org` by CNAME. Then VPS
IP changes are absorbed by the DuckDNS updater — no new is-a.dev PR
per IP change, which is the route's biggest weakness. Caddy still gets
a cert for `w-agent.is-a.dev` (HTTP-01 follows the CNAME to the A
record). Use the A-record variant only if maintainers ask for it or
DuckDNS dies.

### File: `domains/w-agent.json` (in a fork of is-a-dev/register)

CNAME variant (submit this one):
```json
{
  "owner": {
    "username": "Wali2211"
  },
  "records": {
    "CNAME": "w-agent.duckdns.org"
  }
}
```
A-record variant (only if needed; replace IP, array syntax required):
```json
{
  "owner": {
    "username": "Wali2211"
  },
  "records": {
    "A": ["203.0.113.10"],
    "CAA": [
      {
        "flags": 0,
        "tag": "issue",
        "value": "letsencrypt.org"
      }
    ]
  }
}
```
Notes: `records` is plural (CI rejects `record`); A/AAAA values are
arrays even for one address; never mix CNAME with A/AAAA at the same
name; filename is lowercase label + `.json`, inside `domains/` only.
Owner `email` is optional — **omit it** (the repo is public; Wali's
Gmail would be harvested for spam). If CI/maintainers require an
email, stop and ask Wali rather than publishing it. `proxied` stays
unset/false: Cloudflare proxying would break Caddy's HTTP-01 and
WebSockets unless deliberately configured. `www.w-agent.is-a.dev`
would be a separate file+PR — skip it, redirect at Caddy if ever
needed. (203.0.113.10 is a documentation IP — never submit it.)

### PR title + body (paste-ready; fill the two brackets truthfully)

Title: `Add w-agent.is-a.dev`

```markdown
# Requirements

<!-- Please make sure that you meet the following requirements before
     opening a pull request. Replace [ ] with [x] to check the box. -->

- [x] The file is following the domain structure.
- [x] My website is reachable and has content.
- [x] My website is software development related.
- [x] My website is not for commercial use.
- [x] I have provided contact information in the owner key.
- [x] I have read and agree to the Terms of Service.

# Website Preview

<!-- Provide a screenshot, link or description of your website. -->

W Agent is a personal, non-commercial AI agent project by Muhammed
Wali, self-hosted on my own VPS. Live preview (same server the CNAME
points to): https://w-agent.duckdns.org
Screenshot: [attach screenshot of the live login/home page]

The subdomain will serve the same project at https://w-agent.is-a.dev
once merged. CNAME points to my DuckDNS hostname so the record stays
correct if my VPS IP changes.
```

⚠️ The checkbox wording above mirrors the register repo's template as
of Dec 2026 — **use the template the repo actually presents** when
opening the PR and tick only what is true at that moment (site live,
content real, non-commercial). If the live site is only a login page,
say so in the preview instead of overselling; maintainers reject
placeholder/blank sites. "Contact information in the owner key" =
GitHub username if email is omitted; if that fails review, ask Wali
before adding his Gmail to a public repo.

### Steps

1. Fork `github.com/is-a-dev/register` as Wali2211; branch
   `add-w-agent-domain` (never work on the fork's main).
2. Add `domains/w-agent.json` (CNAME variant above). Validate JSON.
3. Open PR with title/body above + screenshot of the live DuckDNS site.
4. Wait for CI + maintainer merge (typically 24–72h, up to ~2 weeks).
   Answer review comments in the same PR; don't open duplicates.
5. After merge: `dig +short w-agent.is-a.dev` should resolve via the
   CNAME to the VPS IP (propagation minutes). Then set
   `DOMAIN=w-agent.is-a.dev`, `PUBLIC_URL=https://w-agent.is-a.dev`,
   re-run install/compose so Caddy issues the new cert. Keep DuckDNS
   live as fallback + updater target.
6. Blockers: label already registered (fall back to `wagent` etc.),
   review rejection (fix the stated reason or accept DuckDNS/EU.org),
   any request for payment — is-a.dev is free; a payment ask is a scam.

## 3. EU.org — permanent delegation, start early, wait long

Free since 1996, volunteer-run, no renewal, non-Europeans welcome.
You get real delegation: your own nameservers, every record type,
wildcard subdomains, email. Costs: manual validation (days to
months, no SLA, no support desk) and **bring your own DNS**.

### The Gmail blocker + workaround

EU.org's contact flow warns that **Gmail addresses may not receive
the validation email** — Wali's only mailbox is Gmail, so applying
with it risks a silently dead application. Workarounds, in order:

1. **A second real mailbox Wali owns** (e.g. free Outlook or Proton
   account he creates himself; password in Secure Vault). Use it for
   the EU.org contact. This is the clean fix — validation, approval
   and future recovery all land somewhere readable. Do not use a
   disposable/temp-mail address: approval can take months and losing
   the mailbox loses the domain.
2. Mail on a hostname Wali already controls (alwaysdata/Serv00 free
   mail, or Cloudflare Email Routing once a zone exists) — chicken-
   and-egg for the first domain, viable for later ones.
3. Apply with Gmail anyway and watch spam/all-mail daily — last
   resort; if no activation email in 7 days, assume it was eaten and
   restart with option 1. Don't submit duplicate applications in
   parallel with different emails for the same name.

Creating the second mailbox is Wali's action (signup/captcha/phone
checks are his); parent/browser can drive everything after that.

### Nameservers first (before applying)

EU.org checks that your nameservers answer for the zone, so create
the zone **before** submitting:

- **Cloudflare (preferred):** `eu.org` is on the Public Suffix List,
  so Cloudflare accepts `w-agent.eu.org` as a free zone. Add site →
  Free plan → note the 2 assigned nameservers → add A record
  `w-agent.eu.org` → VPS IP, **DNS-only (grey cloud)** initially so
  Caddy HTTP-01 + WebSockets work; proxy later only deliberately.
  Zone shows "pending" until EU.org delegates — that's expected.
- **Hostry Free DNS (fallback):** allows zones for not-yet-registered
  domains; create zone, add A record, note its NS hostnames. Use if
  Cloudflare refuses the pending zone.
- Own BIND on the VPS: possible, not recommended (single point of
  failure, DNSSEC pain, eats the box it serves).

### Application steps

1. Zone + A record created above; nameservers noted. Verify the NS
   answer authoritatively if tools allow (`dig @<ns> w-agent.eu.org`).
2. `https://nic.eu.org` → create contact: real name, **non-Gmail
   email** (above), postal address, tick private/whois-privacy if
   offered, accept the domain policy, strong password via Secure
   Vault. Activate via the email link; note the generated handle
   (e.g. `MW123-FREE` format) in Secure Vault.
3. New Domain → complete name `w-agent.eu.org` (fallbacks `wagent`,
   `wali-agent`) → enter the 2+ nameserver hostnames (+ IPs only if
   the form asks for glue) → submit.
4. Fix NS-check errors and resubmit until the response is
   `No error, storing for validation…` + a request ID. Save the
   request ID. One application per name; then wait.
5. Approval arrives by email (days–months; ~1–4 weeks is commonly
   reported, longer happens). No approval = no escalation path;
   DuckDNS/is-a.dev carry the site meanwhile.
6. After approval: confirm delegation (`dig +short NS w-agent.eu.org`,
   `dig +short A w-agent.eu.org`), Cloudflare zone flips to Active,
   then promote: `DOMAIN=w-agent.eu.org`,
   `PUBLIC_URL=https://w-agent.eu.org`, re-run install for the cert.
   Now available: wildcard `*.w-agent.eu.org`, CAA, MX/email routing,
   Cloudflare CDN/cache in front (bypass `/api/*` + WS), named
   Cloudflare Tunnel as a no-open-ports fallback.

Policy honesty: EU.org is for individuals/non-profits; misleading,
infringing or bad-faith names are refused in manual review. W Agent
as Wali's personal non-commercial project fits; if it ever becomes a
paid public service, buy a real domain instead of stretching this.

## 4. FreeDNS (afraid.org) — backup only

5 free hostnames on shared-registry parent domains, dynamic-DNS
update URL, no card/phone. Steps: `freedns.afraid.org/signup`
(name/email/password + **image captcha** + activation email — captcha
is a stop-and-report for the browser agent), then Subdomain → pick a
Shared:Public parent → A record → VPS IP → copy the sync/update URL
into cron. Risks: parent-domain owner can delete the name, shared-
domain reputation (mail/spam blocklists), CNAME restrictions on
dynamic domains, dated UI. Use only if DuckDNS fails outright.
Not recommended at all: No-IP free (30-day manual-confirm nag),
Freenom successors (seizure/unreliable history), js.org (GitHub Pages
docs only).

## Migration plan (no downtime, reversible)

| Phase | Trigger | DOMAIN / PUBLIC_URL | Keep alive |
|---|---|---|---|
| 0. Now | VPS up (or Render standby) | `w-agent.duckdns.org` | DuckDNS updater cron |
| 1. Pretty name | is-a.dev PR merged | `w-agent.is-a.dev` | DuckDNS (CNAME target + fallback), updater |
| 2. Permanent | EU.org approved + Cloudflare Active | `w-agent.eu.org` | is-a.dev + DuckDNS as fallbacks; old names 301 → new at Caddy |
| Rollback | Any phase breaks | Previous phase's DOMAIN, re-run install | Certs for old names stay valid while DNS points at VPS |

Rules: change one thing at a time; verify `/healthz` + login +
WebSocket on the new name before announcing it; update every place
`PUBLIC_URL` leaks (OAuth callbacks, webhook URLs, cron-job.org
heartbeat, UptimeRobot/Kuma monitors, bot/app links); never let the
DuckDNS updater lapse while is-a.dev CNAMEs to it; calendar-check
EU.org mailbox weekly until approved, then yearly (contact email
must stay alive or the domain is unrecoverable).

## Exact next steps for parent/browser/Wali

1. **Parent/browser now:** DuckDNS claim (§1) → report claimed label;
   token to Secure Vault; point at VPS IP when the VPS exists.
2. **Once DuckDNS site is live:** screenshot → is-a.dev fork/PR (§2)
   exactly as templated; report PR URL.
3. **Wali:** create second mailbox (Outlook/Proton) for EU.org, or
   explicitly accept the Gmail risk. Link Altare phone (separate
   blocker) so there's a VPS to point at.
4. **Parent/browser after mailbox exists:** Cloudflare zone →
   EU.org contact + application (§3) → save handle + request ID.
5. FreeDNS only if DuckDNS fails; never pay anyone for any of these
   names — all four routes are free, a payment ask means wrong site.
