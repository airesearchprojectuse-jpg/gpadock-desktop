'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const preloadJs = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
const afterPackJs = fs.readFileSync(path.join(root, 'scripts', 'afterPack.js'), 'utf8');

const requiredMainControls = [
  'contextIsolation: true',
  'nodeIntegration: false',
  'sandbox: true',
  "app.isPackaged ? 'https://gpadock.com'",
  'isSafeHttpsBlackboardUrl',
  'will-redirect',
  'did-fail-load',
  'net.fetch(',
  'clear-bb-session',
  'persist:canvas',
  'clear-canvas-session',
  'open-canvas-login',
  'canvasSes.setPermissionRequestHandler',
  'canvasSes.setPermissionCheckHandler',
  'persist:moodle',
  'clear-moodle-session',
  'open-moodle-login',
  'moodleSes.setPermissionRequestHandler',
  'moodleSes.setPermissionCheckHandler',
  'web-contents-created',
  'will-attach-webview',
  'setPermissionRequestHandler',
  'setPermissionCheckHandler',
  'requestSingleInstanceLock'
];

for (const needle of requiredMainControls) {
  assert.ok(mainJs.includes(needle), `Missing security control in main.js: ${needle}`);
}

assert.ok(preloadJs.includes('clearBlackboardSession'), 'preload.js missing clearBlackboardSession');
assert.ok(preloadJs.includes('openCanvasLogin'), 'preload.js missing openCanvasLogin');
assert.ok(preloadJs.includes('clearCanvasSession'), 'preload.js missing clearCanvasSession');
assert.ok(preloadJs.includes('hasCanvasSSO: true'), 'preload.js missing hasCanvasSSO');
assert.ok(preloadJs.includes('openMoodleLogin'), 'preload.js missing openMoodleLogin');
assert.ok(preloadJs.includes('clearMoodleSession'), 'preload.js missing clearMoodleSession');
assert.ok(preloadJs.includes('hasMoodleSSO: true'), 'preload.js missing hasMoodleSSO');
assert.ok(!/contextBridge\.exposeInMainWorld\([^)]*ipcRenderer\b/.test(preloadJs), 'preload.js must not expose raw ipcRenderer');

assert.ok(afterPackJs.includes("'--options', 'runtime'"), 'afterPack.js must preserve hardened runtime');
assert.ok(afterPackJs.includes("'--entitlements'"), 'afterPack.js must preserve entitlements');

console.log(`[PASS] gpadock-desktop security gate (${requiredMainControls.length + 4} assertions)`);
