import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { workspaceTools, commandTool, runTool } from './workspace.mjs';
import { openCodeProgram, withOpenCodeServer } from './opencode-runtime.mjs';

const endpoints = {
  nvidia: { url: 'https://integrate.api.nvidia.com/v1/chat/completions', label: 'NVIDIA', env: ['NVIDIA_API_KEY', 'NIM_API_KEY'] },
  openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', label: 'OpenRouter', env: ['OPENROUTER_API_KEY'] },
  horde: { url: 'https://oai.aihorde.net/v1/chat/completions', label: 'AI Horde', env: ['HORDE_API_KEY'] },
};
const sessionKeys = {};
export function setKey(provider, value) {
  if (!endpoints[provider]) throw new Error('Unknown provider.');
  sessionKeys[provider] = String(value || '').trim();
}
export async function verifyKey(provider, value) {
  if(!endpoints[provider])throw new Error('Unknown provider.');
  if(!String(value||'').trim())throw new Error('Enter an API key.');
  const url=provider==='nvidia'?'https://integrate.api.nvidia.com/v1/models':provider==='horde'?'https://aihorde.net/api/v2/find_user':'https://openrouter.ai/api/v1/key';
  const headers=provider==='horde'?{apikey:String(value).trim()}:{Authorization:`Bearer ${String(value).trim()}`};
  const response=await fetch(url,{headers,signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error(`${endpoints[provider].label} credential check returned HTTP ${response.status}. Check your key.`);
  await response.body?.cancel();
}
function apiKey(provider) {
  return sessionKeys[provider] || endpoints[provider]?.env.map(name => process.env[name]).find(Boolean);
}

function program(name) {
  if (process.platform !== 'win32') return name;
  const npmDirs = [path.join(process.env.APPDATA || '', 'npm'), ...String(process.env.PATH || '').split(path.delimiter)];
  for (const dir of npmDirs) {
    const executable = path.join(dir, `${name}.exe`);
    if (fs.existsSync(executable)) return executable;
    if (name === 'freebuff' && fs.existsSync(path.join(dir, 'freebuff.cmd'))) return path.join(dir, 'freebuff.cmd');
  }
  return null;
}

export function providerStatus() {
  return { nvidia: Boolean(apiKey('nvidia')), openrouter: Boolean(apiKey('openrouter')),
    horde: true, opencode: Boolean(openCodeProgram()), freebuff: Boolean(program('freebuff')) };
}

export function openCodeAccountStatus(directory) {
  if(process.env.OPENCODE_API_KEY)return Promise.resolve({state:'connected',source:'environment'});
  const executable=openCodeProgram();if(!executable)return Promise.resolve({state:'unavailable'});
  return new Promise(resolve=>{
    const env={...process.env,XDG_CONFIG_HOME:path.join(directory,'config')};
    const child=spawn(executable,['auth','list','--pure'],{cwd:directory,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe'],timeout:15000});
    let output='';child.stdout.on('data',chunk=>{output=(output+chunk.toString()).slice(-16000);});child.stderr.resume();
    child.on('error',()=>resolve({state:'unknown'}));
    child.on('close',code=>{
      if(code!==0)return resolve({state:'unknown'});
      const plain=output.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g,'');
      const connected=/^[^\S\r\n]*[•*]\s*OpenCode(?:\s+(?:Console|Zen))?(?:\s+(?:api|oauth|token))?[^\S\r\n]*$/im.test(plain);
      resolve({state:connected?'connected':'anonymous'});
    });
  });
}

function openCodeFailure(message) {
  if(/free usage limit reached|free usage limit exceeded|free tier.*(?:quota|limit) reached/i.test(message))return 'OpenCode’s free usage limit has been reached. Sign in to your OpenCode account or wait for its allowance to reset.';
  if(/(?:unauthorized|not authenticated|invalid api key|authentication failed|HTTP 401)/i.test(message))return 'OpenCode could not authenticate. Open Providers and complete OpenCode sign-in.';
  if(/rate limit|HTTP 429|too many requests/i.test(message))return 'OpenCode is currently rate limited. Retry after its allowance resets.';
  return '';
}

export function listOpenCodeModels(directory) {
  const executable=openCodeProgram();if(!executable)return Promise.reject(new Error('OpenCode is not installed.'));
  return new Promise((resolve,reject)=>{
    const env={...process.env,XDG_CONFIG_HOME:path.join(directory,'config'),OPENCODE_DISABLE_PROJECT_CONFIG:'1',OPENCODE_CONFIG_CONTENT:JSON.stringify({enabled_providers:['opencode']})};
    const child=spawn(executable,['models','opencode','--verbose','--pure'],{cwd:directory,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe'],timeout:25000});
    let stdout='';child.stdout.on('data',chunk=>stdout+=chunk);
    child.on('error',reject);child.on('close',code=>{
      if(code!==0)reject(new Error('Could not list the installed OpenCode models.'));
      else {
        try { resolve(parseOpenCodeModels(stdout)); }
        catch(error) { reject(error); }
      }
    });
  });
}

function zeroCosts(value) {
  return typeof value==='number'?value===0:typeof value==='object'&&value!==null?Object.values(value).every(zeroCosts):false;
}

function isOpenCodeFreeChat(model) {
  return model?.providerID === 'opencode' && model.status !== 'deprecated' && model.capabilities?.output?.text === true &&
    model.cost?.input === 0 && model.cost.output === 0 && zeroCosts(model.cost);
}

export function parseOpenCodeModels(output) {
  const sections=String(output).split(/^opencode\/([a-z\d._-]+)\s*$/im);
  const models=[];
  for(let index=1;index<sections.length;index+=2){
    const id=sections[index], raw=sections[index+1].trim();
    if(!raw)continue;
    try {
      const model=JSON.parse(raw),capabilities=model.capabilities;
      if(model.id!==id||!isOpenCodeFreeChat(model))continue;
      models.push({id:`opencode:${id}`,provider:'opencode',model:id,name:String(model.name||id).replace(/\s+Free$/i,''),vision:capabilities.input?.image===true,tools:capabilities.toolcall===true,reasoning:capabilities.reasoning===true,contextWindow:model.limit?.context,maxOutput:model.limit?.output,variants:Object.keys(model.variants||{}),verifiedFree:true});
    }catch { /* Ignore a catalog entry with missing or malformed metadata. */ }
  }
  if(!sections.slice(1).length)throw new Error('OpenCode did not supply verifiable model pricing metadata.');
  return models;
}

async function *sseLines(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  buffer += decoder.decode();
  if (buffer.trim().startsWith('data:')) yield buffer.trim().slice(5).trim();
}

async function openCodeJSON(read, route, options) {
  const response = await read(route, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw new Error(openCodeError(data, `OpenCode returned HTTP ${response.status}.`));
  }
  return data;
}

function openCodeError(error, fallback) {
  const message = String(error?.data?.message || error?.message || fallback);
  return openCodeFailure(message) || message.slice(0, 500);
}

async function hostedOpenCodeRun(executable, model, sessionId, agent, cwd, env, prompt, attachments, send, signal) {
  return withOpenCodeServer(executable, cwd, env, signal, async read => {
    const { all } = await openCodeJSON(read, '/provider');
    const native = all?.find(provider => provider.id === 'opencode')?.models?.[model.model];
    if (native?.id !== model.model || !isOpenCodeFreeChat(native)) {
      throw new Error('OpenCode no longer lists this model as free. Refresh models and choose an available OpenCode model.');
    }
    if (sessionId) {
      const existing = await read(`/session/${sessionId}`);
      await existing.body?.cancel();
      if (existing.status === 404) {
        throw new Error('OpenCode could not reopen this conversation. Send the message again to restore it from Muixon history.');
      }
      if (!existing.ok) throw new Error(`OpenCode could not reopen this conversation (HTTP ${existing.status}).`);
    } else {
      const session = await openCodeJSON(read, '/session', { body: { title: 'Muixon' } });
      if (!/^ses_[a-zA-Z0-9_-]+$/.test(session.id || '')) throw new Error('OpenCode did not create a valid session.');
      sessionId = session.id;
    }

    const stream = new AbortController();
    const events = await read('/event', { signal: AbortSignal.any([signal, stream.signal]) });
    if (!events.ok || !events.body) {
      await events.body?.cancel();
      throw new Error(`OpenCode could not stream session events (HTTP ${events.status}).`);
    }
    const assistantMessages = new Set();
    const parts = new Map();
    const tools = new Set();
    let responseText = '';
    let sessionError;
    const sendText = (part, text) => {
      const previous = parts.get(part.id)?.text || '';
      if (!text.startsWith(previous)) return;
      parts.set(part.id, { ...part, text });
      const chunk = text.slice(previous.length);
      if (!chunk) return;
      send(part.type, chunk);
      if (part.type === 'text') responseText += chunk;
    };
    const sendPart = part => {
      if (!part || part.synthetic || part.ignored) return;
      if ((part.type === 'text' || part.type === 'reasoning') && typeof part.text === 'string') {
        sendText(part, part.text);
      } else if (part.type === 'tool' && ['completed', 'error'].includes(part.state?.status) && !tools.has(part.id)) {
        tools.add(part.id);
        send('activity', `${part.tool || 'Tool'} · ${part.state.title || part.state.status}`);
        const output = part.state.output || part.state.error;
        if (typeof output === 'string') send('tool-output', output + '\n');
      }
    };
    const listening = (async () => {
      for await (const line of sseLines(events.body)) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        const item = event.properties || {};
        if (event.type === 'message.updated' && item.info?.sessionID === sessionId && item.info.role === 'assistant') {
          assistantMessages.add(item.info.id);
          sessionError ||= item.info.error;
        } else if (event.type === 'message.part.updated' && assistantMessages.has(item.part?.messageID)) {
          sendPart(item.part);
        } else if (event.type === 'message.part.delta' && item.sessionID === sessionId && item.field === 'text') {
          const part = parts.get(item.partID);
          if (part && typeof item.delta === 'string') sendText(part, part.text + item.delta);
        } else if (event.type === 'session.error' && item.sessionID === sessionId) {
          sessionError ||= item.error;
        }
      }
    })().catch(error => { if (!stream.signal.aborted && !signal.aborted) sessionError ||= error; });

    try {
      const result = await openCodeJSON(read, `/session/${sessionId}/message`, {
        body: {
          model: { providerID: 'opencode', modelID: model.model },
          agent,
          parts: [{ type: 'text', text: prompt }, ...attachments],
        },
      });
      if (result.info?.error) throw new Error(openCodeError(result.info.error, 'OpenCode could not complete this response.'));
      for (const part of result.parts || []) sendPart(part);
      if (!responseText.trim()) throw new Error(openCodeError(sessionError, 'OpenCode returned no answer. Check your account and the selected model.'));
      return { sessionId, text: responseText };
    } finally {
      stream.abort();
      await listening;
    }
  });
}

async function complete(model, messages, tools, send, signal) {
  const provider = model.provider==='local'?{url:model.connection.endpoint,label:'Local model'}:endpoints[model.provider];
  const key = model.provider==='local'?model.connection.key:apiKey(model.provider);
  if (!key && model.provider !== 'horde') throw new Error(`Connect your ${provider.label} API key in Settings to use this model.`);
  const limit = model.provider === 'horde' ? Math.min(model.maxTokens || 256, key ? 512 : 256) : model.provider==='local'?2048:8192;
  const body = { model: model.model, messages, stream: true, max_tokens: Math.min(limit, model.maxTokensOverride || limit) };
  if (tools.length) { body.tools = tools; if (model.toolChoice !== false) body.tool_choice = 'auto'; }
  if (model.provider === 'openrouter') {
    if (model.model !== 'openrouter/free' && !model.model.endsWith(':free')) throw new Error('Only zero-price OpenRouter model routes are enabled.');
    body.provider = { max_price: { prompt: 0, completion: 0 } };
  }
  if(model.provider==='local'&&model.model==='qwen3-4b')body.chat_template_kwargs={enable_thinking:false};
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (model.provider === 'horde') headers['Client-Agent'] = 'Muixon:0.4.0';
  const response = await fetch(provider.url, { method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(240000)]),
    headers, body: JSON.stringify(body) });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1500);
    throw new Error(`${provider.label} returned HTTP ${response.status}: ${detail}`);
  }
  let text = '';
  let reasoning = '';
  const calls = new Map();
  for await (const line of sseLines(response.body)) {
    if (line === '[DONE]') break;
    const data = JSON.parse(line);
    if (data.error) throw new Error(data.error.message || 'Provider stream failed.');
    const delta = data.choices?.[0]?.delta;
    if (!delta) continue;
    if (delta.content) { text += delta.content; send('text', delta.content); }
    const thinking = delta.reasoning_content || delta.reasoning;
    if (typeof thinking === 'string' && thinking) { reasoning += thinking; send('reasoning', thinking); }
    for (const call of delta.tool_calls || []) {
      const current = calls.get(call.index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (call.id) current.id = call.id;
      if (call.function?.name) current.function.name += call.function.name;
      if (call.function?.arguments) current.function.arguments += call.function.arguments;
      calls.set(call.index, current);
    }
  }
  const message = { role: 'assistant', content: text || null };
  if (calls.size) message.tool_calls = [...calls.values()];
  if (!text && !reasoning && !calls.size) throw new Error(`${provider.label} returned an empty response.`);
  if (reasoning && model.provider === 'nvidia') message.reasoning_content = reasoning;
  return message;
}

// Streamable HTTP MCP servers advertise tools through initialize and tools/list.
async function mcpRequest(server, method, params, signal, notification = false) {
  const payload = { jsonrpc: '2.0', method, params };
  if (!notification) payload.id = crypto.randomUUID();
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (server.session) headers['Mcp-Session-Id'] = server.session;
  if (server.protocol) headers['MCP-Protocol-Version'] = server.protocol;
  const response = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify(payload), signal });
  if (!response.ok) throw new Error(`MCP ${method}: HTTP ${response.status}`);
  server.session = response.headers.get('mcp-session-id') || server.session;
  if (notification) { await response.body?.cancel(); return; }
  let data;
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    for await (const line of sseLines(response.body)) {
      const item = JSON.parse(line);
      if (item.id === payload.id) { data = item; break; }
    }
  } else data = await response.json();
  if (!data || data.error) throw new Error(data?.error?.message || 'MCP did not return a response.');
  return data.result;
}

async function discoverMcp(extensions, send, signal) {
  const records = new Map();
  const tools = [];
  for (const extension of extensions.filter(item => item.type === 'mcp').slice(0, 8)) {
    try {
      const url = new URL(extension.content);
      if (url.protocol !== 'https:') throw new Error('MCP requires an HTTPS URL.');
      const server = { url: url.href };
      const limitedSignal = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      const initialized = await mcpRequest(server, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Muixon', version: '0.1.0' } }, limitedSignal);
      server.protocol = initialized.protocolVersion;
      await mcpRequest(server, 'notifications/initialized', {}, limitedSignal, true);
      const result = await mcpRequest(server, 'tools/list', {}, limitedSignal);
      for (const tool of (result.tools || []).slice(0, 40)) {
        const name = `mcp_${records.size}_${tool.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64);
        records.set(name, { server, tool: tool.name });
        tools.push({ type: 'function', function: { name, description: tool.description || tool.name, parameters: tool.inputSchema || { type: 'object' } } });
      }
    } catch (error) { send('activity', `MCP ${extension.name}: ${error.message}`); }
  }
  return { tools, records };
}

function promptWithAttachments(messages, model) {
  return messages.map(message => {
    let text = String(message.content || '');
    const images = [];
    for (const attachment of message.attachments || []) {
      if (attachment.type?.startsWith('image/')) {
        if (!model.vision) throw new Error('Choose a vision-capable model for image attachments.');
        images.push({ type: 'image_url', image_url: { url: attachment.data } });
      } else text += `\n\nAttached file: ${attachment.name}\n${attachment.data}`;
    }
    return { role: message.role, content: images.length ? [{ type: 'text', text }, ...images] : text };
  });
}

export async function directRun(model, request, root, send, signal) {
  const extensions = request.extensions || [];
  const skillText = extensions.filter(item => item.type === 'skill').map(item => `${item.name}:\n${item.content}`).join('\n\n');
  const system = root ? 'You are a coding agent working in the selected folder. Inspect files before editing. Use the available tools to make requested changes and test them. Report changes and actual test results.' : 'You are Muixon, a helpful AI assistant.';
  const messages = [{ role: 'system', content: `${system}\n${skillText}\n${request.searchContext || ''}` }, ...promptWithAttachments(request.messages, model)];
  const mcp = await discoverMcp(extensions, send, signal);
  if (root && model.tools === false) throw new Error('This model does not support tool calling. Choose a tool-capable model for Code Mode.');
  const tools = model.tools === false ? [] : [...(root ? workspaceTools : []), ...(root && request.commands ? [commandTool] : []), ...mcp.tools];
  for (let round = 0; round < 18; round++) {
    const result = await complete(model, messages, tools, send, signal);
    if (!result.tool_calls?.length) return;
    messages.push(result);
    for (const call of result.tool_calls) {
      let output;
      const name = call.function.name;
      try {
        const args = JSON.parse(call.function.arguments);
        send('activity', `${name}${args.path ? ` · ${args.path}` : ''}${args.executable ? ` · ${args.executable}` : ''}`);
        if (mcp.records.has(name)) {
          const { server, tool } = mcp.records.get(name);
          output = JSON.stringify(await mcpRequest(server, 'tools/call', { name: tool, arguments: args }, signal));
        } else if (root) output = await runTool(root, name, args, request.commands, signal, chunk=>send('tool-output',chunk));
        else throw new Error('Tool unavailable.');
      } catch (error) { output = `Error: ${error.message}`; }
      messages.push({ role: 'tool', tool_call_id: call.id, content: String(output).slice(0, 262144) });
    }
  }
  throw new Error('Agent reached the tool iteration limit. Continue the task to resume.');
}

export async function openCodeRun(model, request, root, chatRoot, send, signal) {
  const executable = openCodeProgram();
  if (!executable) throw new Error('Install the OpenCode CLI to use its free models.');
  const attachments = [];
  const history = request.messages.map(message => {
    let content = message.content;
    for (const attachment of message.attachments || []) {
      if (attachment.type?.startsWith('image/')) attachments.push(attachment);
      else content += `\n\nAttached file: ${attachment.name}\n${attachment.data}`;
    }
    return `${message.role}: ${content}`;
  });
  if (attachments.length && !model.vision) throw new Error('Choose a vision-capable model for image attachments.');
  const skills = (request.extensions || []).filter(item => item.type === 'skill').map(item => `${item.name}: ${item.content}`);
  const instructions = root ? `Work on the requested task in this workspace: ${root}. Resolve relative filenames inside that folder. Pass absolute workspace paths to file tools.` : 'Answer the conversation directly. Do not inspect or change local files.';
  const prompt = [...(request.nativeSessionId ? [] : [instructions, ...skills]), request.searchContext || '', ...history].filter(Boolean).join('\n\n');
  const mcp = {};
  for(const [index,extension] of (request.extensions||[]).filter(item=>item.type==='mcp').entries()){
    const url=new URL(extension.content); if(url.protocol!=='https:')continue;
    const name=`muixon_${index}_${String(extension.name).replace(/[^a-zA-Z0-9_]/g,'_').slice(0,30)}`;
    mcp[name]={type:'remote',url:url.href,enabled:true};
  }
  const permission = root ? { '*': 'allow', external_directory: 'deny', bash: request.commands ? 'allow' : 'deny' }
    : { '*': 'deny', ...Object.fromEntries(Object.keys(mcp).map(name=>[`${name}_*`,'allow'])) };
  const providerId=model.localEngine?'muixon-local':'opencode';
  const nativeModel=`${providerId}/${model.model}`;
  const provider=model.localEngine?{[providerId]:{
    npm:'@ai-sdk/openai-compatible',name:'Muixon local',
    options:{baseURL:model.connection.endpoint.replace(/\/chat\/completions$/,''),apiKey:'{env:MUIXON_LOCAL_OPENAI_KEY}'},
    models:{[model.model]:{name:model.name,limit:{context:8192,output:2048},cost:{input:0,output:0},tool_call:Boolean(model.tools),reasoning:model.model==='qwen3-4b',attachment:false,modalities:{input:['text'],output:['text']}}},
  }}:{opencode:{whitelist:[model.model]}};
  const nativeConfig = { model:nativeModel,small_model:nativeModel,share:'disabled',enabled_providers:[providerId],provider,mcp };
  if (model.localEngine) {
    nativeConfig.compaction = { auto: false };
    if (root) nativeConfig.agent = { build: { steps: 8 } };
  }
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: path.join(chatRoot, 'config'),
    OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_PERMISSION: JSON.stringify(permission),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(nativeConfig),
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    ...(model.localEngine?{MUIXON_LOCAL_OPENAI_KEY:model.connection.key}:{}),
    ...(!root||model.localEngine ? { OPENCODE_DISABLE_AUTOCOMPACT: '1' } : {}),
  };
  if (!model.localEngine) {
    const nativeAttachments = attachments.map(file => ({ type: 'file', mime: file.type, filename: file.name, url: file.data }));
    const hostedSignal = AbortSignal.any([signal, AbortSignal.timeout(root ? 900000 : 240000)]);
    return hostedOpenCodeRun(executable, model, request.nativeSessionId, root ? 'build' : 'plan', root || chatRoot, env, prompt, nativeAttachments, send, hostedSignal);
  }
  const attachmentDir = path.join(chatRoot, `attachments-${crypto.randomUUID()}`);
  const filenames = [];
  if (attachments.length) {
    await fs.promises.mkdir(attachmentDir, { recursive: true });
    for (const [index, attachment] of attachments.entries()) {
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[attachment.type];
      if (!extension) throw new Error('Unsupported image attachment.');
      const filename = path.join(attachmentDir, `${index}.${extension}`);
      await fs.promises.writeFile(filename, Buffer.from(attachment.data.split(',')[1], 'base64')); filenames.push(filename);
    }
  }
  const args = ['run', '--format', 'json', '--pure', '--print-logs', '--log-level', 'ERROR', '--model', nativeModel, '--agent', root ? 'build' : 'plan', ...(request.nativeSessionId ? ['--session',request.nativeSessionId] : ['--title','Muixon']), ...filenames.flatMap(filename => ['--file', filename])];
  try { return await new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: root || chatRoot, env, signal, windowsHide: true, shell: false,
      stdio: ['pipe', 'pipe', 'pipe'], timeout: root&&!model.localEngine?900000:240000 });
    child.stdin.on('error', () => {}); child.stdin.end(prompt);
    let buffer = '', errors = '', responseText = '', eventError = '', sessionId = '';
    const stdoutDecoder=new StringDecoder('utf8'),stderrDecoder=new StringDecoder('utf8');
    const processLine = line => {
      if (!line.trim()) return;
      try {
        const data = JSON.parse(line);
        const part = data.part || {};
        const eventSession = data.sessionID || part.sessionID;
        if (!sessionId && typeof eventSession==='string' && /^ses_[a-zA-Z0-9_-]+$/.test(eventSession)) sessionId=eventSession;
        if (data.type === 'text' && part.text && !part.synthetic) { responseText += part.text; send('text', part.text); }
        else if (data.type === 'reasoning' && part.text) send('reasoning', part.text);
        else if (data.type === 'tool_use') {
          send('activity', `${part.tool || 'Tool'} · ${part.state?.title || part.state?.status || ''}`);
          const output=part.state?.output||part.state?.error;
          if(typeof output==='string')send('tool-output',output+'\n');
        }
        else if (data.type === 'error') {
          const detail=data.error?.data?.message || data.error?.message || JSON.stringify(data.error || data);
          eventError = openCodeFailure(detail)||String(detail).slice(0,500);
          child.kill();
        }
        else if (data.type === 'step_finish' && part.cost !== undefined) send('activity', `OpenCode step complete · reported cost $${part.cost}`);
      } catch { errors = (errors + line + '\n').slice(-2000); }
    };
    child.stdout.on('data', chunk => {
      buffer += stdoutDecoder.write(chunk);
      const lines = buffer.split('\n'); buffer = lines.pop();
      lines.forEach(processLine);
    });
    child.stderr.on('data', chunk => {
      errors = (errors + stderrDecoder.write(chunk)).slice(-4000);
      const failure=/free usage limit|AI_APICallError|HTTP 429/i.test(errors)?openCodeFailure(errors):'';
      if (failure) {
        eventError=failure;
        child.kill();
      }
    });
    child.on('error', reject);
    child.on('close', (code, exitSignal) => {
      buffer+=stdoutDecoder.end();errors+=stderrDecoder.end();processLine(buffer);
      if(code!==0||!responseText)eventError ||= openCodeFailure(errors);
      if (code !== 0 || eventError) reject(new Error(eventError || (exitSignal ? `OpenCode did not finish before it was stopped (${exitSignal}).` : `OpenCode exited with code ${code} before completing the response.`)));
      else if (!responseText) reject(new Error('OpenCode returned no answer. Check your OpenCode account and model availability.'));
      else resolve({sessionId:sessionId||request.nativeSessionId,text:responseText});
    });
  }); } finally {
    for (const filename of filenames) await fs.promises.rm(filename, { force: true });
    if (filenames.length) await fs.promises.rmdir(attachmentDir).catch(() => {});
  }
}
