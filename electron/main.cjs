const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fsSync = require('node:fs');
const { pathToFileURL } = require('node:url');

let mainWindow = null;
let backendServer = null;
let currentStagingRoot = '';
let currentOutputRoot = '';
let ipcRegistered = false;

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    return createWindow();
  });

  app.on('window-all-closed', () => {
    if (backendServer) {
      backendServer.closeAllConnections?.();
      backendServer.close();
      backendServer = null;
    }
    app.quit();
  });
}

function registerIpcHandlers() {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle('dialog:pickFiles', async () => {
    if (!mainWindow) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Images or Videos',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Media Files',
          extensions: ['jpg', 'jpeg', 'png', 'webp', 'mp4', 'mov', 'mkv', 'avi'],
        },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pickFolder', async () => {
    if (!mainWindow) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Folders to Compress',
      properties: ['openDirectory', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('shell:openFile', async (_event, targetPath) => {
    if (!targetPath || typeof targetPath !== 'string') return { ok: false, error: 'Invalid path' };
    const err = await shell.openPath(targetPath);
    return err ? { ok: false, error: err } : { ok: true };
  });

  ipcMain.handle('shell:openOutput', async (_event, targetPath, mode = 'output') => {
    if (targetPath && typeof targetPath === 'string') {
      shell.showItemInFolder(targetPath);
      return { ok: true };
    }
    const dir = mode === 'staging' || !fsSync.existsSync(currentOutputRoot)
      ? currentStagingRoot
      : currentOutputRoot;
    if (!dir) return { ok: false, error: 'Output directory not ready' };
    const err = await shell.openPath(dir);
    return err ? { ok: false, error: err } : { ok: true };
  });
}

async function createWindow() {
  const serverEntry = pathToFileURL(path.resolve(__dirname, '../server/src/index.js')).href;
  const { startBackendServer } = await import(serverEntry);
  const { server, port, stagingRoot, outputRoot } = await startBackendServer(0);
  backendServer = server;
  currentStagingRoot = stagingRoot;
  currentOutputRoot = outputRoot;

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#1e2126',
    title: 'MediaPress',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const devUrl = process.env.ELECTRON_DEV_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadURL(`http://127.0.0.1:${port}`);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}
