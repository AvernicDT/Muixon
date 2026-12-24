const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('muixonDesktop', {
  pickFolder: () => ipcRenderer.invoke('muixon:pick-folder'),
});
