'use strict';
/**
 * W Agent — own terminal (lib/terminal.js)
 *
 * Per-chat interactive terminal sessions, like the top agents: the agent
 * runs commands in a persistent shell, Wali can watch live, take over
 * (agent commands freeze), type himself, then hand back and the agent
 * continues in the same shell with the same cwd/env/scrollback.
 *
 * Transport / PTY
 *   - Uses `node-pty` when it is installed (lazy, optional — it is a native
 *     module and is NOT in package.json; see docs/TERMINAL.md for the
 *     Docker build deps). Real PTY: job control, colours, vim/top/htop,
 *     Ctrl-C/Ctrl-Z, resize (SIGWINCH), prompt + echo from the tty driver.
 *   - Falls back to child_process with pipes when node-pty is absent (or
 *     opts.forcePipe / TERMINAL_FORCE_PIPE=1). Pipe mode is a persistent
 *     non-interactive shell: cd/env/state persist between commands and
 *     agent output is clean (no prompt/echo), but there is no tty, so
 *     full-screen programs, colours and job control do not work and the
 *     xterm client should use local echo. Everything else (takeover,
 *     approval, scrollback, audit, jail, idle-kill) works identically.
 *
 * Features
 *   - one session per chatId, cwd jailed to <workspaceRoot>/chats/<id>/
 *     workspace (same layout as server.js chatDir); run({cwd}) outside the
 *     jail is rejected; bash PTY sessions get a PROMPT_COMMAND snap-back.
 *     NOTE: a cwd jail is not a sandbox — a shell can still `cd /`. The
 *     real boundary is the container's non-root user + volume mounts.
 *   - scrollback ring buffer (bytes-capped, seq-numbered chunks) with
 *     replay(sinceSeq) for reconnect; persisted to disk (debounced,
 *     atomic) so scrollback + cwd + size survive a server restart. The
 *     shell process itself cannot be resurrected — a fresh shell starts
 *     in the restored cwd with the old scrollback replayed above it.
 *   - takeover freeze: user raw input (or explicit takeover()) pauses
 *     agent run()/write() — they queue FIFO and resume on release().
 *     User input always goes straight through.
 *   - approval gate: destructive commands (rm -rf, mkfs, dd to a device,
 *     shutdown/reboot, curl|sh, fork bomb, ...) never execute for the
 *     agent without approval — via opts.approve callback, or a pending
 *     approval the UI resolves with approve(id)/deny(id).
 *   - env secrets stripped: child env is an allowlist (PATH, LANG, TERM,
 *     TZ, ...) + HOME/HISTFILE inside the jail. API keys/tokens/passwords
 *     from the server process never reach the shell.
 *   - command timeout (Ctrl-C / SIGINT, session survives), idle kill,
 *     max sessions, audit log hook (+ optional JSONL file), realtime
 *     publish hook (lib/realtime.js chatEvent/publish compatible).
 *   - xterm.js client snippet (CLIENT_SNIPPET) + terminal_* tool defs in
 *     server.js T() shape {name, desc, params} + dispatch() for core.
 *
 * Core integration sketch (server.js / public — owned by integration):
 *   const { createTerminalManager, TOOL_DEFS, dispatchTool, CLIENT_SNIPPET }
 *     = require('./lib/terminal');
 *   const term = createTerminalManager({ realtime: rt, onAudit: logAudit });
 *   // WS message from UI:  term.handleClientMessage(chatId, msg, 'user')
 *   // agent tool call:     dispatchTool(term, name, args, { chatId })
 *   // on shutdown:         await term.closeAll()
 *
 * Wire events published to chat:<chatId> (via opts.publish or realtime):
 *   terminal:output   {chatId, sessionId, seq, data}
 *   terminal:state    {chatId, sessionId, state, mode, cols, rows, takeover}
 *   terminal:takeover {chatId, active, by}
 *   terminal:approval {chatId, approvalId, command, reasons, expiresAt}
 *   terminal:exit     {chatId, sessionId, exitCode, signal, reason}
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

/* ------------------------------------------------------------------ utils */
const now = () => Date.now();
const id = (n = 9) => crypto.randomBytes(n).toString('base64url');
const clamp = (v, lo, hi, dflt) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
/** Same sanitisation as server.js chatIdSafe — keep in sync. */
const chatIdSafe = (v) =>
  String(v || 'default').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'default';

/* ------------------------------------------------- destructive classifier */
/**
 * Heuristic gate, not a proof. Quoted strings are stripped first so
 * `echo "rm -rf /"` is not flagged, while `echo x; rm -rf /` is.
 * Anything the agent can rephrase around this list is why the container
 * user, volume mounts and audit log matter as much as the gate.
 */
const DESTRUCTIVE = [
  [/\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s|--recursive\b|--force\b)/, 'rm recursive/force'],
  [/\brm\s+[^|;&]*\s\/(?:\s|$|\*)/, 'rm of filesystem root'],
  [/\bmkfs(?:\.[a-z0-9]+)?\b/, 'mkfs (format filesystem)'],
  [/\b(?:wipefs|blkdiscard)\b/, 'wipe filesystem signature'],
  [/\bdd\b[^|;&]*\bof=\/dev\//, 'dd writing to a device'],
  [/>\s*\/dev\/(?:sd|nvme|vd|hd|mmcblk)/, 'redirect onto a block device'],
  [/\bshred\b[^|;&]*\/dev\//, 'shred a device'],
  [/\b(?:shutdown|poweroff|halt|reboot)\b/, 'shutdown/reboot host'],
  [/\binit\s+[06]\b/, 'init 0/6'],
  [/\bsystemctl\s+(?:poweroff|reboot|halt)\b/, 'systemctl poweroff/reboot'],
  [/\b(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z|da|fi)?sh\b/, 'download piped to shell (curl|sh)'],
  [/\b(?:ba|z|da)?sh\s+<\(\s*(?:curl|wget)\b/, 'shell executing downloaded script'],
  [/\beval\s+["']?\$\(\s*(?:curl|wget)\b/, 'eval of downloaded script'],
  [/:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, 'fork bomb'],
  [/\bchmod\s+(?:-R\s+|--recursive\s+)?0?777\s+\/(?:\s|$)/, 'chmod -R 777 /'],
  [/\bchown\s+(?:-R\s+|--recursive\s+)[^|;&]*\s\/(?:\s|$)/, 'chown -R /'],
  [/\bmv\s+(?:\/\*\s|\/\s)/, 'move filesystem root'],
  [/\bfind\s+\/\s[^|;&]*-delete\b/, 'find / -delete'],
  [/\bkill\s+(?:-9\s+|-KILL\s+)-1\b/, 'kill -9 -1 (all processes)'],
  [/\b(?:userdel|groupdel)\b/, 'delete user/group'],
  [/\bpasswd\b/, 'change password'],
  [/\biptables\s+(?:-F|--flush)\b/, 'flush firewall rules'],
  [/\bdocker\s+(?:system\s+prune|volume\s+prune|rm\s+-f)/, 'docker destructive prune/remove'],
];
function classifyCommand(command) {
  const raw = String(command || '');
  const stripped = raw.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""');
  const reasons = [];
  for (const [re, label] of DESTRUCTIVE) if (re.test(stripped)) reasons.push(label);
  return { destructive: reasons.length > 0, reasons };
}

/* ---------------------------------------------------------------- env */
/** Names that must never reach the shell, even if allowlisted by mistake. */
const SECRET_RE =
  /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|AUTH|SESSION|COOKIE|BEARER|SIGNING|VAULT|DSN|DATABASE_URL|REDIS_URL)/i;
const ENV_ALLOW = [
  'PATH', 'LANG', 'LANGUAGE', 'TERM', 'TZ', 'SHELL', 'USER', 'LOGNAME',
  'NODE_ENV', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
];
function buildEnv({ jail, chatId, extraAllow = [], overrides = {} }) {
  const env = {};
  const allow = new Set([...ENV_ALLOW, ...extraAllow]);
  for (const name of allow) {
    if (SECRET_RE.test(name) && !extraAllow.includes(name)) continue;
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (/^LC_[A-Z]+$/.test(k)) env[k] = v;
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (SECRET_RE.test(k) && !extraAllow.includes(k)) continue; // stripped
    env[k] = String(v);
  }
  env.HOME = jail;
  env.PWD = jail;
  env.TERM = env.TERM || 'xterm-256color';
  env.HISTFILE = path.join(jail, '.wterm_history');
  env.HISTSIZE = '1000';
  env.W_AGENT_TERMINAL = '1';
  env.W_AGENT_CHAT_ID = chatId;
  env.W_AGENT_JAIL = jail;
  env.PS1 = '\\[\\e[36m\\]w-agent\\[\\e[0m\\]:\\w\\$ ';
  // Bash PTY: snap back into the jail at every prompt if the user/agent
  // cd'ed out. Soft jail only — `cd / && ls` in one line still works.
  env.PROMPT_COMMAND =
    'case "$PWD" in "$W_AGENT_JAIL"|"$W_AGENT_JAIL"/*) ;; *) cd "$W_AGENT_JAIL" 2>/dev/null;; esac';
  return env;
}
/** Redact obvious secrets before a command lands in the audit log. */
function redactCommand(cmd) {
  return String(cmd || '')
    .replace(/([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH)[A-Za-z0-9_]*=)\S+/gi, '$1<redacted>')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1<redacted>')
    .slice(0, 500);
}

/* ------------------------------------------------------------- node-pty */
let ptyCache; // undefined = not tried, null = unavailable
function loadPty(injected) {
  if (injected) return injected;
  if (ptyCache !== undefined) return ptyCache;
  try { ptyCache = require('node-pty'); } catch { ptyCache = null; }
  return ptyCache;
}
function defaultShell() {
  if (process.env.TERMINAL_SHELL) return process.env.TERMINAL_SHELL;
  if (process.platform === 'win32') return 'powershell.exe';
  return fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
}

/* --------------------------------------------------------------- session */
class TerminalSession {
  constructor(mgr, chatId) {
    this.mgr = mgr;
    this.chatId = chatId;
    this.sessionId = id();
    this.chatDir = path.join(mgr.workspaceRoot, 'chats', chatId);
    this.jail = path.join(this.chatDir, 'workspace');
    this.metaDir = path.join(this.chatDir, '.terminal'); // outside jail
    fs.mkdirSync(this.jail, { recursive: true });
    fs.mkdirSync(this.metaDir, { recursive: true });
    this.cwd = this.jail;
    this.cols = 100; this.rows = 30;
    this.mode = null; // 'pty' | 'pipe'
    this.proc = null; this.pid = null;
    this.state = 'new'; // running | exited
    this.exitCode = null; this.exitSignal = null;
    this.createdAt = now(); this.lastActivity = now();
    this.chunks = []; this.scrollbackBytes = 0; this.seq = 0;
    this.takeover = { active: false, by: null, since: null };
    this._releaseWaiters = [];
    this._chain = Promise.resolve(); // serialises run() on this shell
    this._waiter = null; // active run() marker collector
    this._idleTimer = null; this._persistTimer = null;
    this._restored = false;
    this.auditRing = [];
  }

  /* ---------------------------------------------------------- lifecycle */
  start() {
    if (this.state === 'running') return this.status();
    this._restore();
    const env = buildEnv({
      jail: this.jail, chatId: this.chatId,
      extraAllow: this.mgr.envAllow, overrides: this.mgr.envOverrides,
    });
    const shell = this.mgr.shell;
    this.proc = null; // restart after exit/idle-kill must spawn fresh
    const pty = this.mgr.forcePipe ? null : loadPty(this.mgr.ptyModule);
    if (pty && typeof pty.spawn === 'function') {
      try {
        this.proc = pty.spawn(shell, this.mgr.shellArgs, {
          name: 'xterm-256color', cols: this.cols, rows: this.rows,
          cwd: this.cwd, env,
        });
        this.mode = 'pty';
      } catch (e) {
        this.mgr._audit(this, { action: 'pty-fallback', error: String(e && e.message || e) });
        this.proc = null;
      }
    }
    if (!this.proc) {
      const args = this.mgr.shellArgs.length ? this.mgr.shellArgs
        : (/bash$/.test(shell) ? ['--noprofile', '--norc'] : []);
      this.proc = spawn(shell, args, {
        cwd: this.cwd, env, detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.mode = 'pipe';
      this.proc.stdout.on('data', (d) => this._onData(d.toString('utf8')));
      this.proc.stderr.on('data', (d) => this._onData(d.toString('utf8')));
      this.proc.stdin.on('error', () => {}); // EPIPE after exit
      this.proc.on('error', (e) => this._onData(`\r\n[wterm] spawn error: ${e.message}\r\n`));
    } else {
      // node-pty: onData/onExit return disposables; older forks use events.
      if (typeof this.proc.onData === 'function') this.proc.onData((d) => this._onData(String(d)));
      else if (typeof this.proc.on === 'function') this.proc.on('data', (d) => this._onData(String(d)));
      if (typeof this.proc.onExit === 'function') {
        this.proc.onExit(({ exitCode, signal }) => this._onExit(exitCode, signal));
      }
    }
    if (this.mode === 'pipe') {
      this.proc.on('exit', (code, signal) => this._onExit(code, signal));
    }
    this.pid = this.proc.pid || null;
    this.state = 'running';
    this.exitCode = null; this.exitSignal = null;
    this.lastActivity = now();
    if (this._restored) {
      this._onData('\r\n[wterm] session restored — fresh shell, previous scrollback above.\r\n', { silent: true });
    }
    this._armIdle();
    this.mgr._audit(this, { action: 'open', mode: this.mode, pid: this.pid, restored: this._restored });
    this.mgr._publishState(this);
    return this.status();
  }

  _onExit(code, signal) {
    if (this.state !== 'running') return;
    this.state = 'exited'; this.exitCode = code; this.exitSignal = signal || null;
    clearTimeout(this._idleTimer);
    if (this._waiter) this._waiter.finish({ exited: true, exitCode: code });
    this._persistNow();
    this.mgr._audit(this, { action: 'exit', exitCode: code, signal: signal || null });
    this.mgr._publish(this, 'terminal:exit',
      { chatId: this.chatId, sessionId: this.sessionId, exitCode: code, signal: signal || null });
    this.mgr.emit('exit', this.status());
    this.mgr._publishState(this);
  }

  kill(signal = 'SIGTERM', reason = 'kill') {
    if (this.state !== 'running' || !this.proc) { this._persistNow(); return this.status(); }
    this.mgr._audit(this, { action: 'kill', signal, reason });
    const pid = this.pid; const proc = this.proc;
    try {
      if (this.mode === 'pty') this.proc.kill(signal);
      else if (pid && process.platform !== 'win32') process.kill(-pid, signal); // whole group
      else this.proc.kill(signal);
    } catch { try { this.proc.kill(signal); } catch {} }
    // Escalate if the shell ignores SIGTERM (e.g. trap '' TERM).
    const t = setTimeout(() => {
      if (this.state === 'running' && this.proc === proc) { // not a restarted shell
        try {
          if (this.mode !== 'pty' && pid && process.platform !== 'win32') process.kill(-pid, 'SIGKILL');
          else proc.kill('SIGKILL');
        } catch {}
      }
    }, this.mgr.killGraceMs);
    if (t.unref) t.unref();
    this._persistNow();
    return this.status();
  }

  /** Direct children of the shell (Linux /proc) — the foreground job. */
  _childPids() {
    const out = [];
    try {
      for (const name of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(name)) continue;
        try {
          const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
          const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
          if (ppid === this.pid) out.push(Number(name));
        } catch {}
      }
    } catch {}
    return out;
  }
  interrupt() { // Ctrl-C without killing the session
    if (this.state !== 'running') return false;
    try {
      if (this.mode === 'pty') { this.proc.write('\x03'); return true; }
      // Pipe mode: SIGINT to the whole group would kill the non-interactive
      // shell too. Signal only the foreground children, like a tty driver.
      const kids = this._childPids();
      if (kids.length) { for (const pid of kids) { try { process.kill(pid, 'SIGINT'); } catch {} } return true; }
      if (process.platform === 'linux') return false; // nothing in foreground
      if (this.pid && process.platform !== 'win32') process.kill(-this.pid, 'SIGINT');
      else this.proc.kill('SIGINT');
      return true;
    } catch { return false; }
  }

  _armIdle() {
    clearTimeout(this._idleTimer);
    if (!this.mgr.idleTimeoutMs || this.state !== 'running') return;
    this._idleTimer = setTimeout(() => {
      if (now() - this.lastActivity >= this.mgr.idleTimeoutMs) {
        this.mgr._audit(this, { action: 'idle-kill', idleMs: now() - this.lastActivity });
        this.kill('SIGTERM', 'idle');
      } else this._armIdle();
    }, this.mgr.idleTimeoutMs);
    if (this._idleTimer.unref) this._idleTimer.unref();
  }
  _touch() { this.lastActivity = now(); this._armIdle(); }

  /* ----------------------------------------------------------- scrollback */
  _onData(data, opts = {}) {
    if (!data) return;
    this._touch();
    const chunk = { seq: ++this.seq, ts: now(), data };
    this.chunks.push(chunk);
    this.scrollbackBytes += Buffer.byteLength(data);
    while (this.scrollbackBytes > this.mgr.scrollbackBytes && this.chunks.length > 1) {
      const dropped = this.chunks.shift();
      this.scrollbackBytes -= Buffer.byteLength(dropped.data);
    }
    if (this._waiter) this._waiter.feed(data);
    if (!opts.silent) {
      this.mgr._publish(this, 'terminal:output',
        { chatId: this.chatId, sessionId: this.sessionId, seq: chunk.seq, data });
      this.mgr.emit('output', { chatId: this.chatId, seq: chunk.seq, data });
    }
    this._persistSoon();
  }

  replay(sinceSeq = 0) {
    const since = Number(sinceSeq) || 0;
    const kept = this.chunks.filter((c) => c.seq > since);
    return {
      chatId: this.chatId, sessionId: this.sessionId, mode: this.mode,
      state: this.state, seq: this.seq,
      truncated: since > 0 && this.chunks.length > 0 && this.chunks[0].seq > since + 1,
      data: kept.map((c) => c.data).join(''),
    };
  }

  /* ---------------------------------------------------------- persistence */
  _persistSoon() {
    if (!this.mgr.persist || this._persistTimer) return;
    this._persistTimer = setTimeout(() => { this._persistTimer = null; this._persistNow(); }, 1000);
    if (this._persistTimer.unref) this._persistTimer.unref();
  }
  _persistNow() {
    if (!this.mgr.persist) return;
    try {
      // Persist only the tail — enough to see context after restart,
      // bounded so a chatty build cannot grow the file without limit.
      let tail = this.chunks.map((c) => c.data).join('');
      if (tail.length > this.mgr.persistBytes) tail = tail.slice(-this.mgr.persistBytes);
      const file = path.join(this.metaDir, 'session.json');
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({
        chatId: this.chatId, cwd: this.cwd, cols: this.cols, rows: this.rows,
        seq: this.seq, scrollback: tail, updatedAt: now(),
      }));
      fs.renameSync(tmp, file);
    } catch {} // persistence is best-effort, never break the terminal
  }
  _restore() {
    if (!this.mgr.persist || this._restored || this.chunks.length) return;
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(this.metaDir, 'session.json'), 'utf8'));
      if (saved.scrollback) {
        this.chunks.push({ seq: saved.seq || 1, ts: saved.updatedAt || now(), data: saved.scrollback });
        this.scrollbackBytes = Buffer.byteLength(saved.scrollback);
        this.seq = saved.seq || 1;
        this._restored = true;
      }
      if (saved.cwd && this._insideJail(saved.cwd) && fs.existsSync(saved.cwd)) this.cwd = saved.cwd;
      this.cols = clamp(saved.cols, 2, 500, this.cols);
      this.rows = clamp(saved.rows, 2, 200, this.rows);
    } catch {}
  }
  _insideJail(p) {
    const f = path.resolve(String(p));
    return f === this.jail || f.startsWith(this.jail + path.sep);
  }
  /** Resolve a run({cwd}) inside the jail or throw. */
  resolveCwd(cwd) {
    if (!cwd) return null;
    const f = path.resolve(this.jail, String(cwd).replace(/^\/+/, ''));
    if (!this._insideJail(f)) throw new Error('cwd escapes chat workspace jail');
    return f;
  }

  /* -------------------------------------------------------------- takeover */
  setTakeover(active, by = 'user') {
    const changed = this.takeover.active !== !!active;
    this.takeover = active
      ? { active: true, by, since: now() }
      : { active: false, by: null, since: null };
    if (changed) {
      this.mgr._audit(this, { action: active ? 'takeover' : 'release', by });
      this.mgr._publish(this, 'terminal:takeover',
        { chatId: this.chatId, sessionId: this.sessionId, active: !!active, by });
      this.mgr.emit(active ? 'takeover' : 'release', this.status());
      this.mgr._publishState(this);
    }
    if (!active) {
      const waiters = this._releaseWaiters.splice(0);
      for (const w of waiters) w.resolve();
    }
    return this.status();
  }
  _waitForRelease(queueTimeoutMs) {
    if (!this.takeover.active) return Promise.resolve(true);
    return new Promise((resolve) => {
      const entry = { resolve: () => { clearTimeout(t); resolve(true); } };
      const t = queueTimeoutMs
        ? setTimeout(() => {
            this._releaseWaiters = this._releaseWaiters.filter((w) => w !== entry);
            resolve(false);
          }, queueTimeoutMs)
        : null;
      if (t && t.unref) t.unref();
      this._releaseWaiters.push(entry);
    });
  }

  /* ----------------------------------------------------------------- I/O */
  _writeRaw(data) {
    if (this.state !== 'running') this.start();
    if (this.mode === 'pty') this.proc.write(data);
    else this.proc.stdin.write(data);
    this._touch();
  }

  resize(cols, rows) {
    this.cols = clamp(cols, 2, 500, this.cols);
    this.rows = clamp(rows, 2, 200, this.rows);
    if (this.state === 'running' && this.mode === 'pty' && this.proc.resize) {
      try { this.proc.resize(this.cols, this.rows); } catch {}
    } else if (this.state === 'running' && this.pid && process.platform !== 'win32') {
      try { process.kill(-this.pid, 'SIGWINCH'); } catch {}
    }
    this._persistSoon();
    this.mgr._publishState(this);
    return this.status();
  }

  status() {
    return {
      chatId: this.chatId, sessionId: this.sessionId, state: this.state,
      mode: this.mode, pid: this.pid, cwd: this.cwd, jail: this.jail,
      cols: this.cols, rows: this.rows, seq: this.seq,
      scrollbackBytes: this.scrollbackBytes,
      takeover: { ...this.takeover },
      queuedAgent: this._releaseWaiters.length,
      createdAt: this.createdAt, lastActivity: this.lastActivity,
      exitCode: this.exitCode, exitSignal: this.exitSignal,
      restored: this._restored,
    };
  }
}

/* --------------------------------------------------------------- manager */
class TerminalManager extends EventEmitter {
  /**
   * opts: workspaceRoot, shell, shellArgs, forcePipe, ptyModule (inject for
   * tests), maxSessions=8, scrollbackBytes=256KiB, persist=true,
   * persistBytes=64KiB, idleTimeoutMs=30min (0=off), commandTimeoutMs=120s,
   * killGraceMs=3s, approvalTtlMs=10min, autoTakeoverOnUserInput=true,
   * envAllow=[], envOverrides={}, publish(channel,event,data),
   * realtime (lib/realtime instance), approve({chatId,command,reasons})
   *   -> bool|Promise<bool>, onAudit(entry), auditLogPath (JSONL append;
   *   default <chat>/.terminal/audit.jsonl when persist, null disables)
   */
  constructor(opts = {}) {
    super();
    this.workspaceRoot = opts.workspaceRoot || process.env.WORKSPACE_DIR ||
      path.join(os.tmpdir(), 'w-agent-workspace');
    this.shell = opts.shell || defaultShell();
    this.shellArgs = opts.shellArgs || [];
    this.forcePipe = !!(opts.forcePipe || process.env.TERMINAL_FORCE_PIPE === '1' ||
      process.env.TERMINAL_PTY === '0');
    this.ptyModule = opts.ptyModule || null;
    this.maxSessions = clamp(opts.maxSessions, 1, 64, 8);
    this.scrollbackBytes = clamp(opts.scrollbackBytes, 4096, 16 * 1024 * 1024, 256 * 1024);
    this.persist = opts.persist !== false;
    this.persistBytes = clamp(opts.persistBytes, 1024, 1024 * 1024, 64 * 1024);
    this.idleTimeoutMs = opts.idleTimeoutMs === undefined ? 30 * 60 * 1000 : opts.idleTimeoutMs;
    this.commandTimeoutMs = opts.commandTimeoutMs === undefined ? 120 * 1000 : opts.commandTimeoutMs;
    this.killGraceMs = opts.killGraceMs === undefined ? 3000 : opts.killGraceMs;
    this.approvalTtlMs = opts.approvalTtlMs === undefined ? 10 * 60 * 1000 : opts.approvalTtlMs;
    this.autoTakeoverOnUserInput = opts.autoTakeoverOnUserInput !== false;
    this.envAllow = opts.envAllow || [];
    this.envOverrides = opts.envOverrides || {};
    this._publishFn = opts.publish || null;
    this._realtime = opts.realtime || null;
    this._approveFn = opts.approve || null;
    this._onAudit = opts.onAudit || null;
    this.auditLogPath = opts.auditLogPath; // undefined=default per-chat, null=off
    this.sessions = new Map(); // chatId -> TerminalSession
    this.pendingApprovals = new Map(); // approvalId -> entry
  }

  ptyAvailable() { return !this.forcePipe && !!loadPty(this.ptyModule); }

  /* ------------------------------------------------------------ sessions */
  open(chatId, opts = {}) {
    const idSafe = chatIdSafe(chatId);
    let s = this.sessions.get(idSafe);
    if (!s) {
      const running = [...this.sessions.values()].filter((x) => x.state === 'running').length;
      if (running >= this.maxSessions) {
        throw new Error(`terminal session limit reached (${this.maxSessions}); kill or wait for idle`);
      }
      s = new TerminalSession(this, idSafe);
      this.sessions.set(idSafe, s);
    }
    if (opts.cols || opts.rows) s.resize(opts.cols || s.cols, opts.rows || s.rows);
    if (s.state !== 'running') s.start(); // auto-restart after exit/idle-kill
    return s;
  }
  get(chatId) { return this.sessions.get(chatIdSafe(chatId)) || null; }
  status(chatId) {
    const s = this.get(chatId);
    return s ? s.status() : { chatId: chatIdSafe(chatId), state: 'none' };
  }
  list() { return [...this.sessions.values()].map((s) => s.status()); }
  stats() {
    return {
      sessions: this.sessions.size,
      running: [...this.sessions.values()].filter((s) => s.state === 'running').length,
      maxSessions: this.maxSessions, ptyAvailable: this.ptyAvailable(),
      pendingApprovals: this.pendingApprovals.size,
      scrollbackBytes: [...this.sessions.values()].reduce((a, s) => a + s.scrollbackBytes, 0),
    };
  }
  async closeAll() {
    for (const s of this.sessions.values()) { s._persistNow(); s.kill('SIGTERM', 'shutdown'); }
  }

  /* ------------------------------------------------------- publish/audit */
  _publish(session, event, data) {
    try {
      if (this._realtime && typeof this._realtime.chatEvent === 'function') {
        this._realtime.chatEvent(session.chatId, event, data);
      } else if (this._realtime && typeof this._realtime.publish === 'function') {
        this._realtime.publish(`chat:${session.chatId}`, event, data);
      } else if (this._publishFn) {
        this._publishFn(`chat:${session.chatId}`, event, data);
      }
    } catch {} // streaming must never break the shell
  }
  _publishState(session) {
    this._publish(session, 'terminal:state', session.status());
  }
  _audit(session, entry) {
    const full = {
      ts: now(), chatId: session ? session.chatId : null,
      sessionId: session ? session.sessionId : null, ...entry,
    };
    if (full.command) full.command = redactCommand(full.command);
    if (session) {
      session.auditRing.push(full);
      if (session.auditRing.length > 200) session.auditRing.shift();
    }
    try { if (this._onAudit) this._onAudit(full); } catch {}
    this.emit('audit', full);
    const logPath = this.auditLogPath !== undefined ? this.auditLogPath
      : (this.persist && session ? path.join(session.metaDir, 'audit.jsonl') : null);
    if (logPath) {
      try { fs.appendFileSync(logPath, JSON.stringify(full) + '\n'); } catch {}
    }
    return full;
  }
  audit(chatId, limit = 50) {
    const s = this.get(chatId);
    return s ? s.auditRing.slice(-clamp(limit, 1, 200, 50)) : [];
  }

  /* ------------------------------------------------------------- approval */
  /**
   * Returns null when the command may run, or a blocked-result object.
   * With opts.approve callback the decision is awaited inline; without
   * one a pending approval is created for the UI (approve()/deny()).
   */
  async _gate(session, command, actor, opts) {
    const { destructive, reasons } = classifyCommand(command);
    if (!destructive || opts.approved) return null;
    if (actor === 'user' && !opts.gateUser) return null; // Wali's own shell
    this._audit(session, { action: 'approval-required', actor, command, reasons });
    if (this._approveFn) {
      let ok = false;
      try { ok = !!(await this._approveFn({ chatId: session.chatId, command, reasons, actor })); }
      catch { ok = false; }
      this._audit(session, { action: ok ? 'approved' : 'denied', actor, command, reasons, via: 'callback' });
      return ok ? null : { ok: false, blocked: true, needsApproval: false, denied: true, reasons, command };
    }
    const approvalId = id(12);
    const entry = {
      approvalId, chatId: session.chatId, command, reasons, actor,
      createdAt: now(), expiresAt: now() + this.approvalTtlMs,
      runOpts: { timeoutMs: opts.timeoutMs, cwd: opts.cwd },
    };
    this.pendingApprovals.set(approvalId, entry);
    this._publish(session, 'terminal:approval', {
      chatId: session.chatId, approvalId, command: redactCommand(command),
      reasons, expiresAt: entry.expiresAt,
    });
    this.emit('approval', entry);
    return { ok: false, blocked: true, needsApproval: true, approvalId, reasons, command,
      hint: 'Destructive command held. User must approve via terminal_approve / UI.' };
  }
  /** UI/user approves a held command — it then runs (takeover still applies). */
  async approve(approvalId, opts = {}) {
    const entry = this.pendingApprovals.get(String(approvalId));
    if (!entry) return { ok: false, error: 'unknown or already-resolved approval' };
    this.pendingApprovals.delete(entry.approvalId);
    const s = this.open(entry.chatId);
    if (now() > entry.expiresAt) {
      this._audit(s, { action: 'approval-expired', command: entry.command, by: opts.by || 'user' });
      return { ok: false, blocked: true, expired: true, command: entry.command };
    }
    this._audit(s, { action: 'approved', command: entry.command, reasons: entry.reasons, by: opts.by || 'user' });
    return this.run(entry.chatId, entry.command,
      { ...entry.runOpts, actor: entry.actor, approved: true });
  }
  deny(approvalId, opts = {}) {
    const entry = this.pendingApprovals.get(String(approvalId));
    if (!entry) return { ok: false, error: 'unknown or already-resolved approval' };
    this.pendingApprovals.delete(entry.approvalId);
    const s = this.get(entry.chatId);
    if (s) this._audit(s, { action: 'denied', command: entry.command, reasons: entry.reasons, by: opts.by || 'user' });
    return { ok: true, denied: true, command: entry.command };
  }
  approvals(chatId) {
    return [...this.pendingApprovals.values()]
      .filter((e) => !chatId || e.chatId === chatIdSafe(chatId))
      .map(({ runOpts, ...rest }) => rest);
  }

  /* ------------------------------------------------------------------ run */
  /**
   * Run one command in the chat's persistent shell and wait for it.
   * opts: actor='agent'|'user', timeoutMs, cwd (inside jail), approved,
   *       gateUser, ifTakeover='queue'|'reject', queueTimeoutMs
   * Resolves {ok, output, exitCode, timedOut, blocked?, needsApproval?,
   *           approvalId?, queued?, mode, seq}. Never rejects for shell
   *           errors; throws only for jail escapes / session limit.
   * PTY output includes prompt+echo; pipe output is clean. Multi-line
   * commands and heredocs work; a command left waiting for more input
   * (unclosed quote) hits the timeout and gets Ctrl-C.
   */
  async run(chatId, command, opts = {}) {
    const actor = opts.actor || 'agent';
    const s = this.open(chatId);
    const cmd = String(command || '');
    if (!cmd.trim()) return { ok: false, error: 'empty command', output: '' };
    const cwd = s.resolveCwd(opts.cwd); // throws on jail escape
    const blocked = await this._gate(s, cmd, actor, opts);
    if (blocked) return { ...blocked, output: '', mode: s.mode, seq: s.seq };

    const job = async () => {
      if (actor === 'agent' && s.takeover.active) {
        if (opts.ifTakeover === 'reject') {
          return { ok: false, queued: false, takeover: true, output: '',
            error: 'user has taken over the terminal; agent commands are frozen' };
        }
        const released = await s._waitForRelease(opts.queueTimeoutMs);
        if (!released) {
          return { ok: false, queued: true, takeover: true, timedOut: true, output: '',
            error: 'still frozen by user takeover (queue timeout)' };
        }
      }
      if (s.state !== 'running') s.start();
      this._audit(s, { action: 'run', actor, command: cmd, cwd: cwd || s.cwd });
      const timeoutMs = opts.timeoutMs === undefined ? this.commandTimeoutMs : opts.timeoutMs;
      const nonce = id(8);
      const marker = `__WTERM_${nonce}`;
      const markerRe = new RegExp(`${marker}:(\\d+)\\r?\\n`);
      return new Promise((resolve) => {
        let buf = ''; let done = false;
        const finish = (extra) => {
          if (done) return; done = true;
          clearTimeout(timer);
          if (s._waiter === waiter) s._waiter = null;
          const m = buf.match(markerRe);
          const output = (m ? buf.slice(0, m.index) : buf).replace(/\r\n/g, '\n');
          resolve({
            ok: !extra.timedOut && !extra.exited,
            output, exitCode: m ? Number(m[1]) : (extra.exitCode ?? null),
            timedOut: !!extra.timedOut, exited: !!extra.exited,
            mode: s.mode, seq: s.seq, chatId: s.chatId,
          });
        };
        const waiter = {
          timedOut: false,
          feed: (data) => { buf += data; if (markerRe.test(buf)) finish({ timedOut: waiter.timedOut }); },
          finish: (extra) => finish({ timedOut: waiter.timedOut, ...extra }),
        };
        const timer = timeoutMs ? setTimeout(() => {
          waiter.timedOut = true;
          this._audit(s, { action: 'command-timeout', actor, command: cmd, timeoutMs });
          s.interrupt();
          // Give Ctrl-C a moment to flush, then resolve with partial output.
          setTimeout(() => finish({ timedOut: true }), 250).unref?.();
        }, timeoutMs) : null;
        if (timer && timer.unref) timer.unref();
        s._waiter = waiter;
        if (cwd) { try { fs.mkdirSync(cwd, { recursive: true }); s.cwd = cwd; } catch {} }
        const prefix = cwd ? `cd ${JSON.stringify(cwd)} && ` : '';
        // printf's $? is the command's exit code; marker delimits output.
        s._writeRaw(`${prefix}${cmd}\nprintf '\\n${marker}:%s\\n' "$?"\n`);
      });
    };
    // Serialise on this shell so markers/output never interleave.
    const result = s._chain.then(job, job);
    s._chain = result.then(() => {}, () => {});
    return result;
  }

  /**
   * Raw input (keystrokes). User input = takeover + straight through.
   * Agent input freezes during takeover (queued until release) and is
   * approval-gated when it contains a destructive line.
   */
  async write(chatId, data, opts = {}) {
    const actor = opts.actor || 'user';
    const s = this.open(chatId);
    const text = String(data ?? '');
    if (actor === 'user') {
      if (this.autoTakeoverOnUserInput && !s.takeover.active) s.setTakeover(true, 'user');
      s._writeRaw(text);
      return { ok: true, takeover: s.takeover.active, mode: s.mode };
    }
    if (text.includes('\n')) {
      const blocked = await this._gate(s, text, actor, opts);
      if (blocked) return { ...blocked, output: '' };
    }
    if (s.takeover.active) {
      if (opts.ifTakeover === 'reject') {
        return { ok: false, takeover: true, error: 'user has taken over; agent input frozen' };
      }
      const released = await s._waitForRelease(opts.queueTimeoutMs);
      if (!released) return { ok: false, queued: true, takeover: true, timedOut: true };
    }
    this._audit(s, { action: 'write', actor, command: text.includes('\n') ? text : undefined, bytes: text.length });
    s._writeRaw(text);
    return { ok: true, mode: s.mode };
  }

  /* -------------------------------------------------------- UI controls */
  takeover(chatId, by = 'user') { return this.open(chatId).setTakeover(true, by); }
  release(chatId, by = 'user') { return this.open(chatId).setTakeover(false, by); }
  resize(chatId, cols, rows) { return this.open(chatId).resize(cols, rows); }
  replay(chatId, sinceSeq = 0) { return this.open(chatId).replay(sinceSeq); }
  interrupt(chatId) { const s = this.open(chatId); return { ok: s.interrupt(), ...s.status() }; }
  kill(chatId, signal, reason) {
    const s = this.get(chatId);
    return s ? s.kill(signal || 'SIGTERM', reason || 'kill') : this.status(chatId);
  }

  /** Route a UI WebSocket message. actor defaults to 'user'. */
  async handleClientMessage(chatId, msg = {}, actor = 'user') {
    switch (msg.type) {
      case 'terminal:open': return { type: 'terminal:state', ...this.open(chatId, msg).status(),
        replay: this.replay(chatId, msg.sinceSeq || 0) };
      case 'terminal:input': return this.write(chatId, msg.data || '', { actor });
      case 'terminal:run': return this.run(chatId, msg.command || '', { actor, timeoutMs: msg.timeoutMs });
      case 'terminal:resize': return this.resize(chatId, msg.cols, msg.rows);
      case 'terminal:takeover': return this.takeover(chatId, actor);
      case 'terminal:release': return this.release(chatId, actor);
      case 'terminal:interrupt': return this.interrupt(chatId);
      case 'terminal:kill': return this.kill(chatId);
      case 'terminal:approve': return this.approve(msg.approvalId, { by: actor });
      case 'terminal:deny': return this.deny(msg.approvalId, { by: actor });
      case 'terminal:replay': return this.replay(chatId, msg.sinceSeq || 0);
      default: return { ok: false, error: `unknown terminal message: ${msg.type}` };
    }
  }
}
function createTerminalManager(opts) { return new TerminalManager(opts); }

/* ------------------------------------------------------------- tool defs */
/** server.js T() shape {name, desc, params}. userOnly tools must NOT be
 *  exposed to the agent — they are for the UI / Wali (takeover, approve). */
const S = { type: 'string' };
const N = { type: 'number' };
const TOOL_DEFS = [
  { name: 'terminal_open', desc: 'Open (or reuse) this chat\'s persistent terminal session; returns mode (pty/pipe), cwd, size, takeover state', params: { type: 'object', properties: { cols: N, rows: N }, required: [] } },
  { name: 'terminal_run', desc: 'Run a command in this chat\'s persistent terminal (cwd/env/state persist between calls; jailed to chat workspace; destructive commands need user approval; frozen while user has taken over)', params: { type: 'object', properties: { command: S, timeout_ms: N, cwd: S }, required: ['command'] } },
  { name: 'terminal_write', desc: 'Send raw input/keystrokes to the terminal (e.g. answer a prompt, Ctrl-C is \\u0003). Frozen while user has taken over', params: { type: 'object', properties: { data: S }, required: ['data'] } },
  { name: 'terminal_read', desc: 'Read terminal scrollback (replay). Pass since_seq from a previous read to get only new output', params: { type: 'object', properties: { since_seq: N }, required: [] } },
  { name: 'terminal_status', desc: 'Terminal session status: mode, pid, cwd, size, takeover, queued agent commands, pending approvals', params: { type: 'object', properties: {}, required: [] } },
  { name: 'terminal_resize', desc: 'Resize the terminal (cols x rows)', params: { type: 'object', properties: { cols: N, rows: N }, required: ['cols', 'rows'] } },
  { name: 'terminal_interrupt', desc: 'Send Ctrl-C to the terminal without killing the session', params: { type: 'object', properties: {}, required: [] } },
  { name: 'terminal_kill', desc: 'Kill this chat\'s terminal shell (scrollback is kept; next terminal_open/run starts a fresh shell)', params: { type: 'object', properties: {}, required: [] } },
  { name: 'terminal_takeover', desc: 'USER ONLY: take over the terminal — agent commands freeze until terminal_release', params: { type: 'object', properties: {}, required: [] }, userOnly: true },
  { name: 'terminal_release', desc: 'USER ONLY: hand the terminal back — queued agent commands resume in order', params: { type: 'object', properties: {}, required: [] }, userOnly: true },
  { name: 'terminal_approve', desc: 'USER ONLY: approve a held destructive command by approval_id; it then runs', params: { type: 'object', properties: { approval_id: S }, required: ['approval_id'] }, userOnly: true },
  { name: 'terminal_deny', desc: 'USER ONLY: deny a held destructive command by approval_id; it never runs', params: { type: 'object', properties: { approval_id: S }, required: ['approval_id'] }, userOnly: true },
];
const openAiToolDefs = () => TOOL_DEFS.filter((t) => !t.userOnly).map((t) => ({
  type: 'function',
  function: { name: t.name, description: t.desc, parameters: t.params },
}));

/** Dispatch a terminal_* tool call. ctx: {chatId, actor='agent'}. */
async function dispatchTool(mgr, name, args = {}, ctx = {}) {
  const chatId = ctx.chatId || args.chat_id || 'default';
  const actor = ctx.actor || 'agent';
  switch (name) {
    case 'terminal_open': return mgr.open(chatId, args).status();
    case 'terminal_run': return mgr.run(chatId, args.command, {
      actor, timeoutMs: args.timeout_ms, cwd: args.cwd });
    case 'terminal_write': return mgr.write(chatId, args.data, { actor });
    case 'terminal_read': return mgr.replay(chatId, args.since_seq || 0);
    case 'terminal_status': return { ...mgr.status(chatId), approvals: mgr.approvals(chatId) };
    case 'terminal_resize': return mgr.resize(chatId, args.cols, args.rows);
    case 'terminal_interrupt': return mgr.interrupt(chatId);
    case 'terminal_kill': return mgr.kill(chatId);
    case 'terminal_takeover':
      if (actor !== 'user') return { error: 'terminal_takeover is user-only' };
      return mgr.takeover(chatId, 'user');
    case 'terminal_release':
      if (actor !== 'user') return { error: 'terminal_release is user-only' };
      return mgr.release(chatId, 'user');
    case 'terminal_approve':
      if (actor !== 'user') return { error: 'terminal_approve is user-only; ask the user to approve in the UI' };
      return mgr.approve(args.approval_id, { by: 'user' });
    case 'terminal_deny':
      if (actor !== 'user') return { error: 'terminal_deny is user-only' };
      return mgr.deny(args.approval_id, { by: 'user' });
    default: return { error: `unknown terminal tool: ${name}` };
  }
}

/* --------------------------------------------------------- xterm client */
/**
 * Browser snippet (string, like lib/realtime.js CLIENT_SNIPPET).
 * Requires xterm.js globals: Terminal (+ optional FitAddon) — CDN in
 * docs/TERMINAL.md. Transport-agnostic: pass send(msg) wired to the
 * realtime socket, feed incoming events to handleMessage(msg).
 *   const wt = new WTerminal(el, { chatId, send: m => rt.publish(...) });
 *   wt.handleMessage(msg)  // terminal:output / state / takeover / approval
 * Takeover/handback buttons are rendered in a small toolbar; typing also
 * auto-takes-over server-side. localEcho:true for pipe mode (no tty echo).
 */
const CLIENT_SNIPPET = `
'use strict';
function WTerminal(el, opts) {
  opts = opts || {};
  this.el = el; this.chatId = opts.chatId || 'default';
  this.send = opts.send || function () {};
  this.onApproval = opts.onApproval || function () {};
  this.onState = opts.onState || function () {};
  this.localEcho = !!opts.localEcho;
  this.seq = 0; this.takeover = false; this.mode = null;
  var bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:8px;align-items:center;padding:6px 8px;font:12px system-ui';
  this.badge = document.createElement('span'); this.badge.textContent = 'agent driving';
  this.btn = document.createElement('button'); this.btn.type = 'button';
  this.btn.textContent = 'Take over';
  var self = this;
  this.btn.onclick = function () {
    self.send({ type: self.takeover ? 'terminal:release' : 'terminal:takeover', chatId: self.chatId });
  };
  var kill = document.createElement('button'); kill.type = 'button'; kill.textContent = 'Kill shell';
  kill.onclick = function () { self.send({ type: 'terminal:kill', chatId: self.chatId }); };
  bar.appendChild(this.badge); bar.appendChild(this.btn); bar.appendChild(kill);
  el.appendChild(bar);
  var host = document.createElement('div');
  host.style.cssText = 'width:100%;height:calc(100% - 34px);min-height:240px;background:#0b0f14';
  el.appendChild(host);
  var Term = (typeof Terminal !== 'undefined') ? Terminal : null;
  if (!Term) { host.textContent = 'xterm.js not loaded (see docs/TERMINAL.md CDN links)'; return; }
  this.term = new Term({ cursorBlink: true, fontSize: 13, scrollback: 5000,
    theme: { background: '#0b0f14', foreground: '#d6e2f0' } });
  this.term.open(host);
  if (typeof FitAddon !== 'undefined') {
    var FA = FitAddon.FitAddon || FitAddon; // UMD global shape varies by version
    this.fitAddon = new FA(); this.term.loadAddon(this.fitAddon); this.fit();
    window.addEventListener('resize', function () { self.fit(); });
  }
  this.term.onData(function (data) {
    if (self.localEcho && data !== '\\r') self.term.write(data === '\\x7f' ? '\\b \\b' : data);
    if (self.localEcho && data === '\\r') self.term.write('\\r\\n');
    self.send({ type: 'terminal:input', chatId: self.chatId, data: data });
  });
  this.send({ type: 'terminal:open', chatId: self.chatId,
    cols: this.term.cols, rows: this.term.rows, sinceSeq: 0 });
}
WTerminal.prototype.fit = function () {
  if (!this.fitAddon || !this.term) return;
  this.fitAddon.fit();
  this.send({ type: 'terminal:resize', chatId: this.chatId,
    cols: this.term.cols, rows: this.term.rows });
};
WTerminal.prototype.setTakeover = function (active) {
  this.takeover = !!active;
  this.badge.textContent = active ? 'YOU have control — agent frozen' : 'agent driving';
  this.btn.textContent = active ? 'Hand back to agent' : 'Take over';
  if (active && this.term) this.term.focus();
};
WTerminal.prototype.handleMessage = function (msg) {
  if (!msg || (msg.chatId && msg.chatId !== this.chatId)) return;
  var data = msg.data && msg.event ? msg.data : msg; // realtime envelope or raw
  var event = msg.event || msg.type;
  if (event === 'terminal:output' && this.term) {
    if (data.seq && data.seq <= this.seq) return; // dedupe after replay
    if (data.seq) this.seq = data.seq;
    this.term.write(data.data || '');
  } else if (event === 'terminal:takeover') {
    this.setTakeover(data.active);
  } else if (event === 'terminal:approval') {
    this.onApproval(data); // UI shows approve/deny -> terminal:approve
  } else if (event === 'terminal:state') {
    this.mode = data.mode; this.localEcho = data.mode === 'pipe';
    if (data.takeover) this.setTakeover(data.takeover.active);
    if (data.replay && data.replay.data && this.term) {
      this.term.write(data.replay.data); this.seq = data.replay.seq || this.seq;
    }
    this.onState(data);
  } else if (event === 'terminal:exit' && this.term) {
    this.term.write('\\r\\n[shell exited' +
      (data.exitCode != null ? ' code ' + data.exitCode : '') +
      ' — reopen to start a fresh shell]\\r\\n');
  }
};
WTerminal.prototype.dispose = function () { if (this.term) this.term.dispose(); };
if (typeof window !== 'undefined') window.WTerminal = WTerminal;
if (typeof module !== 'undefined' && module.exports) module.exports = WTerminal;
`;

module.exports = {
  TerminalManager,
  TerminalSession,
  createTerminalManager,
  TOOL_DEFS,
  toolDefinitions: TOOL_DEFS, // alias matching lib/browser.js naming
  openAiToolDefs,
  dispatchTool,
  CLIENT_SNIPPET,
  classifyCommand,
  chatIdSafe,
  _internals: { buildEnv, redactCommand, loadPty, DESTRUCTIVE, SECRET_RE },
};
