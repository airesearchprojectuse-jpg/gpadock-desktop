const { app, BrowserWindow, Menu, shell, ipcMain, session, net } = require('electron');
const fs = require('fs');
const path = require('path');

const APP_ORIGIN = app.isPackaged ? 'https://gpadock.com' : (process.env.GPADOCK_ORIGIN || 'https://gpadock.com');
const APP_URL = new URL(APP_ORIGIN);
const APP_HOST = APP_URL.hostname;
const STATE_FILE = path.join(app.getPath('userData'), 'window-state.json');

const IDP_HOST_RE = /(login\.microsoftonline\.com|login\.live\.com|adfs\.|sts\.|okta\.|auth0\.|duosecurity\.com|sso\.|idp\.|cas\.)/i;
const BB_SESSION_NAMES = new Set(['s_session_id', 'BbRouter', 'JSESSIONID', 'session_id', 'AWSELBAuthSessionCookie']);
const CANVAS_SESSION_NAMES = new Set(['canvas_session', '_legacy_normandy_session', 'log_session_id']);
const MOODLE_SESSION_NAMES = new Set(['MoodleSession', 'MOODLEID1_']);

let mainWindow = null;
let ssoWindow = null;
let canvasSsoWindow = null;
let moodleSsoWindow = null;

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
    return (
      u.protocol === APP_URL.protocol &&
      u.port === APP_URL.port &&
      (u.hostname === APP_HOST || u.hostname === `www.${APP_HOST}`)
    );
  } catch (_) {
    return false;
  }
}

function isSafeHttpsBlackboardUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !h ||
      h === 'localhost' ||
      h === '0.0.0.0' ||
      h === '::1' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.endsWith('.home.arpa') ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(h) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
      /^(fc|fd)[0-9a-f]{0,2}:/i.test(h) ||
      /^fe80:/i.test(h)
    ) {
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

function isAllowedOAuthUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return (
      h === 'accounts.google.com' ||
      h === 'login.microsoftonline.com' ||
      h === 'login.live.com' ||
      (h === 'github.com' && (u.pathname.startsWith('/login') || u.pathname.startsWith('/session')))
    );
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

function emitCanvasSSOComplete(detail) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('canvas-sso-complete', { lms: 'canvas', ...(detail || {}) });
  }
}

function emitMoodleSSOComplete(detail) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('moodle-sso-complete', { lms: 'moodle', ...(detail || {}) });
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
        { label: 'Back', accelerator: 'CmdOrCtrl+[', click: () => { if (mainWindow?.webContents.canGoBack()) mainWindow.webContents.goBack(); } },
        { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: () => { if (mainWindow?.webContents.canGoForward()) mainWindow.webContents.goForward(); } },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        ...(!app.isPackaged ? [{ role: 'toggleDevTools' }] : []),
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

  // R17 P1-13: Strip Electron/... token from User-Agent so Cloudflare Turnstile & OAuth treat it as standard Chromium
  try {
    const cleanUa = mainWindow.webContents.getUserAgent().replace(/\s*Electron\/[^\s]+/i, '');
    mainWindow.webContents.setUserAgent(cleanUa);
  } catch (_) {}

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

  const guardMainNav = (event, url, _isInPlace, isMainFrame) => {
    // R17 P0-17: Never intercept sub-frame (iframe) navigations/redirects such as Cloudflare Turnstile challenges.cloudflare.com
    if (isMainFrame === false || (event && event.isMainFrame === false)) return;
    if (!isSameAppOrigin(url) && !isAllowedOAuthUrl(url)) {
      event.preventDefault();
      if (isSafeExternalUrl(url)) shell.openExternal(url);
    }
  };
  mainWindow.webContents.on('will-navigate', guardMainNav);
  mainWindow.webContents.on('will-redirect', guardMainNav);

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    const safeDesc = String(errorDesc || 'Network error').replace(/[<>&"]/g, '');
    const safeUrl = String(validatedURL || APP_ORIGIN).replace(/[<>&"]/g, '');
    const offlineHtml = `<!doctype html><html><head><meta charset="utf-8"><title>GPADock Offline</title>` +
      `<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f5f5f7;color:#1d1d1f;text-align:center;}` +
      `.card{background:#fff;padding:28px 34px;border-radius:16px;border:1px solid #e5e5ea;max-width:420px;box-shadow:0 8px 24px rgba(0,0,0,.06);}` +
      `button{margin-top:14px;background:#0071e3;color:#fff;border:none;border-radius:999px;padding:10px 22px;font-size:14px;font-weight:600;cursor:pointer;}</style></head>` +
      `<body><div class="card"><h2>Unable to reach GPADock</h2><p style="font-size:13px;color:#6e6e73;line-height:1.5;">${safeDesc}<br>${safeUrl}</p>` +
      `<p style="font-size:12px;color:#6e6e73;">If you are on campus Wi-Fi, complete any captive portal login first.</p>` +
      `<button onclick="location.href='${APP_ORIGIN}'">Retry</button></div></body></html>`;
    mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(offlineHtml)}`);
  });

  mainWindow.loadURL(APP_ORIGIN);
}

async function collectAndSyncBlackboardCookies(bbOrigin, university, silent) {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, reason: 'no_main_window' };
  const bbSes = session.fromPartition('persist:blackboard');
  const cookies = await bbSes.cookies.get({ url: bbOrigin });
  if (!cookies || cookies.length === 0) return { ok: false, reason: 'no_cookies' };

  const hasBbAuth = cookies.some((c) => BB_SESSION_NAMES.has(c.name));
  if (!hasBbAuth) return { ok: false, reason: 'not_authenticated' };

  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');

  // Read GPADock session cookie from main window session
  const appCookies = await mainWindow.webContents.session.cookies.get({ url: APP_ORIGIN });
  const appCookieHeader = appCookies.map((c) => `${c.name}=${c.value}`).join('; ');

  const resp = await net.fetch(`${APP_ORIGIN}/api/cookie`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': APP_ORIGIN,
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
  if (!isSafeHttpsBlackboardUrl(url)) {
    emitSSOComplete({ ok: false, cancelled: false, silent, error: 'Blackboard URL must be a public HTTPS address.' });
    return;
  }
  const targetUrl = new URL(url);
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

  win.webContents.setWindowOpenHandler(({ url: popUrl }) => {
    if (isSafeHttpsBlackboardUrl(popUrl)) {
      win.loadURL(popUrl);
    }
    return { action: 'deny' };
  });
  const guardSsoNav = (event, navUrl) => {
    if (!isSafeHttpsBlackboardUrl(navUrl)) {
      event.preventDefault();
    }
  };
  win.webContents.on('will-navigate', guardSsoNav);
  win.webContents.on('will-redirect', guardSsoNav);
  win.webContents.on('did-fail-load', (_event, errorCode, errorDesc, _failedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    finish({ ok: false, silent, needs_login: silent, error: `Failed to load Blackboard portal (${errorDesc || errorCode}).` });
  });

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

async function collectAndSyncCanvasCookies(canvasOrigin, university, silent) {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, reason: 'no_main_window' };
  const cvSes = session.fromPartition('persist:canvas');
  const cookies = await cvSes.cookies.get({ url: canvasOrigin });
  if (!cookies || cookies.length === 0) return { ok: false, reason: 'no_cookies' };

  const hasCanvasAuth = cookies.some((c) => CANVAS_SESSION_NAMES.has(c.name));
  if (!hasCanvasAuth) return { ok: false, reason: 'not_authenticated' };

  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const appCookies = await mainWindow.webContents.session.cookies.get({ url: APP_ORIGIN });
  const appCookieHeader = appCookies.map((c) => `${c.name}=${c.value}`).join('; ');

  const resp = await net.fetch(`${APP_ORIGIN}/api/lms/connect`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': APP_ORIGIN,
      ...(appCookieHeader ? { Cookie: appCookieHeader } : {})
    },
    body: JSON.stringify({
      lms: 'canvas',
      auth_type: 'cookie',
      cookie: cookieHeader,
      base_url: canvasOrigin,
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

function openCanvasSSO({ url, university, uniName, silent = false }) {
  if (!isSafeHttpsBlackboardUrl(url)) {
    emitCanvasSSOComplete({ ok: false, cancelled: false, silent, error: 'Canvas URL must be a public HTTPS address.' });
    return;
  }
  const targetUrl = new URL(url);
  const canvasOrigin = targetUrl.origin;
  const canvasHost = targetUrl.hostname;

  if (canvasSsoWindow && !canvasSsoWindow.isDestroyed()) {
    canvasSsoWindow.close();
    canvasSsoWindow = null;
  }

  let finished = false;
  let checking = false;
  let timeoutId = null;

  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    parent: silent ? undefined : mainWindow,
    show: !silent,
    title: uniName ? `Sign In — ${uniName} Canvas` : 'Canvas SSO Sign In',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      partition: 'persist:canvas',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  canvasSsoWindow = win;

  const finish = (detail) => {
    if (finished) return;
    finished = true;
    if (timeoutId) clearTimeout(timeoutId);
    if (!win.isDestroyed()) win.close();
    if (canvasSsoWindow === win) canvasSsoWindow = null;
    emitCanvasSSOComplete(detail);
  };

  const tryCapture = async () => {
    if (finished || checking || win.isDestroyed()) return;
    let curUrl = '';
    try { curUrl = win.webContents.getURL(); } catch (_) { return; }
    let curHost = '';
    try { curHost = new URL(curUrl).hostname; } catch (_) { return; }
    if (!curHost || IDP_HOST_RE.test(curHost)) return;
    if (curHost !== canvasHost && !curHost.endsWith(`.${canvasHost}`)) return;
    if (/\/(login|signin|auth|logout)\b/i.test(curUrl)) return;

    checking = true;
    try {
      const result = await collectAndSyncCanvasCookies(canvasOrigin, university, silent);
      if (result.ok) finish({ ok: true, user: result.user, silent });
    } catch (_) {
      // Wait for next navigation if still completing SSO
    } finally {
      checking = false;
    }
  };

  win.webContents.setWindowOpenHandler(({ url: popUrl }) => {
    if (isSafeHttpsBlackboardUrl(popUrl)) win.loadURL(popUrl);
    return { action: 'deny' };
  });
  const guardCanvasNav = (event, navUrl) => {
    if (!isSafeHttpsBlackboardUrl(navUrl)) event.preventDefault();
  };
  win.webContents.on('will-navigate', guardCanvasNav);
  win.webContents.on('will-redirect', guardCanvasNav);
  win.webContents.on('did-fail-load', (_event, errorCode, errorDesc, _failedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    finish({ ok: false, silent, needs_login: silent, error: `Failed to load Canvas portal (${errorDesc || errorCode}).` });
  });
  win.webContents.on('did-navigate', () => setTimeout(tryCapture, 600));
  win.webContents.on('did-finish-load', () => setTimeout(tryCapture, 800));
  win.on('closed', () => {
    if (!finished) {
      finished = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (canvasSsoWindow === win) canvasSsoWindow = null;
      emitCanvasSSOComplete(silent ? { ok: false, silent: true, needs_login: true } : { ok: false, cancelled: true });
    }
  });
  if (silent) {
    timeoutId = setTimeout(() => finish({ ok: false, silent: true, needs_login: true }), 12000);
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

ipcMain.on('open-canvas-login', (event, payload) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return;
  openCanvasSSO({ ...(payload || {}), silent: false });
});

ipcMain.on('silent-refresh-canvas', (event, payload) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return;
  openCanvasSSO({ ...(payload || {}), silent: true });
});

ipcMain.handle('clear-canvas-session', async (event) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return { ok: false, error: 'Forbidden' };
  try {
    if (canvasSsoWindow && !canvasSsoWindow.isDestroyed()) {
      canvasSsoWindow.close();
      canvasSsoWindow = null;
    }
    await session.fromPartition('persist:canvas').clearStorageData();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

async function collectAndSyncMoodleCookies(moodleOrigin, university, silent) {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, reason: 'no_main_window' };
  const mdSes = session.fromPartition('persist:moodle');
  const cookies = await mdSes.cookies.get({ url: moodleOrigin });
  if (!cookies || cookies.length === 0) return { ok: false, reason: 'no_cookies' };

  const hasMoodleAuth = cookies.some((c) => MOODLE_SESSION_NAMES.has(c.name) || /moodlesession/i.test(c.name));
  if (!hasMoodleAuth) return { ok: false, reason: 'not_authenticated' };

  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const appCookies = await mainWindow.webContents.session.cookies.get({ url: APP_ORIGIN });
  const appCookieHeader = appCookies.map((c) => `${c.name}=${c.value}`).join('; ');

  const resp = await net.fetch(`${APP_ORIGIN}/api/lms/connect`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': APP_ORIGIN,
      ...(appCookieHeader ? { Cookie: appCookieHeader } : {})
    },
    body: JSON.stringify({
      lms: 'moodle',
      auth_type: 'cookie',
      cookie: cookieHeader,
      base_url: moodleOrigin,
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

function openMoodleSSO({ url, university, uniName, silent = false }) {
  if (!isSafeHttpsBlackboardUrl(url)) {
    emitMoodleSSOComplete({ ok: false, cancelled: false, silent, error: 'Moodle URL must be a public HTTPS address.' });
    return;
  }
  const targetUrl = new URL(url);
  const moodleOrigin = targetUrl.origin;
  const moodleHost = targetUrl.hostname;

  if (moodleSsoWindow && !moodleSsoWindow.isDestroyed()) {
    moodleSsoWindow.close();
    moodleSsoWindow = null;
  }

  let finished = false;
  let checking = false;
  let timeoutId = null;

  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    parent: silent ? undefined : mainWindow,
    show: !silent,
    title: uniName ? `Sign In — ${uniName} Moodle` : 'Moodle SSO Sign In',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      partition: 'persist:moodle',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  moodleSsoWindow = win;

  const finish = (detail) => {
    if (finished) return;
    finished = true;
    if (timeoutId) clearTimeout(timeoutId);
    if (!win.isDestroyed()) win.close();
    if (moodleSsoWindow === win) moodleSsoWindow = null;
    emitMoodleSSOComplete(detail);
  };

  const tryCapture = async () => {
    if (finished || checking || win.isDestroyed()) return;
    let curUrl = '';
    try { curUrl = win.webContents.getURL(); } catch (_) { return; }
    let curHost = '';
    try { curHost = new URL(curUrl).hostname; } catch (_) { return; }
    if (!curHost || IDP_HOST_RE.test(curHost)) return;
    if (curHost !== moodleHost && !curHost.endsWith(`.${moodleHost}`)) return;
    if (/\/(login|signin|auth|logout)\b/i.test(curUrl)) return;

    checking = true;
    try {
      const result = await collectAndSyncMoodleCookies(moodleOrigin, university, silent);
      if (result.ok) finish({ ok: true, user: result.user, silent });
    } catch (_) {
      // Wait for next navigation if still completing SSO
    } finally {
      checking = false;
    }
  };

  win.webContents.setWindowOpenHandler(({ url: popUrl }) => {
    if (isSafeHttpsBlackboardUrl(popUrl)) win.loadURL(popUrl);
    return { action: 'deny' };
  });
  const guardMoodleNav = (event, navUrl) => {
    if (!isSafeHttpsBlackboardUrl(navUrl)) event.preventDefault();
  };
  win.webContents.on('will-navigate', guardMoodleNav);
  win.webContents.on('will-redirect', guardMoodleNav);
  win.webContents.on('did-fail-load', (_event, errorCode, errorDesc, _failedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    finish({ ok: false, silent, needs_login: silent, error: `Failed to load Moodle portal (${errorDesc || errorCode}).` });
  });
  win.webContents.on('did-navigate', () => setTimeout(tryCapture, 600));
  win.webContents.on('did-finish-load', () => setTimeout(tryCapture, 800));
  win.on('closed', () => {
    if (!finished) {
      finished = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (moodleSsoWindow === win) moodleSsoWindow = null;
      emitMoodleSSOComplete(silent ? { ok: false, silent: true, needs_login: true } : { ok: false, cancelled: true });
    }
  });
  if (silent) {
    timeoutId = setTimeout(() => finish({ ok: false, silent: true, needs_login: true }), 12000);
  }
  win.loadURL(targetUrl.toString());
}

ipcMain.on('open-moodle-login', (event, payload) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return;
  openMoodleSSO({ ...(payload || {}), silent: false });
});

ipcMain.on('silent-refresh-moodle', (event, payload) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return;
  openMoodleSSO({ ...(payload || {}), silent: true });
});

ipcMain.handle('clear-moodle-session', async (event) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return { ok: false, error: 'Forbidden' };
  try {
    if (moodleSsoWindow && !moodleSsoWindow.isDestroyed()) {
      moodleSsoWindow.close();
      moodleSsoWindow = null;
    }
    await session.fromPartition('persist:moodle').clearStorageData();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle('clear-bb-session', async (event) => {
  if (!isSameAppOrigin(event.senderFrame?.url || '')) return { ok: false, error: 'Forbidden' };
  try {
    if (ssoWindow && !ssoWindow.isDestroyed()) {
      ssoWindow.close();
      ssoWindow = null;
    }
    await session.fromPartition('persist:blackboard').clearStorageData();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (ev) => {
    ev.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isSameAppOrigin(url)) return { action: 'allow' };
    if (isSafeExternalUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // R17 P1-14: Guard spawned child windows (default session) against navigating to arbitrary external origins
  if (contents.session === session.defaultSession) {
    const guardChildNav = (event, url, _isInPlace, isMainFrame) => {
      if (isMainFrame === false || (event && event.isMainFrame === false)) return;
      if (!isSameAppOrigin(url) && !isAllowedOAuthUrl(url)) {
        event.preventDefault();
        if (isSafeExternalUrl(url)) shell.openExternal(url);
      }
    };
    contents.on('will-navigate', guardChildNav);
    contents.on('will-redirect', guardChildNav);
  }
});

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const bbSes = session.fromPartition('persist:blackboard');
    bbSes.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    bbSes.setPermissionCheckHandler(() => false);

    const canvasSes = session.fromPartition('persist:canvas');
    canvasSes.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    canvasSes.setPermissionCheckHandler(() => false);

    const moodleSes = session.fromPartition('persist:moodle');
    moodleSes.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    moodleSes.setPermissionCheckHandler(() => false);

    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const reqUrl = (details && details.requestingUrl) || (wc && wc.getURL && wc.getURL()) || '';
      const allowed = (permission === 'media' || permission === 'notifications') && isSameAppOrigin(reqUrl);
      callback(allowed);
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
      const originUrl = requestingOrigin || (wc && wc.getURL && wc.getURL()) || '';
      return (permission === 'media' || permission === 'notifications') && isSameAppOrigin(originUrl);
    });

    buildMenu();
    createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
