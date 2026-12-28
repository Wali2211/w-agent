# Security — W Agent

- **Keys server-side only.** Provider/GitHub/Render keys live in Render env vars, never in repo, chat, or browser. `/api/providers` returns names/models/configured flags only.
- **Auth.** Single-user `AGENT_PASSWORD`, timing-safe compare, signed HttpOnly session cookie (7 days), login rate limit 10/15min/IP, chat 60/min/IP.
- **Approval gate.** All write tools (create issue/file/branch/PR, trigger deploy) pause for an in-UI Approve tap. Approval tokens are HMAC-signed with `SESSION_SECRET` and expire in 10 minutes; tampered/expired tokens are rejected. No delete tools exist in v1.
- **Least privilege.** Use a GitHub fine-grained PAT scoped to your own repos only. Rotate any key that was ever pasted into chat or a public place.
- **SSRF guard.** `web_fetch` blocks private/localhost addresses and non-http(s) schemes.
- **Headers.** CSP, X-Frame-Options DENY, nosniff, no-referrer, no-store.
- **Model risk.** Uncensored/third-party providers may log prompts; zero-log claims are provider-stated only. Never send passwords, OTPs, or banking details to the agent. Treat tool arguments proposed by the model as untrusted — read the approval card before approving.
- **Password.** Anyone with the password + URL controls your GitHub/Render through the agent. Use a strong unique password; do not share the URL publicly.
