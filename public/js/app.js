'use strict';
/* W Agent v5.4.2 — core UI: auth (sign up / log in / guest), saved chats,
   streaming chat with activity cards, computer panel, voice call, settings.
   Panels live in panels.js, mascot in mascot.js, design system in app.css. */
const $=id=>document.getElementById(id);
const escH=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const VERSION='5.4.2';

/* ---------- theme ---------- */
function applyTheme(t){document.body.dataset.theme=t;document.body.classList.toggle('light',t==='light');
  document.documentElement.dataset.theme=t;localStorage.setItem('wa_theme',t);
  const sel=$('themeSelect');if(sel)sel.value=t;}
applyTheme(localStorage.getItem('wa_theme')==='light'?'light':'dark');
const toggleTheme=()=>applyTheme(document.body.dataset.theme==='light'?'dark':'light');
$('themeBtn').onclick=toggleTheme;$('sideThemeBtn').onclick=toggleTheme;
$('themeSelect').onchange=e=>applyTheme(e.target.value);

/* ---------- toast ---------- */
let toastTimer=null;
function toast(msg){const t=$('toast');t.textContent=msg;t.classList.add('show');
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),3400);}

/* ---------- mascot ---------- */
const STATUS_TEXT={idle:'Ready',thinking:'Thinking…',typing:'Writing…',searching:'Searching…',
  talking:'Talking',listening:'Listening',celebrating:'Done!',error:'Something failed',
  sleeping:'Resting',done:'Done',browsing:'Browsing…',calling:'On call',working:'Working…'};
function mascotState(st){try{if(window.WMascotUI)WMascotUI.setState(st);}catch(e){}
  $('mascotStatusText').textContent=STATUS_TEXT[st]||st;}
function mascotGesture(g){try{if(window.WMascotUI)WMascotUI.gesture(g);}catch(e){}}
function mountMascots(){if(!window.WMascotUI)return;
  ['mascotLogin','mascotSide','mascotTop','mascotHero',
   'mascotVoice','mascotAbout'].forEach(id=>{
    const el=$(id);if(el&&!el.dataset.mounted){el.dataset.mounted='1';
      try{WMascotUI.mount(el,{});}catch(e){}}});
  const outfit=localStorage.getItem('wa_outfit')||'default';
  try{WMascotUI.setOutfit(outfit);}catch(e){}
  $('mascotOutfit').value=outfit;}
$('mascotOutfit').onchange=e=>{localStorage.setItem('wa_outfit',e.target.value);
  try{WMascotUI.setOutfit(e.target.value);}catch(err){} toast('Mascot outfit updated');};

/* ---------- state ---------- */
let role=null,username=null,providers=[],chats=[],chatId=localStorage.getItem('wa_chat')||'default';
let history=[],imageData=null,streaming=false,abortCtrl=null,authMode='login',needsSetup=false;
let settings={temperature:0.7,maxSteps:12,tts:false,system:'',voice:'default',voiceSpeed:1,autoSpeak:true};
try{Object.assign(settings,JSON.parse(localStorage.getItem('wa_set')||'{}'));}catch(e){}
const isGuest=()=>role==='guest';
const isOwner=()=>role==='owner';

/* ---------- api ---------- */
async function api(path,opts={}){const r=await fetch(path,
  {headers:{'Content-Type':'application/json'},...opts});
  if(r.status===401&&role){showAuth('Session expired — log in again.');}
  return r;}
async function apiJson(path,opts){const r=await api(path,opts);
  let d={};try{d=await r.json();}catch(e){}
  if(!r.ok)throw new Error(d.error||('Request failed ('+r.status+')'));
  return d;}

/* ---------- views / shell ---------- */
function showView(view){document.querySelectorAll('.view').forEach(v=>
    v.classList.toggle('active',v.id==='view-'+view));
  document.querySelectorAll('.nav-item[data-view]').forEach(b=>
    b.classList.toggle('active',b.dataset.view===view));
  closeSidebarMobile();
  if(view!=='chat'&&window.WPanels)WPanels.load(view).catch(()=>{});
  if(view==='settings'&&window.WPanels&&isOwner())WPanels.loadSettingsStatus().catch(()=>{});
  $('mainScroll').scrollTop=0;}
document.querySelectorAll('.nav-item[data-view]').forEach(b=>
  b.onclick=()=>showView(b.dataset.view));
$('settingsBtn').onclick=()=>showView('settings');

function openComputer(tab){if(!isOwner()){toast('Computer is owner-only — sign up / log in as owner');return;}
  $('computerPanel').classList.add('open');$('computerBtn').classList.add('active');
  if(tab)switchComputerTab(tab);
  if(window.innerWidth<=900)$('scrim').classList.add('show');}
function closeComputer(){$('computerPanel').classList.remove('open');
  $('computerBtn').classList.remove('active');$('scrim').classList.remove('show');}
function switchComputerTab(tab){document.querySelectorAll('.ctab').forEach(b=>
    b.classList.toggle('active',b.dataset.ctab===tab));
  document.querySelectorAll('.cpane').forEach(p=>
    p.classList.toggle('active',p.id==='ctab-'+tab));
  if(window.WPanels)WPanels.loadComputer(tab).catch(()=>{});}
document.querySelectorAll('.ctab').forEach(b=>b.onclick=()=>switchComputerTab(b.dataset.ctab));
document.querySelectorAll('.nav-item[data-computer]').forEach(b=>
  b.onclick=()=>{closeSidebarMobile();openComputer(b.dataset.computer);});
$('computerBtn').onclick=()=>$('computerPanel').classList.contains('open')?closeComputer():openComputer();
$('computerClose').onclick=closeComputer;

function closeSidebarMobile(){$('sidebar').classList.remove('open');
  if(!$('computerPanel').classList.contains('open'))$('scrim').classList.remove('show');}
$('menuBtn').onclick=()=>{$('sidebar').classList.add('open');$('scrim').classList.add('show');};
$('sideCloseBtn').onclick=closeSidebarMobile;
$('scrim').onclick=()=>{closeSidebarMobile();closeComputer();};
$('collapseBtn').onclick=()=>$('sidebar').classList.toggle('collapsed');

/* ---------- auth ---------- */
function setAuthMode(mode){authMode=mode;
  $('tabSignup').classList.toggle('active',mode==='signup');
  $('tabLogin').classList.toggle('active',mode==='login');
  $('pw2Wrap').classList.toggle('hidden',mode!=='signup');
  $('loginBtn').textContent=mode==='signup'
    ?(needsSetup?'Create owner account':'Sign up'):'Log in';
  $('pw').autocomplete=mode==='signup'?'new-password':'current-password';
  $('authHint').textContent=mode==='signup'
    ?(needsSetup?'First account becomes the owner with full agent powers.'
      :'Create an account to save chats. Agent tools/computer stay owner-only.')
    :'Welcome back. Log in to your saved chats and agent.';
  $('loginErr').textContent='';}
$('tabSignup').onclick=()=>setAuthMode('signup');
$('tabLogin').onclick=()=>setAuthMode('login');
function showAuth(msg){role=null;username=null;document.body.dataset.role='';
  $('app').classList.add('hidden');$('loginView').classList.remove('hidden');
  mountMascots();mascotState('idle');
  if(msg)$('loginErr').textContent=msg;
  fetch('/api/auth/status').then(r=>r.json()).then(d=>{
    needsSetup=!!d.needsSetup;
    $('guestBtn').classList.toggle('hidden',!d.guestEnabled);
    setAuthMode(needsSetup?'signup':'login');
    if(d.loggedIn&&d.role)enterApp(d.role,d.username);
  }).catch(()=>setAuthMode('login'));}
async function authSubmit(){const un=$('authUser').value.trim(),pw=$('pw').value;
  $('loginErr').textContent='';
  if(authMode==='signup'){
    if(pw.length<8)return $('loginErr').textContent='Password must be at least 8 characters.';
    if(pw!==$('pw2').value)return $('loginErr').textContent='Passwords do not match.';}
  $('loginBtn').disabled=true;
  try{const d=await apiJson(authMode==='signup'?'/api/signup':'/api/login',
      {method:'POST',body:JSON.stringify({username:un,password:pw})});
    $('pw').value='';$('pw2').value='';
    enterApp(d.role,d.username);
    toast(d.role==='owner'?'Welcome, owner — full agent unlocked':'Welcome back, '+d.username);
  }catch(e){$('loginErr').textContent=e.message;mascotState('error');
    setTimeout(()=>mascotState('idle'),1600);}
  finally{$('loginBtn').disabled=false;}}
$('loginBtn').onclick=authSubmit;
[$('pw'),$('pw2'),$('authUser')].forEach(el=>el.addEventListener('keydown',
  e=>{if(e.key==='Enter')authSubmit();}));
$('guestBtn').onclick=async()=>{try{const d=await apiJson('/api/guest',{method:'POST',body:'{}'});
    enterApp('guest',null);toast('Temporary guest chat — not saved');
  }catch(e){$('loginErr').textContent=e.message;}};
$('guestSignupBtn').onclick=async()=>{await fetch('/api/logout',{method:'POST'}).catch(()=>{});
  showAuth();setAuthMode('signup');};
$('logout').onclick=async()=>{await fetch('/api/logout',{method:'POST'}).catch(()=>{});
  history=[];showAuth();toast('Logged out');};

/* ---------- enter app ---------- */
async function enterApp(r,un){role=r;username=un;document.body.dataset.role=r;
  $('loginView').classList.add('hidden');$('app').classList.remove('hidden');
  mountMascots();mascotState('celebrating');setTimeout(()=>mascotState('idle'),1400);
  $('tempBadge').classList.toggle('hidden',!isGuest());
  $('guestBanner').classList.toggle('hidden',!isGuest());
  $('userName').textContent=isGuest()?'Guest':(un||'Wali');
  $('userAvatar').textContent=(isGuest()?'G':(un||'W')[0]).toUpperCase();
  $('sideVersion').textContent='W Agent v'+VERSION+' · '+r;
  $('logoutLabel').textContent=isGuest()?'Exit guest':'Logout';
  $('input').placeholder='Ask W Agent anything…';
  const hs=$('heroSub');if(hs)hs.textContent=isGuest()?'What shall we build today? Ask me anything — sign up to save chats and unlock my computer.':'What shall we build today, Wali? I can search, browse, code, run terminal commands and work while you watch my computer.';
  if(window.WPanels)WPanels.init(WA);
  await loadProviders();fillSettings();
  if(isGuest()){history=[];renderHistory();renderChatList();}
  else{await loadChats();await openChat(chatId,false);}
  if(isOwner()&&window.WPanels)WPanels.loadDb().catch(()=>{});
  initRealtime();startReminders();
  showView('chat');}

/* ---------- providers / brain pill ---------- */
async function loadProviders(){try{const d=await apiJson('/api/providers');
    providers=d.providers||[];
    if(d.defaultSystem&&!settings.system)settings.system=d.defaultSystem;
    const sel=$('provider');sel.innerHTML='';
    const auto=document.createElement('option');auto.value='';auto.textContent='Auto (best route)';
    sel.appendChild(auto);
    providers.forEach(p=>{const o=document.createElement('option');o.value=p.id;
      o.textContent=p.name+(p.configured?'':' (no key)');sel.appendChild(o);});
    const saved=localStorage.getItem('wa_provider')||'';
    if(providers.some(p=>p.id===saved))sel.value=saved;
    syncModels();
    const configured=providers.filter(p=>p.configured);
    const pill=$('brainPill');
    if(configured.length){pill.className='brain-pill ok';
      $('brainText').textContent='Brain connected · '+configured.length+' provider'+(configured.length>1?'s':'');}
    else{pill.className='brain-pill bad';
      $('brainText').textContent='No provider key — answers will fail';}
    if(window.WPanels)WPanels.renderProviders(providers);
  }catch(e){$('brainPill').className='brain-pill bad';
    $('brainText').textContent='Brain status unknown';}}
function syncModels(){const p=providers.find(x=>x.id===$('provider').value);
  const sel=$('model');sel.innerHTML='';
  (p?p.models:['auto']).forEach(m=>{const o=document.createElement('option');
    o.value=m==='auto'?'':m;o.textContent=m;sel.appendChild(o);});}
$('provider').onchange=()=>{localStorage.setItem('wa_provider',$('provider').value);syncModels();};

/* ---------- chats ---------- */
function relTime(at){if(!at)return'';const s=(Date.now()-at)/1000;
  if(s<60)return'now';if(s<3600)return Math.floor(s/60)+'m';
  if(s<86400)return Math.floor(s/3600)+'h';if(s<604800)return Math.floor(s/86400)+'d';
  return new Date(at).toLocaleDateString();}
async function loadChats(){if(isGuest())return;
  try{const d=await apiJson('/api/chats');chats=d.chats||[];}catch(e){chats=[];}
  if(!chats.some(c=>c.id===chatId))chatId=chats[0]?chats[0].id:'default';
  renderChatList();}
function renderChatList(){const list=$('chatList');list.innerHTML='';
  if(isGuest()){list.innerHTML='<div class="chat-empty">Temporary chat — sign up to save chats.</div>';return;}
  const q=($('chatSearch').value||'').toLowerCase();
  const items=chats.filter(c=>!q||(c.title||'').toLowerCase().includes(q));
  if(!items.length){list.innerHTML='<div class="chat-empty">'+
    (q?'No chats match your search.':'No saved chats yet — start one.')+'</div>';return;}
  items.forEach(c=>{const row=document.createElement('div');
    row.className='chat-item'+(c.id===chatId?' active':'');row.setAttribute('role','listitem');
    row.innerHTML='<div class="chat-main"><div class="chat-title"></div>'+
      '<div class="chat-time"></div></div>'+
      '<div class="chat-actions">'+
      '<button class="icon-btn" data-act="rename" aria-label="Rename chat"><svg class="ic"><use href="#i-edit"/></svg></button>'+
      '<button class="icon-btn" data-act="delete" aria-label="Delete chat"><svg class="ic"><use href="#i-trash"/></svg></button></div>';
    row.querySelector('.chat-title').textContent=c.title||'New chat';
    row.querySelector('.chat-time').textContent=relTime(c.at)+
      (c.messages?' · '+c.messages+' msgs':'');
    row.onclick=e=>{if(e.target.closest('[data-act]'))return;openChat(c.id);};
    row.querySelector('[data-act="rename"]').onclick=async()=>{
      const title=prompt('Rename chat',c.title||'');if(!title)return;
      try{await apiJson('/api/chats/'+encodeURIComponent(c.id),
        {method:'PATCH',body:JSON.stringify({title})});c.title=title;renderChatList();}
      catch(err){toast(err.message);}};
    row.querySelector('[data-act="delete"]').onclick=async()=>{
      if(!confirm('Delete this chat permanently?'))return;
      try{await apiJson('/api/chats/'+encodeURIComponent(c.id),{method:'DELETE'});
        chats=chats.filter(x=>x.id!==c.id);
        if(chatId===c.id){history=[];chatId=chats[0]?chats[0].id:'default';
          if(chats.length)await openChat(chatId,false);else renderHistory();}
        renderChatList();toast('Chat deleted');}
      catch(err){toast(err.message);}};
    list.appendChild(row);});}
$('chatSearch').addEventListener('input',renderChatList);
async function openChat(id,announce=true){chatId=id;localStorage.setItem('wa_chat',id);
  closeSidebarMobile();showView('chat');
  try{const d=await apiJson('/api/chats/'+encodeURIComponent(id)+'/messages');
    history=d.messages||[];}
  catch(e){history=[];if(announce)toast('Could not load chat: '+e.message);}
  renderHistory();renderChatList();}
$('newChatBtn').onclick=async()=>{closeSidebarMobile();showView('chat');
  if(isGuest()){history=[];renderHistory();toast('New temporary chat');return;}
  try{const d=await apiJson('/api/chats',{method:'POST',body:JSON.stringify({title:'New chat'})});
    chatId=d.id;localStorage.setItem('wa_chat',chatId);history=[];
    chats.unshift({id:d.id,title:'New chat',at:Date.now(),messages:0});
    renderHistory();renderChatList();$('input').focus();}
  catch(e){errorCard('Could not create chat',e.message,null);}};
let saveTimer=null;
function persistHistory(){if(isGuest())return;
  clearTimeout(saveTimer);
  saveTimer=setTimeout(async()=>{try{
    const clean=history.map(m=>({role:m.role,at:m.at||Date.now(),
      content:Array.isArray(m.content)
        ?m.content.map(c=>c.type==='image_url'?{type:'text',text:'[image attached]'}:c)
        :m.content}));
    await apiJson('/api/chats/'+encodeURIComponent(chatId)+'/messages',
      {method:'PUT',body:JSON.stringify({messages:clean})});
    const c=chats.find(x=>x.id===chatId);
    if(c){c.messages=clean.length;c.at=Date.now();renderChatList();}
  }catch(e){toast('Chat save failed: '+e.message);}},350);}
async function maybeAutoTitle(text){if(isGuest())return;
  const c=chats.find(x=>x.id===chatId);
  if(!c||(c.title&&c.title!=='New chat'&&!c.title.startsWith('Chat ')))return;
  const title=text.slice(0,48);c.title=title;renderChatList();
  try{await apiJson('/api/chats/'+encodeURIComponent(chatId),
    {method:'PATCH',body:JSON.stringify({title})});}catch(e){}}

/* ---------- markdown (safe, original mini-renderer) ---------- */
function mdInline(t){let h=escH(t);
  h=h.replace(/`([^`]+)`/g,'<code>$1</code>');
  h=h.replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');
  h=h.replace(/(^|[^*])\*([^*\n]+)\*/g,'$1<em>$2</em>');
  h=h.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  h=h.replace(/(^|\s)(https?:\/\/[^\s<]+)/g,
    '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  return h;}
function renderMd(text){const lines=String(text||'').split('\n');let html='',i=0;
  while(i<lines.length){const line=lines[i];
    if(/^```/.test(line)){const lang=line.slice(3).trim();let code='';
      i++;while(i<lines.length&&!/^```/.test(lines[i]))code+=lines[i++]+'\n';i++;
      html+='<div class="code-block"><div class="code-head"><span>'+escH(lang||'code')+
        '</span><button class="copy-btn" type="button">Copy</button></div><pre><code>'+
        escH(code.replace(/\n$/,''))+'</code></pre></div>';continue;}
    const h=line.match(/^(#{1,4})\s+(.*)/);
    if(h){html+='<h'+(h[1].length+1)+'>'+mdInline(h[2])+'</h'+(h[1].length+1)+'>';i++;continue;}
    if(/^\s*[-*]\s+/.test(line)){html+='<ul>';
      while(i<lines.length&&/^\s*[-*]\s+/.test(lines[i]))
        html+='<li>'+mdInline(lines[i++].replace(/^\s*[-*]\s+/,''))+'</li>';
      html+='</ul>';continue;}
    if(/^\s*\d+[.)]\s+/.test(line)){html+='<ol>';
      while(i<lines.length&&/^\s*\d+[.)]\s+/.test(lines[i]))
        html+='<li>'+mdInline(lines[i++].replace(/^\s*\d+[.)]\s+/,''))+'</li>';
      html+='</ol>';continue;}
    if(/^\s*>\s?/.test(line)){let q='';
      while(i<lines.length&&/^\s*>\s?/.test(lines[i]))
        q+=lines[i++].replace(/^\s*>\s?/,'')+' ';
      html+='<blockquote>'+mdInline(q)+'</blockquote>';continue;}
    if(!line.trim()){i++;continue;}
    let para=line;i++;
    while(i<lines.length&&lines[i].trim()&&!/^(#{1,4}\s|```|\s*[-*]\s|\s*\d+[.)]\s|\s*>)/.test(lines[i]))
      para+='\n'+lines[i++];
    html+='<p>'+mdInline(para).replace(/\n/g,'<br>')+'</p>';}
  return html;}
document.addEventListener('click',e=>{const b=e.target.closest('.copy-btn');
  if(!b)return;const code=b.closest('.code-block')?.querySelector('code');
  if(code)navigator.clipboard?.writeText(code.textContent).then(()=>toast('Code copied'));});

/* ---------- messages ---------- */
function scrollLog(){const m=$('mainScroll');m.scrollTo({top:m.scrollHeight,behavior:'smooth'});}
function updateEmpty(){$('emptyState').classList.toggle('hidden',history.length>0||$('log').children.length>0);}
function msgText(m){return typeof m.content==='string'?m.content
  :(m.content.find(c=>c.type==='text')?.text||'')+
   (m.content.some(c=>c.type==='image_url')?' [image]':'');}
function addMsg(roleName,text,meta,idx){const row=document.createElement('div');
  row.className='msg-row '+roleName;
  const avatar=roleName==='assistant'
    ?'<div class="msg-avatar mascot-mini" aria-hidden="true"></div>'
    :'<div class="msg-avatar user-avatar">'+escH((username||'Y')[0].toUpperCase())+'</div>';
  row.innerHTML=avatar+'<div class="msg-body"><div class="bubble '+
    (roleName==='assistant'?'md':'')+'"></div>'+
    (meta?'<div class="msg-meta"></div>':'')+
    '<div class="msg-actions">'+
    '<button class="icon-btn" data-mact="copy" aria-label="Copy message"><svg class="ic"><use href="#i-copy"/></svg></button>'+
    (roleName==='assistant'?'<button class="icon-btn" data-mact="retry" aria-label="Retry"><svg class="ic"><use href="#i-retry"/></svg></button>':'')+
    '</div></div>';
  const bubble=row.querySelector('.bubble');
  if(roleName==='assistant')bubble.innerHTML=renderMd(text);
  else bubble.textContent=text;
  if(meta)row.querySelector('.msg-meta').textContent=meta;
  row.querySelector('[data-mact="copy"]').onclick=()=>
    navigator.clipboard?.writeText(text).then(()=>toast('Copied'));
  const retry=row.querySelector('[data-mact="retry"]');
  if(retry)retry.onclick=()=>retryLast();
  $('log').appendChild(row);
  const mini=row.querySelector('.mascot-mini');
  if(mini&&window.WMascotUI)try{WMascotUI.mount(mini,{size:34});}catch(e){}
  updateEmpty();scrollLog();return row;}
function renderHistory(){$('log').innerHTML='';
  history.forEach((m,i)=>addMsg(m.role,msgText(m),'',i));updateEmpty();}
function activityCard(title,detail,stateName){const d=document.createElement('div');
  d.className='activity-card'+(stateName?' '+stateName:'');
  d.innerHTML='<span class="act-ic"><svg class="ic"><use href="#i-bolt"/></svg></span>'+
    '<span class="act-main"><span class="act-title"></span>'+
    '<span class="act-detail"></span></span><span class="spin"></span>';
  d.querySelector('.act-title').textContent=title;
  d.querySelector('.act-detail').textContent=detail||'';
  $('log').appendChild(d);updateEmpty();scrollLog();return d;}
function toolCard(e){const d=document.createElement('div');d.className='tool-card';
  const isBrowser=/browser|search|open/.test(e.tool||'');
  d.innerHTML='<button class="tool-head" type="button"><svg class="ic"><use href="#i-'+
    (isBrowser?'globe':'tools')+'"/></svg><b></b><span class="small tool-args"></span>'+
    '<span class="badge">'+(e.result&&e.result.error?'failed':'done')+'</span></button>'+
    '<div class="tool-body hidden"></div>';
  d.querySelector('b').textContent=isBrowser?'Browser':e.tool;
  d.querySelector('.tool-args').textContent=JSON.stringify(e.args||{}).slice(0,140);
  const body=d.querySelector('.tool-body');
  if(e.result&&typeof e.result.imageUrl==='string'&&/^https?:\/\//.test(e.result.imageUrl)){
    const img=document.createElement('img');img.src=e.result.imageUrl;img.alt='Tool result';
    img.style.maxWidth='100%';body.appendChild(img);}
  const pre=document.createElement('pre');
  pre.textContent=e.result?JSON.stringify(e.result,null,1).slice(0,3000):'…';
  body.appendChild(pre);
  d.querySelector('.tool-head').onclick=()=>body.classList.toggle('hidden');
  $('log').appendChild(d);updateEmpty();scrollLog();
  if(isOwner()&&isBrowser)openComputer('fleet');
  return d;}
function approvalCard(pa){const d=document.createElement('div');d.className='approve-card';
  d.innerHTML='<b>Approval needed: </b><span class="ap-tool"></span>'+
    '<pre class="small"></pre><div class="row">'+
    '<button class="btn btn-primary" data-ap="yes">Approve</button>'+
    '<button class="btn" data-ap="no">Decline</button></div>';
  d.querySelector('.ap-tool').textContent=pa.tool;
  d.querySelector('pre').textContent=JSON.stringify(pa.args,null,1).slice(0,800);
  d.querySelector('[data-ap="yes"]').onclick=()=>decideApproval(pa.token,true,d);
  d.querySelector('[data-ap="no"]').onclick=()=>decideApproval(pa.token,false,d);
  $('log').appendChild(d);updateEmpty();scrollLog();mascotState('thinking');}
async function decideApproval(token,approved,el){el.remove();setStatus('Working…');
  try{const d=await apiJson('/api/approve',
      {method:'POST',body:JSON.stringify({token,approved})});
    (d.events||[]).forEach(e=>{if(e.type==='tool')toolCard(e);});
    finishReply(d);
  }catch(e){errorCard('Approval failed',e.message,null);setStatus('');}}
function errorCard(title,detail,retryFn){const d=document.createElement('div');
  d.className='error-card';
  d.innerHTML='<svg class="ic"><use href="#i-warn"/></svg><div style="flex:1"><b></b><p></p>'+
    '<div class="row"></div></div>';
  d.querySelector('b').textContent=title;
  d.querySelector('p').textContent=detail||'Unknown error';
  const row=d.querySelector('.row');
  if(retryFn){const b=document.createElement('button');b.className='btn btn-primary btn-sm';
    b.textContent='Retry';b.onclick=()=>{d.remove();retryFn();};row.appendChild(b);}
  const fix=document.createElement('button');fix.className='btn btn-sm';
  fix.textContent=isGuest()?'Sign up':'Open settings';
  fix.onclick=()=>{if(isGuest())$('guestSignupBtn').click();else showView('settings');};
  row.appendChild(fix);
  $('log').appendChild(d);updateEmpty();scrollLog();mascotState('error');
  setTimeout(()=>{if(!streaming)mascotState('idle');},2200);return d;}
function setStatus(text){const el=$('statusLine');
  el.textContent=text||'';el.classList.toggle('hidden',!text);}

/* ---------- send / stream ---------- */
function setStreaming(on){streaming=on;
  $('sendBtn').classList.toggle('hidden',on);
  $('stopBtn').classList.toggle('hidden',!on);}
$('stopBtn').onclick=()=>{if(abortCtrl)abortCtrl.abort();};
function finishReply(d){setStatus('');
  if(d.error){errorCard('W Agent could not answer',d.error,()=>retryLast());return;}
  const reply=d.reply||'(empty reply)';
  addMsg('assistant',reply,[d.provider,d.model].filter(Boolean).join(' · '));
  history.push({role:'assistant',content:reply,at:Date.now()});persistHistory();
  if(d.guest)toast('Guest messages today: '+d.guest.used+'/'+d.guest.cap);
  if(d.pendingApproval){approvalCard(d.pendingApproval);return;}
  mascotState('celebrating');mascotGesture('celebrate');
  setTimeout(()=>{if(!streaming)mascotState('idle');},1500);
  if(settings.tts&&window.speechSynthesis){
    const u=new SpeechSynthesisUtterance(reply.slice(0,500));
    u.rate=settings.voiceSpeed||1;mascotState('talking');
    u.onend=()=>mascotState('idle');speechSynthesis.speak(u);}}
async function retryLast(){const lastUser=[...history].reverse().find(m=>m.role==='user');
  if(!lastUser||streaming)return;
  while(history.length&&history[history.length-1].role==='assistant')history.pop();
  renderHistory();await streamChat();}
async function send(){const text=$('input').value.trim();
  if(streaming)return;
  if(!text&&!imageData){toast('Type a message first');return;}
  $('input').value='';autoGrow();updateCharHint();
  const content=imageData&&!isGuest()
    ?[{type:'text',text:text||'Describe this image'},
      {type:'image_url',image_url:{url:imageData}}]
    :(text+(imageData?' [image attached — sign up for vision]':''));
  history.push({role:'user',content,at:Date.now()});
  addMsg('user',text+(imageData?' [image]':''));
  imageData=null;$('attachPreview').classList.remove('show');$('attachPreview').innerHTML='';
  persistHistory();maybeAutoTitle(text);
  await streamChat();}
async function streamChat(){setStreaming(true);mascotState('thinking');
  setStatus('Thinking…');
  const row=addMsg('assistant','');
  const bubble=row.querySelector('.bubble');
  bubble.innerHTML='<span class="typing-indicator"><i></i><i></i><i></i></span>';
  let streamed='',finished=false,actCard=null;
  abortCtrl=new AbortController();
  try{
    const r=await fetch('/api/chat/stream',{method:'POST',
      headers:{'Content-Type':'application/json'},signal:abortCtrl.signal,
      body:JSON.stringify({messages:history,chatId,
        provider:$('provider').value||undefined,model:$('model').value||undefined,
        planner:$('plannerChip').classList.contains('on'),
        reflect:$('reflectChip').classList.contains('on'),
        system:settings.system,temperature:settings.temperature,
        maxSteps:settings.maxSteps})});
    if(!r.ok){let d={};try{d=await r.json();}catch(e){}
      row.remove();
      const hint=r.status===401?'Your session expired — log in again, then retry.'
        :r.status===403?(d.error||'Not allowed for your account type.')
        :r.status===429?(d.error||'Rate limited — wait a moment and retry.')
        :(d.error||('Server error '+r.status));
      errorCard('Message not answered',hint,()=>streamChat());
      if(r.status===401)setTimeout(()=>showAuth('Session expired — log in again.'),600);
      return;}
    const reader=r.body.getReader(),dec=new TextDecoder();let buf='';
    while(true){const{done,value}=await reader.read();if(done)break;
      buf+=dec.decode(value,{stream:true});let i;
      while((i=buf.indexOf('\n\n'))>=0){const chunk=buf.slice(0,i);buf=buf.slice(i+2);
        if(!chunk.startsWith('data:'))continue;
        let e;try{e=JSON.parse(chunk.slice(5));}catch(err){continue;}
        if(e.type==='token'){mascotState('typing');streamed+=e.text;
          bubble.innerHTML=renderMd(streamed)+'<span class="stream-caret"></span>';scrollLog();}
        else if(e.type==='status'){setStatus(e.text);}
        else if(e.type==='tool_start'){mascotState(/browser|search/.test(e.tool)?'searching':'thinking');
          setStatus('Running '+e.tool+'…');
          actCard=activityCard(e.tool,'Working…','running');
          if(isOwner()&&window.innerWidth>900)openComputer(
            /terminal|shell|code/.test(e.tool)?'terminal':
            /file/.test(e.tool)?'files':'fleet');}
        else if(e.type==='tool'){if(actCard)actCard.remove();toolCard(e);}
        else if(e.type==='plan'){if(window.WPanels)WPanels.load('tasks').catch(()=>{});
          activityCard('Plan updated',(e.todos||[]).map(t=>t.text).join(' · ').slice(0,160),'done');}
        else if(e.type==='fallback'){activityCard('Provider fallback',
          (e.from||'provider')+' failed'+(e.error?' — '+String(e.error).slice(0,180):'')+
          ' · trying next…','warn');}
        else if(e.type==='approval'){/* handled via done.pendingApproval */}
        else if(e.type==='done'){finished=true;row.remove();
          if(!e.reply&&streamed)e.reply=streamed;
          finishReply(e);}
        else if(e.type==='error'){finished=true;row.remove();
          errorCard('W Agent could not answer',e.error,()=>streamChat());setStatus('');}}}
    if(!finished){row.remove();
      if(streamed){finishReply({reply:streamed});}
      else errorCard('No answer received',
        'The connection ended without a reply. Check the brain indicator above, then retry.',
        ()=>streamChat());}
  }catch(e){row.remove();
    if(e.name==='AbortError'){setStatus('');
      if(streamed)finishReply({reply:streamed+'\n\n_(stopped)_'});
      else toast('Stopped');mascotState('idle');}
    else errorCard('Network error','Could not reach W Agent: '+e.message,()=>streamChat());
  }finally{setStreaming(false);abortCtrl=null;setStatus('');
    if(!streaming)mascotState('idle');}}
$('sendBtn').onclick=send;

/* ---------- composer ---------- */
function autoGrow(){const t=$('input');t.style.height='auto';
  t.style.height=Math.min(t.scrollHeight,180)+'px';}
function updateCharHint(){const n=$('input').value.length;
  $('charHint').textContent=n?n+' chars · ~'+Math.ceil(n/4)+' tokens':'';}
$('input').addEventListener('input',()=>{autoGrow();updateCharHint();});
$('input').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send();}});
document.querySelectorAll('.mode-chip').forEach(chip=>chip.onclick=()=>{
  chip.classList.toggle('on');
  chip.setAttribute('aria-pressed',chip.classList.contains('on'));});
document.querySelectorAll('.chip[data-prompt]').forEach(chip=>chip.onclick=()=>{
  $('input').value=chip.dataset.prompt;autoGrow();updateCharHint();send();});
document.querySelectorAll('.chip[data-action="voice"]').forEach(chip=>chip.onclick=()=>{
  if(isGuest()){toast('Sign up free to unlock voice call');mascotGesture('wave');return;}
  const b=$('callBtn');if(b)b.click();});
/* hero parallax: mascot drifts gently toward the pointer (fine pointers) */
(function(){const es=$('emptyState');if(!es||!window.matchMedia)return;
  if(!matchMedia('(hover:hover) and (pointer:fine)').matches)return;
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  let raf=0;es.addEventListener('pointermove',e=>{if(raf)return;
    raf=requestAnimationFrame(()=>{raf=0;const r=es.getBoundingClientRect();
      es.style.setProperty('--hero-x',(((e.clientX-r.left)/r.width-.5)*14).toFixed(1)+'px');
      es.style.setProperty('--hero-y',(((e.clientY-r.top)/r.height-.5)*10).toFixed(1)+'px');});});
  es.addEventListener('pointerleave',()=>{es.style.setProperty('--hero-x','0px');
    es.style.setProperty('--hero-y','0px');});})();
$('attachBtn').onclick=()=>{if(isGuest()){toast('Image attach needs an account');return;}
  $('img').click();};
$('img').onchange=()=>{const f=$('img').files[0];if(!f)return;
  if(f.size>4*1024*1024){toast('Image too large (max 4MB)');return;}
  const rd=new FileReader();rd.onload=()=>{imageData=rd.result;
    const prev=$('attachPreview');prev.classList.add('show');
    prev.innerHTML='<img alt="Attached image"><span></span>'+
      '<button class="icon-btn" aria-label="Remove attachment"><svg class="ic"><use href="#i-x"/></svg></button>';
    prev.querySelector('img').src=imageData;
    prev.querySelector('span').textContent=f.name;
    prev.querySelector('button').onclick=()=>{imageData=null;
      prev.classList.remove('show');prev.innerHTML='';};};
  rd.readAsDataURL(f);};
let recognition=null;
$('micBtn').onclick=()=>{const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){toast('Voice input not supported in this browser — use the call button');return;}
  if(recognition){recognition.stop();return;}
  recognition=new SR();recognition.lang='en-NG';recognition.interimResults=false;
  $('micBtn').classList.add('recording');mascotState('listening');
  recognition.onresult=e=>{$('input').value+=
    ($('input').value?' ':'')+e.results[0][0].transcript;autoGrow();updateCharHint();};
  recognition.onend=()=>{recognition=null;$('micBtn').classList.remove('recording');
    mascotState('idle');};
  recognition.onerror=e=>{toast('Mic error: '+e.error);};
  recognition.start();};
document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();
    if(role)$('newChatBtn').click();}
  if(e.key==='Escape'){closeComputer();closeSidebarMobile();
    if($('voiceOverlay').classList.contains('open')&&!voiceCall)closeVoice();}});

/* ---------- settings ---------- */
function fillSettings(){$('sys').value=settings.system||'';
  $('temp').value=settings.temperature;$('tempVal').textContent=settings.temperature;
  $('steps').value=settings.maxSteps;$('tts').checked=!!settings.tts;
  $('voiceSelect').value=settings.voice||'default';
  $('callVoice').value=settings.voice||'default';
  $('voiceSpeed').value=settings.voiceSpeed||1;
  $('callSpeed').value=settings.voiceSpeed||1;
  $('voiceSpeedVal').textContent=(settings.voiceSpeed||1)+'×';
  $('callSpeedVal').textContent=(settings.voiceSpeed||1)+'×';
  $('autoSpeak').checked=settings.autoSpeak!==false;
  $('callAutoSpeak').checked=settings.autoSpeak!==false;}
$('temp').oninput=e=>$('tempVal').textContent=e.target.value;
function saveSettings(){settings={...settings,system:$('sys').value,
    temperature:+$('temp').value,maxSteps:+$('steps').value,tts:$('tts').checked,
    voice:$('voiceSelect').value,voiceSpeed:+$('voiceSpeed').value,
    autoSpeak:$('autoSpeak').checked};
  localStorage.setItem('wa_set',JSON.stringify(settings));fillSettings();
  toast('Settings saved');}
$('saveSettings').onclick=saveSettings;
$('voiceSpeed').oninput=e=>{$('voiceSpeedVal').textContent=e.target.value+'×';
  $('callSpeed').value=e.target.value;$('callSpeedVal').textContent=e.target.value+'×';};
$('clearChat').onclick=async()=>{if(!confirm('Clear this chat?'))return;
  history=[];renderHistory();persistHistory();toast('Chat cleared');};
$('importBtn').onclick=()=>$('importFile').click();
$('importFile').onchange=async()=>{const f=$('importFile').files[0];if(!f)return;
  try{const data=JSON.parse(await f.text());
    await apiJson('/api/import',{method:'POST',body:JSON.stringify(data)});
    toast('Imported');}catch(e){toast('Import failed: '+e.message);}};

/* ---------- voice call ---------- */
let voiceCall=null,callMuted=false;
function openVoice(){if(!isOwner()){toast('Voice call is owner-only');return;}
  $('voiceOverlay').classList.add('open');mountMascots();mascotState('listening');
  fetch('/api/voice/call/status').then(r=>r.json()).then(d=>{
    $('voiceNote').textContent=d.error
      ?'Voice-call server unavailable: '+d.error
      :'Tap Start call — mic permission + HTTPS required. Voice: '+
       $('callVoice').value+', speed '+$('callSpeed').value+'×.';
  }).catch(()=>{$('voiceNote').textContent=
    'Could not check voice server — Start call will try anyway.';});}
function closeVoice(){$('voiceOverlay').classList.remove('open');
  if(voiceCall){try{voiceCall.end();}catch(e){}voiceCall=null;}
  $('callStart').classList.remove('hidden');$('callEnd').classList.add('hidden');
  $('callState').textContent='Ready to talk';$('callTimer').textContent='00:00';
  mascotState('idle');}
$('callBtn').onclick=openVoice;$('openCallBtn').onclick=openVoice;
$('voiceClose').onclick=closeVoice;
function callLog(who,text){const d=document.createElement('div');d.className='todo';
  d.textContent=who+': '+text;$('callTranscript').appendChild(d);
  d.scrollIntoView({behavior:'smooth'});}
$('callStart').onclick=async()=>{
  if(typeof WVoiceCall==='undefined'){
    $('voiceNote').textContent='Voice-call client failed to load — reload the page.';
    return;}
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){
    $('voiceNote').textContent='Microphone unavailable in this browser/context. Open W Agent over HTTPS in Chrome.';
    mascotState('error');return;}
  voiceCall=new WVoiceCall({voice:$('callVoice').value,
    onState:s=>{const st=s.state||s;
      $('callState').textContent=st+(s.muted?' (muted)':'');
      mascotState(st==='ended'?'idle':'talking');},
    onTimer:t=>{$('callTimer').textContent=t.display||t;},
    onTranscript:e=>{if(e.final!==false&&e.text)
      callLog(e.role==='agent'?'W Agent':'You',e.text);},
    onAgentSpeaking:speaking=>mascotState(speaking?'talking':'listening'),
    onError:e=>{callLog('Error',e.message||e.code||'call error');
      $('voiceNote').textContent='Call error: '+(e.message||e.code||'unknown')+
        ' — check mic permission, HTTPS and voice provider keys.';
      mascotState('error');},
    onEnded:()=>{$('callState').textContent='Call ended';
      $('callStart').classList.remove('hidden');$('callEnd').classList.add('hidden');
      voiceCall=null;mascotState('idle');}});
  try{$('callState').textContent='Connecting…';mascotState('thinking');
    await voiceCall.start();
    $('callStart').classList.add('hidden');$('callEnd').classList.remove('hidden');
    $('callState').textContent='In call';
  }catch(e){voiceCall=null;
    $('callState').textContent='Could not start call';
    $('voiceNote').textContent='Mic/call failed: '+e.message+
      ' — allow microphone permission and use HTTPS.';
    mascotState('error');}};
$('callMute').onclick=()=>{if(!voiceCall){toast('Start the call first');return;}
  callMuted=voiceCall.toggleMute?voiceCall.toggleMute():!callMuted;
  $('callMute').querySelector('span').textContent=callMuted?'Unmute':'Mute';
  mascotState(callMuted?'idle':'listening');};
const ptt=$('callPtt');
ptt.addEventListener('pointerdown',()=>{if(voiceCall&&voiceCall.ptt){voiceCall.ptt(true);mascotState('listening');}});
['pointerup','pointerleave','pointercancel'].forEach(ev=>
  ptt.addEventListener(ev,()=>{if(voiceCall&&voiceCall.ptt)voiceCall.ptt(false);}));
$('callEnd').onclick=()=>{if(voiceCall)voiceCall.end();closeVoice();};
$('callSpeaker').onchange=e=>{if(voiceCall&&voiceCall.setSpeaker)
  voiceCall.setSpeaker(e.target.checked);};
$('callVoice').onchange=e=>{settings.voice=e.target.value;
  localStorage.setItem('wa_set',JSON.stringify(settings));fillSettings();
  if(voiceCall&&voiceCall.setVoice)voiceCall.setVoice(e.target.value);};
$('callSpeed').oninput=e=>{$('callSpeedVal').textContent=e.target.value+'×';
  settings.voiceSpeed=+e.target.value;
  localStorage.setItem('wa_set',JSON.stringify(settings));};

/* ---------- realtime + reminders (owner) ---------- */
let rtClient=null,reminderTimer=null;
function initRealtime(){if(!isOwner()||rtClient||typeof WRealtime==='undefined')return;
  try{let dev=localStorage.getItem('wa_device');
    if(!dev){dev=Math.random().toString(36).slice(2);localStorage.setItem('wa_device',dev);}
    rtClient=new WRealtime({deviceId:dev});
    rtClient.subscribe('chat:'+chatId);
    rtClient.on('*',(d,m)=>{if(m&&m.channel&&m.channel.startsWith('subagent:')&&window.WPanels)
        WPanels.load('subagents').catch(()=>{});
      if(d&&(d.type==='tool'||d.type==='plan'))setStatus('Live: '+(d.tool||d.type));});
    rtClient.on('browser:frame',d=>{if(d&&d.base64){const img=$('fleetFrame');
      img.src='data:'+(d.mime||'image/jpeg')+';base64,'+d.base64;
      img.classList.remove('hidden');}});
    rtClient.on('browser:state',()=>{mascotState('searching');
      if($('computerPanel').classList.contains('open')&&window.WPanels)
        WPanels.loadComputer('fleet').catch(()=>{});});
    ['terminal:output','terminal:state','terminal:takeover','terminal:approval','terminal:exit']
      .forEach(ev=>rtClient.on(ev,d=>{if(window.WPanels&&WPanels.terminalMessage)
        WPanels.terminalMessage({event:ev,data:d});}));
  }catch(e){}}
function startReminders(){if(!isOwner()||reminderTimer)return;
  reminderTimer=setInterval(async()=>{try{
    const r=await fetch('/api/reminders');if(!r.ok)return;
    const d=await r.json();
    const el=$('reminders');if(el)el.innerHTML=d.reminders.map(x=>
      '<div class="todo">'+escH(x.text)+' — '+
      escH(new Date(x.at).toLocaleTimeString())+'</div>').join('')||'None';
    d.reminders.forEach(x=>{if(x.at<=Date.now()&&!x._fired){x._fired=1;
      addMsg('assistant','Reminder: '+x.text);toast('Reminder: '+x.text);}});
  }catch(e){}},30000);}

/* ---------- PWA install ---------- */
let deferredInstall=null;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();
  deferredInstall=e;$('installBtn').classList.remove('hidden');});
$('installBtn').onclick=async()=>{if(deferredInstall){deferredInstall.prompt();
  await deferredInstall.userChoice;}};
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});

/* ---------- helpers for panels.js ---------- */
const WA={api,escH,chatId:()=>chatId,toast,mascotState,showView,openComputer,
  addAssistantMsg:text=>{addMsg('assistant',text);
    history.push({role:'assistant',content:text,at:Date.now()});persistHistory();},
  refreshProviders:loadProviders,
  uiTool:async(name,args)=>{mascotState(/browser|search/.test(name)?'searching':'thinking');
    try{const d=await apiJson('/api/tool',{method:'POST',
      body:JSON.stringify({name,args:args||{},chatId})});
      mascotState(d&&d.error?'error':'done');
      setTimeout(()=>mascotState('idle'),900);return d;}
    catch(e){mascotState('error');return{error:e.message};}}};
window.WA=WA;

/* ---------- boot ---------- */
fillSettings();mountMascots();
fetch('/api/auth/status').then(r=>r.json()).then(d=>{
  needsSetup=!!d.needsSetup;
  if(d.loggedIn&&d.role)enterApp(d.role,d.username);
  else showAuth();
}).catch(()=>showAuth());
