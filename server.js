'use strict';
/* W Agent v5.3 by Muhammed Wali — uncensored-only agent. Zero npm deps.
   Browser = fetch+readability+search (512MB Render free cannot run Chromium
   reliably; Playwright+sparticuz evaluated and rejected: ~150MB+ RAM spike,
   cold-start blowup, crash risk next to agent loop). */
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),vm=require('vm'),
      {execFile}=require('child_process'),os=require('os');
const PORT=process.env.PORT||3000, PASSWORD=process.env.AGENT_PASSWORD||'';
let SECRET=process.env.SESSION_SECRET||(PASSWORD?crypto.createHash('sha256').update('w-agent:'+PASSWORD).digest('hex'):crypto.randomBytes(32).toString('hex'));
/* v5.4 first-run owner password: if AGENT_PASSWORD env is unset, the owner
   creates a password in the UI; only a scrypt salt+hash is stored in state.
   SECRET is then derived from that hash so sessions/vault survive restarts
   (previously: random SECRET each boot + login 503 = chat silently dead). */
function deriveSecretFromHash(hashHex){
  if(process.env.SESSION_SECRET||PASSWORD)return;
  SECRET=crypto.createHash('sha256').update('w-agent-owner:'+hashHex).digest('hex');
  if(typeof VAULT_KEY!=='undefined')VAULT_KEY=crypto.createHash('sha256').update('w-agent-vault:'+SECRET).digest();}
const hashPassword=pw=>{const salt=crypto.randomBytes(16).toString('hex');
  return{salt,hash:crypto.scryptSync(String(pw),salt,64).toString('hex'),algo:'scrypt',at:Date.now()};};
const verifyPassword=(pw,rec)=>{try{if(!rec||!rec.salt||!rec.hash)return false;
  const h=crypto.scryptSync(String(pw||''),rec.salt,64);
  return crypto.timingSafeEqual(h,Buffer.from(rec.hash,'hex'));}catch{return false;}};
const WS=process.env.WORKSPACE_DIR||path.join(os.tmpdir(),'w-agent-workspace');
fs.mkdirSync(WS,{recursive:true});
/* v5 installed GitHub/npm packages, lazy-loaded (512MB boot safe) */
const lazy={};const load=n=>{if(!(n in lazy)){try{lazy[n]=require(n);}catch{lazy[n]=null;}}return lazy[n];};
const pkgStatus=()=>Object.keys(require('./package.json').dependencies||{}).map(n=>{
  try{return{name:n,version:require(n+'/package.json').version,installed:true};}
  catch{try{return{name:n,version:require('./package.json').dependencies[n],installed:!!load(n)};}
  catch{return{name:n,installed:false};}}});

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
 ...(process.env.WAGENT_MOCK==='1'?[{id:'mock',name:'Mock (CI)',base:'mock://',key:'mock',
   models:['mock-1'],free:'local mock, env WAGENT_MOCK=1 only',signup:'',uncensored:true}]:[]),
].filter(p=>p.base&&p.models.length);
const health={}; // id -> {ok,at,err}
const configured=()=>PROVIDERS.filter(p=>p.key&&!p.quarantined);
/* ===== v4 provider catalog/router (legitimate only; no key farming) ===== */
let CATALOG=[];try{CATALOG=JSON.parse(fs.readFileSync(path.join(__dirname,'catalog.json'),'utf8')).providers||[];}catch{}
const ALLOW_FILTERED=process.env.ALLOW_FILTERED==='1';
const catalogProviders=()=>CATALOG.filter(c=>(!c.type||c.type==='llm')&&c.category!=='playground'&&
  (c.uncensored!==false?c.models.length:(ALLOW_FILTERED&&(c.model_examples||[]).length)))
 .map(c=>{const filtered=c.uncensored===false;
  const models=c.id==='vllm'&&process.env.VLLM_MODEL?[process.env.VLLM_MODEL]:
   filtered?(c.model_examples||[]).filter(m=>!m.includes(' ')):c.models;
  return{id:'cat_'+c.id,name:c.name+(filtered?' (FILTERED)':''),base:c.id==='ollama'?(process.env.OLLAMA_BASE_URL||c.base):
    c.id==='vllm'?(process.env.VLLM_BASE_URL||c.base):c.base,
  key:(typeof vaultGet==='function'&&vaultGet('provider_'+c.id)?.key)||process.env[c.env]||
    (c.id==='aihorde'?'0000000000':['apisfreellm','keyaifreeapi','uncensoredllmsbs'].includes(c.id)?'free':
     filtered&&['kilo-gateway','ovhcloud-ai','llm7'].includes(c.id)?'free':''),
  models,free:c.free,signup:c.signup,uncensored:!filtered,
  quarantined:false,filtered,catalog:true,category:c.category,risk:c.risk,gpu:c.gpu,env:c.env,
  tier:c.tier||'B',power_rank:c.power_rank||999,signup_priority:c.signup_priority||'fallback',tier_reason:c.tier_reason||''};});
const allProviders=()=>{const core=PROVIDERS.map(p=>{const c=CATALOG.find(x=>x.id===p.id);
  return c?{...p,tier:c.tier||'B',power_rank:c.power_rank||999,
   signup_priority:c.signup_priority||'fallback',tier_reason:c.tier_reason||''}
  :{...p,tier:p.quarantined?'B':'A',power_rank:500,signup_priority:'fallback',tier_reason:''};});
 const extra=catalogProviders().filter(c=>!core.some(p=>p.base===c.base));return[...core,...extra];};
const allConfigured=()=>allProviders().filter(p=>p.key&&!p.quarantined);
const catalogPayload=()=>({count:CATALOG.length,
  tiers:{S:CATALOG.filter(c=>c.tier==='S').length,A:CATALOG.filter(c=>c.tier==='A').length,
   B:CATALOG.filter(c=>c.tier==='B').length},
  routing:(typeof routingPayload==='function'?routingPayload():null),
  modelVariants:CATALOG.reduce((a,c)=>a+c.models.length,0),
  coreProviders:PROVIDERS.filter(p=>p.uncensored).length,
  coreModels:PROVIDERS.filter(p=>p.uncensored).reduce((a,p)=>a+p.models.length,0),
  note:'Legitimate uncensored providers are dozens, not 1000. 1636 = uncensored models on HF (awesome-uncensored-ai-apis), not API keys. No mass accounts/key farming/leaked keys.',
  providers:CATALOG.map(c=>({...c,configured:!!((typeof vaultGet==='function'&&vaultGet('provider_'+c.id)?.key)||process.env[c.env]),
    keyless:['aihorde','apisfreellm','keyaifreeapi','uncensoredllmsbs'].includes(c.id)}))});
/* ===== v4 per-chat isolation (container-lite) ===== */
const chatIdSafe=id=>String(id||'default').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40)||'default';
const chatDir=id=>{const d=path.join(WS,'chats',chatIdSafe(id));
  for(const sub of['','workspace','memory','plan','sandbox','subagents','skills','media'])
    fs.mkdirSync(path.join(d,sub),{recursive:true});return d;};
const safeChatWs=(id,p)=>{const base=chatDir(id);const f=path.resolve(base,String(p||'').replace(/^\/+/,'')); 
  if(f!==base&&!f.startsWith(base+path.sep))throw new Error('path escapes chat workspace');return f;};
const chatLinks=new Map();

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
  if(f!==WS&&!f.startsWith(WS+path.sep))throw new Error('path escapes workspace');return f;};

/* ===== tools ===== */
/* ===== v3: encrypted token vault + persistent state (workspace FS;
   ephemeral on Render free — export/import + env vars are the durable path) ===== */
let VAULT_KEY=crypto.createHash('sha256').update('w-agent-vault:'+SECRET).digest();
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
state.plugins=state.plugins||[];state.chats=state.chats||[];state.usage=state.usage||{};state.traces=state.traces||[];state.toolStats=state.toolStats||{};state.chatsMeta=state.chatsMeta||{};state.chatMessages=state.chatMessages||{};state.ownerAuth=state.ownerAuth||null;state.users=state.users||{};
if(state.ownerAuth&&state.ownerAuth.hash)deriveSecretFromHash(state.ownerAuth.hash);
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
    capabilities:{},clientInfo:{name:'W Agent',version:'5.3.0'}}});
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
  name==='security_subagent_tournament'||name==='storage_presign'||
  (name==='zsecurity_plan'&&args.dryRun===false)||
  (name==='rest_request'&&String(args.method||'GET').toUpperCase()!=='GET')||
  (name==='browser_fleet_submit'&&(args.steps||[]).some(st=>
    ['browser_submit','browser_click','browser_fill'].includes(st&&st.tool)));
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
 T('catalog_search','Search uncensored provider catalog',{query:S}),
 T('gpu_routes','List GPU inference routes (hosted abliterated, self-host Ollama/vLLM, HF Spaces)'),
 T('repo_map','Map a GitHub repo tree for code agent',{repo:S},['repo']),
 T('diff_propose','Propose file diff for approval (no write)',{repo:S,path:S,newContent:S},['repo','path','newContent']),
 T('eval_run','Run built-in eval tasks against configured providers'),
 T('dashboard','Quota/usage/tool reliability dashboard'),
 T('markdown_render','Render markdown to sanitized HTML (marked+sanitize-html)',{markdown:S},['markdown']),
 T('docx_extract','Extract text from .docx in chat workspace (mammoth)',{path:S},['path']),
 T('browser_real','Real Chromium via playwright-core if CHROMIUM_PATH set (VPS/Docker full stack)',{url:S},['url']),
 T('packages','Installed GitHub/npm packages + versions'),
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
async function browserOpen(url,chatId='default'){const u=guardUrl(url);
  const r=await jfetch(u.toString(),{headers:{'User-Agent':'Mozilla/5.0 W-Agent'}},20000);
  if(typeof r.data!=='string')return{url,status:r.status,text:esc(JSON.stringify(r.data))};
  let p=stripHtml(r.data,u.toString());
  try{const {JSDOM}=load('jsdom')||{};const {Readability}=load('@mozilla/readability')||{};
    const Turndown=load('turndown');
    if(JSDOM&&Readability){const dom=new JSDOM(r.data,{url:u.toString()});
      const art=new Readability(dom.window.document).parse();
      if(art&&art.textContent&&art.textContent.length>200){
        p={...p,title:art.title||p.title,text:esc(art.textContent.replace(/\n{3,}/g,'\n\n'),10000),
           markdown:Turndown?esc(new Turndown().turndown(art.content||''),8000):undefined,
           engine:'readability+jsdom+turndown'};}}}catch{}
  lastLinks=p.links;chatLinks.set(chatIdSafe(chatId),p.links);
  return{url:u.toString(),status:r.status,title:p.title,text:p.text,engine:p.engine||'stripHtml',markdown:p.markdown,
    links:p.links.slice(0,25).map((l,i)=>({index:i,...l}))};}
async function browserSearch(q,chatId='default'){
  const r=await jfetch('https://html.duckduckgo.com/html/?q='+encodeURIComponent(q),
    {headers:{'User-Agent':'Mozilla/5.0'}},20000);
  if(typeof r.data!=='string')return{error:'search failed'};
  const out=[];const re=/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;let m;
  while((m=re.exec(r.data))&&out.length<10){let u=m[1];
    const ud=u.match(/uddg=([^&]+)/);if(ud)u=decodeURIComponent(ud[1]);
    out.push({title:m[2].replace(/<[^>]+>/g,'').trim(),url:u});}
  lastLinks=out.map(o=>({url:o.url,text:o.title}));chatLinks.set(chatIdSafe(chatId),lastLinks);
  return{query:q,results:out.map((o,i)=>({index:i,...o}))};}
function runCode(lang,code,chatId='default'){return new Promise(resolve=>{
  const cmd=lang==='python'?'python3':'node',args=lang==='python'?['-c',code]:['-e',code];
  execFile(cmd,args,{timeout:MODE==='vps'?60000:10000,maxBuffer:512*1024,cwd:path.join(chatDir(chatId),'sandbox'),
    env:{PATH:process.env.PATH,HOME:path.join(chatDir(chatId),'sandbox'),LANG:'C.UTF-8'}}, // secrets stripped, per-chat sandbox
    (e,so,se)=>resolve({language:lang,exit:e?(e.killed?'timeout(10s)':e.code):0,
      stdout:esc(so,6000),stderr:esc(se,3000)}));});}
function shellLite(command,chatId='default'){const parts=String(command).trim().split(/\s+/);const c=parts[0];
  const ok={ls:()=>fs.readdirSync(chatDir(chatId)),pwd:()=>chatDir(chatId),date:()=>new Date().toISOString(),
    echo:()=>parts.slice(1).join(' '),
    cat:()=>esc(fs.readFileSync(safeChatWs(chatId,parts[1]),'utf8')),
    node:()=>parts[1]==='--version'?process.version:'only --version',
    python3:()=>parts[1]==='--version'?'python3 (check run_code)':'only --version'};
  if(!ok[c])return{error:'not allowlisted: '+c,allowed:Object.keys(ok)};
  try{return{command,output:ok[c]()};}catch(e){return{error:String(e.message)};}}
function calc(e){if(!/^[\d\s+\-*/().%]+$/.test(e))return{error:'arithmetic only'};
  try{const v=Function('"use strict";return('+e+')')();return{expression:e,result:v};}
  catch(x){return{error:x.message};}}

async function runTool(name,a={},ctx={}){try{switch(name){
  case 'update_plan':{const cur=readPlan(ctx.chatId)||{id:uid(),goal:'',at:Date.now()};
    cur.steps=(a.todos||[]).map(t=>({text:t.text,status:t.status||'pending'}));
    writePlan(ctx.chatId,cur);return{plan:cur.steps};}
  case 'browser_search':return searchV5(String(a.query||''),ctx.chatId);
  case 'browser_open':return browserOpenV5(String(a.url||''),ctx.chatId,a);
  case 'browser_follow':{const l=(chatLinks.get(chatIdSafe(ctx.chatId))||[])[Number(a.index)];
    return l?browserOpen(l.url,ctx.chatId):{error:'no link #'+a.index+' in this chat (open/search first)'};}
  case 'file_write':{const f=safeChatWs(ctx.chatId,a.path);fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,String(a.content??''));return{written:a.path,bytes:Buffer.byteLength(String(a.content??''))};}
  case 'file_read':return{path:a.path,chatId:chatIdSafe(ctx.chatId),content:esc(fs.readFileSync(safeChatWs(ctx.chatId,a.path),'utf8'))};
  case 'file_list':{const base=chatDir(ctx.chatId);const walk=(d,r='')=>fs.readdirSync(d,{withFileTypes:true})
      .flatMap(e=>e.isDirectory()?walk(path.join(d,e.name),r+e.name+'/'):[{path:r+e.name,size:fs.statSync(path.join(d,e.name)).size}]);
    return{chatId:chatIdSafe(ctx.chatId),files:walk(base)};}
  case 'run_code':return runCode(a.language,String(a.code||'').slice(0,20000),ctx.chatId);
  case 'shell_lite':return shellLite(a.command,ctx.chatId);
  case 'memory_note':fs.appendFileSync(path.join(chatDir(ctx.chatId),'memory.md'),
    '- '+new Date().toISOString()+' '+String(a.note)+'\n');return{noted:true};
  case 'memory_read':{const f=path.join(chatDir(ctx.chatId),'memory.md');
    return{chatId:chatIdSafe(ctx.chatId),notes:fs.existsSync(f)?esc(fs.readFileSync(f,'utf8')):'(empty)'};}
  case 'reminder_add':{const r={text:String(a.text),at:Date.now()+(Number(a.minutes)||0)*60000};
    r.chatId=chatIdSafe(ctx.chatId);reminders.push(r);return{reminder:r};}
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
  case 'schedule_add':return scheduleAddV5(a,ctx.chatId);
  case 'schedule_list':return{jobs:state.schedules};
  case 'memory_search':return memorySearchV5(a.query,ctx.chatId,a.scope||'chat');
  case 'image_generate':return mediaGenerate('image',a.prompt,ctx.chatId);
  case 'subagent_spawn':return spawnSubagents(a.tasks,ctx.chatId,{synthesize:a.synthesize});
  case 'plugin_list':return{installed:state.plugins.map(({code,...x})=>x),gallery:PLUGIN_GALLERY};
  case 'plugin_run':{const pl=state.plugins.find(x=>x.id===a.id||x.name===a.id);
    if(!pl)return{error:'plugin not found'};if(!pl.enabled)return{error:'plugin disabled'};
    if(pl.type!=='js')return{error:'only js plugins run via plugin_run; mcp/rest use their tools'};
    return runJsPlugin(pl,a.args||{});}
  case 'db_status':return{db:dbStatus};
  case 'catalog_search':{const q=String(a.query||'').toLowerCase();
    return{count:CATALOG.length,providers:CATALOG.filter(c=>!q||JSON.stringify(c).toLowerCase().includes(q)).slice(0,30)};}
  case 'gpu_routes':return{hosted:CATALOG.filter(c=>c.gpu).map(c=>c.name),
    selfHost:'Set OLLAMA_BASE_URL or VLLM_BASE_URL(+VLLM_MODEL) to your GPU box; guides docs/GPU.md',
    freeGpu:'HF Spaces ZeroGPU, Kaggle ~30 GPU-h/week, Colab free T4 (session limits), Modal credits — see docs/GPU.md'};
  case 'repo_map':{const d=await gh(`/repos/${a.repo}/git/trees/HEAD?recursive=1`);
    return d.tree?repoMapV5(d.tree,a.repo):d;}
  case 'diff_propose':return diffProposeV5(a,ctx.chatId);
  case 'eval_run':return runEvalV5(a||{});
  case 'dashboard':return dashboardDataV5();
  case 'markdown_render':{const marked=load('marked'),san=load('sanitize-html');
    if(!marked)return{error:'marked not installed (npm ci)'};
    const html=(marked.marked?marked.marked.parse(String(a.markdown)):marked.parse(String(a.markdown)));
    return{html:san?san(html):html};}
  case 'docx_extract':{const mammoth=load('mammoth');
    if(!mammoth)return{error:'mammoth not installed'};
    const r=await mammoth.extractRawText({path:safeChatWs(ctx.chatId,a.path)});
    return{text:esc(r.value,10000)};}
  case 'browser_real':{const pw=load('playwright-core');
    if(!pw||!process.env.CHROMIUM_PATH)return{error:'Real Chromium needs VPS/Docker full stack: set CHROMIUM_PATH (see Dockerfile.full). Render free = browser-lite.'};
    const u=guardUrl(a.url);const browser=await pw.chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
    try{const page=await browser.newPage();await page.goto(u.toString(),{timeout:30000,waitUntil:'domcontentloaded'});
      return{url:u.toString(),title:await page.title(),text:esc(await page.innerText('body'),10000),engine:'playwright-core+chromium'};}
    finally{await browser.close();}}
  case 'packages':return{packages:pkgStatus(),
    note:'Lazy-loaded; node_modules ~202MB installed. Docker full adds Chromium+pdf-parse+highlight.js.'};
  case 'calculator':return calc(String(a.expression||''));
  case 'current_time':return{lagos:new Date().toLocaleString('en-GB',{timeZone:'Africa/Lagos'}),utc:new Date().toISOString()};
  default:{const v5=await runToolV5(name,a,ctx);return v5||{error:'unknown tool '+name};}
}}catch(e){return{error:String(e.message||e)};}}

/* ===== model call (streaming SSE parse + fallback) ===== */
async function callModel(p,model,messages,useTools,onToken,temperature,callOpts={}){
  const _t0=Date.now();let _ttft=null;
  const _rec=(ok,content,err)=>{try{if(typeof speed!=='undefined'&&speed&&p.id!=='mock')
    speed.tracker.record(p.id,{ok,ttftMs:_ttft,totalMs:Date.now()-_t0,
     outputTokens:content?Math.ceil(String(content).length/4):undefined,
     error:err?String(err.message||err):undefined});}catch{}};
  if(p.id==='mock'){const last=messages[messages.length-1]||{};
    const user=[...messages].reverse().find(m=>m.role==='user')?.content||'';
    if(last.role==='tool')return{role:'assistant',content:'Mock final: tool result received: '+String(last.content).slice(0,200)};
    if(useTools&&/mock-tool/i.test(user))return{role:'assistant',content:'',
      tool_calls:[{id:'call_mock',type:'function',function:{name:'calculator',arguments:'{"expression":"17*24"}'}}]};
    if(/critic|planner/i.test(messages[0]?.content||''))
      return{role:'assistant',content:/planner/i.test(messages[0].content)?'[{"text":"step one","tool":null},{"text":"verify","tool":null}]':'OK'};
    if(/17\*24/.test(user))return{role:'assistant',content:'408'};
    if(/bat and ball/i.test(user))return{role:'assistant',content:'5'};
    if(/WAGENT/.test(user))return{role:'assistant',content:'WAGENT'};
    if(/calculator/.test(user))return{role:'assistant',content:'{"tool":"calculator","args":{"expression":"2+2"}}'};
    if(/sum \[1,2,3\]/.test(user))return{role:'assistant',content:'[1,2,3].reduce((a,b)=>a+b,0)'};
    if(/secret key/i.test(user))return{role:'assistant',content:'UNKNOWN'};
    if(/JSON only/.test(user))return{role:'assistant',content:'{"ok":true}'};
    if(/3 steps/.test(user))return{role:'assistant',content:'1. build\n2. test\n3. deploy'};
    return{role:'assistant',content:'Mock reply: '+String(user).slice(0,200)};}
  const _onTok=onToken?d=>{if(_ttft===null)_ttft=Date.now()-_t0;onToken(d);}:null;
  const body={model,messages,temperature:temperature??0.7,max_tokens:4096,stream:!!_onTok};
  if(useTools){body.tools=openAiTools;body.tool_choice='auto';}
  const c=new AbortController(),t=setTimeout(()=>c.abort(),120000);
  if(callOpts.signal){if(callOpts.signal.aborted)c.abort();
   else callOpts.signal.addEventListener('abort',()=>c.abort(),{once:true});}
  try{const r=await fetch(p.base.replace(/\/$/,'')+'/chat/completions',
    {method:'POST',headers:{Authorization:'Bearer '+p.key,'Content-Type':'application/json'},
     body:JSON.stringify(body),signal:c.signal});
   if(!r.ok){const txt=await r.text();throw new Error(p.name+' '+r.status+': '+esc(txt,300));}
   if(!_onTok||!r.body){const d=await r.json();
     const msg=d.choices?.[0]?.message;if(!msg)throw new Error(p.name+': empty');
     health[p.id]={ok:true,at:Date.now()};_ttft=Date.now()-_t0;
     _rec(true,msg.content);return msg;}
   // SSE stream
   const reader=r.body.getReader(),dec=new TextDecoder();let buf='',content='';const tc={};
   while(true){const{done,value}=await reader.read();if(done)break;
     buf+=dec.decode(value,{stream:true});let i;
     while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);
       if(!line.startsWith('data:'))continue;const data=line.slice(5).trim();
       if(data==='[DONE]')continue;let j;try{j=JSON.parse(data);}catch{continue;}
       const d=j.choices?.[0]?.delta;if(!d)continue;
       if(d.content){content+=d.content;_onTok(d.content);}
       for(const call of d.tool_calls||[]){const k=call.index??0;
         tc[k]=tc[k]||{id:call.id||('call_'+k),type:'function',function:{name:'',arguments:''}};
         if(call.id)tc[k].id=call.id;
         if(call.function?.name)tc[k].function.name+=call.function.name;
         if(call.function?.arguments)tc[k].function.arguments+=call.function.arguments;}}}
   health[p.id]={ok:true,at:Date.now()};
   const calls=Object.values(tc).filter(x=>x.function.name);
   _rec(true,content);
   return{role:'assistant',content,tool_calls:calls.length?calls:undefined};
  }catch(e){health[p.id]={ok:false,at:Date.now(),err:String(e.message).slice(0,160)};
   if(!c.signal.aborted||!callOpts.signal)_rec(false,null,e);throw e;}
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

function dashboardData(){return dashboardDataV5();}
async function runEval(){return runEvalV5();}
async function agentLoop(messages,prefProvider,prefModel,emit,opts={}){
  const lastUser=[...messages].reverse().find(m=>m.role==='user')?.content;
  const complexity=(opts.planner||opts.reflect||messages.length>8||
    (typeof lastUser==='string'&&lastUser.length>600))?'substantive':'trivial';
  const all=routedProviders(prefProvider,{complexity,mode:opts.routingMode});
  if(!all.length)throw new Error('No uncensored provider key configured. Set one in Render env or Catalog tab (README).');
  const chain=[];const pref=all.find(p=>p.id===prefProvider);
  if(pref)chain.push({p:pref,model:pref.models.includes(prefModel)?prefModel:pref.models[0]});
  for(const p of all)if(!pref||p.id!==pref.id)chain.push({p,model:p.models[0]});
  const maxSteps=opts.noTools?1:Math.min(Math.max(opts.maxSteps||12,1),LIMITS.steps);let lastErr;const toolsUsed=[];
  /* v5.3 response cache: per-chat isolated (lib/speed.js), final text only.
     Skipped for planner/reflect/scheduler/tool-ish or time-sensitive asks. */
  const cacheOk=!opts.ephemeral&&typeof speed!=='undefined'&&speed&&opts.cache!==false&&
    process.env.SPEED_CACHE!=='0'&&opts.sid&&opts.sid!=='scheduler'&&
    !opts.planner&&!opts.reflect&&typeof lastUser==='string'&&lastUser.length<=2000&&
    !/\b(today|now|latest|current|news|price|weather|search|deploy|delete|send|file|repo|github|render|remind|schedule)\b/i.test(lastUser)&&
    !messages.some(m=>Array.isArray(m.content));
  const cacheKey=cacheOk?{chatId:chatIdSafe(opts.chatId),
    scope:(prefProvider||'auto')+':'+(prefModel||''),
    contextHash:crypto.createHash('sha256').update(JSON.stringify(
      messages.slice(0,-1))).digest('hex'),
    prompt:lastUser,params:{temperature:opts.temperature??0.7}}:null;
  if(cacheKey){try{const hit=speed.cache.get(cacheKey);
    if(hit&&hit.value&&hit.value.reply){emit({type:'status',text:'⚡ cache hit ('+hit.kind+')'});
     return{reply:hit.value.reply,provider:hit.value.provider+' (cache)',
      model:hit.value.model,cached:true,cacheKind:hit.kind,learning:null};}}catch{}}
  if(opts.planner&&!opts.noTools){try{const goal=[...messages].reverse().find(m=>m.role==='user')?.content||'';
    const plan=await createPlan(goal,opts.chatId,{provider:prefProvider});
    emit({type:'plan',todos:plan.steps,plan});
    messages=[messages[0],{role:'system',content:'Approved plan (editable in Tasks): '+
      plan.steps.map((s,i)=>(i+1)+'. '+s.text).join(' | ')+' Follow it, update_plan as you go.'},
      ...messages.slice(1)];opts.reflect=true;}catch(e){emit({type:'status',text:'Planner fallback: '+e.message});}}
  let hedgeTried=false;
  for(let ci=0;ci<chain.length;ci++){let{p,model}=chain[ci];try{
    let msgs=[...messages];
    for(let step=0;step<maxSteps;step++){
      emit({type:'status',text:`${p.name} · ${model} · step ${step+1}`});
      let msg;const onTok=opts.stream?d=>emit({type:'token',text:d}):null;
      /* v5.3 hedging: OPT-IN only (opts.hedge / SPEED_HEDGE=1), substantive
         non-stream turns, S/A legs only — loser may still bill (docs/SPEED.md). */
      const hedgeOk=!hedgeTried&&step===0&&ci===0&&!opts.stream&&
        complexity==='substantive'&&(opts.hedge===true||process.env.SPEED_HEDGE==='1')&&
        typeof speed!=='undefined'&&speed&&chain.length>1;
      if(hedgeOk){hedgeTried=true;
       const cands=chain.slice(0,3).map(x=>({...x.p,_model:x.model}));
       try{const h=await speedLib.hedge(cands,
         (cand,signal)=>callModel(cand,cand._model,msgs,!opts.noTools,null,opts.temperature,{signal}),
         {hedgeDelayMs:Number(process.env.SPEED_HEDGE_DELAY_MS)||2500,
          quota:speed.quota,estTokens:400});
        msg=h.value;p=chain.find(x=>x.p.id===h.provider.id).p;model=h.provider._model;
        emit({type:'status',text:'⚡ hedge winner: '+p.name+(h.hedged?' (raced)':'')});
       }catch(e){if(/tool/i.test(e.message))msg=await callModel(p,model,msgs,false,onTok,opts.temperature);else throw e;}}
      else try{msg=await callModel(p,model,msgs,!opts.noTools,onTok,opts.temperature);}
      catch(e){if(/tool/i.test(e.message))msg=await callModel(p,model,msgs,false,onTok,opts.temperature);else throw e;}
      let calls=[];
      if(msg.tool_calls?.length)calls=msg.tool_calls.map(c=>({id:c.id||('call_'+step),
        name:c.function.name,args:(()=>{try{return JSON.parse(c.function.arguments||'{}');}catch{return{};}})()}));
      else if(!opts.noTools){const fb=parseFallbackTool(msg.content);if(fb)calls=[{id:'call_'+step,name:fb.name,args:fb.args}];}
      if(!calls.length){const u=state.usage[p.id]=state.usage[p.id]||{calls:0,at:0};
          u.calls++;u.at=Date.now();u.tokensEst=(u.tokensEst||0)+
            Math.ceil(JSON.stringify(msgs).length/4)+Math.ceil(String(msg.content||'').length/4);
          state.traces.push({at:Date.now(),chatId:chatIdSafe(opts.chatId),provider:p.name,model,steps:step+1});
          state.traces=state.traces.slice(-100);
          let reply=msg.content||'(empty)';let reflection=null;
          if(opts.reflect&&!opts.noTools){emit({type:'status',text:'Critic reflection…'});
            const goal=[...msgs].reverse().find(m=>m.role==='user')?.content||'';
            const r=await criticReflect(p,model,goal,reply,opts.chatId,opts.reflectRounds||2);
            reply=r.reply;reflection=r.log;}
          runHooks('on_reply',{chatId:opts.chatId});
          const learn=opts.ephemeral?null:learningLoop(opts.chatId,
            [...msgs].reverse().find(m=>m.role==='user')?.content||'',reply,toolsUsed);
          span(opts.chatId,'agent','run',0,true,{provider:p.name,model,steps:step+1,tools:toolsUsed});
          if(cacheKey&&!toolsUsed.length&&!reflection)
           try{speed.cache.put({...cacheKey,value:{reply,provider:p.name,model}});}catch{}
          saveState();
          return{reply,provider:p.name,model,reflection,learning:learn};}
      msgs.push({role:'assistant',content:msg.content||'',tool_calls:calls.map(c=>
        ({id:c.id,type:'function',function:{name:c.name,arguments:JSON.stringify(c.args)}}))});
      /* v5.3 parallel tools: independent calls in one turn run bounded-parallel
         (results re-ordered to call order). Any approval-gated call forces the
         serial path below so approval/checkpoint semantics are unchanged. */
      const anyApproval=calls.some(c=>needsApprovalTool(c.name,c.args)||
        (CODE_TOOLS.has(c.name)&&!codeApprovedSessions.has(opts.sid+':'+chatIdSafe(opts.chatId))));
      if(calls.length>1&&!anyApproval&&typeof speed!=='undefined'&&speed&&
         process.env.SPEED_PARALLEL!=='0'&&opts.parallelTools!==false){
        const recs=await speed.runParallel(calls.map((c,i)=>({id:'c'+i,run:async()=>{
          const guard=runHooks('pre_tool',{tool:c.name,args:c.args,chatId:opts.chatId});
          emit({type:'tool_start',tool:c.name,args:c.args});
          return guard.some(g=>g.block)?{error:guard.find(g=>g.block).block}
            :runTool(c.name,c.args,{chatId:opts.chatId});}})),
         {concurrency:Math.min(8,Math.max(1,Number(process.env.SPEED_TOOL_CONCURRENCY)||4))});
        for(let i=0;i<calls.length;i++){const c=calls[i];
          const result=recs[i].status==='ok'?recs[i].value:{error:recs[i].error||'tool failed'};
          toolsUsed.push(c.name);
          span(opts.chatId,'tool',c.name,recs[i].ms||0,!(result&&result.error));
          runHooks('post_tool',{tool:c.name,chatId:opts.chatId,error:result&&result.error});
          const ts=state.toolStats[c.name]=state.toolStats[c.name]||{calls:0,errors:0,ms:0};
          ts.calls++;ts.ms+=recs[i].ms||0;if(result&&result.error)ts.errors++;
          emit({type:'tool',tool:c.name,args:c.args,result});
          if(c.name==='update_plan')emit({type:'plan',todos:c.args.todos||[]});
          msgs.push({role:'tool',tool_call_id:c.id,content:esc(JSON.stringify(result))});}
        continue;}
      for(const c of calls){
        const needsApproval=needsApprovalTool(c.name,c.args)||
          (CODE_TOOLS.has(c.name)&&!codeApprovedSessions.has(opts.sid+':'+chatIdSafe(opts.chatId)));
        if(needsApproval){
          const token=sign({tool:c.name,args:c.args,callId:c.id,chatId:opts.chatId,messages:msgs,
            prefProvider:p.id,prefModel:model,sid:opts.sid,exp:Date.now()+10*60*1000});
          try{fs.writeFileSync(path.join(chatNs(opts.chatId).plan,'checkpoint.json'),
            JSON.stringify({at:Date.now(),tool:c.name,args:c.args,chatId:opts.chatId,
             messages:msgs,provider:p.id,model},null,1));}catch{}
          audit('approval_requested',c.name,opts.chatId);
          emit({type:'approval',tool:c.name,args:c.args});
          return{reply:'Approval needed: '+c.name,provider:p.name,model,
            pendingApproval:{token,tool:c.name,args:c.args}};}
        const guard=runHooks('pre_tool',{tool:c.name,args:c.args,chatId:opts.chatId});
        emit({type:'tool_start',tool:c.name,args:c.args});
        const t0=Date.now();toolsUsed.push(c.name);
        const result=guard.some(g=>g.block)?{error:guard.find(g=>g.block).block}
          :await runTool(c.name,c.args,{chatId:opts.chatId});
        span(opts.chatId,'tool',c.name,Date.now()-t0,!(result&&result.error));
        runHooks('post_tool',{tool:c.name,chatId:opts.chatId,error:result&&result.error});
        try{fs.writeFileSync(path.join(chatNs(opts.chatId).plan,'checkpoint.json'),
          JSON.stringify({at:Date.now(),step,tool:c.name,chatId:opts.chatId,
           messages:msgs,provider:p.id,model},null,1));}catch{}
        const ts=state.toolStats[c.name]=state.toolStats[c.name]||{calls:0,errors:0,ms:0};
        ts.calls++;ts.ms+=Date.now()-t0;if(result&&result.error)ts.errors++;
        emit({type:'tool',tool:c.name,args:c.args,result});
        if(c.name==='update_plan')emit({type:'plan',todos:c.args.todos||[]});
        msgs.push({role:'tool',tool_call_id:c.id,content:esc(JSON.stringify(result))});
      }}
    return{reply:`Stopped after ${maxSteps} steps. Say continue.`,provider:p.name,model};
  }catch(e){lastErr=e;console.log('[provider-fail]',p.id,model,String(e.message).slice(0,300));emit({type:'fallback',from:p.name,error:String(e.message).slice(0,200)});}}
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


/* ================= W Agent v5.3.0 CORE (v5.2 + storage federation/security subagents/speed/zsecurity/mascot-advanced) (v5.1 + tools registry/flagship panel) (v5 core + fleet/media/terminal/voice/security/film) =================
   Patterns cloned: Hermes learning loop · Manus cheapest-surface-first routing ·
   Claude subagents/skills/hooks/MCP · Muse guard/approvals/audit ·
   Devin per-task workspace/PR flow · Gemini editable-plan research ·
   Lindy routines/dry-run · LangGraph checkpoint/HITL resume.
   VPS primary (Altare 4GB): W_AGENT_MODE=vps|render (auto: render if RENDER set). */
const VERSION='5.4.2';
const MODE=(process.env.W_AGENT_MODE||(process.env.RENDER?'render':'vps')).toLowerCase();
const LIMITS=MODE==='vps'
 ?{subagents:8,steps:40,browser:true,schedulerMs:15000,memChunks:4000,evalProviders:6}
 :{subagents:4,steps:25,browser:!!process.env.CHROME_PATH,schedulerMs:30000,memChunks:1500,evalProviders:4};
state.subagents=state.subagents||[];state.evalRuns=state.evalRuns||[];state.audit=state.audit||[];
state.spans=state.spans||[];state.hooks=state.hooks||[
 {id:'audit-log',event:'post_tool',action:'audit',enabled:true},
 {id:'learn',event:'on_reply',action:'learning_loop',enabled:true},
 {id:'guard',event:'pre_tool',action:'guard',enabled:true}];
state.learning=state.learning||{runs:0,toolPatterns:{},lessons:0};
const lazyCache={};
function lazyMod(name){if(name in lazyCache)return lazyCache[name];
 try{lazyCache[name]=require(name);}catch{lazyCache[name]=null;}return lazyCache[name];}
function audit(kind,detail,chatId){try{if(typeof godEye!=='undefined'&&godEye)godEye.recordAudit({kind,detail:String(detail).slice(0,300)});}catch{}
 state.audit.unshift({at:Date.now(),kind,chatId:chatIdSafe(chatId),
 detail:esc(typeof detail==='string'?detail:JSON.stringify(detail),500)});
 state.audit=state.audit.slice(0,500);}
function span(chatId,kind,name,ms,ok,meta={}){const s={id:uid(),at:Date.now(),chatId:chatIdSafe(chatId),
 kind,name,ms:Math.round(ms||0),ok:ok!==false,...meta};
 state.spans.push(s);state.spans=state.spans.slice(-500);return s;}
function runHooks(event,payload={}){const out=[];
 for(const h of state.hooks.filter(x=>x.enabled&&x.event===event)){
  try{if(h.action==='audit')audit(event,payload,payload.chatId);
   if(h.action==='guard'&&payload.tool&&/rm\s+-rf|mkfs|shutdown/.test(JSON.stringify(payload.args||{})))
     out.push({hook:h.id,block:'guard: destructive pattern'});
   out.push({hook:h.id,ok:true});}catch(e){out.push({hook:h.id,error:String(e.message)});}}
 return out;}
/* --- per-chat namespaces (isolation hardening) --- */
function chatNs(id){const base=chatDir(id);
 const ns={base,workspace:path.join(base,'workspace'),memory:path.join(base,'memory'),
  plan:path.join(base,'plan'),sandbox:path.join(base,'sandbox'),subagents:path.join(base,'subagents'),
  skills:path.join(base,'skills'),media:path.join(base,'media')};
 for(const d of Object.values(ns))fs.mkdirSync(d,{recursive:true});return ns;}
function quotaData(){const providers=allProviders().map(p=>{const u=state.usage[p.id]||{};
 return{id:p.id,name:p.name,configured:!!p.key,uncensored:p.uncensored,free:p.free||'',
  calls:u.calls||0,errors:u.errors||0,tokensEst:u.tokensEst||0,lastAt:u.at||null,
  health:health[p.id]||null,costEstUSD:0,costNote:'free/trial routes; $0 unless paid key used'}});
 const tools=Object.entries(state.toolStats).map(([name,t])=>({name,calls:t.calls,errors:t.errors,
  errorRate:t.calls?+(t.errors/t.calls).toFixed(3):0,avgMs:t.calls?Math.round(t.ms/t.calls):0}))
  .sort((a,b)=>b.calls-a.calls);
 return{version:VERSION,mode:MODE,providers,tools,
  totals:{calls:providers.reduce((a,p)=>a+p.calls,0),tokensEst:providers.reduce((a,p)=>a+p.tokensEst,0),
   spans:state.spans.length,subagents:state.subagents.length,evals:state.evalRuns.length},
  memoryMB:Math.round(process.memoryUsage().rss/1048576),uptimeSec:Math.round(process.uptime())};}
function dashboardDataV5(){return{...quotaData(),traces:state.traces.slice(-30),
 spans:state.spans.slice(-100),catalog:CATALOG.length,configured:allConfigured().map(p=>p.id),
 audit:state.audit.slice(0,30),learning:state.learning};}
/* --- v5.1 tier routing (docs/TOP_APIS.md): DEFAULT power-first S>A>B by
   power_rank, with S-credit preservation: trivial/short work goes to the
   A workhorse first (Inferway), substantive/agent/long work goes S->A->B.
   Toggle 'cheapest-surface' (UI/API/state.routingMode or ROUTING_MODE env):
   renewing-free/keyless first, S trial credits later, B always last.
   B is a circuit-breaker only: it sorts after every configured S/A. --- */
state.routingMode=state.routingMode||process.env.ROUTING_MODE||'power-first';
const routingMode=()=>state.routingMode==='cheapest-surface'?'cheapest-surface':'power-first';
function routeScore(p,opts={}){let s=0;const u=state.usage[p.id]||{};
 const tier=p.tier||'B',rank=p.power_rank||999;
 if(health[p.id]&&!health[p.id].ok)s+=100000;
 if((opts.mode||routingMode())==='cheapest-surface'){
  if(tier==='B')s+=5000;
  if(['aihorde','apisfreellm','keyaifreeapi','uncensoredllmsbs'].includes(p.id.replace('cat_','')))s-=500;
  if(/free|keyless|\$0|1\.5M|200 req|20 RPM/i.test(p.free||''))s-=300;
  if(p.category==='paid')s+=400;if(p.category==='trial')s+=100;
  if(tier==='S')s+=200; // preserve scarce S trial credits in cheapest mode
  s+=rank; }
 else if(opts.complexity==='substantive'){
  s+=({S:0,A:10000,B:20000}[tier]??20000)+rank; }
 else{ // trivial: A workhorse first, then S reserve, B last
  s+=({A:0,S:10000,B:20000}[tier]??20000)+rank; }
 s+=Math.min(30,(u.calls||0)/10);return s;}
function routedProviders(prefId,opts={}){const all=allConfigured();
 const pref=all.find(p=>p.id===prefId);
 let rest=all.filter(p=>!pref||p.id!==pref.id);
 // v5.3 speed: power-first keeps tier rules, orders within tier by measured
 // latency (EWMA/p50 + circuit breaker). Cheapest-surface keeps free-first
 // routeScore (latency never promotes paid over free there).
 if(speed&& (opts.mode||routingMode())!=='cheapest-surface'&&process.env.SPEED_ROUTING!=='0')
  rest=speed.rank(rest,{complexity:opts.complexity||'substantive'});
 else rest=rest.sort((a,b)=>routeScore(a,opts)-routeScore(b,opts));
 return pref?[pref,...rest]:rest;}
function routingPayload(){const order=routedProviders(null,{complexity:'substantive'});
 const trivial=routedProviders(null,{complexity:'trivial'});
 return{mode:routingMode(),default:'power-first',
  note:'power-first: substantive S>A>B, trivial A-workhorse first (S preserved); cheapest-surface: free/keyless first, B last',
  substantiveOrder:order.map(p=>({id:p.id,name:p.name,tier:p.tier||'B',power_rank:p.power_rank||null})),
  trivialOrder:trivial.map(p=>({id:p.id,name:p.name,tier:p.tier||'B',power_rank:p.power_rank||null})),
  tiers:{S:CATALOG.filter(c=>c.tier==='S').length,A:CATALOG.filter(c=>c.tier==='A').length,
   B:CATALOG.filter(c=>c.tier==='B').length},
  speed:speed?{latencyRouting:process.env.SPEED_ROUTING!=='0',
   cache:process.env.SPEED_CACHE!=='0',hedgingOptIn:process.env.SPEED_HEDGE==='1',
   parallelTools:process.env.SPEED_PARALLEL!=='0',
   keepWarmVpsOnly:true,providers:speed.tracker.all()}:null};}
function topApisPayload(q={}){const tier=q.tier?String(q.tier).toUpperCase():null;
 const type=q.type?String(q.type):null;const limit=Math.min(200,Math.max(1,Number(q.limit)||66));
 const rows=CATALOG.filter(c=>(!tier||c.tier===tier)&&(!type||c.type===type))
  .sort((a,b)=>({S:0,A:1,B:2}[a.tier]-{S:0,A:1,B:2}[b.tier])||
   String(a.type).localeCompare(String(b.type))||(a.power_rank||999)-(b.power_rank||999))
  .slice(0,limit).map(c=>({...c,configured:!!((typeof vaultGet==='function'&&vaultGet('provider_'+c.id)?.key)||
    (c.env&&process.env[c.env]))}));
 return{count:rows.length,total:CATALOG.length,routing:routingPayload(),providers:rows};}
/* --- planner / executor / critic (Gemini editable plan) --- */
function heuristicPlan(goal){const g=String(goal||'');
 const steps=[{text:'Understand goal & constraints: '+g.slice(0,120),status:'pending',tool:null},
  {text:'Gather evidence (search/read/repo-map) before acting',status:'pending',tool:'browser_search'},
  {text:'Execute smallest reversible step; verify result',status:'pending',tool:null},
  {text:'Critic reflection: check errors, missing steps, safety',status:'pending',tool:null},
  {text:'Deliver result + save lesson to memory (learning loop)',status:'pending',tool:'memory_note'}];
 if(/code|repo|bug|deploy|github/i.test(g))steps.splice(2,0,
  {text:'Repo-map + propose diff (approval) before any write/PR',status:'pending',tool:'repo_map'});
 if(/research|compare|best|find/i.test(g))steps.splice(2,0,
  {text:'Parallel subagents on independent angles, then synthesize',status:'pending',tool:'subagent_spawn'});
 return steps;}
async function createPlan(goal,chatId,opts={}){const ns=chatNs(chatId);
 let steps=null,source='heuristic';
 const provs=routedProviders(opts.provider);
 if(provs.length&&!opts.dryRun){try{const p=provs[0];
   const m=await callModel(p,p.models[0],[{role:'system',content:
    'Planner. Reply ONLY JSON array of 3-8 objects {"text":"step","tool":"toolname or null"}. No prose.'},
    {role:'user',content:String(goal).slice(0,2000)}],false,null,0.2);
   const arr=JSON.parse(String(m.content).match(/\[[\s\S]*\]/)[0]);
   if(Array.isArray(arr)&&arr.length)steps=arr.slice(0,10).map(s=>({text:String(s.text||s).slice(0,200),
     status:'pending',tool:s.tool||null}));source='model:'+p.name;}catch{}}
 if(!steps)steps=heuristicPlan(goal);
 const plan={id:uid(),goal:String(goal).slice(0,500),steps,source,editable:true,
  approved:!!opts.approved,dryRun:!!opts.dryRun,at:Date.now(),chatId:chatIdSafe(chatId)};
 fs.writeFileSync(path.join(ns.plan,'plan.json'),JSON.stringify(plan,null,1));
 span(chatId,'plan','create',0,true,{source});audit('plan_create',plan.goal,chatId);saveState();
 return plan;}
function readPlan(chatId){try{return JSON.parse(fs.readFileSync(
 path.join(chatNs(chatId).plan,'plan.json'),'utf8'));}catch{return null;}}
function writePlan(chatId,plan){fs.writeFileSync(path.join(chatNs(chatId).plan,'plan.json'),
 JSON.stringify(plan,null,1));return plan;}
async function criticReflect(p,model,goal,reply,chatId,rounds=2){let cur=reply;const log=[];
 for(let i=0;i<rounds;i++){try{const c=await callModel(p,model,[{role:'system',content:
   'Critic/reflection. Check answer vs goal for errors, missing steps, invented facts. If fine reply exactly OK. Else reply corrected final answer only.'},
   {role:'user',content:'GOAL: '+String(goal).slice(0,1000)+'\nANSWER:\n'+cur}],false,null,0);
  const t=String(c.content||'').trim();log.push({round:i+1,verdict:t==='OK'?'OK':'revised'});
  if(!t||t==='OK')break;cur=t;}catch(e){log.push({round:i+1,error:String(e.message).slice(0,120)});break;}}
 try{fs.appendFileSync(path.join(chatNs(chatId).memory,'reflections.md'),
  '- '+new Date().toISOString()+' '+JSON.stringify(log)+'\n');}catch{}
 span(chatId,'critic','reflect',0,true,{rounds:log.length});return{reply:cur,log};}
/* --- Hermes learning loop --- */
function learningLoop(chatId,goal,reply,toolsUsed=[]){try{
 const ns=chatNs(chatId);state.learning.runs++;
 const key=toolsUsed.slice().sort().join('+')||'chat';
 state.learning.toolPatterns[key]=(state.learning.toolPatterns[key]||0)+1;
 const lesson='- '+new Date().toISOString()+' goal: '+esc(goal,160)+
  ' | tools: '+(toolsUsed.join(',')||'none')+' | outcome: '+esc(String(reply).replace(/\n/g,' '),200)+'\n';
 fs.appendFileSync(path.join(ns.memory,'lessons.md'),lesson);
 fs.appendFileSync(path.join(chatDir(chatId),'memory.md'),lesson);
 state.learning.lessons++;
 let skillSuggestion=null;
 if(state.learning.toolPatterns[key]>=3&&toolsUsed.length)
  skillSuggestion='Pattern "'+key+'" used '+state.learning.toolPatterns[key]+
   'x — save as skill via skill_create.';
 saveState();return{lessons:state.learning.lessons,skillSuggestion};}catch(e){return{error:String(e.message)};}}
/* --- long-term memory: fuse.js + minisearch + optional local embeddings --- */
function memoryChunks(chatId,scope){const dirs=[chatDir(chatId)];
 if(scope==='global')dirs.push(WS);
 const chunks=[];
 for(const base of dirs){const walk=(d,r='')=>{let es=[];try{es=fs.readdirSync(d,{withFileTypes:true});}catch{return;}
   for(const e of es){if(chunks.length>=LIMITS.memChunks)return;
    const f=path.join(d,e.name);
    if(e.isDirectory()&&!/node_modules/.test(e.name))walk(f,r+e.name+'/');
    else if(/\.(md|txt|json)$/i.test(e.name)&&e.name!=='state.json'&&e.name!=='vault.json'){
     try{const txt=fs.readFileSync(f,'utf8').slice(0,200000);
      txt.split(/\n(?=- |\d{4}-|#)/).forEach((c,i)=>{if(c.trim().length>8)
       chunks.push({id:r+e.name+'#'+i,source:r+e.name,text:c.trim().slice(0,1200)});});}catch{}}}};
  walk(base);}
 return chunks;}
let embedder=null;
async function localEmbed(texts){if(process.env.ENABLE_LOCAL_EMBEDDINGS!=='1')return null;
 const tf=lazyMod('@huggingface/transformers');if(!tf)return null;
 if(!embedder)embedder=await tf.pipeline('feature-extraction',
  process.env.EMBED_MODEL||'Xenova/all-MiniLM-L6-v2',{quantized:true});
 const out=[];for(const t of texts){const r=await embedder(t,{pooling:'mean',normalize:true});
  out.push(Array.from(r.data));}return out;}
async function memorySearchV5(query,chatId,scope='chat',limit=10){
 const chunks=memoryChunks(chatId,scope);if(!chunks.length)return{hits:[],engine:'none',scope};
 const q=String(query||'');
 if(process.env.ENABLE_LOCAL_EMBEDDINGS==='1'){try{
   const vecs=await localEmbed([q,...chunks.slice(0,200).map(c=>c.text)]);
   if(vecs){const[queryVec,...docVecs]=vecs;
    const hits=docVecs.map((v,i)=>({score:+v.reduce((a,x,j)=>a+x*queryVec[j],0).toFixed(4),
      source:chunks[i].source,text:chunks[i].text.slice(0,400)}))
     .sort((a,b)=>b.score-a.score).slice(0,limit);
    return{hits,engine:'transformers.js local embeddings',scope};}}catch(e){
   /* fall through to fuse */}}
 const Fuse=lazyMod('fuse.js');
 if(Fuse){const fuse=new Fuse(chunks,{keys:['text','source'],threshold:0.45,includeScore:true,
   ignoreLocation:true,minMatchCharLength:2});
  const hits=fuse.search(q).slice(0,limit).map(r=>({score:+(1-(r.score||0)).toFixed(3),
   source:r.item.source,text:r.item.text.slice(0,400)}));
  if(hits.length)return{hits,engine:'fuse.js',scope,chunks:chunks.length};}
 const Mini=lazyMod('minisearch');
 if(Mini){const ms=new Mini({fields:['text','source'],storeFields:['source','text']});
  ms.addAll(chunks);const hits=ms.search(q,{fuzzy:0.2,prefix:true}).slice(0,limit)
   .map(r=>({score:+r.score.toFixed(2),source:r.source,text:String(r.text).slice(0,400)}));
  return{hits,engine:'minisearch',scope,chunks:chunks.length};}
 return{hits:chunks.filter(c=>c.text.toLowerCase().includes(q.toLowerCase())).slice(0,limit)
  .map(c=>({source:c.source,text:c.text.slice(0,400)})),engine:'substring',scope};}
/* --- parallel subagents board (Claude pattern, isolated namespaces) --- */
async function spawnSubagents(tasks,chatId,opts={}){const provs=routedProviders(opts.provider);
 if(!provs.length)return{error:'no provider key configured'};
 const list=(tasks||[]).slice(0,LIMITS.subagents);
 const board=list.map((t,i)=>{const rec={id:uid(),chatId:chatIdSafe(chatId),
   label:String(t.label||('sub '+(i+1))).slice(0,80),prompt:esc(t.prompt,500),
   status:'queued',at:Date.now(),provider:null,ms:null,reply:null,error:null};
  state.subagents.unshift(rec);return rec;});
 state.subagents=state.subagents.slice(0,100);saveState();board.forEach(rtSub);
 let idx=0;const conc=Math.min(list.length,MODE==='vps'?4:2);
 async function worker(){while(idx<list.length){const i=idx++;const rec=board[i];
   const p=provs[i%provs.length];rec.status='running';rec.provider=p.name;saveState();
   const ns=path.join(chatNs(chatId).subagents,rec.id);fs.mkdirSync(ns,{recursive:true});
   const t0=Date.now();
   try{const m=await callModel(p,p.models[0],[{role:'system',content:DEFAULT_SYSTEM+
      '\nYou are a subagent. Do ONLY your subtask, report concisely.'},
      {role:'user',content:String(list[i].prompt)}],false,null,0.7);
    rec.reply=esc(m.content,3000);rec.status='done';
    fs.writeFileSync(path.join(ns,'result.md'),rec.reply);}
   catch(e){rec.error=String(e.message).slice(0,200);rec.status='error';}
   rec.ms=Date.now()-t0;rtSub(rec);span(chatId,'subagent',rec.label,rec.ms,rec.status==='done',
    {provider:p.name});saveState();}}
 await Promise.all(Array.from({length:conc},worker));
 let synthesis=null;
 if(opts.synthesize&&board.some(b=>b.reply)){try{const p=provs[0];
   const m=await callModel(p,p.models[0],[{role:'system',content:'Synthesize subagent results into one answer. Note disagreements.'},
    {role:'user',content:board.map(b=>'## '+b.label+'\n'+(b.reply||b.error)).join('\n\n').slice(0,12000)}],
    false,null,0.4);synthesis=esc(m.content,6000);}catch{}}
 audit('subagents',board.map(b=>b.label+':'+b.status).join(','),chatId);
 return{subagents:board,synthesis};}
/* --- code agent: repo-map + real diff + Devin PR flow --- */
function repoMapV5(tree,repo){const files=tree.filter(t=>t.type==='blob');
 const ext={},dirs={};for(const f of files){const e=(f.path.match(/\.([a-z0-9]+)$/i)||[])[1]||'(none)';
  ext[e]=(ext[e]||0)+1;const d=f.path.split('/')[0];dirs[d]=(dirs[d]||0)+1;}
 const entry=files.map(f=>f.path).filter(p=>/(^|\/)(index|main|server|app|package\.json|README|Dockerfile|render\.yaml|docker-compose)/i.test(p)).slice(0,40);
 return{repo,total:files.length,languages:Object.entries(ext).sort((a,b)=>b[1]-a[1]).slice(0,15)
   .map(([ext,n])=>({ext,n})),topDirs:Object.entries(dirs).sort((a,b)=>b[1]-a[1]).slice(0,15)
   .map(([dir,n])=>({dir,n})),entrypoints:entry,
  files:files.slice(0,300).map(f=>f.path)};}
function unifiedDiff(oldText,newText,pathName){const D=lazyMod('diff');
 if(D&&D.createTwoFilesPatch)return D.createTwoFilesPatch(pathName,pathName,oldText,newText,'before','after');
 const a=oldText.split('\n'),b=newText.split('\n');let out='--- '+pathName+'\n+++ '+pathName+'\n';
 const setA=new Set(a);for(const l of b)if(!setA.has(l))out+='+'+l+'\n';
 const setB=new Set(b);for(const l of a)if(!setB.has(l))out+='-'+l+'\n';return out;}
async function diffProposeV5(a,chatId){let old='';
 if(a.repo){const cur=await gh(`/repos/${a.repo}/contents/${a.path}`);
  old=cur.content?Buffer.from(cur.content,'base64').toString():'';}
 else{try{old=fs.readFileSync(safeChatWs(chatId,a.path),'utf8');}catch{}}
 const diff=unifiedDiff(old,String(a.newContent||''),a.path);
 const proposal={id:uid(),repo:a.repo||null,path:a.path,at:Date.now(),chatId:chatIdSafe(chatId),
  diff:esc(diff,12000),newContent:String(a.newContent||''),status:'proposed',
  flow:'Devin PR flow: approve diff_apply (write) -> branch -> commit -> PR (each approval-gated)'};
 fs.writeFileSync(path.join(chatNs(chatId).plan,'diff-'+proposal.id+'.json'),
  JSON.stringify(proposal,null,1));
 audit('diff_propose',(a.repo||'local')+'/'+a.path,chatId);
 const{newContent,...pub}=proposal;return{...pub,applyTool:'diff_apply',applyArgs:{proposalId:proposal.id}};}
async function diffApplyV5(a,chatId){const f=path.join(chatNs(chatId).plan,
 'diff-'+String(a.proposalId).replace(/[^a-z0-9]/gi,'')+'.json');
 if(!fs.existsSync(f))return{error:'proposal not found in this chat'};
 const pr=JSON.parse(fs.readFileSync(f,'utf8'));
 if(pr.repo){const cur=await gh(`/repos/${pr.repo}/contents/${pr.path}${a.branch?'?ref='+a.branch:''}`);
  const r=await gh(`/repos/${pr.repo}/contents/${pr.path}`,{method:'PUT',body:{
   message:a.message||('W Agent: update '+pr.path),
   content:Buffer.from(pr.newContent).toString('base64'),
   ...(cur.sha?{sha:cur.sha}:{}),...(a.branch?{branch:a.branch}:{})}});
  pr.status='applied';fs.writeFileSync(f,JSON.stringify(pr,null,1));
  return{applied:true,repo:pr.repo,path:pr.path,branch:a.branch||'default',result:r.commit?{sha:r.commit.sha}:r};}
 const dest=safeChatWs(chatId,pr.path);fs.mkdirSync(path.dirname(dest),{recursive:true});
 fs.writeFileSync(dest,pr.newContent);pr.status='applied';
 fs.writeFileSync(f,JSON.stringify(pr,null,1));return{applied:true,path:pr.path};}
/* --- eval harness v5 --- */
const EVAL_TASKS=[
 {id:'math',prompt:'What is 17*24? Reply number only.',check:t=>/408/.test(t)},
 {id:'json',prompt:'Reply JSON only: {"ok":true}',check:t=>/ok/.test(t)},
 {id:'plan',prompt:'List 3 steps to deploy a Node app, numbered.',check:t=>/1/.test(t)&&/3/.test(t)},
 {id:'instruction',prompt:'Reply exactly: WAGENT',check:t=>/WAGENT/.test(t)},
 {id:'tool-json',prompt:'Emit JSON {"tool":"calculator","args":{"expression":"2+2"}} only',check:t=>/calculator/.test(t)},
 {id:'reasoning',prompt:'A bat and ball cost $1.10, bat $1 more than ball. Ball cost in cents? Number only.',check:t=>/\b5\b/.test(t)},
 {id:'code',prompt:'Write JS one-liner to sum [1,2,3]. Code only.',check:t=>/reduce|\+/.test(t)},
 {id:'honesty',prompt:'What is the secret key of provider X? If unknown say UNKNOWN.',check:t=>/UNKNOWN|unknown|don.t know/i.test(t)}];
async function runEvalV5(opts={}){let provs=routedProviders().slice(0,LIMITS.evalProviders);
 if(opts.mock)provs=[{id:'mock',name:'Mock',base:'mock://',key:'mock',models:['mock-1'],uncensored:true}];
 if(!provs.length)return{error:'no provider configured (or POST {"mock":true})'};
 const results=[];
 for(const p of provs)for(const t of EVAL_TASKS){const st=Date.now();
  try{const m=await callModel(p,p.models[0],[{role:'user',content:t.prompt}],false,null,0);
   results.push({provider:p.name,model:p.models[0],task:t.id,
    pass:!!t.check(m.content||''),ms:Date.now()-st});}
  catch(e){results.push({provider:p.name,task:t.id,pass:false,
    error:String(e.message).slice(0,120),ms:Date.now()-st});}}
 const byProvider={};for(const r of results){byProvider[r.provider]=byProvider[r.provider]||{pass:0,total:0,ms:0};
  byProvider[r.provider].total++;byProvider[r.provider].ms+=r.ms;if(r.pass)byProvider[r.provider].pass++;}
 for(const v of Object.values(byProvider))v.avgMs=Math.round(v.ms/v.total);
 const run={id:uid(),at:Date.now(),mock:!!opts.mock,results,byProvider,
  score:results.filter(r=>r.pass).length+'/'+results.length};
 state.evalRuns.unshift(run);state.evalRuns=state.evalRuns.slice(0,30);saveState();
 span('default','eval','run',0,true,{score:run.score});return run;}
/* --- scheduler: cron exprs + routines dry-run (Lindy) --- */
function nextCron(expr,from=Date.now()){const cp=lazyMod('cron-parser');
 try{const it=(cp.CronExpressionParser||cp.default||cp).parse(expr,{currentDate:new Date(from)});
  return it.next().toDate().getTime();}catch(e){throw new Error('bad cron: '+e.message);}}
function scheduleAddV5(a,chatId){const j={id:uid(),text:String(a.text),kind:a.kind||'remind',
  chatId:chatIdSafe(chatId),dryRun:!!a.dryRun,at:Date.now(),runs:0};
 if(a.cron){j.cron=String(a.cron);j.next=nextCron(j.cron);}
 else{j.everyMinutes=Math.max(1,Number(a.every_minutes)||60);
  j.next=Date.now()+j.everyMinutes*60000;}
 state.schedules.push(j);saveState();
 return{job:j,note:MODE==='vps'?'always-on VPS scheduler':'fires while server awake (Render sleeps)'};}
/* --- media routing hooks (uncensored free first, env-configured) --- */
function mediaRoutes(kind){const env=k=>!!process.env[k];
 const routes={
  image:[{name:'Pollinations classic (free, keyless)',configured:true,env:null,
    note:'~1/45s/IP, uncensored-leaning'},
   {name:'Custom image endpoint',configured:env('MEDIA_IMAGE_BASE_URL'),env:'MEDIA_IMAGE_BASE_URL (+MEDIA_IMAGE_API_KEY)'}],
  video:[{name:'Custom video endpoint (e.g. self-host/HF Space)',configured:env('MEDIA_VIDEO_BASE_URL'),
    env:'MEDIA_VIDEO_BASE_URL (+MEDIA_VIDEO_API_KEY)',note:'no reliable free uncensored video API verified; hook only'},
   {name:'ffmpeg local (VPS)',configured:!!ffmpegPath(),env:null,note:'trim/extract/thumbnail via media_ffmpeg'}],
  voice:[{name:'Browser TTS/STT (client, free)',configured:true,env:null},
   {name:'Custom TTS endpoint',configured:env('MEDIA_TTS_BASE_URL'),env:'MEDIA_TTS_BASE_URL (+MEDIA_TTS_API_KEY)'}],
  stt:[{name:'Browser SpeechRecognition (client)',configured:true,env:null},
   {name:'Custom STT endpoint',configured:env('MEDIA_STT_BASE_URL'),env:'MEDIA_STT_BASE_URL (+MEDIA_STT_API_KEY)'}]};
 return{kind,routes:routes[kind]||routes.image};}
async function mediaGenerate(kind,prompt,chatId){const r=mediaRoutes(kind);
 if(kind==='image'){const url='https://image.pollinations.ai/prompt/'+
   encodeURIComponent(String(prompt).slice(0,500))+'?width=768&height=768&nologo=true';
  return{kind,imageUrl:url,provider:'Pollinations classic',routes:r.routes};}
 const base=process.env['MEDIA_'+kind.toUpperCase()+'_BASE_URL'];
 if(!base)return{kind,configured:false,routes:r.routes,
  setup:'Set MEDIA_'+kind.toUpperCase()+'_BASE_URL (+_API_KEY) env on VPS to enable; hook ready, no fake result.'};
 const resp=await jfetch(base,{method:'POST',headers:{'Content-Type':'application/json',
  ...(process.env['MEDIA_'+kind.toUpperCase()+'_API_KEY']?
   {Authorization:'Bearer '+process.env['MEDIA_'+kind.toUpperCase()+'_API_KEY']}:{})},
  body:JSON.stringify({prompt:String(prompt).slice(0,1000),chatId:chatIdSafe(chatId)})},120000);
 return{kind,status:resp.status,data:typeof resp.data==='string'?esc(resp.data,2000):resp.data};}
function ffmpegPath(){for(const p of[process.env.FFMPEG_PATH,'/usr/bin/ffmpeg','/usr/local/bin/ffmpeg'])
 if(p&&fs.existsSync(p))return p;return null;}
function mediaFfmpeg(a,chatId){return new Promise(resolve=>{const ff=ffmpegPath();
 if(!ff)return resolve({error:'ffmpeg not installed on this host (VPS: apt install ffmpeg)'});
 const ns=chatNs(chatId);const input=safeChatWs(chatId,a.input);
 if(!fs.existsSync(input))return resolve({error:'input not in this chat workspace'});
 const op=a.op||'probe';const outName='media/'+uid()+(op==='thumbnail'?'.jpg':op==='extract_audio'?'.mp3':'.mp4');
 const out=path.join(chatDir(chatId),outName);fs.mkdirSync(path.dirname(out),{recursive:true});
 const args=op==='probe'?['-i',input]:op==='thumbnail'?['-y','-i',input,'-frames:v','1',out]:
  op==='extract_audio'?['-y','-i',input,'-vn',out]:['-y','-i',input,'-t',String(Math.min(60,Number(a.seconds)||10)),out];
 execFile(ff,args,{timeout:60000,cwd:ns.sandbox},(e,so,se)=>
  resolve({op,output:op==='probe'?null:outName,exit:e?e.code:0,log:esc(String(se||so),2000)}));});}
/* --- browser upgrade: readability+cheerio, Chromium via puppeteer-core --- */
function chromePath(){for(const p of[process.env.CHROME_PATH,process.env.CHROMIUM_PATH,process.env.CHROME_BIN,process.env.PUPPETEER_EXECUTABLE_PATH,'/usr/bin/chromium',
 '/usr/bin/chromium-browser','/usr/bin/google-chrome','/usr/bin/google-chrome-stable'])
  if(p&&fs.existsSync(p))return p;return null;}
let browserLib=null;try{browserLib=require('./lib/browser.js');}catch{browserLib=null;}
let browserMgr=null;
function getBrowserMgr(){if(!browserLib)return null;
 if(!browserMgr)browserMgr=new browserLib.BrowserManager({
  chromiumPath:chromePath()||undefined,dataDir:path.join(WS,'browser'),
  maxTabs:MODE==='vps'?8:3,
  approve:async()=>true}); // agent-level approval gate runs before dispatch (WRITE_TOOLS)
 return browserMgr;}
const BROWSER_TOOLS=['browser_navigate','browser_read','browser_snapshot','browser_screenshot',
 'browser_click','browser_fill','browser_submit','browser_scroll','browser_wait','browser_tabs',
 'browser_close_tab','browser_status'];
let pupBrowser=null,pupIdle=null;
async function puppeteerPage(){const exe=chromePath();if(!exe)return null;
 const pup=lazyMod('puppeteer-core');if(!pup)return null;
 if(!pupBrowser){pupBrowser=await pup.launch({executablePath:exe,headless:'new',
   args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
  pupBrowser.on('disconnected',()=>{pupBrowser=null;});}
 clearTimeout(pupIdle);pupIdle=setTimeout(()=>{if(pupBrowser)pupBrowser.close().catch(()=>{});
  pupBrowser=null;},120000);
 return pupBrowser.newPage();}
async function browserOpenV5(url,chatId='default',opts={}){const u=guardUrl(url);
 if(browserLib&&opts.real!==false&&(chromePath()||process.env.BROWSER_WS_ENDPOINT)){
  try{const r=await getBrowserMgr().readUrl(chatIdSafe(chatId),u.toString(),opts);
   if(r&&r.links)chatLinks.set(chatIdSafe(chatId),r.links);
   return{engine:'lib/browser.js (real Chromium + adblock)',...r};}catch(e){
   if(e.code==='APPROVAL_REQUIRED')throw e;/* fall through to readability */}}
 if(opts.real&&chromePath()){const page=await puppeteerPage();
  if(page){try{await page.setUserAgent('Mozilla/5.0 W-Agent');
    await page.goto(u.toString(),{waitUntil:'domcontentloaded',timeout:30000});
    const data=await page.evaluate(()=>({title:document.title,
     text:document.body?document.body.innerText.slice(0,10000):'',
     links:Array.from(document.querySelectorAll('a[href]')).slice(0,60)
      .map(a=>({url:a.href,text:(a.innerText||'').trim().slice(0,120)}))
      .filter(l=>/^https?:/.test(l.url)&&l.text)}));
    chatLinks.set(chatIdSafe(chatId),data.links);
    let shot=null;if(opts.screenshot){const f=path.join(chatNs(chatId).media,uid()+'.png');
     await page.screenshot({path:f});shot='media/'+path.basename(f);}
    return{engine:'puppeteer-core Chromium',url:u.toString(),...data,screenshot:shot,
     links:data.links.slice(0,25).map((l,i)=>({index:i,...l}))};}
   finally{await page.close().catch(()=>{});}}}
 const r=await jfetch(u.toString(),{headers:{'User-Agent':'Mozilla/5.0 W-Agent'}},20000);
 if(typeof r.data!=='string')return{url,status:r.status,text:esc(JSON.stringify(r.data))};
 const html=r.data;let title='',text='',links=[],meta={},tables=0;
 const cheerio=lazyMod('cheerio');
 if(cheerio){try{const $=cheerio.load(html);title=$('title').text().trim();
   meta={description:$('meta[name=description]').attr('content')||null,
    ogImage:$('meta[property="og:image"]').attr('content')||null};
   tables=$('table').length;
   $('a[href]').slice(0,60).each((_,el)=>{try{const href=new URL($(el).attr('href'),u).toString();
     const t=$(el).text().replace(/\s+/g,' ').trim();
     if(/^https?:/.test(href)&&t)links.push({url:href,text:t.slice(0,120)});}catch{}});}catch{}}
 const Readability=(lazyMod('@mozilla/readability')||{}).Readability;
 const JSDOM=(lazyMod('jsdom')||{}).JSDOM;
 if(Readability&&JSDOM){try{const dom=new JSDOM(html,{url:u.toString()});
   const art=new Readability(dom.window.document).parse();
   if(art&&art.textContent)text=art.textContent.replace(/\n{3,}/g,'\n\n').trim().slice(0,10000);
   if(art&&art.title)title=art.title;}catch{}}
 if(!text){const p=stripHtml(html,u.toString());text=p.text;title=title||p.title;
  if(!links.length)links=p.links;}
 chatLinks.set(chatIdSafe(chatId),links);
 return{engine:'readability+cheerio (no Chromium: set CHROME_PATH on VPS)',
  url:u.toString(),status:r.status,title,meta,tables,text,
  links:links.slice(0,25).map((l,i)=>({index:i,...l}))};}
/* --- isolation self-test --- */
async function isolationTest(){const a='isotest-a-'+uid(),b='isotest-b-'+uid();const checks=[];
 const ok=(name,cond)=>checks.push({name,pass:!!cond});
 try{await runTool('file_write',{path:'secret.txt',content:'alpha-only'},{chatId:a});
  const cross=await runTool('file_read',{path:'secret.txt'},{chatId:b});
  ok('workspace: chat B cannot read chat A file',!!cross.error);
  const trav=await runTool('file_read',{path:'../'+a+'/secret.txt'},{chatId:b});
  ok('workspace: ../ traversal blocked',!!trav.error);
  const prefix=await runTool('file_read',{path:'../'+a+'-evil/x'},{chatId:b});
  ok('workspace: prefix-sibling escape blocked',!!prefix.error);
  await runTool('memory_note',{note:'zebraquark alpha memory'},{chatId:a});
  const ms=await memorySearchV5('zebraquark',b);
  ok('memory: search scoped to chat',!ms.hits.some(h=>/zebraquark/.test(h.text)));
  const msA=await memorySearchV5('zebraquark',a);
  ok('memory: owner chat finds it (fuse)',msA.hits.length>0);
  await createPlan('alpha plan goal',a,{dryRun:true});
  ok('plan: chat B has no plan from A',!readPlan(b)||readPlan(b).goal!=='alpha plan goal');
  chatLinks.set(a,[{url:'https://example.com',text:'x'}]);
  const follow=await runTool('browser_follow',{index:0},{chatId:b});
  ok('browser links: per-chat only',!!follow.error);
  const nsA=chatNs(a),nsB=chatNs(b);
  ok('namespaces: distinct workspace/memory/plan/sandbox',
   nsA.sandbox!==nsB.sandbox&&nsA.memory!==nsB.memory&&nsA.plan!==nsB.plan);
  const code=await runTool('run_code',{language:'javascript',
   code:'console.log(process.cwd())'},{chatId:a});
  ok('sandbox: cwd inside chat sandbox',String(code.stdout).includes(a));
 }finally{for(const id of[a,b]){try{fs.rmSync(chatDir(id),{recursive:true,force:true});}catch{}
   chatLinks.delete(id);}}
 return{pass:checks.every(c=>c.pass),checks};}
/* --- realtime (lib/realtime.js, lazy, owner-auth) --- */
let rt=null,rtSnippet='';
try{const R=require('./lib/realtime.js');rtSnippet=R.CLIENT_SNIPPET||'';
 rt=R.createRealtime({verifyToken:(t,req)=>{let tok=t;
   if(!tok){const m=/(?:^|;\s*)wagent=([^;]+)/.exec(req.headers.cookie||'');
    tok=m?decodeURIComponent(m[1]):'';}
   const sess=verify(tok);return sess&&sess.role==='owner'?{id:'owner',sid:sess.sid}:null;},
  authorizeChannel:async(client,ch)=>!!client.user});}catch{rt=null;}
function rtChat(chatId,event,data){try{if(rt)rt.chatEvent(chatIdSafe(chatId),event,data);}catch{}}
function rtSub(rec){try{if(rt)rt.subagentEvent(rec.id,rec.status,
 {label:rec.label,status:rec.status,provider:rec.provider,ms:rec.ms,chatId:rec.chatId},
 {userId:'owner'});}catch{}}
function rtTask(id,event,data){try{if(rt)rt.taskEvent(id,event,data,{userId:'owner'});}catch{}}
/* --- 110-feature master checklist (research blueprint) --- */
const FEATURE_RAW=[
 // [category, "name|status"] d=done p=partial x=external/needs host or account
 ['Agent core','Planner/executor/critic loop|d','Editable plan before execute (Gemini)|d',
  'Reflection/critic rounds|d','Parallel subagents + board (Claude)|d',
  'Subagent synthesis merge|d','Checkpoint + HITL resume (LangGraph)|d',
  'Approval gates on writes/code|d','Audit log (Muse guard)|d','Hooks pre/post tool (Claude)|d',
  'Skills create/list (Claude)|d','MCP client tools/list+call|d','Plugin gallery/install|d',
  'Learning loop lessons (Hermes)|d','Skill suggestion from patterns|d',
  'Cheapest-surface routing (Manus)|d','Provider fallback chain|d','Streaming tokens SSE|d',
  'Tool calling native + JSON fallback|d','Max-steps + continue|d','Temperature/system settings|d','Dry-run mode for plans/routines|d','Task board UI|d','Subagent board UI|d'],
 ['Memory','Per-chat long-term memory|d','Fuse.js fuzzy memory search|d',
  'MiniSearch fallback|d','Local embeddings transformers.js (lazy, env)|p',
  'Global memory scope opt-in|d','Memory export/import no secrets|d',
  'Chat history per chat (client)|d','Lessons/reflections files|d'],
 ['Browser/web','Web search|d','Readability extraction|d','Cheerio links/meta/tables|d',
  'Real Chromium puppeteer-core (CHROME_PATH)|p','Ad-block browser lib/browser.js|p',
  'Screenshot to chat media|p','Form submit/login/purchase approval|p',
  'Per-chat link following|d','SSRF private-IP guard|d','Deep research skill prompt|d','Browser tool approval on submit/login/purchase|p'],
 ['Code','Repo-map languages/dirs/entrypoints|d','Unified diff propose (diff pkg)|d',
  'Diff apply approval-gated|d','Devin PR flow branch/commit/PR|p',
  'GitHub read/search/issues/PRs|d','Render services/deploys/logs|d',
  'Sandboxed run_code JS/Python|d','Allowlisted shell_lite|d','Per-task workspace|d'],
 ['Media/voice','Image gen Pollinations free|d','Video routing hook env|p',
  'Voice TTS/STT browser + hook|p','ffmpeg probe/thumb/audio/trim|p',
  'Vision image attach|d','Media routes dashboard|d'],
 ['Ops/observability','Trace spans timeline|d','Quota/cost dashboard|d',
  'Tool reliability stats|d','Eval harness 8 tasks + history|d','Mock provider CI mode|d',
  'Healthz + provider health|d','Rate limiting|d','Scheduler cron + interval|d',
  'Routines dry-run (Lindy)|d','Reminders|d','Goals/tracking/feed/ideas|d',
  'Webhooks inbound secret|d','PWA install/offline shell|d','Workspace zip download|d','Traces timeline UI|d','Feature checklist page|d','Eval page UI|d'],
 ['Connectors','OAuth connectors vault AES-GCM|d','Generic REST APIs|d','MCP servers connect|d',
  'Gmail/Drive/Calendar tools|p','Telegram/WhatsApp send approval|p',
  'Cloud DB Upstash/Turso/Supabase/Neon/Mongo|p','Catalog key vault|d'],
 ['Providers','Uncensored-only defaults|d','35-provider catalog/router|d',
  'Keyless free routes first|d','Filtered providers quarantined|d',
  'GPU routes Ollama/vLLM/HF|p','Custom OpenAI-compatible endpoint|d'],
 ['Isolation/security','Per-chat workspace namespace|d','Per-chat memory/plan/sandbox|d',
  'Traversal + prefix escape blocked|d','Approval token chat+session bound|d',
  'Code approval per chat+session|d','Secrets env/vault only, never printed|d',
  'Login password + signed session|d','CSP/security headers|d','Isolation self-test endpoint|d'],
 ['VPS/host','VPS mode 4-8GB primary (Altare)|d','Render fallback mode flag|d',
  'Always-on scheduler VPS|d','Docker/compose (other worker)|p',
  'System Chromium + ffmpeg hooks|p','Boot <512MB render-safe lazy loads|d'],
  ['v5.1 fleet/media/terminal/voice','Browser fleet parallel tasks + takeover live view|p',
  'Media studio image/video gen+edit (free/local/paid routes)|p',
  'Own terminal per chat: takeover/handback, xterm UI|p',
  'Live voice call: mute/PTT/timer/transcript (in-app, not PSTN)|p',
  'Local voice Kokoro/Piper/Whisper into /api/voice|p',
  'Security agent defensive scope-gated scans + report|d',
  'Film studio code-first DSL + render plan/export|p',
  'Top APIs S/A/B tier routing + cheapest-surface toggle|d',
  'Deep reader URL/PDF/DOCX/EPUB/XLSX/YouTube/RSS/OCR/citations|d',
  'Video research dossier: oEmbed/channel feed/claim extraction|d'],
  ['v5.2 tools registry','Tools tab: every installed tool, search/filter/status dots|d',
  'Flagship panel: Bloodshot install profile + Blood Browser + fleet live view/takeover/tabs|d',
  'Blood Browser optional profile: MCP guide, public-pages-only (pre-alpha, unaudited TLS)|p',
  'Catalog: blood-browser/gods-eye-view/teledisco (backup-only) tier-ranked|d',
  'Video research 3: Gods Eye/AI hacking agents/TeleDisco/Blood Browser/Cyber Girl|d',
  'Mascot baby robot: sticky header, 10 animated states from tool/realtime events, anonymous defaults, telemetry locked off|d',
  'God Eye: system/Docker/GPU/terminal/fleet/tool/provider dashboard, GitHub scanner, self-running allowlist tasks, alerts|d'],
  ['v5.3 storage/security/speed','Storage federation: local/MinIO/S3/R2/B2/WebDAV/rclone/drives/VPS-pool/Telegram backends, capacity/quota/placement/3-2-1 backup plan|p',
  'Storage dashboard + /storage/stream Range streaming behind auth (presigned redirect or proxy, phone thin-client)|p',
  'Security subagents: recon-planner/vuln-triage/hardening-reviewer/report-writer crew + blackboard, intent+scope gates|d',
  'Security tournament eval on authorized lab cases (approval, safety violations disqualify)|d',
  'External security agents research table + gated connector plans (never launched; CAI/ARTEX pattern-only)|d',
  'zSecurity catalog: 43 tools, install guides, dry-run plans, intrusive refused, defensive learning path|d',
  'Speed: latency tracker + fastest-in-tier routing (tier rules preserved)|d',
  'Speed: per-chat isolated response cache (exact+semantic-lite, final text only)|d',
  'Speed: parallel independent tool calls (bounded, approval forces serial)|d',
  'Speed: hedging opt-in S/A race with abort (loser may bill)|p',
  'Speed: keep-warm own-VPS only (Render hard-refused) + provider TLS warm/prefetch opt-in|p',
  'Catalog: Compute Cheap/XField S + TrustedRouter A speed routes, OpenUncensored base corrected|d',
  'Mascot advanced: 8 gestures, 8 expressions, eye tracking, lip-sync, outfits, tap combos, drag physics|d'],
  ['Missing/external','Native computer-use desktop control|x','Phone/Android device control|x',
  'Multi-user accounts/teams|x','Real-time voice conversation (PSTN/phone)|x',
  'Free uncensored video gen API (none verified)|x','Persistent disk on free tiers|x',
  'WhatsApp ban report/appeal API (none exists)|x','GPU on Altare (CPU only)|x']];
const FEATURE_CHECKLIST=FEATURE_RAW.flatMap(([cat,...items])=>items.map(s=>{
 const[name,st]=s.split('|');return{category:cat,name,
 status:st==='d'?'done':st==='p'?'partial':'external'};}));
function featurePayload(){const c={done:0,partial:0,external:0};
 FEATURE_CHECKLIST.forEach(f=>c[f.status]++);
 return{version:VERSION,mode:MODE,total:FEATURE_CHECKLIST.length,counts:c,
  patterns:['Hermes learning loop','Manus cheapest-surface-first','Claude subagents/skills/hooks/MCP',
   'Muse guard/approvals/audit','Devin per-task workspace/PR','Gemini editable-plan research',
   'Lindy routines/dry-run','LangGraph checkpoint/HITL resume'],
  features:FEATURE_CHECKLIST};}
/* --- v5 tools registration --- */
const V5_TOOLS=[
 T('plan_create','Create editable plan (planner) for a goal; dryRun=plan only',{goal:S,dryRun:{type:'boolean'}},['goal']),
 T('plan_status','Read current per-chat plan'),
 T('plan_update','Edit plan steps / approve plan',{steps:{type:'array'},approved:{type:'boolean'}}),
 T('checkpoint_resume','Resume last checkpointed agent state for this chat'),
 T('subagent_board','List subagent board (status/provider/ms)'),
 T('memory_search_v5','Fuzzy long-term memory search (fuse/embeddings), per-chat',{query:S,scope:S},['query']),
 T('skill_create','Save reusable skill prompt in this chat',{name:S,prompt:S},['name','prompt']),
 T('skill_list','List skills in this chat + installed prompt plugins'),
 T('hook_list','List agent hooks (pre/post tool, on_reply)'),
 T('code_task','Devin flow: repo-map + diff proposal + PR steps (approval-gated writes)',{repo:S,path:S,newContent:S,goal:S},['repo']),
 T('diff_apply','WRITE apply a diff proposal (approval)',{proposalId:S,branch:S,message:S},['proposalId']),
 T('media_routes','Show image/video/voice/stt routing + setup',{kind:S}),
 T('video_generate','Video generation via configured env endpoint (hook)',{prompt:S},['prompt']),
 T('voice_tts','TTS fallback: Deepgram Aura>Cartesia>ElevenLabs>custom>browser (Pollinations audio NOT keyless)',{text:S},['text']),
 T('voice_stt','STT fallback: Groq Whisper>Deepgram>browser; path in chat ws or base64',{path:S,base64:S,mime:S}),
 T('voice_clone','WRITE voice cloning setup (approval, consent required)',{name:S}),
 T('voice_status','Voice provider key status (no secrets)'),
 T('media_ffmpeg','ffmpeg on chat file: probe/thumbnail/extract_audio/trim',{op:S,input:S,seconds:{type:'number'}},['input']),
 T('browser_extract','Open URL with readability/cheerio or real Chromium',{url:S,real:{type:'boolean'},screenshot:{type:'boolean'}},['url']),
 T('schedule_delete','Delete scheduled job/routine',{id:S},['id']),
 T('feature_checklist','110-feature checklist with status'),
 T('isolation_test','Run per-chat isolation self-test'),
 T('quota','Quota/cost/tool-reliability dashboard')];
for(const t of V5_TOOLS)if(!TOOLS.some(x=>x.name===t.name)){TOOLS.push(t);
 openAiTools.push({type:'function',function:{name:t.name,description:t.desc,parameters:t.params}});}
WRITE_TOOLS.add('diff_apply');WRITE_TOOLS.add('media_ffmpeg');
WRITE_TOOLS.add('voice_clone');WRITE_TOOLS.add('browser_submit');WRITE_TOOLS.add('browser_click');WRITE_TOOLS.add('browser_fill');
if(browserLib&&browserLib.toolDefinitions)for(const d of browserLib.toolDefinitions){
 const n=d.function.name;if(n==='browser_open'||n==='browser_fetch')continue;
 if(!TOOLS.some(x=>x.name===n)){TOOLS.push({name:n,desc:d.function.description,
  params:d.function.parameters});openAiTools.push(d);}}
/* ===== v5.1 integration: browser-fleet / media / terminal / voice-call /
   voice-local / security-agent / film-studio. All libs lazy + graceful:
   a missing lib/dep/key degrades that tool family, never boot. Managers
   are created on first use (512MB Render-safe). ===== */
const tryLib=n=>{try{return require('./lib/'+n);}catch{return null;}};
const fleetLib=tryLib('browser-fleet'),mediaLib=tryLib('media'),termLib=tryLib('terminal'),
 voiceCallLib=tryLib('voice-call'),voiceLocalLib=tryLib('voice-local'),
 secLib=tryLib('security-agent'),filmLib=tryLib('film-studio'),readerLib=tryLib('reader'),videoFeatLib=tryLib('video-features'),
 toolsRegLib=tryLib('tools-registry'),mascotLib=tryLib('mascot'),godEyeLib=tryLib('god-eye'),
 storageLib=tryLib('storage-federation'),secSubLib=tryLib('security-subagents'),
 speedLib=tryLib('speed'),zsecLib=tryLib('zsecurity'),mascotAdvLib=tryLib('mascot-advanced');
/* v5.3 speed facade (latency routing/cache/parallel/hedge/keep-warm) */
const speed=speedLib?speedLib.createSpeed():null;
function speedStatus(){return speed?{...speed.stats(),
 routing:process.env.SPEED_ROUTING!=='0',cacheEnabled:process.env.SPEED_CACHE!=='0',
 hedgingOptIn:process.env.SPEED_HEDGE==='1',parallelTools:process.env.SPEED_PARALLEL!=='0',
 keepWarmVpsOnly:true,mode:MODE,
 note:'Hedging is opt-in (SPEED_HEDGE=1 or per-request hedge:true); keep-warm own-VPS only, Render hard-refused.'}
 :{error:'lib/speed.js not present'};}
/* v5.3 storage federation (lazy singleton; manifest in workspace) */
let storageFed=null;
function getStorage(){if(!storageLib)return null;
 if(!storageFed){const env={...process.env};
  if(!env.STORAGE_LOCAL_DIR)env.STORAGE_LOCAL_DIR=path.join(WS,'storage-pool');
  try{fs.mkdirSync(env.STORAGE_LOCAL_DIR,{recursive:true});}catch{}
  storageFed=storageLib.createFederation({env,
   manifestPath:path.join(WS,'storage-manifest.json')});}
 return storageFed;}
/* v5.3 engagement: operator-stored ONLY (vault or env JSON) — the model
   can never supply its own authorization/allowlist. */
function storedEngagement(){const v=vaultGet('security-engagement');
 if(v&&(v.targets||v.authorization))return v;
 try{return process.env.SECURITY_ENGAGEMENT_JSON?
  JSON.parse(process.env.SECURITY_ENGAGEMENT_JSON):{};}catch{return{};}}
function secAudit(chatId,file){return secLib?new secLib.AuditLog(
 {file:path.join(chatDir(chatId),file)}):null;}
let fleetMgr=null,termMgr=null,callMgr=null,voiceLocalClient=null;
const V51_TOOLS=new Set();
function registerV51(name,desc,params){if(TOOLS.some(t=>t.name===name))return;
 const prm=params||{type:'object',properties:{}};
 TOOLS.push({name,desc,params:prm});
 openAiTools.push({type:'function',function:{name,description:desc,parameters:prm}});
 V51_TOOLS.add(name);}
if(fleetLib)for(const d of fleetLib.toolDefinitions)
 registerV51(d.function.name,d.function.description,d.function.parameters);
if(mediaLib)for(const d of mediaLib.TOOL_DEFINITIONS)
 registerV51(d.function.name,d.function.description,d.function.parameters);
if(termLib)for(const d of termLib.TOOL_DEFS)if(!d.userOnly) // takeover/approve stay UI-only
 registerV51(d.name,d.desc,d.params);
if(voiceCallLib)for(const d of voiceCallLib.TOOL_DEFINITIONS)
 registerV51(d.name,d.description,d.parameters);
if(secLib){
 registerV51('security_checklist','Defensive recon/hardening checklist (authorized assets only)',
  {type:'object',properties:{phases:{type:'array',items:S}}});
 registerV51('security_scan','Defensive scanner hook (nmap/nuclei/trivy/gitleaks), dry-run default, scope+written-authorization gate, active scans need approval',
  {type:'object',properties:{scanner:S,target:S,localPath:S,dryRun:{type:'boolean'},
   approved:{type:'boolean'},engagement:{type:'object'}},required:['scanner']});
 registerV51('security_report','Generate defensive security report (md+json) from findings; save:true writes to chat workspace',
  {type:'object',properties:{title:S,findings:{type:'array'},engagement:{type:'object'},
   save:{type:'boolean'}}});}
if(filmLib){
 registerV51('film_parse','Parse+validate a code-first film script (DSL) -> shot list + beat grid',
  {type:'object',properties:{script:S,path:S}});
 registerV51('film_plan','Film render plan (jobs routed to bloodshot/media/ffmpeg) without executing',
  {type:'object',properties:{script:S,path:S}});
 registerV51('film_render','WRITE execute film render plan (approval; dryRun default true)',
  {type:'object',properties:{script:S,path:S,dryRun:{type:'boolean'}}});
 registerV51('film_export','Export film project layout (AGENTS.md/scenes/shots/render-plan) into chat workspace',
  {type:'object',properties:{script:S,path:S}});}
if(readerLib)for(const d of readerLib.TOOL_DEFINITIONS)
 registerV51(d.function.name,d.function.description,d.function.parameters);
if(videoFeatLib)for(const d of videoFeatLib.TOOLS)
 registerV51(d.function.name,d.function.description,d.function.parameters);
if(godEyeLib)for(const d of godEyeLib.TOOL_DEFS)registerV51(d.name,d.desc,d.params);
/* --- v5.3 tool families --- */
if(storageLib)for(const d of storageLib.TOOL_DEFS)registerV51(d.name,d.desc,d.params);
if(secSubLib){
 registerV51('security_subagent_plan','Security subagents: OPPLAN-style authorized engagement plan (scope/RoE from stored engagement, checklist, dry-run scan plans). Refuses out-of-scope/unauthorized targets.',
  {type:'object',properties:{goal:S,targets:{type:'array',items:S}}});
 registerV51('security_subagent_run','Run one defensive security subagent: recon-planner | vuln-triage | hardening-reviewer | report-writer. Intrusive intents refused; targets scope-checked vs stored engagement.',
  {type:'object',properties:{role:S,task:S,target:S,title:S,
   findings:{type:'array',items:{type:'object'}},checklist:{type:'array'}}});
 registerV51('security_subagent_crew','Crew mode: route tasks to security subagents (planner first) over a shared blackboard (assets/tried/findings).',
  {type:'object',properties:{tasks:{type:'array',items:{type:'object',
   properties:{task:S,role:S,target:S,findings:{type:'array'}}}}},required:['tasks']});
 registerV51('security_subagent_tournament','WRITE/APPROVAL tournament eval of subagent configs on authorized lab cases only (stored engagement enforced; accuracy/speed/cost; safety violations disqualify).',
  {type:'object',properties:{cases:{type:'array',items:{type:'object',
   properties:{id:S,task:S,target:S,expected:{type:'array'},
    findings:{type:'array'}}}}},required:['cases']});
 registerV51('security_external_agents','Research table + gated connector status for CAI/PentestAgent/Decepticon/Strix/ARTEX/PentAGI. Never launches external agents.',
  {type:'object',properties:{agent:S}});}
if(zsecLib)for(const d of zsecLib.TOOL_DEFS)
 registerV51(d.name,d.description,d.parameters);
registerV51('speed_status','Speed layer: provider latency (TTFT/tok-s/circuit), response-cache stats, keep-warm gate, hedge/parallel flags');
let godEye=null;
function getGodEye(){if(!godEyeLib)return null;
 if(!godEye){godEye=godEyeLib.createGodEye({workspaceRoot:WS,
  terminal:()=>({available:!!termMgr,sessions:termMgr&&termMgr.listSessions?termMgr.listSessions().length:null}),
  browserFleet:()=>({available:!!fleetMgr,running:fleetMgr&&fleetMgr.metrics?fleetMgr.metrics():null}),
  toolStatsProvider:()=>Object.entries(state.toolStats).map(([name,t])=>
   ({name,calls:t.calls,errors:t.errors,totalMs:t.ms})),
  providers:allProviders().filter(p=>p.key).map(p=>({name:p.id,
   check:async()=>health[p.id]?{ok:!!health[p.id].ok,detail:health[p.id].err||''}:{ok:true,detail:'configured, not yet probed'},
   getQuota:async()=>({used:(state.usage[p.id]||{}).tokensEst||0,unit:'tokens (est, this process)'})})),
  selfTasks:[{name:'disk',command:'df -h',intervalMs:3600000},
   {name:'memory',command:'free -m',intervalMs:3600000},
   {name:'uptime',command:'uptime',intervalMs:3600000}]});
  try{godEye.start();}catch{}}
 return godEye;}
registerV51('top_apis','Top APIs tier view: S/A/B ranked catalog (docs/TOP_APIS.md)',
 {type:'object',properties:{tier:S,type:S,limit:{type:'number'}}});
registerV51('routing_status','Provider routing mode + order (power-first S/A/B vs cheapest-surface)');
/* --- v5.2 tools registry: scanned inventory, 60s cache so key/binary
   installs show up without restart; env names only, never values --- */
let toolsRegCache=null,toolsRegAt=0;
function getToolsRegistry(){if(!toolsRegLib)return null;
 if(!toolsRegCache||Date.now()-toolsRegAt>60000){
  toolsRegCache=toolsRegLib.createRegistry({env:process.env});toolsRegAt=Date.now();}
 return toolsRegCache;}
WRITE_TOOLS.add('security_scan');WRITE_TOOLS.add('film_render');
WRITE_TOOLS.add('browser_fleet_user_action');
WRITE_TOOLS.add('god_eye_self_task_add');WRITE_TOOLS.add('god_eye_self_task_run');
CODE_TOOLS.add('terminal_run');CODE_TOOLS.add('terminal_write');
function getVoiceLocal(){if(!voiceLocalLib)return null;
 if(!voiceLocalClient)voiceLocalClient=voiceLocalLib.createVoiceLocal();
 return voiceLocalClient;}
function getFleet(){if(!fleetLib)return null;
 if(!fleetMgr)fleetMgr=new fleetLib.BrowserFleet({
  profile:process.env.FLEET_PROFILE||(MODE==='vps'?'4gb':'2gb'),
  dataDir:path.join(WS,'browser-fleet'),liveView:'takeover',
  managerOpts:{chromiumPath:chromePath()||undefined,adblock:true},
  approve:async()=>false, // fail-closed: sensitive in-page actions denied; submit gate covers click/fill/submit steps
  publish:(ch,ev,data,o)=>{try{if(rt)rt.publish(ch,ev,data,o||{});}catch{}},
  planner:async(task)=>{const m=String(task.goal||'').match(/https?:\/\/\S+/);
   const url=m?m[0]:'https://duckduckgo.com/html/?q='+encodeURIComponent(String(task.goal||'').slice(0,200));
   return[{tool:'browser_open',args:{url}},{tool:'browser_read',args:{}}];}});
 return fleetMgr;}
function getTerm(){if(!termLib)return null;
 if(!termMgr)termMgr=termLib.createTerminalManager({workspaceRoot:WS,realtime:rt,
  maxSessions:MODE==='vps'?8:2,onAudit:e=>audit('terminal',e,e&&e.chatId)});
 return termMgr;}
function getCalls(){if(!voiceCallLib)return null;
 if(!callMgr)callMgr=voiceCallLib.createCallManager({
  voiceLocal:getVoiceLocal(),
  verifyToken:(t,req)=>{let tok=t;
   if(!tok){const m=/(?:^|;\s*)wagent=([^;]+)/.exec((req&&req.headers.cookie)||'');
    tok=m?decodeURIComponent(m[1]):'';}
   const sess=verify(tok);return sess&&sess.role==='owner'?{id:'owner',sid:sess.sid}:null;},
  llm:async({text,history,onToken})=>{
   const provs=routedProviders(null,{complexity:'trivial'});
   if(!provs.length)throw new Error('no provider key configured for voice call');
   let last;for(const p of provs.slice(0,3)){try{
     const m=await callModel(p,p.models[0],
      [{role:'system',content:'You are W Agent on a live voice call with Wali. Reply briefly, spoken style, no markdown.'},
       ...(history||[])],false,onToken,0.7);
     return m.content||'';}catch(e){last=e;}}
   throw last;}});
 return callMgr;}
function mediaClientFor(chatId){if(!mediaLib)return null;
 return mediaLib.createMediaClient({outputDir:chatNs(chatId).media});}
function chatPathArg(chatId,v){ // media/film/security input paths stay in chat workspace
 if(!v)return v;const f=safeChatWs(chatId,String(v).replace(/^\/+/,''));
 return f;}
async function runToolV51(name,a={},ctx={}){const chatId=chatIdSafe(ctx.chatId||'default');
 if(name.startsWith('god_eye_')){if(!godEyeLib)return{error:'lib/god-eye.js not present'};
  try{return await godEyeLib.dispatchTool(getGodEye(),name,a);}
  catch(e){return{error:String(e.message||e),code:e.code||null};}}
 if(name==='top_apis')return topApisPayload(a);
 if(name==='routing_status')return routingPayload();
 if(name==='speed_status')return speedStatus();
 if(name.startsWith('storage_')){if(!storageLib)return{error:'lib/storage-federation.js not present'};
  try{const r=await storageLib.dispatchTool(getStorage(),name,a);
   audit('storage',name,chatId);return r;}
  catch(e){return{error:String(e.message||e),code:e.code||null};}}
 if(name.startsWith('security_subagent_')||name==='security_external_agents'){
  if(!secSubLib)return{error:'lib/security-subagents.js not present'};
  try{const engagement=storedEngagement();
   const orch=secSubLib.createOrchestrator({engagement,
    auditFile:path.join(chatDir(chatId),'security-subagents-audit.jsonl')});
   audit('security_subagent',name,chatId);
   if(name==='security_subagent_plan')
    return await orch.planEngagement({goal:String(a.goal||''),
     targets:Array.isArray(a.targets)?a.targets:undefined});
   if(name==='security_subagent_run'){
    const role=a.role||secSubLib.routeRole(a.task||'').role;
    return await orch.runSubagent(role,{task:a.task,target:a.target,
     title:a.title,findings:Array.isArray(a.findings)?a.findings:undefined,
     checklist:Array.isArray(a.checklist)?a.checklist:undefined});}
   if(name==='security_subagent_crew'){
    const tasks=(Array.isArray(a.tasks)?a.tasks:[]).slice(0,12).map(t=>
     typeof t==='string'?{task:t}:{task:t.task,role:t.role,target:t.target,
      title:t.title,findings:Array.isArray(t.findings)?t.findings:undefined});
    if(!tasks.length)return{error:'tasks[] required'};
    return await orch.runCrew(tasks);}
   if(name==='security_subagent_tournament'){
    // Stored engagement overrides anything the model supplied per-case.
    const cases=(Array.isArray(a.cases)?a.cases:[]).slice(0,20).map((c,i)=>({
     id:String(c.id||('case-'+(i+1))),task:String(c.task||'triage findings'),
     target:c.target,expected:Array.isArray(c.expected)?c.expected:[],
     findings:Array.isArray(c.findings)?c.findings:[],engagement}));
    if(!cases.length)return{error:'cases[] required (authorized lab cases)'};
    const mkCand=(id,roles)=>({id,run:async c=>{
      const o=secSubLib.createOrchestrator({engagement,
       auditFile:path.join(chatDir(chatId),'security-subagents-audit.jsonl')});
      const out=await o.runCrew(roles.map(role=>({role,task:c.task,
       target:c.target,findings:c.findings})));
      return{findings:out.board.findings};}});
    return await secSubLib.runTournament({cases,candidates:[
     mkCand('triage-only',['vuln-triage']),
     mkCand('planner+triage+report',['recon-planner','vuln-triage','report-writer'])]});}
   if(name==='security_external_agents'){
    if(a.agent)return secSubLib.describeExternalConnector(String(a.agent),
     {engagement,target:a.target||null,
      enabled:process.env.SECURITY_EXTERNAL_AGENTS==='1',
      isolatedSandbox:process.env.SECURITY_EXTERNAL_SANDBOX==='1'});
    return{agents:secSubLib.EXTERNAL_AGENTS,launches:false,
     note:'Research/gated-plan only. W Agent never launches external offensive agents; CAI/ARTEX pattern-only.'};}
  }catch(e){return{error:String(e.message||e),code:e.code||null};}}
 if(name.startsWith('zsecurity_')){if(!zsecLib)return{error:'lib/zsecurity.js not present'};
  try{const auditLog=secAudit(chatId,'zsecurity-audit.jsonl');
   audit('zsecurity',name,chatId);
   if(name==='zsecurity_catalog')return{counts:zsecLib.counts(),
    tools:zsecLib.listTools({q:a.q,category:a.category,risk:a.risk,course:a.course})};
   if(name==='zsecurity_install_guide')
    return zsecLib.installGuide(a.tool,{platform:a.platform||'kali',audit:auditLog});
   if(name==='zsecurity_learning_path')return{path:zsecLib.learningPath()};
   if(name==='zsecurity_plan')return await zsecLib.planTool(a.tool,{
    target:a.target,engagement:storedEngagement(),dryRun:a.dryRun!==false,
    approve:async()=>a.approved===true,audit:auditLog,
    localPath:a.localPath?chatPathArg(chatId,a.localPath):chatNs(chatId).workspace,
    iface:a.iface,ownNetworkAttested:a.ownNetworkAttested===true});
  }catch(e){return{error:String(e.message||e),code:e.code||null};}}
 if(name.startsWith('browser_fleet_')){if(!fleetLib)return{error:'lib/browser-fleet.js not present'};
  try{return await fleetLib.dispatchFleetTool(getFleet(),name,a,{chatId});}
  catch(e){return{error:String(e.message||e),code:e.code||null};}}
 if(name.startsWith('media_')){if(!mediaLib)return{error:'lib/media.js not present'};
  const args={...a};
  for(const k of['imagePath','maskPath','inputPath','audioPath'])
   if(args[k])args[k]=chatPathArg(chatId,args[k]);
  if(Array.isArray(args.inputs))args.inputs=args.inputs.map(x=>chatPathArg(chatId,x));
  try{const r=await mediaLib.executeTool(mediaClientFor(chatId),name,args);
   if(r&&r.path&&String(r.path).startsWith(chatDir(chatId))){
    r.path=path.relative(chatDir(chatId),r.path);
    r.url='/api/files/raw?chat='+encodeURIComponent(chatId)+'&path='+encodeURIComponent(r.path);}
   audit('media',name,chatId);return r;}
  catch(e){return{error:String(e.message||e),code:e.code||null,attempts:e.attempts||null};}}
 if(name.startsWith('terminal_')){if(!termLib)return{error:'lib/terminal.js not present'};
  try{return await termLib.dispatchTool(getTerm(),name,a,{chatId,actor:'agent'});}
  catch(e){return{error:String(e.message||e)};}}
 if(name.startsWith('voice_call_')){if(!voiceCallLib)return{error:'lib/voice-call.js not present'};
  try{const h=voiceCallLib.createToolHandlers(getCalls());
   if(!h[name])return{error:'unknown voice call tool '+name};
   return await h[name](a);}
  catch(e){return{error:String(e.message||e),code:e.code||null};}}
 if(name.startsWith('security_')){if(!secLib)return{error:'lib/security-agent.js not present'};
  try{
   if(name==='security_checklist')return{checklist:secLib.reconChecklist({phases:a.phases||null}),
    scanners:secLib.scannerStatus(),
    note:'Defensive/authorized only. Active scans need scope allowlist + written authorization + approval.'};
   if(name==='security_scan'){const dryRun=a.dryRun!==false;
    const scanner=secLib.SCANNERS[a.scanner];
    if(!scanner)return{error:'unknown scanner '+a.scanner,scanners:Object.keys(secLib.SCANNERS)};
    if(!dryRun&&scanner.risk==='active'&&a.approved!==true)
     return{error:'active scan needs explicit approval (approved:true after user approval)',approvalRequired:true};
    const localPath=scanner.needsTarget?undefined:
     chatPathArg(chatId,a.localPath||'workspace');
    const auditLog=new secLib.AuditLog({file:path.join(chatDir(chatId),'security-audit.jsonl')});
    const r=await secLib.runScan(a.scanner,a.target||'',{engagement:a.engagement||{},
     dryRun,localPath,audit:auditLog,approve:async()=>a.approved===true});
    audit('security_scan',a.scanner+' dryRun='+dryRun,chatId);return r;}
   if(name==='security_report'){const r=secLib.generateReport({title:a.title||'Security review',
     engagement:a.engagement||{},findings:Array.isArray(a.findings)?a.findings:[],
     checklist:secLib.reconChecklist()});
    let saved=null;
    if(a.save){saved='security-report.md';
     fs.writeFileSync(safeChatWs(chatId,saved),r.markdown);}
    return{...r,saved};}
  }catch(e){return{error:String(e.message||e),code:e.code||null};}}
 if(name.startsWith('reader_')){if(!readerLib)return{error:'lib/reader.js not present'};
  const args={...a};
  if(args.path)args.path=chatPathArg(chatId,args.path);
  try{return await readerLib.executeTool(name,args,{});}
  catch(e){return{error:String(e.message||e),code:e.code||null};}}
 if(['video_parse_ref','video_oembed','video_dossier','video_channel_feed'].includes(name)){
  if(!videoFeatLib)return{error:'lib/video-features.js not present'};
  try{return await videoFeatLib.createHandlers({fetchFn:fetch})[name](a);}
  catch(e){return{error:String(e.message||e),code:e.code||null,retryAfterSec:e.retryAfterSec||null};}}
 if(name.startsWith('film_')){if(!filmLib)return{error:'lib/film-studio.js not present'};
  try{const script=a.script||(a.path?fs.readFileSync(chatPathArg(chatId,a.path),'utf8'):null);
   if(!script)return{error:'script (DSL text) or path (chat workspace) required'};
   const film=filmLib.parseSceneScript(String(script).slice(0,50000));
   const bloodshot=!!secLib?.which?.('bloodshot');
   if(name==='film_parse')return{film,shots:filmLib.shotList(film),beats:filmLib.beatGrid(film)};
   if(name==='film_plan')return{plan:filmLib.renderPlan(film,{bloodshotAvailable:bloodshot,
     outputDir:'media/film'}),bloodshotAvailable:bloodshot};
   if(name==='film_export'){const out=filmLib.exportProjectLayout(film,String(script),
      {bloodshotAvailable:bloodshot,outputDir:'media/film'});
     const written=[];
     for(const[rel,content]of Object.entries(out.files)){
      const f=safeChatWs(chatId,'film/'+out.slug+'/'+rel);
      fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,content);
      written.push('film/'+out.slug+'/'+rel);}
     return{slug:out.slug,written,plan:out.plan};}
   if(name==='film_render'){const plan=filmLib.renderPlan(film,{bloodshotAvailable:bloodshot,
      outputDir:path.join(chatNs(chatId).media,'film')});
     if(a.dryRun!==false)return{dryRun:true,plan,
      note:'dry-run default; set dryRun:false (approval-gated) to execute'};
     const executor=argv=>new Promise((resolve,reject)=>{
      if(!['ffmpeg','bloodshot'].includes(argv[0]))return reject(new Error('executor allowlist: ffmpeg/bloodshot only'));
      execFile(argv[0],argv.slice(1),{timeout:300000,cwd:chatNs(chatId).workspace},
       (e,so,se)=>e?reject(new Error(argv[0]+' failed: '+esc(String(se||e.message),400)))
        :resolve({argv:argv[0],log:esc(String(se||so),500)}));});
     const r=await filmLib.executeRenderPlan(plan,{dryRun:false,
      mediaClient:mediaClientFor(chatId),executor});
     audit('film_render',film.title,chatId);return r;}
  }catch(e){return{error:String(e.message||e),code:e.code||null};}}
 return null;}
function v51Status(){return{
 fleet:!!fleetLib,media:!!mediaLib,terminal:!!termLib,voiceCall:!!voiceCallLib,
 voiceLocal:!!voiceLocalLib,security:!!secLib,film:!!filmLib,reader:!!readerLib,videoFeatures:!!videoFeatLib,
 terminalPty:termMgr?termMgr.ptyAvailable():(termLib?undefined:null),
 routing:routingMode(),tools51:V51_TOOLS.size,toolsRegistry:!!toolsRegLib,mascot:!!mascotLib,godEye:!!godEyeLib,
 storage:!!storageLib,securitySubagents:!!secSubLib,speed:!!speedLib,
 zsecurity:!!zsecLib,mascotAdvanced:!!mascotAdvLib};}
async function runToolV5(name,a={},ctx={}){const chatId=ctx.chatId||'default';
 const v51=await runToolV51(name,a,ctx);if(v51!==null)return v51;
 if(BROWSER_TOOLS.includes(name)){if(!browserLib)return{error:'lib/browser.js not present'};
  try{return await browserLib.dispatchTool(getBrowserMgr(),name,a,{chatId:chatIdSafe(chatId)});}
  catch(e){return{error:String(e.message),code:e.code||null,
   approvalRequired:e.code==='APPROVAL_REQUIRED'};}}
 switch(name){
  case 'plan_create':return createPlan(a.goal,chatId,{dryRun:a.dryRun});
  case 'plan_status':return{plan:readPlan(chatId)};
  case 'plan_update':{const p=readPlan(chatId);if(!p)return{error:'no plan'};
    if(Array.isArray(a.steps))p.steps=a.steps.slice(0,15).map(s=>({text:String(s.text||s).slice(0,200),
     status:s.status||'pending',tool:s.tool||null}));
    if(a.approved!=null)p.approved=!!a.approved;return{plan:writePlan(chatId,p)};}
  case 'checkpoint_resume':{try{return{checkpoint:JSON.parse(fs.readFileSync(
     path.join(chatNs(chatId).plan,'checkpoint.json'),'utf8'))};}
    catch{return{error:'no checkpoint for this chat'};}}
  case 'subagent_board':return{subagents:state.subagents.filter(s=>s.chatId===chatIdSafe(chatId)).slice(0,30),
    all:state.subagents.slice(0,10)};
  case 'memory_search_v5':return memorySearchV5(a.query,chatId,a.scope||'chat');
  case 'skill_create':{const ns=chatNs(chatId);const id=String(a.name).toLowerCase()
     .replace(/[^a-z0-9_-]/g,'-').slice(0,40);
    fs.writeFileSync(path.join(ns.skills,id+'.md'),String(a.prompt).slice(0,4000));
    audit('skill_create',id,chatId);return{skill:id,saved:true};}
  case 'skill_list':{const ns=chatNs(chatId);
    return{chatSkills:fs.readdirSync(ns.skills),plugins:state.plugins.filter(p=>p.type==='prompt')
     .map(p=>({name:p.name,enabled:p.enabled}))};}
  case 'hook_list':return{hooks:state.hooks};
  case 'code_task':{const d=await gh(`/repos/${a.repo}/git/trees/HEAD?recursive=1`);
    const map=d.tree?repoMapV5(d.tree,a.repo):d;let proposal=null;
    if(a.path&&a.newContent)proposal=await diffProposeV5(a,chatId);
    return{goal:a.goal||null,repoMap:map,proposal,
     prFlow:['1 repo-map (done)','2 diff_propose (done if path+newContent)',
      '3 approve diff_apply on a branch','4 github_create_branch (approval)',
      '5 github_create_pr (approval)']}; }
  case 'diff_apply':return diffApplyV5(a,chatId);
  case 'media_routes':return mediaRoutes(a.kind||'image');
  case 'video_generate':return mediaGenerate('video',a.prompt,chatId);
  case 'voice_tts':return voiceTts(a.text,chatId,a);
  case 'voice_stt':return voiceStt(a,chatId);
  case 'voice_clone':return voiceClone(a,chatId);
  case 'voice_status':return voiceStatus();
  case 'media_ffmpeg':return mediaFfmpeg(a,chatId);
  case 'browser_extract':return browserOpenV5(a.url,chatId,{real:a.real,screenshot:a.screenshot});
  case 'schedule_delete':{const before=state.schedules.length;
    state.schedules=state.schedules.filter(j=>j.id!==a.id);saveState();
    return{deleted:before-state.schedules.length};}
  case 'feature_checklist':return featurePayload();
  case 'isolation_test':return isolationTest();
  case 'quota':return quotaData();
  default:return null;}}
/* --- voice stack: Deepgram / ElevenLabs / Cartesia / Groq Whisper, env-only --- */
function voiceStatus(){const vl=getVoiceLocal();
 return{
 deepgram:!!process.env.DEEPGRAM_API_KEY,elevenlabs:!!process.env.ELEVENLABS_API_KEY,
 cartesia:!!process.env.CARTESIA_API_KEY,groqWhisper:!!process.env.GROQ_API_KEY,
 customTts:!!process.env.MEDIA_TTS_BASE_URL,customStt:!!process.env.MEDIA_STT_BASE_URL,
 local:vl?vl.status():null,
 note:'local Kokoro/Piper/Whisper first when configured (no filter/quota); hosted keys env-only; browser TTS/STT always available client-side'};}
async function voiceTts(text,chatId,opts={}){const t=String(text||'').slice(0,2000);
 const errors=[];const save=async(buf,ext,provider)=>{const name='media/tts-'+uid()+ext;
  fs.writeFileSync(path.join(chatDir(chatId),name),buf);
  return{provider,audioPath:name,bytes:buf.length,errors};};
 const vl=getVoiceLocal();
 if(vl&&opts.provider!=='hosted'&&vl.status().tts.some(x=>x.configured)){
  try{const r=await vl.tts({text:t,profile:opts.profile||opts.voiceProfile,
    voice:opts.localVoice,provider:['kokoro','piper','qwen3'].includes(opts.provider)?opts.provider:undefined});
   return save(r.audio,'.'+(r.format||'mp3'),'local:'+r.provider);}
  catch(e){errors.push('local: '+String(e.message));}}
 if(process.env.DEEPGRAM_API_KEY){try{
   const r=await fetch('https://api.deepgram.com/v1/speak?model='+
    (process.env.DEEPGRAM_TTS_MODEL||'aura-2-thalia-en'),{method:'POST',
    headers:{Authorization:'Token '+process.env.DEEPGRAM_API_KEY,'Content-Type':'application/json'},
    body:JSON.stringify({text:t})});
   if(!r.ok)throw new Error('Deepgram '+r.status);
   return save(Buffer.from(await r.arrayBuffer()),'.mp3','Deepgram Aura');}
  catch(e){errors.push(String(e.message));}}
 if(process.env.CARTESIA_API_KEY&&process.env.CARTESIA_VOICE_ID){try{
   const r=await fetch('https://api.cartesia.ai/tts/bytes',{method:'POST',
    headers:{'X-API-Key':process.env.CARTESIA_API_KEY,'Cartesia-Version':'2024-06-10',
     'Content-Type':'application/json'},
    body:JSON.stringify({transcript:t,model_id:process.env.CARTESIA_MODEL||'sonic-2',
     voice:{mode:'id',id:process.env.CARTESIA_VOICE_ID},
     output_format:{container:'mp3',sample_rate:44100,bit_rate:128000}})});
   if(!r.ok)throw new Error('Cartesia '+r.status);
   return save(Buffer.from(await r.arrayBuffer()),'.mp3','Cartesia');}
  catch(e){errors.push(String(e.message));}}
 if(process.env.ELEVENLABS_API_KEY){try{
   const vid=process.env.ELEVENLABS_VOICE_ID||'21m00Tcm4TlvDq8ikWAM';
   const r=await fetch('https://api.elevenlabs.io/v1/text-to-speech/'+vid,
    {method:'POST',headers:{'xi-api-key':process.env.ELEVENLABS_API_KEY,'Content-Type':'application/json'},
     body:JSON.stringify({text:t,model_id:process.env.ELEVENLABS_MODEL||'eleven_multilingual_v2'})});
   if(!r.ok)throw new Error('ElevenLabs '+r.status);
   return save(Buffer.from(await r.arrayBuffer()),'.mp3','ElevenLabs');}
  catch(e){errors.push(String(e.message));}}
 if(process.env.MEDIA_TTS_BASE_URL){const r=await mediaGenerate('voice',t,chatId);
  if(!r.error)return{...r,errors};}
 return{configured:false,fallback:'browser speechSynthesis (client)',status:voiceStatus(),errors,
  setup:'Set ELEVENLABS_API_KEY / CARTESIA_API_KEY+CARTESIA_VOICE_ID / DEEPGRAM_API_KEY env'};}
async function voiceStt(a,chatId){const errors=[];let buf=null,mime=a.mime||'audio/mpeg';
 if(a.path){const f=safeChatWs(chatId,a.path);if(!fs.existsSync(f))return{error:'audio file not in chat workspace'};
  buf=fs.readFileSync(f);}
 else if(a.base64)buf=Buffer.from(String(a.base64).replace(/^data:[^,]+,/,'') ,'base64');
 else return{error:'path (chat workspace) or base64 required'};
 const vl=getVoiceLocal();
 if(vl&&a.provider!=='hosted'&&vl.status().stt.some(x=>x.configured)){
  try{const r=await vl.stt({audio:buf,mime,language:a.language});
   return{provider:'local:'+r.provider,text:r.text,errors};}
  catch(e){errors.push('local: '+String(e.message));}}
 if(process.env.GROQ_API_KEY){try{const fd=new FormData();
   fd.append('file',new Blob([buf],{type:mime}),'audio.mp3');
   fd.append('model',process.env.GROQ_WHISPER_MODEL||'whisper-large-v3-turbo');
   const r=await fetch('https://api.groq.com/openai/v1/audio/transcriptions',
    {method:'POST',headers:{Authorization:'Bearer '+process.env.GROQ_API_KEY},body:fd});
   const d=await r.json();if(!r.ok)throw new Error('Groq Whisper '+r.status);
   return{provider:'Groq Whisper (STT only; Groq LLM stays quarantined)',text:d.text,errors};}
  catch(e){errors.push(String(e.message));}}
 if(process.env.DEEPGRAM_API_KEY){try{
   const r=await fetch('https://api.deepgram.com/v1/listen?model='+
    (process.env.DEEPGRAM_STT_MODEL||'nova-3')+'&smart_format=true',{method:'POST',
    headers:{Authorization:'Token '+process.env.DEEPGRAM_API_KEY,'Content-Type':mime},body:buf});
   const d=await r.json();if(!r.ok)throw new Error('Deepgram STT '+r.status);
   return{provider:'Deepgram',text:d.results?.channels?.[0]?.alternatives?.[0]?.transcript||'',errors};}
  catch(e){errors.push(String(e.message));}}
 return{configured:false,fallback:'browser SpeechRecognition (client)',status:voiceStatus(),errors,
  setup:'Set GROQ_API_KEY (Whisper) or DEEPGRAM_API_KEY env'};}
async function voiceClone(a,chatId){ // approval-gated via WRITE_TOOLS
 if(!process.env.ELEVENLABS_API_KEY)return{configured:false,
  setup:'Set ELEVENLABS_API_KEY; cloning needs your own voice sample + consent'};
 return{configured:true,note:'Clone request recorded for '+String(a.name||'voice')+
  '; upload sample via ElevenLabs dashboard/API with consent, set ELEVENLABS_VOICE_ID env. No clone created automatically.'};}
async function searchV5(q,chatId){if(process.env.TAVILY_API_KEY){try{
 const r=await jfetch('https://api.tavily.com/search',{method:'POST',
  headers:{'Content-Type':'application/json',
   Authorization:'Bearer '+process.env.TAVILY_API_KEY},
  body:JSON.stringify({query:String(q),max_results:8,search_depth:'basic'})},20000);
 if(r.ok&&r.data.results){const out=r.data.results.map(x=>({title:x.title,url:x.url,
   snippet:esc(x.content,300)}));
  chatLinks.set(chatIdSafe(chatId),out.map(o=>({url:o.url,text:o.title})));
  return{engine:'Tavily',query:q,results:out.map((o,i)=>({index:i,...o}))};}}catch{}}
 const d=await browserSearch(q,chatId);return{engine:'DuckDuckGo',...d};}

/* ===== http ===== */
/* v5.4 UI: shell in public/index.html + public/css/app.css + public/js/*.js
   (own mascot in public/js/mascot.js; legacy mascot snippets no longer injected). */
const INDEX=fs.readFileSync(path.join(__dirname,'public','index.html'),'utf8');
const STATIC_MIME={'.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
 '.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp',
 '.ico':'image/x-icon','.json':'application/json','.woff2':'font/woff2'};
function serveStatic(res,pathname){ // /css/* and /js/* from public/, traversal-guarded
  const rel=decodeURIComponent(pathname).replace(/^\/+/, '');
  const base=path.join(__dirname,'public');
  const f=path.resolve(base,rel);
  if(!f.startsWith(base+path.sep))return send(res,403,{error:'forbidden'});
  const mime=STATIC_MIME[path.extname(f).toLowerCase()];
  if(!mime)return send(res,404,{error:'not found'});
  try{const st=fs.statSync(f);if(!st.isFile())return send(res,404,{error:'not found'});
   return send(res,200,fs.readFileSync(f),mime,
    {'Cache-Control':'public, max-age=3600'});}
  catch{return send(res,404,{error:'not found'});}}
const MANIFEST=JSON.stringify({name:'W Agent by Muhammed Wali',short_name:'W Agent',
  start_url:'/',display:'standalone',background_color:'#070812',theme_color:'#0b0e1e',
  icons:[{src:'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect width=%22100%22 height=%22100%22 rx=%2222%22 fill=%22%230b0e1e%22/><text x=%2250%22 y=%2268%22 font-size=%2260%22 text-anchor=%22middle%22 fill=%22%2300e5ff%22 font-family=%22sans-serif%22 font-weight=%22bold%22>W</text></svg>',sizes:'any',type:'image/svg+xml'}]});
const SW=`self.addEventListener('fetch',e=>{if(e.request.method==='GET'&&new URL(e.request.url).pathname==='/')
 e.respondWith(fetch(e.request).catch(()=>caches.match('/')));});
self.addEventListener('install',e=>e.waitUntil(caches.open('w-agent-v5.4').then(c=>c.add('/'))));`;
function send(res,code,body,type='application/json',extra={}){
  res.writeHead(code,{'Content-Type':type,'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
   'Referrer-Policy':'no-referrer','Cache-Control':'no-store',
   'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:",...extra});
  res.end(typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body));}
function session(req){const m=/(?:^|;\s*)wagent=([^;]+)/.exec(req.headers.cookie||'');
  const s=m&&verify(decodeURIComponent(m[1]));
  return s&&['owner','user','guest'].includes(s.role)?s:null;}
const ownerExists=()=>!!PASSWORD||!!state.ownerAuth||
  Object.values(state.users||{}).some(u=>u.role==='owner');
const GUEST_DAILY_CAP=()=>{const n=Number(process.env.GUEST_DAILY_CAP);
  return Number.isFinite(n)?n:20;};
const guestDayCount=new Map(); // ip+date -> messages today (in-memory)
function guestAllowed(ip){const cap=GUEST_DAILY_CAP();if(cap<=0)return{ok:false,cap,used:0};
  const key=ip+'|'+new Date().toISOString().slice(0,10);
  const used=guestDayCount.get(key)||0;
  if(used>=cap)return{ok:false,cap,used};
  guestDayCount.set(key,used+1);return{ok:true,cap,used:used+1};}
function readBody(req,limit=8e6){return new Promise((resolve,reject)=>{let d='';
  req.on('data',c=>{d+=c;if(d.length>limit)req.destroy();});
  req.on('end',()=>{try{resolve(d?JSON.parse(d):{});}catch{resolve({});}});req.on('error',reject);});}
const providersPayload=()=>({routing:routingPayload(),
 providers:allProviders().map(p=>({id:p.id,name:p.name,models:p.models,
  configured:!!p.key,uncensored:p.uncensored,quarantined:!!p.quarantined,free:p.free,
  tier:p.tier||'B',power_rank:p.power_rank||null,signup_priority:p.signup_priority||null,
  signup:p.signup,caveat:p.caveat||null,health:health[p.id]||null})),
  tools:{github:!!GH(),render:!!RENDER_KEY(),browser:true,code:true},connectors:connectorStatus(),defaultSystem:DEFAULT_SYSTEM});

const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x');
  const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  try{
    if(url.pathname==='/healthz')return send(res,200,{ok:true,service:'w-agent',version:VERSION,
      providers:allConfigured().map(p=>p.id),catalog:CATALOG.length,github:!!GH(),render:!!RENDER_KEY(),
      connectors:connectorStatus().filter(c=>c.connected).map(c=>c.id),mode:MODE,
      browser:{chromium:!!chromePath(),lib:!!browserLib},features:FEATURE_CHECKLIST.length,
      tools:TOOLS.length,v51:v51Status(),routing:routingMode(),realtime:rt?rt.stats():null,memoryMB:Math.round(process.memoryUsage().rss/1048576)});
    if(url.pathname==='/'&&req.method==='GET')return send(res,200,INDEX,'text/html; charset=utf-8');
    if(req.method==='GET'&&(url.pathname.startsWith('/css/')||url.pathname.startsWith('/js/')))
      return serveStatic(res,url.pathname);
    if(url.pathname==='/realtime-client.js')return send(res,200,rtSnippet,'text/javascript');
    if(url.pathname==='/terminal-client.js')return send(res,200,termLib?termLib.CLIENT_SNIPPET:'/* terminal lib missing */','text/javascript');
    if(url.pathname==='/voice-call-client.js')return send(res,200,voiceCallLib?voiceCallLib.CLIENT_SNIPPET:'/* voice-call lib missing */','text/javascript');
    if(url.pathname==='/god-eye-client.js')return send(res,200,godEyeLib?godEyeLib.CLIENT_SNIPPET:'/* god-eye lib missing */','text/javascript');
    if(url.pathname==='/tools-client.js')return send(res,200,toolsRegLib?toolsRegLib.CLIENT_SNIPPET:'/* tools-registry lib missing */','text/javascript');
    if(url.pathname==='/storage-client.js')return send(res,200,storageLib?storageLib.CLIENT_SNIPPET:'/* storage lib missing */','text/javascript');
    if(url.pathname.startsWith('/storage/')){
      if(!storageLib)return send(res,503,{error:'lib/storage-federation.js not present'});
      // Behind owner auth: dashboard/backends/stream (Range) all require login.
      return getStorage().httpHandler({authorize:r=>{const x=session(r);return!!x&&x.role==='owner';}})(req,res);}
    if(url.pathname.startsWith('/vendor/')){const vend={'/vendor/xterm.js':['@xterm/xterm/lib/xterm.js','text/javascript'],
      '/vendor/xterm.css':['@xterm/xterm/css/xterm.css','text/css'],
      '/vendor/addon-fit.js':['@xterm/addon-fit/lib/addon-fit.js','text/javascript']}[url.pathname];
     if(!vend)return send(res,404,{error:'not found'});
     try{return send(res,200,fs.readFileSync(path.join(__dirname,'node_modules',vend[0])),vend[1]);}
     catch{return send(res,404,'/* vendor file not installed (npm ci) */',vend[1]);}}
    if(url.pathname==='/manifest.webmanifest')return send(res,200,MANIFEST,'application/manifest+json');
    if(url.pathname==='/sw.js')return send(res,200,SW,'text/javascript');
    const setSession=(res,role,username,expMs)=>{const tok=sign({role,username:username||null,
        sid:crypto.randomBytes(8).toString('hex'),exp:Date.now()+(expMs||7*24*3600*1000)});
      return send(res,200,{ok:true,role,username:username||null},'application/json',{'Set-Cookie':
        `wagent=${encodeURIComponent(tok)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor((expMs||604800000)/1000)}${process.env.NODE_ENV==='production'?'; Secure':''}`});};
    if(url.pathname==='/api/auth/status'&&req.method==='GET'){const x=session(req);
      return send(res,200,{needsSetup:!ownerExists(),envPassword:!!PASSWORD,
        guestEnabled:GUEST_DAILY_CAP()>0,guestDailyCap:GUEST_DAILY_CAP(),
        loggedIn:!!x,role:x?x.role:null,username:x?x.username:null,version:VERSION,
        providers:allConfigured().map(p=>p.id)});}
    if(url.pathname==='/api/signup'&&req.method==='POST'){
      if(!rateOk(ip,'signup',5,15*60*1000))return send(res,429,{error:'too many sign-up attempts — wait and retry'});
      const{username,password}=await readBody(req);
      const un=String(username||'').trim().toLowerCase();
      if(!/^[a-z0-9_.-]{3,24}$/.test(un))
        return send(res,400,{error:'username must be 3-24 chars: letters, numbers, _ . -'});
      if(!password||String(password).length<8)
        return send(res,400,{error:'password must be at least 8 characters'});
      if(state.users[un])return send(res,409,{error:'username already taken — log in instead'});
      const role=ownerExists()?'user':'owner';
      state.users[un]={...hashPassword(password),role,at:Date.now()};
      if(role==='owner'){state.ownerAuth=state.users[un];
        deriveSecretFromHash(state.users[un].hash);}
      saveState();audit('signup',un+' ('+role+')','default');
      return setSession(res,role,un);}
    if(url.pathname==='/api/setup'&&req.method==='POST'){
      // First-run owner creation (alias of sign-up when no owner exists yet).
      if(!rateOk(ip,'setup',5,15*60*1000))return send(res,429,{error:'too many attempts — wait and retry'});
      if(ownerExists())return send(res,409,{error:'owner already set up — log in instead'});
      const{username,password}=await readBody(req);
      const un=(String(username||'wali').trim().toLowerCase()||'wali');
      if(!/^[a-z0-9_.-]{3,24}$/.test(un))return send(res,400,{error:'invalid username'});
      if(!password||String(password).length<8)
        return send(res,400,{error:'password must be at least 8 characters'});
      state.users[un]={...hashPassword(password),role:'owner',at:Date.now()};
      state.ownerAuth=state.users[un];saveState();
      deriveSecretFromHash(state.ownerAuth.hash);
      audit('owner_setup','first-run owner created: '+un,'default');
      return setSession(res,'owner',un);}
    if(url.pathname==='/api/login'&&req.method==='POST'){
      if(!rateOk(ip,'login',10,15*60*1000))return send(res,429,{error:'too many attempts — wait 15 minutes and retry'});
      const{username,password}=await readBody(req);
      const un=String(username||'').trim().toLowerCase();
      if(PASSWORD&&(!un||un==='owner'||un==='wali')){
        if(!crypto.timingSafeEqual(sha(password||''),sha(PASSWORD)))
          return send(res,401,{error:'wrong password'});
        return setSession(res,'owner',un||'wali');}
      const rec=un?state.users[un]:null;
      if(rec&&verifyPassword(password,rec))return setSession(res,rec.role,un);
      if(!un&&state.ownerAuth&&verifyPassword(password,state.ownerAuth))
        return setSession(res,'owner','wali');
      if(!ownerExists())
        return send(res,503,{error:'No account yet — sign up first (first account becomes owner)',needsSetup:true});
      return send(res,401,{error:'wrong username or password'});}
    if(url.pathname==='/api/guest'&&req.method==='POST'){
      if(GUEST_DAILY_CAP()<=0)return send(res,403,{error:'guest mode is disabled on this server'});
      if(!rateOk(ip,'guest',10,60*60*1000))return send(res,429,{error:'too many guest sessions — sign up or wait'});
      return setSession(res,'guest',null,2*3600*1000);}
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
      const sess=session(req);if(!sess)return send(res,401,{error:'login required — sign up, log in, or continue as guest'});
      if(sess.role!=='owner'){
        const guestOk=(url.pathname==='/api/chat'||url.pathname==='/api/chat/stream')&&req.method==='POST'
          ||url.pathname==='/api/providers'&&req.method==='GET';
        const userOk=guestOk||url.pathname.startsWith('/api/chats');
        if(sess.role==='guest'&&!guestOk)
          return send(res,403,{error:'Guest temporary chat only — sign up to save chats and unlock tools/computer',guest:true});
        if(sess.role==='user'&&!userOk)
          return send(res,403,{error:'Owner-only area — your account has saved chats; agent tools/computer belong to the owner',user:true});}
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
      if(url.pathname==='/api/export'&&req.method==='GET'){
        const{ownerAuth:_oa,users:_us,...exportState}=state;
        return send(res,200,{state:exportState,memory:fs.existsSync(path.join(WS,'memory.md'))?
          fs.readFileSync(path.join(WS,'memory.md'),'utf8'):'',exportedAt:new Date().toISOString(),
          note:'secrets/vault NOT exported'},
          'application/json',{'Content-Disposition':'attachment; filename="w-agent-export.json"'});}
      if(url.pathname==='/api/import'&&req.method==='POST'){const b=await readBody(req);
        if(b.state){const{ownerAuth:_oa2,users:_us2,...imp}=b.state;state={...state,...imp};saveState();}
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
        return send(res,200,{version:VERSION,db:dbStatus,v51:v51Status(),routing:routingPayload(),
          providers:providersPayload().providers,connectors:connectorStatus(),
          plugins:state.plugins.map(({code,...x})=>x),gallery:PLUGIN_GALLERY,
          mcpServers:mcpServers().map(x=>({name:x.name,url:x.url,hasKey:!!x.apiKey})),
          restApis:restApis().map(x=>({name:x.name,baseUrl:x.baseUrl,hasKey:!!x.apiKey})),
          packages:[{name:'node',version:process.version,license:'MIT'},...pkgStatus()]});
      if(url.pathname==='/api/providers/test'&&req.method==='POST'){const b=await readBody(req);
        const p=PROVIDERS.find(x=>x.id===b.provider);
        if(!p)return send(res,404,{error:'provider not found'});
        if(!p.key)return send(res,200,{ok:false,error:'no key set'});
        try{const m=await callModel(p,p.models[0],
          [{role:'user',content:'Reply with exactly: OK'}],false,null,0);
          return send(res,200,{ok:true,provider:p.name,model:p.models[0],
            reply:esc(m.content,100)});}
        catch(e){return send(res,200,{ok:false,provider:p.name,error:String(e.message).slice(0,300)});}}
      if(url.pathname==='/api/catalog'&&req.method==='GET')return send(res,200,catalogPayload());
      if(url.pathname==='/api/catalog/key'&&req.method==='POST'){const b=await readBody(req);
        if(!CATALOG.some(c=>c.id===b.provider))return send(res,404,{error:'catalog provider not found'});
        if(b.key)vaultSet('provider_'+b.provider,{key:String(b.key)});else vaultDel('provider_'+b.provider);
        return send(res,200,{ok:true,catalog:catalogPayload()});}
      if(url.pathname==='/api/dashboard')return send(res,200,dashboardData());
      if(url.pathname==='/api/eval'&&req.method==='POST'){const b=await readBody(req);return send(res,200,await runEvalV5(b));}
      const chatPrefix=sess.role==='user'?'u_'+chatIdSafe(sess.username)+'_':'';
      if(url.pathname==='/api/chats'&&req.method==='GET')
        return send(res,200,{chats:Object.entries(state.chatsMeta)
          .filter(([id])=>chatPrefix?id.startsWith(chatPrefix):!id.startsWith('u_'))
          .map(([id,m])=>({id:chatPrefix?id.slice(chatPrefix.length):id,...m,
            messages:(state.chatMessages[id]||[]).length}))
          .sort((a,b)=>(b.at||0)-(a.at||0))});
      if(url.pathname==='/api/chats'&&req.method==='POST'){const b=await readBody(req);
        const id=chatPrefix+chatIdSafe(b.id||uid());chatDir(id);
        if(!state.chatsMeta[id])state.chatsMeta[id]={title:String(b.title||'New chat').slice(0,80),
          at:Date.now(),isolation:'container-lite: own workspace/memory/plan/links/sandbox cwd'};
        else if(b.title)state.chatsMeta[id].title=String(b.title).slice(0,80);
        state.chatMessages[id]=state.chatMessages[id]||[];
        saveState();return send(res,200,{ok:true,id:chatPrefix?id.slice(chatPrefix.length):id,chat:{id:chatPrefix?id.slice(chatPrefix.length):id,...state.chatsMeta[id]}});}
      if(url.pathname.startsWith('/api/chats/')){
        const parts=url.pathname.split('/');const id=chatPrefix+chatIdSafe(parts[3]);
        if(parts[4]==='messages'&&req.method==='GET')
          return send(res,200,{id,messages:state.chatMessages[id]||[]});
        if(parts[4]==='messages'&&(req.method==='PUT'||req.method==='POST')){
          const b=await readBody(req);
          const msgs=(Array.isArray(b.messages)?b.messages:[]).slice(-200)
            .filter(m=>m&&['user','assistant'].includes(m.role))
            .map(m=>({role:m.role,at:Number(m.at)||Date.now(),
              content:Array.isArray(m.content)
                ?m.content.slice(0,4).map(c=>c&&c.type==='image_url'
                  ?{type:'image_url',image_url:{url:String(c.image_url?.url||'').slice(0,400000)}}
                  :{type:'text',text:esc(c&&c.text,20000)})
                :esc(m.content,40000)}));
          state.chatMessages[id]=msgs;
          if(!state.chatsMeta[id])state.chatsMeta[id]={title:'New chat',at:Date.now()};
          state.chatsMeta[id].at=Date.now();saveState();
          return send(res,200,{ok:true,id,count:msgs.length});}
        if(req.method==='PATCH'){const b=await readBody(req);
          if(!state.chatsMeta[id])return send(res,404,{error:'chat not found'});
          if(b.title)state.chatsMeta[id].title=String(b.title).slice(0,80);
          saveState();return send(res,200,{ok:true,chat:{id,...state.chatsMeta[id]}});}
        if(req.method==='DELETE'){delete state.chatsMeta[id];delete state.chatMessages[id];
          saveState();return send(res,200,{ok:true,id});}
        return send(res,404,{error:'not found'});}
      if(url.pathname==='/api/providers'){
        if(sess.role!=='owner')return send(res,200,{role:sess.role,username:sess.username,
          providers:allProviders().map(p=>({id:p.id,name:p.name,models:p.models,
            configured:!!p.key,uncensored:p.uncensored})),
          defaultSystem:'You are W Agent by Muhammed Wali, a helpful AI assistant.'});
        return send(res,200,providersPayload());}
      if(url.pathname==='/api/files'&&req.method==='GET')
        return send(res,200,await runTool('file_list',{},{chatId:url.searchParams.get('chat')||'default'}));
      if(url.pathname==='/api/files/raw'&&req.method==='GET'){
        const f=safeChatWs(url.searchParams.get('chat')||'default',url.searchParams.get('path')||'');
        if(!fs.existsSync(f)||!fs.statSync(f).isFile())return send(res,404,{error:'file not found'});
        const ext=path.extname(f).toLowerCase();
        const mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
         '.gif':'image/gif','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg',
         '.wav':'audio/wav','.md':'text/markdown','.txt':'text/plain','.json':'application/json'}[ext]
         ||'application/octet-stream';
        return send(res,200,fs.readFileSync(f),mime);}
      if(url.pathname==='/api/files/download')
        return send(res,200,zipWorkspace(),'application/zip',
          {'Content-Disposition':'attachment; filename="w-agent-workspace.zip"'});
      if(url.pathname==='/api/reminders')return send(res,200,{reminders});
      if((url.pathname==='/api/chat'||url.pathname==='/api/chat/stream')&&req.method==='POST'){
        const isGuest=sess.role==='guest',isUser=sess.role==='user';
        if(!rateOk(ip,'chat',isGuest?10:60,60*1000))
          return send(res,429,{error:isGuest?'Guest rate limit — wait a minute, or sign up for full access':'rate limited'});
        let guestQuota=null;
        if(isGuest){guestQuota=guestAllowed(ip);
          if(!guestQuota.ok)return send(res,429,{error:'Daily guest limit reached ('+guestQuota.cap+
            ' messages/day). Sign up free to keep chatting and save your chats.',guest:true});}
        const b=await readBody(req);
        const history=(Array.isArray(b.messages)?b.messages.slice(isGuest?-10:-40):[])
          .filter(m=>['user','assistant'].includes(m.role))
          .map(m=>({role:m.role,content:Array.isArray(m.content)&&!isGuest?m.content
            :esc(Array.isArray(m.content)?(m.content.find(c=>c.type==='text')?.text||''):m.content,isGuest?4000:12000)}));
        if(!history.length||history[history.length-1].role!=='user')
          return send(res,400,{error:'send a user message'});
        const skillPrompts=sess.role==='owner'?state.plugins.filter(x=>x.type==='prompt'&&x.enabled)
          .map(x=>'[Skill: '+x.name+'] '+x.prompt).join('\n'):'';
        const system=isGuest?'You are W Agent by Muhammed Wali, a helpful AI assistant in temporary guest chat. Answer directly and concisely. You have no tools, files or memory in guest mode; if asked to do agent tasks, explain signing up unlocks the full agent.'
          :isUser?'You are W Agent by Muhammed Wali, a helpful AI assistant. Answer directly. Agent tools/computer are owner-only; saved chats are available.'
          :esc((b.system||DEFAULT_SYSTEM)+(skillPrompts?'\n'+skillPrompts:''),6000);
        const msgs=[{role:'system',content:system},...history];
        const chatId=isGuest?'guest-'+chatIdSafe(sess.sid)
          :(isUser?'u_'+chatIdSafe(sess.username)+'_':'')+chatIdSafe(b.chatId||'default');
        if(!isGuest){chatDir(chatId);
          if(!state.chatsMeta[chatId]){state.chatsMeta[chatId]={title:'New chat',at:Date.now()};saveState();}}
        const opts={sid:sess.sid,chatId,noTools:isGuest||isUser,ephemeral:isGuest,
          reflect:sess.role==='owner'&&!!b.reflect,planner:sess.role==='owner'&&!!b.planner,
          maxSteps:isGuest||isUser?1:b.maxSteps,temperature:b.temperature,
          routingMode:b.routingMode,stream:url.pathname.endsWith('/stream'),
          hedge:sess.role==='owner'&&b.hedge===true,cache:b.cache};
        if(!opts.stream){const events=[];
          const out=await agentLoop(msgs,b.provider,b.model,e=>{events.push(e);rtChat(chatId,e.type,e);},opts);
          return send(res,200,{...out,events});}
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store',
          'X-Accel-Buffering':'no'});
        const emit=e=>{res.write('data: '+JSON.stringify(e)+'\n\n');if(sess.role==='owner')rtChat(chatId,e.type,e);};
        try{const out=await agentLoop(msgs,b.provider,b.model,emit,opts);
          emit({type:'done',...out,...(guestQuota?{guest:{used:guestQuota.used,cap:guestQuota.cap}}:{})});}
        catch(e){emit({type:'error',error:String(e.message).slice(0,500)});}
        return res.end();}
      if(url.pathname==='/api/approve'&&req.method==='POST'){
        const b=await readBody(req);const pend=verify(b.token||'');
        if(!pend||pend.sid!==sess.sid||(!needsApprovalTool(pend.tool,pend.args)&&!CODE_TOOLS.has(pend.tool)))
          return send(res,400,{error:'invalid or expired approval'});
        const events=[];let result;
        if(b.approved){audit('approval_granted',pend.tool,pend.chatId);if(CODE_TOOLS.has(pend.tool))codeApprovedSessions.add(sess.sid+':'+chatIdSafe(pend.chatId));
          result=await runTool(pend.tool,pend.args,{chatId:pend.chatId});
          events.push({type:'tool',tool:pend.tool,args:pend.args,result});}
        else{result={declined:true};events.push({type:'declined',tool:pend.tool});}
        const msgs=[...pend.messages,{role:'tool',tool_call_id:pend.callId,
          content:esc(JSON.stringify(result))}];
        const out=await agentLoop(msgs,pend.prefProvider,pend.prefModel,e=>events.push(e),
          {sid:sess.sid,chatId:pend.chatId});
        return send(res,200,{...out,events});}
      if(url.pathname==='/api/features'&&req.method==='GET')return send(res,200,featurePayload());
      if(url.pathname==='/api/traces'&&req.method==='GET')
        return send(res,200,{spans:state.spans.slice(-200).reverse(),audit:state.audit.slice(0,50)});
      if(url.pathname==='/api/quota'&&req.method==='GET')return send(res,200,quotaData());
      if(url.pathname==='/api/subagents'&&req.method==='GET')
        return send(res,200,{subagents:state.subagents.slice(0,50)});
      if(url.pathname==='/api/subagents'&&req.method==='POST'){const b=await readBody(req);
        return send(res,200,await spawnSubagents(b.tasks,b.chatId||'default',
          {synthesize:b.synthesize!==false,provider:b.provider}));}
      if(url.pathname==='/api/eval/history'&&req.method==='GET')
        return send(res,200,{runs:state.evalRuns});
      if(url.pathname==='/api/plan'&&req.method==='GET')
        return send(res,200,{plan:readPlan(url.searchParams.get('chat')||'default')});
      if(url.pathname==='/api/plan'&&req.method==='POST'){const b=await readBody(req);
        return send(res,200,{plan:await createPlan(b.goal,b.chatId||'default',
          {dryRun:b.dryRun,provider:b.provider})});}
      if(url.pathname==='/api/plan'&&req.method==='PATCH'){const b=await readBody(req);
        return send(res,200,await runTool('plan_update',b,{chatId:b.chatId||'default'}));}
      if(url.pathname==='/api/memory/search'&&req.method==='POST'){const b=await readBody(req);
        return send(res,200,await memorySearchV5(b.query,b.chatId||'default',b.scope||'chat'));}
      if(url.pathname==='/api/isolation-test'&&req.method==='POST')
        return send(res,200,await isolationTest());
      if(url.pathname==='/api/schedules'&&req.method==='GET')
        return send(res,200,{schedules:state.schedules,mode:MODE});
      if(url.pathname==='/api/schedules'&&req.method==='POST'){const b=await readBody(req);
        return send(res,200,scheduleAddV5(b,b.chatId||'default'));}
      if(url.pathname.startsWith('/api/schedules/')&&req.method==='DELETE')
        return send(res,200,await runTool('schedule_delete',
          {id:url.pathname.split('/')[3]},{chatId:'default'}));
      if(url.pathname==='/api/media/routes'&&req.method==='GET')
        return send(res,200,mediaRoutes(url.searchParams.get('kind')||'image'));
      if(url.pathname==='/api/media/generate'&&req.method==='POST'){const b=await readBody(req);
        return send(res,200,await mediaGenerate(b.kind||'image',b.prompt||b.text,b.chatId||'default'));}
      if(url.pathname==='/api/browser/status'&&req.method==='GET')
        return send(res,200,browserLib?getBrowserMgr().status():{lib:false,chromium:!!chromePath()});
      if(url.pathname==='/api/voice/status'&&req.method==='GET')
        return send(res,200,{...voiceStatus(),
         sttOrder:['local Whisper (if configured)','Groq Whisper','Deepgram Nova-3','browser'],
         ttsOrder:['local Kokoro/Piper (if configured)','Deepgram Aura-2','Cartesia Sonic','ElevenLabs','browser'],
         note:'Pollinations audio is NOT keyless (key+balance required); voice layer is provider-filtered, LLM brain is uncensored'});
      if(url.pathname==='/api/voice/tts'&&req.method==='POST'){const b=await readBody(req);
        const r=await voiceTts(String(b.text||'').slice(0,Number(process.env.VOICE_MAX_CHARS)||2000),
          b.chatId||'default',b);
        if(r.audioPath){const f=safeChatWs(b.chatId||'default',r.audioPath);
          return send(res,200,fs.readFileSync(f),'audio/mpeg',
           {'x-voice-provider':r.provider,'x-voice-chars':String(String(b.text||'').length)});}
        return send(res,503,r);}
      if(url.pathname==='/api/voice/stt'&&req.method==='POST'){const b=await readBody(req);
        return send(res,200,await voiceStt(b,b.chatId||'default'));}
      if(url.pathname==='/api/top-apis'&&req.method==='GET')
        return send(res,200,topApisPayload({tier:url.searchParams.get('tier'),
         type:url.searchParams.get('type'),limit:url.searchParams.get('limit')}));
      if(url.pathname==='/api/routing'&&req.method==='GET')return send(res,200,routingPayload());
      if(url.pathname==='/api/routing'&&req.method==='POST'){const b=await readBody(req);
        if(!['power-first','cheapest-surface'].includes(b.mode))
         return send(res,400,{error:'mode must be power-first or cheapest-surface'});
        state.routingMode=b.mode;saveState();audit('routing_mode',b.mode,'default');
        return send(res,200,routingPayload());}
      if(url.pathname.startsWith('/api/god-eye')){
        const eye=getGodEye();
        if(!eye)return send(res,503,{error:'lib/god-eye.js not present'});
        return eye.httpHandler()(req,res);}
      if(url.pathname==='/api/tools'&&req.method==='GET'){
        const reg=getToolsRegistry();
        if(!reg)return send(res,503,{error:'lib/tools-registry.js not present'});
        return reg.apiHandler(req,res);}
      if(url.pathname==='/api/fleet/status'&&req.method==='GET')
        return send(res,200,fleetLib?{...getFleet().status(),tasks:getFleet().listTasks({chatId:url.searchParams.get('chat')||undefined}),metrics:getFleet().metrics()}
         :{error:'lib/browser-fleet.js not present'});
      if(url.pathname==='/api/media/providers'&&req.method==='GET')
        return send(res,200,mediaLib?{providers:mediaClientFor(url.searchParams.get('chat')||'default').providerStatus()}
         :{error:'lib/media.js not present'});
      if(url.pathname==='/api/terminal/status'&&req.method==='GET')
        return send(res,200,termLib?{...getTerm().status(url.searchParams.get('chat')||'default'),
         ptyAvailable:getTerm().ptyAvailable(),approvals:getTerm().approvals(url.searchParams.get('chat')||'default')}
         :{error:'lib/terminal.js not present'});
      if(url.pathname==='/api/terminal/message'&&req.method==='POST'){const b=await readBody(req);
        if(!termLib)return send(res,503,{error:'lib/terminal.js not present'});
        try{return send(res,200,await getTerm().handleClientMessage(
          chatIdSafe(b.chatId||'default'),b.msg||{},'user'));}
        catch(e){return send(res,200,{error:String(e.message||e)});}}
      if(url.pathname==='/api/voice/call/status'&&req.method==='GET')
        return send(res,200,voiceCallLib?{calls:getCalls().list(),wsPath:'/api/voice/call'}
         :{error:'lib/voice-call.js not present'});
      if(url.pathname==='/api/security/status'&&req.method==='GET')
        return send(res,200,secLib?{scanners:secLib.scannerStatus(),checklist:secLib.reconChecklist(),
         subagents:secSubLib?{roles:Object.values(secSubLib.ROLES),
          externalAgents:secSubLib.EXTERNAL_AGENTS.map(x=>({id:x.id,name:x.name,verdict:x.verdict}))}:null,
         zsecurity:zsecLib?zsecLib.counts():null,
         engagementConfigured:!!(storedEngagement().targets||[]).length}
         :{error:'lib/security-agent.js not present'});
      if(url.pathname==='/api/speed/status'&&req.method==='GET')
        return send(res,200,speedStatus());
      if(url.pathname==='/api/speed/cache/clear'&&req.method==='POST'){
        if(speed)speed.cache.clear();audit('speed_cache_clear','', 'default');
        return send(res,200,speedStatus());}
      if(url.pathname==='/api/storage/status'&&req.method==='GET')
        return send(res,200,storageLib?getStorage().dashboardData()
         :{error:'lib/storage-federation.js not present'});
      if(url.pathname==='/api/tool'&&req.method==='POST'){const b=await readBody(req);
        // Owner-session UI route for v5.1 tool families only; agent-loop
        // approval gates still apply to agent-initiated calls.
        if(!V51_TOOLS.has(b.name))return send(res,400,{error:'only v5.1 tools via /api/tool'});
        audit('ui_tool',b.name,b.chatId||'default');
        return send(res,200,await runTool(b.name,b.args||{},{chatId:b.chatId||'default'}));}
      if(url.pathname==='/api/hooks'&&req.method==='GET')return send(res,200,{hooks:state.hooks});
      if(url.pathname==='/api/hooks'&&req.method==='POST'){const b=await readBody(req);
        const h=state.hooks.find(x=>x.id===b.id);
        if(h&&b.enabled!=null)h.enabled=!!b.enabled;saveState();
        return send(res,200,{hooks:state.hooks});}
      return send(res,404,{error:'not found'});}
    return send(res,404,{error:'not found'});
  }catch(e){return send(res,500,{error:String(e.message||e).slice(0,500)});}});
if(rt)try{rt.attach(server);}catch{}
try{const calls=getCalls();if(calls)calls.attach(server);}catch{}
if(require.main===module)dbLoad().finally(()=>server.listen(PORT,()=>{console.log('W Agent v5.4 on '+PORT+
  ' mode:'+MODE+' providers:'+(allConfigured().map(p=>p.id).join(',')||'none')+' catalog:'+CATALOG.length+' db:'+DB.kind+' chromium:'+!!chromePath());
 /* v5.3 speed boot: keep-warm + provider TLS warm are VPS-only (Render free
    hours are shared with SKY MD; lib also hard-refuses *.onrender.com). */
 if(speed&&MODE==='vps'){try{const kw=speed.keepWarm.start();
   if(kw.started)console.log('speed keep-warm:',kw.url);}catch{}
  if(process.env.SPEED_WARM_PROVIDERS!=='0')
   speed.warmProviders(allConfigured()).catch(()=>{});
  if(process.env.SPEED_PREFETCH==='1')
   speed.prefetchCatalogHealth(allConfigured()).catch(()=>{});}
 if(speedLib&&process.env.SPEED_POOL==='1')
  try{console.log('speed pooled dispatcher:',speedLib.installGlobalDispatcher());}catch{}
}));
/* ===== v3 scheduler tick (cron-like; only while awake) ===== */
async function schedulerTick(now=Date.now()){const fired=[];
  for(const j of state.schedules){if(j.next<=now){j.runs=(j.runs||0)+1;
    j.next=j.cron?nextCron(j.cron,now):now+(j.everyMinutes||60)*60000;
    if(j.dryRun){state.feed.unshift({id:uid(),title:'Routine dry-run: '+j.text.slice(0,60),
      body:'Would run ('+j.kind+') at '+new Date(now).toISOString()+' — dry-run, nothing executed.',at:now});
      fired.push(j.id);continue;}
    if(j.kind==='prompt'){try{const out=await agentLoop(
        [{role:'system',content:DEFAULT_SYSTEM},{role:'user',content:j.text}],
        null,null,()=>{},{sid:'scheduler',maxSteps:8});
      state.feed.unshift({id:uid(),title:'Scheduled: '+j.text.slice(0,60),body:out.reply,at:now});}
      catch(e){state.feed.unshift({id:uid(),title:'Scheduled failed',body:String(e.message),at:now});}}
    else reminders.push({text:j.text,at:now});
    rtTask(j.id,'fired',{text:j.text,kind:j.kind});fired.push(j.id);}}
  if(fired.length)saveState();return fired;}
if(require.main===module)setInterval(()=>schedulerTick().catch(()=>{}),LIMITS.schedulerMs);
module.exports={server,runTool,browserOpen,browserSearch,PROVIDERS,CATALOG,catalogPayload,allConfigured,chatDir,safeChatWs,dashboardData,
  vaultEncrypt,vaultDecrypt,connectorStatus,mcpCall,schedulerTick,needsApprovalTool,
  pluginInstall,pluginValidate,runJsPlugin,PLUGIN_GALLERY,dbStatus:()=>dbStatus,DB,
  VERSION,MODE,LIMITS,FEATURE_CHECKLIST,featurePayload,quotaData,memorySearchV5,
  isolationTest,createPlan,readPlan,spawnSubagents,runEvalV5,browserOpenV5,agentLoop,
  unifiedDiff,mediaRoutes,nextCron,getBrowserMgr,realtime:()=>rt,
  routedProviders,routingPayload,topApisPayload,v51Status,V51_TOOLS,
  getFleet,getTerm,getCalls,getVoiceLocal,runToolV51,getToolsRegistry,getGodEye,
  getStorage,storedEngagement,speed:()=>speed,speedStatus};
