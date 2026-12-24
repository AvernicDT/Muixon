import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalog, availableCatalog, resolveModel, refreshOpenRouter, refreshHorde, updateOpenCodeModels, updateLocalModels } from './lib/models.mjs';
import { directRun, openCodeRun, providerStatus, setKey, verifyKey, listOpenCodeModels, openCodeAccountStatus } from './lib/providers.mjs';
import { listFiles, readFile, readEditorFile, saveEditorFile, workspaceRoot } from './lib/workspace.mjs';
import { createProject, projectTasks } from './lib/projects.mjs';
import { searchWeb, searchContext, setSearchKey } from './lib/search.mjs';
import { imageModels, imageStatus, configureImages, generateImage } from './lib/images.mjs';
import { createAccounts } from './lib/accounts.mjs';
import { installTerminal } from './lib/terminal.mjs';
import { credentialStore } from './lib/credentials.mjs';
import { validateAttachments } from './lib/attachments.mjs';
import { createOpenRouterAuth } from './lib/openrouter-auth.mjs';
import { createLocalModels } from './lib/local-models.mjs';
import { createMobilePairing } from './lib/mobile-pairing.mjs';
import { createOpenCodeSessions } from './lib/opencode-sessions.mjs';

const base = path.dirname(fileURLToPath(import.meta.url));
const dataRoot = path.resolve(process.env.MUIXON_DATA_DIR || path.join(base, '.muixon-data'));
const defaultFolder = process.env.MUIXON_DEFAULT_FOLDER || base;
const chatRoot = path.join(dataRoot, 'chat');
const downloadDir = process.env.MUIXON_DOWNLOAD_DIR || path.join(base,'downloads');
await fs.mkdir(chatRoot, { recursive: true });
const accounts = await createAccounts(dataRoot);
const credentials = await credentialStore(dataRoot);
const localModels = createLocalModels(dataRoot);
const openCodeSessions = createOpenCodeSessions(chatRoot);
updateLocalModels(localModels.catalog());
for (const provider of ['nvidia', 'openrouter', 'horde']) if (credentials.data[provider]) setKey(provider, credentials.data[provider]);
const routerAuth = createOpenRouterAuth(async key => { await verifyKey('openrouter', key); await credentials.save('openrouter', key); setKey('openrouter', key); });
if (credentials.data.tavily) setSearchKey(credentials.data.tavily);
for (const provider of ['cloudflare', 'comfyui', 'huggingface']) if (credentials.data[provider]) configureImages(provider, credentials.data[provider]);
const port = Number(process.env.PORT || 4173);
const bindHost = process.env.MUIXON_BIND_HOST || '127.0.0.1';
const localHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
const publicOrigin = process.env.MUIXON_PUBLIC_ORIGIN ? new URL(process.env.MUIXON_PUBLIC_ORIGIN) : null;
if (publicOrigin && publicOrigin.protocol !== 'https:') throw new Error('The remote Muixon origin must use HTTPS.');
const tls = process.env.MUIXON_TLS_CERT && process.env.MUIXON_TLS_KEY ? { cert: await fs.readFile(process.env.MUIXON_TLS_CERT), key: await fs.readFile(process.env.MUIXON_TLS_KEY) } : null;
if (bindHost !== '127.0.0.1' && (!publicOrigin || !tls)) throw new Error('Remote binding requires MUIXON_PUBLIC_ORIGIN, MUIXON_TLS_CERT and MUIXON_TLS_KEY.');
const allowedHosts = new Set([...localHosts, ...(publicOrigin ? [publicOrigin.host] : [])]);
const mobile = createMobilePairing(handler, allowedHosts, credentials);
const assets = {
  '/': ['public/index.html', 'text/html'], '/app': ['public/index.html', 'text/html'], '/styles.css': ['public/styles.css', 'text/css'], '/app.js': ['public/app.js', 'text/javascript'],
  '/terminal.js': ['public/terminal.js', 'text/javascript'], '/project-terminal.js': ['public/project-terminal.js','text/javascript'], '/freebuff-import.js': ['public/freebuff-import.js','text/javascript'], '/vendor/xterm.mjs': ['node_modules/@xterm/xterm/lib/xterm.mjs', 'text/javascript'],
  '/vendor/addon-fit.mjs': ['node_modules/@xterm/addon-fit/lib/addon-fit.mjs', 'text/javascript'], '/vendor/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
  '/manifest.webmanifest': ['public/manifest.webmanifest', 'application/manifest+json'], '/sw.js': ['public/sw.js', 'text/javascript'], '/icon.svg': ['public/icon.svg', 'image/svg+xml'],
};

function isLocal(req) { return localHosts.has(req.headers.host) && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress); }
function validOrigin(req) {
  if (!allowedHosts.has(req.headers.host)) return false;
  if (!req.headers.origin) return true;
  try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}

let refreshing;
let openCodeAccount={state:'unknown'};
const health = new Map();
function statuses() {const local=localModels.catalog();updateLocalModels(local);return {...providerStatus(),local:local.some(model=>model.installed)};}
function catalogWithHealth(status, local) {
  return availableCatalog(status, local).map(model => ({ ...model, health: health.get(model.id) || null }));
}

async function runSelected(model, data, root, send, signal, scope='guest') {
  if(model.localEngine)return localModels.run(model.model,send,signal,connection=>openCodeSessions.run(scope,model,data,root,request=>openCodeRun({...model,connection},request,root,chatRoot,send,signal)));
  if(model.provider==='opencode')return openCodeSessions.run(scope,model,data,root,request=>openCodeRun(model,request,root,chatRoot,send,signal));
  if(model.provider==='local')return localModels.run(model.model,send,signal,connection=>directRun({...model,connection},data,root,send,signal));
  return directRun(model,data,root,send,signal);
}
function recordHealth(model, state, message, started) {
  health.set(model.id, { state, message: String(message || '').slice(0, 250), elapsed: Date.now() - started, checkedAt: Date.now() });
}
function refreshCatalog() {
  if (refreshing) return refreshing;
  refreshing = Promise.allSettled([refreshOpenRouter(), refreshHorde(), listOpenCodeModels(chatRoot).then(updateOpenCodeModels),openCodeAccountStatus(chatRoot).then(value=>{openCodeAccount=value;})])
    .then(results => results.filter(result => result.status === 'rejected').map(result => result.reason.message))
    .finally(() => { refreshing = null; });
  return refreshing;
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 40 * 1024 * 1024) throw new Error('Request exceeds 40 MB.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function validateRun(data) {
  if (!Array.isArray(data.messages) || !data.messages.length || data.messages.length > 100) throw new Error('Send a conversation with 1–100 messages.');
  for (const message of data.messages) {
    if (!['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') throw new Error('Invalid message.');
    if (message.attachments && !Array.isArray(message.attachments)) throw new Error('Invalid attachments.');
  }
  validateAttachments(data.messages);
  if (data.mode !== 'chat' && data.mode !== 'code') throw new Error('Invalid workspace mode.');
  if (data.extensions && !Array.isArray(data.extensions)) throw new Error('Invalid extensions.');
  const model = catalog().find(item => item.id === data.model);
  if (!model) throw new Error('Select an available free model.');
  return model;
}

async function handler(req, res) {
  try {
    if (!validOrigin(req)) return json(res, 403, { error: 'Unexpected host or origin.' });
    const local = isLocal(req);
    if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Expected JSON.' });
    const requestUrl = new URL(req.url, `http://${req.headers.host}`);
    const pathname = requestUrl.pathname;
    if (req.method === 'GET' && pathname === '/api/oauth/openrouter/callback') {
      if (!local) return json(res, 403, { error: 'Complete OpenRouter sign-in on the host computer.' });
      try {
        await routerAuth.finish(requestUrl.searchParams.get('state'), requestUrl.searchParams.get('code'));
        res.writeHead(303, { Location: '/app?openrouter=connected', 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' });
      } catch {
        res.writeHead(303, { Location: '/app?openrouter=failed', 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' });
      }
      return res.end();
    }
    if (req.method === 'GET' && assets[pathname]) {
      const [file, type] = assets[pathname];
      const data = await fs.readFile(path.join(base, file));
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      return res.end(data);
    }
    if (req.method === 'GET' && pathname === '/api/account') return json(res, 200, { ...accounts.info(req), remote: !local });
    if (req.method === 'POST' && pathname.startsWith('/api/account/')) {
      const data = await body(req);
      if (pathname === '/api/account/register') return json(res, 200, await accounts.register(req, res, data, local));
      if (pathname === '/api/account/login') return json(res, 200, await accounts.login(req, res, data));
      if (pathname === '/api/account/logout') { await accounts.logout(req, res); return json(res, 200, { success: true }); }
      if (pathname === '/api/account/delete') { await accounts.remove(req, res, data.password); res.once('finish',()=>mobile.stop().catch(()=>{})); return json(res, 200, { success: true }); }
      if (pathname === '/api/account/sync') return json(res, 200, await accounts.update(req, data));
    }
    if (req.method === 'GET' && pathname === '/api/account/state') return json(res, 200, accounts.snapshot(req));
    const account = accounts.authenticate(req);
    const authenticated = local || account;
    if (pathname.startsWith('/api/mobile/')) {
      if(!local)return json(res,403,{error:'Configure mobile pairing on the host computer.'});
      if(req.method==='GET'&&pathname==='/api/mobile/info')return json(res,200,{...mobile.info(),requiresAccount:!account});
      if(req.method==='GET'&&pathname==='/api/mobile/certificate'){
        if(!account)return json(res,401,{error:'Sign in to the Muixon owner account first.'});
        const certificate=mobile.certificate();res.writeHead(200,{'Content-Type':'application/x-x509-ca-cert','Content-Disposition':'attachment; filename="Muixon-Local-CA.crt"','Cache-Control':'no-store'});return res.end(certificate);
      }
      if(req.method==='POST'&&pathname==='/api/mobile/start'){
        if(!account)return json(res,401,{error:'Create and sign in to your Muixon owner account first.'});
        const data=await body(req);return json(res,200,await mobile.start(data.address));
      }
      if(req.method==='POST'&&pathname==='/api/mobile/stop'){await body(req);return json(res,200,await mobile.stop());}
    }
    if (req.method === 'GET' && pathname === '/api/catalog') {
      const status = authenticated ? statuses() : {};
      if (!local) status.freebuff = false;
      const downloads=Object.fromEntries(await Promise.all(['Muixon-Setup.exe','Muixon-Android.apk'].map(async filename=>[filename,await fs.access(path.join(downloadDir,filename)).then(()=>true,()=>false)])));
      return json(res, 200, { models: catalogWithHealth(status, local), status, openCodeAccount:authenticated?openCodeAccount:{state:'unknown'}, defaultFolder: local ? defaultFolder : '', chatFolder: local ? chatRoot : '', images: imageModels, imageStatus: authenticated ? imageStatus() : {}, remote: !local, requiresAuth: !authenticated, downloads });
    }
    if (!authenticated) return json(res, 401, { error: 'Sign in to your Muixon account.' });
    if (req.method === 'GET' && pathname === '/api/status') return json(res, 200, { online: true, models: catalog().length, providers: statuses(), images: imageStatus() });
    if (req.method === 'GET' && pathname.startsWith('/api/image-files/')) {
      const filename = pathname.split('/').at(-1);
      if (!/^[\da-f-]{36}\.(png|jpg|webp)$/.test(filename)) return json(res, 404, { error: 'Image not found.' });
      const imageDir = path.join(dataRoot, 'images', account?.id || 'guest');
      let data;
      try { data = await fs.readFile(path.join(imageDir, filename)); }
      catch (error) { if (!local || !account || error.code !== 'ENOENT') throw error; data = await fs.readFile(path.join(dataRoot, 'images', 'guest', filename)); }
      const type = filename.endsWith('.jpg') ? 'jpeg' : filename.split('.').at(-1);
      res.writeHead(200, { 'Content-Type': `image/${type}`, 'Cache-Control': 'private, max-age=86400' }); return res.end(data);
    }
    if (req.method === 'GET' && pathname.startsWith('/downloads/')) {
      const filename = pathname.split('/').at(-1);
      if (!['Muixon-Setup.exe', 'Muixon-Android.apk'].includes(filename)) return json(res, 404, { error: 'Installer not found.' });
      const file = path.join(downloadDir,filename), stats=await fs.stat(file);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${filename}"`, 'Content-Length':stats.size });
      const stream=createReadStream(file);res.on('close',()=>stream.destroy());stream.on('error',()=>res.destroy());stream.pipe(res);return;
    }
    if (req.method !== 'POST') return json(res, 404, { error: 'Not found.' });
    const data = await body(req);
    if (!local && (pathname.startsWith('/api/projects/') || ['/api/connect', '/api/oauth/openrouter/start', '/api/local/install', '/api/connect-image', '/api/connect-search', '/api/files', '/api/read', '/api/freebuff/session', '/api/freebuff/export'].includes(pathname))) return json(res, 403, { error: 'This operation is available on the host computer.' });
    if (pathname === '/api/freebuff/session') {
      if (typeof data.sessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.sessionId)) throw new Error('Invalid Muixon session identifier.');
      const folder = path.join(chatRoot, 'freebuff', account?.id || 'guest', data.sessionId);
      await fs.mkdir(folder, { recursive: true });
      return json(res, 200, { folder });
    }
    if (pathname === '/api/freebuff/export') {
      if (typeof data.filename!=='string'||!/^muixon-freebuff-[a-f0-9-]{36}\.json$/i.test(data.filename)) throw new Error('Invalid native export filename.');
      const root=await workspaceRoot(data.folder);
      try {
        const messages=JSON.parse(await readFile(root,data.filename,12*1024*1024));
        if(!Array.isArray(messages))throw new Error('The native export is not a conversation.');
        return json(res,200,{messages});
      }catch(error){if(error.code==='ENOENT')return json(res,404,{error:'Waiting for native export.'});throw error;}
    }
    if (pathname === '/api/oauth/openrouter/start') {
      const callback = `${tls ? 'https' : 'http'}://localhost:${port}/api/oauth/openrouter/callback`;
      return json(res, 200, { url: routerAuth.start(callback) });
    }
    if (pathname === '/api/connect') {
      await verifyKey(data.provider, data.key);
      setKey(data.provider, data.key);
      await credentials.save(data.provider, data.key);
      const status=statuses(); return json(res, 200, { status, models: catalogWithHealth(status, local) });
    }
    if (pathname === '/api/connect-image') { const status = configureImages(data.provider, data); await credentials.save(data.provider, data); return json(res, 200, { imageStatus: status }); }
    if (pathname === '/api/connect-search') { setSearchKey(data.key); await credentials.save('tavily', data.key); return json(res, 200, { success: true }); }
    if (pathname === '/api/refresh-models') {
      const warnings=await refreshCatalog();const status=statuses();if(!local) status.freebuff=false;
      return json(res,200,{models:catalogWithHealth(status,local),status,warnings,openCodeAccount});
    }
    if (pathname === '/api/local/install') {
      const model=localModels.catalog().find(item=>item.id===data.model);
      if(!model)throw new Error('Choose a supported local model.');
      const abort=new AbortController();res.on('close',()=>abort.abort());
      res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
      const send=(type,value)=>{if(!res.destroyed)res.write(`${JSON.stringify({type,value})}\n`);};
      try{await localModels.install(model.model,send,AbortSignal.any([abort.signal,AbortSignal.timeout(1800000)]));send('done',{models:catalogWithHealth(statuses(),local),status:statuses()});}
      catch(error){if(!abort.signal.aborted)send('error',error.message);}
      return res.end();
    }
    if (pathname === '/api/model-test') {
      const status=statuses();const selected=catalog().find(model=>model.id===data.model);
      const route=selected&&resolveModel(selected,status);
      if(!selected||!route)throw new Error('Connect the selected provider before testing its model.');
      if(route.provider==='freebuff')throw new Error('Test Freebuff interactively in its visible native terminal.');
      const started=Date.now(), abort=new AbortController();res.on('close',()=>abort.abort());
      const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(90000)]);
      let answer='';const collect=(type,value)=>{if(type==='text')answer=(answer+value).slice(0,500);};
      try {
        const request={messages:[{role:'user',content:'Reply briefly: what is two plus two?'}],extensions:[]};
        await runSelected({...route,maxTokensOverride:128},request,null,collect,signal);
        if(!answer.trim())throw new Error('The provider returned no text.');
        recordHealth(selected,'passed',`Response from ${route.provider}`,started);
        return json(res,200,{ok:true,provider:route.provider,answer,health:health.get(selected.id)});
      } catch(error) {
        const state=/quota|rate limit|usage limit|HTTP 429/i.test(error.message)?'limited':'failed';
        recordHealth(selected,state,error.message,started);
        return json(res,200,{ok:false,provider:route.provider,error:error.message,health:health.get(selected.id)});
      }
    }
    if (pathname === '/api/projects/create') return json(res, 201, await createProject(data.parent, data.name, data.template));
    if (pathname === '/api/projects/tasks') return json(res, 200, { tasks: await projectTasks(await workspaceRoot(data.folder)) });
    if (pathname === '/api/projects/read') return json(res, 200, await readEditorFile(await workspaceRoot(data.folder), data.path));
    if (pathname === '/api/projects/save') return json(res, 200, await saveEditorFile(await workspaceRoot(data.folder), data.path, data.text, data.revision));
    if (pathname === '/api/files') {
      const root = await workspaceRoot(data.folder);
      return json(res, 200, { folder: root, files: await listFiles(root, data.path) });
    }
    if (pathname === '/api/read') {
      const root = await workspaceRoot(data.folder);
      return json(res, 200, { text: await readFile(root, data.path) });
    }
    if (pathname === '/api/search') {
      const abort = new AbortController(); res.on('close', () => abort.abort());
      return json(res, 200, { sources: await searchWeb(data.query, abort.signal) });
    }
    if (pathname === '/api/image') {
      const abort = new AbortController(); res.on('close', () => abort.abort());
      const imageDir = path.join(dataRoot, 'images', account?.id || 'guest');
      return json(res, 200, await generateImage(data, imageDir, abort.signal));
    }
    if (pathname === '/api/run') {
      const status=statuses();const selected = validateRun(data);
      const model = resolveModel(selected, status);
      if (!model) return json(res, 409, { error: `Connect ${selected.provider} or select an available free model.` });
      if (!local && data.mode === 'code') return json(res, 403, { error: 'Code Mode is available on the host computer.' });
      if (model.provider === 'freebuff') return json(res, 400, { error: 'Open Muixon’s embedded Freebuff terminal.' });
      const root = data.mode === 'code' ? await workspaceRoot(data.folder) : null;
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const send = (type, value) => { if (!res.destroyed) res.write(`${JSON.stringify({ type, value })}\n`); };
      send('activity', model.id===selected.id ? `Starting ${model.name}` : `Starting ${selected.name} through ${model.provider}`);
      const started=Date.now();
      try {
        if (data.search) {
          send('activity', 'Searching the web…');
          const query = data.messages.filter(message => message.role === 'user').at(-1)?.content;
          const sources = await searchWeb(query, abort.signal);
          send('sources', sources);
          data.searchContext = searchContext(sources);
        }
        await runSelected(model, data, root, send, abort.signal, account?.id || 'guest');
        recordHealth(selected,'passed',`Response from ${model.provider}`,started);
        send('done', null);
      } catch (error) {
        if (!abort.signal.aborted) { recordHealth(selected,/quota|rate limit|usage limit|HTTP 429/i.test(error.message)?'limited':'failed',error.message,started);send('error', error.message); }
      }
      return res.end();
    }
    json(res, 404, { error: 'Not found.' });
  } catch (error) {
    if (!res.headersSent) json(res, 400, { error: error.message });
    else res.end();
  }
}

export const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
installTerminal(server, isLocal, validOrigin, chatRoot);
server.once('close',()=>{localModels.stop();mobile.stop().catch(()=>{});});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, bindHost, () => { server.off('error', reject); resolve(); });
});
console.log(`Muixon running at ${tls ? 'https' : 'http'}://${bindHost}:${port}`);
refreshCatalog().catch(() => {});
