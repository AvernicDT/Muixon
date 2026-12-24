let cleanup;

export async function openProjectTerminal(folder, task) {
  const dialog = document.getElementById('project-terminal-dialog');
  const screen = document.getElementById('project-terminal-screen');
  const status = document.getElementById('project-terminal-status');
  const interrupt = document.getElementById('project-terminal-interrupt');
  if (cleanup) cleanup();
  if (!document.querySelector('link[data-xterm]')) {
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet'; stylesheet.href = '/vendor/xterm.css'; stylesheet.dataset.xterm = 'true'; document.head.append(stylesheet);
  }
  const [{ Terminal }, { FitAddon }] = await Promise.all([import('/vendor/xterm.mjs'),import('/vendor/addon-fit.mjs')]);
  document.getElementById('project-terminal-path').textContent = folder;
  document.getElementById('project-terminal-title').textContent = task?.label || 'Project terminal';
  status.textContent = 'Starting local shell…'; interrupt.disabled = true; screen.replaceChildren();
  if (!dialog.open) dialog.showModal();
  const terminal = new Terminal({ cursorBlink:true, fontSize:13, theme:{background:'#101820',foreground:'#e5edf0',cursor:'#80d5bf'} });
  const fit = new FitAddon();terminal.loadAddon(fit);terminal.open(screen);fit.fit();
  const socket = new WebSocket(`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/api/project-terminal`);
  let ready=false,disposed=false;
  const send = value => { if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify(value)); };
  socket.onopen=()=>send({type:'start',folder,task:task?.id,cols:terminal.cols,rows:terminal.rows});
  socket.onmessage=event=>{
    if(disposed)return;
    const {type,value}=JSON.parse(event.data);
    if(type==='output')terminal.write(value);
    else if(type==='ready'){ready=true;interrupt.disabled=false;status.textContent='Shell running on this computer';terminal.focus();}
    else if(type==='exit'||type==='error'){ready=false;interrupt.disabled=true;status.textContent=type==='error'?value:`Shell exited with code ${value}`;}
  };
  socket.onerror=()=>{if(!disposed)status.textContent='Could not connect to the local shell.';};
  socket.onclose=()=>{if(!disposed&&ready){status.textContent='Shell disconnected';ready=false;interrupt.disabled=true;}};
  terminal.onData(value=>{if(ready)send({type:'input',value});});
  terminal.onResize(({cols,rows})=>{if(ready)send({type:'resize',cols,rows});});
  interrupt.onclick=()=>{if(ready){send({type:'input',value:'\x03'});terminal.focus();}};
  const observer=new ResizeObserver(()=>{if(dialog.open)fit.fit();});observer.observe(screen);
  const close=()=>{disposed=true;observer.disconnect();socket.close();terminal.dispose();dialog.removeEventListener('close',close);cleanup=null;};
  cleanup=close;dialog.addEventListener('close',close,{once:true});
}
