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

// Round 13: Verify isSafeHttpsBlackboardUrl blocks CGNAT, IPv6 ULA/link-local, .internal, .home.arpa
const vm = require('node:vm');
const fnMatch = mainJs.match(/function isSafeHttpsBlackboardUrl\([\s\S]*?\n\}/);
assert.ok(fnMatch, 'Could not extract isSafeHttpsBlackboardUrl');
const sb = { URL };
vm.runInNewContext(fnMatch[0], sb);
const blockedUrls = [
  'http://canvas.polyu.edu.hk/',
  'https://localhost/',
  'https://127.0.0.1/',
  'https://10.0.0.1/',
  'https://192.168.1.1/',
  'https://169.254.169.254/',
  'https://172.16.0.1/',
  'https://100.64.0.1/',
  'https://100.127.255.254/',
  'https://[::1]/',
  'https://[fc00::1]/',
  'https://[fd12:3456::1]/',
  'https://[fe80::1]/',
  'https://metadata.internal/',
  'https://router.home.arpa/'
];
for (const u of blockedUrls) {
  assert.strictEqual(sb.isSafeHttpsBlackboardUrl(u), false, `Expected blocked URL: ${u}`);
}
assert.strictEqual(sb.isSafeHttpsBlackboardUrl('https://canvas.polyu.edu.hk/'), true);
assert.strictEqual(sb.isSafeHttpsBlackboardUrl('https://moodle.hku.hk/'), true);
assert.strictEqual(sb.isSafeHttpsBlackboardUrl('https://blackboard.cuhk.edu.hk/'), true);

console.log(`[PASS] gpadock-desktop security gate (${requiredMainControls.length + 4 + blockedUrls.length + 3} assertions)`);
