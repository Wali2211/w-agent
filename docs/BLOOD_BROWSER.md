# Blood Browser — optional low-memory lane (v5.2)

**Blood Browser** (`context-dot-dev/blood-browser`, **MIT**) is a from-scratch
headless browser in the Blood language: one ~26 MB file, no Chromium, own
HTML/CSS/layout/JS engine, HTML/Markdown/JSON/screenshot/PDF output,
Playwright/Puppeteer via CDP, Selenium via WebDriver, and a built-in
**MCP server**. It is **not** Bloodshot (the `anomalyco/bloodshot` film
studio in the flagship panel / Media tab) — same language family, different
project. Research: `docs/VIDEO_RESEARCH_3.md` §4.

## ⚠️ Public pages only

The project itself says: **pre-alpha, several releases a day, TLS unaudited,
no security audit — keep secrets/passwords out.** Until that changes:

- ✅ Public pages: docs, articles, public listings, crawl/reader jobs.
- ❌ No logins, passwords, session cookies, tokens, banking, or anything
  behind auth. Logged-in/interactive work stays on the Chromium **browser
  fleet** (live view + takeover/handback + tabs, Fleet tab).
- It identifies itself as a bot; bot-blocked sites stay blocked. No
  audio/video playback. Linux x64/Arm64 + macOS Apple silicon only.
- Maker benchmarks (933-page crawl 29 MB vs Chromium 1,011 MB, ~4× faster)
  are the vendor's own, biggest on light pages — not reproduced here.

## Optional profile (VPS, not Render free)

Nothing is installed by default and boot never depends on it. On the Altare
4GB VPS it is a cheap reader/crawler lane beside the fleet:

```bash
# one-off public-page read (Node 20+; pin a version for repeatability)
npx -y @context-dot-dev/blood-browser markdown https://example.com

# or install the binary and point W Agent at it (Tools tab dot turns green)
# BLOOD_BROWSER_PATH=/usr/local/bin/blood-browser   # in .env
```

`docker-compose.yml` carries a commented `blood-browser` profile sketch
(Node 20 sidecar, backend network only, no published ports, read-only,
memory-capped). It is commented out on purpose: the MCP/CLI surface is
moving fast, so verify the exact subcommand against the upstream README
before enabling it, pin the version, and keep it sandboxed.

## MCP connect guide

Blood Browser ships an MCP server. W Agent's MCP client speaks
**streamable HTTP** (Connect tab → Generic MCP Server: name + URL + optional
key; tools then appear via `mcp_list_tools` / `mcp_call`, approval-gated).
So:

1. Run Blood Browser's MCP server on the VPS (exact command/flags per the
   upstream README — do not guess them; the project releases several times
   a day). If it only speaks stdio, put it behind an MCP stdio→HTTP bridge
   on the **backend network only**; never publish it publicly.
2. In W Agent: **Connect tab → Generic MCP Server** → name `blood-browser`,
   URL = the bridge/server URL on your private network, no API key unless
   your bridge sets one.
3. Verify with `mcp_list_tools` (server `blood-browser`), then call tools
   only for **public URLs** — same public-pages-only rule as above.
4. The Tools tab flagship panel shows install status (binary detected via
   `BLOOD_BROWSER_PATH` or `blood-browser` on PATH) next to Bloodshot and
   the fleet profile; `GET /api/tools` carries the same data.

## Status

Catalogued in `catalog.json` as `blood-browser` (type `tool`, tier **B**
until TLS is audited, `claim-when-ready`). Not wired into the agent runtime
as a browser replacement; the fleet remains the interactive path.
