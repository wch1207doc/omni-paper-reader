/**
 * scripts/build-android-apk.mjs — 一键同步前端并编译 vivo Pad 6 Pro 安卓安装包 (.apk)
 *
 * 教学说明：
 * 自动探测 Homebrew 安装的 OpenJDK 21 与 Android SDK，同步最新 dist/ 资源到 android/ 工程，
 * 调用 Gradle 编译调试签名可直接安装的 APK，并复制到 `release/android/全能文献阅读工具-vivoPad.apk`。
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const androidDir = path.join(root, 'android');
const outDir = path.join(root, 'release', 'android');

const candidateJavaHomes = [
  process.env.JAVA_HOME,
  path.join(os.homedir(), '.jdks', 'amazon-corretto-21.jdk', 'Contents', 'Home'),
  '/Library/Java/JavaVirtualMachines/amazon-corretto-21.jdk/Contents/Home',
  '/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
  '/usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
].filter(Boolean);

const javaHome = candidateJavaHomes.find((p) => fs.existsSync(path.join(p, 'bin', 'java')));
if (!javaHome) {
  console.error('❌ 未找到 JDK 21，请先运行: brew install openjdk@21');
  process.exit(1);
}

const candidateSdkHomes = [
  process.env.ANDROID_HOME,
  process.env.ANDROID_SDK_ROOT,
  path.join(os.homedir(), 'Library', 'Android', 'sdk'),
  '/opt/homebrew/share/android-commandlinetools',
].filter(Boolean);

const sdkHome = candidateSdkHomes.find((p) => fs.existsSync(p));
if (!sdkHome) {
  console.error('❌ 未找到 Android SDK 目录，请先安装 Android SDK。');
  process.exit(1);
}

const env = {
  ...process.env,
  JAVA_HOME: javaHome,
  ANDROID_HOME: sdkHome,
  ANDROID_SDK_ROOT: sdkHome,
  PATH: `${path.join(javaHome, 'bin')}:${path.join(sdkHome, 'platform-tools')}:${process.env.PATH}`,
};

// 写入 android/local.properties 确保 Gradle 稳定定位 SDK
fs.writeFileSync(path.join(androidDir, 'local.properties'), `sdk.dir=${sdkHome}\n`, 'utf8');

console.log('1/3 构建最新前端资源并同步到 Android 原生工程...');
execSync('npx vite build && npx cap sync android', { cwd: root, stdio: 'inherit', env });

console.log('2/3 调用 Gradle 编译 vivo Pad 6 Pro 安卓安装包 (APK)...');
execSync('./gradlew assembleDebug', { cwd: androidDir, stdio: 'inherit', env });

const builtApk = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
if (!fs.existsSync(builtApk)) {
  console.error('❌ 未找到编译输出的 APK:', builtApk);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
const targetApk = path.join(outDir, '全能文献阅读工具-vivoPad.apk');
fs.copyFileSync(builtApk, targetApk);
const sizeMb = (fs.statSync(targetApk).size / (1024 * 1024)).toFixed(2);
console.log(`\n✅ 安卓 APK 编译完成（${sizeMb} MB）：\n   ${targetApk}\n`);
