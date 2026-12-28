'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const preloadJs = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
const afterPackJs = fs.readFileSync(path.join(root, 'scripts', 'afterPack.js'), 'utf8');
const entitlementsPlist = fs.readFileSync(path.join(root, 'build', 'entitlements.mac.plist'), 'utf8');
const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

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

// Round 20 (P2-16): Explicit R17 static security assertions (Turnstile sub-frame guard, Electron UA strip, Origin header on all 3 LMS syncs)
const guardMainMatch = mainJs.match(/const guardMainNav\s*=\s*\([^)]*\)\s*=>\s*\{[\s\S]*?\n\s*\};/);
assert.ok(
  guardMainMatch &&
    guardMainMatch[0].includes('isMainFrame === false') &&
    guardMainMatch[0].includes('event.isMainFrame === false'),
  'guardMainNav must allow sub-frame navigations (isMainFrame === false) so Cloudflare Turnstile is never blocked'
);
const guardChildMatch = mainJs.match(/const guardChildNav\s*=\s*\([^)]*\)\s*=>\s*\{[\s\S]*?\n\s*\};/);
assert.ok(
  guardChildMatch &&
    guardChildMatch[0].includes('isMainFrame === false') &&
    guardChildMatch[0].includes('event.isMainFrame === false'),
  'guardChildNav must allow sub-frame navigations (isMainFrame === false) so Cloudflare Turnstile is never blocked'
);

const uaStripMatch = mainJs.match(/\.getUserAgent\(\)\.replace\(\/([^/]+(?:\\\/[^/]+)*)\/([a-z]*),\s*['"]['"]\)/);
assert.ok(
  uaStripMatch && mainJs.includes('setUserAgent('),
  'main.js must strip Electron/... token from User-Agent via setUserAgent()'
);
const uaStripRe = new RegExp(uaStripMatch[1], uaStripMatch[2]);
const sampleUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Electron/33.2.0 Safari/537.36';
assert.ok(
  !uaStripRe.test(sampleUa.replace(uaStripRe, '')),
  'User-Agent stripping regex in main.js must remove Electron/... token'
);

const lmsSyncFns = [
  'collectAndSyncBlackboardCookies',
  'collectAndSyncCanvasCookies',
  'collectAndSyncMoodleCookies'
];
for (const fnName of lmsSyncFns) {
  const fnMatchSync = mainJs.match(new RegExp(`async function ${fnName}\\([\\s\\S]*?\\n\\}`));
  assert.ok(
    fnMatchSync &&
      fnMatchSync[0].includes('net.fetch(') &&
      /['"]Origin['"]\s*:\s*APP_ORIGIN/.test(fnMatchSync[0]),
    `${fnName} must include 'Origin': APP_ORIGIN header on net.fetch cookie sync`
  );
}
const allNetFetchCalls = mainJs.match(/\bnet\.fetch\s*\(/g) || [];
assert.strictEqual(
  allNetFetchCalls.length,
  lmsSyncFns.length,
  `Expected exactly ${lmsSyncFns.length} net.fetch calls (Blackboard, Canvas, Moodle), found ${allNetFetchCalls.length}`
);

// Round 20 (P1-1): macOS Hardened Runtime Camera Entitlement Preparation (StudyFocus on-device WASM camera; no microphone/audio-input)
assert.ok(
  /<key>com\.apple\.security\.device\.camera<\/key>\s*<true\s*\/>/.test(entitlementsPlist),
  'build/entitlements.mac.plist must grant com.apple.security.device.camera (<true/>) for Hardened Runtime StudyFocus WASM camera'
);
assert.ok(
  !/com\.apple\.security\.device\.(audio-input|microphone)/i.test(entitlementsPlist) &&
    !/microphone/i.test(entitlementsPlist),
  'build/entitlements.mac.plist must NOT request microphone / audio-input entitlement'
);
const macExtendInfo = pkgJson?.build?.mac?.extendInfo;
assert.ok(
  macExtendInfo &&
    typeof macExtendInfo.NSCameraUsageDescription === 'string' &&
    macExtendInfo.NSCameraUsageDescription.trim().length > 0 &&
    /on-device/i.test(macExtendInfo.NSCameraUsageDescription),
  'package.json build.mac.extendInfo.NSCameraUsageDescription must be set with on-device privacy disclosure'
);
assert.ok(
  !Object.keys(macExtendInfo).some((k) => /microphone|audio[-_]?input/i.test(k)),
  'package.json build.mac.extendInfo must NOT request NSMicrophoneUsageDescription or audio-input'
);
assert.strictEqual(
  pkgJson?.build?.mac?.hardenedRuntime,
  true,
  'package.json build.mac.hardenedRuntime must remain true'
);
assert.strictEqual(
  pkgJson?.build?.mac?.entitlements,
  'build/entitlements.mac.plist',
  'package.json build.mac.entitlements must point to build/entitlements.mac.plist'
);

const r17Assertions = 2 + 2 + lmsSyncFns.length + 1;
const r20CameraAssertions = 6;
console.log(`[PASS] gpadock-desktop security gate (${requiredMainControls.length + 4 + blockedUrls.length + 3 + r17Assertions + r20CameraAssertions} assertions)`);
