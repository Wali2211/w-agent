# W Agent VPS alternatives — re-evaluation (2026-12-29)

Requirement: always-on Docker agent, 4GB-class (Node + Chromium + workers +
Postgres/Redis), free, **no card**, usable from Nigeria.
Context given by parent 2026-12-29: ClawCloud dead, Railway trial expired /
paid-only on Wali's account, Altare 4GB allocated but phone-link blocked,
one slot only (SKY MD vs W Agent decision still open).

## Honest headline

**There is no second Altare.** As of 2026-12-29, no other provider on this
list gives a permanent, no-card, always-on 4GB Docker host. Everything else
is one of: (a) permanent but 256–512MB and/or sleeping and/or no Docker,
(b) a 7–14 day trial, (c) card-gated, or (d) dead/shutting down. The real
choices are: unblock Altare, run a slim (no-Chromium) agent on a 512MB
sleeping host, burn a short 4GB trial for testing, or get a card accepted
by Oracle/Northflank/Koyeb/Fly. Do not plan around "free 4GB forever"
anywhere else — it does not exist in Dec 2026 sources.

Two corrections to older docs (`FREE_VPS.md`, `VPS_DOMAIN.md`):
- **ClawCloud is confirmed dead**, not a signup target: ClawCloud Run stopped
  new registrations/purchases 2026-04-23, free tiers ended 2026-05-11, the
  VPS side closed 2026-06-30, and claw.cloud returned HTTP 503 on
  2026-10-22 (sources below).
- **Railway discrepancy:** parent reports Wali's Railway trial expired and
  the account is paid-only. Public Railway docs checked 2026-12-07 /
  2026-12-16 say the opposite for the general public: Free plan raised
  2026-12-04 from $1 to **$5/month usage, no card**, 0.5GB RAM/service,
  sleeps after 5–10 min without outbound traffic; the separate 30-day/$5
  Trial is what expires. Before writing Railway off, parent should re-check
  Wali's workspace plan page — if it truly shows paid-only, treat Railway
  as unavailable to Wali regardless of public terms (possible verification
  state); if Free $5 appears, it is the best permanent slim backup below.

## Ranked table (verified 2026-12-29; source check-dates in Sources)

Nigeria = "unverified" means no published Nigeria exclusion was found and
no Nigeria signup was tested for this doc; it is not a promise.

| # | Host | RAM / CPU | Sleep | Card | Phone | Nigeria | Expiry / limit | Docker | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **Altare Always Free** (allocated) | 4GiB, 1.25 cores, 15GiB, 1 slot, 1 port | Regular servers no sleep; idle game servers hibernate | **No** | **Yes — linked phone/mobile device until first purchase** | Signup already worked for Wali; no region list published; free regions reported Singapore/Amsterdam | No expiry stated; terms can change; 1 slot shared with SKY MD ambition | Template/container sandbox + SSH, **not a full VM**; Docker-in-container unproven — test `install.sh` path first | **Primary. Only 4GB-class no-card fit. Blocker is Wali-only phone link** |
| 2 | Railway Free (public terms; Wali account disputed, see above) | 0.5GB/service, 1 vCPU, 1 project/3 services, 0.5GB volume | Sleeps 5–10 min no outbound traffic | No (public docs) | No | Unverified | $5/mo usage, no rollover, hard suspension at cap; no custom domain on Free | Yes (Git/Docker) | Best permanent **slim** backup if account shows Free; 512MB = no Chromium, same class as Render |
| 3 | Serv00 | 512MB, 15 processes, 3GB SSD, 3 ports, FreeBSD shared | No sleep stated; continuous worker not guaranteed | No (email only) | No | Unverified — country picker on form, check Nigeria listed | Manual review (hours–72h, can be longer/silent); **deleted after 90 days without panel/SSH login**; registration closes when slots fill | **No** (FreeBSD, no root) | Emergency slim shell / cron / small Node app; website-hosting-only terms, proxy/VPN banned |
| 4 | Sealos trial | **4 vCPU / 4GB**, 5GB storage, 500MB bandwidth | No (while trial runs) | No | No | Unverified; one source says globally available subject to terms | **7 days only, no free plan**; then Starter $7/mo new-user ($34 regular, 2GB) / Hobby $25 ($70, 4GB) | Yes (Kubernetes, Git/Docker) | Only true 4GB Docker test available no-card — **burn deliberately, timed**, not a home |
| 5 | GitHub Codespaces | 2-core/8GB smallest (4GB/core) | Idle stop default 30 min (5–240); **12h max session** | No (usage blocked at quota without payment method) | No | Unverified (GitHub account Wali2211 exists) | 120 core-hours/mo = **60h on 2-core** + 15GB-month storage, personal Free only | Dev container; Docker inside limited | Burst testing/Chromium experiments only; dev env, not hosting; 60h ≠ always-on |
| 6 | alwaysdata Free | 256MB, 1/4 CPU, 1GB SSD | — | No | No | Unverified | Free for life, personal/non-commercial only; suspended after 120 days without admin login (young profiles); no-card = restricted mode (stricter HTTP filtering) | No; **standalone/long-running services forbidden on Free** | Too small and daemon-hostile; static/small site only |
| 7 | Fly.io Free (new, from 2026-11-23) | $1 credit no-card; $5/mo usage with card; ~256MB always-on fits $5 | No-card: **each Machine stops after 5 min runtime** | No for $1; **yes for anything usable** ($5/mo, hold <$10, prepaid refused) | No | Unverified | $1 expires in 7 days; exceeding $5 with card bills whole month | Yes (Machines/Docker) | No-card tier is a demo, not hosting |
| 8 | Bunnyshell | Environment-sized (own cloud / preview envs) | Sleeping envs unbilled | No for trial | No | Unverified | **14-day trial only**, then $0.007/active env-minute (≈$302/mo if always-on) | Yes (Compose/Helm/Terraform, BYOC) | Ephemeral PR/preview tool; trial burn only, needs cloud/repo wiring |
| 9 | Cloudflare Workers (+Containers) | Workers 128MB/isolate; Containers up to 12GiB | Edge; Containers sleep on set timeout | No (Workers Free) | No | Yes (in use generally; not tested for this) | Workers Free 100k req/day, **10ms CPU/invocation**; Containers **require Workers Paid $5/mo** + usage | Containers yes but paid; Workers no | Edge helpers/webhooks/tunnel only; CPU cap kills agent loop |
| 10 | Koyeb Free | 512MB, 0.1 vCPU, 2GB SSD, Frankfurt/Washington only | Scale-to-zero after 1h, not configurable | **Yes — $29 pre-auth hold** (may be skipped if human-verified another way; older "no card" guides are stale) | No | Unverified | 1 service/org, no volumes/workers; free Postgres 5 active h/mo, expires ~90 days; Mistral AI acquired Koyeb Feb 2026 — free-tier longevity uncertain | Yes (Git/Docker) | Card-gated + tiny + sleeps; excluded under no-card rule |
| 11 | Northflank Sandbox | ~$20/mo resources, 2 services/2 jobs/1 DB, always-on | No sleep | **Yes — valid payment method required** (verified, not charged, on Sandbox; Dec 2026 correction) | No | Unverified | Free plan standing offer; not for production per docs; overage bills card | Yes (Git/Docker) | Would fit slim always-on, but card-gated; excluded |
| 12 | Oracle Always Free | **2 OCPU ARM / 12GB** (halved Jun 2026 from 4/24), 200GB, 10TB egress; +2×1GB AMD micros | Idle-reclaim risk (7-day CPU+network+memory all <20% 95th pct) | **Yes** (credit/debit-like; virtual/prepaid/PIN-debit refused; temp hold 3–5 days) | Yes (most users) | **Nigerian cards can fail verification**; dollar card better than naira card w/o intl enabled; home region fixed at signup, capacity scarce | Always Free no time limit; $300 trial 30 days, select countries | Yes (full VM) | Best free VM in existence — **if** a card passes; excluded until then |
| 13 | GCP e2-micro | 1GB, 2 shared vCPU (25% core), 30GB disk | Always-on | **Yes** (billing account; $0–1 hold) | Likely at signup | Unverified; free VM only in us-west1/us-central1/us-east1 | Always Free no end date (30-day change notice); $300 trial 90 days, then must upgrade to paid billing or resources stop; external IPv4 ~$3.65/mo, 1GB free egress (some sources 200GiB standard-tier — re-verify) | Yes (full VM) | Card-gated and 1GB; excluded |
| 14 | Hugging Face Spaces | CPU Basic 2vCPU/16GB listed free | Sleeps ~48h idle (free hardware) | No for static; **PRO $9/mo to create Docker/Gradio compute Spaces** | No | Unverified | Free account: static Spaces + ≤2 ZeroGPU Gradio only; 50GB disk non-persistent; outbound ports 80/443/8080 only | Docker Space exists but **paid-plan gated** | 16GB headline is a trap for new free accounts; excluded |
| 15 | Qoddi | Free = static only; app XS 1GB $6/mo, M 4GB $36/mo | — | **Yes, even for free static** (prepaid refused) | No | Unverified | First 3 static sites free, 4th $3/mo | Paid apps yes | No free compute; excluded |
| 16 | Mogenius | — (old free 1CPU/2GB listings are 2022-era stale) | — | Paid contract | — | — | **No free plan on vendor pricing page Dec 2026**; Team €450/mo annual (5 users) | Kubernetes platform (BYO cluster) | Enterprise IDP now; excluded |
| 17 | Zeabur | Free was manage-1-own-server; shared cluster closed to new projects 2026-03-15 | Auto-sleep (was) | No (was) | No | — | **Shutting down 2026-12-31**: shared services paused 2026-12-01, data deleted 2026-12-31, after Oct 2026 security incidents (env vars exposed — rotate any secrets ever stored there) | Was yes | **Dead in 2 days; do not sign up** |
| 18 | Gitpod / Ona | Was ≤4vCPU/16GB free envs | Idle stop (was) | — | — | — | Gitpod Classic shut 2025-10-15; **Ona Cloud wound down 2026-10-31, signups closed** | Dev env | Dead |
| 19 | Deta / Val Town / Deno Deploy | Serverless JS/TS | Edge | No (was) | No | — | Deta Space closed 2024-10-17; **Val Town ends 2027-01-10** (signups closed 2026-11-10, read-only 2026-12-10); **Deno Deploy shuts ~Apr 2027** (announced 2026-10-09, team joining Cloudflare) | No | Dead/dying; also wrong shape (no Docker/Chromium) |
| — | ClawCloud / Railway Trial | Was $5/mo credit, GitHub >180d / 1GB trial | — | — | — | — | ClawCloud dead Apr–Jun 2026 (above); Railway 30-day Trial expired for Wali | Was yes | Closed lines; do not re-plan around them |

## Top 3 — exact signup steps and blockers

Account creation is parent/browser work with Wali's Gmail/GitHub and
Secure Vault passwords (never chat). One account per person everywhere;
no duplicate accounts to evade limits.

### 1. Altare — unblock the allocated 4GB (do first, Wali-only step)
1. Wali opens the Altare app/console (console.altare.gg) on his phone,
   signed into the existing allocated account — do **not** create a second
   account (1 Always Free team per account).
2. Complete the phone/mobile-device link the console asks for (required
   for free-tier hosting until first purchase). Link Discord too if the
   console requires it to start a server (one Dec 2026 trial reports both
   mobile + Discord as mandatory gates).
3. Decide the one slot: **W Agent vs SKY MD** — this is Wali's call, and
   it gates everything else. If W Agent: create the Sandbox/app
   (Debian/Ubuntu template), pick a free region with capacity (reported
   Singapore/Amsterdam), note the single allocated port.
4. Get SSH details from console, set SSH key/password, log in, and test
   what the sandbox actually allows (Docker daemon? `docker compose`?
   systemd? outbound ports?) **before** promising the full compose stack —
   it is a container sandbox, not a VM. If Docker-in-container fails, run
   the agent natively in the sandbox (Node + Chromium via package manager)
   with cloud DB env, single-port mode (see `VPS_DOMAIN.md` single-port
   note: `AGENT_BIND=0.0.0.0`, `AGENT_PORT=<allocated>`, no Caddy).
5. Verify `https://…/healthz` or `http://<host>:<port>/healthz`, login,
   and a Chromium launch; only then retire Render to standby.
Blockers: phone link (only Wali, on his device), one slot/one port,
sandbox-vs-VM unknowns, free terms can change, region capacity.

### 2. Serv00 — permanent slim emergency shell (apply now, review takes time)
1. Go to serv00.com registration; fill first/last name, username, Wali's
   Gmail, country (**confirm Nigeria is in the picker** — unverified),
   anti-bot question, accept terms. No card, no phone fields.
2. Submit **once** and wait for manual review: stated a few hours to 72h;
   real reports include multi-day silence. Check Gmail incl. spam; do not
   re-submit duplicates (hurts approval). Registration can close when
   slots fill (~170k cap reported Nov 2026).
3. On approval email: note login, server name, password (store in Secure
   Vault). Log in via DevilWEB panel or `ssh <login>@<server>` port 22;
   enable SSH key + 2FA.
4. Deploy slim only: Node app via panel/SSH (FreeBSD `pkg`, no Docker, no
   apt), reserve 1 of 3 ports if needed, use included PostgreSQL/MySQL/
   MongoDB, cron for keepalive tasks. Keep RAM <512MB, processes <15 —
   no Chromium, no per-chat containers.
5. Calendar a login at least every **90 days** (panel or SSH) or the
   account and data are auto-deleted.
Blockers: manual review + possible silent rejection, Nigeria eligibility
unverified, website-hosting-only terms (agent-as-website is a grey area —
keep it a real web app, no proxy/VPN/tunnel use), 512MB ceiling.
Note: if Railway Free $5 shows up on Wali's account (see discrepancy
above), prefer Railway over Serv00 for the slim backup — real Docker,
no review wait — via railway.com → GitHub login → New Project → Deploy
from GitHub repo/Dockerfile → set env → generate domain; expect sleep
after 5–10 min idle and suspension if $5/mo usage is exhausted.

### 3. Sealos — timed 7-day 4GB Docker trial (burn deliberately)
1. **Do not start the clock yet.** First prepare everything offline:
   image/compose ready, env list, cloud DB chosen, test checklist
   (Chromium launch, worker spawn, healthz, memory profile at 4GB).
2. When ready for a focused test week: sealos.io/pricing → Free trial
   "Start free" → sign in (GitHub/email as offered; no card). Confirm the
   trial shows 4 vCPU/4GB/5GB/500MB bandwidth and the exact expiry date;
   screenshot it. If a card wall appears, stop and report.
3. Deploy via Sealos App Launchpad/Kubernetes: Docker image or GitHub
   repo, set resources ≤4GB total across agent+Postgres+Redis, set env
   secrets, expose the service port, note the public URL.
4. Run the checklist, measure RAM/CPU/bandwidth burn (500MB trial
   bandwidth is tiny — it will cap real use before day 7 for anything
   chatty), export/backup anything created.
5. Before day 7: decide — abandon (default), or pay Starter $7 first
   month (2GB, too small for Chromium stack) / Hobby $25 (4GB). Do not
   create a second account to re-burn the trial.
Blockers: 7-day hard expiry, 500MB bandwidth, Nigeria eligibility
unverified, paid continuation is real money every month.

## What would change the answer
- A card that passes verification → **Oracle 2 OCPU/12GB** becomes #1
  (full VM, Docker, always-on; watch idle-reclaim and home-region choice;
  Nigerian naira cards often fail — dollar card first). Northflank
  Sandbox is the smaller always-on fallback in that world.
- Wali links Altare phone + picks W Agent for the slot → problem solved
  at 4GB; everything else becomes backup/testing.
- Neither → accept slim-agent reality: Render/Railway/Serv00-class
  512MB sleeping host + cloud DB, Chromium features off, Codespaces
  60h/mo for burst tests. That is the honest Dec 2026 free ceiling.

## Sources (web search 2026-12-29; check-dates are the sources' own)
- Altare: altare.gg/en/pricing (crawled 2026-12-28); ximilo.com Altare
  Always Free, verified 2026-12-26; dev.to Altare sandbox trial
  2026-12-26; mokhames.com Altare trial 2026-12-09.
- ClawCloud: securityonline.info 2026-04-24 (Apr 23/May 11 schedule);
  tencentcloud.com migration guide; fshy.ajam.dev/p/claw checked
  2026-10-24 (503 on 2026-10-22, VPS close 2026-06-30);
  agentdeals.dev/vendor/claw-cloud (run.claw.cloud unresolved 2026-12-28).
- Railway: freevpslab.com Railway $5 Free, checked 2026-12-07;
  askgpu.com Railway pricing read 2026-12-16; gaugestack.web.app checked
  2026-12-07. (Conflicts with parent account report — flagged above.)
- Serv00: freevpslab.com serv00 re-checked 2026-12-25;
  aicon-hub.github.io read 2026-12-26; ximilo.com verified 2026-12-26;
  fshy.ajam.dev/p/serv00 checked 2026-11-25.
- alwaysdata: freetier.wiki checked 2026-12-07; toolgpa.com read
  2026-11-13; fshy.ajam.dev/p/alwaysdata checked 2026-11-25.
- Koyeb: freetier.wiki checked 2026-12-21 ($29 hold); fshy.ajam.dev/p/koyeb
  checked 2026-11-24; snapdeploy.hashnode.dev (Mistral acquisition
  2026-02-17). Older no-card guides (Jul 2026) treated as stale.
- Sealos: sealos.io pricing via androidexperto.com / mobilestalk.net
  checked 2026-09-30; startupperks.co as of 2026-10-13.
- Northflank: freetier.wiki checked 2026-12-21 (Dec 2026 card correction);
  dealfinder.top checked 2026-12-27; vpsdealhub.com verified 2026-12-11.
- HF Spaces: fastero.com read 2026-12-02, updated 2026-12-13;
  the64th.com as of 2026-12-23; stork.ai checked 2026-11-10.
- Oracle: freevpslab.com re-verified 2026-12-27; webscore.name.ng checked
  2026-12-20 (Nigeria card note); ximilo.com verified 2026-12-18.
- GCP: freetier.wiki checked 2026-12-28; fastero.com read 2026-12-03;
  ximilo.com verified 2026-12-24; indieperks.dev checked 2026-12-23.
- Fly.io: docs.fly.io/about/free-plan updated 2026-12-23;
  fastero.com checked 2026-12-14; ethioDeploy checked 2026-12-14/15.
- Zeabur: servernewshub.com (announced 2026-10-17, ends 2026-12-31);
  shutdownwatch.com checked 2026-12-27; serverspotter.com (shared cluster
  closed 2026-03-15); zeabur.com/docs free-plan page.
- Mogenius: softforja.com verified 2026-12-10/12 (no free plan, €450/mo);
  bouncewatch.com pricing as of 2026-12-03. 2GB free listings dated 2022.
- Qoddi: qoddi.com/pricing (crawled 2026-12-28); freetier.wiki checked
  2026-12-08; agentdeals.dev verified 2026-12-21.
- Bunnyshell: bunnyshell.com/pricing (14-day trial, no card, $0.007/min);
  adziq.com read 2026-12-12; wplegible.com checked Dec 2026.
- Codespaces: appstackinsider.com rates as of 2026-12-02; fruitpunch.ai
  Dec 2026; learn.larely.com Nov 2026.
- Gitpod/Ona: saasoffers.tech checked Nov 2026; ibravra.com verified
  2026-11-16 (Ona Cloud wound down 2026-10-31).
- Deta/Val Town/Deno: oxypages.com checked 2026-12-24; freevpslab.com
  checked 2026-12-05/28; flowverify.co (announcements Oct–Nov 2026).
- Cloudflare: startupcredits.fyi checked 2026-12-05; gregale.dev checked
  2026-12-03/25 (Workers Free 100k/day, 10ms CPU, Containers paid).

All terms change fast (three providers above died or paywalled within
2026). Re-verify on the official pricing/signup page at the moment of
signup, and stop if a card wall appears where this doc says none.
