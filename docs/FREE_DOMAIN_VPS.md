# Free VPS + free domain, no card / no top-up (checked 2026-12-28, terms change)
## Free domain/subdomain (legitimate)
- **DuckDNS** duckdns.org — free subdomains, dynamic DNS, Google/GitHub login. Best for VPS.
- **is-a.dev** — free developer subdomain via GitHub PR (review wait).
- **EU.org** — free domains, manual approval (slow).
- **Render subdomain** w-agent.onrender.com — already free, zero setup.
- **js.org / GitHub Pages** — static only.
- Avoid "free domain" sites demanding card/top-up or crypto — scam pattern.
## Free VPS/hosting no card
- **Altare 4GB** — allocated to Wali, mobile-device link blocked; one slot (SKY MD vs W Agent).
- **Railway Free** — GitHub verify, small monthly credit; check current terms.
- **Hugging Face Spaces** — compute now PRO-gated for new Docker Spaces (check).
- **Koyeb / Northflank / Oracle / GCP** — card reports; excluded by no-card rule.
- **Sealos** — 7-day trial only. **Serv00 / alwaysdata** — free shared hosting, limited.
- **Deno Deploy / Cloudflare Workers / Val Town** — serverless, not Docker/VPS; sunset dates noted in FREE_VPS.md.
Signup itself needs Wali's Gmail + Secure Vault password via browser; never chat.
## Deploy full stack on VPS
```
git clone https://github.com/Wali2211/w-agent && cd w-agent
cp .env.example .env  # fill keys on server only
docker build -f Dockerfile.full -t w-agent-full .
docker run -d --restart unless-stopped -p 3000:3000 --env-file .env -v wagent-data:/data w-agent-full
# DuckDNS subdomain -> VPS IP, then Caddy/Nginx reverse proxy + HTTPS
```
