'use strict';

const path = require('path');
const { execFileSync } = require('child_process');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  if (process.env.CSC_LINK && process.env.CSC_LINK.trim() !== '') {
    console.log('[afterPack] CSC_LINK detected — leaving Developer ID signing to electron-builder.');
    return;
  }

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  console.log(`[afterPack] Ad-hoc signing macOS bundle: ${appPath}`);

  try {
    execFileSync('xattr', ['-cr', appPath], { stdio: 'inherit' });
  } catch (err) {
    console.warn(`[afterPack] xattr -cr warning (ignored): ${err.message}`);
  }

  const fs = require('fs');
  const entPath = path.join(__dirname, '..', 'build', 'entitlements.mac.plist');
  const signArgs = ['--force', '--deep', '--options', 'runtime'];
  if (fs.existsSync(entPath)) {
    signArgs.push('--entitlements', entPath);
  }
  signArgs.push('--sign', '-', appPath);
  execFileSync('codesign', signArgs, {
    stdio: 'inherit',
  });

  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
    stdio: 'inherit',
  });

  console.log('[afterPack] Ad-hoc signature verified OK.');
};
