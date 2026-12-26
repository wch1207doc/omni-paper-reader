/**
 * scripts/pack-admin-mac.mjs — 打包 Mac 站长专属「全能文献服务器控制台.app」
 *
 * 复用本地已安装的 Electron.app 壳子，2 秒生成独立管理应用，不与普通客户端混淆。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const electronAppSrc = path.join(rootDir, 'node_modules', 'electron', 'dist', 'Electron.app');
const outDir = path.join(rootDir, 'release', 'mac-admin');
const appDisplayName = '全能文献服务器控制台';
const targetApp = path.join(outDir, `${appDisplayName}.app`);
const resourcesDir = path.join(targetApp, 'Contents', 'Resources');
const appPayloadDir = path.join(resourcesDir, 'app');
const plistPath = path.join(targetApp, 'Contents', 'Info.plist');
const iconSrc = path.join(rootDir, 'build', 'admin-icon.icns');

fs.rmSync(targetApp, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
execFileSync('ditto', [electronAppSrc, targetApp], { stdio: 'inherit' });

const defaultAsar = path.join(resourcesDir, 'default_app.asar');
if (fs.existsSync(defaultAsar)) fs.rmSync(defaultAsar, { force: true });

fs.mkdirSync(appPayloadDir, { recursive: true });
fs.cpSync(path.join(rootDir, 'admin-console'), appPayloadDir, { recursive: true });
fs.writeFileSync(
  path.join(appPayloadDir, 'package.json'),
  JSON.stringify({ name: 'omni-paper-admin-console', version: '0.1.0', main: 'main.cjs' }, null, 2)
);

if (fs.existsSync(iconSrc)) {
  fs.copyFileSync(iconSrc, path.join(resourcesDir, 'icon.icns'));
  fs.copyFileSync(iconSrc, path.join(resourcesDir, 'electron.icns'));
}

const setPlist = (key, value) => {
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plistPath]);
  } catch {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, plistPath]);
  }
};
setPlist('CFBundleName', appDisplayName);
setPlist('CFBundleDisplayName', appDisplayName);
setPlist('CFBundleIdentifier', 'com.omnipaper.admin');
setPlist('CFBundleShortVersionString', '0.1');
setPlist('CFBundleVersion', '0.1');
setPlist('CFBundleIconFile', 'icon.icns');

execFileSync('codesign', ['--force', '--deep', '--sign', '-', targetApp], { stdio: 'inherit' });
console.log(`\n✅ Mac 服务器控制台打包完成：${targetApp}`);
