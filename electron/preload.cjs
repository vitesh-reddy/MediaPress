const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  getPathForFile: (file) => webUtils.getPathForFile(file),
  pickFiles: () => ipcRenderer.invoke('dialog:pickFiles'),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  openFile: (filePath) => ipcRenderer.invoke('shell:openFile', filePath),
  openOutput: (targetPath, mode) => ipcRenderer.invoke('shell:openOutput', targetPath, mode),
});
