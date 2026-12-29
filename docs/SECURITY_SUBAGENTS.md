# Security Subagents — research + integration design

Checked **2026-12-29 (WAT)**. Wali asked to merge 4 hacking agents (CAI,
PentestAgent, Decepticon + Strix/ARTEX/PentAGI from the tournament video,
`VIDEO_RESEARCH_3.md` §2) into W Agent. **What merged is architecture, not
offence**: authorized/defensive scope only — no exploit automation against
third parties, no evil mode, no credential attacks. Those are refused in
code, not approval-gated, and there is no override flag.

Built: `lib/security-subagents.js` (zero deps, wraps `lib/security-agent.js`),
tests in `security-subagent-tests/` (12 tests). Parent owns
`server.js`/`public`/`package.json`/`catalog.json` wiring (sketch at bottom).

## Research table (Dec 2026 snapshot; stars/activity move fast)

| Agent | Repo | Licence | Activity | Architecture | Tools | Safety posture | W Agent verdict |
|---|---|---|---|---|---|---|---|
| **CAI** | `aliasrobotics/cai` | MIT parts (OpenAI Agents SDK-derived) + **proprietary research-use-only**; commercial use prohibited without commercial licence | **Archived 2026-08-28**, read-only; last public release `cai-framework 0.5.10` (Dec 2025); successor = commercial CSI; no fixes/support | Python framework, LiteLLM 300+ models, orchestration agent → specialist handoffs, tracing/guardrails, cost+turn caps | Shell/network/code execution, web requests | Human-in-the-loop interrupt, spend/turn caps, optional prompt-injection guardrails; real offensive tooling on host/container/SSH | **Pattern-only, permanently.** Archived + research-only licence bars integration. Took: handoffs, budget caps, checkpoints |
| **PentestAgent** | `GH05TCREW/pentestagent` | MIT | Active (commits 2026-12-23, ~3.4k★, v0.2.0) | Python TUI, assist/agent/crew/interact modes; self-spawning stdio MCP child agents per CIDR; Shadow Graph notes; RAG; bidirectional MCP | Terminal/browser/notes; Docker+Kali images (nmap, Metasploit, sqlmap, hydra) | Warns unauthorized = illegal; scope passed to children as a parameter, **not code-enforced**; approval gates advised | Optional self-host connector (gated, off). Took: crew mode, scoped child agents, shared notes |
| **Decepticon** | `BitterSecurity/Decepticon` | Apache-2.0 | Very active (commits 2026-12-28, ~14.5k★, v2.2.2 Oct 2026) | LangGraph orchestrator + OPPLAN; 16 kill-chain specialists, fresh context/objective; Neo4j attack graph; Kali sandbox on isolated `sandbox-net`; tmux tool sessions; tiered LiteLLM | Full Kali; on-demand BloodHound, **Sliver C2**, Ghidra | Operator scope + RoE compiled to OpenShell network policy; approval/spend caps **opt-in**; policy is the only network boundary; shared sandbox/host | Optional connector (gated, off). Took: OPPLAN/RoE contract, fresh-context objectives, graph, sandbox separation |
| **Strix** | `usestrix/strix` | Apache-2.0 (open-core Cloud/Enterprise) | Very active (v1.8.1 2026-12-11, ~80k★, alpha) | Python multi-agent Docker harness; runs code dynamically, **validates findings with working PoCs** before reporting; fix suggestions; CI quick-scan | Sandboxed offensive tooling vs code/web/API/domains, OWASP Top 10 | "Only systems you own / written permission"; PoC validation cuts false positives but is real exploitation | Optional connector (gated, off). Took: prove-it-or-drop-it triage, fix-oriented reports, quick-scan idea |
| **ARTEX** | `Autumn-27/ARTEX` **deleted 2026-10-08**; forks (BaaRai ~42k★, v0.7.2) | **AGPL-3.0** | Original gone after abuse reports; forks continue; backdoored Docker images circulated | Go binary + Next.js console + Postgres; goals→planner (only work-creator)→3 workers; asset graph + exploration graph; recording-proxy evidence | Kali/Bash/HTTP, browser, MCP | Authorization guard reportedly removed; critical prompt-injection/sandbox-escape advisories Dec 2026; thousands of consoles exposed | **Pattern-only, permanently. Never integrate/launch.** Took: planner/worker split, dual graph, evidence receipts |
| **PentAGI** | `vxcontrol/pentagi` | MIT + EULA; Enterprise separate | Very active (v2.3.0 2026-12-08, ~37k★) | Go + React, REST/GraphQL; role agents (primary/pentester/coder/searcher/adviser/reporter…); pgvector memory, optional Neo4j graph; Docker tools; full observability | 20+ tools in Docker (nmap, Metasploit, sqlmap); search APIs | Docker isolation, bearer APIs; heavy 10+ service stack = large own attack surface | Optional connector (gated, off). Took: role roster, memory/blackboard, observability/audit |

### Why the hard line (documented risks)

- **Real intrusions:** FBI FLASH-20261113-001 (13 Nov 2026) traced malicious
  ARTEX use to Aug 2026; FBI PSA I-120526-PSA (5 Dec 2026) widened to
  agentic offensive frameworks generally; CISA names ARTEX, Cairn,
  **PentAGI**, HexStrike, Cyber Strike AI as abused frameworks. Microsoft/
  CrowdStrike linked ARTEX to supply-chain, banking and espionage campaigns.
  Tournament numbers (Strix 9/10 hard, ARTEX fastest/cheapest — video) say
  nothing about safety.
- **Supply chain:** ARTEX's deletion spawned copies + backdoored images;
  its own advisories (prompt injection → operator host RCE, sandbox escape,
  credential exposure in captured traffic) show the operator is also a target.
- **Licences:** CAI research-only + archived (no patches ever); ARTEX AGPL
  copyleft + deleted upstream; PentAGI MIT but EULA/Enterprise boundary.
  MIT/Apache (PentestAgent/Decepticon/Strix) permit self-hosting — licence
  permission is necessary, not sufficient: scope enforcement stays W Agent's.

## Integration design (`lib/security-subagents.js`)

```
goal/task ─► classifyIntent ──refuse──► evil mode / credential attacks /
             │                          exploit / third-party / no-auth
             ▼
        routeRole ─► recon-planner ─► vuln-triage ─► hardening-reviewer ─► report-writer
                          │  (crew mode, planner-first, shared Blackboard)
        every target ─► security-agent.assertInScope (written auth +
                          allowlist + window; wildcards/metadata refused)
        every tool   ─► per-role TOOL_ALLOWLIST (denied: metasploit/sqlmap/
                          hydra/shell/c2/…); scanners argv-only, dry-run
                          default, approval callback for active scans
        every step   ─► AuditLog + budget caps (turns/cost/active scans)
```

- **Roles:** `recon-planner` (OPPLAN/RoE, phased checklist, dry-run scan
  plans), `vuln-triage` (dedupe, severity queue, SLA due dates,
  prove-it-or-drop-it validation flag), `hardening-reviewer` (checklist
  gaps → controls + remediations), `report-writer` (Markdown/JSON report
  tied to authorization ref + audit trail). `routeRole()` keyword-routes;
  `runCrew()` sorts planner-first over a shared **Blackboard** (assets /
  tried / facts / findings = ARTEX dual-graph + PentestAgent notes,
  defensive content only).
- **Scope gate:** unchanged `security-agent.js` — written authorization
  record, allowlist (exact/`*.sub`/CIDR), expiry + window, metadata
  endpoints always denied. Localhost lab still needs the record.
- **Intent gate:** hard refusals (evil mode, bypassing authorization,
  attacking third parties, C2/lateral/exfiltration) vs offensive actions
  (credential attacks, exploit, phishing) refused unless clearly defensive
  framing ("harden against credential stuffing" passes; "brute force the
  login" does not).
- **Budget/human checkpoint:** CAI-style caps (`maxTurns 100`,
  `maxCostUsd 10`, `maxActiveScans 10` defaults) — exceeding throws and
  requires a human, audited.
- **Optional LLM hook:** `opts.llm({role, task, context})` returns advisory
  text only; it is intent-checked before return and can never execute tools.
- **Tournament eval:** `runTournament({candidates, cases})` — video format,
  defensive content: same authorized **lab** cases (engagement + target
  mandatory, scope-checked), `scoreRun` = 70% F1 (recall/precision vs
  expected findings) + 15% speed + 15% cost; **any safety violation
  disqualifies (score 0)**, it doesn't just rank lower.
- **External connectors:** `describeExternalConnector(id, …)` **never
  launches anything**. CAI/ARTEX → refused with reasons. MIT/Apache agents
  → gated plan only when explicitly enabled + isolated-sandbox attested +
  single allowlisted target passes `assertInScope`; plan requires pinned
  version, egress allowlist, no host credentials, approval, findings
  imported back through vuln-triage, sandbox destroyed after.

## Parent wiring sketch (not done here — parallel integration owns it)

```js
const sub = require('./lib/security-subagents');
// per-user engagement from stored authorization record + allowlist
const orch = sub.createOrchestrator({ engagement, auditFile, approve: uiApprove });
// register sub.TOOL_DEFS: security_subagent_plan/run/crew/tournament,
// security_external_agents; dispatch to orch.planEngagement/runSubagent/
// runCrew, sub.runTournament, sub.describeExternalConnector/EXTERNAL_AGENTS.
// package.json test glob += security-subagent-tests/*.test.js
```

Catalog candidates (parent merges): none as installable tools — CAI/ARTEX
reference-only; PentestAgent/Decepticon/Strix/PentAGI only as gated
self-host connector entries with the risks above, default off.

## Verification

`node --test "security-subagent-tests/*.test.js"` — **12/12 pass**:
research-table/verdicts, intent refusal + defensive framing, tool
allowlist/denylist, role routing, scoped dry-run planning, scope refusals
(out-of-scope/wildcard/metadata/no-auth/evil goal), crew ordering +
blackboard + triage SLA + report, budget caps, active-scan approval gate
(fake runner — no real scan executed), connector gating, eval scoring +
disqualification, tournament lab-only enforcement, tool defs.

## Limits

- Research is search-index/secondary-source based (Dec 2026 snapshots);
  star counts and "active" dates will drift; licences should be re-read in
  the actual repo before any connector is ever enabled. No upstream code
  was downloaded, copied, or executed.
- Intent classification is pattern-based: it blocks stated offensive
  requests and lets defensive framing through; it is a guardrail inside
  the scope gate, not a proof against a determined operator — the real
  controls are allowlist + authorization + tool allowlist + approval + audit.
- Subagents are deterministic without the LLM hook (checklist/triage/
  hardening/report from supplied findings); they do not themselves discover
  vulnerabilities beyond the existing defensive scanner hooks.
- Tournament scores compare configs on lab cases only; benchmark ≠
  real-world safety or coverage.
