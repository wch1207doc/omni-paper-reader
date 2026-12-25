/**
 * scripts/pack-mac.mjs — 轻量级 macOS Apple Silicon (.app) 打包脚本
 *
 * 教学说明：
 * 本脚本直接复用本地已安装的 Electron.app 壳子，无需联网重新下载 100MB 镜像：
 * 1. 用 macOS 原生 `ditto` 复制 Electron.app -> release/mac-arm64/ScholarFlow.app（完整保留软链接与框架）；
 * 2. 写入我们的前端 dist/、主进程 dist-electron/ 和自定义图标 build/icon.icns；
 * 3. 用 macOS 原生 `PlistBuddy` 更新 Info.plist 的应用名称、版本号与 Bundle ID；
 * 4. 用 `codesign --sign -` 做本地临时签名，确保 Apple Silicon Mac 双击即可直接运行。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const electronAppSrc = path.join(rootDir, 'node_modules', 'electron', 'dist', 'Electron.app');
const outDir = path.join(rootDir, 'release', 'mac-arm64');
const appDisplayName = '全能文献阅读工具';
const targetApp = path.join(outDir, `${appDisplayName}.app`);
const legacyApps = [
  path.join(outDir, 'ScholarFlow.app'),
  path.join(outDir, '文献翻译助手.app'),
];
const resourcesDir = path.join(targetApp, 'Contents', 'Resources');
const appPayloadDir = path.join(resourcesDir, 'app');
const plistPath = path.join(targetApp, 'Contents', 'Info.plist');
const iconSrc = path.join(rootDir, 'build', 'icon.icns');

if (!fs.existsSync(electronAppSrc)) {
  throw new Error(`找不到 Electron.app：${electronAppSrc}`);
}

console.log('1/5 清理旧的打包目录...');
fs.rmSync(targetApp, { recursive: true, force: true });
for (const oldApp of legacyApps) {
  fs.rmSync(oldApp, { recursive: true, force: true });
}
fs.mkdirSync(outDir, { recursive: true });

console.log('2/5 复制 macOS Electron 应用框架...');
execFileSync('ditto', [electronAppSrc, targetApp], { stdio: 'inherit' });

console.log('3/5 注入前端 dist、Electron 主进程与图标...');
const defaultAsar = path.join(resourcesDir, 'default_app.asar');
if (fs.existsSync(defaultAsar)) {
  fs.rmSync(defaultAsar, { force: true });
}
fs.mkdirSync(appPayloadDir, { recursive: true });
execFileSync('ditto', [path.join(rootDir, 'dist'), path.join(appPayloadDir, 'dist')]);
execFileSync('ditto', [
  path.join(rootDir, 'dist-electron'),
  path.join(appPayloadDir, 'dist-electron'),
]);

const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
fs.writeFileSync(
  path.join(appPayloadDir, 'package.json'),
  JSON.stringify(
    {
      name: rootPkg.name,
      version: rootPkg.version,
      main: rootPkg.main,
    },
    null,
    2
  )
);

if (fs.existsSync(iconSrc)) {
  fs.copyFileSync(iconSrc, path.join(resourcesDir, 'icon.icns'));
  fs.copyFileSync(iconSrc, path.join(resourcesDir, 'electron.icns'));
}

console.log('4/5 写入 Info.plist 元信息...');
const setPlist = (key, value) => {
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plistPath]);
  } catch {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, plistPath]);
  }
};
setPlist('CFBundleName', appDisplayName);
setPlist('CFBundleDisplayName', appDisplayName);
setPlist('CFBundleIdentifier', 'com.scholarflow.app');
setPlist('CFBundleShortVersionString', rootPkg.version);
setPlist('CFBundleVersion', rootPkg.version);
setPlist('CFBundleIconFile', 'icon.icns');

console.log('5/5 执行 Apple Silicon 本地签名 (ad-hoc codesign)...');
execFileSync('codesign', ['--force', '--deep', '--sign', '-', targetApp], { stdio: 'inherit' });

console.log(`\n✅ 打包完成：${targetApp}`);
