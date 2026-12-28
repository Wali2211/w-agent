# Free VPS / hosting hunt (Dec 2026, no card, Nigeria-eligible as far as published)

Honest headline: only Oracle + GCP give true always-on free VMs, both want
a card. Everything no-card is a sleeping PaaS, shared shell, trial, or
template sandbox. W Agent is built to sleep on demand, so PaaS is fine;
cloud DB (README) fixes memory loss.

| Host | RAM | Sleep | Card | Phone verify | Nigeria | Deploy |
|---|---|---|---|---|---|---|
| **Altare Always Free** | 4GB, 1.25 cores, 15GB, 1 slot/port | regular servers no sleep; idle games hibernate | **No** | **Yes — linked phone/mobile device until first purchase** | no region list published; Wali already allocated, mobile-link blocked | template/sandbox app, SSH |
| Render Free (current) | 512MB | sleeps 15min idle, ~1min wake; 750h/mo shared | No | No | yes (in use) | GitHub auto-deploy |
| Koyeb Free | 512MB, 0.1 vCPU | scale-to-zero 1h idle | conflicting reports (GitHub signup vs card validation) | No | unverified | GitHub/Docker |
| Railway Free | 0.5GB/service, $5/mo usage | sleeps 5–10min idle | No (GitHub verify) | No | unverified | GitHub |
| Hugging Face Spaces | 2vCPU/16GB listed | sleeps ~48h idle | No | No | unverified | Docker/Gradio — BUT new compute Spaces need PRO $9/mo; free = static + 2 ZeroGPU |
| Sealos | trial 4vCPU/4GB | trial only | No | No | unverified | GitHub/Docker — **7-day trial, no free plan** |
| ClawCloud | claims $5 credit, up to 4vCPU/8GB | credit-bound | claimed no | ? | unverified, thin sources | Docker/OpenClaw templates |
| Northflank Sandbox | $20/mo resources, always-on | no sleep | **Yes** | No | — | Git/Docker |
| Serv00 | 512MB shared FreeBSD, 3GB | login every ~3–9mo | No (email only) | No | EU nodes | SSH/shared hosting, no root |
| alwaysdata Free | 256MB, 1GB | — | No | No | unverified | SSH/cron, non-commercial |
| PythonAnywhere | 512MB disk, 100 CPU-sec/day | — | No | No | unverified | Python only, outbound whitelist |
| Deno Deploy | serverless 1M req/mo | edge | restricted until card linked | No | unverified | JS/TS — **sunset Apr 2027** |
| Cloudflare Workers | 100k req/day, 10ms CPU/req | edge | No | No | yes | JS/WASM — CPU cap kills agent loop |
| Val Town | — | — | No | — | — | **shutting down 10 Jan 2027** |
| Codespaces/Gitpod | dev env | stops idle | No | No | unverified | dev only, not hosting |
| Oracle Always Free | 2 OCPU ARM/12GB, 200GB | idle reclaim risk | **Yes** | Yes | capacity scarce | full VM |
| GCP e2-micro | 1GB, US regions | always-on | **Yes** | Yes | egress 1GB/mo | full VM |

## Recommendation for parent/Wali
1. **Altare (already allocated)** — best specs by far (4GB = real Chromium
   browser + OpenHands-class tools possible). Blocker is Wali linking his
   mobile device in the Altare app. One slot only: decide SKY MD vs W Agent.
2. **Railway Free** as second attempt — no card, GitHub verify Wali already
   has, $5/mo usage; or Koyeb if card validation doesn't appear.
Account creation = parent/browser work with Wali's Gmail + Secure Vault
password (never chat). Do not create duplicate accounts to evade limits.
Sources: altare.gg help (2026-11-21), freevpslab 2026-12-25,
freetiertracker 2026-12-25, vuncloud Sep 2026, sealos.io pricing.
