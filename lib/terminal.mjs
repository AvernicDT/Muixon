import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node-pty';
import { WebSocketServer } from 'ws';
import { workspaceRoot } from './workspace.mjs';
import { openCodeProgram } from './opencode-runtime.mjs';
import { createFreebuffTranscript } from './freebuff-transcript.mjs';
import { projectTasks } from './projects.mjs';

function freebuffProgram() {
  if (process.platform !== 'win32') return { file: 'freebuff', args: [] };
  const folders = [path.join(process.env.APPDATA || '', 'npm'), ...String(process.env.PATH || '').split(path.delimiter)];
  for (const folder of folders) {
    const entry = path.join(folder, 'node_modules', 'freebuff', 'index.js');
    if (!fs.existsSync(entry)) continue;
    const node = path.join(folder, 'node.exe');
    return { file: fs.existsSync(node) ? node : process.execPath, args: [entry] };
  }
  throw new Error('Install the official Freebuff CLI with npm install -g freebuff.');
}

async function projectShell(root, taskId) {
  const task = taskId ? (await projectTasks(root)).find(item => item.id === taskId) : null;
  if (taskId && !task) throw new Error('The selected task is no longer available. Refresh project tasks.');
  if (process.platform === 'win32') {
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const command=task&&`$global:LASTEXITCODE=0; ${task.command}; $muixonSucceeded=$?; $muixonExit=if ($muixonSucceeded -or $global:LASTEXITCODE) {[int]$global:LASTEXITCODE} else {1}; Write-Host "Muixon task exit code $muixonExit"`;
    return { file: shell, args: ['-NoLogo', '-NoProfile', ...(command ? ['-NoExit','-Command',command] : [])] };
  }
  const shell = process.env.SHELL || '/bin/sh';
  return { file: shell, args: task ? ['-c',`${task.command}; result=$?; printf '\nMuixon task exit code %s\n' "$result"; exec "$0" -i`,shell] : ['-i'] };
}

export function installTerminal(server, isLocal, validOrigin, chatRoot) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  let terminals = 0;
  server.on('upgrade', (request, socket, head) => {
    if (!['/api/freebuff-terminal','/api/opencode-login-terminal','/api/project-terminal'].includes(request.url) || !isLocal(request) || !validOrigin(request)) { socket.destroy(); return; }
    sockets.handleUpgrade(request, socket, head, client => sockets.emit('connection', client, request));
  });
  sockets.on('connection', (client, request) => {
    const login=request.url==='/api/opencode-login-terminal';
    const project=request.url==='/api/project-terminal';
    let terminal = null, starting = false, disposed = false, transcript = null, timer;
    const transmit = (type, value) => { if (client.readyState === 1) client.send(JSON.stringify({ type, value })); };
    const pollTranscript=async()=>{
      if(disposed||!terminal||!transcript)return;
      try{const update=await transcript.read();if(update&&!disposed)transmit('transcript',update);}
      catch(error){if(!disposed)transmit('transcript-warning',error.message);transcript=null;}
      if(!disposed&&terminal&&transcript)timer=setTimeout(pollTranscript,1000);
    };
    const dispose = () => {
      if (disposed) return; disposed = true;
      clearTimeout(timer);
      if (terminal) { const process=terminal;terminal=null;terminals--;try{process.kill();}catch{} }
    };
    client.on('close', dispose); client.on('error', dispose);
    client.on('message', async message => {
      let startRequest = false;
      try {
        const data = JSON.parse(message.toString());
        if (data.type === 'start' && !terminal && !starting) {
          starting = true; startRequest = true;
          const root = login ? chatRoot : await workspaceRoot(data.folder);
          if (disposed) return;
          if (terminals >= 2) throw new Error('Close another native terminal first.');
          const program = project ? await projectShell(root,data.task) : login ? {file:openCodeProgram(),args:['auth','login','--provider','opencode','--pure']} : freebuffProgram();
          if(!program.file)throw new Error('Install the official OpenCode CLI first.');
          if(!login&&!project&&data.resume===true)program.args.push('--continue');
          else if(!login&&!project&&typeof data.resume==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(data.resume))program.args.push('--continue',data.resume);
          if(!login&&!project&&data.sync===true){
            try{transcript=await createFreebuffTranscript({folder:root,chatRoot,resume:data.resume,promptPrefix:typeof data.promptPrefix==='string'?data.promptPrefix.slice(0,97):''});}
            catch(error){transmit('transcript-warning',error.message);}
          }
          if(disposed)return;
          if(terminals>=2)throw new Error('Close another native terminal first.');
          const env = { ...process.env, TERM: 'xterm-256color' };
          if (login) env.XDG_CONFIG_HOME=path.join(chatRoot,'config');
          else if (!project && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
          terminal = spawn(program.file, program.args, { cwd: root, cols: size(data.cols, 20, 300, 100), rows: size(data.rows, 6, 120, 30), env, name: 'xterm-256color' });
          terminals++;
          terminal.onData(output => {
            if (client.bufferedAmount > 4 * 1024 * 1024) { client.close(1013, 'Terminal consumer is too slow'); return; }
            transmit('output', output);
          });
          terminal.onExit(async event => { if (terminal) { terminals--; terminal = null; } clearTimeout(timer);if(transcript&&!disposed){try{const update=await transcript.read();if(update&&!disposed)transmit('transcript',update);}catch{}} transmit('exit', event.exitCode); });
          transmit('ready', {sync:Boolean(transcript)});
          if(transcript)timer=setTimeout(pollTranscript,500);
        } else if (data.type === 'input' && terminal && typeof data.value === 'string') terminal.write(data.value);
        else if (data.type === 'resize' && terminal) terminal.resize(size(data.cols, 20, 300, 100), size(data.rows, 6, 120, 30));
      } catch (error) { transmit('error', error.message); }
      finally { if(startRequest)starting = false; }
    });
  });
}

function size(value, minimum, maximum, fallback) {
  return Number.isInteger(value) ? Math.min(maximum, Math.max(minimum, value)) : fallback;
}
