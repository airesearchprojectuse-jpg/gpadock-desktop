const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('SCHOLARA_DESKTOP', {
  isDesktop: true,
  isElectron: true,
  hasBlackboardSSO: true,
  hasCanvasSSO: true,
  supportedLms: ['blackboard', 'canvas'],
  platform: process.platform,
  version: '1.1.0',
  openBlackboardLogin: (url, university, uniName) => {
    ipcRenderer.send('open-bb-login', {
      url: String(url || ''),
      university: String(university || ''),
      uniName: String(uniName || '')
    });
  },
  silentRefreshBlackboard: (url, university) => {
    ipcRenderer.send('silent-refresh-bb', {
      url: String(url || ''),
      university: String(university || '')
    });
  },
  clearBlackboardSession: () => ipcRenderer.invoke('clear-bb-session'),
  openCanvasLogin: (url, university, uniName) => {
    ipcRenderer.send('open-canvas-login', {
      url: String(url || ''),
      university: String(university || ''),
      uniName: String(uniName || '')
    });
  },
  silentRefreshCanvas: (url, university) => {
    ipcRenderer.send('silent-refresh-canvas', {
      url: String(url || ''),
      university: String(university || '')
    });
  },
  clearCanvasSession: () => ipcRenderer.invoke('clear-canvas-session')
});

ipcRenderer.on('bb-sso-complete', (_event, detail) => {
  try {
    window.dispatchEvent(new CustomEvent('scholara:bb-sso-complete', { detail: detail || {} }));
  } catch (_) {}
});

ipcRenderer.on('canvas-sso-complete', (_event, detail) => {
  try {
    window.dispatchEvent(new CustomEvent('scholara:lms-sso-complete', { detail: { lms: 'canvas', ...(detail || {}) } }));
  } catch (_) {}
});
