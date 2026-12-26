/**
 * capacitor.config.ts — 全端原生移动端打包配置（Android vivo Pad 6 Pro 13.3" + iPhone 17 Pro Max）
 *
 * 教学说明：
 * 1. Capacitor 会把 Vite 打包生成的 `dist/` 目录直接封装进原生 Android/iOS 工程，
 *    让 React + Tailwind 前端直接以原生 App 形态运行在你的平板与手机上。
 * 2. iOS 端使用 Swift Package Manager (SPM)，配合本机 Xcode 即可直接真机编译安装，无需 CocoaPods。
 * 3. Android 端配合 MainActivity.java 中的 `setTextZoom(100)` 与高分密度适配，
 *    确保在 vivo Pad 6 Pro 13.3" 3K 屏幕上文字锐利、排版宽敞，不会被系统字号缩放撑变形。
 */
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.omnipaper.reader',
  appName: '全能文献阅读工具',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
    cleartext: true,
  },
  ios: {
    contentInset: 'never',
    allowsLinkPreview: true,
    scrollEnabled: true,
    backgroundColor: '#f3f6fb',
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#f3f6fb',
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: 'DEFAULT',
      backgroundColor: '#f3f6fb',
    },
  },
};

export default config;
