let runningTerminal;

export async function openTerminal({ folder, prompt, model, resume = false, kind = 'freebuff', onExport, onTranscript, onSubmit, onClose }) {
  const dialog = document.getElementById('terminal-dialog');
  const screen = document.getElementById('terminal-screen');
  const task = document.getElementById('terminal-task');
  const paste = document.getElementById('terminal-paste');
  const acceptModel = document.getElementById('terminal-use-active');
  const picker = document.getElementById('terminal-picker');
  const submit = document.getElementById('terminal-submit');
  const resumeButton = document.getElementById('terminal-resume');
  const resumeId = document.getElementById('terminal-resume-id');
  const newButton = document.getElementById('terminal-new');
  const exportButton = document.getElementById('terminal-export');
  const saveButton = document.getElementById('terminal-save');
  const historyButton = document.getElementById('terminal-history');
  const status = document.getElementById('terminal-status');
  const mirror = document.getElementById('terminal-mirror');
  const mirrorText = document.getElementById('terminal-mirror-text');
  const viewButton = document.getElementById('terminal-view');
  const login=kind==='opencode-login';
  if (runningTerminal) runningTerminal();
  if (!document.querySelector('link[data-xterm]')) {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = '/vendor/xterm.css'; link.dataset.xterm = 'true'; document.head.append(link);
  }
  const [{ Terminal }, { FitAddon }] = await Promise.all([import('/vendor/xterm.mjs'), import('/vendor/addon-fit.mjs')]);
  document.getElementById('terminal-heading').textContent=login?'OpenCode account':'Freebuff';
  document.getElementById('terminal-model').textContent = login?'Sign in through the installed official OpenCode client.':`Requested model: ${model || 'Automatic model selection'}. Choose it in Freebuff's picker.`;
  document.getElementById('terminal-note').textContent=login?'Follow the native OpenCode login flow. Muixon restricts its OpenCode model requests to verified zero-price chat models.':'Choose your model in Freebuff’s picker, then Send task. Its native terminal stays visible while it works, and Muixon syncs saved conversation messages. Save to Muixon is available for manual export.';
  for(const button of [task,paste,picker,resumeButton,resumeId,newButton,exportButton,historyButton])button.hidden=login;
  acceptModel.hidden=true;
  saveButton.hidden=login||!onExport;
  mirror.hidden=true;mirrorText.textContent='';viewButton.hidden=true;
  screen.replaceChildren(); task.disabled = true; paste.disabled=true; picker.disabled = true; submit.disabled = true; exportButton.disabled=true; saveButton.disabled=true; historyButton.disabled=true;
  status.textContent = `Starting ${login?'OpenCode':'Freebuff'}…`; if(!dialog.open)dialog.showModal();
  const terminal = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: 'Consolas, monospace', scrollback: 3000,
    theme: { background: '#101820', foreground: '#e5edf0', cursor: '#80d5bf', selectionBackground: '#385b58' } });
  const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(screen); fit.fit();
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/${login?'opencode-login':'freebuff'}-terminal`);
  let ready = false, disposed = false, composerReady = false, taskPrepared = false, taskSent = false, waiting = false, saving=false, lastUser='',submittedAfter='',activeModel='',requestedModel=model||'Freebuff';
  const normalize=value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');
  const matchesModel=()=>login||!activeModel||/native model picker|automatic|^freebuff$/i.test(requestedModel)||normalize(activeModel)===normalize(requestedModel);
  const send = value => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value)); };
  const updateControls=()=>{if(login)return;const match=matchesModel();picker.disabled=!ready||!composerReady;task.disabled=!ready||!composerReady||!prompt||taskSent||!match;paste.disabled=task.disabled;acceptModel.hidden=!ready||!composerReady||match;historyButton.disabled=!ready||!composerReady;exportButton.disabled=!ready||!composerReady;saveButton.disabled=!ready||!composerReady||!onExport||saving;};
  const updateComposer=()=>{
    if(login||disposed)return;
    const buffer=terminal.buffer.active,rows=[];
    for(let i=buffer.viewportY;i<Math.min(buffer.length,buffer.viewportY+terminal.rows);i++)rows.push(buffer.getLine(i)?.translateToString(true)||'');
    const text=rows.join('\n');
    const visible=/enter a coding task|\/model to change|chat:\s*(?:new chat|\S)/i.test(text)&&!/choose model\s*·|enter select\s*·\s*esc cancel/i.test(text);
    const footer=rows.findLast(row=>/\s·\s(?:[a-zA-Z]:\\|\/)/.test(row)&&/\/model to change|Chat:/.test(row));
    const native=footer?.match(/^(.+?)\s·\s(?:[a-zA-Z]:\\|\/)/)?.[1]?.replace(/\s[•●]\s(?:balanced|high|max|low|minimal|none|medium|default)\s*$/i,'').trim();
    const changed=Boolean(native&&native!==activeModel);
    if(changed){activeModel=native;document.getElementById('terminal-model').textContent=`Requested: ${requestedModel}. Active native model: ${activeModel}.`;}
    if(visible!==composerReady||changed){composerReady=visible;updateControls();if(visible&&!taskSent)status.textContent=matchesModel()?'Native composer ready. Send your task.':'Choose the requested model in the native picker, or use the active model.';}
  };
  const markSubmitted=()=>{if(taskSent)return;submittedAfter=lastUser;taskSent=true;waiting=true;taskPrepared=false;updateControls();status.textContent='Task entered in Freebuff. Waiting for the native response…';onSubmit?.();};
  socket.onopen = () => send({ type: 'start', folder, cols: terminal.cols, rows: terminal.rows, resume, sync:Boolean(onTranscript),promptPrefix:String(prompt||'').trim().slice(0,97) });
  socket.onmessage = event => {
    if (disposed) return;
    const data = JSON.parse(event.data);
    if (data.type === 'ready') { ready = true;submit.disabled=false;updateControls();status.textContent = login?'OpenCode login running':'Freebuff starting up…'; if(document.visibilityState==='visible')terminal.focus(); }
    else if (data.type === 'output') terminal.write(data.value,updateComposer);
    else if (data.type === 'transcript') {
      const value=data.value;
      if(value.warning){status.textContent=value.warning;return;}
      onTranscript?.({...value,nativeModel:activeModel});
      const newest=value.messages.findLast(message=>message.role==='user');lastUser=newest?.nativeId||newest?.content||'';
      const current=!taskSent||Boolean(lastUser&&((submittedAfter&&lastUser!==submittedAfter)||String(newest?.content||'').trim().startsWith(String(prompt||'').trim().slice(0,97))));
      if(value.reply){mirror.hidden=false;mirrorText.textContent=value.reply;viewButton.hidden=false;if(current){waiting=taskSent&&!value.complete;status.textContent=value.complete?'Freebuff response saved in Muixon.':'Freebuff response received and synced.';}else status.textContent='Previous response synced. Waiting for your new task…';}
      else if(value.error){waiting=false;mirror.hidden=false;mirrorText.textContent=value.error;status.textContent='Freebuff reported an error.';}
      else if(taskSent)status.textContent='Freebuff saved the prompt. Waiting for a response…';
    }
    else if(data.type==='transcript-warning')status.textContent=data.value;
    else if (data.type === 'exit') { ready = false;waiting=false;status.textContent = `${login?'OpenCode':'Freebuff'} exited (${data.value})`;submit.disabled=true;updateControls(); }
    else if (data.type === 'error') { ready = false;updateControls();submit.disabled=true;status.textContent = data.value; terminal.writeln(`\r\n${data.value}`); }
  };
  socket.onerror = () => { if (!disposed) status.textContent = 'Could not connect to the local terminal.'; };
  socket.onclose = () => { if (disposed) return; ready = false;waiting=false;submit.disabled=true;updateControls();if (dialog.open) status.textContent = 'Terminal disconnected'; };
  terminal.onData(value => { if (ready){send({ type: 'input', value });if(taskPrepared&&value==='\r')markSubmitted();} });
  terminal.onResize(({ cols, rows }) => { if (ready) send({ type: 'resize', cols, rows }); });
  terminal.onScroll(updateComposer);
  const observer = new ResizeObserver(() => { if (dialog.open) fit.fit(); }); observer.observe(screen);
  const nativeCommand = command => {
    if(!ready||!composerReady||document.visibilityState!=='visible')return false;
    terminal.focus();terminal.paste(command);
    setTimeout(()=>{if(ready&&!disposed&&document.visibilityState==='visible')send({type:'input',value:'\r'});},180);
    return true;
  };
  picker.onclick = () => nativeCommand('/model');
  acceptModel.onclick=()=>{if(activeModel){requestedModel=activeModel;document.getElementById('terminal-model').textContent=`Active native model: ${activeModel}.`;status.textContent='Native composer ready. Send your task.';updateControls();}};
  historyButton.onclick=()=>nativeCommand('/history');
  const reopen=value=>openTerminal({folder,prompt,model,resume:value,onExport,onTranscript,onSubmit,onClose}).catch(error=>{status.textContent=error.message;});
  resumeButton.onclick=()=>{if(confirm('Open Freebuff’s last saved session in this folder?'))reopen(true);};
  resumeId.onclick=()=>{const id=window.prompt('Enter the Freebuff conversation ID from your native session history.');if(id&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id.trim()))reopen(id.trim());else if(id)status.textContent='Enter a valid Freebuff conversation ID.';};
  newButton.onclick=()=>{if(confirm('Open a new Freebuff conversation in this folder?'))reopen(false);};
  exportButton.onclick=()=>nativeCommand('/export');
  saveButton.onclick=async()=>{
    const filename=`muixon-freebuff-${crypto.randomUUID()}.json`;
    if(!nativeCommand(`/export ${filename}`))return;
    saving=true;updateControls();status.textContent='Waiting for the native conversation export…';
    try{
      for(let attempt=0;attempt<24;attempt++){
        await new Promise(resolve=>setTimeout(resolve,500));if(disposed)return;
        const response=await fetch('/api/freebuff/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({folder,filename})});
        if(response.status===404)continue;
        const result=await response.json();if(!response.ok)throw new Error(result.error||'Could not import Freebuff export.');
        onExport(result.messages);status.textContent='Native conversation saved in Muixon.';return;
      }
      throw new Error('No export received. Finish the native run and retry with an empty input.');
    }catch(error){if(!disposed)status.textContent=error.message;}
    finally{saving=false;if(!disposed)updateControls();}
  };
  const prepareTask=()=>{if(!ready||!composerReady||!prompt||taskSent||!matchesModel()||document.visibilityState!=='visible')return false;if(!taskPrepared){terminal.paste(prompt);taskPrepared=true;}terminal.focus();return true;};
  paste.onclick=()=>{if(prepareTask())status.textContent='Task pasted. Edit it in the native input or press Send task.';};
  task.onclick=()=>{if(!prepareTask())return;task.disabled=true;paste.disabled=true;setTimeout(()=>{if(!disposed&&ready&&composerReady&&document.visibilityState==='visible'){send({type:'input',value:'\r'});markSubmitted();}else updateControls();},350);};
  submit.onclick = () => { if(ready){send({type:'input',value:'\r'});if(taskPrepared)markSubmitted();terminal.focus();} };
  const visibility=()=>{if(document.visibilityState==='hidden')terminal.blur();else if(dialog.open)terminal.focus();};
  document.addEventListener('visibilitychange',visibility);
  const close = () => {
    disposed = true; ready = false;
    document.removeEventListener('visibilitychange',visibility);observer.disconnect(); socket.close(); terminal.dispose(); runningTerminal = null;
    dialog.removeEventListener('close',close);
    dialog.removeEventListener('cancel',cancel);
    onClose?.({waiting,taskSent});
  };
  const cancel=event=>{event.preventDefault();};
  const closeDialog=()=>{if(!waiting||confirm('Freebuff may still be working. Closing the terminal stops the native client. Close it now?'))dialog.close();};
  dialog.querySelector('.close').onclick=closeDialog;viewButton.onclick=closeDialog;
  dialog.addEventListener('cancel',cancel);
  runningTerminal = close; dialog.addEventListener('close',close,{once:true});
}
