# W Agent v5.4.0 — UI References & Adoption Map

> Researched 2026-12-29 for Wali's request: study ChatGPT and all major AI
> UIs on GitHub + the web, then design W Agent from those patterns.
> **Patterns adopted, code/assets not copied.** Every layout below is to be
> re-implemented originally in W Agent's own code, icons, copy and mascot.
> No screenshots, logos, CSS, or components are lifted wholesale from any
> product. Commercial UIs are proprietary; open-source licenses are noted
> per project and still do not license copying their branding.

## 0. Method & honesty note

- Sources were public GitHub READMEs, docs, help/support pages, and
  third-party UI teardowns/guides found via web search (full URLs in §4).
- The live apps (ChatGPT, Claude, Gemini, Manus, Perplexity, Copilot) sit
  behind login walls; they were **not** logged into or screenshotted here.
  Their layouts are described from public guides/teardowns, not first-hand
  captures. One Manus article blocked fetching (firewall) — its search
  snippet plus corroborating guides were used instead.
- Product UIs change monthly (model-picker placement especially). Treat
  positions as "current convention", not permanent facts.

## 1. Open-source agent / chat UIs (GitHub)

### 1.1 Open WebUI — `open-webui/open-webui`
- **License:** Open WebUI License (BSD-3 + branding clause; rebranding
  above ~50 users/30 days needs permission/enterprise). Not plain MIT.
- **Layout:** ChatGPT-style left sidebar (chats, folders, pinned, search),
  central transcript, model picker at top of chat, composer bottom.
  Newer versions add a tabbed workspace beside chat: Files, Terminal,
  Artifacts preview, Browser/Desktop (computer-use) tabs.
- **Adopt as pattern:** sidebar + search + folders; multi-model picker;
  right-side tabbed workspace next to chat; per-chat tool toggles;
  voice call entry in composer; settings split user vs admin.
- **Avoid:** its scale (RAG, multi-user, LDAP/SSO, plugin marketplace) —
  far too heavy for Render free; branding-clause code reuse; settings sprawl.

### 1.2 LibreChat — `LibreChat-AI/LibreChat`
- **License:** MIT (permissive; keep notice if any code were reused — we
  are not reusing code, only patterns).
- **Layout:** ChatGPT-inspired sidebar with conversation search, presets,
  projects; endpoint/model selection switchable mid-chat; Artifacts
  (React/HTML/Mermaid) open beside chat with fullscreen preview;
  reasoning/tool activity shown inline; light/dark/system/high-contrast.
- **Adopt:** mid-chat model switching; artifact panel beside transcript;
  resumable-stream expectation (reconnect without losing reply — vital on
  flaky mobile data); message edit/branch/fork affordances; full-text
  chat search; theme modes incl. system.
- **Avoid:** Docker+Mongo+Meilisearch stack weight; enterprise auth/admin
  panel; agent marketplace complexity for a single-owner agent.

### 1.3 LobeChat / LobeHub — `lobehub/lobe-chat` (now `lobehub/lobehub`)
- **License:** LobeHub Community License (Apache-2.0-based, source-available;
  distributing a modified derivative needs a commercial license).
- **Layout:** Polished multi-provider chat; agent/assistant gallery as the
  unit of work; plugin/MCP tool library; knowledge base; TTS/STT voice;
  topics (chats) grouped under an agent; rich settings per agent/model.
- **Adopt:** "agent persona" header (mascot + name + model) as identity;
  tool/plugin list presented as tappable cards; per-agent settings sheet;
  clean empty state that teaches capabilities.
- **Avoid:** derivative-distribution license risk; marketplace/agent-group
  scope; Postgres/object-storage deployment weight.

### 1.4 NextChat (ChatGPT-Next-Web) — `ChatGPTNextWeb/NextChat`
- **License:** MIT.
- **Layout:** Minimal two-pane chat: left session list, right transcript,
  bottom composer; "masks" = saved prompt/model presets; Markdown/LaTeX/
  Mermaid rendering; artifacts + plugins; PWA, dark mode; history stored
  locally in browser; ~100 KB initial load claim in README.
- **Adopt:** **lightweight-first discipline** — tiny first paint, PWA
  installability, local-first chat cache; mask/preset idea → W Agent mode
  chips (Chat / Agent / Research / Code); session list simplicity.
- **Avoid:** local-only history as sole store (lost on device change);
  shared-access-code-only security; stale release/security lag noted in
  reviews — do not copy its MCP/auth approach.

### 1.5 OpenHands frontend / Agent Canvas — `OpenHands/OpenHands`
- **License:** MIT (per reviews of the repo).
- **Layout:** The agent-computer reference: conversation/event timeline
  (prompts, thoughts, tool calls, status) synced with right-hand panels —
  Interactive Terminal, Workspace/Changes (file tree + diff), Browser/App
  preview. Pause/stop + steer mid-run without killing the sandbox.
  Multi-session canvas cards for parallel agents.
- **Adopt:** **four synchronized views** → W Agent Computer panel tabs;
  event timeline as first-class UI (not hidden logs); pause/steer;
  file tree + diff/change view; status cards per running task.
- **Avoid:** parallel multi-container orchestration; desktop-app weight;
  assuming a persistent sandbox (Render free disk is ephemeral).

### 1.6 Manus-like clones: Kortix/Suna + OpenManus / II-Agent
- **Kortix (formerly Suna)** — source-available, Elastic License 2.0
  (not OSI open source). Manus-style: session sidebar, task input,
  suggested workflows, isolated cloud sandbox per session, output as
  reviewable change. **Adopt:** suggested-workflow chips, session =
  sandbox mental model. **Avoid:** ELv2 code reuse, multi-service setup.
- **OpenManus** — MIT, terminal-first general agent (browser/code/file
  tools, MCP). Little UI to copy; confirms tool-loop + plan pattern.
- **II-Agent** — Apache-2.0, Manus-style web app (research, slides, sites,
  docs). **Adopt:** deliverable-first result cards (file/site/slides).
  **Avoid:** assuming heavy always-on sandbox per user.

## 2. Commercial reference UIs

### 2.1 ChatGPT (OpenAI)
- **Composer:** bottom rounded card; `+` menu (files/photos/tools: search,
  image, deep research), mic = dictation, waveform = Voice Mode, send
  arrow becomes **Stop** while streaming. Enter sends, Shift+Enter newline.
- **Sidebar:** New chat, Search chats (Ctrl/Cmd+K), Library, GPTs/Projects,
  recents newest-first; profile at bottom → Settings/Personalization.
- **Model picker:** in composer on web/desktop, top of chat on mobile;
  effort/thinking levels beside model name.
- **Streaming/tools:** token streaming, collapsible thinking/tool steps,
  per-message actions (copy, read aloud, regenerate).
- **Voice:** full-screen Voice Mode, interruptible, transcript saved.
- **Empty state:** greeting + suggestion prompts; mobile: sidebar becomes
  drawer behind top-left menu icon.
- **Take:** the canonical 3-zone layout everyone already knows; send↔stop
  morph; `+` as single capability door; search-chats shortcut.

### 2.2 Claude (Anthropic)
- **Composer:** calm centered card on empty state, docks to bottom in chat;
  `+` left (attach, research, connectors/skills), **model + effort on the
  right rail**, visible before first keystroke; starter pills
  (Write/Learn/Code/…) teach jobs without opening menus.
- **Artifacts:** substantial output opens in a **right panel** beside the
  conversation (preview/code toggle, version chip) — chat = process,
  panel = product. This is the direct ancestor of W Agent's Computer panel.
- **Model picker:** outcome labels ("everyday / complex / quick") beside
  version names; effort (Low–Max) one tap away, plain-language tradeoffs.
- **Voice:** dictation transcribes *inside* the composer with confirm/cancel
  (edit before send); separate listening state with unmistakable treatment.
- **Sidebar/settings:** recents + search + Projects; account menu bottom.
- **Take:** outcome-labelled model picker; effort next to model; starter
  pills; dictation-confirm; artifacts split. Fix Claude's flaw: make
  dictation vs call icons visually distinct *before* tap.

### 2.3 Gemini (Google)
- **Composer:** pill prompt bar; `+` gathers uploads/camera/files/tools
  (image, Canvas, Deep Research); mic dictation; Live waveform button that
  morphs to send arrow once typing starts; bar expands upward as you type.
- **Model picker:** moved into prompt bar (web) / top of screen (phone in
  newer redesign) with thinking-level control; "Auto" default.
- **Sidebar:** condensed rail/drawer — search, new chat, Library, notebooks/
  Gems (collapsed by default), pinned + recent chats; settings in sidebar.
- **Voice:** Gemini Live inside the same conversation (switch voice↔text
  without losing context), camera/screen share in Live.
- **Empty state:** large greeting, suggestion chips in some versions.
- **Take:** send/Live morph saves space on small screens; Auto model
  default; collapsed secondary sections in sidebar; voice-in-same-thread.

### 2.4 Manus
- **Core pattern:** chat/progress on one side, **"Manus's Computer"** on the
  other — live view of its virtual machine: browser tabs opening/clicking,
  terminal writing/debugging code, files appearing; step-by-step task plan
  with checkmarks under/beside it.
- **Composer/start:** deliberately simple — one natural-language goal +
  optional file attach; complexity appears *after* submit as plan + activity.
- **Async:** tasks keep running server-side after tab/app closes; notify on
  completion; deliverables (docs, sheets, sites, repos) land in the session.
- **Take:** this is W Agent's north star — visible computer + plan checklist
  + delegate-and-forget + deliverable cards. **Avoid** promising Manus-grade
  persistent VMs on Render free; show honest queued/cold-start states instead.

### 2.5 Perplexity
- **Composer:** single search bar; mode selector (Search / Research / Labs)
  and Focus (Web/Academic/Social/Video…) beside it, chosen *before* typing.
- **Answer UI:** sources row above/beside answer, **numbered citations**
  inline per claim, Sources + Tasks (steps taken) tabs, related follow-up
  questions under each answer; threads + Spaces (project folders) in sidebar.
- **Take:** citation chips + sources strip for W Agent Research/God Eye
  answers; "Tasks/steps" tab = activity transparency; follow-up chips.
  **Avoid:** locking mode per thread; search-only framing (W Agent acts too).

### 2.6 Microsoft Copilot
- **Layout:** ChatGPT-like redesign — persistent collapsible left history
  sidebar, Discover entry, central chat, composer with `+` attach/screenshot.
- **Modes:** visible response-mode buttons near composer (Quick response /
  Think Deeper / Smart / Search / Study) — speed-vs-depth chosen pre-send.
- **Voice:** dictation, read-aloud per response, and Copilot Voice
  conversation (mute + X to end, transcript saved) as three distinct tiers.
- **Take:** plain-English mode buttons (not model jargon) for Wali's users;
  three-tier voice distinction; Discover/suggestions for empty state.

### 2.7 Muse-style agent UI (general)
- Task list with status, activity/tool cards with approve/deny, artifacts/
  files shared in-thread, goal tracking, and a mascot/identity presence.
- **Take:** approval cards for sensitive actions, goal/task status chips,
  deliverables pinned to the chat — trust through visible state.

## 3. Synthesis — adoption list for W Agent v5.4

| v5.4 element | Inspired by | Why it fits low-end Android + Render free |
|---|---|---|
| Left sidebar: New chat, Search chats, saved chats, pinned | ChatGPT, LibreChat, Open WebUI | Familiar; list is cheap DOM; search filters locally first, server second |
| Mobile: sidebar = swipe/button drawer, chat full-width | ChatGPT/Gemini mobile | One column = no layout thrash on TECNO-class screens |
| Top bar: mascot + name/status, call button, model picker | LobeChat persona header, Claude right-rail picker, ChatGPT mobile top picker | Identity + two highest-value actions always visible; no hover needed |
| Model picker with outcome labels + effort (Fast/Deep) | Claude labels, Copilot modes, Gemini Auto | Wali picks by job, not version numbers; Auto default saves tokens/time |
| Right Computer panel: Browser / Terminal / Files / Tools / God Eye tabs | Manus Computer, OpenHands 4 views, Claude Artifacts, Open WebUI workspace tabs | One tab rendered at a time = low memory; panel lazy-loads only when agent acts |
| Computer panel on mobile: bottom sheet / full-screen toggle | Claude artifacts split adapted | Split-screen is unusable at 360px; sheet keeps chat context one tap away |
| Advanced composer: `+` attach, mic dictation, mode chips, send↔stop | ChatGPT composer, Claude `+` split, Gemini morph, NextChat masks | Thumb-reachable; chips (Chat/Agent/Research/Code/Voice) replace settings dives |
| Attachments preview inside composer (chips + thumb) | Claude in-card preview | Confirm before upload burns data; compress images client-side |
| Dictation with confirm; call = separate overlay | Claude confirm step, ChatGPT/Gemini/Copilot voice tiers | Prevents accidental sends; overlay = big targets, mute/end, live transcript |
| Voice overlay: mascot orb, listening/speaking states, transcript | ChatGPT Voice, Gemini Live, Claude listening state | CSS/canvas orb only — no video; works with screen dimmed |
| Activity/tool cards inline (plan checklist, tool name, status, expandable output) | Manus plan, OpenHands timeline, Perplexity Tasks | Collapsed by default = cheap; expand on tap; builds trust without log spam |
| Approval cards for sensitive actions | Muse-style, OpenHands steer/pause | Prevents costly/destructive runs on free-tier quota |
| Citations + sources strip in Research/God Eye answers | Perplexity | Verifiable answers; favicon+title chips, no heavy embeds |
| Empty state: greeting, mascot, suggestion chips/workflows | Claude starter pills, Kortix workflows, Copilot Discover | Teaches agent powers in one screen; chips are static HTML |
| Settings sheet: theme, voice, model defaults, memory, keys status | LibreChat themes, ChatGPT profile→settings | One sheet, no admin sprawl; dark+light+system via CSS variables |
| Dark + light themes, system default | LibreChat, NextChat, all commercial apps | CSS variables only — zero extra assets; OLED-friendly dark saves battery |
| Resumable streaming + honest cold-start/queued states | LibreChat resumable streams, Manus async | Render free sleeps/restarts; reconnect + "waking up…" beats a dead spinner |
| Deliverable cards (file/site/report) pinned in chat | Manus deliverables, II-Agent, Claude Artifacts | Download/open without hunting Files tab; survives panel close |
| Lightweight PWA shell, local chat cache | NextChat (~100 KB, PWA, local history) | Fast on 3G/low RAM; cache-first shell, server remains source of truth |

**Explicit non-goals (avoid list):** multi-user/admin/SSO (Open WebUI/
LibreChat), plugin marketplaces (LobeChat), parallel containers
(OpenHands), persistent per-user VMs (Manus), heavy RAG/vector stacks,
hover-only controls, split-screen on phones, autoplay media, and any
copied branding, icons, screenshots, or code from the above.

## 4. Sources actually consulted

Open-source (GitHub + reviews of repos/licenses):
- https://github.com/open-webui/open-webui
- https://github.com/LibreChat-AI/LibreChat
- https://selfhostmap.com/apps/lobehub/ · https://reveneau.com/open-source/lobehub
- https://selfhostmap.com/apps/nextchat/ · https://www.promptquorum.com/local-llms/nextchat-review
- https://learn.agenticoutputs.com/course-terminal-agents/day-3-openhands/the-web-ui-and-agent-canvas.html
- https://termdex.dev/tools/openhands
- https://repoquarry.dev/guides/self-hosted-ai-agents (Kortix/Suna, OpenManus, II-Agent licenses)
- https://enlisted.directory/tools/suna

Commercial (public guides/teardowns/support — apps themselves login-walled):
- ChatGPT: https://visionaryread.com/chatgpt/interface/ ·
  https://platform.dev-2.zdnet.com/article/how-to-use-chatgpt-ai-chatbot-beginners-guide/
- Claude: https://aiuxplayground.com/teardowns/claude/composer ·
  https://www.codesyllabus.com/courses/claude/fundamentals/claude-interface-tour
- Gemini: https://www.geeky-gadgets.com/google-gemini-redesign-2026/ ·
  https://techpp.app/explained/gemini-app-icons-symbols ·
  https://9to5google.com/2025/10/23/gemini-model-switcher-redesign/
- Manus: https://www.taskade.com/blog/manus-ai-review ·
  https://www.switchtools.io/tool/manus-ai ·
  https://meshworld.in/blog/ai/agents/manus-ai/mastery-guide/
  (one further Manus article was firewall-blocked on fetch; snippet only)
- Perplexity: https://www.wikipediahow.com/how-to-use-perplexity-ai/ ·
  https://smarterseo.com/learn/ai-search-visibility/perplexity-ai-search-engine
- Copilot: https://support.microsoft.com/en-au/microsoft-365-copilot/get-started-with-voice-features-in-microsoft-365-copilot ·
  https://www.itechguides.com/microsoft-updates-copilot-with-chatgpt-like-interface-what-the-mode-buttons-do/

## 5. License summary (patterns only — no code/assets copied)

- MIT: LibreChat, NextChat, OpenHands, OpenManus.
- Apache-2.0: II-Agent. Elastic License 2.0 (source-available): Kortix/Suna.
- Custom/source-available with conditions: Open WebUI (branding clause),
  LobeChat/LobeHub (derivative distribution needs commercial license).
- Proprietary: ChatGPT, Claude, Gemini, Manus, Perplexity, Copilot, Muse.
- W Agent v5.4 adopts interaction **patterns** (sidebar, composer, computer
  panel, activity cards) with original implementation, copy, icons and
  mascot. If any library code is ever vendored, its license + notice must
  be recorded here first.
