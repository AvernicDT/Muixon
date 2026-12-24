import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let window, localServer;

function availablePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error',reject);
    probe.listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>resolve(port));});
  });
}

async function hostUrl() {
  try {
    if(process.argv.includes('--smoke-test')) throw new Error('Test local startup');
    const response = await fetch('http://127.0.0.1:4173/api/catalog', { signal: AbortSignal.timeout(1000) });
    const value = await response.json();
    if(response.ok && Array.isArray(value.models) && Array.isArray(value.images)) return 'http://127.0.0.1:4173';
  } catch {}
  // Prefer the standard port so a desktop host can share its browser session.
  const port = await new Promise(resolve => { const probe=net.createServer();probe.once('error',()=>resolve(0));probe.listen(4173,'127.0.0.1',()=>probe.close(()=>resolve(4173))); });
  const selected = port || await availablePort();
  process.env.PORT = String(selected);
  process.env.MUIXON_BIND_HOST = '127.0.0.1';
  process.env.MUIXON_DEFAULT_FOLDER ||= app.getPath('documents');
  process.env.MUIXON_DATA_DIR ||= path.join(app.getPath('userData'),'workspace');
  process.env.MUIXON_DOWNLOAD_DIR ||= app.isPackaged ? path.join(process.resourcesPath,'downloads') : path.resolve('downloads');
  const { server } = await import('./server.mjs'); localServer = server;
  return `http://127.0.0.1:${selected}`;
}

async function createWindow() {
  const origin = await hostUrl();
  if(process.argv.includes('--smoke-test')) {
    const result=await fetch(`${origin}/api/catalog`);
    if(!result.ok)throw new Error(`Local host failed (${result.status})`);
    const catalog=await result.json(); console.log(`Packaged Muixon host started: ${catalog.models.length} catalog entries`); app.exit(0); return;
  }
  window = new BrowserWindow({ width: 1360, height: 900, minWidth: 800, minHeight: 600, autoHideMenuBar: true, backgroundColor: '#101820', title: 'Muixon',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, preload: fileURLToPath(new URL('./desktop-preload.cjs', import.meta.url)) } });
  const mainWindow = window;
  ipcMain.handle('muixon:pick-folder', async event => {
    const frame = event.senderFrame;
    if (event.sender !== mainWindow.webContents || !frame || frame.parent || new URL(frame.url).origin !== origin) throw new Error('The project picker is available only in Muixon’s main window.');
    const result = await dialog.showOpenDialog(mainWindow,{ title:'Choose a project folder', defaultPath:app.getPath('documents'), properties:['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  mainWindow.once('closed',()=>ipcMain.removeHandler('muixon:pick-folder'));
  window.webContents.setWindowOpenHandler(({url})=>{if(/^https?:\/\//.test(url))shell.openExternal(url);return{action:'deny'};});
  window.webContents.on('will-navigate',(event,url)=>{if(new URL(url).origin!==origin){event.preventDefault();if(/^https?:\/\//.test(url))shell.openExternal(url);}});
  await window.loadURL(`${origin}/app`);
}

if(!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',()=>{if(window){if(window.isMinimized())window.restore();window.focus();}});
  app.whenReady().then(createWindow).catch(error=>{console.error(error);app.exit(1);});
  app.on('window-all-closed',()=>app.quit());
  app.on('before-quit',()=>localServer?.close());
}
