'use strict';
/**
 * W Agent — browser fleet (lib/browser-fleet.js)
 *
 * Parallel browser-task orchestration ON TOP of lib/browser.js
 * BrowserManager (which is not modified): a pool of BrowserManager
 * "slots" (one Chromium process each, per-chat contexts inside), a
 * priority+fairness task queue sized by RAM profile, pause/resume,
 * user takeover with a live screenshot stream and hand-back snapshot,
 * encrypted per-chat session persistence, a download index, crash
 * restart per slot, metrics, and planner/critic + model-routing hooks
 * for the core. Approval gates and adblock are inherited from
 * BrowserManager and are never bypassed here.
 *
 * A task is either:
 *   - run(ctx): in-process async fn driving ctx.browser (guarded facade:
 *     every action waits out pause/takeover and honours cancel), or
 *   - steps: [{tool:'browser_open',args:{url}}, ...] executed via the
 *     same guarded facade (serializable — this is what the
 *     browser_fleet_* tools submit), or
 *   - goal + planner callback: planner(task, route) -> steps.
 * Critic callback may reject a result and request one more round.
 *
 * No new dependencies. CommonJS, Node >= 18.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

/* ------------------------------------------------------------------ utils */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function safeId(s) { return String(s || 'default').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80) || 'default'; }
class FleetError extends Error { constructor(msg, code) { super(msg); this.code = code || 'FLEET_ERROR'; } }
class CancelledError extends FleetError { constructor(id) { super(`Task ${id} cancelled`, 'TASK_CANCELLED'); } }
const CRASH_RE = /(disconnected|target closed|session closed|browser has disconnected|protocol error|connection closed|websocket.*closed)/i;

/* ------------------------------------------------------------- RAM profiles
 * browsers = Chromium processes, tabs = total tabs across the fleet,
 * maxTasks = concurrent agent tasks (model loops cost RAM/CPU too).
 * See docs/BROWSER_FLEET.md for the math. */
const RAM_PROFILES = {
  '2gb':  { browsers: 1, tabs: 3,  maxTasks: 2 },
  '4gb':  { browsers: 2, tabs: 6,  maxTasks: 4 },
  '8gb':  { browsers: 4, tabs: 12, maxTasks: 8 },
  '16gb': { browsers: 6, tabs: 24, maxTasks: 12 },
};
function profileForRamGb(gb) {
  if (gb <= 2.5) return { name: '2gb', ...RAM_PROFILES['2gb'] };
  if (gb <= 5) return { name: '4gb', ...RAM_PROFILES['4gb'] };
  if (gb <= 10) return { name: '8gb', ...RAM_PROFILES['8gb'] };
  return { name: '16gb', ...RAM_PROFILES['16gb'] };
}
function resolveProfile(opts = {}) {
  if (opts.profile && typeof opts.profile === 'object') {
    const p = { name: 'custom', browsers: 2, tabs: 6, maxTasks: 4, ...opts.profile };
    return p;
  }
  if (opts.profile && RAM_PROFILES[opts.profile]) return { name: opts.profile, ...RAM_PROFILES[opts.profile] };
  const gb = opts.ramGb || Number(process.env.FLEET_RAM_GB || 0) ||
    Math.round(os.totalmem() / (1024 ** 3));
  const p = profileForRamGb(gb);
  if (opts.browsers) p.browsers = opts.browsers;
  if (opts.tabs) p.tabs = opts.tabs;
  if (opts.maxTasks) p.maxTasks = opts.maxTasks;
  return p;
}

/* ------------------------------------------------- session crypto (at rest)
 * AES-256-GCM. Key: opts.sessionKey / env FLEET_SESSION_KEY (any string;
 * sha256-derived). Cookies are credentials — plaintext persistence is
 * refused unless allowPlaintextSessions:true is set explicitly. */
function deriveKey(secret) { return crypto.createHash('sha256').update(String(secret)).digest(); }
function encryptJSON(obj, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), data: ct.toString('base64') };
}
function decryptJSON(blob, secret) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret),
    Buffer.from(blob.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
  return JSON.parse(Buffer.concat(
    [decipher.update(Buffer.from(blob.data, 'base64')), decipher.final()]).toString('utf8'));
}

/* ------------------------------------------------------------------- fleet */
const TASK_STATES = ['queued', 'running', 'paused', 'takeover', 'done', 'failed', 'cancelled'];
const TERMINAL = new Set(['done', 'failed', 'cancelled']);
// Guarded facade methods -> BrowserManager methods (chatId bound per task).
const FACADE = ['openTab', 'navigate', 'back', 'reload', 'click', 'fill', 'type',
  'submit', 'pressKey', 'scroll', 'waitFor', 'evaluate', 'screenshot', 'pdf',
  'domText', 'snapshot', 'cookies', 'setCookies', 'clearStorage', 'listTabs',
  'closeTab', 'waitDownload', 'listDownloads', 'readUrl'];
// browser_* tool name (lib/browser.js) -> facade call, for steps/userAction.
const STEP_TOOLS = {
  browser_open: (b, a) => b.openTab(a.url),
  browser_navigate: (b, a) => b.navigate(a.tabId, a.url),
  browser_read: (b, a) => b.domText(a.tabId, a),
  browser_snapshot: (b, a) => b.snapshot(a.tabId, a),
  browser_screenshot: (b, a) => b.screenshot(a.tabId, a),
  browser_click: (b, a) => b.click(a.tabId, a),
  browser_fill: (b, a) => b.fill(a.tabId, a.fields),
  browser_submit: (b, a) => b.submit(a.tabId, a.selector),
  browser_scroll: (b, a) => b.scroll(a.tabId, a),
  browser_wait: (b, a) => b.waitFor(a.tabId, a),
  browser_tabs: (b) => b.listTabs(),
  browser_close_tab: (b, a) => b.closeTab(a.tabId),
};

class BrowserFleet extends EventEmitter {
  /**
   * @param {object} [opts]
   * @param {string|object} [opts.profile] '4gb'|'8gb'|... or {browsers,tabs,maxTasks}
   *        (default: from FLEET_RAM_GB or os.totalmem())
   * @param {Function} [opts.createManager] (slotIndex, managerOpts) => BrowserManager-like
   *        (tests inject mocks; default requires ./browser)
   * @param {object} [opts.managerOpts] passed to each BrowserManager
   *        (chromiumPath, wsEndpoint, adblock, blockMedia, viewport, ...)
   * @param {Function} [opts.approve] async ({action,chatId,url,detail,taskId}) => bool
   *        — forwarded into every manager; fleet adds taskId. No approver =
   *        sensitive actions throw APPROVAL_REQUIRED (inherited behaviour).
   * @param {Function} [opts.publish] (channel,event,data,opts) realtime hook
   *        (lib/realtime.js Realtime.publish shape). Frames go volatile to
   *        `task:<id>` as 'browser:frame'; state changes as 'browser:state'.
   * @param {Function} [opts.onFrame] (frame) => void, same payload as publish.
   * @param {Function} [opts.planner] async (task, route) => steps[]
   * @param {Function} [opts.critic]  async (task, result, route) =>
   *        {ok:boolean, note?, steps?} — !ok re-runs (steps if given, else
   *        planner again) up to maxCriticRounds.
   * @param {Function} [opts.onHandback] async (task, snapshot) => void
   * @param {object} [opts.routes] model routing by task type:
   *        {research:{model:'...'}, shopping:{...}, default:{...}}
   * @param {string} [opts.dataDir] sessions + download index root
   * @param {string} [opts.sessionKey] default env FLEET_SESSION_KEY
   * @param {number} [opts.frameFps=2] live-view frame rate during takeover
   * @param {string} [opts.liveView='takeover'] 'takeover'|'always'|'off'
   * @param {number} [opts.agingMs=30000] queue aging: +1 effective priority
   *        per agingMs waited (anti-starvation)
   * @param {number} [opts.maxRestarts=2] crash requeues per task
   * @param {Function} [opts.now] clock injection (tests)
   */
  constructor(opts = {}) {
    super();
    this.opts = {
      dataDir: opts.dataDir || path.join(process.env.WORKSPACE_DIR || path.join(process.cwd(), 'data'), 'browser-fleet'),
      sessionKey: opts.sessionKey || process.env.FLEET_SESSION_KEY || '',
      allowPlaintextSessions: !!opts.allowPlaintextSessions,
      frameFps: Math.min(Math.max(opts.frameFps || 2, 0.2), 10),
      liveView: opts.liveView || 'takeover',
      agingMs: opts.agingMs ?? 30000,
      maxRestarts: opts.maxRestarts ?? 2,
      maxCriticRounds: opts.maxCriticRounds ?? 1,
      taskTimeoutMs: opts.taskTimeoutMs || 0,
      watchdogMs: opts.watchdogMs || 0,
      managerOpts: opts.managerOpts || {},
      routes: opts.routes || {},
      approve: opts.approve || null,
      publish: opts.publish || null,
      onFrame: opts.onFrame || null,
      planner: opts.planner || null,
      critic: opts.critic || null,
      onHandback: opts.onHandback || null,
      now: opts.now || (() => Date.now()),
    };
    this.profile = resolveProfile(opts);
    this.tabsPerBrowser = Math.max(1, Math.ceil(this.profile.tabs / this.profile.browsers));
    this._createManager = opts.createManager || ((i, mo) => {
      const { BrowserManager } = require('./browser');
      return new BrowserManager(mo);
    });
    this.slots = [];           // {index, manager, chats:Set, reservedTabs, restarts, crashed}
    for (let i = 0; i < this.profile.browsers; i++) this.slots.push(this._makeSlot(i));
    this.tasks = new Map();    // id -> task
    this.chatSlot = new Map(); // chatId -> slot index (affinity: session lives there)
    this.chatServed = new Map(); // chatId -> tasks started (fairness)
    this.downloads = new Map();  // id -> entry
    this._seq = 0;
    this.metricsData = { submitted: 0, done: 0, failed: 0, cancelled: 0,
      pauses: 0, takeovers: 0, handbacks: 0, framesSent: 0, framesDropped: 0,
      approvalsAsked: 0, approvalsDenied: 0, crashes: 0, restarts: 0,
      sessionsExported: 0, sessionsImported: 0, waitMsTotal: 0, waitCount: 0,
      runMsTotal: 0, peakConcurrent: 0 };
    if (this.opts.watchdogMs > 0) {
      this._watchdog = setInterval(() => this.checkHealth().catch(() => {}), this.opts.watchdogMs);
      if (this._watchdog.unref) this._watchdog.unref();
    }
  }

  _makeSlot(index) {
    const slot = { index, chats: new Set(), reservedTabs: 0, restarts: 0, crashed: false, manager: null };
    slot.manager = this._createManager(index, {
      ...this.opts.managerOpts,
      maxTabs: this.tabsPerBrowser,
      dataDir: this.opts.managerOpts.dataDir
        ? path.join(this.opts.managerOpts.dataDir, `slot-${index}`)
        : path.join(this.opts.dataDir, `slot-${index}`),
      approve: async (a) => {
        this.metricsData.approvalsAsked++;
        const task = [...this.tasks.values()].find(
          (t) => t.chatId === safeId(a.chatId) && !TERMINAL.has(t.state));
        this.emit('approval', { ...a, taskId: task ? task.id : null });
        if (!this.opts.approve) { this.metricsData.approvalsDenied++; return false; }
        const ok = await this.opts.approve({ ...a, taskId: task ? task.id : null });
        if (!ok) this.metricsData.approvalsDenied++;
        return !!ok;
      },
    });
    return slot;
  }

  /* ------------------------------------------------------------ routing */
  routeFor(type) {
    return this.opts.routes[type] || this.opts.routes.default || {};
  }

  /* -------------------------------------------------------------- submit */
  /**
   * @returns task record (live object; use getTask() for a snapshot view)
   */
  submit(spec = {}) {
    if (!spec.run && !spec.steps && !spec.goal)
      throw new FleetError('submit needs run(ctx), steps[], or goal (+planner)', 'BAD_TASK');
    if (spec.goal && !spec.steps && !spec.run && !this.opts.planner)
      throw new FleetError('goal tasks need a planner callback (core owns the model)', 'NO_PLANNER');
    const id = spec.id || `bt-${(++this._seq).toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    if (this.tasks.has(id)) throw new FleetError(`Duplicate task id ${id}`, 'DUPLICATE_TASK');
    const task = {
      id, chatId: safeId(spec.chatId), goal: spec.goal || '', type: spec.type || 'default',
      priority: Number(spec.priority || 0),
      estTabs: Math.min(Math.max(1, spec.estTabs || 1), this.tabsPerBrowser),
      state: 'queued', run: spec.run || null, steps: spec.steps || null, stepIndex: 0,
      restartable: spec.restartable !== false,
      timeoutMs: spec.timeoutMs ?? this.opts.taskTimeoutMs,
      slotIndex: null, tabIds: new Set(), attempts: 0, criticRounds: 0,
      result: null, error: null, history: [], gateWaiters: [],
      enqueuedAt: this.opts.now(), startedAt: null, finishedAt: null,
      pausedFrom: null, takeoverBy: null, handbackSnapshot: null,
      frameSeq: 0, frameTimer: null, frameInFlight: false, route: this.routeFor(spec.type),
    };
    this.tasks.set(id, task);
    this.metricsData.submitted++;
    this._setState(task, 'queued');
    this._pump();
    return task;
  }

  getTask(id) { const t = this.tasks.get(id); return t ? this._view(t) : null; }
  listTasks(filter = {}) {
    return [...this.tasks.values()]
      .filter((t) => (!filter.chatId || t.chatId === safeId(filter.chatId)) &&
                     (!filter.state || t.state === filter.state))
      .map((t) => this._view(t));
  }
  _view(t) {
    return { id: t.id, chatId: t.chatId, goal: t.goal, type: t.type, priority: t.priority,
      state: t.state, slotIndex: t.slotIndex, tabIds: [...t.tabIds], attempts: t.attempts,
      stepIndex: t.stepIndex, stepsTotal: t.steps ? t.steps.length : null,
      enqueuedAt: t.enqueuedAt, startedAt: t.startedAt, finishedAt: t.finishedAt,
      takeoverBy: t.takeoverBy, handbackSnapshot: t.handbackSnapshot,
      result: t.result, error: t.error ? String(t.error.message || t.error) : null,
      history: t.history.slice(-20) };
  }
  _setState(task, state, note) {
    task.state = state;
    task.history.push({ state, at: this.opts.now(), note: note || null });
    const view = this._view(task);
    this.emit('task:state', view);
    this.emit(`task:${state}`, view);
    if (this.opts.publish) {
      try { this.opts.publish(`task:${task.id}`, 'browser:state', view, {}); } catch {}
      try { this.opts.publish(`chat:${task.chatId}`, 'browser:state', view, {}); } catch {}
    }
  }
  _mustTask(id) {
    const t = this.tasks.get(id);
    if (!t) throw new FleetError(`Unknown task ${id}`, 'UNKNOWN_TASK');
    return t;
  }

  /* ------------------------------------------------------------ scheduler
   * Capacity: concurrent tasks <= profile.maxTasks, reserved tabs per slot
   * <= tabsPerBrowser, total reserved <= profile.tabs. Pick order:
   * effective priority (priority + aging) desc, then least-served chat
   * (fairness), then FIFO. Chat affinity: a chat stays on its slot so its
   * context/session is reused; it waits if that slot is full. */
  _running() { return [...this.tasks.values()].filter((t) => ['running', 'paused', 'takeover'].includes(t.state) && t.startedAt && !TERMINAL.has(t.state)); }
  _slotFor(task) {
    const affinity = this.chatSlot.get(task.chatId);
    const fits = (s) => !s.crashed && s.reservedTabs + task.estTabs <= this.tabsPerBrowser;
    if (affinity !== undefined) {
      const s = this.slots[affinity];
      return fits(s) ? s : null; // wait for its own slot (session continuity)
    }
    return this.slots.filter(fits).sort((a, b) => a.reservedTabs - b.reservedTabs)[0] || null;
  }
  _pump() {
    const active = this._running().length;
    this.metricsData.peakConcurrent = Math.max(this.metricsData.peakConcurrent, active);
    if (active >= this.profile.maxTasks) return;
    const now = this.opts.now();
    const queued = [...this.tasks.values()]
      .filter((t) => t.state === 'queued')
      .sort((a, b) => {
        const ea = a.priority + Math.floor((now - a.enqueuedAt) / this.opts.agingMs);
        const eb = b.priority + Math.floor((now - b.enqueuedAt) / this.opts.agingMs);
        if (eb !== ea) return eb - ea;
        const sa = this.chatServed.get(a.chatId) || 0, sb = this.chatServed.get(b.chatId) || 0;
        if (sa !== sb) return sa - sb;
        return a.enqueuedAt - b.enqueuedAt;
      });
    for (const task of queued) {
      if (this._running().length >= this.profile.maxTasks) break;
      const slot = this._slotFor(task);
      if (!slot) continue; // may fit a later task on another slot
      this._start(task, slot);
    }
  }
  _start(task, slot) {
    task.slotIndex = slot.index;
    task._reservation = slot.index;
    this.chatSlot.set(task.chatId, slot.index);
    slot.chats.add(task.chatId);
    slot.reservedTabs += task.estTabs;
    task.startedAt = task.startedAt || this.opts.now();
    this.chatServed.set(task.chatId, (this.chatServed.get(task.chatId) || 0) + 1);
    this.metricsData.waitMsTotal += this.opts.now() - task.enqueuedAt;
    this.metricsData.waitCount++;
    this._setState(task, 'running', `slot ${slot.index}`);
    if (this.opts.liveView === 'always') this.startLiveView(task.id);
    task._promise = this._execute(task, slot).catch(() => {}); // handled inside
  }

  async _execute(task, slot) {
    const ctx = this._ctx(task, slot);
    try {
      let result;
      for (;;) {
        result = task.run ? await this._withTimeout(task, () => task.run(ctx))
                          : await this._runSteps(task, ctx);
        if (!this.opts.critic || task.criticRounds >= this.opts.maxCriticRounds) break;
        const verdict = await this.opts.critic(this._view(task), result, task.route);
        if (!verdict || verdict.ok) break;
        task.criticRounds++;
        task.history.push({ state: 'critic-retry', at: this.opts.now(), note: verdict.note || null });
        if (verdict.steps) { task.steps = verdict.steps; task.stepIndex = 0; task.run = null; }
        else if (!task.run && this.opts.planner) {
          task.steps = await this.opts.planner(this._view(task), task.route);
          task.stepIndex = 0;
        } // run() tasks simply re-run; they can read ctx.criticNote
        ctx.criticNote = verdict.note || null;
      }
      if (task.state === 'cancelled') return;
      task.result = result === undefined ? null : result;
      task.finishedAt = this.opts.now();
      this.metricsData.done++;
      this.metricsData.runMsTotal += task.finishedAt - task.startedAt;
      this._setState(task, 'done');
    } catch (err) {
      if (err instanceof CancelledError || task.state === 'cancelled') {
        if (task.state !== 'cancelled') this._finishCancel(task);
        return;
      }
      if (CRASH_RE.test(String(err && err.message)) && task.restartable &&
          task.attempts < this.opts.maxRestarts) {
        task.attempts++;
        task.history.push({ state: 'crash-requeue', at: this.opts.now(), note: String(err.message) });
        await this._restartSlot(slot, err).catch(() => {});
        this._release(task, slot);
        task.slotIndex = null;
        this._setState(task, 'queued', 'crash restart');
        this._pump();
        return;
      }
      task.error = err;
      task.finishedAt = this.opts.now();
      this.metricsData.failed++;
      this._setState(task, 'failed', String(err && err.message));
    } finally {
      this.stopLiveView(task.id);
      if (TERMINAL.has(task.state)) { this._release(task, slot); this._pump(); }
    }
  }
  _release(task, slot) {
    // Idempotent: exactly one decrement per reservation (cancel + finally,
    // crash-requeue + finally, etc. must not steal another task's tabs).
    if (slot && task._reservation === slot.index) {
      slot.reservedTabs = Math.max(0, slot.reservedTabs - task.estTabs);
      task._reservation = null;
    }
  }
  async _withTimeout(task, fn) {
    if (!task.timeoutMs) return fn();
    let timer;
    try {
      return await Promise.race([fn(), new Promise((_, rej) => {
        timer = setTimeout(() => rej(new FleetError(
          `Task ${task.id} timed out after ${task.timeoutMs}ms`, 'TASK_TIMEOUT')), task.timeoutMs);
        if (timer.unref) timer.unref();
      })]);
    } finally { clearTimeout(timer); }
  }
  async _runSteps(task, ctx) {
    if (!task.steps) {
      task.steps = await this.opts.planner(this._view(task), task.route);
      if (!Array.isArray(task.steps)) throw new FleetError('planner must return steps[]', 'BAD_PLAN');
    }
    const results = [];
    while (task.stepIndex < task.steps.length) {
      await ctx.checkpoint();
      const step = task.steps[task.stepIndex];
      const fn = STEP_TOOLS[step.tool];
      if (!fn) throw new FleetError(`Unknown step tool ${step.tool}`, 'BAD_STEP');
      results.push(await fn(ctx.browser, step.args || {}));
      task.stepIndex++;
    }
    return { steps: results };
  }

  /* ------------------------------------------------- guarded browser facade
   * Every agent action passes the gate: it waits while paused/takeover,
   * and throws CancelledError after cancel. In-flight actions are not
   * aborted (unsafe mid-CDP); the freeze applies to the NEXT action. */
  async _gate(task) {
    while (task.state === 'paused' || task.state === 'takeover') {
      await new Promise((resolve, reject) => task.gateWaiters.push({ resolve, reject }));
    }
    if (task.state === 'cancelled') throw new CancelledError(task.id);
    if (task.state === 'failed' || task.state === 'done')
      throw new FleetError(`Task ${task.id} already ${task.state}`, 'TASK_TERMINAL');
  }
  _releaseGate(task, err) {
    const waiters = task.gateWaiters.splice(0);
    for (const w of waiters) err ? w.reject(err) : w.resolve();
  }
  _ctx(task, slot) {
    const fleet = this;
    const browser = {};
    for (const name of FACADE) {
      browser[name] = async (...args) => {
        await fleet._gate(task);
        const mgr = slot.manager;
        if (typeof mgr[name] !== 'function')
          throw new FleetError(`BrowserManager has no ${name}()`, 'NO_METHOD');
        // Facade drops chatId: manager methods are (chatId, tabId?, ...).
        const out = name === 'listTabs' || name === 'listDownloads' || name === 'waitDownload'
          ? await mgr[name](task.chatId, ...args)
          : name === 'openTab' || name === 'readUrl'
            ? await mgr[name](task.chatId, ...args)
            : await mgr[name](task.chatId, args[0], ...args.slice(1));
        if (name === 'openTab' && out && out.tabId) task.tabIds.add(out.tabId);
        if (name === 'closeTab' && args[0]) task.tabIds.delete(args[0]);
        return out;
      };
    }
    return {
      task: this._view(task), chatId: task.chatId, browser, route: task.route,
      criticNote: null,
      checkpoint: async () => { await fleet._gate(task); return task.handbackSnapshot; },
      isCancelled: () => task.state === 'cancelled',
      state: () => task.state,
      // Agent-initiated screenshot for vision loops (also gated).
      frame: () => browser.screenshot([...task.tabIds].at(-1), { format: 'jpeg' }),
    };
  }
  /** External single action on a running task (core stepping). Gated. */
  async act(taskId, tool, args = {}) {
    const task = this._mustTask(taskId);
    if (TERMINAL.has(task.state)) throw new FleetError(`Task ${taskId} is ${task.state}`, 'TASK_TERMINAL');
    const slot = this.slots[task.slotIndex ?? this.chatSlot.get(task.chatId)];
    if (!slot) throw new FleetError(`Task ${taskId} has no browser slot yet`, 'NO_SLOT');
    const fn = STEP_TOOLS[tool];
    if (!fn) throw new FleetError(`Unknown tool ${tool}`, 'BAD_STEP');
    return fn(this._ctx(task, slot).browser, args);
  }

  /* ------------------------------------------------------- pause / resume */
  pause(taskId) {
    const task = this._mustTask(taskId);
    if (task.state === 'queued') { task.pausedFrom = 'queued'; this.metricsData.pauses++; this._setState(task, 'paused'); return this._view(task); }
    if (task.state !== 'running') throw new FleetError(`Cannot pause ${task.state} task`, 'BAD_STATE');
    task.pausedFrom = 'running'; this.metricsData.pauses++;
    this._setState(task, 'paused');
    return this._view(task);
  }
  resume(taskId) {
    const task = this._mustTask(taskId);
    if (task.state !== 'paused') throw new FleetError(`Cannot resume ${task.state} task`, 'BAD_STATE');
    const back = task.pausedFrom === 'queued' ? 'queued' : 'running';
    task.pausedFrom = null;
    this._setState(task, back);
    this._releaseGate(task);
    if (back === 'queued') this._pump();
    return this._view(task);
  }
  cancel(taskId) {
    const task = this._mustTask(taskId);
    if (TERMINAL.has(task.state)) return this._view(task);
    this._finishCancel(task);
    return this._view(task);
  }
  _finishCancel(task) {
    this.stopLiveView(task.id);
    task.finishedAt = this.opts.now();
    this.metricsData.cancelled++;
    this._setState(task, 'cancelled');
    this._releaseGate(task, new CancelledError(task.id));
    const slot = task.slotIndex !== null ? this.slots[task.slotIndex] : null;
    if (slot) this._release(task, slot);
    this._pump();
  }
  /** Resolve when the task reaches a terminal state. */
  async waitFor(taskId, timeoutMs = 0) {
    const task = this._mustTask(taskId);
    const start = Date.now();
    while (!TERMINAL.has(task.state)) {
      if (timeoutMs && Date.now() - start > timeoutMs)
        throw new FleetError(`waitFor ${taskId} timed out (state ${task.state})`, 'WAIT_TIMEOUT');
      await sleep(10);
    }
    return this._view(task);
  }

  /* ------------------------------------------------------------- takeover
   * Freeze agent actions, stream live frames to the user, let the user
   * drive via userAction(), then hand back with a state snapshot so the
   * agent re-plans from what the user left on screen. Approval gates
   * still apply to user actions (manager enforces them). */
  async takeover(taskId, { by = 'user' } = {}) {
    const task = this._mustTask(taskId);
    if (!['running', 'paused'].includes(task.state))
      throw new FleetError(`Cannot take over ${task.state} task`, 'BAD_STATE');
    task.takeoverBy = by;
    this.metricsData.takeovers++;
    this._setState(task, 'takeover', `by ${by}`);
    if (this.opts.liveView !== 'off') this.startLiveView(taskId);
    return this._view(task);
  }
  async userAction(taskId, tool, args = {}) {
    const task = this._mustTask(taskId);
    if (task.state !== 'takeover')
      throw new FleetError('userAction requires takeover state', 'BAD_STATE');
    const slot = this.slots[task.slotIndex];
    const fn = STEP_TOOLS[tool];
    if (!fn) throw new FleetError(`Unknown tool ${tool}`, 'BAD_STEP');
    // Ungated facade: the human is driving. Manager approval gates remain.
    const mgr = slot.manager; const chatId = task.chatId;
    const browser = {};
    for (const name of FACADE) browser[name] = (...a) =>
      (name === 'listTabs' || name === 'listDownloads' || name === 'waitDownload' ||
       name === 'openTab' || name === 'readUrl')
        ? mgr[name](chatId, ...a) : mgr[name](chatId, a[0], ...a.slice(1));
    const out = await fn(browser, args);
    if (tool === 'browser_open' && out && out.tabId) task.tabIds.add(out.tabId);
    this._frame(task).catch(() => {}); // immediate refresh after human action
    return out;
  }
  async handback(taskId, { note } = {}) {
    const task = this._mustTask(taskId);
    if (task.state !== 'takeover')
      throw new FleetError(`Cannot hand back ${task.state} task`, 'BAD_STATE');
    const snapshot = await this._snapshot(task).catch((e) => ({ error: String(e.message) }));
    task.handbackSnapshot = { ...snapshot, note: note || null, at: this.opts.now(), by: task.takeoverBy };
    task.takeoverBy = null;
    this.metricsData.handbacks++;
    if (this.opts.liveView !== 'always') this.stopLiveView(taskId);
    this._setState(task, 'running', 'handback');
    this._releaseGate(task);
    if (this.opts.onHandback) {
      try { await this.opts.onHandback(this._view(task), task.handbackSnapshot); } catch {}
    }
    return { task: this._view(task), snapshot: task.handbackSnapshot };
  }
  async _snapshot(task) {
    const slot = this.slots[task.slotIndex];
    const mgr = slot.manager;
    const tabs = mgr.listTabs ? mgr.listTabs(task.chatId) : [];
    const tabId = [...task.tabIds].at(-1) || (tabs.at(-1) && tabs.at(-1).tabId);
    let page = null;
    if (tabId && mgr.domText) {
      const d = await mgr.domText(task.chatId, tabId, { maxChars: 4000 }).catch(() => null);
      if (d) page = { url: d.url, title: d.title, textExcerpt: (d.text || '').slice(0, 2000),
        controls: (d.controls || []).slice(0, 30) };
    }
    let cookies = 0;
    if (tabId && mgr.cookies) cookies = (await mgr.cookies(task.chatId, tabId).catch(() => [])).length;
    return { tabs, tabId: tabId || null, page, cookieCount: cookies, frameSeq: task.frameSeq };
  }

  /* ------------------------------------------------------------ live view */
  startLiveView(taskId) {
    const task = this._mustTask(taskId);
    if (task.frameTimer || TERMINAL.has(task.state)) return;
    const interval = Math.round(1000 / this.opts.frameFps);
    task.frameTimer = setInterval(() => { this._frame(task).catch(() => {}); }, interval);
    if (task.frameTimer.unref) task.frameTimer.unref();
    this._frame(task).catch(() => {});
  }
  stopLiveView(taskId) {
    const task = this.tasks.get(taskId);
    if (task && task.frameTimer) { clearInterval(task.frameTimer); task.frameTimer = null; }
  }
  async _frame(task) {
    if (task.frameInFlight || TERMINAL.has(task.state)) { this.metricsData.framesDropped++; return null; }
    const slot = this.slots[task.slotIndex];
    if (!slot || !slot.manager.screenshot) return null;
    const tabId = [...task.tabIds].at(-1);
    if (!tabId) return null;
    task.frameInFlight = true;
    try {
      const shot = await slot.manager.screenshot(task.chatId, tabId, { format: 'jpeg' });
      const frame = { taskId: task.id, chatId: task.chatId, tabId, seq: ++task.frameSeq,
        ts: this.opts.now(), mime: shot.mime || 'image/jpeg', bytes: shot.bytes,
        base64: shot.base64 || null, state: task.state };
      this.metricsData.framesSent++;
      this.emit('frame', frame);
      if (this.opts.onFrame) { try { this.opts.onFrame(frame); } catch {} }
      if (this.opts.publish) {
        try { this.opts.publish(`task:${task.id}`, 'browser:frame', frame, { volatile: true }); } catch {}
      }
      return frame;
    } finally { task.frameInFlight = false; }
  }

  /* -------------------------------------------------- session persistence
   * Export: cookies (all tabs) + localStorage/sessionStorage for each
   * open tab's origin + tab URLs. Import: open tab, set cookies, visit
   * origin, restore storage. Stored AES-256-GCM at rest (see header).
   * Honest limit: storage for origins with no open tab is not captured
   * (Chromium partitions it per origin; cookies are captured fully). */
  _sessionFile(chatId) {
    return path.join(this.opts.dataDir, 'sessions', `${safeId(chatId)}.session.json`);
  }
  async exportSession(chatId, { persist = true } = {}) {
    chatId = safeId(chatId);
    const slot = this.slots[this.chatSlot.get(chatId)];
    if (!slot) throw new FleetError(`No browser slot for chat ${chatId}`, 'NO_SLOT');
    const mgr = slot.manager;
    const tabs = mgr.listTabs ? mgr.listTabs(chatId) : [];
    const cookiesByKey = new Map();
    const origins = [];
    for (const t of tabs) {
      if (mgr.cookies) for (const c of await mgr.cookies(chatId, t.tabId).catch(() => []))
        cookiesByKey.set(`${c.domain}|${c.path}|${c.name}`, c);
      if (mgr.evaluate && t.url && /^https?:/.test(t.url)) {
        const store = await mgr.evaluate(chatId, t.tabId,
          `() => ({ origin: location.origin,
             local: Object.fromEntries(Object.entries(localStorage)),
             session: Object.fromEntries(Object.entries(sessionStorage)) })`)
          .catch(() => null);
        if (store && store.origin && !origins.some((o) => o.origin === store.origin))
          origins.push(store);
      }
    }
    const session = { v: 1, chatId, exportedAt: this.opts.now(),
      tabs: tabs.map((t) => t.url).filter(Boolean),
      cookies: [...cookiesByKey.values()], origins };
    this.metricsData.sessionsExported++;
    if (persist) this._persistSession(session);
    return session;
  }
  _persistSession(session) {
    const file = this._sessionFile(session.chatId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let payload;
    if (this.opts.sessionKey) payload = { encrypted: true, ...encryptJSON(session, this.opts.sessionKey) };
    else if (this.opts.allowPlaintextSessions) payload = { encrypted: false, session };
    else throw new FleetError(
      'Refusing to persist cookies in plaintext: set FLEET_SESSION_KEY (or allowPlaintextSessions:true)',
      'SESSION_KEY_REQUIRED');
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return file;
  }
  loadPersistedSession(chatId) {
    const file = this._sessionFile(chatId);
    if (!fs.existsSync(file)) return null;
    const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!payload.encrypted) return payload.session;
    if (!this.opts.sessionKey)
      throw new FleetError('Session is encrypted but FLEET_SESSION_KEY is not set', 'SESSION_KEY_REQUIRED');
    return decryptJSON(payload, this.opts.sessionKey);
  }
  async importSession(chatId, session) {
    chatId = safeId(chatId);
    session = session || this.loadPersistedSession(chatId);
    if (!session) throw new FleetError(`No persisted session for chat ${chatId}`, 'NO_SESSION');
    let slot = this.slots[this.chatSlot.get(chatId)];
    if (!slot) {
      slot = this.slots.filter((s) => !s.crashed)
        .sort((a, b) => a.reservedTabs - b.reservedTabs)[0];
      if (!slot) throw new FleetError('No live browser slot', 'NO_SLOT');
      this.chatSlot.set(chatId, slot.index);
      slot.chats.add(chatId);
    }
    const mgr = slot.manager;
    const firstUrl = (session.tabs || []).find((u) => /^https?:/.test(u)) ||
      (session.origins[0] && session.origins[0].origin) || 'about:blank';
    const { tabId } = await mgr.openTab(chatId, firstUrl === 'about:blank' ? undefined : firstUrl);
    if (session.cookies && session.cookies.length && mgr.setCookies)
      await mgr.setCookies(chatId, tabId, session.cookies);
    for (const o of session.origins || []) {
      if (!mgr.evaluate) break;
      await mgr.navigate(chatId, tabId, o.origin + '/').catch(() => {});
      const local = JSON.stringify(o.local || {}), sess = JSON.stringify(o.session || {});
      await mgr.evaluate(chatId, tabId,
        `() => { for (const [k,v] of Object.entries(${local})) localStorage.setItem(k,v);
                 for (const [k,v] of Object.entries(${sess})) sessionStorage.setItem(k,v);
                 return true; }`).catch(() => {});
    }
    const finalUrl = (session.tabs || []).at(-1);
    if (finalUrl && /^https?:/.test(finalUrl))
      await mgr.navigate(chatId, tabId, finalUrl).catch(() => {});
    this.metricsData.sessionsImported++;
    return { chatId, tabId, slotIndex: slot.index,
      cookies: (session.cookies || []).length, origins: (session.origins || []).length };
  }
  deletePersistedSession(chatId) {
    const file = this._sessionFile(chatId);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return { deleted: true, chatId: safeId(chatId) };
  }

  /* ------------------------------------------------------- download index */
  _downloadId(chatId, name, mtimeMs) {
    return crypto.createHash('sha1').update(`${chatId}|${name}|${mtimeMs}`).digest('hex').slice(0, 12);
  }
  /** Scan every slot's per-chat download dirs and refresh the index. */
  indexDownloads(chatId) {
    const chats = chatId ? [safeId(chatId)]
      : [...new Set([...this.chatSlot.keys(), ...this.slots.flatMap((s) => [...s.chats])])];
    let added = 0;
    for (const c of chats) {
      const slot = this.slots[this.chatSlot.get(c)];
      if (!slot || !slot.manager.listDownloads) continue;
      for (const f of slot.manager.listDownloads(c)) {
        let st; try { st = fs.statSync(f.path); } catch { continue; }
        if (f.name.endsWith('.crdownload')) continue;
        const id = this._downloadId(c, f.name, Math.round(st.mtimeMs));
        if (!this.downloads.has(id)) added++;
        this.downloads.set(id, { id, chatId: c, name: f.name, path: f.path,
          bytes: st.size, mtime: Math.round(st.mtimeMs), slotIndex: slot.index });
      }
    }
    // prune vanished files
    for (const [id, e] of this.downloads) if (!fs.existsSync(e.path)) this.downloads.delete(id);
    return { indexed: this.downloads.size, added };
  }
  listDownloads(chatId) {
    this.indexDownloads(chatId);
    return [...this.downloads.values()]
      .filter((e) => !chatId || e.chatId === safeId(chatId))
      .sort((a, b) => b.mtime - a.mtime);
  }
  downloadStats() {
    const all = [...this.downloads.values()];
    return { files: all.length, bytes: all.reduce((n, e) => n + e.bytes, 0) };
  }

  /* -------------------------------------------------------- crash restart */
  async _restartSlot(slot, cause) {
    this.metricsData.crashes++;
    slot.crashed = true;
    const chats = [...slot.chats];
    // Best-effort session rescue before teardown (may already be dead).
    const rescued = new Map();
    for (const c of chats) {
      const s = await this.exportSession(c, { persist: false }).catch(() => null);
      if (s && (s.cookies.length || s.origins.length)) rescued.set(c, s);
      else { const p = this.loadPersistedSession(c); if (p) rescued.set(c, p); }
    }
    try { await slot.manager.close(); } catch {}
    const fresh = this._makeSlot(slot.index);
    fresh.chats = new Set(chats);
    fresh.restarts = slot.restarts + 1;
    this.slots[slot.index] = fresh;
    this.metricsData.restarts++;
    this.emit('slot:restarted', { slotIndex: slot.index, cause: cause ? String(cause.message || cause) : null });
    for (const [c, s] of rescued) await this.importSession(c, s).catch(() => {});
    return fresh;
  }
  /** Watchdog/manual: restart slots whose browser died under live tasks. */
  async checkHealth() {
    const restarted = [];
    for (const slot of [...this.slots]) {
      const st = slot.manager.status ? slot.manager.status() : {};
      const liveTasks = [...this.tasks.values()].some(
        (t) => t.slotIndex === slot.index && !TERMINAL.has(t.state));
      if (liveTasks && st.running === false && slot.reservedTabs > 0) {
        await this._restartSlot(slot, new Error('browser disconnected (watchdog)'));
        restarted.push(slot.index);
        // Requeue that slot's live tasks (steps resume at stepIndex).
        for (const t of this.tasks.values()) {
          if (t.slotIndex === slot.index && !TERMINAL.has(t.state) && t.restartable &&
              t.attempts < this.opts.maxRestarts) {
            t.attempts++; t.slotIndex = null;
            this._setState(t, 'queued', 'watchdog restart');
            this._releaseGate(t);
          }
        }
      }
    }
    if (restarted.length) this._pump();
    return { restarted };
  }

  /* ------------------------------------------------------------ status */
  status() {
    const byState = {};
    for (const t of this.tasks.values()) byState[t.state] = (byState[t.state] || 0) + 1;
    return { profile: this.profile, tabsPerBrowser: this.tabsPerBrowser,
      slots: this.slots.map((s) => ({ index: s.index, chats: [...s.chats],
        reservedTabs: s.reservedTabs, restarts: s.restarts, crashed: s.crashed,
        manager: s.manager.status ? s.manager.status() : null })),
      tasks: byState, running: this._running().length,
      downloads: this.downloadStats() };
  }
  metrics() {
    const m = { ...this.metricsData };
    m.avgWaitMs = m.waitCount ? Math.round(m.waitMsTotal / m.waitCount) : 0;
    m.avgRunMs = m.done ? Math.round(m.runMsTotal / m.done) : 0;
    m.blockedTotal = this.slots.reduce(
      (n, s) => n + ((s.manager.status && s.manager.status().blockedTotal) || 0), 0);
    m.queueDepth = [...this.tasks.values()].filter((t) => t.state === 'queued').length;
    return m;
  }
  async close() {
    if (this._watchdog) clearInterval(this._watchdog);
    for (const t of this.tasks.values()) this.stopLiveView(t.id);
    for (const s of this.slots) { try { await s.manager.close(); } catch {} }
  }
}

/* --------------------------------------------------------- tool definitions */
const toolDefinitions = [
  ['browser_fleet_submit', 'Submit a parallel browser task (steps[] of browser_* tools, or goal for the planner). Returns taskId; task runs under RAM-profile concurrency with priority+fairness.', { goal: 'string', steps: 'array', type: 'string', priority: 'number', estTabs: 'number' }, []],
  ['browser_fleet_status', 'Fleet status: RAM profile, browser slots, task counts, downloads.', {}, []],
  ['browser_fleet_list', 'List browser tasks (optional state filter).', { state: 'string' }, []],
  ['browser_fleet_pause', 'Pause a browser task (agent actions freeze at next step).', { taskId: 'string' }, ['taskId']],
  ['browser_fleet_resume', 'Resume a paused browser task.', { taskId: 'string' }, ['taskId']],
  ['browser_fleet_takeover', 'User takeover: freeze agent, stream live frames, human drives.', { taskId: 'string' }, ['taskId']],
  ['browser_fleet_user_action', 'During takeover, run one browser_* action as the human.', { taskId: 'string', tool: 'string', args: 'object' }, ['taskId', 'tool']],
  ['browser_fleet_handback', 'Hand control back to the agent with a state snapshot.', { taskId: 'string', note: 'string' }, ['taskId']],
  ['browser_fleet_cancel', 'Cancel a browser task.', { taskId: 'string' }, ['taskId']],
  ['browser_fleet_session_export', 'Export+persist this chat browser session (cookies/storage, encrypted at rest).', {}, []],
  ['browser_fleet_session_import', 'Restore this chat persisted browser session (stay logged in).', {}, []],
  ['browser_fleet_downloads', 'Indexed downloads for this chat.', {}, []],
  ['browser_fleet_metrics', 'Fleet metrics: throughput, waits, frames, crashes, adblock totals.', {}, []],
].map(([name, description, props, required]) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object',
    properties: Object.fromEntries(Object.entries(props).map(([k, t]) => [k, { type: t }])),
    required } },
}));

async function dispatchFleetTool(fleet, name, args = {}, { chatId = 'default' } = {}) {
  switch (name) {
    case 'browser_fleet_submit': {
      const t = fleet.submit({ chatId, goal: args.goal, steps: args.steps,
        type: args.type, priority: args.priority, estTabs: args.estTabs });
      return fleet.getTask(t.id);
    }
    case 'browser_fleet_status': return fleet.status();
    case 'browser_fleet_list': return fleet.listTasks({ chatId, state: args.state });
    case 'browser_fleet_pause': return fleet.pause(args.taskId);
    case 'browser_fleet_resume': return fleet.resume(args.taskId);
    case 'browser_fleet_takeover': return fleet.takeover(args.taskId, { by: args.by || 'user' });
    case 'browser_fleet_user_action': return fleet.userAction(args.taskId, args.tool, args.args || {});
    case 'browser_fleet_handback': return fleet.handback(args.taskId, { note: args.note });
    case 'browser_fleet_cancel': return fleet.cancel(args.taskId);
    case 'browser_fleet_session_export': {
      const s = await fleet.exportSession(chatId);
      return { chatId: s.chatId, cookies: s.cookies.length, origins: s.origins.length, tabs: s.tabs };
    }
    case 'browser_fleet_session_import': return fleet.importSession(chatId);
    case 'browser_fleet_downloads': return fleet.listDownloads(chatId);
    case 'browser_fleet_metrics': return fleet.metrics();
    default: throw new FleetError(`Unknown fleet tool: ${name}`, 'UNKNOWN_TOOL');
  }
}

module.exports = { BrowserFleet, RAM_PROFILES, profileForRamGb, resolveProfile,
  encryptJSON, decryptJSON, toolDefinitions, dispatchFleetTool,
  FleetError, CancelledError, TASK_STATES };
