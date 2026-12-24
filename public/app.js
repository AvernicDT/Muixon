import { openTerminal } from './terminal.js';
import { importFreebuffMessages } from './freebuff-import.js';
import { openProjectTerminal } from './project-terminal.js';
const $ = id => document.getElementById(id);
const saved = (key, fallback) => { try { return JSON.parse(localStorage.getItem(`muixon.${key}`)) ?? fallback; } catch { return fallback; } };
const save = (key, value) => { try { localStorage.setItem(`muixon.${key}`, JSON.stringify(value)); } catch { $('footer-status').textContent = 'Browser storage is full. Export important chat text.'; } };
const modelGroups = { nvidia: 'NVIDIA Build · Free endpoints', local: 'Local · No API limits', openrouter: 'OpenRouter · Free models', horde: 'AI Horde · Keyless community models', opencode: 'OpenCode · Free models', freebuff: 'Freebuff · Official client' };
const translations = {
  en: { chat:'Free Chat', code:'Code Mode', free:'Free models', model:'Model', newChat:'New chat', sessions:'Sessions', files:'Files', extensions:'Skills & MCPs', docs:'Documentation', providers:'Providers', clear:'Clear chat', stop:'Stop', run:'Run', send:'Send', commands:'Allow terminal commands', cloud:'Your message is sent to the selected model provider.', images:'Image generator', image:'Create image', web:'Web search', downloads:'Download apps', status:'System status' },
  pt: { chat:'Chat livre', code:'Modo código', free:'Modelos gratuitos', model:'Modelo', newChat:'Novo chat', sessions:'Sessões', files:'Arquivos', extensions:'Skills e MCPs', docs:'Documentação', providers:'Provedores', clear:'Limpar chat', stop:'Parar', run:'Executar', send:'Enviar', commands:'Permitir comandos de terminal', cloud:'Sua mensagem é enviada ao provedor selecionado.', images:'Gerador de imagens', image:'Criar imagem', web:'Pesquisar na web', downloads:'Baixar apps', status:'Status do sistema' },
};
const state = {
  mode: saved('mode','chat'), language: saved('language','en'), selectedModel: saved('model',''),
  sessions: saved('sessions',[]), active: saved('active',null), extensions: saved('extensions',[]),
  folder: '', folderPath: '.', pending: [], models: [], status: {}, defaultFolder: '', running: null,
  imageModels: [], imageStatus: {}, imageModel: saved('imageModel','klein'), searchMode: false, imageMode: false,
  account: null, hasAccount: false, revision: 0, remote: false, requiresAuth: false, deleted: saved('deleted',[]), openCodeAccount:{state:'unknown'},
};
if (!['chat','code'].includes(state.mode)) state.mode = 'chat';
let active = () => state.sessions.find(session => session.id === state.active && session.mode === state.mode);
const currentModel = () => state.models.find(model => model.id === state.selectedModel);
let fileRequest = 0;
let editor;
let syncTimer, syncing = false, syncQueued = false;
let installPrompt;
let oauthPoll, localInstall, localPoll;

async function api(path, data, signal) {
  const response = await fetch(`/api/${path}`, data === undefined ? {signal} : { method: 'POST', headers: { 'Content-Type':'application/json' }, body:JSON.stringify(data), signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}

function persist() {
  save('sessions', state.sessions); save('active', state.active); save('mode', state.mode); save('deleted', state.deleted);
  scheduleSync();
}

function syncedState() {
  return { sessions: state.sessions, extensions: state.extensions, deleted: state.deleted, language: state.language, model: state.selectedModel, theme: document.documentElement.dataset.theme };
}

function scheduleSync() { if (state.account) { clearTimeout(syncTimer); syncTimer = setTimeout(syncAccount, 400); } }

function mergeAccount(remote) {
  if (!remote) return;
  const deleted = new Set([...(remote.deleted || []), ...state.deleted]);
  const sessions = new Map((remote.sessions || []).map(session => [session.id, session]));
  for (const session of state.sessions) {
    const other = sessions.get(session.id);
    if (!other || (session.updated || session.created) >= (other.updated || other.created)) sessions.set(session.id, session);
  }
  state.deleted = [...deleted]; state.sessions = [...sessions.values()].filter(session => !deleted.has(session.id)).sort((a,b) => b.created - a.created);
  const extensions = new Map((remote.extensions || []).map(extension => [extension.id,extension]));
  for (const extension of state.extensions) extensions.set(extension.id,extension);
  state.extensions = [...extensions.values()].filter(extension=>!deleted.has(extension.id));
  save('extensions',state.extensions);
  if (!active()) state.active = state.sessions.find(session => session.mode === state.mode)?.id || null;
  state.folder = active()?.folder || ''; persist(); renderSessions(); renderMessages(); renderWorkspace(); renderFiles();
}

async function syncAccount() {
  if (!state.account) return;
  if (syncing) { syncQueued = true; return; }
  syncing = true;
  try {
    const result = await api('account/sync',{revision:state.revision,state:syncedState()});
    state.revision = result.revision;
    if(result.conflict) { mergeAccount(result.state); syncQueued = true; }
    $('account-sync-status').textContent = result.conflict ? 'Merging changes…' : 'Chats and skills synchronized';
  } catch(error) { $('account-sync-status').textContent=error.message; }
  finally { syncing=false; if(syncQueued){syncQueued=false;scheduleSync();} }
}

function renderAccount() {
  const loggedIn = Boolean(state.account);
  $('account-signed-in').hidden = !loggedIn; $('account-form').hidden = loggedIn;
  $('account-name-field').hidden = state.hasAccount || state.remote; $('account-submit').textContent = state.hasAccount || state.remote ? 'Log in' : 'Create account';
  $('account-name').textContent = state.account?.name || ''; $('settings').textContent = state.account?.name?.[0]?.toUpperCase() || 'M';
  $('account-submit').disabled = state.remote && !state.hasAccount;
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formStatus(id, text, error = false) {
  const node = $(id); node.textContent = text; node.classList.toggle('error',error);
}

function applyLanguage() {
  const strings = translations[state.language] || translations.en;
  document.documentElement.lang = state.language;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = strings[node.dataset.i18n];
  $('language').value = state.language;
  $('chat-input').placeholder = state.language === 'pt' ? 'Escreva sua mensagem…' : 'Write your message…';
  $('code-input').placeholder = state.language === 'pt' ? 'Descreva uma tarefa na pasta selecionada…' : 'Describe a task to run in the selected folder…';
  renderWorkspace();
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('theme').textContent = theme === 'dark' ? '☾' : '☀';
  save('theme',theme);
  scheduleSync();
}

function renderModels() {
  const select = $('model'); select.replaceChildren();
  for (const [provider,label] of Object.entries(modelGroups)) {
    const group = make('optgroup'); group.label = label;
    for (const model of state.models.filter(item => item.provider === provider)) {
      const label = model.health?.state==='limited'?' · Limit reached':model.health?.state==='failed'?' · Test failed':model.ready===false?(model.provider==='local'||model.localEngine?' · Download':' · Connect'):model.route&&model.route!==model.provider?` · via ${model.route}`:'';
      const option = make('option', '', `${model.name}${state.mode==='code'&&model.tools===false?' · Chat only':''}${label}`); option.value = model.id; group.append(option);
    }
    if (group.children.length) select.append(group);
  }
  if (!state.models.some(model => model.id === state.selectedModel)) state.selectedModel = keylessModel()?.id || state.models.find(model=>model.ready)?.id || state.models[0]?.id || '';
  select.value = state.selectedModel;
  updateProviderNote();
}

function keylessModel() {
  const local=state.models.find(model=>model.provider==='local'&&model.ready&&model.health?.state!=='failed'&&(state.mode!=='code'||model.tools!==false));
  if(local)return local;
  const available=state.models.filter(model=>model.provider==='horde'&&model.ready&&model.health?.state!=='limited'&&(state.mode!=='code'||model.tools!==false));
  const recommended=available.filter(model=>/^(google\/gemma|Qwen\/Qwen|koboldcpp\/(?:Llama-3\.2-3B-Instruct|gemma-4-E4B-it|Qwen2\.5-1\.5B-Instruct))/i.test(model.model));
  return (recommended.length?recommended:available).sort((a,b)=>(a.queued/Math.max(a.workers,1))-(b.queued/Math.max(b.workers,1)))[0];
}

function chooseKeyless() {
  const model=keylessModel();if(!model)return;
  state.selectedModel=model.id;save('model',model.id);renderModels();scheduleSync();
  $('footer-status').textContent=`${model.name} selected · no API key required`;
}

function selectModel(model) {
  state.selectedModel=model.id;save('model',model.id);renderModels();scheduleSync();
}

function freebuffAlternative(model) {
  const ids={
    'opencode:nemotron-3.5-lightning-free':'freebuff:nemotron-3.5-lightning',
    'nvidia:nvidia/nemotron-3.5-lightning-30b-a3b':'freebuff:nemotron-3.5-lightning',
    'opencode:flint-v1.1-free':'freebuff:flint-1.1',
    'opencode:deepseek-v4.1-flash-free':'freebuff:deepseek-v4.1-flash-efficient',
  };
  return state.models.find(item=>item.id===ids[model?.id]&&item.ready);
}

async function openCodeLogin() {
  if(state.remote||!state.status.opencode)return;
  try{
    if($('provider-dialog').open)$('provider-dialog').close();
    await openTerminal({kind:'opencode-login'});
    $('terminal-dialog').addEventListener('close',()=>refreshModels(true),{once:true});
  }catch(error){$('provider-dialog').showModal();formStatus('provider-status',error.message,true);}
}

let testingModel = null;
function renderModelLibrary() {
  const search=$('library-search').value.trim().toLowerCase(), provider=$('library-provider').value;
  const models=state.models.filter(model=>(!provider||model.provider===provider)&&(!search||`${model.name} ${model.model}`.toLowerCase().includes(search)));
  $('library-count').textContent=`${models.length} of ${state.models.length} model choices`;
  const rows=models.map(model=>{
    const row=make('div','library-row'),info=make('div','library-info');
    info.append(make('strong','',model.name));
    const features=[modelGroups[model.provider]?.split(' · ')[0],model.nativeTier,model.localEngine?'On-device inference':model.verifiedFree?'Price verified':null,model.vision?'Vision':null,model.tools?'Tools':null,model.reasoning?'Reasoning':null,model.contextWindow?`${Math.round(model.contextWindow/1000)}k context`:null,model.route&&model.route!==model.provider?`via ${model.route}`:null].filter(Boolean);
    info.append(make('small','',features.join(' · ')));
    const status=model.health?.state==='passed'?'Live response verified':model.health?.state==='limited'?'Provider limit reached':model.health?.state==='failed'?'Connection test failed':model.provider==='freebuff'?'Native picker controls availability':model.ready?'Ready to use':model.provider==='local'||model.localEngine?'Install first':model.provider==='opencode'?'Awaiting live pricing catalog':'Connect provider';
    info.append(make('span',`library-health ${model.health?.state || ''}`,status));
    const actions=make('div','library-actions'),choose=make('button','secondary',state.selectedModel===model.id?'Selected':'Select');
    choose.disabled=Boolean(state.running);choose.onclick=()=>{selectModel(model);$('model-library-dialog').close();$('footer-status').textContent=`${model.name} selected`;};
    const test=make('button','secondary',model.provider==='freebuff'?'Open picker':testingModel===model.id?'Testing…':'Test');
    test.disabled=!model.ready||Boolean(testingModel)||Boolean(state.running);test.onclick=async()=>{
      if(model.provider==='freebuff'){selectModel(model);await launchFreebuff('',{modelId:model.id});return;}
      await testModel(model,'library-status');
    };
    actions.append(choose,test);row.append(info,actions);return row;
  });
  $('library-models').replaceChildren(...rows);
}

async function testModel(model, resultId) {
  if(testingModel)return;
  if(model.provider==='freebuff'){await launchFreebuff('Reply briefly: what is two plus two?',{test:true,modelId:model.id});return;}
  testingModel=model.id;$('test-model').disabled=true;renderModelLibrary();formStatus(resultId,`Testing ${model.name}…`);
  try{
    const result=await api('model-test',{model:model.id});
    const latest=state.models.find(item=>item.id===model.id);if(latest)latest.health=result.health;
    renderModels();formStatus(resultId,result.ok?`${model.name} passed through ${result.provider}: ${result.answer}`:result.error,!result.ok);
  }catch(error){formStatus(resultId,error.message,true);}
  finally{testingModel=null;$('test-model').disabled=false;renderModelLibrary();}
}

function renderProviders() {
  for (const provider of Object.keys(modelGroups)) {
    const status = $(`${provider}-status`); const ready = Boolean(state.status[provider]);
    status.textContent = ready ? (provider === 'local'?'Installed':provider === 'horde'?'Keyless ready':provider === 'opencode' || provider === 'freebuff' ? 'Installed' : 'Key available') : (provider === 'local'?'Download available':provider === 'opencode' || provider === 'freebuff' ? 'Not detected' : 'Not connected');
    status.classList.toggle('connected',ready);
  }
  $('connection-count').textContent = Object.values(state.status).filter(Boolean).length;
  const opencode = state.models.filter(model=>model.provider==='opencode'&&model.verifiedFree&&!model.localEngine);
  const limited = opencode.filter(model=>model.health?.state==='limited').length;
  const accountState=state.openCodeAccount?.state;
  const accountText=accountState==='connected'?'Account connected.':accountState==='anonymous'?'Using anonymous free allowance. Sign in if your limit is reached.':'';
  $('opencode-health-info').textContent=opencode.length?`${opencode.length} free chat models.${limited?` ${limited} model${limited===1?'':'s'} reported a free usage limit.`:''} ${accountText}`:state.status.opencode?'Waiting for OpenCode’s live model catalog.':'OpenCode is unavailable on this host.';
  $('opencode-login').disabled=state.remote||!state.status.opencode;
  for (const provider of ['cloudflare','comfyui']) { const indicator=$(`${provider}-status`),ready=Boolean(state.imageStatus[provider]); indicator.textContent=ready?'Connected':'Not connected'; indicator.classList.toggle('connected',ready); }
  $('huggingface-status').textContent=state.imageStatus.huggingfaceKey?'Token connected':'Keyless ready';
  const local=$('local-install-model'),previous=local.value;
  local.replaceChildren(...state.models.filter(model=>model.provider==='local').map(model=>{const option=make('option','',`${model.name}${model.installed?' · Installed':` · ${(model.downloadBytes/1e9).toFixed(1)} GB`}`);option.value=model.id;return option;}));
  if([...local.options].some(option=>option.value===previous))local.value=previous;
  $('install-local').disabled=state.remote||!local.options.length||Boolean(localInstall);
  const downloading=state.models.find(model=>model.provider==='local'&&model.installProgress!==null&&model.installProgress!==undefined);
  if(downloading&&!localInstall){$('local-progress').hidden=false;$('local-progress').value=downloading.installProgress;$('local-install-status').textContent=`Downloading ${downloading.name} · ${downloading.installProgress}%`;$('install-local').disabled=true;if(!localPoll)localPoll=setInterval(async()=>{try{const result=await api('catalog');state.models=result.models;state.status=result.status;renderModels();renderProviders();}catch{}},5000);}
  else if(localPoll&&!localInstall){clearInterval(localPoll);localPoll=null;$('local-progress').hidden=true;$('local-install-status').textContent='Local model download finished.';}
  updateProviderNote();
  if($('model-library-dialog').open)renderModelLibrary();
}

function updateProviderNote() {
  const model = currentModel(), note = $('provider-note');
  note.replaceChildren(); note.hidden = true;
  if (!model) return;
  $('model-test-name').textContent=`Selected model: ${model.name}${model.route&&model.route!==model.provider?` (via ${model.route})`:''}`;
  $('model-test-result').textContent=model.health?`${model.health.state === 'passed'?'Passed':model.health.state==='limited'?'Provider limited':'Failed'} · ${model.health.message}`:'';
  const ready=model.ready??Boolean(state.status[model.provider]);
  const text = state.requiresAuth ? 'Sign in to your Muixon account to use the server.' : state.imageMode ? '' : model.provider === 'freebuff' ? `Use ${model.name} in the embedded Freebuff picker. ${model.nativeTier||'Availability depends on your native plan.'}`
    : model.health?.state==='limited'?model.health.message:!ready?(model.provider==='local'||model.localEngine?'Download this local model once to use it directly in Muixon.':`${modelGroups[model.provider].split(' · ')[0]} needs to be connected before you can send.`)
    : model.localEngine?'Official OpenCode agent using the installed local model. No hosted usage quota.':model.route&&model.route!==model.provider?`This engine uses the same model through ${model.route}.`:model.provider==='horde'?`Free anonymous access · ${model.workers} online worker${model.workers===1?'':'s'}. Queue times vary.`:model.provider==='local'?'Local inference · no provider key or usage quota.':model.provider==='opencode'&&model.verifiedFree?`Official OpenCode free model${model.vision?' · Vision':''}${model.tools?' · Tools':''}${model.contextWindow?` · ${Math.round(model.contextWindow/1000)}k context`:''}. Shared usage limits apply.`:'';
  if (text) {
    note.hidden = false; note.append(make('span','',text));
    if(state.requiresAuth||!ready||model.provider==='freebuff'||model.health?.state==='limited') {
      const button = make('button','secondary',state.requiresAuth?'Log in':model.provider === 'freebuff' ? 'Open Freebuff' : 'Providers');
      button.onclick = state.requiresAuth ? ()=>$('account-dialog').showModal() : model.provider === 'freebuff' ? () => launchFreebuff() : () => { $('provider-dialog').showModal();if(model.provider==='local'||model.localEngine)$('local-install-model').value=`local:${model.model}`; }; note.append(button);
    }
    if(!state.requiresAuth&&(!ready||model.health?.state==='limited'||model.provider==='opencode'||model.provider==='nvidia')&&keylessModel()) { const button=make('button','primary','Use keyless chat');button.onclick=chooseKeyless;note.append(button); }
    if(!state.remote&&!model.localEngine&&(model.provider==='opencode'||model.route==='opencode')&&state.openCodeAccount?.state==='anonymous'){
      const login=make('button','secondary','OpenCode sign-in');login.onclick=openCodeLogin;note.append(login);
    }
    const offlineAgent=state.models.find(item=>item.localEngine&&item.ready&&item.tools);
    if(offlineAgent&&!model.localEngine&&(model.provider==='opencode'||model.route==='opencode')&&(model.health?.state==='limited'||state.openCodeAccount?.state==='anonymous')){const button=make('button','secondary','Use OpenCode locally');button.onclick=()=>selectModel(offlineAgent);note.append(button);}
    const alternative=freebuffAlternative(model);
    if(alternative&&!state.remote&&(model.health?.state==='limited'||!ready)){
      const button=make('button','secondary',`Open ${alternative.name} in Freebuff`);
      button.onclick=()=>{const userMessage=active()?.messages.findLast(message=>message.role==='user');selectModel(alternative);launchFreebuff(userMessage?.content||'',{modelId:alternative.id,record:Boolean(userMessage),originalPrompt:userMessage?.content});};note.append(button);
    }
  }
}

function newSession(create = false) {
  state.active = null; state.folder = ''; state.folderPath = '.'; state.pending = [];
  $('chat-input').value = ''; $('code-input').value = '';
  if (create) ensureSession();
  persist(); renderWorkspace(); renderSessions(); renderMessages(); renderAttachments(); renderFiles();
  (state.mode === 'chat' ? $('chat-input') : $('code-input')).focus();
}

function ensureSession() {
  let session = active();
  if (!session) {
    session = { id:crypto.randomUUID(), mode:state.mode, title:'New chat', folder:state.folder, messages:[], created:Date.now(), updated:Date.now() };
    state.sessions.unshift(session); state.active = session.id;
  }
  return session;
}

function selectSession(session) {
  if (state.running) return;
  state.active = session.id; state.folder = session.folder || ''; state.folderPath = '.'; state.pending = [];
  $('chat-input').value = ''; $('code-input').value = '';
  persist(); renderWorkspace(); renderSessions(); renderMessages(); renderAttachments(); renderFiles();
}

function renderSessions() {
  const list = $('sessions'); list.replaceChildren();
  const all = state.sessions.filter(session => session.mode === state.mode);
  const search = $('session-search').value.trim().toLowerCase();
  const sessions = all.filter(session => !search || [session.title,...session.messages.map(message=>message.content)].some(value=>String(value||'').toLowerCase().includes(search)));
  $('session-count').textContent = search ? `${sessions.length}/${all.length}` : all.length;
  if (!sessions.length) list.append(make('p','session-empty',search ? 'No matching conversations.' : state.language === 'pt' ? 'Nenhuma sessão ainda.' : 'Your conversations will appear here.'));
  for (const session of sessions) {
    const row = make('div',`session-item${session.id === state.active ? ' active' : ''}`);
    const button = make('button','session-select'); button.disabled = Boolean(state.running);
    button.append(make('span','',session.mode === 'code' ? '‹›' : '◫'),make('span','session-title',session.title));
    button.title = session.title; button.onclick = () => selectSession(session);
    const remove = make('button','session-delete','×'); remove.title = 'Delete session'; remove.setAttribute('aria-label',`Delete ${session.title}`); remove.disabled = Boolean(state.running);
    remove.onclick = () => { if (!confirm(`Delete “${session.title}”?`)) return; state.deleted.push(session.id); state.sessions = state.sessions.filter(item => item.id !== session.id); if (state.active === session.id) newSession(); else { persist(); renderSessions(); } };
    row.append(button,remove); list.append(row);
  }
}

function showSessionTools() {
  const session=active();
  $('session-name').value=session?.title||'';
  for(const id of ['session-name','session-rename','session-markdown','session-json'])$(id).disabled=!session;
  $('session-freebuff').hidden=!session?.nativeFreebuff||state.remote;
  formStatus('session-result','');$('session-dialog').showModal();
}

function downloadConversation(format) {
  const session=active();if(!session)return;
  const name=(session.title||'Muixon conversation').replace(/[^a-zA-Z0-9._ -]/g,'').trim().slice(0,70)||'muixon-conversation';
  const content=format==='json'?JSON.stringify({format:'muixon-conversation',version:1,conversation:{title:session.title,mode:session.mode,messages:session.messages}},null,2)
    : [`# ${session.title}`, ...session.messages.map(message=>{
      const heading=message.role==='user'?'User':message.model||'Assistant';
      const sources=(message.sources||[]).map(source=>`- ${source.title}: ${source.url}`).join('\n');
      return [`## ${heading}`,message.content,message.reasoning&&`### Reasoning\n${message.reasoning}`,message.console&&`### Command output\n\`\`\`\n${message.console}\n\`\`\``,sources&&`### Sources\n${sources}`,message.error&&`Error: ${message.error}`].filter(Boolean).join('\n\n');
    })].join('\n\n');
  const url=URL.createObjectURL(new Blob([content],{type:format==='json'?'application/json':'text/markdown'}));
  const link=make('a');link.href=url;link.download=`${name}.${format==='json'?'json':'md'}`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  formStatus('session-result','Conversation exported.');
}

function importedMessage(message) {
  if(!message||!['user','assistant'].includes(message.role)||typeof message.content!=='string')throw new Error('A conversation message is invalid.');
  const result={role:message.role,content:message.content};
  for(const key of ['model','reasoning','console','error'])if(typeof message[key]==='string')result[key]=message[key];
  if(Array.isArray(message.activity))result.activity=message.activity.filter(item=>typeof item==='string');
  if(Array.isArray(message.sources))result.sources=message.sources.filter(item=>item&&typeof item.title==='string'&&typeof item.url==='string'&&/^https?:\/\//i.test(item.url)).map(({title,url,excerpt})=>({title,url,excerpt:typeof excerpt==='string'?excerpt:''}));
  if(Array.isArray(message.attachments))result.attachments=message.attachments.filter(item=>item&&typeof item.name==='string'&&typeof item.type==='string'&&typeof item.data==='string'&&item.data.length<=7*1024*1024&&(!item.type.startsWith('image/')||/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(item.data))).map(({name,type,data})=>({name,type,data}));
  return result;
}

async function importConversation(file) {
  if(!file)return;
  if(file.size>12*1024*1024)throw new Error('Conversation imports are limited to 12 MB.');
  const text=(await file.text()).replace(/^\uFEFF/, '');
  let title=file.name.replace(/\.[^.]+$/,''),mode='chat',messages;
  if(/\.json$/i.test(file.name)){
    const value=JSON.parse(text),conversation=value?.conversation;
    if(Array.isArray(value))messages=importFreebuffMessages(value);
    else {
      if(value?.format!=='muixon-conversation'||value.version!==1||!Array.isArray(conversation?.messages)||conversation.messages.length>1000)throw new Error('Choose a Muixon or Freebuff conversation export.');
      title=typeof conversation.title==='string'?conversation.title:title;mode=conversation.mode==='code'&&!state.remote?'code':'chat';messages=conversation.messages.map(importedMessage);
    }
  }else{
    if(!text.trim()||text.includes('\0'))throw new Error('Choose a readable Markdown or text conversation.');
    messages=[{role:'assistant',model:'Imported transcript',content:text}];
  }
  const session={id:crypto.randomUUID(),mode,title:title.slice(0,100)||'Imported conversation',folder:'',messages,created:Date.now(),updated:Date.now()};
  state.sessions.unshift(session);state.mode=mode;selectSession(session);$('session-dialog').close();$('footer-status').textContent='Conversation imported.';
}

function renderWorkspace() {
  const code = state.mode === 'code'; const strings = translations[state.language] || translations.en;
  $('chat-tab').setAttribute('aria-selected',String(!code)); $('code-tab').setAttribute('aria-selected',String(code));
  $('code-tab').hidden = state.remote;
  $('chat-composer').hidden = code; $('code-composer').hidden = !code; $('file-panel').hidden = !code;
  $('project-actions').hidden = !code || !state.folder || state.remote;
  $('workspace-path').hidden = !code; $('workspace-path').textContent = state.folder || 'No folder selected';
  $('current-label').textContent = code ? strings.code : strings.chat;
  $('welcome-heading').textContent = code ? (state.language === 'pt' ? 'Como posso ajudar?' : 'How can I help?') : strings.chat;
  $('welcome-description').textContent = code ? (state.language === 'pt' ? 'Escolha uma pasta e descreva uma tarefa para o agente.' : 'Choose a project folder and describe a task. The agent can inspect and edit the files in your workspace.') : (state.language === 'pt' ? 'Faça perguntas, explore ideias e converse com o modelo selecionado.' : 'Ask a question, explore an idea, or work through a problem with your selected model.');
  $('folder-label').textContent = state.folder ? state.folder.split(/[\\/]/).filter(Boolean).at(-1) || state.folder : 'Choose folder';
  $('folder').title = state.folder || 'Choose local folder';
  $('clear').textContent = code ? (state.language === 'pt' ? 'Limpar sessão' : 'Clear session') : strings.clear;
}

function setMode(mode) {
  if (state.running || state.mode === mode || (state.remote && mode === 'code')) return;
  state.mode = mode;
  const session = state.sessions.find(item => item.mode === mode);
  if (session) selectSession(session); else newSession();
}

function renderText(container,text) {
  container.replaceChildren();
  const parts = String(text || '').split(/```(?:[^\n]*)\n?/);
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) container.append(document.createTextNode(parts[i]));
    else { const pre=make('pre'); pre.append(make('code','',parts[i].replace(/\n$/, ''))); container.append(pre); }
  }
}

function messageNode(message) {
  const row = make('article',`message ${message.role}`);
  if (message.role === 'assistant') row.append(make('div','marker','M'));
  const body = make('div','message-content');
  if (message.role === 'assistant') body.append(make('div','message-label',message.model || 'Muixon'));
  if (message.reasoning) {
    const reasoning = make('details','reasoning'); reasoning.append(make('summary','','Reasoning'),make('p','',message.reasoning)); body.append(reasoning);
  }
  if (message.activity?.length) {
    const activity = make('details','activity'); activity.append(make('summary','',`${message.activity.length} activity event${message.activity.length === 1 ? '' : 's'}`));
    for (const event of message.activity) activity.append(make('div','',event)); body.append(activity);
  }
  if(message.console){const panel=make('details','activity');panel.append(make('summary','','Command output'));const pre=make('pre','console-output',message.console);panel.append(pre);body.append(panel);}
  const content = make('div','message-text'); renderText(content,message.content); body.append(content);
  if (message.sources?.length) {
    const links=make('div','sources'); links.append(make('strong','','Web sources'));
    message.sources.forEach((source,index)=>{ if(!/^https?:\/\//i.test(source.url))return;const link=make('a','source-link',`[${index+1}] ${source.title}`);link.href=source.url;link.target='_blank';link.rel='noopener noreferrer';links.append(link); }); body.append(links);
  }
  if (message.image?.url && /^\/api\/image-files\/[a-f\d-]+\.(png|jpg|webp)$/.test(message.image.url)) {
    const panel=make('div','generated-image');const img=make('img');img.src=message.image.url;img.alt=message.image.prompt||'Generated image';const link=make('a','secondary','Download image');link.href=message.image.url;link.download=message.image.filename;panel.append(img,link);body.append(panel);
  }
  for (const attachment of message.attachments || []) {
    if (attachment.type.startsWith('image/') && /^data:image\//.test(attachment.data)) { const img = make('img','message-img'); img.src = attachment.data; img.alt = attachment.name; body.append(img); }
    else body.append(make('div','message-file',`Attached · ${attachment.name}`));
  }
  if (message.error) body.append(make('div','message-error',message.error));
  if (message.content) {
    const copy=make('button','message-copy','Copy text');
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(message.content);copy.textContent='Copied';}catch{$('footer-status').textContent='Clipboard access is unavailable.';}};
    body.append(copy);
  }
  row.append(body); return row;
}

function renderMessages(scroll = true) {
  const messages = active()?.messages || [], container = $('messages');
  $('welcome').hidden = messages.length > 0; container.replaceChildren(...messages.map(messageNode));
  if(active()?.nativeFreebuff && !state.remote){
    const session=active(),draft=session.messages.findLast(message=>message.nativeDraft);
    const card=make('div','native-session-card');card.append(make('span','',draft?'Freebuff task is awaiting a native response.':'Freebuff conversation · saved native responses are synced here.'));
    const button=make('button','secondary',draft?'Open pending Freebuff task':'Open Freebuff session');button.onclick=()=>launchFreebuff(draft?.content||'',{modelId:session.nativeFreebuff.modelId,continueSession:true,retryDraft:draft});card.append(button);container.append(card);
  }
  if (scroll) $('conversation').scrollTop = $('conversation').scrollHeight;
}

function renderAttachments() {
  const list = $('attachments'); list.replaceChildren();
  for (const attachment of state.pending) {
    const chip = make('div','attachment'); chip.append(make('span','',attachment.name));
    const remove = make('button','','×'); remove.setAttribute('aria-label',`Remove ${attachment.name}`); remove.onclick = () => { state.pending = state.pending.filter(item => item !== attachment); renderAttachments(); };
    chip.append(remove); list.append(chip);
  }
}

function readAttachment(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name}: Maximum attachment size is 5 MB.`);
  if (/\.(exe|dll|msi|bat|cmd|com|scr|apk|zip|rar|7z|tar|gz|jar)$/i.test(file.name)) throw new Error(`${file.name}: Executables and archives are not supported.`);
  if (['image/png','image/jpeg','image/webp'].includes(file.type)) return new Promise((resolve,reject) => { const reader = new FileReader(); reader.onload=()=>resolve({name:file.name,type:file.type,data:reader.result}); reader.onerror=reject; reader.readAsDataURL(file); });
  return file.text().then(data => { if (file.type.startsWith('image/')||data.includes('\0')||data.includes('\ufffd')) throw new Error(`${file.name}: Attach UTF-8 text or PNG, JPEG, or WEBP.`); return { name:file.name,type:file.type || 'text/plain',data }; });
}

async function setFolder(folder) {
  const result = await api('files',{folder});
  if(active()?.folder && active().folder!==result.folder)state.active=null;
  const session = ensureSession(); session.folder = result.folder; session.updated=Date.now(); state.folder = result.folder; state.folderPath = '.';
  if (!session.messages.length) session.title=result.folder.split(/[\\/]/).filter(Boolean).at(-1)||result.folder;
  save('recentProjects',[result.folder,...saved('recentProjects',[]).filter(item=>item!==result.folder)].slice(0,12));
  persist(); renderWorkspace(); renderSessions(); renderMessages(); renderFiles(result.files);
}

async function renderFiles(initial) {
  const request = ++fileRequest; const list = $('files'); list.replaceChildren();
  if (state.mode !== 'code' || !state.folder) return;
  try {
    const files = initial || (await api('files',{folder:state.folder,path:state.folderPath})).files;
    if (request !== fileRequest) return;
    if (state.folderPath !== '.') {
      const parent = make('button','file-row','↑  Parent folder'); parent.onclick = () => { const pieces=state.folderPath.split(/[\\/]/); pieces.pop(); state.folderPath=pieces.join('/') || '.'; renderFiles(); }; list.append(parent);
    }
    for (const file of files) {
      const row = make('button','file-row'); row.title = file.path; row.append(make('span','',file.directory ? '▸' : '▫'),make('span','',file.name));
      row.onclick = () => { if (file.directory) { state.folderPath = file.path; renderFiles(); } else openEditor(file.path); };
      list.append(row);
    }
    if (!files.length) list.append(make('p','session-empty','This folder is empty.'));
  } catch (error) { if (request === fileRequest) list.append(make('p','session-empty',error.message)); }
}

async function openEditor(file) {
  const draft={ folder:state.folder, path:file||'', original:'', revision:null, loading:Boolean(file), saving:false };
  editor=draft;
  $('editor-title').textContent=file?'Edit file':'New file';
  $('editor-path').value=file||(state.folderPath==='.'?'':`${state.folderPath}/`);
  $('editor-path').readOnly=Boolean(file);
  $('editor-text').value='';$('editor-text').disabled=draft.loading;$('editor-save').disabled=draft.loading;
  formStatus('editor-status',file?'Loading…':'');$('editor-dialog').showModal();
  if(!file){$('editor-path').focus();return;}
  try {
    const {text,revision}=await api('projects/read',{folder:draft.folder,path:file});
    if(editor!==draft)return;
    Object.assign(draft,{original:text,revision,loading:false});$('editor-text').value=text;
    $('editor-text').disabled=false;$('editor-save').disabled=false;formStatus('editor-status','');
  } catch(error){if(editor===draft)formStatus('editor-status',error.message,true);}
}

function closeEditor() {
  if(editor?.saving)return;
  if(editor&&!editor.loading&&$('editor-text').value!==editor.original&&!confirm('Discard the unsaved changes to this file?'))return;
  $('editor-dialog').close();editor=null;
}

async function startProjectTerminal(task) {
  if (!state.folder || state.remote) return;
  const folder=state.folder;
  if($('project-tasks-dialog').open)$('project-tasks-dialog').close();
  try { await openProjectTerminal(folder,task); }
  catch(error){$('footer-status').textContent=error.message;}
}

async function showProjectTasks() {
  const folder=state.folder, list=$('project-task-list');list.replaceChildren();
  formStatus('project-task-status','Reading project files…');$('project-tasks-dialog').showModal();
  try {
    const {tasks}=await api('projects/tasks',{folder});
    for(const task of tasks){
      const row=make('div','project-task'), info=make('div');info.append(make('strong','',task.label),make('code','',task.command));
      const run=make('button','primary','Run');run.onclick=()=>startProjectTerminal(task);row.append(info,run);list.append(row);
    }
    formStatus('project-task-status',tasks.length?'':'Open the terminal to run a command for this project.');
  } catch(error){formStatus('project-task-status',error.message,true);}
}

function setRunning(running) {
  $('stop').disabled = !running; [$('send'),$('run'),$('new-chat'),$('clear'),$('session-tools'),$('chat-tab'),$('code-tab'),$('folder'),$('model'),$('search-toggle'),$('image-toggle'),$('image-model')].forEach(node => {node.disabled = running;});
  $('code-status').textContent = running ? 'Running…' : 'Idle';
  renderSessions();
}

function useTime(milliseconds=0) {
  const day=new Date().toLocaleDateString('en-CA'), usage=saved('usage',{});
  if(milliseconds) { usage[day]=(usage[day]||0)+milliseconds; save('usage',usage); }
  $('usage-time').textContent=`${Math.floor((usage[day]||0)/60000)} min used today`;
}

function setImageMode(enabled) {
  if (state.running) return;
  state.imageMode=enabled; if(enabled) state.searchMode=false;
  $('image-toggle').setAttribute('aria-pressed',String(enabled)); $('search-toggle').setAttribute('aria-pressed',String(state.searchMode));
  $('image-select').hidden=!enabled; $('chat-input').placeholder=enabled?'Describe the image you want to generate…':'Write your message…';
  updateProviderNote();
}

function setSearchMode(enabled) {
  if(state.running)return;
  if(enabled)setImageMode(false);
  state.searchMode=enabled; $('search-toggle').setAttribute('aria-pressed',String(enabled));
}

async function launchFreebuff(prompt = '', options = {}) {
  const model = state.models.find(item=>item.id===options.modelId) || currentModel();
  try {
    if (state.remote) throw new Error('The Freebuff terminal is available on the Muixon host.');
    if (!state.status.freebuff) throw new Error('Install the official Freebuff CLI to use its models.');
    const session = options.test ? null : ensureSession();
    const chat = state.mode==='chat' || options.test;
    const folder = chat ? (await api('freebuff/session',{sessionId:session?.id || crypto.randomUUID()})).folder : state.folder || state.defaultFolder;
    const existingNative=session?.nativeFreebuff;
    const sameFolder=existingNative?.folder===folder;
    const resume = sameFolder&&existingNative?.chatId?existingNative.chatId:Boolean(existingNative&&(chat||options.continueSession)&&(!existingNative.folder||sameFolder));
    const attachments = options.test ? [] : (options.retryDraft?.attachments||state.pending).filter(item=>!item.type.startsWith('image/'));
    const prior = !options.test && !resume && prompt && session?.messages.length ? session.messages.slice(-20).map(message=>`${message.role}: ${message.content}`).join('\n\n') : '';
    const skills = options.test ? [] : state.extensions.filter(item=>item.type==='skill').map(item=>`${item.name}: ${item.content}`);
    const task = [...skills,prior&&`Previous conversation:\n${prior}`,prompt,...attachments.map(item=>`Attached file: ${item.name}\n${item.data}`)].filter(Boolean).join('\n\n');
    if ($('provider-dialog').open) $('provider-dialog').close();
    if ($('model-library-dialog').open) $('model-library-dialog').close();
    if ($('session-dialog').open) $('session-dialog').close();
    const nativeName=model?.provider==='freebuff'?model.name:'Freebuff';
    let draft=options.retryDraft;
    if(session){
      session.nativeFreebuff={...existingNative,modelId:model?.provider==='freebuff'?model.id:'freebuff:auto',folder,...(!sameFolder?{chatId:undefined}: {})};
      if(options.record){
        if(!session.messages.length)session.title=(options.originalPrompt||prompt||'Freebuff conversation').slice(0,65);
        draft={role:'user',content:options.originalPrompt||prompt,attachments,nativeFreebuff:true,nativeDraft:true,nativePrefix:task.trim().slice(0,97)};
        session.messages.push(draft);
        state.pending=[];$(state.mode==='code'?'code-input':'chat-input').value='';renderAttachments();
      }
      if(draft)draft.nativePrefix=task.trim().slice(0,97);
      session.updated=Date.now();persist();renderSessions();renderMessages();
    }
    const applyNative=session?(messages,chatId,nativeModel)=>{
      const id=chatId||session.nativeFreebuff.chatId||'exported';
      const previous=session.messages.filter(message=>message.nativeFreebuff&&!message.nativeDraft&&(message.nativeChatId===id||!message.nativeChatId||message.nativeChatId==='exported'));
      const userIds=new Set(previous.filter(message=>message.role==='user').map(message=>message.nativeId).filter(Boolean));
      const newUsers=messages.filter(message=>message.role==='user'&&(!message.nativeId||!userIds.has(message.nativeId)));
      const pending=session.messages.filter(message=>message.nativeDraft&&!newUsers.some(user=>message.nativeSubmitted&&String(user.content).trim().startsWith(message.nativePrefix||message.content)));
      const retained=session.messages.filter(message=>!message.nativeFreebuff||(!message.nativeDraft&&message.nativeChatId&&message.nativeChatId!==id&&message.nativeChatId!=='exported'));
      const oldLabels=new Map(previous.filter(message=>message.nativeId&&message.model&&message.model!=='Freebuff').map(message=>[message.nativeId,message.model]));
      const lastUser=messages.findLastIndex(message=>message.role==='user');
      const received=messages.map((message,index)=>{const label=oldLabels.get(message.nativeId)||(nativeModel&&index>lastUser&&message.model==='Freebuff'?`Freebuff · ${nativeModel}`:message.model);return {...message,nativeChatId:id,...(label?{model:label}:{})};});
      session.messages=[...retained,...received,...pending];
      if(chatId)session.nativeFreebuff.chatId=chatId;
      if(session.title==='New chat')session.title=(messages.find(message=>message.role==='user')?.content||'Freebuff conversation').slice(0,65);
      session.updated=Date.now();persist();renderSessions();renderMessages();
    }:undefined;
    const onExport=applyNative?raw=>applyNative(importFreebuffMessages(raw)):undefined;
    const onTranscript=applyNative?update=>{applyNative(update.messages,update.chatId,update.nativeModel);if(update.reply)$('footer-status').textContent='Freebuff response synced into the conversation.';}:options.test?update=>{if(update.reply)$('footer-status').textContent='Freebuff returned a native response.';}:undefined;
    const onSubmit=()=>{if(draft){draft.nativeSubmitted=true;session.updated=Date.now();persist();}$('footer-status').textContent='Freebuff task sent to the visible native client.';};
    const onClose=state=>{if(state.waiting)$('footer-status').textContent='Freebuff terminal closed before a completed response. Open the pending task to continue.';};
    await openTerminal({folder,prompt:task,model:nativeName,resume,onExport,onTranscript,onSubmit,onClose});
    $('footer-status').textContent = 'Freebuff terminal opened within Muixon.';
    return true;
  } catch(error) { $('footer-status').textContent = error.message; formStatus('provider-status',error.message,true);return false; }
}

async function submit() {
  if (state.running) return;
  const input = state.mode === 'code' ? $('code-input') : $('chat-input');
  const text = input.value.trim(), model = currentModel();
  if (!text && !state.pending.length) return;
  if (state.requiresAuth) { $('account-dialog').showModal(); return; }
  const imageRequest=state.mode==='chat'&&(state.imageMode||/\b(?:generate|create|draw|make|paint|render)\s+(?:me\s+|an?\s+|the\s+)?(?:image|picture|illustration|photo|artwork)\b|^\/image\b/i.test(text));
  const webRequest=state.mode==='chat'&&!imageRequest&&(state.searchMode||/\b(?:search the web|look up|latest|recent|today(?:'s)?|current|breaking news|weather forecast|this week|right now|as of now)\b/i.test(text));
  const modelReady=Boolean(model&&(model.ready??state.status[model.provider]));
  if(imageRequest && state.pending.length) { $('footer-status').textContent='Describe the image without attachments, or send the attachments in Free Chat.'; return; }
  if(imageRequest && !state.imageStatus[state.imageModels.find(item=>item.id===state.imageModel)?.provider]) { $('provider-dialog').showModal(); formStatus('provider-status','Connect the image provider for your selected model.'); return; }
  if (state.mode === 'code' && !state.folder) { openFolderDialog(); return; }
  if (state.mode === 'code' && model?.tools===false) { $('footer-status').textContent='Choose a tool-capable model for Code Mode.'; return; }
  if (!imageRequest && !webRequest && !modelReady) { $('provider-dialog').showModal(); return; }
  if (!imageRequest && model?.provider === 'freebuff' && modelReady) {
    if(state.pending.some(file=>file.type.startsWith('image/'))){$('footer-status').textContent='Use the native Freebuff terminal attachment workflow for images.';return;}
    let prompt=text;
    if(webRequest){try{const {sources}=await api('search',{query:text});prompt+=`\n\nWeb sources:\n${sources.map((source,index)=>`[${index+1}] ${source.title}\n${source.url}\n${source.excerpt}`).join('\n\n')}`;}catch(error){$('footer-status').textContent=error.message;return;}}
    await launchFreebuff(prompt,{record:true,originalPrompt:text}); return;
  }
  if (!imageRequest && modelReady && state.pending.some(file => file.type.startsWith('image/')) && !model.vision) { $('footer-status').textContent='Select a vision-capable model to send images.'; return; }
  const session = ensureSession();
  if (!session.messages.length) session.title = (text || state.pending[0]?.name || 'New chat').slice(0,65);
  const user = {role:'user',content:text, attachments:state.mode==='chat' ? state.pending : []};
  session.messages.push(user);
  const history = session.messages.filter(message => message.role === 'user' || message.content).slice(-100).map(({role,content,attachments}) => ({role,content,attachments}));
  const answer = {role:'assistant',model:imageRequest?(state.imageModels.find(item=>item.id===state.imageModel)?.name||'Image generator'):modelReady?model.name:'Web search',content:'',reasoning:'',activity:[]}; session.messages.push(answer);session.updated=Date.now();
  input.value = ''; state.pending = []; renderAttachments(); persist(); renderMessages();
  const controller = new AbortController(); state.running = controller; setRunning(true); const started=Date.now();
  $('footer-status').textContent = imageRequest?'Generating image…':webRequest?'Searching the web…':`Waiting for ${model.name}…`;
  try {
    if(imageRequest){answer.image=await api('image',{model:state.imageModel,prompt:text.replace(/^\/image\s+/i,'')},controller.signal);$('footer-status').textContent='Image generated';return;}
    if(webRequest&&!modelReady){const result=await api('search',{query:text,},controller.signal);answer.sources=result.sources;answer.content=result.sources.length?result.sources.map((source,index)=>`[${index+1}] ${source.title}\n${source.excerpt}`).join('\n\n'):'No matching web results were returned.';$('footer-status').textContent='Search complete';return;}
    const response = await fetch('/api/run',{method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify({model:model.id,sessionId:session.id,mode:state.mode,folder:state.folder,messages:history,commands:$('allow-commands').checked,extensions:state.extensions,search:webRequest})});
    if (!response.ok) { const result=await response.json(); throw new Error(result.error || `HTTP ${response.status}`); }
    const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '', done = false;
    const event = line => {
      if (!line.trim()) return;
      const item=JSON.parse(line);
      if (item.type === 'text') answer.content += item.value;
      else if (item.type === 'reasoning') answer.reasoning += item.value;
      else if (item.type === 'activity') answer.activity.push(item.value);
      else if (item.type === 'tool-output') answer.console=((answer.console||'')+item.value).slice(-64000);
      else if (item.type === 'sources') answer.sources=item.value;
      else if (item.type === 'error') throw new Error(item.value);
      else if (item.type === 'done') done = true;
      renderMessages();
    };
    while (true) { const {value,done:ended}=await reader.read(); if(ended) break; buffer+=decoder.decode(value,{stream:true}); const lines=buffer.split('\n'); buffer=lines.pop(); lines.forEach(event); }
    buffer+=decoder.decode(); if(buffer.trim()) event(buffer);
    if (!done) throw new Error('The provider stream ended unexpectedly.');
    $('footer-status').textContent = 'Response complete';
  } catch (error) {
    answer.error = controller.signal.aborted ? 'Stopped by you.' : error.message;
    $('footer-status').textContent = controller.signal.aborted ? 'Stopped' : 'Request failed. Check the provider message.';
  } finally { state.running = null; setRunning(false); useTime(Date.now()-started); session.updated=Date.now(); persist(); renderMessages(); if (state.mode==='code') renderFiles(); api('catalog').then(result=>{state.models=result.models;state.status=result.status;renderModels();renderProviders();}).catch(()=>{}); }
}

function openFolderDialog() {
  $('folder-input').value=state.folder || state.defaultFolder;
  $('browse-folder').hidden=!window.muixonDesktop;
  const recent=saved('recentProjects',[]), options=$('recent-projects');
  options.replaceChildren(new Option('Choose a recent folder',''),...recent.map(folder=>new Option(folder,folder)));
  options.hidden=$('recent-projects-label').hidden=!recent.length;
  formStatus('folder-error',''); $('folder-dialog').showModal();
}

async function browseProject(target, status) {
  try {const folder=await window.muixonDesktop.pickFolder();if(folder)$(target).value=folder;}
  catch(error){formStatus(status,error.message,true);}
}

function renderExtensions() {
  const list = $('extension-list'); list.replaceChildren();
  for (const extension of state.extensions) {
    const row = make('div','extension-item'); const content=make('div'); content.append(make('strong','',extension.name),make('p','',`${extension.type.toUpperCase()} · ${extension.content}`));
    const remove=make('button','secondary','Remove'); remove.onclick=()=>{state.extensions=state.extensions.filter(item=>item.id!==extension.id);state.deleted.push(extension.id);save('extensions',state.extensions);persist();renderExtensions();}; row.append(content,remove);list.append(row);
  }
}

async function refreshModels(quiet = false) {
  if (!quiet) formStatus('provider-status','Refreshing free model catalog…');
  try { const result=await api('refresh-models',{}); const preferred = saved('model',''); state.models=result.models;state.status=result.status;state.openCodeAccount=result.openCodeAccount||state.openCodeAccount; if(preferred&&state.models.some(model=>model.id===preferred)) state.selectedModel=preferred;else if(!preferred&&keylessModel())state.selectedModel=keylessModel().id;renderModels();renderProviders(); if(!quiet) formStatus('provider-status',`Loaded ${state.models.length} free model choices.${result.warnings?.length?' '+result.warnings.join(' '):''}`);return result; }
  catch(error) { if (!quiet) formStatus('provider-status',error.message,true);return {warnings:[error.message]}; }
}

async function loadCatalog() {
  const result=await api('catalog');
  Object.assign(state,{models:result.models,status:result.status,openCodeAccount:result.openCodeAccount||{state:'unknown'},defaultFolder:result.defaultFolder,chatFolder:result.chatFolder,imageModels:result.images,imageStatus:result.imageStatus,remote:result.remote,requiresAuth:result.requiresAuth});
  if(state.remote&&state.mode==='code')state.mode='chat';
  $('image-model').replaceChildren(...state.imageModels.map(model=>{const option=make('option','',model.name);option.value=model.id;return option;}));
  if(!state.imageModels.some(model=>model.id===state.imageModel))state.imageModel=state.imageModels[0]?.id||'';
  $('image-model').value=state.imageModel;
  for(const form of $('provider-dialog').querySelectorAll('form'))for(const element of form.elements)element.disabled=state.remote;
  $('freebuff-launch').disabled=state.remote;
  $('openrouter-signin').disabled=state.remote;
  $('mobile-pairing').hidden=state.remote;
  renderModels();renderProviders();renderWorkspace();renderSessions();renderMessages();renderAccount();
  for(const link of $('downloads-dialog').querySelectorAll('a[download]')){const name=link.href.split('/').at(-1);link.hidden=Boolean(result.downloads&&!result.downloads[name]);}
  if(!state.requiresAuth) refreshModels(true);
}

function clearAccountState() {
  state.sessions=[];state.active=null;state.extensions=[];state.deleted=[];state.folder='';state.pending=[];state.account=null;state.revision=0;
  save('accountId',null);save('extensions',[]);persist();renderAccount();renderWorkspace();renderSessions();renderMessages();renderFiles();renderAttachments();
}

async function acceptAccount(result) {
  state.account=result.account;state.hasAccount=true;state.revision=result.revision;
  save('accountId',result.account.id);
  if(result.state){mergeAccount(result.state); if(result.state.language){state.language=result.state.language;save('language',state.language);applyLanguage();} if(result.state.theme)setTheme(result.state.theme); if(result.state.model)state.selectedModel=result.state.model;}
  renderAccount();persist();await loadCatalog();await syncAccount();
}

async function attachFiles(files) {
  for(const file of files){try{if(state.pending.length>=4)throw new Error('Attach up to four files per message.');state.pending.push(await readAttachment(file));}catch(error){$('footer-status').textContent=error.message;}}
  renderAttachments();
}

for (const button of document.querySelectorAll('[data-mode]')) button.addEventListener('click',()=>setMode(button.dataset.mode));
for (const dialog of document.querySelectorAll('dialog')) dialog.querySelector('.close').onclick=()=>dialog.close();
$('theme').onclick=()=>setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark');
$('language').onchange=()=>{state.language=$('language').value;save('language',state.language);applyLanguage();renderSessions();scheduleSync();};
$('model').onchange=()=>{state.selectedModel=$('model').value;save('model',state.selectedModel);updateProviderNote();scheduleSync();};
$('settings').onclick=()=>{$('account-dialog').showModal();renderAccount();};
$('providers').onclick=()=>$('provider-dialog').showModal();
$('docs').onclick=()=>$('docs-dialog').showModal();
$('new-chat').onclick=()=>newSession();
$('session-search').oninput=renderSessions;
$('session-tools').onclick=showSessionTools;
$('session-rename').onclick=()=>{const session=active(),title=$('session-name').value.trim();if(!session||!title)return;session.title=title;session.updated=Date.now();persist();renderSessions();formStatus('session-result','Conversation renamed.');};
$('session-markdown').onclick=()=>downloadConversation('md');
$('session-json').onclick=()=>downloadConversation('json');
$('session-import').onclick=()=>$('session-import-file').click();
$('session-import-file').onchange=async event=>{try{await importConversation(event.target.files[0]);}catch(error){formStatus('session-result',error.message,true);}finally{event.target.value='';}};
$('session-freebuff').onclick=()=>launchFreebuff('',{modelId:active()?.nativeFreebuff?.modelId,continueSession:true});
$('clear').onclick=()=>{const session=active();if(session && confirm('Clear this conversation?')){session.messages=[];delete session.nativeFreebuff;session.title='New chat';session.updated=Date.now();persist();renderMessages();renderSessions();}};
$('stop').onclick=()=>state.running?.abort();
$('send').onclick=$('run').onclick=submit;
for (const input of [$('chat-input'),$('code-input')]) input.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();submit();}});
$('attach').onclick=()=>$('file-input').click();
$('file-input').onchange=async()=>{await attachFiles($('file-input').files);$('file-input').value='';};
for(const target of [$('conversation'),$('chat-composer')]){
  target.addEventListener('dragover',event=>{if(state.mode==='chat'&&event.dataTransfer.types.includes('Files')){event.preventDefault();target.classList.add('dragging');}});
  target.addEventListener('dragleave',()=>target.classList.remove('dragging'));
  target.addEventListener('drop',event=>{if(event.dataTransfer.files.length){event.preventDefault();target.classList.remove('dragging');if(state.mode==='chat')attachFiles(event.dataTransfer.files);}});
}
$('images').onclick=()=>{if(state.running)return;setMode('chat');setImageMode(true);$('chat-input').focus();};
$('image-toggle').onclick=()=>setImageMode(!state.imageMode);
$('search-toggle').onclick=()=>setSearchMode(!state.searchMode);
$('image-model').onchange=()=>{state.imageModel=$('image-model').value;save('imageModel',state.imageModel);};
$('folder').onclick=openFolderDialog;
$('browse-folder').onclick=()=>browseProject('folder-input','folder-error');
$('recent-projects').onchange=()=>{if($('recent-projects').value)$('folder-input').value=$('recent-projects').value;};
$('folder-form').onsubmit=async event=>{event.preventDefault();try{await setFolder($('folder-input').value.trim());$('folder-dialog').close();}catch(error){formStatus('folder-error',error.message,true);}};
$('project-new').onclick=()=>{
  const parent=$('folder-input').value.trim();
  $('folder-dialog').close();$('project-create-form').reset();$('project-parent').value=parent&&parent!==state.folder?parent:state.defaultFolder;
  $('browse-parent').hidden=!window.muixonDesktop;formStatus('project-create-status','');$('project-create-dialog').showModal();
};
$('browse-parent').onclick=()=>browseProject('project-parent','project-create-status');
$('project-create-form').onsubmit=async event=>{
  event.preventDefault();const button=event.currentTarget.querySelector('[type=submit]');button.disabled=true;
  try { const result=await api('projects/create',{parent:$('project-parent').value.trim(),name:$('project-name').value,template:$('project-template').value});await setFolder(result.folder);$('project-create-dialog').close();$('footer-status').textContent='Local project created.'; }
  catch(error){formStatus('project-create-status',error.message,true);}
  finally{button.disabled=false;}
};
$('project-new-file').onclick=()=>openEditor();
$('project-tasks').onclick=showProjectTasks;
$('project-shell').onclick=$('project-tasks-shell').onclick=()=>startProjectTerminal();
$('project-terminal-dialog').addEventListener('close',()=>renderFiles());
$('editor-dialog').querySelector('.close').onclick=closeEditor;
$('editor-dialog').addEventListener('cancel',event=>{event.preventDefault();closeEditor();});
$('editor-text').addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();$('editor-form').requestSubmit();}});
$('editor-form').onsubmit=async event=>{
  event.preventDefault();const draft=editor;if(!draft||draft.loading||draft.saving)return;
  const path=$('editor-path').value.trim(), text=$('editor-text').value;draft.saving=true;$('editor-save').disabled=true;
  try{const result=await api('projects/save',{folder:draft.folder,path,text,revision:draft.revision});Object.assign(draft,{path,revision:result.revision,original:text});$('editor-path').readOnly=true;$('editor-title').textContent='Edit file';formStatus('editor-status','Saved locally.');renderFiles();}
  catch(error){formStatus('editor-status',error.message,true);}
  finally{draft.saving=false;$('editor-save').disabled=false;}
};
$('refresh-files').onclick=()=>renderFiles();
$('extensions').onclick=()=>{renderExtensions();$('extension-dialog').showModal();};
$('extension-form').onsubmit=event=>{event.preventDefault();const type=$('extension-type').value,name=$('extension-name').value.trim(),content=$('extension-content').value.trim();if(!name||!content){formStatus('extension-error','Enter a name and instructions or URL.',true);return;}if(type==='mcp'){try{if(new URL(content).protocol!=='https:') throw new Error();}catch{formStatus('extension-error','Enter a valid HTTPS URL.',true);return;}}state.extensions.push({id:crypto.randomUUID(),type,name,content});save('extensions',state.extensions);persist();$('extension-form').reset();formStatus('extension-error','Added.');renderExtensions();};
for(const form of document.querySelectorAll('form[data-provider]')) form.onsubmit=async event=>{event.preventDefault();try{const result=await api('connect',{provider:form.dataset.provider,key:form.elements.key.value});state.status=result.status;state.models=result.models;form.reset();renderModels();renderProviders();formStatus('provider-status','Provider key saved locally.');}catch(error){formStatus('provider-status',error.message,true);}};
$('openrouter-signin').onclick=async()=>{
  try{const {url}=await api('oauth/openrouter/start',{});const link=$('openrouter-auth-link');link.href=url;link.hidden=false;window.open(url,'_blank','noopener');formStatus('provider-status','Authorize Muixon in OpenRouter. This panel will update when you return.');clearInterval(oauthPoll);const started=Date.now();oauthPoll=setInterval(async()=>{try{const result=await api('catalog');if(result.status.openrouter){clearInterval(oauthPoll);link.hidden=true;state.models=result.models;state.status=result.status;renderModels();renderProviders();formStatus('provider-status','OpenRouter connected.');}else if(Date.now()-started>10*60000){clearInterval(oauthPoll);formStatus('provider-status','Sign-in expired. Start again.');}}catch{}},3000);}
  catch(error){formStatus('provider-status',error.message,true);}
};
$('test-model').onclick=()=>{const model=currentModel();if(model)testModel(model,'model-test-result');};
$('browse-models').onclick=$('model-library-link').onclick=()=>{if($('provider-dialog').open)$('provider-dialog').close();$('model-library-dialog').showModal();renderModelLibrary();};
$('library-search').oninput=renderModelLibrary;
$('library-provider').onchange=renderModelLibrary;
$('library-refresh').onclick=async()=>{$('library-refresh').disabled=true;formStatus('library-status','Refreshing models…');try{const result=await refreshModels(true);renderModelLibrary();formStatus('library-status',result.warnings?.length?result.warnings.join(' '):'Model catalog refreshed.',Boolean(result.warnings?.length));}finally{$('library-refresh').disabled=false;}};
$('install-local').onclick=async()=>{
  if(localInstall)return;const id=$('local-install-model').value,model=state.models.find(item=>item.id===id);if(!model)return;
  if(model.installed){$('local-install-status').textContent='This model is already installed. Select it in the workspace.';return;}
  const controller=new AbortController();localInstall=controller;$('install-local').disabled=true;$('cancel-local').hidden=false;$('local-progress').hidden=false;$('local-progress').value=0;
  try{const response=await fetch('/api/local/install',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:id}),signal:controller.signal});if(!response.ok)throw new Error((await response.json()).error||`HTTP ${response.status}`);
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',completed=false;const event=line=>{if(!line.trim())return;const item=JSON.parse(line);if(item.type==='activity')$('local-install-status').textContent=item.value;else if(item.type==='progress'){$('local-progress').value=100*item.value.received/item.value.total;$('local-install-status').textContent=`${item.value.file} · ${Math.floor(100*item.value.received/item.value.total)}%`;}else if(item.type==='error')throw new Error(item.value);else if(item.type==='done'){completed=true;state.models=item.value.models;state.status=item.value.status;}};while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});const lines=buffer.split('\n');buffer=lines.pop();lines.forEach(event);}if(buffer.trim())event(buffer);if(!completed)throw new Error('Download ended before installation completed.');state.selectedModel=id;save('model',id);renderModels();$('local-install-status').textContent='Installed and checksum verified. The model can now run directly in Muixon.';
  }catch(error){$('local-install-status').textContent=controller.signal.aborted?'Installation cancelled.':error.message;}
  finally{localInstall=null;$('cancel-local').hidden=true;$('local-progress').hidden=true;renderProviders();}
};
$('cancel-local').onclick=()=>localInstall?.abort();
$('search-key-form').onsubmit=async event=>{event.preventDefault();try{await api('connect-search',{key:event.target.elements.key.value});event.target.reset();formStatus('provider-status','Web search configuration saved.');}catch(error){formStatus('provider-status',error.message,true);}};
for(const provider of ['cloudflare','comfyui','huggingface'])$(`${provider}-form`).onsubmit=async event=>{event.preventDefault();try{const data=Object.fromEntries(new FormData(event.target));const result=await api('connect-image',{provider,...data});state.imageStatus=result.imageStatus;if(provider!=='comfyui')event.target.reset();renderProviders();formStatus('provider-status','Image provider configured.');}catch(error){formStatus('provider-status',error.message,true);}};
$('refresh-models').onclick=()=>refreshModels();
$('freebuff-launch').onclick=()=>launchFreebuff();
$('opencode-login').onclick=openCodeLogin;
$('account-form').onsubmit=async event=>{event.preventDefault();formStatus('account-error','Signing in…');try{const result=await api(`account/${state.hasAccount||state.remote?'login':'register'}`,{name:$('account-name-input').value,password:$('account-password').value});$('account-password').value='';await acceptAccount(result);formStatus('account-error','Signed in.');}catch(error){formStatus('account-error',error.message,true);}};
$('sync-now').onclick=()=>syncAccount();
$('sign-out').onclick=async()=>{if(state.running){formStatus('account-error','Stop the current request first.',true);return;}try{await syncAccount();await api('account/logout',{});clearAccountState();await loadCatalog();formStatus('account-error','Logged out.');}catch(error){formStatus('account-error',error.message,true);}};
$('delete-account-form').onsubmit=async event=>{event.preventDefault();if(state.running||!confirm('Delete your Muixon account and synced chat history?'))return;try{await api('account/delete',{password:$('delete-password').value});$('delete-password').value='';state.hasAccount=false;clearAccountState();await loadCatalog();formStatus('account-error','Account deleted.');}catch(error){formStatus('account-error',error.message,true);}};
$('downloads').onclick=()=>$('downloads-dialog').showModal();
async function renderMobile(info){
  const select=$('mobile-address'),previous=select.value;
  select.replaceChildren(...info.addresses.map(item=>{const option=make('option','',`${item.name} · ${item.address}`);option.value=item.address;return option;}));
  if(info.active)select.value=info.active.address;else if([...select.options].some(option=>option.value===previous))select.value=previous;
  $('mobile-account-note').hidden=!info.requiresAccount;$('mobile-start').disabled=Boolean(info.requiresAccount||!select.options.length||info.active);$('mobile-stop').disabled=!info.active;$('mobile-active').hidden=!info.active;
  if(info.active){$('mobile-url').value=info.active.url;$('mobile-fingerprint').textContent=`CA SHA-256: ${info.active.certificateFingerprint}`;}
}
$('mobile-pairing').onclick=async()=>{if(state.remote)return;$('downloads-dialog').close();$('mobile-dialog').showModal();try{renderMobile(await api('mobile/info'));formStatus('mobile-result','');}catch(error){formStatus('mobile-result',error.message,true);}};
$('mobile-signin').onclick=()=>{$('mobile-dialog').close();$('account-dialog').showModal();renderAccount();};
$('mobile-start').onclick=async()=>{try{$('mobile-start').disabled=true;formStatus('mobile-result','Creating the local HTTPS pairing address…');renderMobile(await api('mobile/start',{address:$('mobile-address').value}));formStatus('mobile-result','Pairing is active. Keep Muixon running while your phone is connected.');}catch(error){formStatus('mobile-result',error.message,true);$('mobile-start').disabled=false;}};
$('mobile-stop').onclick=async()=>{try{renderMobile(await api('mobile/stop',{}));formStatus('mobile-result','Pairing stopped.');}catch(error){formStatus('mobile-result',error.message,true);}};
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;});
$('pwa-install').onclick=async()=>{if(installPrompt){await installPrompt.prompt();installPrompt=null;}else $('pwa-install').textContent='Use your browser’s Install app option';};
$('system-status').onclick=async()=>{const list=$('status-list');list.textContent='Checking…';$('status-dialog').showModal();try{const result=await api('status');list.replaceChildren();for(const [name,value] of Object.entries({Muixon:result.online?'Online':'Offline','Model choices':result.models,...Object.fromEntries(Object.entries(result.providers).map(([provider,ready])=>[provider,ready?'Configured':'Not configured']))})){const row=make('div','status-line');row.append(make('span','',name),make('span','',value));list.append(row);}}catch(error){list.textContent=error.message;}};

setTheme(saved('theme','dark')); applyLanguage(); useTime();
if(active()) state.folder=active().folder||''; else state.active=null;
renderWorkspace(); renderMessages(); renderSessions(); renderFiles();
try {
  const info=await api('account');Object.assign(state,info);
  if(!info.account && saved('accountId',null))clearAccountState();
  if(info.account){const result=await api('account/state');state.revision=result.revision;mergeAccount(result.state);save('accountId',info.account.id);}
  await loadCatalog();
  const authorization=new URLSearchParams(location.search).get('openrouter');
  if(authorization){history.replaceState(null,'',location.pathname);$('provider-dialog').showModal();formStatus('provider-status',authorization==='connected'?'OpenRouter is connected. Choose a free model.':'OpenRouter sign-in did not complete. Try again.',authorization!=='connected');}
}
catch(error) { $('footer-status').textContent=`Local server unavailable: ${error.message}`; }
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
