/* W Agent v5.4.0 — panels.js
   All sidebar-view and Computer-panel loaders for the new shell.
   Reimplemented from the v5.3 single-file UI (API shapes preserved),
   with every server/user string escaped and no inline event handlers.
   Contract: window.WPanels = { init(WA), load(view), loadComputer(tab),
   renderProviders(providers), loadDb(), loadSettingsStatus(),
   terminalMessage(msg) } */
(function () {
  'use strict';

  var WA = null;              // helpers injected by init()
  var wired = false;          // init() wiring runs once
  var lastProviders = null;   // cache for providers/settings views
  var catalogData = null;     // cache for catalog search filtering
  var featureData = null;     // cache for feature search filtering
  var toolsCatsLoaded = false;
  var geHandle = null;        // WGodEye mount handle (stop on tab leave)
  var wt = null;              // WTerminal instance
  var wtChat = null;          // chat the terminal was created for
  var termQueue = [];         // realtime terminal events before init
  var reminderTimer = null;
  var firedReminders = {};    // text|at -> true (fire each due reminder once)

  /* ------------------------------------------------------------ helpers */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    if (WA && typeof WA.escH === 'function') return WA.escH(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function num(x, fallback) {
    var n = Number(x);
    return isFinite(n) ? String(n) : (fallback == null ? '?' : String(fallback));
  }
  function fmtBytes(n) {
    n = Number(n);
    if (!isFinite(n)) return '?';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function fmtTime(at) {
    var d = new Date(at);
    return isNaN(d.getTime()) ? '' : d.toLocaleTimeString();
  }
  function fmtDateTime(at) {
    var d = new Date(at);
    return isNaN(d.getTime()) ? '' : d.toLocaleString();
  }
  /* Only http/https URLs may become hrefs/srcs. Returns '' otherwise. */
  function safeUrl(u) {
    if (!u) return '';
    try {
      var url = new URL(String(u));
      return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : '';
    } catch (e) { return ''; }
  }
  /* Media results may also be same-origin paths (e.g. /api/files/raw?...). */
  function safeMediaUrl(u) {
    if (!u) return '';
    var s = String(u);
    if (s.charAt(0) === '/' && s.charAt(1) !== '/') return s;
    return safeUrl(s);
  }
  function toast(msg) {
    if (WA && typeof WA.toast === 'function') WA.toast(msg);
  }
  function mascot(s) {
    if (WA && typeof WA.mascotState === 'function') {
      try { WA.mascotState(s); } catch (e) { /* mascot is decorative */ }
    }
  }
  function chatId() {
    return (WA && typeof WA.chatId === 'function') ? String(WA.chatId() || 'default') : 'default';
  }
  function confirmBox(msg) {
    return typeof window.confirm === 'function' ? window.confirm(msg) : true;
  }
  function skeleton(el, label) {
    if (el) el.innerHTML = '<div class="skeleton">' + esc(label || 'Loading…') + '</div>';
  }
  function emptyNote(text) {
    return '<p class="empty-note">' + esc(text) + '</p>';
  }
  function errorHtml(err) {
    var msg = (err && err.message) ? err.message : String(err || 'unknown error');
    if (msg === 'login') msg = 'Login required — sign in, then reopen this view.';
    return '<div class="card"><span class="dot bad"></span> ' +
      '<b>Could not load.</b> <span class="small">' + esc(msg) + '</span></div>';
  }
  function showError(el, err) { if (el) el.innerHTML = errorHtml(err); }

  /* WA.api returns a Response and throws on 401 (after showing login). */
  async function apiJson(path, opts) {
    if (!WA || typeof WA.api !== 'function') throw new Error('panels not initialised');
    var r = await WA.api(path, opts || {});
    var d = null;
    try { d = await r.json(); } catch (e) { d = null; }
    if (!r.ok) throw new Error((d && d.error) || ('HTTP ' + r.status));
    return d || {};
  }
  function postJson(path, body) {
    return apiJson(path, { method: 'POST', body: JSON.stringify(body || {}) });
  }
  async function uiTool(name, args) {
    if (!WA || typeof WA.uiTool !== 'function') throw new Error('tool bridge unavailable');
    var d = await WA.uiTool(name, args || {});
    return d || {};
  }
  function on(id, event, fn) {
    var el = $(id);
    if (!el) return el;
    /* Dedupe per element+event so init() can safely be re-called once
       the shell DOM exists, without stacking duplicate listeners. */
    var mark = '__panelsWired_' + event;
    if (el[mark]) return el;
    el[mark] = true;
    el.addEventListener(event, fn);
    return el;
  }
  function val(id) {
    var el = $(id);
    return el ? String(el.value == null ? '' : el.value) : '';
  }
  async function withBusy(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); }
    finally { if (btn) btn.disabled = false; }
  }
  function jsonPre(d, limit) {
    var s;
    try { s = JSON.stringify(d, null, 1); } catch (e) { s = String(d); }
    return '<pre class="small">' + esc(String(s).slice(0, limit || 2500)) + '</pre>';
  }
  function linkHtml(url, label) {
    var href = safeUrl(url);
    if (!href) return '';
    return '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' +
      esc(label || href) + '</a>';
  }

  /* ------------------------------------------------------------ providers */
  function providerCard(p) {
    p = p || {};
    var dot = p.health ? (p.health.ok ? 'ok' : 'bad') : (p.configured ? 'cfg' : '');
    var html = '<div class="prov card"><span class="dot ' + dot + '"></span>' +
      '<b>' + esc(p.name || p.id || 'provider') + '</b> ' +
      (p.uncensored ? '<span class="badge">UNCENSORED</span>' : '<span class="badge">FILTERED</span>');
    if (p.tier) html += ' <span class="badge">' + esc(p.tier) + '</span>';
    if (p.quarantined) html += ' <span class="badge">QUARANTINED</span>';
    html += '<div class="small">' + (p.configured ? 'Key set ✓' : 'No key — set env var') +
      (p.free ? ' · ' + esc(p.free) : '') + '</div>';
    if (arr(p.models).length) {
      html += '<div class="small">' + esc(arr(p.models).join(', ')) + '</div>';
    }
    if (p.caveat) html += '<div class="small">⚠ ' + esc(p.caveat) + '</div>';
    if (p.health && !p.health.ok && p.health.err) {
      html += '<div class="small">Last error: ' + esc(p.health.err) + '</div>';
    }
    var signup = linkHtml(p.signup, 'Get key / signup');
    if (signup) html += '<div class="small">' + signup + '</div>';
    if (p.id) {
      html += '<div class="row"><button class="btn btn-ghost" data-panels-action="provider-test" ' +
        'data-id="' + esc(p.id) + '">Test</button> <span class="small" data-test-result></span></div>';
    }
    return html + '</div>';
  }
  function renderProviders(providers) {
    var list = arr(providers);
    lastProviders = list;
    var configured = list.filter(function (p) { return p && p.configured; }).length;
    var html = '<p class="small">' + configured + '/' + list.length +
      ' providers configured</p>' + list.map(providerCard).join('');
    if (!list.length) html = emptyNote('No providers reported by the server.');
    var a = $('provs'); if (a) a.innerHTML = html;
    var b = $('settingsProviders'); if (b) b.innerHTML = html;
  }
  async function loadProviders() {
    var el = $('provs');
    if (lastProviders) { renderProviders(lastProviders); return; }
    skeleton(el, 'Loading providers…');
    try {
      var d = await apiJson('/api/providers');
      renderProviders(d.providers);
    } catch (e) { showError(el, e); }
  }
  async function testProvider(id, btn) {
    var card = btn && btn.closest ? btn.closest('.prov') : null;
    var out = card ? card.querySelector('[data-test-result]') : null;
    if (out) out.textContent = 'testing…';
    await withBusy(btn, async function () {
      try {
        var d = await postJson('/api/providers/test', { provider: id });
        if (out) out.textContent = d.ok ? ('✓ ' + (d.reply || 'OK')) : ('✗ ' + (d.error || 'failed'));
      } catch (e) {
        if (out) out.textContent = '✗ ' + e.message;
      }
    });
  }

  /* ------------------------------------------------------------ db banner */
  async function loadDb() {
    var banner = $('dbBanner');
    var info = $('dbInfo');
    try {
      var d = await apiJson('/api/db');
      var db = d.db || {};
      if (banner) {
        banner.textContent = (db.kind === 'local' ? '⚠ ' : '☁ ') + 'DB: ' +
          (db.name || db.kind || 'unknown') +
          (db.ok ? ' ✓' : ' ✗ ' + (db.error || ''));
      }
      if (info) {
        info.innerHTML = '<div class="card"><span class="dot ' +
          (db.ok ? 'ok' : 'bad') + '"></span><b>Cloud DB</b> ' +
          '<span class="small">' + esc(db.name || '') + ' (' + esc(db.kind || '') + ')' +
          (db.lastSync ? ' · last sync ' + esc(fmtDateTime(db.lastSync)) : '') +
          (db.error ? ' · ' + esc(db.error) : '') + '</span></div>';
      }
      return db;
    } catch (e) {
      if (banner) banner.textContent = 'DB status unavailable: ' + e.message;
      if (info) showError(info, e);
      return null;
    }
  }

  /* ------------------------------------------------------------ settings */
  async function loadSettingsStatus() {
    var provEl = $('settingsProviders');
    var connEl = $('settingsConnectors');
    var jobs = [];
    if (lastProviders) {
      renderProviders(lastProviders);
    } else {
      skeleton(provEl, 'Loading providers…');
      jobs.push(apiJson('/api/providers').then(function (d) {
        renderProviders(d.providers);
      }).catch(function (e) { showError(provEl, e); }));
    }
    skeleton(connEl, 'Loading connectors…');
    jobs.push(apiJson('/api/connectors').then(function (d) {
      var list = arr(d.connectors);
      var connected = list.filter(function (c) { return c && c.connected; });
      if (!connEl) return;
      connEl.innerHTML = '<p class="small">' + connected.length + '/' + list.length +
        ' connectors connected</p>' + (list.map(function (c) {
          c = c || {};
          return '<div class="todo"><span class="dot ' + (c.connected ? 'ok' : '') +
            '"></span>' + esc(c.name || c.id || '') + ' <span class="small">' +
            (c.connected ? 'connected via ' + esc(c.via || '') : 'not connected') +
            '</span></div>';
        }).join('') || emptyNote('No connectors reported.'));
    }).catch(function (e) { showError(connEl, e); }));
    jobs.push(loadDb());
    await Promise.all(jobs);
  }

  /* ------------------------------------------------------------ tasks */
  function renderPlan(plan) {
    var el = $('plan');
    if (!el) return;
    if (!plan || !arr(plan.steps).length) {
      el.innerHTML = emptyNote('No plan yet — give a goal in Chat and the plan appears here.');
      return;
    }
    var head = '';
    if (plan.goal) head += '<div class="small"><b>Goal:</b> ' + esc(plan.goal) + '</div>';
    if (plan.source) head += '<div class="small">Source: ' + esc(plan.source) + '</div>';
    el.innerHTML = head + arr(plan.steps).map(function (t) {
      t = t || {};
      var icon = t.status === 'done' ? '✅' : (t.status === 'doing' ? '🔄' : '⬜');
      return '<div class="todo">' + icon + ' ' + esc(t.text || '') +
        (t.tool ? ' <span class="small">' + esc(t.tool) + '</span>' : '') + '</div>';
    }).join('');
  }
  function renderReminders(reminders, fireDue) {
    var el = $('reminders');
    var list = arr(reminders);
    if (el) {
      el.innerHTML = list.map(function (x) {
        x = x || {};
        return '<div class="todo">⏰ ' + esc(x.text || '') +
          ' <span class="small">' + esc(fmtDateTime(x.at)) + '</span></div>';
      }).join('') || emptyNote('No reminders.');
    }
    if (fireDue) {
      list.forEach(function (x) {
        if (!x || !(Number(x.at) <= Date.now())) return;
        var key = String(x.text || '') + '|' + String(x.at);
        if (firedReminders[key]) return;
        firedReminders[key] = true;
        if (WA && typeof WA.addAssistantMsg === 'function') {
          WA.addAssistantMsg('⏰ Reminder: ' + String(x.text || ''));
        }
        toast('⏰ Reminder: ' + String(x.text || ''));
      });
    }
  }
  async function pollReminders() {
    try {
      var d = await apiJson('/api/reminders');
      renderReminders(d.reminders, true);
    } catch (e) { /* silent: login screen / offline; next poll retries */ }
  }
  async function loadTasks() {
    ['plan', 'reminders', 'goals', 'tracking', 'feed', 'ideas', 'schedules']
      .forEach(function (id) { skeleton($(id), 'Loading…'); });
    var jobs = [
      apiJson('/api/state').then(function (d) {
        var list = function (id, items, fmt, empty) {
          var el = $(id);
          if (el) el.innerHTML = arr(items).map(fmt).join('') || emptyNote(empty);
        };
        list('goals', d.goals, function (g) {
          g = g || {};
          return '<div class="todo">🎯 ' + esc(g.title || '') + ' <span class="small">' +
            esc(g.status || '') + ' ' + esc(num(g.progress, 0)) + '%</span></div>';
        }, 'No goals yet — ask the agent to add one.');
        list('tracking', d.tracking, function (t) {
          t = t || {};
          return '<div class="todo">📌 ' + esc(t.title || '') + ' <span class="small">' +
            esc(t.due || '') + '</span></div>';
        }, 'Nothing tracked yet.');
        list('feed', d.feed, function (f) {
          f = f || {};
          return '<div class="todo">📰 ' + esc(f.title || '') +
            '<div class="small">' + esc(String(f.body || '').slice(0, 200)) + '</div></div>';
        }, 'Feed is empty.');
        list('ideas', d.ideas, function (i) {
          i = i || {};
          return '<div class="todo">💡 ' + esc(i.title || '') + '</div>';
        }, 'No ideas yet.');
        list('schedules', d.schedules, function (j) {
          j = j || {};
          var when = j.cron ? ('cron ' + j.cron) : ('every ' + num(j.everyMinutes) + 'm');
          return '<div class="todo">⏰ ' + esc(j.text || '') + ' <span class="small">' +
            esc(when) + ' (' + esc(j.kind || '') + ')' + (j.dryRun ? ' dry-run' : '') +
            '</span></div>';
        }, 'No schedules yet.');
      }).catch(function (e) {
        ['goals', 'tracking', 'feed', 'ideas', 'schedules']
          .forEach(function (id) { showError($(id), e); });
      }),
      apiJson('/api/plan?chat=' + encodeURIComponent(chatId()))
        .then(function (d) { renderPlan(d.plan); })
        .catch(function (e) { showError($('plan'), e); }),
      apiJson('/api/reminders')
        .then(function (d) { renderReminders(d.reminders, true); })
        .catch(function (e) { showError($('reminders'), e); })
    ];
    await Promise.all(jobs);
  }

  /* ------------------------------------------------------------ connectors */
  async function loadConnectors() {
    var el = $('connectors');
    skeleton(el, 'Loading connectors…');
    try {
      var d = await apiJson('/api/connectors');
      var list = arr(d.connectors);
      if (!el) return;
      if (!list.length) { el.innerHTML = emptyNote('No connectors reported.'); return; }
      el.innerHTML = list.map(function (c) {
        c = c || {};
        var html = '<div class="prov card" data-connector="' + esc(c.id || '') + '">' +
          '<span class="dot ' + (c.connected ? 'ok' : '') + '"></span><b>' +
          esc(c.name || c.id || '') + '</b> <span class="small">' +
          (c.connected ? 'connected via ' + esc(c.via || '') : 'not connected') +
          ' · ' + esc(c.auth || '') + ' · scopes: ' + esc(c.scopes || '') + '</span>' +
          '<div class="small">Env: ' + esc(c.env || '') +
          (c.needsAppCredentials ? ' · ⚠ needs your OAuth app credentials' : '') + '</div>';
        arr(c.fields).forEach(function (f) {
          var secret = /token|key|secret|password|credential/i.test(String(f));
          html += '<input ' + (secret ? 'type="password" autocomplete="off" ' : '') +
            'placeholder="' + esc(f) + '" data-field="' + esc(f) + '" style="width:100%;margin:4px 0">';
        });
        html += '<div class="row">';
        if (c.oauthReady) {
          html += '<button class="btn btn-primary" data-panels-action="connector-oauth" data-id="' +
            esc(c.id || '') + '">Connect OAuth</button>';
        }
        if (arr(c.fields).length) {
          html += '<button class="btn" data-panels-action="connector-save" data-id="' +
            esc(c.id || '') + '">Save to vault</button>';
        }
        if (c.connected) {
          html += '<button class="btn btn-danger" data-panels-action="connector-disconnect" data-id="' +
            esc(c.id || '') + '">Disconnect</button>';
        }
        return html + '</div></div>';
      }).join('');
    } catch (e) { showError(el, e); }
  }
  async function connectorAction(action, id, btn) {
    if (action === 'connector-oauth') {
      window.location.href = '/api/oauth/' + encodeURIComponent(id);
      return;
    }
    if (action === 'connector-disconnect' &&
        !confirmBox('Disconnect this connector and delete its vault entry?')) return;
    await withBusy(btn, async function () {
      try {
        if (action === 'connector-save') {
          var card = btn.closest ? btn.closest('[data-connector]') : null;
          var body = {};
          if (card) {
            card.querySelectorAll('input[data-field]').forEach(function (i) {
              body[i.getAttribute('data-field')] = i.value;
            });
          }
          await postJson('/api/connect/' + encodeURIComponent(id), body);
          toast('Saved to encrypted vault');
        } else if (action === 'connector-disconnect') {
          await apiJson('/api/connect/' + encodeURIComponent(id), { method: 'DELETE' });
          toast('Disconnected');
        }
        await loadConnectors();
      } catch (e) { toast('Failed: ' + e.message); }
    });
  }

  /* ------------------------------------------------------------ plugins */
  async function loadPlugins() {
    var inst = $('pluginsInstalled');
    var gal = $('pluginsGallery');
    skeleton(inst, 'Loading plugins…');
    skeleton(gal, 'Loading gallery…');
    try {
      var d = await apiJson('/api/plugins');
      if (inst) {
        inst.innerHTML = arr(d.installed).map(function (pl) {
          pl = pl || {};
          return '<div class="prov card"><span class="dot ' + (pl.enabled ? 'ok' : '') +
            '"></span><b>' + esc(pl.name || pl.id || '') + '</b> <span class="badge">' +
            esc(pl.type || '') + '</span> <span class="small">v' + esc(pl.version || '') +
            ' · ' + esc(pl.license || '') + ' · perms: ' +
            esc(arr(pl.permissions).join(', ') || 'none') + '</span>' +
            '<div class="row"><button class="btn" data-panels-action="plugin-toggle" data-id="' +
            esc(pl.id || '') + '">' + (pl.enabled ? 'Disable' : 'Enable') + '</button>' +
            '<button class="btn btn-danger" data-panels-action="plugin-remove" data-id="' +
            esc(pl.id || '') + '">Remove</button></div></div>';
        }).join('') || emptyNote('No plugins installed.');
      }
      if (gal) {
        gal.innerHTML = arr(d.gallery).map(function (g) {
          g = g || {};
          var repo = linkHtml(g.repo, g.repo);
          return '<div class="prov card"><b>' + esc(g.name || g.id || '') +
            '</b> <span class="badge">' + esc(g.type || '') + '</span> <span class="small">' +
            esc(g.version || '') + ' · ' + esc(g.license || '') + '</span>' +
            '<div class="small">' + esc(g.desc || '') + '</div>' +
            (repo ? '<div class="small">' + repo + '</div>' : '') +
            '<div class="row"><button class="btn btn-primary" data-panels-action="plugin-install-gallery" data-id="' +
            esc(g.id || '') + '">Install</button></div></div>';
        }).join('') || emptyNote('Gallery is empty.');
      }
    } catch (e) { showError(inst, e); showError(gal, e); }
  }
  async function pluginInstall(body, btn) {
    await withBusy(btn, async function () {
      try {
        var d = await postJson('/api/plugins/install', body);
        toast(d.ok ? ('Installed ' + ((d.plugin && d.plugin.name) || 'plugin'))
                   : ('Install failed: ' + (d.error || 'unknown')));
        await loadPlugins();
      } catch (e) { toast('Install failed: ' + e.message); }
    });
  }
  async function pluginAction(action, id, btn) {
    if (action === 'plugin-install-gallery') {
      if (!confirmBox('Install plugin? Check its permissions in the gallery first.')) return;
      await pluginInstall({ galleryId: id }, btn);
      return;
    }
    if (action === 'plugin-remove' && !confirmBox('Remove this plugin?')) return;
    await withBusy(btn, async function () {
      try {
        await postJson('/api/plugins/' + encodeURIComponent(id),
          { action: action === 'plugin-remove' ? 'remove' : 'toggle' });
        await loadPlugins();
      } catch (e) { toast('Failed: ' + e.message); }
    });
  }

  /* ------------------------------------------------------------ stack */
  async function loadStack() {
    var el = $('stack');
    skeleton(el, 'Loading stack…');
    try {
      var d = await apiJson('/api/stack');
      if (!el) return;
      var db = d.db || {};
      var html = '';
      if (d.version) html += '<p class="small">W Agent v' + esc(d.version) + '</p>';
      html += '<div class="prov card">☁ <b>DB</b> ' + esc(db.name || '') + ' ' +
        (db.ok ? '✓' : '✗') + '</div>';
      html += arr(d.providers).map(function (p) {
        p = p || {};
        return '<div class="prov card"><span class="dot ' + (p.configured ? 'cfg' : '') +
          '"></span><b>' + esc(p.name || p.id || '') + '</b>' +
          (p.uncensored ? ' <span class="badge">UNCENSORED</span>' : '') +
          '<div class="small">' + esc(arr(p.models).join(', ')) + '</div>' +
          '<div class="row"><button class="btn btn-ghost" data-panels-action="provider-test" data-id="' +
          esc(p.id || '') + '">Test</button> <span class="small" data-test-result></span></div></div>';
      }).join('');
      html += arr(d.connectors).map(function (c) {
        c = c || {};
        return '<div class="prov card"><span class="dot ' + (c.connected ? 'ok' : '') +
          '"></span>🔌 <b>' + esc(c.name || c.id || '') + '</b> <span class="small">' +
          (c.connected ? 'connected' : 'not connected') + '</span></div>';
      }).join('');
      html += arr(d.plugins).map(function (pl) {
        pl = pl || {};
        return '<div class="prov card"><span class="dot ' + (pl.enabled ? 'ok' : '') +
          '"></span>🧩 <b>' + esc(pl.name || pl.id || '') + '</b> <span class="small">' +
          esc(pl.type || '') + ' v' + esc(pl.version || '') + ' ' + esc(pl.license || '') +
          '</span></div>';
      }).join('');
      html += arr(d.mcpServers).map(function (m) {
        m = m || {};
        return '<div class="prov card">🛠 MCP <b>' + esc(m.name || '') +
          '</b> <span class="small">' + esc(m.url || '') +
          (m.hasKey ? ' · key set' : '') + '</span></div>';
      }).join('');
      html += arr(d.restApis).map(function (a) {
        a = a || {};
        return '<div class="prov card">🌐 REST <b>' + esc(a.name || '') +
          '</b> <span class="small">' + esc(a.baseUrl || '') +
          (a.hasKey ? ' · key set' : '') + '</span></div>';
      }).join('');
      html += arr(d.packages).map(function (x) {
        x = x || {};
        return '<div class="prov card">📦 <b>' + esc(x.name || '') +
          '</b> <span class="small">' + esc(x.version || '') + ' · ' +
          esc(x.license || '') + '</span></div>';
      }).join('');
      el.innerHTML = html || emptyNote('Stack is empty.');
    } catch (e) { showError(el, e); }
  }

  /* ------------------------------------------------------------ catalog */
  function renderCatalog(q) {
    var el = $('catalog');
    if (!el || !catalogData) return;
    var needle = String(q || '').toLowerCase();
    var rows = arr(catalogData.providers).filter(function (c) {
      return !needle || JSON.stringify(c).toLowerCase().indexOf(needle) >= 0;
    });
    el.innerHTML = rows.map(function (c) {
      c = c || {};
      var signup = linkHtml(c.signup, 'Get key / signup');
      var html = '<div class="prov card"><span class="dot ' +
        ((c.configured || c.keyless) ? 'ok' : '') + '"></span><b>' +
        esc(c.name || c.id || '') + '</b> <span class="badge">' + esc(c.tier || '') +
        ' ' + esc(c.type || '') + ' #' + esc(num(c.power_rank)) + '</span> ' +
        '<span class="badge">' + esc(c.category || '') + '</span>' +
        (c.gpu ? ' <span class="badge">GPU</span>' : '') +
        '<div class="small">' + esc(c.free || '') + '</div>' +
        '<div class="small">' + esc(c.base || '') + ' · ' +
        esc(arr(c.models).join(', ') || 'models: check site') + '</div>' +
        '<div class="small">Env ' + esc(c.env || '') + ' · risk: ' + esc(c.risk || '') +
        ' · verified ' + esc(c.verified || '') + '</div>';
      if (signup) html += '<div class="small">' + signup + '</div>';
      if (c.keyless) {
        html += '<div class="small">Keyless/anonymous — auto in fallback chain ✓</div>';
      } else {
        html += '<div class="row"><input type="password" autocomplete="off" ' +
          'placeholder="Paste YOUR key (vault)" data-catalog-key style="flex:1">' +
          '<button class="btn" data-panels-action="catalog-key" data-id="' +
          esc(c.id || '') + '">Add key</button></div>';
      }
      return html + '</div>';
    }).join('') || emptyNote('No catalog providers match your search.');
  }
  async function loadCatalog() {
    var note = $('catalogNote');
    var el = $('catalog');
    var dash = $('dashboard');
    skeleton(el, 'Loading catalog…');
    skeleton(dash, 'Loading dashboard…');
    var jobs = [
      apiJson('/api/catalog').then(function (d) {
        catalogData = d;
        if (note) {
          note.textContent = num(d.count, 0) + ' catalog providers + ' +
            num(d.coreProviders, 0) + ' core = ' +
            (Number(d.count || 0) + Number(d.coreProviders || 0)) +
            ' legitimate providers, ' +
            (Number(d.modelVariants || 0) + Number(d.coreModels || 0)) +
            ' model variants. ' + (d.note || '');
        }
        renderCatalog(val('catalogSearch'));
      }).catch(function (e) { showError(el, e); if (note) note.textContent = ''; }),
      apiJson('/api/dashboard').then(function (d) {
        if (!dash) return;
        var t = d.totals || {};
        dash.innerHTML = '<div class="card"><b>Mode</b> ' + esc(d.mode || '') +
          ' · calls ' + esc(num(t.calls, 0)) + ' · tokens≈' + esc(num(t.tokensEst, 0)) +
          ' · spans ' + esc(num(t.spans, 0)) + ' · catalog ' + esc(num(d.catalog, 0)) +
          '<div class="small">Configured: ' +
          esc(arr(d.configured).join(', ') || 'none') + '</div></div>' + jsonPre(d, 3000);
      }).catch(function (e) { showError(dash, e); })
    ];
    await Promise.all(jobs);
  }
  async function saveCatalogKey(id, btn) {
    var card = btn && btn.closest ? btn.closest('.prov') : null;
    var input = card ? card.querySelector('[data-catalog-key]') : null;
    var key = input ? input.value.trim() : '';
    if (!key) { toast('Paste a key first'); return; }
    await withBusy(btn, async function () {
      try {
        await postJson('/api/catalog/key', { provider: id, key: key });
        if (input) input.value = '';
        toast('Key saved to encrypted vault');
        await loadCatalog();
        if (WA && typeof WA.refreshProviders === 'function') WA.refreshProviders();
      } catch (e) { toast('Failed: ' + e.message); }
    });
  }

  /* ------------------------------------------------------------ eval */
  function renderEval(d, el) {
    if (!el) return;
    if (d.error) { el.innerHTML = errorHtml(new Error(d.error)); return; }
    var html = '<div class="card"><b>Score ' + esc(d.score || '') + '</b>' +
      (d.mock ? ' <span class="badge">mock</span>' : '') + '</div>';
    html += Object.keys(d.byProvider || {}).map(function (k) {
      var v = d.byProvider[k] || {};
      return '<div class="todo">' + esc(k) + ': ' + esc(num(v.pass, 0)) + '/' +
        esc(num(v.total, 0)) + ' · avg ' + esc(num(v.avgMs, 0)) + 'ms</div>';
    }).join('');
    html += arr(d.results).map(function (x) {
      x = x || {};
      return '<div class="todo">' + (x.pass ? '✅' : '❌') + ' ' + esc(x.provider || '') +
        ' · ' + esc(x.task || '') + ' · ' + esc(num(x.ms, 0)) + 'ms' +
        (x.error ? ' <span class="small">' + esc(x.error) + '</span>' : '') + '</div>';
    }).join('');
    el.innerHTML = html;
  }
  async function runEval(mock, outId, btn) {
    var el = $(outId);
    skeleton(el, 'Running eval…');
    mascot('thinking');
    await withBusy(btn, async function () {
      try {
        var d = await postJson('/api/eval', { mock: !!mock });
        renderEval(d, el);
        mascot(d.error ? 'error' : 'done');
      } catch (e) {
        showError(el, e);
        mascot('error');
      }
    });
    if (outId === 'evalOut2') loadEvalHist();
  }
  async function loadEvalHist() {
    var el = $('evalHist');
    skeleton(el, 'Loading eval history…');
    try {
      var d = await apiJson('/api/eval/history');
      if (el) {
        el.innerHTML = arr(d.runs).map(function (x) {
          x = x || {};
          return '<div class="todo">' + esc(fmtDateTime(x.at)) + ' · score ' +
            esc(x.score || '') + (x.mock ? ' · mock' : '') + '</div>';
        }).join('') || emptyNote('No eval runs yet.');
      }
    } catch (e) { showError(el, e); }
  }

  /* ------------------------------------------------------------ media + film */
  async function loadMedia() {
    var el = $('mediaProviders');
    skeleton(el, 'Loading media providers…');
    try {
      var d = await apiJson('/api/media/providers?chat=' + encodeURIComponent(chatId()));
      if (!el) return;
      if (d.error) { el.innerHTML = errorHtml(new Error(d.error)); return; }
      el.innerHTML = arr(d.providers).map(function (p) {
        p = p || {};
        return '<span class="dot ' + (p.configured ? 'ok' : '') + '"></span>' +
          esc(p.label || p.name || '') +
          (p.env ? ' <span class="small">(' + esc(p.env) + ')</span>' : '');
      }).join(' · ') || emptyNote('No media providers reported.');
    } catch (e) { showError(el, e); }
  }
  function renderMediaResult(d, el) {
    if (!el) return;
    if (d.error) { el.innerHTML = errorHtml(new Error(d.error)); return; }
    var url = safeMediaUrl(d.url || d.imageUrl || d.videoUrl || '');
    var html = '';
    if (url && /\.(mp4|webm|mov)(\?|$)/i.test(url)) {
      html += '<video controls src="' + esc(url) + '" style="max-width:100%;border-radius:12px"></video>';
    } else if (url) {
      html += '<img src="' + esc(url) + '" alt="Generated media" style="max-width:100%;border-radius:12px">';
    }
    if (d.path || d.filePath) {
      html += '<div class="small">Saved: ' + esc(d.path || d.filePath) + '</div>';
    }
    el.innerHTML = html + jsonPre(d, 1500);
  }
  async function runMedia(btn) {
    var el = $('mediaOut');
    var tool = val('mediaTool') || 'media_image_gen';
    var args = { prompt: val('mediaPrompt') };
    if (val('mediaPath').trim()) args.imagePath = val('mediaPath').trim();
    skeleton(el, 'Working… (free queues can be slow)');
    mascot('thinking');
    await withBusy(btn, async function () {
      try {
        var d = await uiTool(tool, args);
        renderMediaResult(d, el);
        mascot(d.error ? 'error' : 'done');
      } catch (e) { showError(el, e); mascot('error'); }
    });
  }
  async function runFilm(tool, btn) {
    var el = $('filmOut');
    skeleton(el, tool === 'film_plan' ? 'Planning film…' : 'Exporting film project…');
    mascot('thinking');
    await withBusy(btn, async function () {
      try {
        var d = await uiTool(tool, { script: val('filmScript') });
        if (el) {
          el.innerHTML = d.error ? errorHtml(new Error(d.error)) : jsonPre(d, 3000);
        }
        mascot(d.error ? 'error' : 'done');
      } catch (e) { showError(el, e); mascot('error'); }
    });
  }

  /* ------------------------------------------------------------ top APIs / routing */
  async function loadTopApis() {
    var el = $('topApis');
    var info = $('routingInfo');
    skeleton(el, 'Loading top APIs…');
    try {
      var tier = val('topTier');
      if (['', 'S', 'A', 'B'].indexOf(tier) < 0) tier = '';
      var d = await apiJson('/api/top-apis?limit=80' + (tier ? '&tier=' + tier : ''));
      var routing = d.routing || null;
      if (routing) {
        var modeEl = $('routingMode');
        if (modeEl && (routing.mode === 'power-first' || routing.mode === 'cheapest-surface')) {
          modeEl.value = routing.mode;
        }
        if (info) {
          var tiers = routing.tiers || {};
          var order = function (list) {
            return arr(list).slice(0, 8).map(function (p) {
              p = p || {};
              return esc(p.name || p.id || '') + ' (' + esc(p.tier || '') + ')';
            }).join(' → ') || 'none configured';
          };
          info.innerHTML = '<div class="card">Mode <b>' + esc(routing.mode || '') +
            '</b> · S=' + esc(num(tiers.S, 0)) + ' A=' + esc(num(tiers.A, 0)) +
            ' B=' + esc(num(tiers.B, 0)) +
            '<div class="small">Substantive: ' + order(routing.substantiveOrder) + '</div>' +
            '<div class="small">Trivial: ' + order(routing.trivialOrder) + '</div>' +
            (routing.note ? '<div class="small">' + esc(routing.note) + '</div>' : '') +
            '</div>';
        }
      }
      if (el) {
        el.innerHTML = arr(d.providers).map(function (c) {
          c = c || {};
          return '<div class="prov card"><span class="dot ' + (c.configured ? 'ok' : '') +
            '"></span><b>' + esc(c.name || c.id || '') + '</b> <span class="badge">' +
            esc(c.tier || '') + ' · ' + esc(c.type || '') + ' #' + esc(num(c.power_rank)) +
            '</span> <span class="small">' + esc(c.signup_priority || '') + ' · ' +
            esc(c.category || '') + '</span><div class="small">' +
            esc(c.tier_reason || c.free || '') + '</div></div>';
        }).join('') || emptyNote('No providers in this tier.');
      }
    } catch (e) { showError(el, e); showError(info, e); }
  }
  async function saveRouting(btn) {
    await withBusy(btn, async function () {
      try {
        await postJson('/api/routing', { mode: val('routingMode') });
        toast('Routing updated');
        await loadTopApis();
        if (WA && typeof WA.refreshProviders === 'function') WA.refreshProviders();
      } catch (e) { toast('Failed: ' + e.message); }
    });
  }

  /* ------------------------------------------------------------ traces / quota */
  async function loadTraces() {
    var el = $('traces');
    var audit = $('audit');
    skeleton(el, 'Loading traces…');
    skeleton(audit, 'Loading audit…');
    try {
      var d = await apiJson('/api/traces');
      if (el) {
        el.innerHTML = arr(d.spans).map(function (x) {
          x = x || {};
          return '<div class="todo">' + (x.ok ? '✅' : '❌') + ' <b>' + esc(x.kind || '') +
            '/' + esc(x.name || '') + '</b> <span class="small">' + esc(fmtTime(x.at)) +
            ' · chat ' + esc(x.chatId || '') + ' · ' + esc(num(x.ms, 0)) + 'ms ' +
            esc(x.provider || '') + '</span></div>';
        }).join('') || emptyNote('No traces yet — run a task.');
      }
      if (audit) {
        audit.innerHTML = arr(d.audit).map(function (x) {
          x = x || {};
          return '<div class="todo">🛡 ' + esc(x.kind || '') + ' <span class="small">' +
            esc(x.detail || '') + '</span></div>';
        }).join('') || emptyNote('Audit log is empty.');
      }
    } catch (e) { showError(el, e); showError(audit, e); }
  }
  async function runIsolation(btn) {
    var el = $('traces');
    skeleton(el, 'Running isolation test…');
    await withBusy(btn, async function () {
      try {
        var d = await postJson('/api/isolation-test', {});
        if (el) {
          el.innerHTML = '<div class="card"><b>' + (d.pass ? '✅ PASS' : '❌ FAIL') +
            '</b></div>' + arr(d.checks).map(function (c) {
              c = c || {};
              return '<div class="todo">' + (c.pass ? '✅' : '❌') + ' ' +
                esc(c.name || '') + '</div>';
            }).join('');
        }
        mascot(d.pass ? 'done' : 'error');
      } catch (e) { showError(el, e); }
    });
  }
  async function loadQuota() {
    var el = $('quota');
    skeleton(el, 'Loading quota…');
    try {
      var d = await apiJson('/api/quota');
      if (!el) return;
      var t = d.totals || {};
      var html = '<div class="prov card">Mode <b>' + esc(d.mode || '') + '</b> · RAM ' +
        esc(num(d.memoryMB, 0)) + 'MB · uptime ' + esc(num(d.uptimeSec, 0)) + 's · calls ' +
        esc(num(t.calls, 0)) + ' · tokens≈' + esc(num(t.tokensEst, 0)) + ' · spans ' +
        esc(num(t.spans, 0)) + '</div>';
      html += arr(d.providers)
        .filter(function (p) { return p && (p.configured || p.calls); })
        .map(function (p) {
          return '<div class="prov card"><b>' + esc(p.name || p.id || '') +
            '</b> <span class="small">calls ' + esc(num(p.calls, 0)) + ' · errors ' +
            esc(num(p.errors, 0)) + ' · tokens≈' + esc(num(p.tokensEst, 0)) +
            ' · cost $' + esc(num(p.costEstUSD, 0)) + ' · ' + esc(p.free || '') +
            '</span></div>';
        }).join('');
      html += '<h4>Tools</h4>' + (arr(d.tools).map(function (x) {
        x = x || {};
        var rate = isFinite(Number(x.errorRate)) ? Math.round(Number(x.errorRate) * 100) : 0;
        return '<div class="todo">🛠 ' + esc(x.name || '') + ' <span class="small">' +
          esc(num(x.calls, 0)) + ' calls · err ' + rate + '% · avg ' +
          esc(num(x.avgMs, 0)) + 'ms</span></div>';
      }).join('') || emptyNote('No tool calls yet.'));
      el.innerHTML = html;
    } catch (e) { showError(el, e); }
  }

  /* ------------------------------------------------------------ storage */
  async function loadStorage() {
    var el = $('storageDash');
    if (!el) return;
    skeleton(el, 'Loading storage dashboard…');
    try {
      if (window.WAgentStorage && typeof window.WAgentStorage.render === 'function') {
        await window.WAgentStorage.render(el, '/storage/dashboard');
        return;
      }
      var d = await apiJson('/api/storage/status');
      el.innerHTML = (d.error ? errorHtml(new Error(d.error)) : jsonPre(d, 3000)) +
        '<p class="small">Storage client snippet unavailable — raw status shown.</p>';
    } catch (e) { showError(el, e); }
  }
  async function storageHealth(btn) {
    var el = $('storageOut');
    skeleton(el, 'Probing storage backends…');
    await withBusy(btn, async function () {
      try {
        var d = await uiTool('storage_health', {});
        if (el) el.innerHTML = d.error ? errorHtml(new Error(d.error)) : jsonPre(d, 2000);
      } catch (e) { showError(el, e); }
    });
    loadStorage();
  }

  /* ------------------------------------------------------------ security */
  async function loadSecurity() {
    var el = $('secStatus');
    skeleton(el, 'Loading security status…');
    try {
      var d = await apiJson('/api/security/status');
      if (!el) return;
      if (d.error) { el.innerHTML = errorHtml(new Error(d.error)); return; }
      var scanners = Object.keys(d.scanners || {}).map(function (k) {
        var v = d.scanners[k] || {};
        return esc(k) + ' ' + (v.available ? '●' : '○');
      }).join(' · ');
      var roles = arr(d.subagents && d.subagents.roles).map(function (x) {
        return esc((x && (x.title || x.name || x.id)) || '');
      }).join(' · ');
      var zsec = d.zsecurity
        ? Object.keys(d.zsecurity).map(function (k) {
            return esc(k) + ': ' + esc(num(d.zsecurity[k], d.zsecurity[k]));
          }).join(' · ')
        : 'unavailable';
      el.innerHTML = '<div class="card"><div>Scanners: ' + (scanners || 'none') + '</div>' +
        '<div>Subagents: ' + (roles || 'none') + '</div>' +
        '<div>zSecurity: ' + zsec + '</div>' +
        '<div class="small">Stored engagement allowlist: ' +
        (d.engagementConfigured
          ? 'configured ✓'
          : 'NOT configured — set SECURITY_ENGAGEMENT_JSON (written authorization + targets) before any scan/plan') +
        '</div></div>';
    } catch (e) { showError(el, e); }
  }
  async function securityTool(tool, args, btn, render) {
    var el = $('secOut');
    skeleton(el, 'Working…');
    mascot('searching');
    await withBusy(btn, async function () {
      try {
        var d = await uiTool(tool, args);
        if (el) {
          el.innerHTML = d.error ? errorHtml(new Error(d.error)) : render(d);
        }
        mascot(d.error ? 'error' : 'done');
      } catch (e) { showError(el, e); mascot('error'); }
    });
  }
  function zsecCatalog(btn) {
    return securityTool('zsecurity_catalog', { q: val('zsecQ') }, btn, function (d) {
      return arr(d.tools).map(function (t) {
        t = t || {};
        return '<div class="prov card"><b>' + esc(t.name || '') +
          '</b> <span class="badge">' + esc(t.category || '') + '</span> ' +
          '<span class="badge">' + esc(t.risk || '') + ' · ' + esc(t.automation || '') +
          '</span><div class="small">' + esc(t.defensiveUse || '') + '</div></div>';
      }).join('') || emptyNote('No matches.');
    });
  }
  function zsecPath(btn) {
    return securityTool('zsecurity_learning_path', {}, btn, function (d) {
      return arr(d.path).map(function (s) {
        s = s || {};
        return '<div class="prov card"><b>' + esc(s.stage || '') +
          '</b><div class="small">' + esc(s.goal || '') + '</div>' +
          '<div class="small">' + arr(s.tools).map(function (t) {
            return esc((t && t.name) || t || '');
          }).join(' · ') + '</div></div>';
      }).join('') || emptyNote('No learning path returned.');
    });
  }
  function secExternal(btn) {
    return securityTool('security_external_agents', {}, btn, function (d) {
      return (d.note ? '<p class="small">' + esc(d.note) + '</p>' : '') +
        (arr(d.agents).map(function (a) {
          a = a || {};
          return '<div class="prov card"><b>' + esc(a.name || '') +
            '</b> <span class="badge">' + esc(a.verdict || '') + '</span>' +
            '<div class="small">' + esc(a.license || '') + '</div>' +
            '<div class="small">' + esc(a.risks || '') + '</div></div>';
        }).join('') || emptyNote('No external agents reported.'));
    });
  }

  /* ------------------------------------------------------------ features */
  function renderFeatures(q) {
    var el = $('features');
    if (!el || !featureData) return;
    var d = featureData;
    var counts = d.counts || {};
    var needle = String(q || '').toLowerCase();
    var rows = arr(d.features).filter(function (f) {
      f = f || {};
      return !needle ||
        (String(f.category || '') + ' ' + String(f.name || '') + ' ' +
         String(f.status || '')).toLowerCase().indexOf(needle) >= 0;
    });
    el.innerHTML = '<p><b>' + esc(num(d.total, 0)) + ' features</b> · ✅ ' +
      esc(num(counts.done, 0)) + ' done · 🟡 ' + esc(num(counts.partial, 0)) +
      ' partial · ⬜ ' + esc(num(counts.external, 0)) + ' external<br>' +
      '<span class="small">' + arr(d.patterns).map(esc).join(' · ') + '</span></p>' +
      (rows.map(function (f) {
        f = f || {};
        var icon = f.status === 'done' ? '✅' : (f.status === 'partial' ? '🟡' : '⬜');
        return '<div class="todo">' + icon + ' ' + esc(f.name || '') +
          ' <span class="small">' + esc(f.category || '') + ' · ' +
          esc(f.status || '') + '</span></div>';
      }).join('') || emptyNote('No features match your filter.'));
  }
  async function loadFeatures() {
    var el = $('features');
    skeleton(el, 'Loading features…');
    try {
      featureData = await apiJson('/api/features');
      renderFeatures(val('featSearch'));
    } catch (e) { showError(el, e); }
  }

  /* ------------------------------------------------------------ subagents */
  async function loadSubs() {
    var el = $('subs');
    skeleton(el, 'Loading subagents…');
    try {
      var d = await apiJson('/api/subagents');
      if (el) {
        el.innerHTML = arr(d.subagents).map(function (x) {
          x = x || {};
          var icon = x.status === 'done' ? '✅'
            : x.status === 'error' ? '❌'
            : x.status === 'running' ? '🔄' : '⏳';
          return '<div class="prov card">' + icon + ' <b>' + esc(x.label || '') +
            '</b> <span class="small">' + esc(x.status || '') + ' · ' +
            esc(x.provider || '') + ' · ' + esc(x.ms == null ? '' : num(x.ms)) +
            'ms · chat ' + esc(x.chatId || '') + '</span>' +
            '<div class="small">' +
            esc(String(x.reply || x.error || x.prompt || '').slice(0, 300)) +
            '</div></div>';
        }).join('') || emptyNote('No subagents yet.');
      }
    } catch (e) { showError(el, e); }
  }
  async function spawnSubs(btn) {
    var lines = val('subTasks').split('\n')
      .map(function (x) { return x.trim(); }).filter(Boolean);
    if (!lines.length) { toast('One subtask per line'); return; }
    var el = $('subs');
    skeleton(el, 'Running ' + lines.length + ' subagents in parallel…');
    mascot('thinking');
    await withBusy(btn, async function () {
      try {
        var d = await postJson('/api/subagents', {
          chatId: chatId(),
          tasks: lines.map(function (prompt, i) {
            return { label: 'sub ' + (i + 1), prompt: prompt };
          })
        });
        if (d.error) {
          showError(el, new Error(d.error));
          mascot('error');
          return;
        }
        await loadSubs();
        mascot('done');
        if (d.synthesis && WA && typeof WA.addAssistantMsg === 'function') {
          WA.addAssistantMsg('Subagent synthesis:\n' + String(d.synthesis));
        }
      } catch (e) { showError(el, e); mascot('error'); }
    });
  }

  /* ------------------------------------------------------------ computer: fleet */
  var FLEET_ACTIONS = ['pause', 'resume', 'takeover', 'handback', 'cancel'];
  async function loadFleet() {
    var status = $('fleetStatus');
    var tasks = $('fleetTasks');
    if (status) status.textContent = 'Loading fleet status…';
    skeleton(tasks, 'Loading fleet tasks…');
    try {
      var d = await apiJson('/api/fleet/status?chat=' + encodeURIComponent(chatId()));
      if (d.error) {
        if (status) status.textContent = d.error;
        if (tasks) tasks.innerHTML = emptyNote('Browser fleet unavailable on this host.');
        return;
      }
      var profile = d.profile || {};
      var metrics = d.metrics || {};
      if (status) {
        status.textContent = 'Profile ' + (profile.name || '?') + ' · ' +
          num(profile.browsers, 0) + ' browsers · ' + num(profile.tabs, 0) +
          ' tabs · max ' + num(profile.maxTasks, 0) + ' tasks · running ' +
          num(d.running, 0) + ' · queue ' + num(metrics.queueDepth, 0) +
          ' · frames ' + num(metrics.framesSent, 0);
      }
      if (tasks) {
        tasks.innerHTML = arr(d.tasks).map(function (t) {
          t = t || {};
          return '<div class="prov card"><b>' + esc(t.id || '') +
            '</b> <span class="badge">' + esc(t.state || '') + '</span> ' +
            '<span class="small">' + esc(t.goal || '') +
            (t.error ? ' · ' + esc(t.error) : '') + '</span>' +
            '<div class="row">' + FLEET_ACTIONS.map(function (a) {
              return '<button class="btn' + (a === 'cancel' ? ' btn-danger' : '') +
                '" data-panels-action="fleet" data-fleet-action="' + a +
                '" data-id="' + esc(t.id || '') + '">' + a + '</button>';
            }).join('') + '</div></div>';
        }).join('') || emptyNote('No fleet tasks yet.');
      }
    } catch (e) {
      if (status) status.textContent = e.message;
      showError(tasks, e);
    }
  }
  async function fleetAction(action, id, btn) {
    if (FLEET_ACTIONS.indexOf(action) < 0) return;
    await withBusy(btn, async function () {
      try {
        var d = await uiTool('browser_fleet_' + action, { taskId: id });
        if (d.error) toast(d.error);
        else if (action === 'takeover') mascot('browsing');
      } catch (e) { toast('Failed: ' + e.message); }
    });
    loadFleet();
  }
  async function fleetSubmit(btn) {
    var goal = val('fleetGoal').trim();
    if (!goal) { toast('Enter a goal or URL first'); return; }
    await withBusy(btn, async function () {
      try {
        var d = await uiTool('browser_fleet_submit', { goal: goal });
        if (d.error) toast(d.error);
        else {
          var input = $('fleetGoal');
          if (input) input.value = '';
          mascot('browsing');
        }
      } catch (e) { toast('Failed: ' + e.message); }
    });
    loadFleet();
  }
  /* Realtime live-view frame (also reachable via terminalMessage). */
  function fleetFrame(data) {
    if (!data || !data.base64) return;
    var mime = ['image/jpeg', 'image/png', 'image/webp'].indexOf(data.mime) >= 0
      ? data.mime : 'image/jpeg';
    if (!/^[A-Za-z0-9+/=\s]+$/.test(String(data.base64))) return;
    var img = $('fleetFrame');
    if (!img) return;
    img.src = 'data:' + mime + ';base64,' + String(data.base64);
    img.style.display = 'block';
  }

  /* ------------------------------------------------------------ computer: tools */
  async function loadTools() {
    var el = $('tools');
    if (!el) return;
    skeleton(el, 'Loading tools…');
    try {
      if (!toolsCatsLoaded) {
        var d0 = await apiJson('/api/tools');
        var sel = $('toolsCat');
        if (sel) {
          arr(d0.categories).forEach(function (c) {
            if (!c || !c.category) return;
            var o = document.createElement('option');
            o.value = c.category;
            o.textContent = c.category + ' (' + arr(c.tools).length + ')';
            sel.appendChild(o);
          });
        }
        toolsCatsLoaded = true;
      }
      var q = new URLSearchParams();
      if (val('toolsCat')) q.set('category', val('toolsCat'));
      if (val('toolsStatus')) q.set('status', val('toolsStatus'));
      if (val('toolsTier')) q.set('tier', val('toolsTier'));
      var qs = q.toString();
      var url = '/api/tools' + (qs ? '?' + qs : '');
      if (window.WAgentTools && typeof window.WAgentTools.render === 'function') {
        await window.WAgentTools.render(el, url);
        return;
      }
      /* Fallback renderer if the client snippet is missing. */
      var d = await apiJson(url);
      var counts = d.counts || {};
      el.innerHTML = '<p class="small">' + esc(num(d.total, 0)) + ' tools' +
        (counts.duplicates ? ' · ' + esc(num(counts.duplicates)) + ' duplicates' : '') +
        ' (tools client snippet unavailable — plain list)</p>' +
        (arr(d.categories).map(function (c) {
          c = c || {};
          return '<h4>' + esc(c.category || '') + '</h4>' + arr(c.tools).map(function (t) {
            t = t || {};
            var dot = (t.status === 'installed' || t.status === 'configured') ? 'ok'
              : (t.status === 'missing-key' ? 'cfg' : '');
            return '<div class="todo"><span class="dot ' + dot + '"></span><b>' +
              esc(t.name || '') + '</b> <span class="badge">' + esc(t.tier || '') +
              '</span> <span class="small">' + esc(t.status || '') +
              (t.desc ? ' · ' + esc(t.desc) : '') +
              (arr(t.needs).length ? ' · needs ' + esc(arr(t.needs).join(', ')) : '') +
              '</span></div>';
          }).join('');
        }).join('') || emptyNote('No tools match these filters.'));
    } catch (e) { showError(el, e); }
  }

  /* ------------------------------------------------------------ computer: god eye */
  function stopGodEye() {
    if (geHandle && typeof geHandle.stop === 'function') {
      try { geHandle.stop(); } catch (e) { /* already stopped */ }
    }
    geHandle = null;
  }
  async function loadGodEye() {
    var el = $('godEye');
    stopGodEye();
    if (el) {
      if (window.WGodEye && typeof window.WGodEye.mount === 'function') {
        try {
          geHandle = window.WGodEye.mount(el, { endpoint: '/api/god-eye', intervalMs: 5000 });
        } catch (e) { showError(el, e); }
      } else {
        el.innerHTML = emptyNote('God Eye client unavailable (/god-eye-client.js). ' +
          'Repo scan and self-tasks below still work.');
      }
    }
    await loadGeTasks();
  }
  async function loadGeTasks() {
    var el = $('geTaskOut');
    skeleton(el, 'Loading self-tasks…');
    try {
      var d = await apiJson('/api/god-eye/self-tasks');
      if (!el) return;
      var html = arr(d.tasks || d.selfTasks).map(function (t) {
        t = t || {};
        var last = t.lastResult
          ? (t.lastResult.ok ? 'last ok' : 'last failed') : 'not run yet';
        return '<div class="prov card"><b>' + esc(t.name || t.id || '') + '</b> ' +
          '<code>' + esc(t.command || '') + '</code> <span class="badge">' +
          (t.autoRun
            ? 'auto (allowlist: ' + esc(t.allowlistReason || '') + ')'
            : 'needs approval') +
          '</span> <span class="small">' + esc(last) +
          (t.runs != null ? ' · runs ' + esc(num(t.runs, 0)) : '') +
          (t.nextRunAt ? ' · next ' + esc(fmtDateTime(t.nextRunAt)) : '') + '</span>' +
          '<div class="row"><button class="btn btn-ghost" data-panels-action="ge-task-run" data-id="' +
          esc(t.id || '') + '">Run now</button></div></div>';
      }).join('') || emptyNote('No self tasks.');
      html += arr(d.pendingApprovals).map(function (a) {
        a = a || {};
        return '<div class="card"><b>⚠ Approval needed:</b> <code>' +
          esc(a.command || '') + '</code><div class="small">' + esc(a.reason || '') +
          '</div><div class="row">' +
          '<button class="btn btn-primary" data-panels-action="ge-approve" data-id="' +
          esc(a.id || '') + '">Approve</button>' +
          '<button class="btn btn-danger" data-panels-action="ge-deny" data-id="' +
          esc(a.id || '') + '">Deny</button></div></div>';
      }).join('');
      el.innerHTML = html;
    } catch (e) { showError(el, e); }
  }
  async function geScan(btn) {
    var repo = val('geRepo').trim();
    if (!repo) { toast('Enter owner/repo first'); return; }
    var el = $('geScanOut');
    skeleton(el, 'Scanning…');
    mascot('searching');
    await withBusy(btn, async function () {
      try {
        var d = await postJson('/api/god-eye/scan-repo', { repo: repo });
        if (el) {
          el.innerHTML = d.error ? errorHtml(new Error(d.error))
            : '<div class="prov card"><b>' + esc(d.fullName || repo) + '</b> ★' +
              esc(num(d.stars)) + ' · forks ' + esc(num(d.forks)) + ' · ' +
              esc(d.language || '') + ' · ' + esc(d.license || 'no license') +
              ' · health ' + esc(num(d.health && d.health.score)) +
              '<div class="small">' + esc(d.description || '') + '</div></div>';
        }
        mascot(d.error ? 'error' : 'done');
      } catch (e) { showError(el, e); mascot('error'); }
    });
  }
  async function geTaskAdd(btn) {
    var command = val('geTaskCmd').trim();
    if (!command) { toast('Enter a command first'); return; }
    await withBusy(btn, async function () {
      try {
        var d = await postJson('/api/god-eye/self-tasks', {
          name: val('geTaskName').trim() || command,
          command: command
        });
        if (d.error) toast(d.error);
        else {
          var input = $('geTaskCmd');
          if (input) input.value = '';
          toast('Self-task added');
        }
      } catch (e) { toast('Failed: ' + e.message); }
    });
    loadGeTasks();
  }
  async function geTaskAction(action, id, btn) {
    var path = action === 'ge-task-run'
      ? '/api/god-eye/self-tasks/' + encodeURIComponent(id) + '/run'
      : '/api/god-eye/approvals/' + encodeURIComponent(id) +
        (action === 'ge-approve' ? '/approve' : '/deny');
    await withBusy(btn, async function () {
      try {
        var d = await postJson(path, {});
        if (d.error) toast(d.error);
      } catch (e) { toast('Failed: ' + e.message); }
    });
    loadGeTasks();
  }

  /* ------------------------------------------------------------ computer: files */
  async function loadFiles() {
    var el = $('files');
    skeleton(el, 'Loading files…');
    try {
      var cid = chatId();
      var d = await apiJson('/api/files?chat=' + encodeURIComponent(cid));
      if (!el) return;
      if (d.error) { el.innerHTML = errorHtml(new Error(d.error)); return; }
      el.innerHTML = arr(d.files).map(function (f) {
        f = f || {};
        var href = '/api/files/raw?chat=' + encodeURIComponent(cid) +
          '&path=' + encodeURIComponent(String(f.path || ''));
        return '<div class="todo">📄 ' + esc(f.path || '') + ' <span class="small">' +
          esc(fmtBytes(f.size)) + '</span> <a href="' + esc(href) +
          '" target="_blank" rel="noopener noreferrer">open</a></div>';
      }).join('') || emptyNote('Empty — agent file_write creates files here.');
    } catch (e) { showError(el, e); }
  }

  /* ------------------------------------------------------------ computer: terminal */
  function termSend(msg) {
    return apiJson('/api/terminal/message', {
      method: 'POST',
      body: JSON.stringify({ chatId: chatId(), msg: msg })
    }).then(function (d) {
      if (d && d.type === 'terminal:state' && wt &&
          typeof wt.handleMessage === 'function') {
        wt.handleMessage({ event: 'terminal:state', data: d });
      }
      if (d && d.error) {
        var st = $('termStatus');
        if (st) st.textContent = d.error;
      }
      return d;
    }).catch(function (e) {
      var st = $('termStatus');
      if (st) st.textContent = e.message;
      return { error: e.message };
    });
  }
  function termApprovalCard(a) {
    var host = $('termApprovals');
    if (!host || !a) return;
    var div = document.createElement('div');
    div.className = 'card';
    div.innerHTML = '<b>⚠ Terminal approval:</b> <code>' + esc(a.command || '') +
      '</code><div class="small">' + esc(arr(a.reasons).join('; ') || a.reason || '') +
      '</div>';
    var row = document.createElement('div');
    row.className = 'row';
    var yes = document.createElement('button');
    yes.className = 'btn btn-primary';
    yes.textContent = 'Approve';
    yes.addEventListener('click', function () {
      termSend({ type: 'terminal:approve', approvalId: a.approvalId || a.id });
      div.remove();
    });
    var no = document.createElement('button');
    no.className = 'btn btn-danger';
    no.textContent = 'Deny';
    no.addEventListener('click', function () {
      termSend({ type: 'terminal:deny', approvalId: a.approvalId || a.id });
      div.remove();
    });
    row.appendChild(yes);
    row.appendChild(no);
    div.appendChild(row);
    host.appendChild(div);
  }
  async function initTerminal() {
    var host = $('termHost');
    var cid = chatId();
    if (wt && wtChat !== cid) {
      var teardown = wt.destroy || wt.dispose || wt.stop;
      if (typeof teardown === 'function') {
        try { teardown.call(wt); } catch (e) { /* ignore */ }
        wt = null;
        if (host) host.innerHTML = '';
      }
      /* No teardown API: keep the existing terminal rather than stacking
         a second xterm into the same host. */
    }
    if (!wt && host) {
      if (typeof window.WTerminal === 'function' &&
          typeof window.Terminal !== 'undefined') {
        try {
          wt = new window.WTerminal(host, {
            chatId: cid,
            send: termSend,
            onApproval: termApprovalCard,
            onState: function (d) {
              var st = $('termStatus');
              if (st && d) {
                st.textContent = 'mode ' + (d.mode || '') + ' · ' + (d.state || '');
              }
            }
          });
          wtChat = cid;
        } catch (e) {
          host.innerHTML = errorHtml(e);
        }
      } else {
        host.innerHTML = emptyNote('xterm.js not loaded (npm ci) — agent terminal ' +
          'tools still work via Chat.');
      }
      /* Replay realtime events that arrived before the terminal existed. */
      var queued = termQueue;
      termQueue = [];
      queued.forEach(terminalMessage);
    }
    try {
      var d = await apiJson('/api/terminal/status?chat=' + encodeURIComponent(cid));
      var st = $('termStatus');
      if (d.error) {
        if (st) st.textContent = d.error;
        return;
      }
      if (st) {
        st.textContent = 'PTY ' +
          (d.ptyAvailable ? 'available' : 'unavailable (pipe fallback)') +
          ' · state ' + (d.state || 'none');
      }
      arr(d.approvals).forEach(termApprovalCard);
    } catch (e) {
      var st2 = $('termStatus');
      if (st2) st2.textContent = e.message;
    }
  }
  /* Realtime forwards terminal (and fleet frame/state) events here.
     Accepts {event, data}, {type, data}, or a bare data object. */
  function terminalMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    var event = msg.event || msg.type || '';
    var data = ('data' in msg) ? msg.data : msg;
    if (event === 'browser:frame') { fleetFrame(data); return; }
    if (event === 'browser:state') { mascot('browsing'); return; }
    if (event && event.indexOf('terminal:') !== 0) return;
    if (wt && typeof wt.handleMessage === 'function') {
      wt.handleMessage({ event: event || 'terminal:output', data: data });
    } else if (event === 'terminal:approval' && data) {
      termApprovalCard(data);
    } else {
      termQueue.push(msg);
      if (termQueue.length > 200) termQueue.shift();
    }
  }

  /* ------------------------------------------------------------ dispatch */
  function normalize(name) {
    return String(name || '').toLowerCase().replace(/[^a-z]/g, '');
  }
  var LOADERS = {
    tasks: loadTasks,
    task: loadTasks,
    connect: loadConnectors,
    connectors: loadConnectors,
    plugins: loadPlugins,
    stack: loadStack,
    providers: loadProviders,
    apis: loadProviders,
    catalog: loadCatalog,
    media: loadMedia,
    film: loadMedia,
    topapis: loadTopApis,
    traces: loadTraces,
    quota: loadQuota,
    storage: loadStorage,
    security: loadSecurity,
    eval: loadEvalHist,
    features: loadFeatures,
    subagents: loadSubs,
    subs: loadSubs,
    settings: loadSettingsStatus,
    fleet: loadFleet,
    terminal: initTerminal,
    files: loadFiles,
    tools: loadTools,
    godeye: loadGodEye
  };
  function dispatch(name) {
    var key = normalize(name);
    if (key !== 'godeye') stopGodEye();
    var fn = LOADERS[key];
    if (!fn) return Promise.resolve(false);
    return Promise.resolve()
      .then(fn)
      .then(function () { return true; })
      .catch(function () { return true; }); /* loaders render their own errors */
  }
  function load(view) { return dispatch(view); }
  function loadComputer(tab) { return dispatch(tab); }

  /* ------------------------------------------------------------ init wiring */
  function delegatedClick(e) {
    var btn = e.target && e.target.closest
      ? e.target.closest('[data-panels-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-panels-action');
    var id = btn.getAttribute('data-id') || '';
    if (action === 'provider-test') testProvider(id, btn);
    else if (action.indexOf('connector-') === 0) connectorAction(action, id, btn);
    else if (action.indexOf('plugin-') === 0) pluginAction(action, id, btn);
    else if (action === 'catalog-key') saveCatalogKey(id, btn);
    else if (action === 'fleet') {
      fleetAction(btn.getAttribute('data-fleet-action') || '', id, btn);
    } else if (action.indexOf('ge-') === 0) geTaskAction(action, id, btn);
  }

  function init(helpers) {
    WA = helpers || WA;
    if (!wired) {
      wired = true;
      document.addEventListener('click', delegatedClick);
    }

    /* plugins: install from URL / manifest */
    on('pluginInstallUrl', 'click', function (e) {
      var url = val('pluginUrl').trim();
      if (!url) { toast('Paste a GitHub repo URL first'); return; }
      if (!confirmBox('Install plugin from GitHub? It may add MCP/REST tools.')) return;
      pluginInstall({ githubUrl: url }, e.currentTarget);
    });
    on('pluginInstallManifest', 'click', function (e) {
      var manifest;
      try { manifest = JSON.parse(val('pluginManifest')); }
      catch (err) { toast('Bad JSON manifest'); return; }
      if (!confirmBox('Install this plugin manifest? JS plugins run sandboxed with approval.')) return;
      pluginInstall({ manifest: manifest }, e.currentTarget);
    });

    /* catalog + eval */
    on('catalogSearch', 'input', function (e) { renderCatalog(e.target.value); });
    on('evalBtn', 'click', function (e) { runEval(false, 'evalOut', e.currentTarget); });
    on('evalBtn2', 'click', function (e) { runEval(false, 'evalOut2', e.currentTarget); });
    on('evalMockBtn', 'click', function (e) { runEval(true, 'evalOut2', e.currentTarget); });

    /* media + film */
    on('mediaGo', 'click', function (e) { runMedia(e.currentTarget); });
    on('mediaPrompt', 'keydown', function (e) {
      if (e.key === 'Enter') runMedia($('mediaGo'));
    });
    on('filmPlan', 'click', function (e) { runFilm('film_plan', e.currentTarget); });
    on('filmExport', 'click', function (e) { runFilm('film_export', e.currentTarget); });

    /* top APIs / routing */
    on('routingSave', 'click', function (e) { saveRouting(e.currentTarget); });
    on('topRefresh', 'click', loadTopApis);
    on('topTier', 'change', loadTopApis);

    /* traces / quota */
    on('refreshTraces', 'click', loadTraces);
    on('isoBtn', 'click', function (e) { runIsolation(e.currentTarget); });
    on('refreshQuota', 'click', loadQuota);

    /* storage */
    on('storageRefresh', 'click', loadStorage);
    on('storageHealth', 'click', function (e) { storageHealth(e.currentTarget); });

    /* security */
    on('zsecSearch', 'click', function (e) { zsecCatalog(e.currentTarget); });
    on('zsecQ', 'keydown', function (e) {
      if (e.key === 'Enter') zsecCatalog($('zsecSearch'));
    });
    on('zsecPath', 'click', function (e) { zsecPath(e.currentTarget); });
    on('secExternal', 'click', function (e) { secExternal(e.currentTarget); });

    /* features / subagents */
    on('featSearch', 'input', function (e) { renderFeatures(e.target.value); });
    on('refreshSubs', 'click', loadSubs);
    on('spawnSubs', 'click', function (e) { spawnSubs(e.currentTarget); });

    /* computer: fleet */
    on('fleetSubmit', 'click', function (e) { fleetSubmit(e.currentTarget); });
    on('fleetGoal', 'keydown', function (e) {
      if (e.key === 'Enter') fleetSubmit($('fleetSubmit'));
    });
    on('fleetRefresh', 'click', loadFleet);

    /* computer: files */
    on('refreshFiles', 'click', loadFiles);

    /* computer: tools */
    ['toolsCat', 'toolsStatus', 'toolsTier'].forEach(function (id) {
      on(id, 'change', loadTools);
    });
    on('toolsRefresh', 'click', function () {
      toolsCatsLoaded = false;
      var sel = $('toolsCat');
      if (sel) {
        sel.innerHTML = '';
        var o = document.createElement('option');
        o.value = '';
        o.textContent = 'All categories';
        sel.appendChild(o);
      }
      loadTools();
    });
    on('toolsFleet', 'click', function () {
      if (WA && typeof WA.openComputer === 'function') WA.openComputer('fleet');
      else if (WA && typeof WA.showView === 'function') WA.showView('fleet');
    });
    on('toolsFilm', 'click', function () {
      if (WA && typeof WA.showView === 'function') WA.showView('media');
      else if (WA && typeof WA.openComputer === 'function') WA.openComputer('media');
    });

    /* computer: god eye */
    on('geScan', 'click', function (e) { geScan(e.currentTarget); });
    on('geRepo', 'keydown', function (e) {
      if (e.key === 'Enter') geScan($('geScan'));
    });
    on('geTaskAdd', 'click', function (e) { geTaskAdd(e.currentTarget); });
    on('geTaskCmd', 'keydown', function (e) {
      if (e.key === 'Enter') geTaskAdd($('geTaskAdd'));
    });
    on('geRefresh', 'click', loadGodEye);

    /* due-reminder watcher (legacy 30s poll; fires each reminder once) */
    if (!reminderTimer) {
      reminderTimer = setInterval(pollReminders, 30000);
    }
  }

  window.WPanels = {
    init: init,
    load: load,
    loadComputer: loadComputer,
    renderProviders: renderProviders,
    loadDb: loadDb,
    loadSettingsStatus: loadSettingsStatus,
    terminalMessage: terminalMessage,
    /* extras for the shell/realtime layer */
    fleetFrame: fleetFrame,
    renderPlan: renderPlan,
    stopGodEye: stopGodEye
  };
})();
