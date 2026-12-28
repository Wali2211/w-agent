# Research — how people build uncensored agents (GitHub + YouTube, Dec 2026)

Core lesson everywhere: **refusals come from the model, not the harness.**
Keep the same agent/tools, swap in an abliterated model behind an
OpenAI-compatible endpoint, and the agent becomes uncensored. W Agent does
exactly that, zero-dependency, sized for Render free 512MB.

## Agent harnesses studied (patterns borrowed, no code copied)
| Project | License | Pattern taken | Why not installed whole |
|---|---|---|---|
| OpenHands / Agent Canvas (github.com/All-Hands-AI/OpenHands) | MIT | web control center, Docker sandbox, GitHub/webhook automations, any model via LiteLLM | heavy: Node24+uv/Docker, local models want 24GB VRAM — not 512MB |
| Goose (aaif-goose) | Apache-2.0 | MCP-first extensions (70+), recipes, scheduler, subagents, OpenAI-compatible custom provider | desktop/CLI Rust app, no phone web UI |
| Agent Zero | MIT | agent gets own Linux computer, browser+desktop, snapshots | Docker + desktop = RAM heavy |
| Hermes Agent (Nous) | MIT | memory that learns skills, lives in Telegram/Discord/WhatsApp/email | Python stack; patterns (memory+messaging) adopted instead |
| OpenCode | MIT | terminal agent, permission rules, 75+ providers, MCP | terminal-first; permission/approval pattern adopted |
| SillyTavern / RisuAI | AGPL-3.0 / GPL-3.0 | character/skill packs, BYOK frontends, PWA | roleplay-first; skill-pack idea adopted as prompt plugins |
| LibreChat / Open WebUI | MIT / custom | agents + MCP + code interpreter + multi-provider UI | MongoDB/multi-container; too heavy for free tier |
| DeepSeek Harness | MIT | custom provider + MCP (Playwright/Firecrawl) in videos | desktop harness |

## MCP catalog
- Official reference servers (modelcontextprotocol/servers, Apache-2.0 new /
  MIT old): Fetch, Filesystem, Git, Memory (knowledge graph),
  Sequential Thinking, Time, Everything. Reference quality, stdio-first —
  W Agent implements a streamable-HTTP MCP client instead of bundling them.
- GitHub MCP (github/github-mcp-server, MIT): hosted
  https://api.githubcopilot.com/mcp/ — in plugin gallery.
- Context7 (upstash/context7, MIT): hosted docs MCP — in gallery.
- Catalogs: MCP Registry (registry.modelcontextprotocol.io),
  punkpeye/awesome-mcp-servers, ateymoori/awesome-ai-agent-tools (CC0),
  FlicLabs/awesome-mcp-and-skills (MIT), jyjyxt/awesome-agent-extensions (MIT).
  Rule: listing ≠ security review; read source + permissions first.

## Uncensored packages evaluated
Included (lightweight / zero-dep compatible):
- OpenAI-compatible abliterated provider APIs (12, see README) — no SDK needed.
- Pollinations classic image API (MIT project) — keyless image generation.
- MCP streamable-HTTP client (own implementation, JSON-RPC).
- Prompt/skill packs (Sequential Thinking, Deep Research) as plugins.
Rejected honestly:
- Local abliterated weights (Ollama/LM Studio): 27B ≈ 18–22GB RAM; even 4B
  heretic wants GPU for agent speed. Phone/Render-free cannot host.
- Playwright/Chromium browser MCP: RAM spike on 512MB (see README).
- Heretic/abliteration tooling: GPU weight surgery, not runtime.
- CommentLLM/SilkCompute paid abliterated APIs: good, but paid; free trial
  providers above cover the same models. Add via Custom provider if bought.
- n8n/Dify: fair-code, not OSI; heavy.

## YouTube (checked Dec 2026)
- "Abliterated AI. This Local AI Can't Say No." — 3 levels: API / local
  Ollama+Hermes (32GB Mac) / always-on server. https://www.youtube.com/watch?v=gpLBSjnWNdI
- "Abliterated Agent Tutorial" — Heretic + Goose + RunPod GPU, real costs
  ($1.22–3/hr). https://www.youtube.com/watch?v=uSPJP25y1Pc
- "I Built INSANE Uncensored AI Trading Bots" — Abliteration.ai GLM-5.3
  abliterated + DeepSeek Harness + MCP tools; not fully free.
  https://www.youtube.com/watch?v=Bytpmxe8OLY
- Mark Kashef uncensored AI three ways (hosted / RunPod / local),
  DeepSeek Harness + Playwright/Firecrawl MCP.
  https://www.youtube.com/watch?v=LYYs_jIFPZ4 (via fakenerd.ai summary)
- INEMA free kit (PT): abliterated + harness, verify text/tools/image
  separately, watchdog stops idle GPU. https://inematds.github.io/ia-sem-censura-defensiva/guia/en/
Takeaway: videos assume paid GPU/VPS or big-RAM local. Free-phone route =
hosted abliterated APIs + lightweight harness (this app) + free cloud DB.
