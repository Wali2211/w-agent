# W Agent v2 by Muhammed Wali

Private, mobile-first task agent. **Uncensored/abliterated models only** in the
default chain (filtered OpenRouter/Groq are quarantined off unless
`ALLOW_FILTERED=1`). Browser-lite, code sandbox, file workspace, plan board,
GitHub + Render management with approval gates. Zero npm dependencies, sleeps
on demand on Render free (no keep-alive; protects shared free hours).

## Get free uncensored API keys (verified 2026-12-28, official pages)

Set keys ONLY in Render dashboard → w-agent → Environment. Never in chat/repo.
Fallback order = table order; add as many as you can — quotas stack.

| # | Provider | Where / signup | Free allowance | Base URL | Models in app | Env var |
|---|----------|----------------|---------------|----------|---------------|---------|
| 1 | Inferway | inferway.ai → sign up (18+, no card) → Console (Default key shown once, `inferway_live_…`) → set key spend limit "Free tier only" | 1.5M tokens/day Qwen4 Uncensored (was 2M; 20M Xmas claim by Dec 31, valid 30d) | `https://api.inferway.ai/v1` | `qwen/qwen4-35b-a3b-uncensored`, `inferway/qwen3.8-27b-uncensored` | `INFERWAY_API_KEY` |
| 2 | UncensoredLabs | uncensoredlabs.dev → email signup / anonymous key → create key | `:free` models 10 RPM limited-time + $0.10 credit | `https://uncensoredlabs.dev/v1` | `qwen4-35b-a3b-abliterated:free`, `mistral-5-nano-abliterated:free`, `muse-glimmer-1.5-abliterated:free` | `UNCENSOREDLABS_API_KEY` |
| 3 | AnonRouter | anonrouter.ai → sign up (anonymous ok) → Privacy → Free models (enable + consent) → API keys → create | Free router capacity, no daily number published | `https://api.anonrouter.ai/v1` | `anonrouter/free`, `qwen/qwen4-35b-a3b-uncensored:free` | `ANONROUTER_API_KEY` |
| 4 | UNRESTRICT | unrestrict.me → signup (16-digit account number, no email — SAVE IT) → account page → create key `ur_live_…` | Qwen4 Abliterated $0/token 20 RPM claimed; other models prepaid crypto | `https://unrestrict.me/v1` | `Unrestrict Qwen4 35B Abliterated`, `Unrestrict DeepSeek 1214` | `UNRESTRICT_API_KEY` |
| 5 | Unlid | unlid.ai/signup → email account → open Playground once (background check) → create key `ul-…` | 15 req/day DeepSeek Abliterated (16K ctx/1K out, 6 RPM) | `https://api.unlid.ai/v1` | `deepseek-v4.1-flash-abliterated:free` | `UNLID_API_KEY` |
| 6 | Abliterator | abliterator.ai → **sign up with Google** → /keys → create key | $2 credit, 24h only, one per person, limited per day | `https://abliterator.ai/v1` | `deepseek-v4.1-flash-abliterated`, `kimi-k3.1-pro-abliterated` | `ABLITERATOR_API_KEY` |
| 7 | Kitani | kitani.ai → account + verify email → create key | 200 req/day, 20/min — ⚠ free prompts sent to OpenAI policy check first | `https://api.kitani.ai/v1` | `qwen/qwen4-35b-a3b-abliterated` etc. | `KITANI_API_KEY` |
| 8 | BF16 | bf16.ai → sign up + verify email → create key | $0.20 trial credit / 30 days, no card | `https://api.bf16.ai/v1` | `deepseek/deepseek-v4.1-flash-uncensored`, `moonshotai/kimi-k3.1-pro-uncensored`, `zai-org/glm-5.3-uncensored` | `BF16_API_KEY` |
| 9 | Abliteration.ai | abliteration.ai → account → console → create key | $1 one-time free preview credit | `https://api.abliteration.ai/v1` | `abliterated-model-large-v2`, `abliterated-model` | `ABLITERATION_API_KEY` |
| 10 | Oathbreaker | oathbreaker.ai → account → console → create first key | $0.10 starter credit, no card | `https://oathbreaker.ai/v1` | `oathbreaker-qwen4-35b-a3b`, `oathbreaker-deepseek-v4.1-flash-1214`, `oathbreaker-glm-5.3-flash` | `OATHBREAKER_API_KEY` |
| 11 | AbliteratedLLM | abliteratedllm.dev/start → proof-of-work account (16-digit number) → claim $0.50 trial (no VPN/datacenter/Tor, 1 per network/30d) → create key | $0.50 trial | `https://api.abliteratedllm.dev/v1` | `glm-5.3-flash-abliterated`, `kimi-k3.1-pro-abliterated` | `ABLITERATEDLLM_API_KEY` |
| 12 | AblitModels | ablitmodels.com → account → create key | Free trial credit on new keys (amount unstated) | `https://ablitmodels.com/v1` | `glm-5.3-flash-uncensored`, `deepseek-v4.1-flash-1017-abliterated` | `ABLITMODELS_API_KEY` |

Tool calling: documented for UncensoredLabs, Oathbreaker (128 tools),
AbliteratedLLM, Unlid (per-model `supports_tools`); others OpenAI-compatible —
app falls back to JSON tool protocol if native tools error.
Quotas/terms change fast; Nigeria eligibility untested for several.
Never use leaked/shared keys or duplicate accounts to evade limits.

## Account tools
- `GITHUB_TOKEN`: GitHub → Settings → Developer settings → Fine-grained PAT,
  only your repos, Contents/Issues/PRs read-write.
- `RENDER_API_KEY`: Render dashboard → Account Settings → API Keys.
- `AGENT_PASSWORD`: your login password. `SESSION_SECRET`: auto-generated.

## What it does
- **Task mode**: plan/todo board (`update_plan`), up to 25 steps, progress timeline.
- **Browser-lite**: `browser_search` (DuckDuckGo), `browser_open`
  (fetch + readability extraction + link list), `browser_follow`.
  Full Chromium rejected: Render free 512MB — Playwright/sparticuz would spike
  RAM and cold starts; no JS-rendered pages, no screenshots, no form POST.
- **Workspace**: file_write/read/list, zip download (ephemeral — wiped on restart).
- **Code**: run_code JS/Python, 10s timeout, secrets stripped from env,
  approval on first run per session; shell_lite allowlist only.
- **Memory notes + reminders** (session/ephemeral), calculator, time.
- **GitHub/Render**: read freely; every write/deploy needs Approve tap.
  No delete tools.
- **UI**: SSE streaming, provider health dots + quota hints + UNCENSORED
  badges, voice input (Web Speech), TTS, image attach for vision models,
  themes, shortcuts (Ctrl+K, Ctrl+1..5), PWA install.

## Run / deploy
`node server.js` (Node ≥18, no install). Render: blueprint `render.yaml`,
free web service, health `/healthz`. Cold start ~30–60s after idle.

## Limits (honest)
Free quotas are small/volatile; 35B abliterated models are weaker agents than
frontier; workspace/memory vanish on restart; reminders fire only while tab
open; browser-lite can't do JS sites/logins.
