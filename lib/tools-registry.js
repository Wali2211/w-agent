'use strict';
/* W Agent — Tools Registry (zero deps, Node >=18)
 *
 * One honest inventory of EVERY agent tool actually installed:
 *   1. lib/*.js tool definitions (toolDefinitions / TOOL_DEFINITIONS /
 *      TOOL_DEFS / TOOLS arrays — required lazily, failures recorded,
 *      never fatal), and
 *   2. core categories declared in server.js (T('name','desc',…) calls,
 *      registerV51('name','desc',…) calls, BROWSER_TOOLS list) — parsed
 *      as text, server.js is never required/executed.
 *
 * Each entry: { name, desc, category, tier, source, status, needs,
 *               missing, approval, userOnly }
 *   status: 'installed'   — no key/config needed, ready
 *           'configured'  — needs a key/config and it is present
 *           'missing-key' — needs a key/config and it is absent
 * Env VALUES are never read into output — only presence of names.
 *
 * Tier: S = core agent loop / browser / code / memory (daily drivers)
 *       A = specialist families (media, voice, terminal, fleet, reader)
 *       B = connectors / niche / UI-only helpers
 *
 * Parent wiring (not done here): 
 *   const reg = require('./lib/tools-registry').createRegistry();
 *   app.get('/api/tools', reg.apiHandler);            // Tools UI data API
 *   // inject CLIENT_SNIPPET into public/ Tools section, then
 *   // WAgentTools.render(document.getElementById('tools'), '/api/tools');
 */
const fs = require('fs');
const path = require('path');

const WRITE_TOOLS = new Set([
  'github_create_issue', 'github_create_or_update_file', 'github_create_branch',
  'github_create_pr', 'render_trigger_deploy', 'telegram_send', 'whatsapp_send',
  'mcp_call', 'plugin_run', 'diff_apply', 'media_ffmpeg', 'voice_clone',
  'browser_click', 'browser_fill', 'browser_submit', 'security_scan',
  'film_render', 'browser_fleet_user_action', 'run_code', 'shell_lite',
  'terminal_run', 'terminal_write',
]);

/* category by longest matching prefix (checked in order) */
const CATEGORY_RULES = [
  ['browser_fleet_', 'browser-fleet'], ['browser_', 'browser'],
  ['media_', 'media'], ['image_', 'media'], ['video_generate', 'media'],
  ['video_', 'video-research'], ['film_', 'film'],
  ['voice_call_', 'voice-call'], ['voice_', 'voice'],
  ['reader_', 'reader'], ['terminal_', 'terminal'],
  ['security_', 'security'], ['github_', 'github'], ['render_', 'render'],
  ['gmail_', 'google'], ['drive_', 'google'], ['calendar_', 'google'],
  ['telegram_', 'messaging'], ['whatsapp_', 'messaging'],
  ['memory_', 'memory'], ['plan_', 'planning'], ['update_plan', 'planning'],
  ['goal_', 'planning'], ['tracking_', 'planning'], ['schedule_', 'planning'],
  ['reminder_', 'planning'], ['checkpoint_', 'planning'],
  ['subagent_', 'agents'], ['skill_', 'agents'], ['hook_', 'agents'],
  ['plugin_', 'plugins'], ['mcp_', 'connectors'], ['connector_', 'connectors'],
  ['rest_', 'connectors'], ['file_', 'files'], ['docx_', 'files'],
  ['markdown_', 'files'], ['diff_', 'code'], ['code_', 'code'],
  ['run_code', 'code'], ['shell_', 'code'], ['repo_', 'code'],
  ['catalog_', 'catalog'], ['top_apis', 'catalog'], ['gpu_', 'catalog'],
  ['routing_', 'catalog'], ['feed_', 'personal'], ['idea_', 'personal'],
  ['eval_', 'system'], ['dashboard', 'system'], ['quota', 'system'],
  ['feature_', 'system'], ['isolation_', 'system'], ['db_', 'system'],
  ['packages', 'system'], ['calculator', 'system'], ['current_time', 'system'],
];
const S_CATEGORIES = new Set(['browser', 'code', 'memory', 'planning', 'agents', 'files']);
const A_CATEGORIES = new Set(['browser-fleet', 'media', 'voice', 'voice-call',
  'terminal', 'reader', 'video-research', 'film', 'security']);

function categorize(name) {
  for (const [prefix, cat] of CATEGORY_RULES) if (name.startsWith(prefix)) return cat;
  return 'other';
}
function tierOf(category) {
  if (S_CATEGORIES.has(category)) return 'S';
  if (A_CATEGORIES.has(category)) return 'A';
  return 'B';
}

/* env requirements: any-of groups. [] = keyless/installed.
   Names only — values never leave this module. */
const KEYLESS = new Set(['browser_search', 'browser_open', 'browser_follow',
  'voice_status', 'voice_clone', 'media_routes', 'media_providers',
  'connector_list', 'mcp_list_tools', 'mcp_call', 'rest_request']);
function needsOf(name) {
  if (KEYLESS.has(name)) return [];
  if (name.startsWith('github_') || name === 'repo_map' || name.startsWith('diff_') || name === 'code_task')
    return [['GITHUB_TOKEN']];
  if (name.startsWith('render_')) return [['RENDER_API_KEY']];
  if (name.startsWith('telegram_')) return [['TELEGRAM_BOT_TOKEN']];
  if (name.startsWith('whatsapp_')) return [['WHATSAPP_TOKEN', 'WHATSAPP_ACCESS_TOKEN']];
  if (/^(gmail_|drive_|calendar_)/.test(name)) return [['GOOGLE_CLIENT_ID', 'GOOGLE_REFRESH_TOKEN']];
  if (name === 'browser_real' || name === 'browser_extract')
    return [['CHROMIUM_PATH', 'CHROME_PATH', 'CHROME_BIN', 'PUPPETEER_EXECUTABLE_PATH', 'BROWSER_WS_ENDPOINT']];
  if (name.startsWith('browser_') || name.startsWith('browser_fleet_'))
    return [['CHROMIUM_PATH', 'CHROME_PATH', 'CHROME_BIN', 'PUPPETEER_EXECUTABLE_PATH', 'BROWSER_WS_ENDPOINT', 'BROWSER_CDP_URL']];
  if (name.startsWith('media_') && name !== 'media_providers')
    return [['VENICE_API_KEY', 'NANOGPT_API_KEY', 'AIHORDE_API_KEY', 'POLLINATIONS_API_KEY',
      'CLOUDFLARE_API_TOKEN', 'COMFYUI_BASE_URL', 'SDWEBUI_BASE_URL', 'REMBG_BASE_URL', 'REMBG_CMD']];
  if (name === 'video_generate') return [['VENICE_API_KEY', 'NANOGPT_API_KEY', 'POLLINATIONS_API_KEY']];
  if (name.startsWith('voice_call_') || name === 'voice_tts' || name === 'voice_stt')
    return [['DEEPGRAM_API_KEY', 'GROQ_API_KEY', 'ELEVENLABS_API_KEY', 'CARTESIA_API_KEY',
      'KOKORO_BASE_URL', 'PIPER_BASE_URL', 'MEDIA_TTS_BASE_URL', 'MEDIA_STT_BASE_URL']];
  if (name === 'reader_ocr') return [['OCR_API_KEY', 'VISION_API_KEY']];
  if (name === 'reader_screenshot') return [['VISION_API_KEY', 'OCR_API_KEY']];
  if (name === 'mcp_call' || name === 'mcp_list_tools' || name === 'rest_request' || name === 'connector_list')
    return []; // depends on per-user connected servers, checked at call time
  return [];
}

function statusOf(name, env) {
  const needs = needsOf(name);
  if (!needs.length) return { status: 'installed', needs: [], missing: [] };
  const flat = needs.flat();
  const present = flat.some((k) => env && typeof env[k] === 'string' && env[k].length > 0);
  return present
    ? { status: 'configured', needs: flat, missing: [] }
    : { status: 'missing-key', needs: flat, missing: flat };
}

function normalizeDef(d, source) {
  if (!d || typeof d !== 'object') return null;
  const fn = d.function && typeof d.function === 'object' ? d.function : d;
  const name = fn.name || d.name;
  if (!name || typeof name !== 'string') return null;
  return {
    name,
    desc: String(fn.description || d.desc || d.description || ''),
    source,
    userOnly: !!d.userOnly,
  };
}

/** Scan lib/*.js for exported tool-definition arrays. */
function scanLibTools(libDir) {
  const dir = libDir || path.join(__dirname);
  const tools = [], errors = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'tools-registry.js').sort(); }
  catch (e) { return { tools, errors: [{ file: dir, error: e.message }] }; }
  for (const file of files) {
    let mod;
    try { mod = require(path.join(dir, file)); }
    catch (e) { errors.push({ file, error: String(e && e.message || e) }); continue; }
    const arrays = [mod && mod.toolDefinitions, mod && mod.TOOL_DEFINITIONS,
      mod && mod.TOOL_DEFS, mod && mod.TOOLS];
    for (const arr of arrays) {
      if (!Array.isArray(arr)) continue;
      for (const d of arr) {
        const t = normalizeDef(d, 'lib/' + file);
        if (t) tools.push(t);
      }
      break; // one canonical array per lib (aliases like TOOL_DEFS/toolDefinitions)
    }
  }
  return { tools, errors };
}

/** Parse core tool declarations out of server.js text (never executes it). */
function scanServerTools(serverPath) {
  const file = serverPath || path.join(__dirname, '..', 'server.js');
  let src = '';
  try { src = fs.readFileSync(file, 'utf8'); } catch { return { tools: [], errors: [{ file, error: 'unreadable' }] }; }
  const tools = [], seen = new Set();
  const push = (name, desc) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    tools.push({ name, desc: desc || '', source: 'server.js', userOnly: false });
  };
  // T('name','desc',…) and registerV51('name','desc',…)
  const re = /\b(?:T|registerV51)\(\s*'([a-z0-9_]+)'\s*,\s*'((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(src))) push(m[1], m[2].replace(/\\'/g, "'"));
  // BROWSER_TOOLS=[ 'a','b', … ] (names already in lib/browser.js mostly)
  const bt = src.match(/BROWSER_TOOLS\s*=\s*\[([\s\S]*?)\]/);
  if (bt) for (const q of bt[1].matchAll(/'([a-z0-9_]+)'/g)) push(q[1], '');
  return { tools, errors: [] };
}

/* Flagship interactive surface (Wali: "install the blood browser make it
   very interactive" = Bloodshot film studio + browser-fleet live UI).
   These tools are flagged flagship and surfaced first in uiData/CLIENT_SNIPPET. */
const FLAGSHIP_TOOLS = new Set([
  'film_parse', 'film_plan', 'film_render', 'film_export', // Bloodshot profile
  'browser_fleet_submit', 'browser_fleet_status', 'browser_fleet_takeover',
  'browser_fleet_user_action', 'browser_fleet_handback', 'browser_fleet_pause',
  'browser_fleet_resume', 'browser_tabs', 'browser_snapshot', 'browser_screenshot',
  'browser_navigate', 'browser_click', 'browser_fill', 'browser_submit',
]);
function whichSync(bin, env) {
  const dirs = String((env && env.PATH) || process.env.PATH || '').split(path.delimiter);
  const home = (env && env.HOME) || process.env.HOME || '';
  if (home) dirs.push(path.join(home, '.local', 'bin'));
  for (const d of dirs) {
    if (!d) continue;
    try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return path.join(d, bin); } catch { /* keep looking */ }
  }
  return null;
}
/** Bloodshot install profile + host/VPS detection + render routing.
 *  Detection only — this module never installs or shells out. */
function flagshipProfile(env = process.env) {
  const bloodshotBin = env.BLOODSHOT_PATH || whichSync('bloodshot', env);
  const bloodBrowserBin = env.BLOOD_BROWSER_PATH || whichSync('blood-browser', env);
  const onRender = !!env.RENDER;
  const mode = env.W_AGENT_MODE || (onRender ? 'render' : 'local');
  const isVps = mode === 'vps' || (!onRender && process.platform === 'linux' && !!env.WORKSPACE_DIR);
  const chromium = ['CHROMIUM_PATH', 'CHROME_PATH', 'CHROME_BIN', 'PUPPETEER_EXECUTABLE_PATH']
    .find((k) => env[k]) || whichSync('chromium', env) || whichSync('chromium-browser', env) || whichSync('google-chrome', env);
  return {
    bloodshot: {
      name: 'Bloodshot film studio', repo: 'anomalyco/bloodshot', license: 'MIT',
      versionNote: 'v0.1.x early — no backward-compat promise before 1.0, targets Blood 0.0.23',
      installed: !!bloodshotBin, binary: bloodshotBin ? path.basename(bloodshotBin) : null,
      status: bloodshotBin ? 'configured' : 'missing-key', dot: bloodshotBin ? 'green' : 'amber',
      install: 'Linux x86_64 / macOS arm64 signed CLI: curl -fsSL https://anoma.ly/release/bloodshot/cli/stable/install | sh  (verify signature per README; or brew install anomalyco/tap/bloodshot)',
      profile: 'lib/film-studio.js DSL already installed — film_parse/film_plan/film_export work keyless today; film_render routes 3d shots to the bloodshot binary when present',
      renderRouting: bloodshotBin
        ? '3d -> bloodshot native path-trace; 2d/text/image -> media image_gen + ffmpeg; audio -> ffmpeg mix; assembly -> ffmpeg concat/xfade'
        : 'no bloodshot binary: 3d -> media video_gen fallback (generative, not deterministic); 2d/text/image -> media image_gen + ffmpeg; install Bloodshot on the VPS to unlock native 3d',
    },
    bloodBrowser: {
      name: 'Blood Browser (26 MB headless, context-dot-dev/blood-browser, MIT)',
      note: 'Distinct from Bloodshot: same Blood language, different project. Pre-alpha, unaudited TLS — public pages only, no secrets/logins.',
      installed: !!bloodBrowserBin,
      status: bloodBrowserBin ? 'configured' : 'missing-key', dot: bloodBrowserBin ? 'green' : 'amber',
      install: 'npx -y @context-dot-dev/blood-browser markdown <url>  (Node 20+; Linux x64/Arm64, macOS Apple silicon)',
      role: 'Optional low-memory reader/crawler lane beside Chromium fleet — never a replacement for logged-in fleet sessions',
    },
    host: {
      mode, isVps, onRender, platform: process.platform, arch: process.arch,
      chromium: chromium ? 'present' : 'missing',
      fleetProfile: env.FLEET_PROFILE || (mode === 'vps' ? '4gb' : '2gb'),
      interactive: chromium
        ? 'fleet live view + takeover/handback + tabs/snapshot/screenshot ready (lib/browser-fleet.js, liveView=takeover)'
        : 'fleet UI installed but needs Chromium on the VPS (CHROMIUM_PATH) for live view/takeover/tabs; browser-lite search/open still work',
    },
  };
}

function enrich(t, env) {
  const category = categorize(t.name);
  const st = statusOf(t.name, env);
  return {
    name: t.name, desc: t.desc || '', category, tier: tierOf(category),
    source: t.source, status: st.status, needs: st.needs, missing: st.missing,
    approval: WRITE_TOOLS.has(t.name), userOnly: !!t.userOnly,
    flagship: FLAGSHIP_TOOLS.has(t.name),
    dot: st.status === 'missing-key' ? 'amber' : 'green',
  };
}

/**
 * createRegistry({ env, libDir, serverPath, extraTools, includeServer=true })
 * Lib definitions win over server stubs of the same name (richer desc);
 * duplicates are counted, not double-listed.
 */
function createRegistry(opts = {}) {
  const env = opts.env || process.env;
  const lib = scanLibTools(opts.libDir);
  const srv = opts.includeServer === false ? { tools: [], errors: [] } : scanServerTools(opts.serverPath);
  const byName = new Map();
  let duplicates = 0;
  for (const t of [...lib.tools, ...srv.tools, ...(opts.extraTools || [])]) {
    const n = normalizeDef(t, t.source || 'extra') || t;
    if (!n || !n.name) continue;
    if (byName.has(n.name)) { duplicates++; continue; }
    byName.set(n.name, enrich({ ...n, source: n.source || 'extra' }, env));
  }
  const tools = [...byName.values()].sort((a, b) =>
    a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  const errors = [...lib.errors, ...srv.errors];

  function list(filter = {}) {
    return tools.filter((t) =>
      (!filter.category || t.category === filter.category) &&
      (!filter.status || t.status === filter.status) &&
      (!filter.tier || t.tier === filter.tier) &&
      (!filter.source || t.source === filter.source) &&
      (filter.approval === undefined || t.approval === !!filter.approval));
  }
  function search(query, filter = {}) {
    const q = String(query || '').trim().toLowerCase();
    const base = list(filter);
    if (!q) return base;
    const terms = q.split(/\s+/);
    return base
      .map((t) => {
        const hay = `${t.name} ${t.desc} ${t.category} ${t.source}`.toLowerCase();
        let score = 0;
        for (const term of terms) {
          if (t.name === term) score += 10;
          else if (t.name.includes(term)) score += 5;
          else if (hay.includes(term)) score += 1;
          else return null;
        }
        return { t, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name))
      .map((x) => x.t);
  }
  function counts() {
    const c = { total: tools.length, duplicates, byStatus: {}, byCategory: {}, byTier: {}, bySource: {} };
    for (const t of tools) {
      c.byStatus[t.status] = (c.byStatus[t.status] || 0) + 1;
      c.byCategory[t.category] = (c.byCategory[t.category] || 0) + 1;
      c.byTier[t.tier] = (c.byTier[t.tier] || 0) + 1;
      c.bySource[t.source] = (c.bySource[t.source] || 0) + 1;
    }
    return c;
  }
  /** Payload for the Tools UI section. */
  function uiData(filter = {}) {
    const rows = filter.q ? search(filter.q, filter) : list(filter);
    const categories = [];
    const seen = new Map();
    for (const t of rows) {
      if (!seen.has(t.category)) { const g = { category: t.category, tools: [] }; seen.set(t.category, g); categories.push(g); }
      seen.get(t.category).tools.push(t);
    }
    return { generatedAt: new Date().toISOString(), total: rows.length,
      counts: counts(), errors, categories, tools: rows,
      flagship: { profile: flagshipProfile(env), tools: rows.filter((t) => t.flagship) } };
  }
  /** Express-or-plain-http handler: GET /api/tools?q=&category=&status=&tier= */
  function apiHandler(req, res) {
    let q = {};
    try { q = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams); } catch { q = (req && req.query) || {}; }
    const body = JSON.stringify(uiData({ q: q.q, category: q.category, status: q.status, tier: q.tier }));
    if (res && typeof res.writeHead === 'function') {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(body);
    } else if (res && typeof res.json === 'function') res.json(JSON.parse(body));
    return body;
  }
  return {
    tools, errors, duplicates,
    get: (name) => byName.get(name) || null,
    list, search, counts, uiData, apiHandler,
    categories: () => [...new Set(tools.map((t) => t.category))].sort(),
  };
}

/* Client snippet for the Tools section: search box + category groups +
   status dots (green = installed/configured, amber = missing-key).
   XSS-safe: all server strings go through textContent. */
const CLIENT_SNIPPET = `
window.WAgentTools = {
  async render(el, apiUrl) {
    el.textContent = 'Loading tools…';
    let data;
    try { data = await (await fetch(apiUrl || '/api/tools')).json(); }
    catch (e) { el.textContent = 'Tools unavailable: ' + e.message; return; }
    el.textContent = '';
    const bar = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'search'; input.placeholder = 'Search ' + data.total + ' installed tools…';
    input.setAttribute('aria-label', 'Search tools');
    const meta = document.createElement('span');
    const c = data.counts.byStatus || {};
    meta.textContent = ' ' + data.total + ' tools · ' + (c.installed || 0) + ' installed · ' +
      (c.configured || 0) + ' configured · ' + (c['missing-key'] || 0) + ' missing-key';
    bar.append(input, meta); el.appendChild(bar);
    if (data.flagship && data.flagship.profile) {
      const f = data.flagship.profile, sec = document.createElement('section');
      const h = document.createElement('h2'); h.textContent = '★ Flagship — Bloodshot + Interactive Browser Fleet';
      sec.appendChild(h);
      [f.bloodshot, f.bloodBrowser].forEach(b => {
        const p = document.createElement('p');
        const dot = document.createElement('span'); dot.textContent = '● ';
        dot.style.color = b.dot === 'amber' ? '#d97706' : '#16a34a';
        const txt = document.createElement('span');
        txt.textContent = b.name + ' — ' + b.status + (b.renderRouting ? ' · ' + b.renderRouting : '') +
          (b.installed ? '' : ' · install: ' + b.install);
        p.append(dot, txt); sec.appendChild(p);
      });
      const hp = document.createElement('p');
      hp.textContent = 'Host: ' + f.host.mode + (f.host.isVps ? ' (VPS)' : '') + ' · fleet profile ' +
        f.host.fleetProfile + ' · Chromium ' + f.host.chromium + ' · ' + f.host.interactive;
      sec.appendChild(hp); el.appendChild(sec);
    }
    const body = document.createElement('div'); el.appendChild(body);
    const draw = (rows) => {
      body.textContent = '';
      const groups = {};
      rows.forEach(t => { (groups[t.category] = groups[t.category] || []).push(t); });
      Object.keys(groups).sort().forEach(cat => {
        const h = document.createElement('h3');
        h.textContent = cat + ' (' + groups[cat].length + ')'; body.appendChild(h);
        const ul = document.createElement('ul');
        groups[cat].forEach(t => {
          const li = document.createElement('li');
          const dot = document.createElement('span');
          dot.textContent = '● ';
          dot.style.color = t.dot === 'amber' ? '#d97706' : '#16a34a';
          dot.title = t.status + (t.missing && t.missing.length ? ' — set one of: ' + t.missing.join(', ') : '');
          const name = document.createElement('code'); name.textContent = t.name;
          const rest = document.createElement('span');
          rest.textContent = (t.flagship ? ' ★' : '') + ' [' + t.tier + '] ' + t.status + (t.approval ? ' · approval' : '') +
            (t.userOnly ? ' · UI-only' : '') + (t.desc ? ' — ' + t.desc : '');
          li.append(dot, name, rest); ul.appendChild(li);
        });
        body.appendChild(ul);
      });
      if (!rows.length) body.textContent = 'No tools match.';
    };
    draw(data.tools);
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      draw(!q ? data.tools : data.tools.filter(t =>
        (t.name + ' ' + t.desc + ' ' + t.category).toLowerCase().includes(q)));
    });
  }
};`;

module.exports = {
  createRegistry, scanLibTools, scanServerTools, categorize, tierOf,
  flagshipProfile, FLAGSHIP_TOOLS,
  needsOf, statusOf, normalizeDef, CLIENT_SNIPPET, WRITE_TOOLS,
};
