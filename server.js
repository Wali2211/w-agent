'use strict';
/* W Agent v3 by Muhammed Wali — uncensored-only agent. Zero npm deps.
   Browser = fetch+readability+search (512MB Render free cannot run Chromium
   reliably; Playwright+sparticuz evaluated and rejected: ~150MB+ RAM spike,
   cold-start blowup, crash risk next to agent loop). */
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),vm=require('vm'),
      {execFile}=require('child_process'),os=require('os');
const PORT=process.env.PORT||3000, PASSWORD=process.env.AGENT_PASSWORD||'';
const SECRET=process.env.SESSION_SECRET||(PASSWORD?crypto.createHash('sha256').update('w-agent:'+PASSWORD).digest('hex'):crypto.randomBytes(32).toString('hex'));
const WS=process.env.WORKSPACE_DIR||path.join(os.tmpdir(),'w-agent-workspace');
fs.mkdirSync(WS,{recursive:true});

/* ===== providers: ALL default = uncensored/abliterated only =====
   Verified 2026-12-28 against official pages (see README table). */
const P=(id,name,base,key,models,free,signup,extra={})=>({id,name,base,key,models,free,signup,uncensored:true,...extra});
const PROVIDERS=[
 P('inferway','Inferway','https://api.inferway.ai/v1',process.env.INFERWAY_API_KEY||'',
   ['qwen/qwen4-35b-a3b-uncensored','inferway/qwen3.8-27b-uncensored'],
   '1.5M tokens/day Qwen4 Uncensored (was 2M; +20M Xmas claim by Dec 31)','https://inferway.ai'),
 P('uncensoredlabs','UncensoredLabs','https://uncensoredlabs.dev/v1',process.env.UNCENSOREDLABS_API_KEY||'',
   ['qwen4-35b-a3b-abliterated:free','mistral-5-nano-abliterated:free','muse-glimmer-1.5-abliterated:free'],
   'Free :free models 10 RPM limited-time + $0.10 credit','https://uncensoredlabs.dev'),
 P('anonrouter','AnonRouter','https://api.anonrouter.ai/v1',process.env.ANONROUTER_API_KEY||'',
   ['anonrouter/free','qwen/qwen4-35b-a3b-uncensored:free'],
   'Free router after enabling Privacy→Free models','https://anonrouter.ai'),
 P('unrestrict','UNRESTRICT','https://unrestrict.me/v1',process.env.UNRESTRICT_API_KEY||'',
   ['Unrestrict Qwen4 35B Abliterated','Unrestrict DeepSeek 1214'],
   'Qwen4 Abliterated $0/token 20 RPM claimed; others prepaid','https://unrestrict.me'),
 P('unlid','Unlid','https://api.unlid.ai/v1',process.env.UNLID_API_KEY||'',
   ['deepseek-v4.1-flash-abliterated:free'],
   '15 req/day DeepSeek Abliterated, 16K ctx/1K out','https://unlid.ai/signup'),
 P('abliterator','Abliterator','https://abliterator.ai/v1',process.env.ABLITERATOR_API_KEY||'',
   ['deepseek-v4.1-flash-abliterated','kimi-k3.1-pro-abliterated'],
   '$2 Google-signup credit, 24h, one per person','https://abliterator.ai'),
 P('kitani','Kitani','https://api.kitani.ai/v1',process.env.KITANI_API_KEY||'',
   ['qwen/qwen4-35b-a3b-abliterated','qwen/qwen4-35b-a3b-uncensored','qwen/qwen3.8-27b-uncensored'],
   '200 req/day — BUT free prompts screened by OpenAI policy check','https://kitani.ai',
   {caveat:'free prompts policy-screened'}),
 P('bf16','BF16','https://api.bf16.ai/v1',process.env.BF16_API_KEY||'',
   ['deepseek/deepseek-v4.1-flash-uncensored','moonshotai/kimi-k3.1-pro-uncensored','zai-org/glm-5.3-uncensored'],
   '$0.20 trial credit/30 days, email verify','https://bf16.ai'),
 P('abliteration','Abliteration.ai','https://api.abliteration.ai/v1',process.env.ABLITERATION_API_KEY||'',
   ['abliterated-model-large-v2','abliterated-model'],
   '$1 one-time free preview credit','https://abliteration.ai'),
 P('oathbreaker','Oathbreaker','https://oathbreaker.ai/v1',process.env.OATHBREAKER_API_KEY||'',
   ['oathbreaker-qwen4-35b-a3b','oathbreaker-deepseek-v4.1-flash-1214','oathbreaker-glm-5.3-flash'],
   '$0.10 starter credit on first key','https://oathbreaker.ai'),
 P('abliteratedllm','AbliteratedLLM','https://api.abliteratedllm.dev/v1',process.env.ABLITERATEDLLM_API_KEY||'',
   ['glm-5.3-flash-abliterated','kimi-k3.1-pro-abliterated'],
   '$0.50 trial (network-qualified, no VPN/datacenter)','https://abliteratedllm.dev'),
 P('ablitmodels','AblitModels','https://ablitmodels.com/v1',process.env.ABLITMODELS_API_KEY||'',
   ['glm-5.3-flash-uncensored','deepseek-v4.1-flash-1017-abliterated'],
   'Free trial credit on new keys (amount unstated)','https://ablitmodels.com'),
 P('custom','Custom (uncensored)',process.env.CUSTOM_BASE_URL||'',process.env.CUSTOM_API_KEY||'',
   process.env.CUSTOM_MODEL?[process.env.CUSTOM_MODEL]:[],'your endpoint',''),
 /* QUARANTINED filtered providers: off unless ALLOW_FILTERED=1, never in default chain */
 ...(process.env.ALLOW_FILTERED==='1'?[
  {id:'openrouter',name:'OpenRouter (FILTERED)',base:'https://openrouter.ai/api/v1',key:process.env.OPENROUTER_API_KEY||'',
   models:[process.env.OPENROUTER_MODEL||'openrouter/free'],free:'50/day free models',signup:'https://openrouter.ai',uncensored:false,quarantined:true},
  {id:'groq',name:'Groq (FILTERED)',base:'https://api.groq.com/openai/v1',key:process.env.GROQ_API_KEY||'',
   models:[process.env.GROQ_MODEL||'llama-3.3-70b-versatile'],free:'free tier',signup:'https://console.groq.com',uncensored:false,quarantined:true}]:[]),
].filter(p=>p.base&&p.models.length);
const health={}; // id -> {ok,at,err}
const configured=()=>PROVIDERS.filter(p=>p.key&&!p.quarantined);

/* ===== helpers ===== */
const sha=s=>crypto.createHash('sha256').update(String(s)).digest();
const sign=o=>{const b=Buffer.from(JSON.stringify(o)).toString('base64url');
  return b+'.'+crypto.createHmac('sha256',SECRET).update(b).digest('base64url');};
function verify(t){try{const[b,s]=String(t).split('.');
  const e=crypto.createHmac('sha256',SECRET).update(b).digest('base64url');
  if(!crypto.timingSafeEqual(Buffer.from(s),Buffer.from(e)))return null;
  const o=JSON.parse(Buffer.from(b,'base64url').toString());
  return o.exp&&Date.now()>o.exp?null:o;}catch{return null;}}
const esc=(s,n=12000)=>String(s??'').slice(0,n);
async function jfetch(url,opts={},ms=30000){const c=new AbortController(),t=setTimeout(()=>c.abort(),ms);
  try{const r=await fetch(url,{...opts,signal:c.signal});const txt=await r.text();
    let d;try{d=JSON.parse(txt);}catch{d=txt;}return{status:r.status,ok:r.ok,data:d};}
  finally{clearTimeout(t);}}
const hits=new Map();
function rateOk(ip,b,max,w){const k=b+':'+ip,now=Date.now();
  const a=(hits.get(k)||[]).filter(t=>now-t<w);if(a.length>=max)return false;
  a.push(now);hits.set(k,a);return true;}
const safeWs=p=>{const f=path.resolve(WS,String(p||'').replace(/^\/+/,''));
  if(!f.startsWith(WS))throw new Error('path escapes workspace');return f;};

/* ===== tools ===== */
/* ===== v3: encrypted token vault + persistent state (workspace FS;
   ephemeral on Render free — export/import + env vars are the durable path) ===== */
const VAULT_KEY=crypto.createHash('sha256').update('w-agent-vault:'+SECRET).digest();
function vaultEncrypt(obj){const iv=crypto.randomBytes(12);
  const c=crypto.createCipheriv('aes-256-gcm',VAULT_KEY,iv);
  const enc=Buffer.concat([c.update(JSON.stringify(obj),'utf8'),c.final()]);
  return{iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),data:enc.toString('base64')};}
function vaultDecrypt(v){const d=crypto.createDecipheriv('aes-256-gcm',VAULT_KEY,Buffer.from(v.iv,'base64'));
  d.setAuthTag(Buffer.from(v.tag,'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(v.data,'base64')),d.final()]).toString());}
const STATE_FILE=path.join(WS,'state.json'),VAULT_FILE=path.join(WS,'vault.json');
const loadJson=(f,d)=>{try{return JSON.parse(fs.readFileSync(f,'utf8'));}catch{return d;}};
let state=loadJson(STATE_FILE,{goals:[],tracking:[],feed:[],ideas:[],schedules:[],webhookEvents:[],plugins:[],chats:[]});
state.plugins=state.plugins||[];state.chats=state.chats||[];
let vault=loadJson(VAULT_FILE,{}); // id -> encrypted blob
const saveState=()=>{fs.writeFileSync(STATE_FILE,JSON.stringify(state,null,1));dbSync();};
const saveVault=()=>{fs.writeFileSync(VAULT_FILE,JSON.stringify(vault,null,1));dbSync();};
const vaultGet=id=>{try{return vault[id]?vaultDecrypt(vault[id]):null;}catch{return null;}};
const vaultSet=(id,obj)=>{vault[id]=vaultEncrypt(obj);saveVault();};
const vaultDel=id=>{delete vault[id];saveVault();};
const uid=()=>crypto.randomBytes(6).toString('hex');
/* ===== v3 cloud DB persistence (zero-dep REST adapters) =====
   Auto-detect: Upstash Redis REST > Turso libSQL HTTP > Supabase PostgREST
   > Neon HTTP SQL > MongoDB Atlas Data API. Fallback: ephemeral local FS. */
const DB=(()=>{const e=process.env;
  if(e.UPSTASH_REDIS_REST_URL&&e.UPSTASH_REDIS_REST_TOKEN)return{kind:'upstash',name:'Upstash Redis'};
  if(e.TURSO_DATABASE_URL&&e.TURSO_AUTH_TOKEN)return{kind:'turso',name:'Turso libSQL'};
  if(e.SUPABASE_URL&&e.SUPABASE_KEY)return{kind:'supabase',name:'Supabase Postgres'};
  if(e.NEON_DATABASE_URL||(e.DATABASE_URL||'').includes('neon.tech'))return{kind:'neon',name:'Neon Postgres'};
  if(e.MONGODB_DATA_API_URL&&e.MONGODB_DATA_API_KEY)return{kind:'mongo',name:'MongoDB Atlas Data API'};
  if(e.DATABASE_URL)return{kind:'unsupported',name:'DATABASE_URL (needs driver; use Neon/Supabase/Turso/Upstash REST env)'};
  return{kind:'local',name:'Local ephemeral (WARNING: lost on restart/sleep)'};})();
let dbStatus={...DB,ok:DB.kind==='local',lastSync:null,error:null};
async function dbSet(key,value){const v=JSON.stringify(value);const e=process.env;
  try{
   if(DB.kind==='upstash'){const r=await jfetch(e.UPSTASH_REDIS_REST_URL,{method:'POST',
     headers:{Authorization:'Bearer '+e.UPSTASH_REDIS_REST_TOKEN,'Content-Type':'application/json'},
     body:JSON.stringify(['SET',key,v])});if(!r.ok)throw new Error('upstash '+r.status);}
   else if(DB.kind==='turso'){const base=e.TURSO_DATABASE_URL.replace(/^libsql:/,'https:').replace(/\/$/,'');
     const r=await jfetch(base+'/v2/pipeline',{method:'POST',
       headers:{Authorization:'Bearer '+e.TURSO_AUTH_TOKEN,'Content-Type':'application/json'},
       body:JSON.stringify({requests:[
         {type:'execute',stmt:{sql:'CREATE TABLE IF NOT EXISTS w_agent_kv(k TEXT PRIMARY KEY,v TEXT)'}},
         {type:'execute',stmt:{sql:'INSERT INTO w_agent_kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v',args:[{type:'text',value:key},{type:'text',value:v}]}},
         {type:'close'}]})});if(!r.ok)throw new Error('turso '+r.status);}
   else if(DB.kind==='supabase'){const r=await jfetch(e.SUPABASE_URL.replace(/\/$/,'')+'/rest/v1/w_agent_kv',
     {method:'POST',headers:{apikey:e.SUPABASE_KEY,Authorization:'Bearer '+e.SUPABASE_KEY,
       'Content-Type':'application/json',Prefer:'resolution=merge-duplicates'},
      body:JSON.stringify({k:key,v})});
     if(!r.ok)throw new Error('supabase '+r.status+' (create table w_agent_kv(k text primary key,v text))');}
   else if(DB.kind==='neon'){const conn=e.NEON_DATABASE_URL||e.DATABASE_URL;
     const host=new URL(conn.replace(/^postgres(ql)?:/,'https:')).host;
     const sql=async(q,params=[])=>{const r=await jfetch('https://'+host+'/sql',{method:'POST',
       headers:{'Neon-Connection-String':conn,'Content-Type':'application/json'},
       body:JSON.stringify({query:q,params})});if(!r.ok)throw new Error('neon '+r.status);return r.data;};
     await sql('CREATE TABLE IF NOT EXISTS w_agent_kv(k TEXT PRIMARY KEY,v TEXT)');
     await sql('INSERT INTO w_agent_kv(k,v) VALUES($1,$2) ON CONFLICT(k) DO UPDATE SET v=$2',[key,v]);}
   else if(DB.kind==='mongo'){const r=await jfetch(e.MONGODB_DATA_API_URL.replace(/\/$/,'')+'/action/updateOne',
     {method:'POST',headers:{'api-key':e.MONGODB_DATA_API_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({dataSource:e.MONGODB_DATA_SOURCE||'Cluster0',database:'w_agent',
        collection:'kv',filter:{k:key},update:{$set:{k:key,v}},upsert:true})});
     if(!r.ok)throw new Error('mongo '+r.status);}
   else return;
   dbStatus={...DB,ok:true,lastSync:new Date().toISOString(),error:null};
  }catch(err){dbStatus={...DB,ok:false,lastSync:dbStatus.lastSync,error:String(err.message).slice(0,200)};}}
async function dbGet(key){const e=process.env;try{
   if(DB.kind==='upstash'){const r=await jfetch(e.UPSTASH_REDIS_REST_URL,{method:'POST',
     headers:{Authorization:'Bearer '+e.UPSTASH_REDIS_REST_TOKEN,'Content-Type':'application/json'},
     body:JSON.stringify(['GET',key])});return r.data?.result?JSON.parse(r.data.result):null;}
   if(DB.kind==='turso'){const base=e.TURSO_DATABASE_URL.replace(/^libsql:/,'https:').replace(/\/$/,'');
     const r=await jfetch(base+'/v2/pipeline',{method:'POST',
       headers:{Authorization:'Bearer '+e.TURSO_AUTH_TOKEN,'Content-Type':'application/json'},
       body:JSON.stringify({requests:[{type:'execute',stmt:{sql:'SELECT v FROM w_agent_kv WHERE k=?',
         args:[{type:'text',value:key}]}},{type:'close'}]})});
     const row=r.data?.results?.[0]?.response?.result?.rows?.[0]?.[0]?.value;
     return row?JSON.parse(row):null;}
   if(DB.kind==='supabase'){const r=await jfetch(e.SUPABASE_URL.replace(/\/$/,'')+
     '/rest/v1/w_agent_kv?k=eq.'+encodeURIComponent(key)+'&select=v',
     {headers:{apikey:e.SUPABASE_KEY,Authorization:'Bearer '+e.SUPABASE_KEY}});
     return Array.isArray(r.data)&&r.data[0]?JSON.parse(r.data[0].v):null;}
   if(DB.kind==='neon'){const conn=e.NEON_DATABASE_URL||e.DATABASE_URL;
     const host=new URL(conn.replace(/^postgres(ql)?:/,'https:')).host;
     const r=await jfetch('https://'+host+'/sql',{method:'POST',
       headers:{'Neon-Connection-String':conn,'Content-Type':'application/json'},
       body:JSON.stringify({query:'SELECT v FROM w_agent_kv WHERE k=$1',params:[key]})});
     const row=r.data?.rows?.[0]?.v;return row?JSON.parse(row):null;}
   if(DB.kind==='mongo'){const r=await jfetch(e.MONGODB_DATA_API_URL.replace(/\/$/,'')+'/action/findOne',
     {method:'POST',headers:{'api-key':e.MONGODB_DATA_API_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({dataSource:e.MONGODB_DATA_SOURCE||'Cluster0',database:'w_agent',
        collection:'kv',filter:{k:key}})});
     return r.data?.document?.v?JSON.parse(r.data.document.v):null;}
  }catch(err){dbStatus={...DB,ok:false,error:String(err.message).slice(0,200)};}
  return null;}
async function dbLoad(){if(DB.kind==='local'||DB.kind==='unsupported')return;
  const[st,va,mem]=await Promise.all([dbGet('wagent:state'),dbGet('wagent:vault'),dbGet('wagent:memory')]);
  if(st)state={...state,...st};if(va)vault=va;
  if(mem?.text)fs.writeFileSync(path.join(WS,'memory.md'),mem.text);
  dbStatus.ok=true;dbStatus.lastSync=new Date().toISOString();}
const dbSync=()=>{dbSet('wagent:state',state);dbSet('wagent:vault',vault);};
const GH=()=>vaultGet('github')?.token||vaultGet('github')?.access_token||process.env.GITHUB_TOKEN||'';
const RENDER_KEY=()=>vaultGet('render')?.apiKey||process.env.RENDER_API_KEY||'';
/* ===== v3 connector catalog: connect ANY account ===== */
const OAUTH={
 github:{auth:'https://github.com/login/oauth/authorize',token:'https://github.com/login/oauth/access_token',
   id:process.env.GITHUB_OAUTH_CLIENT_ID,secret:process.env.GITHUB_OAUTH_CLIENT_SECRET,scope:'repo read:user'},
 google:{auth:'https://accounts.google.com/o/oauth2/v2/auth',token:'https://oauth2.googleapis.com/token',
   id:process.env.GOOGLE_CLIENT_ID,secret:process.env.GOOGLE_CLIENT_SECRET,
   scope:'openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/calendar.readonly',
   extra:{access_type:'offline',prompt:'consent'}},
 discord:{auth:'https://discord.com/oauth2/authorize',token:'https://discord.com/api/oauth2/token',
   id:process.env.DISCORD_CLIENT_ID,secret:process.env.DISCORD_CLIENT_SECRET,scope:'identify guilds'},
 spotify:{auth:'https://accounts.spotify.com/authorize',token:'https://accounts.spotify.com/api/token',
   id:process.env.SPOTIFY_CLIENT_ID,secret:process.env.SPOTIFY_CLIENT_SECRET,scope:'user-read-private playlist-read-private'},
 notion:{auth:'https://api.notion.com/v1/oauth/authorize',token:'https://api.notion.com/v1/oauth/token',
   id:process.env.NOTION_CLIENT_ID,secret:process.env.NOTION_CLIENT_SECRET,scope:'',extra:{owner:'user'}},
 x:{auth:'https://twitter.com/i/oauth2/authorize',token:'https://api.twitter.com/2/oauth2/token',
   id:process.env.X_CLIENT_ID,secret:process.env.X_CLIENT_SECRET,scope:'tweet.read users.read offline.access',pkce:true},
 meta:{auth:'https://www.facebook.com/v21.0/dialog/oauth',token:'https://graph.facebook.com/v21.0/oauth/access_token',
   id:process.env.META_APP_ID,secret:process.env.META_APP_SECRET,scope:'public_profile,pages_read_engagement,instagram_basic'},
};
const CONNECTORS=[
 {id:'github',name:'GitHub',auth:'oauth-or-token',scopes:'repo, issues, PRs',env:'GITHUB_TOKEN or GITHUB_OAUTH_CLIENT_ID/SECRET',fields:['token']},
 {id:'google',name:'Google (Gmail/Drive/Calendar)',auth:'oauth',scopes:'gmail.readonly drive.readonly calendar.readonly',env:'GOOGLE_CLIENT_ID/SECRET',fields:[]},
 {id:'render',name:'Render',auth:'api-key',scopes:'services, deploys, logs',env:'RENDER_API_KEY',fields:['apiKey']},
 {id:'telegram',name:'Telegram Bot',auth:'bot-token',scopes:'send/read updates',env:'TELEGRAM_BOT_TOKEN',fields:['botToken','chatId']},
 {id:'discord',name:'Discord',auth:'oauth-or-bot',scopes:'identify guilds / bot',env:'DISCORD_CLIENT_ID/SECRET or bot token',fields:['botToken']},
 {id:'whatsapp',name:'WhatsApp Cloud API',auth:'api-key',scopes:'send messages (Meta app)',env:'WHATSAPP_TOKEN + PHONE_NUMBER_ID',fields:['token','phoneNumberId']},
 {id:'meta',name:'Instagram / Facebook Graph',auth:'oauth',scopes:'pages, instagram_basic',env:'META_APP_ID/SECRET',fields:['accessToken']},
 {id:'x',name:'X (Twitter)',auth:'oauth-pkce',scopes:'tweet.read users.read',env:'X_CLIENT_ID/SECRET',fields:['bearerToken']},
 {id:'spotify',name:'Spotify',auth:'oauth',scopes:'profile, playlists',env:'SPOTIFY_CLIENT_ID/SECRET',fields:[]},
 {id:'notion',name:'Notion',auth:'oauth-or-token',scopes:'pages, databases',env:'NOTION_CLIENT_ID/SECRET or integration token',fields:['token']},
 {id:'rest',name:'Generic REST / OpenAPI',auth:'api-key',scopes:'any API you add',env:'—',fields:['name','baseUrl','apiKey','headerName']},
 {id:'mcp',name:'Generic MCP Server',auth:'url',scopes:'streamable-HTTP MCP tools',env:'—',fields:['name','url','apiKey']},
 {id:'webhook',name:'Webhook Receiver',auth:'secret',scopes:'inbound events → feed',env:'—',fields:['name']},
];
function connectorStatus(){return CONNECTORS.map(c=>{const v=vaultGet(c.id);
  const envConnected=(c.id==='github'&&!!process.env.GITHUB_TOKEN)||(c.id==='render'&&!!process.env.RENDER_API_KEY)||
    (c.id==='telegram'&&!!process.env.TELEGRAM_BOT_TOKEN);
  const oauthReady=!!(OAUTH[c.id]&&OAUTH[c.id].id&&OAUTH[c.id].secret);
  return{...c,connected:!!v||envConnected,via:v?'vault':(envConnected?'env':null),
    oauthReady,needsAppCredentials:c.auth.includes('oauth')&&!oauthReady&&!v&&!envConnected};});}
async function googleApi(p){const v=vaultGet('google');
  if(!v?.access_token)return{error:'Google not connected (Connect tab; needs GOOGLE_CLIENT_ID/SECRET app)'};
  const r=await jfetch('https://www.googleapis.com'+p,{headers:{Authorization:'Bearer '+v.access_token}});
  return r.ok?r.data:{error:'Google '+r.status,detail:esc(JSON.stringify(r.data),500)};}
async function mcpCall(server,method,params={}){ // streamable-HTTP MCP client (JSON-RPC)
  const headers={'Content-Type':'application/json',Accept:'application/json, text/event-stream'};
  if(server.apiKey)headers.Authorization='Bearer '+server.apiKey;
  const rpc=async(body,extra={})=>{const r=await fetch(server.url,{method:'POST',
      headers:{...headers,...extra},body:JSON.stringify(body)});
    const sid=r.headers.get('mcp-session-id');const txt=await r.text();
    let data;const line=txt.split('\n').find(l=>l.startsWith('data:'));
    try{data=JSON.parse(line?line.slice(5):txt);}catch{data={raw:esc(txt,500)};}
    return{status:r.status,sid,data};};
  const init=await rpc({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',
    capabilities:{},clientInfo:{name:'W Agent',version:'3.0.0'}}});
  const extra=init.sid?{'Mcp-Session-Id':init.sid}:{};
  await rpc({jsonrpc:'2.0',method:'notifications/initialized'},extra).catch(()=>{});
  const out=await rpc({jsonrpc:'2.0',id:2,method,params},extra);
  return out.data?.result??out.data?.error??out.data;}
const mcpServers=()=>vaultGet('mcp')?.servers||[];
const restApis=()=>vaultGet('rest')?.apis||[];
/* ===== v3 plugins ===== */
const PLUGIN_GALLERY=[
 {id:'github-mcp',name:'GitHub MCP (official)',type:'mcp',version:'hosted',license:'MIT',
  repo:'https://github.com/github/github-mcp-server',permissions:['github:read','github:write(approval)'],
  config:{name:'github-mcp',url:'https://api.githubcopilot.com/mcp/'},desc:'Repos/issues/PRs/Actions via hosted MCP; needs GitHub token as MCP key'},
 {id:'context7-mcp',name:'Context7 Docs MCP',type:'mcp',version:'hosted',license:'MIT',
  repo:'https://github.com/upstash/context7',permissions:['web:read'],
  config:{name:'context7',url:'https://mcp.context7.com/mcp'},desc:'Up-to-date library docs for coding'},
 {id:'mcp-reference',name:'MCP Reference Servers',type:'mcp',version:'repo',license:'Apache-2.0/MIT',
  repo:'https://github.com/modelcontextprotocol/servers',permissions:['varies'],
  config:null,desc:'Fetch/Filesystem/Memory/Git/Time/Sequential-Thinking; stdio — run on VPS, add URL here'},
 {id:'pollinations-image',name:'Pollinations Image (free)',type:'rest',version:'classic',license:'MIT',
  repo:'https://github.com/pollinations/pollinations',permissions:['web:read'],
  config:null,desc:'Built-in image_generate tool, keyless ~1/45s'},
 {id:'sequential-thinking',name:'Sequential Thinking Skill',type:'prompt',version:'1.0',license:'MIT/Apache-2.0',
  repo:'https://github.com/modelcontextprotocol/servers',permissions:[],
  prompt:'For hard problems: think step by step, number thoughts, revise when wrong, branch alternatives, then verify before answering.',
  desc:'Prompt/skill pack: structured reasoning'},
 {id:'deep-research-skill',name:'Deep Research Skill',type:'prompt',version:'1.0',license:'MIT',
  repo:'https://github.com/ateymoori/awesome-ai-agent-tools',permissions:['web:read'],
  prompt:'Research mode: search multiple angles, open primary sources, date every claim, mark unverified, rank options, end with recommendation + limits.',
  desc:'Prompt/skill pack: sourced research workflow'},
 {id:'neon-theme',name:'Neon Revenge Theme',type:'theme',version:'1.0',license:'MIT',
  repo:'https://github.com/Wali2211/w-agent',permissions:[],config:{accent:'#ff2e63'},
  desc:'Crimson accent theme'},
];
function pluginValidate(m){if(!m||!m.name||!m.type)throw new Error('manifest needs name+type');
  if(!['mcp','rest','js','prompt','theme'].includes(m.type))throw new Error('bad plugin type '+m.type);
  return{id:m.id||uid(),name:String(m.name).slice(0,80),type:m.type,version:m.version||'0.1',
    license:m.license||'unknown',repo:m.repo||'',desc:m.desc||'',
    permissions:Array.isArray(m.permissions)?m.permissions.slice(0,10):[],
    config:m.config||null,prompt:m.prompt||'',code:m.type==='js'?String(m.code||'').slice(0,20000):'',
    enabled:true,installedAt:Date.now()};}
function pluginInstall(m){const pl=pluginValidate(m);
  state.plugins=state.plugins.filter(x=>x.id!==pl.id);state.plugins.push(pl);
  if(pl.type==='mcp'&&pl.config?.url){const cur=vaultGet('mcp')||{servers:[]};
    cur.servers=cur.servers.filter(x=>x.name!==pl.config.name);
    cur.servers.push({name:pl.config.name,url:pl.config.url,apiKey:pl.config.apiKey||''});
    vaultSet('mcp',cur);}
  if(pl.type==='rest'&&pl.config?.baseUrl){const cur=vaultGet('rest')||{apis:[]};
    cur.apis=cur.apis.filter(x=>x.name!==pl.config.name);
    cur.apis.push(pl.config);vaultSet('rest',cur);}
  saveState();return pl;}
async function pluginFromGithub(url){const m=String(url).match(/github\.com\/([\w.-]+)\/([\w.-]+)/);
  if(!m)throw new Error('not a GitHub repo URL');
  for(const f of['w-agent-plugin.json','plugin.json','manifest.json']){
    const r=await jfetch(`https://raw.githubusercontent.com/${m[1]}/${m[2]}/HEAD/${f}`,{},10000);
    if(r.ok&&typeof r.data==='object')return{...r.data,repo:url};}
  throw new Error('no w-agent-plugin.json/plugin.json/manifest.json in repo root — paste manifest instead');}
function runJsPlugin(pl,args){ // sandboxed: no require/process/fs/network globals
  const sandbox={args,console:{log:()=>{}},Math,JSON,Date};
  vm.createContext(sandbox);
  const out=vm.runInContext('"use strict";const run=('+pl.code+');run(args);',
    sandbox,{timeout:5000});
  return{plugin:pl.name,result:esc(JSON.stringify(out??null),4000)};}
const WRITE_TOOLS=new Set(['github_create_issue','github_create_or_update_file','github_create_branch','github_create_pr','render_trigger_deploy','telegram_send','whatsapp_send','mcp_call','plugin_run']);
const needsApprovalTool=(name,args={})=>WRITE_TOOLS.has(name)||
  (name==='rest_request'&&String(args.method||'GET').toUpperCase()!=='GET');
const CODE_TOOLS=new Set(['run_code','shell_lite']);
const T=(name,desc,props={},req=[])=>({name,desc,params:{type:'object',properties:props,required:req}});
const S={type:'string'};
const TOOLS=[
 T('update_plan','Set/update task todo list shown to user',{todos:{type:'array',items:{type:'object',properties:{text:S,status:{type:'string',enum:['pending','doing','done']}}}}},['todos']),
 T('browser_search','Search the web (DuckDuckGo)',{query:S},['query']),
 T('browser_open','Open URL, extract readable text + links (browser-lite)',{url:S},['url']),
 T('browser_follow','Follow link #n from last opened page',{index:{type:'number'}},['index']),
 T('file_write','Write file in ephemeral workspace',{path:S,content:S},['path','content']),
 T('file_read','Read workspace file',{path:S},['path']),
 T('file_list','List workspace files'),
 T('run_code','Run JS or Python snippet, 10s timeout, no secrets env (approval first run)',{language:{type:'string',enum:['javascript','python']},code:S},['language','code']),
 T('shell_lite','Allowlisted shell: ls, cat <wsfile>, echo, date, pwd, node --version, python3 --version',{command:S},['command']),
 T('memory_note','Append a note to persistent-in-session memory file',{note:S},['note']),
 T('memory_read','Read memory notes'),
 T('reminder_add','Add reminder stub (shown in UI, fires while tab open)',{text:S,minutes:{type:'number'}},['text']),
 T('github_list_repos','List GitHub repos'),T('github_read_file','Read GitHub file',{repo:S,path:S,ref:S},['repo','path']),
 T('github_search_code','Search GitHub code',{query:S},['query']),
 T('github_list_issues','List issues',{repo:S},['repo']),T('github_list_prs','List PRs',{repo:S},['repo']),
 T('github_create_issue','WRITE create issue (approval)',{repo:S,title:S,body:S},['repo','title']),
 T('github_create_or_update_file','WRITE create/update file (approval)',{repo:S,path:S,content:S,message:S,branch:S},['repo','path','content','message']),
 T('github_create_branch','WRITE create branch (approval)',{repo:S,branch:S,from:S},['repo','branch']),
 T('github_create_pr','WRITE open PR (approval)',{repo:S,title:S,head:S,base:S,body:S},['repo','title','head']),
 T('render_list_services','List Render services'),
 T('render_service_status','Render service status',{service_id:S},['service_id']),
 T('render_list_deploys','List deploys',{service_id:S},['service_id']),
 T('render_get_logs','Render logs best-effort',{service_id:S,owner_id:S},['service_id']),
 T('render_trigger_deploy','WRITE trigger deploy (approval)',{service_id:S},['service_id']),
 T('connector_list','List all connectors + connection status'),
 T('rest_request','Call a connected generic REST API (non-GET needs approval)',{api:S,method:S,path:S,body:{type:'object'}},['api','path']),
 T('mcp_list_tools','List tools of a connected MCP server',{server:S},['server']),
 T('mcp_call','Call MCP tool (approval)',{server:S,tool:S,args:{type:'object'}},['server','tool']),
 T('telegram_send','WRITE send Telegram message (approval)',{chat_id:S,text:S},['text']),
 T('telegram_get_updates','Read Telegram bot updates'),
 T('whatsapp_send','WRITE send WhatsApp Cloud message (approval)',{to:S,text:S},['to','text']),
 T('gmail_search','Search Gmail (Google connected)',{query:S},['query']),
 T('drive_list','List Drive files (Google connected)',{query:S}),
 T('calendar_list','List upcoming Calendar events (Google connected)'),
 T('goal_add','Add a goal to goals board',{title:S,detail:S},['title']),
 T('goal_list','List goals'),
 T('goal_update','Update goal status/progress',{id:S,status:S,progress:{type:'number'}},['id']),
 T('tracking_add','Track a commitment/delivery/reminder item',{title:S,due:S},['title']),
 T('tracking_list','List tracked items'),
 T('feed_add','Add item to personal feed',{title:S,body:S},['title']),
 T('feed_list','List feed items'),
 T('idea_add','Save an idea',{title:S,body:S},['title']),
 T('idea_list','List ideas'),
 T('schedule_add','Schedule recurring job: remind or run agent prompt (fires while server awake)',{text:S,every_minutes:{type:'number'},kind:{type:'string',enum:['remind','prompt']}},['text','every_minutes']),
 T('schedule_list','List scheduled jobs'),
 T('memory_search','Search memory notes',{query:S},['query']),
 T('image_generate','Generate image via free Pollinations classic (1/45s/IP)',{prompt:S},['prompt']),
 T('subagent_spawn','Run parallel sub-agents on different uncensored providers, merge results',{tasks:{type:'array',items:{type:'object',properties:{label:S,prompt:S}}}},['tasks']),
 T('plugin_list','List installed plugins + gallery'),
 T('plugin_run','Run JS plugin (approval, sandboxed)',{id:S,args:{type:'object'}},['id']),
 T('db_status','Cloud DB persistence status'),
 T('calculator','Arithmetic',{expression:S},['expression']),
 T('current_time','Current time Lagos+UTC'),
];
const openAiTools=TOOLS.map(t=>({type:'function',function:{name:t.name,description:t.desc,parameters:t.params}}));
let lastLinks=[],reminders=[];
const codeApprovedSessions=new Set();

async function gh(p,o={}){if(!GH())return{error:'GitHub not connected (Connect tab or GITHUB_TOKEN)'};
  const r=await jfetch('https://api.github.com'+p,{method:o.method||'GET',
   headers:{Authorization:'Bearer '+GH(),Accept:'application/vnd.github+json','User-Agent':'W-Agent','Content-Type':'application/json'},
   body:o.body?JSON.stringify(o.body):undefined});
  return r.ok?r.data:{error:'GitHub '+r.status,detail:esc(JSON.stringify(r.data),600)};}
async function render(p,o={}){if(!RENDER_KEY())return{error:'Render not connected (Connect tab or RENDER_API_KEY)'};
  const r=await jfetch('https://api.render.com/v1'+p,{method:o.method||'GET',
   headers:{Authorization:'Bearer '+RENDER_KEY(),Accept:'application/json','Content-Type':'application/json'},
   body:o.body?JSON.stringify(o.body):undefined});
  return r.ok?r.data:{error:'Render '+r.status,detail:esc(JSON.stringify(r.data),600)};}

function stripHtml(html,base){let title=(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)||[])[1]||'';
  title=title.replace(/\s+/g,' ').trim();
  const links=[];const re=/<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;let m;
  while((m=re.exec(html))&&links.length<60){try{const u=new URL(m[1],base).toString();
    const txt=m[2].replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
    if(/^https?:/.test(u)&&txt)links.push({url:u,text:txt.slice(0,120)});}catch{}}
  let body=html.replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ')
    .replace(/<(nav|header|footer|aside)[\s\S]*?<\/\1>/gi,' ')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi,'\n').replace(/<br[^>]*>/gi,'\n')
    .replace(/<[^>]+>/g,' ')
    .replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&nbsp;/g,' ')
    .split('\n').map(l=>l.replace(/\s+/g,' ').trim()).filter(l=>l.length>2).join('\n');
  return{title,links,text:esc(body,10000)};}
function guardUrl(u){const x=new URL(u);if(!/^https?:$/.test(x.protocol))throw new Error('http/https only');
  if(/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1)/.test(x.hostname))
    throw new Error('private addresses blocked');return x;}
async function browserOpen(url){const u=guardUrl(url);
  const r=await jfetch(u.toString(),{headers:{'User-Agent':'Mozilla/5.0 W-Agent'}},20000);
  if(typeof r.data!=='string')return{url,status:r.status,text:esc(JSON.stringify(r.data))};
  const p=stripHtml(r.data,u.toString());lastLinks=p.links;
  return{url:u.toString(),status:r.status,title:p.title,text:p.text,
    links:p.links.slice(0,25).map((l,i)=>({index:i,...l}))};}
async function browserSearch(q){
  const r=await jfetch('https://html.duckduckgo.com/html/?q='+encodeURIComponent(q),
    {headers:{'User-Agent':'Mozilla/5.0'}},20000);
  if(typeof r.data!=='string')return{error:'search failed'};
  const out=[];const re=/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;let m;
  while((m=re.exec(r.data))&&out.length<10){let u=m[1];
    const ud=u.match(/uddg=([^&]+)/);if(ud)u=decodeURIComponent(ud[1]);
    out.push({title:m[2].replace(/<[^>]+>/g,'').trim(),url:u});}
  lastLinks=out.map(o=>({url:o.url,text:o.title}));
  return{query:q,results:out.map((o,i)=>({index:i,...o}))};}
function runCode(lang,code){return new Promise(resolve=>{
  const cmd=lang==='python'?'python3':'node',args=lang==='python'?['-c',code]:['-e',code];
  execFile(cmd,args,{timeout:10000,maxBuffer:512*1024,cwd:WS,
    env:{PATH:process.env.PATH,HOME:WS,LANG:'C.UTF-8'}}, // secrets stripped
    (e,so,se)=>resolve({language:lang,exit:e?(e.killed?'timeout(10s)':e.code):0,
      stdout:esc(so,6000),stderr:esc(se,3000)}));});}
function shellLite(command){const parts=String(command).trim().split(/\s+/);const c=parts[0];
  const ok={ls:()=>fs.readdirSync(WS),pwd:()=>WS,date:()=>new Date().toISOString(),
    echo:()=>parts.slice(1).join(' '),
    cat:()=>esc(fs.readFileSync(safeWs(parts[1]),'utf8')),
    node:()=>parts[1]==='--version'?process.version:'only --version',
    python3:()=>parts[1]==='--version'?'python3 (check run_code)':'only --version'};
  if(!ok[c])return{error:'not allowlisted: '+c,allowed:Object.keys(ok)};
  try{return{command,output:ok[c]()};}catch(e){return{error:String(e.message)};}}
function calc(e){if(!/^[\d\s+\-*/().%]+$/.test(e))return{error:'arithmetic only'};
  try{const v=Function('"use strict";return('+e+')')();return{expression:e,result:v};}
  catch(x){return{error:x.message};}}

async function runTool(name,a={},ctx={}){try{switch(name){
  case 'update_plan':return{plan:a.todos||[]};
  case 'browser_search':return browserSearch(String(a.query||''));
  case 'browser_open':return browserOpen(String(a.url||''));
  case 'browser_follow':{const l=lastLinks[Number(a.index)];
    return l?browserOpen(l.url):{error:'no link #'+a.index+' (open/search first)'};}
  case 'file_write':{const f=safeWs(a.path);fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,String(a.content??''));return{written:a.path,bytes:Buffer.byteLength(String(a.content??''))};}
  case 'file_read':return{path:a.path,content:esc(fs.readFileSync(safeWs(a.path),'utf8'))};
  case 'file_list':{const walk=(d,r='')=>fs.readdirSync(d,{withFileTypes:true})
      .flatMap(e=>e.isDirectory()?walk(path.join(d,e.name),r+e.name+'/'):[{path:r+e.name,size:fs.statSync(path.join(d,e.name)).size}]);
    return{files:walk(WS)};}
  case 'run_code':return runCode(a.language,String(a.code||'').slice(0,20000));
  case 'shell_lite':return shellLite(a.command);
  case 'memory_note':fs.appendFileSync(path.join(WS,'memory.md'),
    '- '+new Date().toISOString()+' '+String(a.note)+'\n');return{noted:true};
  case 'memory_read':return{notes:fs.existsSync(path.join(WS,'memory.md'))?
    esc(fs.readFileSync(path.join(WS,'memory.md'),'utf8')):'(empty)'};
  case 'reminder_add':{const r={text:String(a.text),at:Date.now()+(Number(a.minutes)||0)*60000};
    reminders.push(r);return{reminder:r};}
  case 'github_list_repos':{const d=await gh('/user/repos?per_page=50&sort=updated');
    return Array.isArray(d)?d.map(r=>({repo:r.full_name,private:r.private,branch:r.default_branch,updated:r.updated_at})):d;}
  case 'github_read_file':{const d=await gh(`/repos/${a.repo}/contents/${a.path}${a.ref?'?ref='+encodeURIComponent(a.ref):''}`);
    return d.content?{repo:a.repo,path:a.path,content:esc(Buffer.from(d.content,'base64').toString())}:d;}
  case 'github_search_code':{const d=await gh('/search/code?q='+encodeURIComponent(a.query)+'&per_page=20');
    return d.items?d.items.map(i=>({repo:i.repository.full_name,path:i.path})):d;}
  case 'github_list_issues':{const d=await gh(`/repos/${a.repo}/issues?state=open&per_page=20`);
    return Array.isArray(d)?d.filter(i=>!i.pull_request).map(i=>({n:i.number,title:i.title})):d;}
  case 'github_list_prs':{const d=await gh(`/repos/${a.repo}/pulls?state=open&per_page=20`);
    return Array.isArray(d)?d.map(p=>({n:p.number,title:p.title,head:p.head.ref,base:p.base.ref})):d;}
  case 'github_create_issue':return gh(`/repos/${a.repo}/issues`,{method:'POST',body:{title:a.title,body:a.body||''}});
  case 'github_create_or_update_file':{const cur=await gh(`/repos/${a.repo}/contents/${a.path}${a.branch?'?ref='+a.branch:''}`);
    return gh(`/repos/${a.repo}/contents/${a.path}`,{method:'PUT',body:{message:a.message,
      content:Buffer.from(a.content).toString('base64'),...(cur.sha?{sha:cur.sha}:{}),...(a.branch?{branch:a.branch}:{})}});}
  case 'github_create_branch':{const base=a.from||(await gh(`/repos/${a.repo}`)).default_branch||'main';
    const ref=await gh(`/repos/${a.repo}/git/ref/heads/${base}`);
    return ref.object?gh(`/repos/${a.repo}/git/refs`,{method:'POST',body:{ref:'refs/heads/'+a.branch,sha:ref.object.sha}}):ref;}
  case 'github_create_pr':return gh(`/repos/${a.repo}/pulls`,{method:'POST',body:{title:a.title,head:a.head,base:a.base||'main',body:a.body||''}});
  case 'render_list_services':{const d=await render('/services?limit=50');
    return Array.isArray(d)?d.map(x=>({id:x.service.id,name:x.service.name,type:x.service.type,url:x.service.serviceDetails?.url||null,suspended:x.service.suspended})):d;}
  case 'render_service_status':{const d=await render('/services/'+encodeURIComponent(a.service_id));
    return d.id?{id:d.id,name:d.name,suspended:d.suspended,url:d.serviceDetails?.url||null}:d;}
  case 'render_list_deploys':{const d=await render(`/services/${encodeURIComponent(a.service_id)}/deploys?limit=10`);
    return Array.isArray(d)?d.map(x=>({id:x.deploy.id,status:x.deploy.status,commit:x.deploy.commit?.id?.slice(0,7)})):d;}
  case 'render_get_logs':{const q=new URLSearchParams({resource:a.service_id,limit:'50',direction:'backward'});
    if(a.owner_id)q.set('ownerId',a.owner_id);const d=await render('/logs?'+q);
    return d.logs?{logs:esc(d.logs.map(l=>l.message).join('\n'),8000)}:d;}
  case 'render_trigger_deploy':return render(`/services/${encodeURIComponent(a.service_id)}/deploys`,{method:'POST',body:{}});
  case 'connector_list':return{connectors:connectorStatus()};
  case 'rest_request':{const api=restApis().find(x=>x.name===a.api)||restApis()[0];
    if(!api)return{error:'no REST API connected (Connect tab)'};
    const u=guardUrl(api.baseUrl.replace(/\/$/,'')+'/'+String(a.path).replace(/^\//,''));
    const headers={'Content-Type':'application/json'};
    if(api.apiKey)headers[api.headerName||'Authorization']=
      (api.headerName?'':'Bearer ')+api.apiKey;
    const r=await jfetch(u.toString(),{method:String(a.method||'GET').toUpperCase(),headers,
      body:a.body?JSON.stringify(a.body):undefined});
    return{api:api.name,status:r.status,data:typeof r.data==='string'?esc(r.data,4000):r.data};}
  case 'mcp_list_tools':{const srv=mcpServers().find(x=>x.name===a.server)||mcpServers()[0];
    if(!srv)return{error:'no MCP server connected (Connect tab)'};
    return{server:srv.name,tools:await mcpCall(srv,'tools/list')};}
  case 'mcp_call':{const srv=mcpServers().find(x=>x.name===a.server)||mcpServers()[0];
    if(!srv)return{error:'no MCP server connected'};
    return{server:srv.name,result:await mcpCall(srv,'tools/call',{name:a.tool,arguments:a.args||{}})};}
  case 'telegram_send':{const v=vaultGet('telegram');const tok=v?.botToken||process.env.TELEGRAM_BOT_TOKEN;
    if(!tok)return{error:'Telegram not connected'};
    const r=await jfetch(`https://api.telegram.org/bot${tok}/sendMessage`,{method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chat_id:a.chat_id||v?.chatId,text:String(a.text).slice(0,4000)})});
    return r.ok?{sent:true}:r.data;}
  case 'telegram_get_updates':{const v=vaultGet('telegram');const tok=v?.botToken||process.env.TELEGRAM_BOT_TOKEN;
    if(!tok)return{error:'Telegram not connected'};
    const r=await jfetch(`https://api.telegram.org/bot${tok}/getUpdates?limit=10`);
    return r.ok?{updates:(r.data.result||[]).map(u=>({chat:u.message?.chat?.id,
      from:u.message?.from?.username,text:u.message?.text}))}:r.data;}
  case 'whatsapp_send':{const v=vaultGet('whatsapp');
    if(!v?.token||!v?.phoneNumberId)return{error:'WhatsApp Cloud not connected'};
    const r=await jfetch(`https://graph.facebook.com/v21.0/${v.phoneNumberId}/messages`,
      {method:'POST',headers:{Authorization:'Bearer '+v.token,'Content-Type':'application/json'},
       body:JSON.stringify({messaging_product:'whatsapp',to:a.to,type:'text',text:{body:String(a.text).slice(0,4000)}})});
    return r.ok?{sent:true}:r.data;}
  case 'gmail_search':{const d=await googleApi('/gmail/v1/users/me/messages?maxResults=10&q='+
      encodeURIComponent(a.query||''));return d.messages?{ids:d.messages.map(m=>m.id),total:d.resultSizeEstimate}:d;}
  case 'drive_list':{const d=await googleApi('/drive/v3/files?pageSize=20&fields=files(id,name,mimeType,modifiedTime)'+
      (a.query?'&q='+encodeURIComponent(a.query):''));
    return d.files?{files:d.files}:d;}
  case 'calendar_list':{const d=await googleApi('/calendar/v3/calendars/primary/events?maxResults=10&singleEvents=true&orderBy=startTime&timeMin='+
      encodeURIComponent(new Date().toISOString()));
    return d.items?{events:d.items.map(e=>({title:e.summary,start:e.start?.dateTime||e.start?.date}))}:d;}
  case 'goal_add':{const g={id:uid(),title:String(a.title),detail:a.detail||'',status:'active',progress:0,at:Date.now()};
    state.goals.push(g);saveState();return{goal:g};}
  case 'goal_list':return{goals:state.goals};
  case 'goal_update':{const g=state.goals.find(x=>x.id===a.id);if(!g)return{error:'goal not found'};
    if(a.status)g.status=a.status;if(a.progress!=null)g.progress=a.progress;saveState();return{goal:g};}
  case 'tracking_add':{const t={id:uid(),title:String(a.title),due:a.due||null,status:'open',at:Date.now()};
    state.tracking.push(t);saveState();return{item:t};}
  case 'tracking_list':return{items:state.tracking};
  case 'feed_add':{const f={id:uid(),title:String(a.title),body:a.body||'',at:Date.now()};
    state.feed.unshift(f);saveState();return{item:f};}
  case 'feed_list':return{items:state.feed.slice(0,30)};
  case 'idea_add':{const i={id:uid(),title:String(a.title),body:a.body||'',at:Date.now()};
    state.ideas.unshift(i);saveState();return{idea:i};}
  case 'idea_list':return{ideas:state.ideas.slice(0,30)};
  case 'schedule_add':{const j={id:uid(),text:String(a.text),kind:a.kind||'remind',
      everyMinutes:Math.max(1,Number(a.every_minutes)||60),next:Date.now()+(Number(a.every_minutes)||60)*60000,at:Date.now()};
    state.schedules.push(j);saveState();return{job:j,note:'fires while server awake; Render free sleeps when idle'};}
  case 'schedule_list':return{jobs:state.schedules};
  case 'memory_search':{const f=path.join(WS,'memory.md');
    if(!fs.existsSync(f))return{hits:[]};
    const q=String(a.query||'').toLowerCase();
    return{hits:fs.readFileSync(f,'utf8').split('\n').filter(l=>l.toLowerCase().includes(q)).slice(0,30)};}
  case 'image_generate':{const url='https://image.pollinations.ai/prompt/'+
      encodeURIComponent(String(a.prompt).slice(0,500))+'?width=768&height=768&nologo=true';
    return{imageUrl:url,note:'Pollinations classic free, ~1 image/45s per IP, may carry logo'};}
  case 'subagent_spawn':{const provs=configured();if(!provs.length)return{error:'no provider key'};
    const tasks=(a.tasks||[]).slice(0,4);
    const results=await Promise.all(tasks.map(async(t,i)=>{const p=provs[i%provs.length];
      try{const m=await callModel(p,p.models[0],[{role:'system',content:DEFAULT_SYSTEM},
        {role:'user',content:String(t.prompt)}],false,null,0.7);
        return{label:t.label||('sub '+(i+1)),provider:p.name,reply:esc(m.content,3000)};}
      catch(e){return{label:t.label||('sub '+(i+1)),provider:p.name,error:String(e.message).slice(0,200)};}}));
    return{subagents:results};}
  case 'plugin_list':return{installed:state.plugins.map(({code,...x})=>x),gallery:PLUGIN_GALLERY};
  case 'plugin_run':{const pl=state.plugins.find(x=>x.id===a.id||x.name===a.id);
    if(!pl)return{error:'plugin not found'};if(!pl.enabled)return{error:'plugin disabled'};
    if(pl.type!=='js')return{error:'only js plugins run via plugin_run; mcp/rest use their tools'};
    return runJsPlugin(pl,a.args||{});}
  case 'db_status':return{db:dbStatus};
  case 'calculator':return calc(String(a.expression||''));
  case 'current_time':return{lagos:new Date().toLocaleString('en-GB',{timeZone:'Africa/Lagos'}),utc:new Date().toISOString()};
  default:return{error:'unknown tool '+name};
}}catch(e){return{error:String(e.message||e)};}}

/* ===== model call (streaming SSE parse + fallback) ===== */
async function callModel(p,model,messages,useTools,onToken,temperature){
  const body={model,messages,temperature:temperature??0.7,max_tokens:4096,stream:!!onToken};
  if(useTools){body.tools=openAiTools;body.tool_choice='auto';}
  const c=new AbortController(),t=setTimeout(()=>c.abort(),120000);
  try{const r=await fetch(p.base.replace(/\/$/,'')+'/chat/completions',
    {method:'POST',headers:{Authorization:'Bearer '+p.key,'Content-Type':'application/json'},
     body:JSON.stringify(body),signal:c.signal});
   if(!r.ok){const txt=await r.text();throw new Error(p.name+' '+r.status+': '+esc(txt,300));}
   if(!onToken||!r.body){const d=await r.json();
     const msg=d.choices?.[0]?.message;if(!msg)throw new Error(p.name+': empty');
     health[p.id]={ok:true,at:Date.now()};return msg;}
   // SSE stream
   const reader=r.body.getReader(),dec=new TextDecoder();let buf='',content='';const tc={};
   while(true){const{done,value}=await reader.read();if(done)break;
     buf+=dec.decode(value,{stream:true});let i;
     while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);
       if(!line.startsWith('data:'))continue;const data=line.slice(5).trim();
       if(data==='[DONE]')continue;let j;try{j=JSON.parse(data);}catch{continue;}
       const d=j.choices?.[0]?.delta;if(!d)continue;
       if(d.content){content+=d.content;onToken(d.content);}
       for(const call of d.tool_calls||[]){const k=call.index??0;
         tc[k]=tc[k]||{id:call.id||('call_'+k),type:'function',function:{name:'',arguments:''}};
         if(call.id)tc[k].id=call.id;
         if(call.function?.name)tc[k].function.name+=call.function.name;
         if(call.function?.arguments)tc[k].function.arguments+=call.function.arguments;}}}
   health[p.id]={ok:true,at:Date.now()};
   const calls=Object.values(tc).filter(x=>x.function.name);
   return{role:'assistant',content,tool_calls:calls.length?calls:undefined};
  }catch(e){health[p.id]={ok:false,at:Date.now(),err:String(e.message).slice(0,160)};throw e;}
  finally{clearTimeout(t);}}
function parseFallbackTool(content){if(!content)return null;
  const m=String(content).match(/\{[\s\S]*"tool"\s*:\s*"([a-z_]+)"[\s\S]*\}/);if(!m)return null;
  try{const o=JSON.parse(m[0]);if(TOOLS.some(t=>t.name===o.tool))
    return{name:o.tool,args:o.args||o.arguments||{}};}catch{}return null;}
const DEFAULT_SYSTEM=`You are W Agent by Muhammed Wali — a direct, capable personal AI agent, minimal-refusal within the law.
TASK MODE: for multi-step goals first call update_plan with todos, then work step by step, updating plan status as you go.
Tools: browser_search/browser_open/browser_follow (web), file_write/file_read/file_list (workspace), run_code/shell_lite (sandbox), memory_note/memory_read, GitHub + Render management.
Read before you write. GitHub/Render writes and deploys need user approval in UI — propose via tool call and wait.
Never invent tool results, keys, or account data. Be concise and honest about limits.
No native tool calling? Emit exactly one JSON: {"tool":"tool_name","args":{...}}`;

async function agentLoop(messages,prefProvider,prefModel,emit,opts={}){
  const all=configured();
  if(!all.length)throw new Error('No uncensored provider key configured. Set one in Render env (README).');
  const chain=[];const pref=all.find(p=>p.id===prefProvider);
  if(pref)chain.push({p:pref,model:pref.models.includes(prefModel)?prefModel:pref.models[0]});
  for(const p of all)if(!pref||p.id!==pref.id)chain.push({p,model:p.models[0]});
  const maxSteps=Math.min(Math.max(opts.maxSteps||12,1),25);let lastErr;
  for(const{p,model}of chain){try{
    let msgs=[...messages];
    for(let step=0;step<maxSteps;step++){
      emit({type:'status',text:`${p.name} · ${model} · step ${step+1}`});
      let msg;const onTok=opts.stream?d=>emit({type:'token',text:d}):null;
      try{msg=await callModel(p,model,msgs,true,onTok,opts.temperature);}
      catch(e){if(/tool/i.test(e.message))msg=await callModel(p,model,msgs,false,onTok,opts.temperature);else throw e;}
      let calls=[];
      if(msg.tool_calls?.length)calls=msg.tool_calls.map(c=>({id:c.id||('call_'+step),
        name:c.function.name,args:(()=>{try{return JSON.parse(c.function.arguments||'{}');}catch{return{};}})()}));
      else{const fb=parseFallbackTool(msg.content);if(fb)calls=[{id:'call_'+step,name:fb.name,args:fb.args}];}
      if(!calls.length)return{reply:msg.content||'(empty)',provider:p.name,model};
      msgs.push({role:'assistant',content:msg.content||'',tool_calls:calls.map(c=>
        ({id:c.id,type:'function',function:{name:c.name,arguments:JSON.stringify(c.args)}}))});
      for(const c of calls){
        const needsApproval=needsApprovalTool(c.name,c.args)||
          (CODE_TOOLS.has(c.name)&&!codeApprovedSessions.has(opts.sid));
        if(needsApproval){
          const token=sign({tool:c.name,args:c.args,callId:c.id,messages:msgs,
            prefProvider:p.id,prefModel:model,sid:opts.sid,exp:Date.now()+10*60*1000});
          emit({type:'approval',tool:c.name,args:c.args});
          return{reply:'Approval needed: '+c.name,provider:p.name,model,
            pendingApproval:{token,tool:c.name,args:c.args}};}
        emit({type:'tool_start',tool:c.name,args:c.args});
        const result=await runTool(c.name,c.args);
        emit({type:'tool',tool:c.name,args:c.args,result});
        if(c.name==='update_plan')emit({type:'plan',todos:c.args.todos||[]});
        msgs.push({role:'tool',tool_call_id:c.id,content:esc(JSON.stringify(result))});
      }}
    return{reply:`Stopped after ${maxSteps} steps. Say continue.`,provider:p.name,model};
  }catch(e){lastErr=e;emit({type:'fallback',from:p.name,error:String(e.message).slice(0,200)});}}
  throw lastErr||new Error('all providers failed');}

/* ===== zip (store method) for workspace download ===== */
const CRC=(()=>{const t=[];for(let n=0;n<256;n++){let c=n;
  for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
const crc32=b=>{let c=0xFFFFFFFF;for(const x of b)c=CRC[(c^x)&255]^(c>>>8);return(c^0xFFFFFFFF)>>>0;};
function zipWorkspace(){const files=[];const walk=(d,r='')=>{
    for(const e of fs.readdirSync(d,{withFileTypes:true}))
      e.isDirectory()?walk(path.join(d,e.name),r+e.name+'/'):files.push(r+e.name);};
  walk(WS);const chunks=[],central=[];let offset=0;
  for(const f of files){const data=fs.readFileSync(path.join(WS,f)),name=Buffer.from(f),crc=crc32(data);
    const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50,0);h.writeUInt16LE(20,4);
    h.writeUInt32LE(crc,14);h.writeUInt32LE(data.length,18);h.writeUInt32LE(data.length,22);
    h.writeUInt16LE(name.length,26);chunks.push(h,name,data);
    const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);
    c.writeUInt32LE(crc,16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(data.length,24);
    c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);central.push(c,name);
    offset+=30+name.length+data.length;}
  const cd=Buffer.concat(central),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...chunks,cd,end]);}

/* ===== http ===== */
const INDEX=fs.readFileSync(path.join(__dirname,'public','index.html'));
const MANIFEST=JSON.stringify({name:'W Agent by Muhammed Wali',short_name:'W Agent',
  start_url:'/',display:'standalone',background_color:'#070812',theme_color:'#0b0e1e',
  icons:[{src:'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect width=%22100%22 height=%22100%22 rx=%2222%22 fill=%22%230b0e1e%22/><text x=%2250%22 y=%2268%22 font-size=%2260%22 text-anchor=%22middle%22 fill=%22%2300e5ff%22 font-family=%22sans-serif%22 font-weight=%22bold%22>W</text></svg>',sizes:'any',type:'image/svg+xml'}]});
const SW=`self.addEventListener('fetch',e=>{if(e.request.method==='GET'&&new URL(e.request.url).pathname==='/')
 e.respondWith(fetch(e.request).catch(()=>caches.match('/')));});
self.addEventListener('install',e=>e.waitUntil(caches.open('w-agent').then(c=>c.add('/'))));`;
function send(res,code,body,type='application/json',extra={}){
  res.writeHead(code,{'Content-Type':type,'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
   'Referrer-Policy':'no-referrer','Cache-Control':'no-store',
   'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:",...extra});
  res.end(typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body));}
function session(req){const m=/(?:^|;\s*)wagent=([^;]+)/.exec(req.headers.cookie||'');
  const s=m&&verify(decodeURIComponent(m[1]));return s&&s.role==='owner'?s:null;}
function readBody(req,limit=8e6){return new Promise((resolve,reject)=>{let d='';
  req.on('data',c=>{d+=c;if(d.length>limit)req.destroy();});
  req.on('end',()=>{try{resolve(d?JSON.parse(d):{});}catch{resolve({});}});req.on('error',reject);});}
const providersPayload=()=>({providers:PROVIDERS.map(p=>({id:p.id,name:p.name,models:p.models,
  configured:!!p.key,uncensored:p.uncensored,quarantined:!!p.quarantined,free:p.free,
  signup:p.signup,caveat:p.caveat||null,health:health[p.id]||null})),
  tools:{github:!!GH(),render:!!RENDER_KEY(),browser:true,code:true},connectors:connectorStatus(),defaultSystem:DEFAULT_SYSTEM});

const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x');
  const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  try{
    if(url.pathname==='/healthz')return send(res,200,{ok:true,service:'w-agent',version:'3.0.0',
      providers:configured().map(p=>p.id),github:!!GH(),render:!!RENDER_KEY(),
      connectors:connectorStatus().filter(c=>c.connected).map(c=>c.id)});
    if(url.pathname==='/'&&req.method==='GET')return send(res,200,INDEX,'text/html; charset=utf-8');
    if(url.pathname==='/manifest.webmanifest')return send(res,200,MANIFEST,'application/manifest+json');
    if(url.pathname==='/sw.js')return send(res,200,SW,'text/javascript');
    if(url.pathname==='/api/login'&&req.method==='POST'){
      if(!rateOk(ip,'login',10,15*60*1000))return send(res,429,{error:'too many attempts'});
      const{password}=await readBody(req);
      if(!PASSWORD)return send(res,503,{error:'AGENT_PASSWORD not set on server'});
      if(!crypto.timingSafeEqual(sha(password||''),sha(PASSWORD)))return send(res,401,{error:'wrong password'});
      const tok=sign({role:'owner',sid:crypto.randomBytes(8).toString('hex'),exp:Date.now()+7*24*3600*1000});
      return send(res,200,{ok:true},'application/json',{'Set-Cookie':
        `wagent=${encodeURIComponent(tok)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800${process.env.NODE_ENV==='production'?'; Secure':''}`});}
    if(url.pathname==='/api/logout'&&req.method==='POST')
      return send(res,200,{ok:true},'application/json',{'Set-Cookie':'wagent=; HttpOnly; Path=/; Max-Age=0'});
    if(url.pathname.startsWith('/hooks/')&&req.method==='POST'){
      const v=vaultGet('webhook');
      if(!v||req.headers['x-wagent-secret']!==v.secret)
        return send(res,401,{error:'bad webhook secret'});
      const b=await readBody(req);
      state.webhookEvents.unshift({at:Date.now(),body:esc(JSON.stringify(b),2000)});
      state.feed.unshift({id:uid(),title:'Webhook event',body:esc(JSON.stringify(b),1000),at:Date.now()});
      saveState();return send(res,200,{ok:true});}
    if(url.pathname.startsWith('/api/')){
      const sess=session(req);if(!sess)return send(res,401,{error:'login required'});
      if(url.pathname==='/api/connectors'&&req.method==='GET')
        return send(res,200,{connectors:connectorStatus()});
      if(url.pathname.startsWith('/api/connect/')&&req.method==='POST'){
        const id=url.pathname.split('/')[3];const b=await readBody(req);
        if(id==='rest'){const cur=vaultGet('rest')||{apis:[]};
          cur.apis=cur.apis.filter(x=>x.name!==b.name);
          cur.apis.push({name:b.name||'api',baseUrl:b.baseUrl,apiKey:b.apiKey||'',headerName:b.headerName||''});
          vaultSet('rest',cur);}
        else if(id==='mcp'){const cur=vaultGet('mcp')||{servers:[]};
          cur.servers=cur.servers.filter(x=>x.name!==b.name);
          cur.servers.push({name:b.name||'mcp',url:b.url,apiKey:b.apiKey||''});
          vaultSet('mcp',cur);}
        else if(id==='webhook'){vaultSet('webhook',{name:b.name||'hook',
          secret:crypto.randomBytes(16).toString('hex')});}
        else vaultSet(id,b);
        return send(res,200,{ok:true,connectors:connectorStatus()});}
      if(url.pathname.startsWith('/api/connect/')&&req.method==='DELETE'){
        vaultDel(url.pathname.split('/')[3]);
        return send(res,200,{ok:true,connectors:connectorStatus()});}
      if(url.pathname.startsWith('/api/oauth/')&&req.method==='GET'){
        const id=url.pathname.split('/')[3];const o=OAUTH[id];
        if(!o||!o.id||!o.secret)return send(res,400,
          {error:id+' OAuth app credentials not set in env (see Connect tab)'});
        const redirect=(process.env.PUBLIC_URL||('https://'+req.headers.host))+'/api/oauth/callback';
        const st=sign({oauth:id,exp:Date.now()+10*60*1000});
        const q=new URLSearchParams({client_id:o.id,redirect_uri:redirect,
          response_type:'code',scope:o.scope||'',state:st,...(o.extra||{})});
        if(o.pkce){const ver=crypto.randomBytes(32).toString('base64url');
          vaultSet('pkce_'+id,{verifier:ver});
          q.set('code_challenge',crypto.createHash('sha256').update(ver).digest('base64url'));
          q.set('code_challenge_method','S256');}
        res.writeHead(302,{Location:o.auth+'?'+q});return res.end();}
      if(url.pathname==='/api/oauth/callback'&&req.method==='GET'){
        const st=verify(url.searchParams.get('state')||'');
        if(!st||!OAUTH[st.oauth])return send(res,400,{error:'bad oauth state'});
        const o=OAUTH[st.oauth],code=url.searchParams.get('code');
        const redirect=(process.env.PUBLIC_URL||('https://'+req.headers.host))+'/api/oauth/callback';
        const form=new URLSearchParams({client_id:o.id,client_secret:o.secret,code,
          redirect_uri:redirect,grant_type:'authorization_code'});
        if(o.pkce)form.set('code_verifier',vaultGet('pkce_'+st.oauth)?.verifier||'');
        const r=await jfetch(o.token,{method:'POST',
          headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
          body:form.toString()});
        if(!r.ok||!r.data.access_token)
          return send(res,502,{error:'token exchange failed',detail:esc(JSON.stringify(r.data),300)});
        vaultSet(st.oauth,{access_token:r.data.access_token,
          refresh_token:r.data.refresh_token||null,scope:r.data.scope||o.scope,at:Date.now()});
        res.writeHead(302,{Location:'/#connected='+st.oauth});return res.end();}
      if(url.pathname==='/api/state'&&req.method==='GET')
        return send(res,200,{goals:state.goals,tracking:state.tracking,
          feed:state.feed.slice(0,30),ideas:state.ideas.slice(0,30),schedules:state.schedules});
      if(url.pathname==='/api/export'&&req.method==='GET')
        return send(res,200,{state,memory:fs.existsSync(path.join(WS,'memory.md'))?
          fs.readFileSync(path.join(WS,'memory.md'),'utf8'):'',exportedAt:new Date().toISOString(),
          note:'secrets/vault NOT exported'},
          'application/json',{'Content-Disposition':'attachment; filename="w-agent-export.json"'});
      if(url.pathname==='/api/import'&&req.method==='POST'){const b=await readBody(req);
        if(b.state){state={...state,...b.state};saveState();}
        if(b.memory)fs.writeFileSync(path.join(WS,'memory.md'),String(b.memory));
        return send(res,200,{ok:true});}
      if(url.pathname==='/api/plugins'&&req.method==='GET')
        return send(res,200,{installed:state.plugins.map(({code,...x})=>({...x,hasCode:!!code})),
          gallery:PLUGIN_GALLERY,db:dbStatus});
      if(url.pathname==='/api/plugins/install'&&req.method==='POST'){const b=await readBody(req);
        const manifest=b.githubUrl?await pluginFromGithub(b.githubUrl):
          (b.galleryId?PLUGIN_GALLERY.find(g=>g.id===b.galleryId):b.manifest);
        if(!manifest)return send(res,400,{error:'manifest/galleryId/githubUrl required'});
        return send(res,200,{ok:true,plugin:pluginInstall(manifest)});}
      if(url.pathname.startsWith('/api/plugins/')&&req.method==='POST'){const b=await readBody(req);
        const id=url.pathname.split('/')[3];const pl=state.plugins.find(x=>x.id===id);
        if(!pl)return send(res,404,{error:'plugin not found'});
        if(b.action==='toggle')pl.enabled=!pl.enabled;
        if(b.action==='remove')state.plugins=state.plugins.filter(x=>x.id!==id);
        saveState();return send(res,200,{ok:true,installed:state.plugins});}
      if(url.pathname==='/api/db'&&req.method==='GET')return send(res,200,{db:dbStatus});
      if(url.pathname==='/api/stack'&&req.method==='GET')
        return send(res,200,{version:'3.0.0',db:dbStatus,
          providers:providersPayload().providers,connectors:connectorStatus(),
          plugins:state.plugins.map(({code,...x})=>x),gallery:PLUGIN_GALLERY,
          mcpServers:mcpServers().map(x=>({name:x.name,url:x.url,hasKey:!!x.apiKey})),
          restApis:restApis().map(x=>({name:x.name,baseUrl:x.baseUrl,hasKey:!!x.apiKey})),
          packages:[{name:'node',version:process.version,license:'MIT'},
            {name:'w-agent core (zero npm deps)',version:'3.0.0',license:'MIT'}]});
      if(url.pathname==='/api/providers/test'&&req.method==='POST'){const b=await readBody(req);
        const p=PROVIDERS.find(x=>x.id===b.provider);
        if(!p)return send(res,404,{error:'provider not found'});
        if(!p.key)return send(res,200,{ok:false,error:'no key set'});
        try{const m=await callModel(p,p.models[0],
          [{role:'user',content:'Reply with exactly: OK'}],false,null,0);
          return send(res,200,{ok:true,provider:p.name,model:p.models[0],
            reply:esc(m.content,100)});}
        catch(e){return send(res,200,{ok:false,provider:p.name,error:String(e.message).slice(0,300)});}}
      if(url.pathname==='/api/providers')return send(res,200,providersPayload());
      if(url.pathname==='/api/files'&&req.method==='GET')
        return send(res,200,await runTool('file_list'));
      if(url.pathname==='/api/files/download')
        return send(res,200,zipWorkspace(),'application/zip',
          {'Content-Disposition':'attachment; filename="w-agent-workspace.zip"'});
      if(url.pathname==='/api/reminders')return send(res,200,{reminders});
      if((url.pathname==='/api/chat'||url.pathname==='/api/chat/stream')&&req.method==='POST'){
        if(!rateOk(ip,'chat',60,60*1000))return send(res,429,{error:'rate limited'});
        const b=await readBody(req);
        const history=(Array.isArray(b.messages)?b.messages.slice(-40):[])
          .filter(m=>['user','assistant'].includes(m.role))
          .map(m=>({role:m.role,content:Array.isArray(m.content)?m.content:esc(m.content)}));
        const skillPrompts=state.plugins.filter(x=>x.type==='prompt'&&x.enabled)
          .map(x=>'[Skill: '+x.name+'] '+x.prompt).join('\n');
        const msgs=[{role:'system',content:esc((b.system||DEFAULT_SYSTEM)+
          (skillPrompts?'\n'+skillPrompts:''),6000)},...history];
        const opts={sid:sess.sid,maxSteps:b.maxSteps,temperature:b.temperature,stream:url.pathname.endsWith('/stream')};
        if(!opts.stream){const events=[];
          const out=await agentLoop(msgs,b.provider,b.model,e=>events.push(e),opts);
          return send(res,200,{...out,events});}
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store',
          'X-Accel-Buffering':'no'});
        const emit=e=>res.write('data: '+JSON.stringify(e)+'\n\n');
        try{const out=await agentLoop(msgs,b.provider,b.model,emit,opts);
          emit({type:'done',...out});}
        catch(e){emit({type:'error',error:String(e.message).slice(0,500)});}
        return res.end();}
      if(url.pathname==='/api/approve'&&req.method==='POST'){
        const b=await readBody(req);const pend=verify(b.token||'');
        if(!pend||(!needsApprovalTool(pend.tool,pend.args)&&!CODE_TOOLS.has(pend.tool)))
          return send(res,400,{error:'invalid or expired approval'});
        const events=[];let result;
        if(b.approved){if(CODE_TOOLS.has(pend.tool))codeApprovedSessions.add(sess.sid);
          result=await runTool(pend.tool,pend.args);
          events.push({type:'tool',tool:pend.tool,args:pend.args,result});}
        else{result={declined:true};events.push({type:'declined',tool:pend.tool});}
        const msgs=[...pend.messages,{role:'tool',tool_call_id:pend.callId,
          content:esc(JSON.stringify(result))}];
        const out=await agentLoop(msgs,pend.prefProvider,pend.prefModel,e=>events.push(e),
          {sid:sess.sid});
        return send(res,200,{...out,events});}
      return send(res,404,{error:'not found'});}
    return send(res,404,{error:'not found'});
  }catch(e){return send(res,500,{error:String(e.message||e).slice(0,500)});}});
if(require.main===module)dbLoad().finally(()=>server.listen(PORT,()=>console.log('W Agent v3 on '+PORT+
  ' providers:'+(configured().map(p=>p.id).join(',')||'none')+' db:'+DB.kind)));
/* ===== v3 scheduler tick (cron-like; only while awake) ===== */
async function schedulerTick(now=Date.now()){const fired=[];
  for(const j of state.schedules){if(j.next<=now){j.next=now+j.everyMinutes*60000;
    if(j.kind==='prompt'){try{const out=await agentLoop(
        [{role:'system',content:DEFAULT_SYSTEM},{role:'user',content:j.text}],
        null,null,()=>{},{sid:'scheduler',maxSteps:8});
      state.feed.unshift({id:uid(),title:'Scheduled: '+j.text.slice(0,60),body:out.reply,at:now});}
      catch(e){state.feed.unshift({id:uid(),title:'Scheduled failed',body:String(e.message),at:now});}}
    else reminders.push({text:j.text,at:now});
    fired.push(j.id);}}
  if(fired.length)saveState();return fired;}
if(require.main===module)setInterval(()=>schedulerTick().catch(()=>{}),30000);
module.exports={server,runTool,browserOpen,browserSearch,PROVIDERS,
  vaultEncrypt,vaultDecrypt,connectorStatus,mcpCall,schedulerTick,needsApprovalTool,
  pluginInstall,pluginValidate,runJsPlugin,PLUGIN_GALLERY,dbStatus:()=>dbStatus,DB};
