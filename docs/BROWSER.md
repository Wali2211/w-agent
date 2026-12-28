# W Agent Browser Stack

Researched Dec 2026. Goal: the browser power top agents have (navigate, click,
fill, screenshot, read, download, tabs, logged-in sessions), ad/tracker
blocking like uBlock/Brave, free/open-source, running on Wali's own Altare
4GB VPS. No CAPTCHA-solving/bypass services, no credential stuffing — sites'
rules still apply; "uncensored" is about content policy, not evading access
controls.

## Comparison (Dec 2026)

| Option | What it is | License | Free / self-host | Verdict for W Agent |
|---|---|---|---|---|
| **Chromium + puppeteer-core** | Google's CDP client, Node-only, raw CDP access | Apache-2.0 (Puppeteer), BSD (Chromium) | Free, system Chromium in Docker | **CHOSEN (primary).** Already in `package.json` (v26), lightest client (~2–7% less RAM than Playwright on same Chromium), direct CDP for downloads/a11y/interception |
| Chromium + Playwright (`playwright-core`) | Microsoft, cross-browser (Chromium/Firefox/WebKit), auto-wait, a11y snapshots with refs | Apache-2.0 | Free; own browser builds ~700MB for all three | Already in `package.json` too. Better DX, heavier. Keep as alternate driver; our snapshot refs borrow its model. Not primary: we only need Chromium |
| browser-use | Python agent library: goal → LLM plans clicks (MIT, 120k+ stars); cloud ~$0.06/hr Dec 2026 | MIT (library) | Library free, needs Python + a model per step | Wrong layer/language: W Agent's own model is the planner. Its DOM/a11y perception ideas are replicated in `domText()`/`snapshot()` |
| Stagehand (Browserbase) | TS SDK mixing code + AI act/extract/observe; v4 Aug 2026 | MIT (SDK) | SDK free; hosted browsers free 1hr then $20/mo | Nice API, but adds a model call layer we already have. Skip; revisit if selector brittleness bites |
| Steel | Self-hostable browser API (Docker, Apache-2.0); cloud Launch $0+usage, $0.10/hr, 15-min session cap | Apache-2.0 | Self-host free (ports unauthenticated — firewall them) | **Best remote escape hatch.** Our `BROWSER_WS_ENDPOINT` connects to Steel/Browserless CDP unchanged if Altare RAM gets tight |
| Browserless | Hosted/self-host Puppeteer/Playwright endpoint, 30s units, free tier then ~$25/mo annual | SSPL-1.0 / commercial (not OSI open source) | Self-host image exists, license-restricted | Skip as dependency (SSPL); CDP-compatible if ever needed |
| Browserbase / Kernel / Hyperbrowser | Managed cloud browsers, $0.06–0.12/browser-hr Dec 2026 | Proprietary (HyperAgent AGPL) | Small free tiers | Paid dependency, data leaves VPS. Only as promo/free-tier overflow |
| **@ghostery/adblocker** (+`-puppeteer`) | Embeddable engine, 99% EasyList/uBlock filter compat, scriptlets | MPL-2.0 | Free | **Best adblock engine — recommended upgrade.** Not installed yet (core worker owns `package.json`); `FilterEngine` API is shaped so it can drop in |
| puppeteer-extra-plugin-adblocker | Wrapper around Ghostery engine for puppeteer-extra | MIT (plugin) | Free | Extra plugin framework for one feature; direct Ghostery or built-in engine is cleaner |
| Brave lists / uBlock lists / EasyList | Filter *data*: EasyList+EasyPrivacy, uBlock filters/badware, Peter Lowe, Brave's lists | EasyList GPL-3.0/CC-BY-SA-3.0; uBlock GPL-3.0 | Free to download at runtime | **CHOSEN data.** Downloaded at runtime + cached 24h, never bundled/redistributed in the repo |

Sources checked Dec 2026: ecorpit.com cloud-browser cost comparison (re-checked
2 Dec 2026), wetheflywheel.com agent-browser scoring (3 Nov 2026),
snapshotflow.com Playwright-vs-Puppeteer RAM benchmark (28 Oct 2026),
github.com/ghostery/adblocker. Prices move; re-verify before paying anyone.

## Chosen stack

```
Altare 4GB VPS (primary; ClawCloud dead Apr 2026, Railway paid-only)
└─ Docker (existing Dockerfile: node:20-slim + apt chromium + fonts)
   └─ lib/browser.js  BrowserManager (lazy — zero RAM until first browser tool)
      ├─ puppeteer-core ──► system Chromium (/usr/bin/chromium, CHROMIUM_PATH)
      │    ├─ per-chat BrowserContext (isolated cookies/storage/downloads)
      │    ├─ request interception ──► FilterEngine (EasyList/EasyPrivacy/
      │    │    uBlock/Peter Lowe, runtime-downloaded, 24h cache) + cosmetic CSS
      │    └─ perception: DOM text+links+controls | a11y snapshot [ref=N] | screenshot/PDF
      ├─ BROWSER_WS_ENDPOINT ──► optional remote CDP (self-hosted Steel etc.)
      └─ fallback: fetch + @mozilla/readability + jsdom (no Chromium, no JS)
```

Why not a real Brave/uBlock extension in Chromium? Headless extension loading
is fragile (MV3 service workers, `--load-extension` removed from branded
Chrome builds), and request interception gives the same network blocking with
per-chat stats and no extension RAM. Cosmetic hiding is injected CSS.
Scriptlets (`##+js`) are the one real loss — that's what Ghostery adds.

## RAM budget on 4GB (Altare)

Measured/benchmarked ranges, headless Chromium: idle browser ~150–350MB,
simple page ~300–500MB, heavy SPA/screenshot peaks ~1.0–1.4GB for one page
in worst-case benchmarks. Ad blocking *saves* RAM/bandwidth (trackers and
ad iframes never load).

| Piece | Budget |
|---|---|
| Node + W Agent core | ~200–400MB |
| Chromium base (1 browser, lazy, idle-closes after 5 min) | ~250MB |
| Per extra tab/context | ~50–150MB typical, more on heavy pages |
| Filter engine (121k rules parsed) | ~50–100MB |
| **Cap: `BROWSER_MAX_TABS=6`** (default) | worst case ~2–2.5GB, leaves OS/core headroom |

Rules: one shared browser process, contexts per chat (not a browser per
chat), tab cap enforced, idle shutdown, `blockMedia` option for
image/media/font blocking on slow/heavy pages. On 512MB hosts (Render free)
do not launch Chromium at all — `readUrl()` auto-falls back to
fetch+readability; that is what the slim Docker build is for.

## Install (Docker, existing image)

The repo `Dockerfile` already installs `chromium` + fonts and sets
`CHROMIUM_PATH=/usr/bin/chromium`, `PUPPETEER_SKIP_DOWNLOAD=true`. Core worker
only needs to (a) copy `lib/` in the app layer (`COPY lib ./lib` — currently
only `server.js catalog.json public docs` are copied) and (b) optionally add
`@ghostery/adblocker-puppeteer` later. Bare-metal Altare equivalent:

```bash
apt-get install -y chromium fonts-liberation fonts-noto-core fonts-noto-color-emoji
export CHROMIUM_PATH=/usr/bin/chromium WORKSPACE_DIR=/data
```

Env: `CHROMIUM_PATH`/`CHROME_BIN`, `BROWSER_WS_ENDPOINT` (remote CDP),
`BROWSER_MAX_TABS`, `BROWSER_ADBLOCK=0` (disable), `BROWSER_ALLOW_PRIVATE=1`
(allow LAN/localhost targets on own VPS; cloud-metadata IPs always blocked),
`BROWSER_UA`, `BROWSER_LOCALE` (default `en-NG`), `BROWSER_TZ`
(default `Africa/Lagos`).

## API for the core worker

```js
const { BrowserManager, toolDefinitions, dispatchTool, fetchReadable } = require('./lib/browser');
const browser = new BrowserManager({
  approve: async ({ action, chatId, url, detail }) => /* ask Wali in chat */ true,
});
// register toolDefinitions (14 browser_* tools, OpenAI function shape) and
// route calls:  await dispatchTool(browser, name, args, { chatId })
```

Direct methods: `status()`, `loadFilterLists()`, `openTab(chatId,url)`,
`navigate/back/reload`, `click(chatId,tabId,{selector|text|ref})`,
`fill(chatId,tabId,[{selector|name|label,value}])`, `type`, `submit`
(always approval), `pressKey`, `scroll`, `waitFor`, `evaluate`,
`screenshot` (base64 or file), `pdf`, `domText`, `snapshot` (a11y + refs),
`cookies/setCookies/clearStorage`, `waitDownload/listDownloads`,
`listTabs/closeTab/closeChat/close`, `readUrl(chatId,url,{mode})`
(Chromium → fallback). `FilterEngine` and `fetchReadable` are exported for
reuse/testing. Approval: form submit, password fill, and sensitive clicks
(pay/checkout/login/place order/…) call `approve`; with no approver they
throw `ApprovalRequiredError` (`code:'APPROVAL_REQUIRED'`) — core should
surface that as a confirm prompt, never auto-retry.

## Verified (this worker, 2026-12-29)

- `node --check lib/browser.js` ✅; `node --test "browser-tests/*.test.js"` — **7/7 pass**
  (filter syntax incl. exceptions/$options/hosts/cosmetic, seed list, SSRF
  guard, mock-page request interception, approval gate, tool dispatch,
  live fetch+readability of example.com).
- Live filter download: EasyList+EasyPrivacy+uBlock+badware+Peter Lowe →
  **121,032 rules** (154,932 parsed, 25,248 cosmetic, 1,922 exceptions,
  8,652 unsupported ignored), ~3.9s load, ~1.4ms per `shouldBlock` check.
  doubleclick/google-analytics/facebook-pixel blocked; cnn.com/example.com
  first-party assets allowed. (easylist.to truncated via this network —
  adblockplus.org mirror is primary, easylist.to fallback.)
- NOT verified: real Chromium driving (no Chromium binary in this dev
  environment; `chromiumExists:false`). First Altare/Docker run must smoke
  test open→snapshot→click→screenshot→download. Puppeteer-core v26 API used
  (`createBrowserContext`, `page.accessibility.snapshot`) checked against
  installed type definitions.

## Honest limits

- Built-in engine is a subset: no scriptlets, procedural cosmetic
  (`:has-text`), `$redirect/$csp/$removeparam`; unknown-option rules are
  dropped rather than misapplied. Ghostery upgrade closes most of this.
- Request interception disables Chromium HTTP cache; pages may reload assets.
- Cosmetic injection capped at 2,000 selectors/page.
- Headless Chromium is detectable as automation by determined sites
  (fingerprinting); we use a normal UA/viewport/locale/timezone and remove
  the `HeadlessChrome`/`webdriver` giveaways, but this is hygiene, not a
  bypass. No CAPTCHA solving: if a site challenges, surface it to Wali.
- Logged-in sessions persist only while the browser/context lives; contexts
  are in-memory (cookies not saved to disk yet). Persistent per-chat profiles
  (`userDataDir` per chat) are the next step if Wali wants stay-logged-in.
- One browser process = one crash domain; a renderer crash can kill all
  chats' tabs. Restart is lazy/automatic on next tool call.
- Downloads: captured to `$WORKSPACE_DIR/browser/downloads/<chatId>/`;
  `waitDownload` polls the directory (`.crdownload` aware).
- Filter lists are third-party data under GPL/CC-BY-SA: runtime download +
  local cache only, do not commit them to the repo.
