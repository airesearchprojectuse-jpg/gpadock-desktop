const { app, BrowserWindow, Menu, shell, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');

const APP_ORIGIN = process.env.GPADOCK_ORIGIN || 'https://gpadock.com';
const APP_HOST = new URL(APP_ORIGIN).hostname;
const STATE_FILE = path.join(app.getPath('userData'), 'window-state.json');

const IDP_HOST_RE = /(login\.microsoftonline\.com|login\.live\.com|adfs\.|sts\.|okta\.|auth0\.|duosecurity\.com|sso\.|idp\.|cas\.)/i;
const BB_SESSION_NAMES = new Set(['s_session_id', 'BbRouter', 'JSESSIONID', 'session_id', 'AWSELBAuthSessionCookie']);

let mainWindow = null;
let ssoWindow = null;

function loadWindowState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
      return {
        width: Math.max(960, Math.min(2600, parsed.width)),
        height: Math.max(640, Math.min(1800, parsed.height)),
        x: Number.isFinite(parsed.x) ? parsed.x : undefined,
        y: Number.isFinite(parsed.y) ? parsed.y : undefined
      };
    }
  } catch (_) {}
  return { width: 1360, height: 860 };
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const b = win.getBounds();
    fs.writeFileSync(STATE_FILE, JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height }));
  } catch (_) {}
}

function isSameAppOrigin(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.hostname === APP_HOST || u.hostname === `www.${APP_HOST}`;
  } catch (_) {
    return false;
  }
}

function isSafeExternalUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:';
  } catch (_) {
    return false;
  }
}

function emitSSOComplete(detail) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bb-sso-complete', detail);
  }
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Home Workspace', accelerator: 'CmdOrCtrl+Shift+H', click: () => mainWindow?.loadURL(APP_ORIGIN) },
        { label: 'Download Center', click: () => mainWindow?.loadURL(`${APP_ORIGIN}/download`) },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        { label: 'GPADock Website', click: () => shell.openExternal(`${APP_ORIGIN}/?landing=1`) },
        { label: 'Changelog', click: () => shell.openExternal(`${APP_ORIGIN}/changelog`) },
        { label: 'Contact Support', click: () => shell.openExternal('mailto:support@gpadock.com') }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  const st = loadWindowState();
  mainWindow = new BrowserWindow({
    width: st.width,
    height: st.height,
    x: st.x,
    y: st.y,
    minWidth: 960,
    minHeight: 640,
    title: 'GPADock',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#FFFFFF',
    titleBarStyle: process.platform === 'darwin' ? 'default' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  let _winSaveTimer = null;
  const debouncedSaveWin = () => {
    if (_winSaveTimer) clearTimeout(_winSaveTimer);
    _winSaveTimer = setTimeout(() => { _winSaveTimer = null; saveWindowState(mainWindow); }, 300);
  };
  mainWindow.on('resize', debouncedSaveWin);
  mainWindow.on('move', debouncedSaveWin);
  mainWindow.on('close', () => {
    if (_winSaveTimer) { clearTimeout(_winSaveTimer); _winSaveTimer = null; }
    saveWindowState(mainWindow);
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSameAppOrigin(url)) return { action: 'allow' };
    if (isSafeExternalUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    let allowedOAuth = false;
    try {
      const u = new URL(url);
      if (u.protocol === 'https:') {
        const h = u.hostname.toLowerCase();
        allowedOAuth =
          h === 'accounts.google.com' ||
          h === 'login.microsoftonline.com' ||
          (h === 'github.com' && u.pathname.startsWith('/login'));
      }
    } catch (_) {
      allowedOAuth = false;
    }
    if (!isSameAppOrigin(url) && !allowedOAuth) {
      event.preventDefault();
      if (isSafeExternalUrl(url)) shell.openExternal(url);
    }
  });

  mainWindow.loadURL(APP_ORIGIN);
}

async function collectAndSyncBlackboardCookies(bbOrigin, university, silent) {
  const bbSes = session.fromPartition('persist:blackboard');
  const cookies = await bbSes.cookies.get({ url: bbOrigin });
  if (!cookies || cookies.length === 0) return { ok: false, reason: 'no_cookies' };

  const hasBbAuth = cookies.some((c) => BB_SESSION_NAMES.has(c.name));
  if (!hasBbAuth) return { ok: false, reason: 'not_authenticated' };

  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');

  // Read GPADock session cookie from main window session
  const appCookies = await mainWindow.webContents.session.cookies.get({ url: APP_ORIGIN });
  const appCookieHeader = appCookies.map((c) => `${c.name}=${c.value}`).join('; ');

  const resp = await fetch(`${APP_ORIGIN}/api/cookie`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(appCookieHeader ? { Cookie: appCookieHeader } : {})
    },
    body: JSON.stringify({
      cookie: cookieHeader,
      base_url: bbOrigin,
      university: university || '',
      validate: true,
      source: silent ? 'desktop_silent_refresh' : 'desktop_sso'
    })
  });

  const json = await resp.json().catch(() => ({}));
  if (resp.ok && json && json.ok) {
    return { ok: true, user: json.user || null };
  }
  return { ok: false, reason: 'api_rejected', error: json.error || `HTTP ${resp.status}` };
}

function openBlackboardSSO({ url, university, uniName, silent = false }) {
  let targetUrl;
  try {
    targetUrl = new URL(url);
    if (targetUrl.protocol !== 'https:' && targetUrl.protocol !== 'http:') return;
  } catch (_) {
    emitSSOComplete({ ok: false, cancelled: false, silent, error: 'Invalid Blackboard URL' });
    return;
  }
  const bbOrigin = targetUrl.origin;
  const bbHost = targetUrl.hostname;

  if (ssoWindow && !ssoWindow.isDestroyed()) {
    ssoWindow.close();
    ssoWindow = null;
  }

  let finished = false;
  let checking = false;
  let timeoutId = null;

  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    parent: silent ? undefined : mainWindow,
    show: !silent,
    title: uniName ? `Sign In — ${uniName} Blackboard` : 'Blackboard SSO Sign In',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      partition: 'persist:blackboard',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  ssoWindow = win;

  const finish = (detail) => {
    if (finished) return;
    finished = true;
    if (timeoutId) clearTimeout(timeoutId);
    if (!win.isDestroyed()) win.close();
    if (ssoWindow === win) ssoWindow = null;
    emitSSOComplete(detail);
  };

  const tryCapture = async () => {
    if (finished || checking || win.isDestroyed()) return;
    let curUrl = '';
    try { curUrl = win.webContents.getURL(); } catch (_) { return; }
    let curHost = '';
    try { curHost = new URL(curUrl).hostname; } catch (_) { return; }
    if (!curHost || IDP_HOST_RE.test(curHost)) return;
    if (curHost !== bbHost && !curHost.endsWith(`.${bbHost}`)) return;
    if (/\/(login|signin|auth|logout)\b/i.test(curUrl)) return;

    checking = true;
    try {
      const result = await collectAndSyncBlackboardCookies(bbOrigin, university, silent);
      if (result.ok) {
        finish({ ok: true, user: result.user, silent });
      }
    } catch (_) {
      // Wait for next navigation if still completing SSO
    } finally {
      checking = false;
    }
  };

  win.webContents.on('did-navigate', () => setTimeout(tryCapture, 600));
  win.webContents.on('did-finish-load', () => setTimeout(tryCapture, 800));
  win.on('closed', () => {
    if (!finished) {
      finished = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (ssoWindow === win) ssoWindow = null;
      emitSSOComplete(silent ? { ok: false, silent: true, needs_login: true } : { ok: false, cancelled: true });
    }
  });

  if (silent) {
    timeoutId = setTimeout(() => {
      finish({ ok: false, silent: true, needs_login: true });
    }, 12000);
  }

  win.loadURL(targetUrl.toString());
}

ipcMain.on('open-bb-login', (event, payload) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return;
  openBlackboardSSO({ ...(payload || {}), silent: false });
});

ipcMain.on('silent-refresh-bb', (event, payload) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return;
  openBlackboardSSO({ ...(payload || {}), silent: true });
});

app.whenReady().then(() => {
  buildMenu();
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
