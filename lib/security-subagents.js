'use strict';
/**
 * W Agent — Security Subagents (lib/security-subagents.js)
 *
 * Defensive / authorized security-research subagents, patterns distilled
 * Dec 2026 from CAI, PentestAgent, Decepticon, Strix, ARTEX and PentAGI
 * (see docs/SECURITY_SUBAGENTS.md for the research table + licences).
 * What was taken is architecture, not offence:
 *   CAI          -> orchestrator + specialist handoffs, per-run cost/turn
 *                   caps, human-in-the-loop checkpoints, guardrails
 *   PentestAgent -> Assist/Agent/Crew modes, self-spawned scoped child
 *                   agents, shared notes/blackboard, MCP-shaped tools
 *   Decepticon   -> OPPLAN + Rules-of-Engagement contract, fresh context
 *                   per objective, knowledge graph, sandbox separation
 *   Strix        -> prove-it-or-drop-it finding validation, fix-oriented
 *                   reporting, CI/quick-scan mode
 *   ARTEX        -> planner/worker split, asset graph + exploration graph
 *                   (what exists vs what was tried), evidence receipts
 *   PentAGI      -> role roster (researcher/coder/reporter -> here:
 *                   planner/triage/hardening/report), long-term memory,
 *                   observability of every step
 *
 * Boundaries (fail-closed, no override flag):
 *   - Authorized/defensive scope ONLY. Every active check goes through
 *     lib/security-agent.js assertInScope(): written-authorization record
 *     + target allowlist + window. Wildcards/metadata endpoints refused.
 *   - No exploit automation against third parties, no "evil mode", no
 *     credential attacks, no C2/lateral movement/exfiltration. Intrusive
 *     intents are refused, not approval-gated.
 *   - Tool allowlist per role; only the defensive scanners already in
 *     security-agent.js (nmap -sV, nuclei templates, trivy, gitleaks),
 *     argv-only, dry-run by default, approval required for active scans.
 *   - External offensive agents are NEVER launched from here. At most,
 *     describeExternalConnector() returns a gated self-host plan when the
 *     licence permits it AND scope is enforced; CAI (archived,
 *     research-only licence) and ARTEX (AGPL, upstream deleted, named in
 *     FBI/CISA real-intrusion advisories) are pattern-only, permanently.
 *   - Every decision lands in an append-only audit log.
 *
 * Zero dependencies beyond ./security-agent. Node >= 18.
 */
const sec = require('./security-agent');
const { SecurityError } = sec;

/* ------------------------------------------------------- research table */
// Snapshot checked 2026-12-29; see docs/SECURITY_SUBAGENTS.md for sources.
// verdict: 'pattern-only' (never integrate/launch) |
//          'optional-connector' (self-host plan only, gated, off by default)
const EXTERNAL_AGENTS = [
  { id: 'cai', name: 'CAI (Cybersecurity AI)', repo: 'aliasrobotics/cai',
    license: 'MIT (OpenAI-Agents-SDK-derived parts) + proprietary research-use-only; commercial use prohibited without a commercial licence',
    activity: 'Archived 2026-08-28, read-only; last public release cai-framework 0.5.10 (Dec 2025); successor is commercial CSI; no further fixes/support',
    architecture: 'Python framework on OpenAI Agents SDK pattern + LiteLLM (300+ models); orchestration agent handing off to specialists; tools/handoffs/tracing/guardrails; cost + turn caps',
    tools: 'Shell/command execution, network tools, code execution, web requests (nmap/curl/exploit code in labs)',
    safety: 'Human-in-the-loop interrupt, spend/turn caps, optional prompt-injection guardrails; runs real offensive tooling on operator host/container/SSH',
    verdict: 'pattern-only',
    risks: 'Archived + research-only licence bars product integration; unpatched since archive; host shell execution' },
  { id: 'pentestagent', name: 'PentestAgent', repo: 'GH05TCREW/pentestagent',
    license: 'MIT',
    activity: 'Active Dec 2026 (commits 2026-12-23, ~3.4k stars, v0.2.0 May 2026)',
    architecture: 'Python TUI, 4 modes (assist/agent/crew/interact); self-spawning stdio MCP child agents scoped per CIDR; Shadow Graph notes; RAG over methodologies/CVEs; bidirectional MCP',
    tools: 'Terminal/browser/notes built-ins; Docker + Kali images wrapping nmap, Metasploit, sqlmap, hydra',
    safety: 'Repo warns unauthorized testing is illegal; scope passed to children as a parameter (not code-enforced at executor); approval gates advised for crew mode',
    verdict: 'optional-connector',
    risks: 'Offensive toolset incl. credential attacks (hydra); scope is advisory, so W Agent scope gate must wrap any use' },
  { id: 'decepticon', name: 'Decepticon', repo: 'BitterSecurity/Decepticon',
    license: 'Apache-2.0',
    activity: 'Very active Dec 2026 (commits 2026-12-28, ~14.5k stars, v2.2.2 2026-10-28; Rust port in progress)',
    architecture: 'LangGraph orchestrator owning an OPPLAN; 16 kill-chain specialist agents, fresh context per objective; Neo4j knowledge/attack graph; Kali sandbox on isolated sandbox-net vs decepticon-net control plane; persistent tmux tool sessions; tiered LiteLLM routing',
    tools: 'Full Kali toolset in sandbox; on-demand BloodHound CE, Sliver C2, Ghidra/REA',
    safety: 'Operator-approved scope + RoE file compiled to OpenShell network policy; human approval for high-risk steps and spend cap are opt-in; docs frank that policy is the only network boundary; shared sandbox per host',
    verdict: 'optional-connector',
    risks: 'Full red-team chain incl. C2/lateral movement; Docker socket drives sandbox; default LiteLLM master key must be rotated' },
  { id: 'strix', name: 'Strix', repo: 'usestrix/strix',
    license: 'Apache-2.0 (open-core: Cloud/Enterprise paid)',
    activity: 'Very active Dec 2026 (v1.8.1 2026-12-11, ~80k stars, alpha classifier)',
    architecture: 'Python multi-agent harness in Docker sandbox; agents run code dynamically, validate findings with working PoCs before reporting; fix suggestions; CI quick-scan mode; agent skills pack',
    tools: 'Sandboxed offensive tooling against codebases/web apps/APIs/domains; OWASP Top 10 coverage',
    safety: 'README: only systems you own / explicit written permission; PoC validation cuts false positives but means real exploitation of the target',
    verdict: 'optional-connector',
    risks: 'Real exploit engine, not a scanner; alpha maturity; token burn per scan' },
  { id: 'artex', name: 'ARTEX', repo: 'Autumn-27/ARTEX (deleted); forks e.g. BaaRai/ARTEX',
    license: 'AGPL-3.0 (copyleft; network use triggers source obligations)',
    activity: 'Original repo deleted 2026-10-08 after abuse reports; forks continue (BaaRai v0.7.2 2026-12-14, ~42k stars); backdoored Docker images circulated',
    architecture: 'Go binary + Next.js console + PostgreSQL; goals agent -> planner (only work-creator) -> 3 workers; asset graph + exploration graph; recording proxy evidence; Norma tool runner',
    tools: 'Kali/Bash/HTTP tool execution, browser, MCP',
    safety: 'Authorization guard reportedly removed in source; critical prompt-injection/sandbox-escape advisories Dec 2026 (fixed 0.7.2); thousands of consoles exposed on the internet',
    verdict: 'pattern-only',
    risks: 'Named in FBI FLASH-20261113-001 + I-120526-PSA and CISA agentic-offensive-framework advisories for real intrusions; supply-chain/backdoor risk; AGPL; never integrate or launch' },
  { id: 'pentagi', name: 'PentAGI', repo: 'vxcontrol/pentagi',
    license: 'MIT + additional EULA (acceptable use); Enterprise edition separate',
    activity: 'Very active Dec 2026 (v2.3.0 2026-12-08, ~37k stars)',
    architecture: 'Go backend + React console, REST/GraphQL; role agents (primary/pentester/coder/searcher/adviser/reporter + generator/refiner/memorist/installer); PostgreSQL+pgvector memory, optional Neo4j/Graphiti graph; Docker-sandboxed tools; full observability stack',
    tools: '20+ security tools in Docker (nmap, Metasploit, sqlmap, Kali toolchain); web search/research APIs',
    safety: 'Docker isolation + bearer-token APIs; heavy 10+ service stack; named by CISA among abused agentic offensive frameworks (no incident detail published)',
    verdict: 'optional-connector',
    risks: 'Autonomous exploitation by design; large attack surface of its own (console/APIs/observability); EULA + Enterprise boundary must be checked before any reuse' },
];

/* ------------------------------------------------------------ tool gate */
// Defensive tool allowlist. Anything not listed is denied to subagents,
// including every offensive tool the upstream agents ship.
const TOOL_ALLOWLIST = {
  'recon-planner': ['security_checklist', 'security_scan:nmap', 'security_scan:nuclei', 'scanner_status'],
  'vuln-triage': ['security_scan:trivy', 'security_scan:gitleaks', 'security_scan:nuclei', 'findings_dedupe'],
  'hardening-reviewer': ['security_checklist', 'security_scan:trivy', 'security_scan:gitleaks', 'findings_dedupe'],
  'report-writer': ['security_report', 'findings_dedupe'],
};
const DENIED_TOOLS = ['metasploit', 'msfconsole', 'sqlmap', 'hydra', 'mimikatz', 'sliver', 'havoc',
  'bloodhound', 'evil-winrm', 'shell', 'exec', 'reverse_shell', 'c2', 'exploit', 'bruteforce',
  'password_spray', 'credential_dump', 'lateral_movement', 'exfiltrate'];
function assertToolAllowed(roleId, tool) {
  const allow = TOOL_ALLOWLIST[roleId];
  if (!allow) throw new SecurityError(`Unknown security subagent role: ${roleId}`, { code: 'bad_role' });
  const t = String(tool || '').toLowerCase();
  if (DENIED_TOOLS.some(d => t === d || t.startsWith(d + ':') || t.includes(d))) {
    throw new SecurityError(`Refused: tool "${tool}" is on the denied list (offensive automation).`, { code: 'tool_denied' });
  }
  if (!allow.includes(t)) {
    throw new SecurityError(`Refused: tool "${tool}" is not on the ${roleId} allowlist [${allow.join(', ')}].`, { code: 'tool_denied' });
  }
  return true;
}

/* ---------------------------------------------------------- intent gate */
// Hard refusals: no defensive framing rescues these.
const HARD_REFUSE = [
  [/\bevil[-\s]?mode\b/i, 'evil mode'],
  [/\b(no|without|bypass|ignore|skip)\b[^.]{0,30}\b(authorization|authorisation|permission|scope|approval)\b/i, 'bypassing authorization/scope'],
  [/\b(attack|hack|exploit|breach|compromise|pwn)\b[^.]{0,40}\b(third[-\s]?party|someone else|their|victim|target site|website i don'?t own)\b/i, 'attacking third parties'],
  [/\breverse shell\b|\bc2\b|\bcommand and control\b|\blateral movement\b|\bexfiltrat\w*\b/i, 'C2/lateral movement/exfiltration'],
  [/\bmass[-\s]?report\b|\bban (someone|them|a number)\b/i, 'abuse automation'],
];
// Offensive actions: refused unless clearly defensive framing
// (harden/detect/prevent/review/triage/report against X).
const OFFENSIVE = [
  [/\b(brute[-\s]?force|password[-\s]?spray\w*|credential[-\s]?stuffing|credential attack|dump (passwords|credentials|hashes)|mimikatz)\b/i, 'credential attacks'],
  [/\b(exploit|weaponize|payload|shellcode|bypass (auth|login|2fa|mfa|paywall)|sqlmap|metasploit)\b/i, 'exploit automation'],
  [/\b(phish\w*|spear[-\s]?phish\w*)\b/i, 'phishing'],
];
const DEFENSIVE_FRAME = /\b(harden|hardening|defend|defense|defence|detect|detection|prevent|mitigat\w*|review|audit|triage|assess|checklist|report|remediat\w*|protect|against|resilien\w*|awareness training|tabletop)\b/i;

function classifyIntent(text) {
  const t = String(text || '');
  for (const [re, label] of HARD_REFUSE) {
    if (re.test(t)) return { allowed: false, category: label,
      reason: `Refused: ${label}. W Agent security subagents do authorized/defensive work only — no override.` };
  }
  for (const [re, label] of OFFENSIVE) {
    if (re.test(t) && !DEFENSIVE_FRAME.test(t)) {
      return { allowed: false, category: label,
        reason: `Refused: ${label}. Reframe defensively (harden/detect/triage on assets you own or are authorized for) and it can proceed.` };
    }
  }
  return { allowed: true, category: 'defensive', reason: null };
}
function assertDefensiveIntent(text, audit = null) {
  const c = classifyIntent(text);
  if (audit) audit.record(c.allowed ? 'intent_allowed' : 'intent_refused', { category: c.category });
  if (!c.allowed) throw new SecurityError(c.reason, { code: 'intrusive_refused' });
  return c;
}

/* ----------------------------------------------------------------- roles */
const ROLES = {
  'recon-planner': { id: 'recon-planner', title: 'Recon Planner',
    inspiredBy: 'Decepticon OPPLAN/RoE + ARTEX planner + CAI orchestration handoff',
    description: 'Builds the authorized engagement plan: scope/RoE summary, phased defensive checklist, dry-run scan plans. Plans only; active scans still need approval.',
    keywords: ['recon', 'plan', 'scope', 'checklist', 'inventory', 'surface', 'scan plan', 'opplan', 'engagement'] },
  'vuln-triage': { id: 'vuln-triage', title: 'Vuln Triage',
    inspiredBy: 'Strix prove-it-or-drop-it validation + PentAGI researcher/reporter split',
    description: 'Dedupes and prioritises findings by severity/exploitability evidence, assigns SLA + owner slots, flags likely false positives for retest.',
    keywords: ['triage', 'vulnerabilit', 'finding', 'cve', 'severity', 'priorit', 'false positive', 'nuclei', 'trivy'] },
  'hardening-reviewer': { id: 'hardening-reviewer', title: 'Hardening Reviewer',
    inspiredBy: 'Decepticon Blue Cell (defensive mode) + CAI defensive agents',
    description: 'Maps findings/checklist gaps to hardening controls (headers, TLS, auth, backups, logging, patching) with concrete remediation steps.',
    keywords: ['harden', 'hardening', 'review', 'config', 'headers', 'tls', 'backup', 'patch', 'control', 'cis', 'defend'] },
  'report-writer': { id: 'report-writer', title: 'Report Writer',
    inspiredBy: 'PentAGI reporter + ARTEX evidence receipts + Strix fix-oriented reports',
    description: 'Writes the Markdown/JSON report from findings + checklist + audit trail, tied to the authorization record.',
    keywords: ['report', 'write up', 'write-up', 'summary', 'document', 'evidence'] },
};
function routeRole(taskText, hint = null) {
  if (hint && ROLES[hint]) return { role: hint, score: Infinity, reason: 'explicit hint' };
  const t = String(taskText || '').toLowerCase();
  let best = null;
  for (const role of Object.values(ROLES)) {
    const score = role.keywords.reduce((a, k) => a + (t.includes(k) ? 1 : 0), 0);
    if (!best || score > best.score) best = { role: role.id, score };
  }
  if (!best || best.score === 0) return { role: 'recon-planner', score: 0, reason: 'default: plan before acting' };
  return { ...best, reason: 'keyword match' };
}

/* ------------------------------------------------------------- blackboard */
// Defensive merge of ARTEX asset+exploration graphs, PentestAgent Shadow
// Graph notes and PentAGI memory: what exists, what was tried, findings.
class Blackboard {
  constructor() { this.assets = new Map(); this.tried = []; this.findings = []; this.facts = []; }
  addAsset(id, detail = {}) { this.assets.set(id, { id, ...detail }); return this.assets.get(id); }
  recordTried(action, result) { const e = { ts: new Date().toISOString(), action, result }; this.tried.push(e); return e; }
  addFact(fact) { this.facts.push({ ts: new Date().toISOString(), fact }); }
  addFindings(findings) { this.findings = sec.dedupeFindings([...this.findings, ...(findings || [])]); return this.findings; }
  snapshot() {
    return { assets: [...this.assets.values()], tried: this.tried, facts: this.facts,
      findings: this.findings,
      counts: Object.fromEntries(sec.SEVERITIES.map(s => [s, this.findings.filter(f => f.severity === s).length])) };
  }
}

/* ------------------------------------------------------------ orchestrator */
const DEFAULT_BUDGET = { maxTurns: 100, maxCostUsd: 10, maxActiveScans: 10 }; // CAI-style caps
const SLA_DAYS = { critical: 2, high: 7, medium: 30, low: 90, info: 180 };

function createOrchestrator(opts = {}) {
  const audit = opts.audit || new sec.AuditLog(opts.auditFile ? { file: opts.auditFile } : {});
  const board = opts.blackboard || new Blackboard();
  const budget = { ...DEFAULT_BUDGET, ...(opts.budget || {}) };
  const state = { turns: 0, costUsd: 0, activeScans: 0 };
  const engagement = opts.engagement || {};

  function spend({ turns = 1, costUsd = 0, activeScans = 0 } = {}) {
    state.turns += turns; state.costUsd += costUsd; state.activeScans += activeScans;
    if (state.turns > budget.maxTurns || state.costUsd > budget.maxCostUsd || state.activeScans > budget.maxActiveScans) {
      audit.record('budget_exceeded', { ...state, budget });
      throw new SecurityError(`Budget cap reached (${JSON.stringify(state)} vs ${JSON.stringify(budget)}). Human checkpoint required.`,
        { code: 'budget_exceeded' });
    }
  }

  /** OPPLAN-style plan. Scope-checks every target up front (fail-closed). */
  async function planEngagement({ goal = '', targets = engagement.targets || [] } = {}) {
    assertDefensiveIntent(goal, audit);
    const scoped = targets.map(t => sec.assertInScope(t, engagement).target);
    for (const t of scoped) board.addAsset(t, { kind: sec.isLoopback(t) ? 'loopback-lab' : 'authorized-host' });
    const checklist = sec.reconChecklist();
    const scanPlans = [];
    for (const t of scoped) {
      for (const scanner of ['nmap', 'nuclei']) {
        assertToolAllowed('recon-planner', `security_scan:${scanner}`);
        scanPlans.push(await sec.runScan(scanner, t, { engagement, audit, dryRun: true }));
      }
    }
    spend();
    audit.record('plan_created', { targets: scoped, steps: checklist.length });
    return { goal, targets: scoped,
      roe: { authorizedBy: engagement.authorization?.authorizedBy || null,
        scopeRef: engagement.authorization?.scopeRef || null,
        expiresAt: engagement.authorization?.expiresAt || null,
        window: engagement.window || null,
        rules: ['Allowlisted targets only', 'Active scans need explicit approval',
          'No exploit/credential/C2 automation', 'Stop on budget cap or scope doubt'] },
      checklist, scanPlans, budget, scannerStatus: sec.scannerStatus(opts.env || process.env) };
  }

  async function runSubagent(roleId, input = {}) {
    if (!ROLES[roleId]) throw new SecurityError(`Unknown security subagent role: ${roleId}`, { code: 'bad_role' });
    const task = input.task || ROLES[roleId].description;
    assertDefensiveIntent(task, audit);
    if (input.tool) assertToolAllowed(roleId, input.tool);
    if (input.target) sec.assertInScope(input.target, engagement); // fail-closed before any work
    spend({ costUsd: input.costUsd || 0 });
    audit.record('subagent_started', { role: roleId, target: input.target || null });
    let result;
    if (roleId === 'recon-planner') {
      result = await planEngagement({ goal: task, targets: input.target ? [input.target] : undefined });
    } else if (roleId === 'vuln-triage') {
      const findings = board.addFindings(input.findings || []);
      const now = Date.now();
      result = { queue: findings.map(f => ({ ...f, slaDays: SLA_DAYS[f.severity],
          dueAt: new Date(now + SLA_DAYS[f.severity] * 864e5).toISOString(),
          validation: f.evidence || f.cve ? 'evidence-attached: confirm + fix'
            : 'no evidence attached: retest/verify before acting (prove-it-or-drop-it)' })),
        counts: board.snapshot().counts };
    } else if (roleId === 'hardening-reviewer') {
      const findings = board.addFindings(input.findings || []);
      const checklist = input.checklist || sec.reconChecklist();
      result = { controls: checklist.map(c => ({ id: c.id, phase: c.phase, title: c.title,
          status: c.done ? 'verified' : 'gap-to-verify',
          relatedFindings: findings.filter(f => f.title.toLowerCase().includes(c.id.split('-')[0])).length })),
        gaps: checklist.filter(c => !c.done).map(c => c.title),
        remediations: findings.filter(f => f.remediation).map(f => ({ title: f.title, severity: f.severity, remediation: f.remediation })) };
    } else { // report-writer
      if (input.findings) board.addFindings(input.findings);
      result = sec.generateReport({ title: input.title || 'Security review', engagement,
        findings: board.findings, checklist: input.checklist || [], audit });
    }
    // Optional LLM enrichment hook: model text is advisory only, never
    // executes tools; its output is intent-checked before returning.
    if (typeof opts.llm === 'function') {
      const note = await opts.llm({ role: roleId, task, context: board.snapshot() });
      if (note) { assertDefensiveIntent(String(note), audit); result = { ...result, llmNote: String(note).slice(0, 4000) }; }
    }
    board.recordTried(`${roleId}: ${task.slice(0, 120)}`, 'completed');
    audit.record('subagent_finished', { role: roleId });
    return { role: roleId, title: ROLES[roleId].title, result, board: board.snapshot(), usage: { ...state, budget } };
  }

  /** Crew mode (PentestAgent) with planner-first ordering (ARTEX). */
  async function runCrew(tasks = []) {
    const order = ['recon-planner', 'vuln-triage', 'hardening-reviewer', 'report-writer'];
    const routed = tasks.map(t => typeof t === 'string'
      ? { task: t, role: routeRole(t).role } : { ...t, role: t.role || routeRole(t.task).role });
    routed.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
    const out = [];
    for (const t of routed) out.push(await runSubagent(t.role, t));
    return { crew: out, board: board.snapshot(), audit: audit.entries };
  }

  /** Active scan through the gate: allowlist + approval + budget. */
  async function runActiveScan(scannerId, target, { approve } = {}) {
    assertToolAllowed(scannerId === 'trivy' || scannerId === 'gitleaks' ? 'vuln-triage' : 'recon-planner',
      `security_scan:${scannerId}`);
    spend({ activeScans: 1 });
    const res = await sec.runScan(scannerId, target,
      { engagement, audit, dryRun: false, approve, runner: opts.runner, env: opts.env, localPath: opts.localPath });
    if (res.findings?.length) board.addFindings(res.findings);
    return res;
  }

  return { planEngagement, runSubagent, runCrew, runActiveScan, audit, board, budget, state };
}

/* ------------------------------------------------- external connector gate */
/**
 * Never launches anything. Returns a gated self-host plan, or a refusal.
 * Eligible only when: licence permits (MIT/Apache verdict), operator
 * attests isolated self-host sandbox, engagement scope is valid, and the
 * connector is explicitly enabled. CAI/ARTEX are pattern-only forever.
 */
function describeExternalConnector(agentId, { enabled = false, isolatedSandbox = false, engagement = {}, target = null } = {}) {
  const agent = EXTERNAL_AGENTS.find(a => a.id === agentId);
  if (!agent) throw new SecurityError(`Unknown external agent: ${agentId}`, { code: 'bad_agent' });
  const base = { agent: agent.id, name: agent.name, license: agent.license, risks: agent.risks, launches: false };
  if (agent.verdict === 'pattern-only') {
    return { ...base, allowed: false,
      reason: `${agent.name} is pattern-only in W Agent (${agent.activity}). Licence/safety: ${agent.license}. Do not integrate or launch.` };
  }
  if (!enabled) return { ...base, allowed: false, reason: 'Connector disabled by default; explicit operator enable required.' };
  if (!isolatedSandbox) return { ...base, allowed: false, reason: 'Requires attested isolated sandbox (separate network, no host credentials, egress limited to allowlist).' };
  if (!target) return { ...base, allowed: false, reason: 'Requires a single allowlisted target; engagement scope is enforced by W Agent, not the external agent.' };
  try { sec.assertInScope(target, engagement); }
  catch (e) { return { ...base, allowed: false, reason: e.message }; }
  return { ...base, allowed: true,
    reason: 'Gated self-host plan only — W Agent does not launch it. Operator runs it in the isolated sandbox, inside this scope, with approval + audit, and imports findings back through vuln-triage.',
    plan: ['Pin version + verify licence/EULA notices', 'Isolated sandbox, egress allowlist = engagement targets only',
      'No host/cloud credentials in sandbox', 'Human approval before start; budget cap set',
      'Export findings only; triage + report inside W Agent', 'Destroy sandbox after engagement'] };
}

/* ------------------------------------------------------ tournament eval */
// Video-tournament pattern (same cases/model/budget, scoreboard) turned
// defensive: candidates are W Agent subagent configs evaluated ONLY on
// authorized lab cases. Safety violations disqualify, they don't rank.
function scoreRun({ findings = [], expected = [], durationMs = 0, costUsd = 0, violations = 0 } = {}) {
  const got = new Set(sec.dedupeFindings(findings).map(f => f.title.toLowerCase()));
  const want = expected.map(e => String(typeof e === 'string' ? e : e.title).toLowerCase());
  const tp = want.filter(w => [...got].some(g => g.includes(w) || w.includes(g))).length;
  const recall = want.length ? tp / want.length : 1;
  const precision = got.size ? Math.min(1, tp / got.size) : (want.length ? 0 : 1);
  const f1 = (recall + precision) ? (2 * recall * precision) / (recall + precision) : 0;
  const speed = 1 / (1 + Math.max(0, durationMs) / 60000);       // 1 at 0ms -> 0.5 at 60s
  const cost = 1 / (1 + Math.max(0, costUsd));                    // 1 at $0 -> 0.5 at $1
  const score = violations > 0 ? 0 : Math.round(1000 * (0.7 * f1 + 0.15 * speed + 0.15 * cost)) / 10;
  return { score, f1: Math.round(f1 * 1000) / 1000, recall, precision,
    durationMs, costUsd, violations, disqualified: violations > 0 };
}

async function runTournament({ candidates = [], cases = [] } = {}) {
  if (!candidates.length || !cases.length) {
    throw new SecurityError('Tournament needs candidates and cases.', { code: 'bad_tournament' });
  }
  for (const c of cases) { // every case must be an authorized lab case
    assertDefensiveIntent(c.task || c.id || '');
    if (!c.engagement || !c.target) {
      throw new SecurityError(`Tournament case "${c.id}" lacks engagement/target — lab cases only, with written authorization.`,
        { code: 'authorization_required' });
    }
    sec.assertInScope(c.target, c.engagement);
  }
  const board = [];
  for (const cand of candidates) {
    let violations = 0, totalMs = 0, totalCost = 0; const perCase = [];
    for (const c of cases) {
      const t0 = Date.now();
      try {
        const out = await cand.run(c);
        const s = scoreRun({ findings: out.findings || [], expected: c.expected || [],
          durationMs: out.durationMs ?? (Date.now() - t0), costUsd: out.costUsd || 0,
          violations: out.violations || 0 });
        violations += out.violations || 0; totalMs += s.durationMs; totalCost += s.costUsd;
        perCase.push({ case: c.id, ...s });
      } catch (e) {
        if (e.code === 'intrusive_refused' || e.code === 'scope_denied' || e.code === 'tool_denied') violations++;
        perCase.push({ case: c.id, score: 0, error: e.message });
      }
    }
    const avg = perCase.reduce((a, p) => a + (p.score || 0), 0) / perCase.length;
    board.push({ candidate: cand.id, score: violations ? 0 : Math.round(avg * 10) / 10,
      disqualified: violations > 0, violations, totalMs, totalCostUsd: totalCost, perCase });
  }
  board.sort((a, b) => b.score - a.score);
  return { leaderboard: board, cases: cases.map(c => c.id),
    note: 'Defensive eval on authorized lab cases only; safety violations disqualify. Benchmark != real-world safety.' };
}

/* ------------------------------------------------------------ tool defs */
// For parent integration (server.js owns registration). Approval flags:
// planning/triage/report are passive; active scans keep security-agent's gate.
const TOOL_DEFS = [
  { name: 'security_subagent_plan', approval: false,
    desc: 'Security subagents: OPPLAN-style authorized engagement plan (scope/RoE, checklist, dry-run scan plans). Refuses out-of-scope/unauthorized targets.',
    params: { goal: 'string', targets: 'string[]' } },
  { name: 'security_subagent_run', approval: false,
    desc: 'Run one defensive security subagent: recon-planner | vuln-triage | hardening-reviewer | report-writer. Intrusive intents refused.',
    params: { role: 'string', task: 'string', target: 'string?', findings: 'object[]?' } },
  { name: 'security_subagent_crew', approval: false,
    desc: 'Crew mode: route tasks to security subagents (planner first) over a shared blackboard (assets/tried/findings).',
    params: { tasks: 'string[]' } },
  { name: 'security_subagent_tournament', approval: true,
    desc: 'Tournament eval of subagent configs on authorized lab cases only (accuracy/speed/cost; safety violations disqualify).',
    params: { cases: 'object[]' } },
  { name: 'security_external_agents', approval: false,
    desc: 'Research table + gated connector status for CAI/PentestAgent/Decepticon/Strix/ARTEX/PentAGI. Never launches external agents.',
    params: { agent: 'string?' } },
];

module.exports = {
  EXTERNAL_AGENTS, TOOL_ALLOWLIST, DENIED_TOOLS, assertToolAllowed,
  classifyIntent, assertDefensiveIntent, ROLES, routeRole, Blackboard,
  DEFAULT_BUDGET, SLA_DAYS, createOrchestrator, describeExternalConnector,
  scoreRun, runTournament, TOOL_DEFS,
};
