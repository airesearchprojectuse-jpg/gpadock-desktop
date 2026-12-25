const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('SCHOLARA_DESKTOP', {
  isDesktop: true,
  isElectron: true,
  hasBlackboardSSO: true,
  platform: process.platform,
  version: '1.0.1',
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
  clearBlackboardSession: () => ipcRenderer.invoke('clear-bb-session')
});

ipcRenderer.on('bb-sso-complete', (_event, detail) => {
  try {
    window.dispatchEvent(new CustomEvent('scholara:bb-sso-complete', { detail: detail || {} }));
  } catch (_) {}
});
