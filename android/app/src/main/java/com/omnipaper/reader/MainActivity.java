package com.omnipaper.reader;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONObject;

/**
 * MainActivity — 面向 vivo Pad 6 Pro 13.3" 深度优化的原生容器 + 应用内免安装热更新引擎
 *
 * 教学说明：
 * 1. `setTextZoom(100)` + `setUseWideViewPort(true)` 保证 13.3" 3K 高分屏 1:1 锐利显示；
 * 2. 注入 `window.AndroidUpdater.applyHotUpdate(bundleUrl, targetVersion)`：
 *    直接下载约 210 KB 的前端热更新包并解压到 App 私有目录 `hot-dist/`，调用 Capacitor 的
 *    `bridge.setServerBasePath(...)` 1 秒内原地无缝刷新升级——完全不调用系统 APK 安装器，
 *    彻底告别 vivo OriginOS「未备案应用校验 / 输入账号密码」弹窗！
 * 3. 同时保留 `downloadAndInstall(apkUrl)` 供未来需要升级原生壳时使用。
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // 动态应用系统状态栏 / 底部手势条 / 软键盘安全区
        View rootView = findViewById(android.R.id.content);
        if (rootView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars()
                        | WindowInsetsCompat.Type.displayCutout()
                        | WindowInsetsCompat.Type.ime()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
        }

        // 锁定 13.3" 3K 高分屏 WebView 锐利渲染参数，并注入应用内热更新与安装桥接
        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            WebSettings settings = webView.getSettings();
            settings.setTextZoom(100);
            settings.setUseWideViewPort(true);
            settings.setLoadWithOverviewMode(true);
            settings.setSupportZoom(false);
            settings.setBuiltInZoomControls(false);
            settings.setDisplayZoomControls(false);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            webView.addJavascriptInterface(new AndroidUpdaterBridge(webView), "AndroidUpdater");

            // 启动时检查是否有比当前 APK 更新的本地热更新前端包，有则无缝切换加载
            applySavedHotDistIfNewer();
        }
    }

    private String getInstalledApkVersionName() {
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "0.0";
        } catch (Exception e) {
            return "0.0";
        }
    }

    private static int compareVersions(String a, String b) {
        String[] pa = (a == null ? "0" : a).replaceFirst("^[vV]", "").split("\\.");
        String[] pb = (b == null ? "0" : b).replaceFirst("^[vV]", "").split("\\.");
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int va = i < pa.length ? parseIntSafe(pa[i]) : 0;
            int vb = i < pb.length ? parseIntSafe(pb[i]) : 0;
            if (va > vb) return 1;
            if (va < vb) return -1;
        }
        return 0;
    }

    private static int parseIntSafe(String s) {
        try {
            return Integer.parseInt(s.replaceAll("[^0-9]", ""));
        } catch (Exception e) {
            return 0;
        }
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private void applySavedHotDistIfNewer() {
        try {
            File hotDir = new File(getFilesDir(), "hot-dist");
            File metaFile = new File(hotDir, "meta.json");
            File indexFile = new File(hotDir, "index.html");
            if (!metaFile.exists() || !indexFile.exists()) return;

            byte[] raw = new byte[(int) metaFile.length()];
            try (FileInputStream fis = new FileInputStream(metaFile)) {
                int read = fis.read(raw);
                if (read <= 0) return;
            }
            JSONObject meta = new JSONObject(new String(raw, StandardCharsets.UTF_8));
            String hotVer = meta.optString("version", "");
            String apkVer = getInstalledApkVersionName();
            if (!hotVer.isEmpty() && compareVersions(hotVer, apkVer) > 0) {
                this.bridge.setServerBasePath(hotDir.getAbsolutePath());
            } else {
                // 如果用户刚覆盖安装了更新的完整 APK，自动清理旧热更包
                deleteRecursive(hotDir);
            }
        } catch (Exception ignored) {
            // 任意异常均安全回退内置资源
        }
    }

    private class AndroidUpdaterBridge {
        private final WebView webView;

        AndroidUpdaterBridge(WebView webView) {
            this.webView = webView;
        }

        private void emitProgress(int pct, String state, String msg) {
            String safeMsg = (msg == null ? "" : msg).replace("\\", "\\\\").replace("'", "\\'");
            String js = "window.__onNativeUpdateProgress && window.__onNativeUpdateProgress("
                + pct + ", '" + state + "', '" + safeMsg + "');";
            runOnUiThread(() -> webView.evaluateJavascript(js, null));
        }

        @JavascriptInterface
        public String getShellVersion() {
            return getInstalledApkVersionName();
        }

        /**
         * 安卓应用内 ~210KB 极速免安装热更新：
         * 直接下载前端压缩包 -> 安全解压到 App 私有目录 -> bridge.setServerBasePath 原地热重载！
         */
        @JavascriptInterface
        public void applyHotUpdate(String bundleUrl, String targetVersion) {
            new Thread(() -> {
                HttpURLConnection conn = null;
                File stagingDir = new File(getFilesDir(), "hot-dist-staging-" + System.currentTimeMillis());
                File zipFile = new File(getCacheDir(), "web-bundle-" + System.currentTimeMillis() + ".zip");
                try {
                    emitProgress(5, "downloading", "正在拉取轻量热更新包（约 210 KB）...");
                    URL url = new URL(bundleUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setInstanceFollowRedirects(true);
                    conn.connect();

                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        emitProgress(0, "error", "热更新包下载失败 (HTTP " + code + ")");
                        return;
                    }

                    long total = conn.getContentLengthLong();
                    try (InputStream in = conn.getInputStream();
                         FileOutputStream out = new FileOutputStream(zipFile)) {
                        byte[] buf = new byte[16384];
                        long downloaded = 0;
                        int lastPct = 5;
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            downloaded += n;
                            if (total > 0) {
                                int pct = (int) Math.min(82, Math.max(8, (downloaded * 82L) / total));
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    emitProgress(pct, "downloading", "正在下载轻量更新包 " + pct + "%");
                                }
                            }
                        }
                        out.flush();
                    }

                    emitProgress(86, "downloading", "下载完成，正在安全解压校验...");
                    if (!stagingDir.exists()) stagingDir.mkdirs();
                    String canonicalRoot = stagingDir.getCanonicalPath() + File.separator;

                    try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
                        ZipEntry entry;
                        byte[] buf = new byte[16384];
                        while ((entry = zis.getNextEntry()) != null) {
                            String name = entry.getName().replace("\\", "/");
                            while (name.startsWith("/")) name = name.substring(1);
                            if (name.isEmpty() || entry.isDirectory()) {
                                zis.closeEntry();
                                continue;
                            }
                            File outFile = new File(stagingDir, name);
                            if (!outFile.getCanonicalPath().startsWith(canonicalRoot)) {
                                throw new SecurityException("非法热更新文件路径: " + name);
                            }
                            File parent = outFile.getParentFile();
                            if (parent != null && !parent.exists()) parent.mkdirs();
                            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                                int len;
                                while ((len = zis.read(buf)) != -1) {
                                    fos.write(buf, 0, len);
                                }
                            }
                            zis.closeEntry();
                        }
                    }

                    File stagedIndex = new File(stagingDir, "index.html");
                    if (!stagedIndex.exists()) {
                        throw new RuntimeException("热更新包缺少核心入口文件 index.html");
                    }

                    JSONObject meta = new JSONObject();
                    meta.put("version", targetVersion);
                    meta.put("shellVersion", getInstalledApkVersionName());
                    meta.put("updatedAt", System.currentTimeMillis());
                    try (FileOutputStream fos = new FileOutputStream(new File(stagingDir, "meta.json"))) {
                        fos.write(meta.toString().getBytes(StandardCharsets.UTF_8));
                    }

                    emitProgress(95, "downloading", "正在切换至 v" + targetVersion + "...");
                    File hotDir = new File(getFilesDir(), "hot-dist");
                    File backupDir = new File(getFilesDir(), "hot-dist-bak-" + System.currentTimeMillis());
                    if (hotDir.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        hotDir.renameTo(backupDir);
                    }
                    boolean swapped = stagingDir.renameTo(hotDir);
                    if (!swapped) {
                        if (backupDir.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            backupDir.renameTo(hotDir);
                        }
                        throw new RuntimeException("切换热更新目录失败");
                    }
                    deleteRecursive(backupDir);

                    emitProgress(100, "installing", "v" + targetVersion + " 热更新完成，正在刷新界面...");
                    runOnUiThread(() -> {
                        if (MainActivity.this.bridge != null) {
                            MainActivity.this.bridge.setServerBasePath(hotDir.getAbsolutePath());
                        }
                    });
                } catch (Exception e) {
                    deleteRecursive(stagingDir);
                    emitProgress(0, "error", "热更新失败：" + e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                    deleteRecursive(zipFile);
                }
            }).start();
        }

        @JavascriptInterface
        public void downloadAndInstall(String apkUrl) {
            new Thread(() -> {
                HttpURLConnection conn = null;
                try {
                    emitProgress(2, "downloading", "正在连接阿里云高速下载安装包...");
                    URL url = new URL(apkUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(60000);
                    conn.setInstanceFollowRedirects(true);
                    conn.connect();

                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        emitProgress(0, "error", "下载失败 (HTTP " + code + ")");
                        return;
                    }

                    long total = conn.getContentLengthLong();
                    File updateDir = new File(getCacheDir(), "updates");
                    if (!updateDir.exists()) updateDir.mkdirs();
                    File apkFile = new File(updateDir, "omni-paper-update.apk");

                    try (InputStream in = conn.getInputStream();
                         FileOutputStream out = new FileOutputStream(apkFile)) {
                        byte[] buf = new byte[16384];
                        long downloaded = 0;
                        int lastPct = 2;
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            downloaded += n;
                            if (total > 0) {
                                int pct = (int) Math.min(99, (downloaded * 100L) / total);
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    emitProgress(pct, "downloading", "正在下载更新包 " + pct + "%");
                                }
                            }
                        }
                        out.flush();
                    }

                    emitProgress(100, "installing", "下载完成，正在拉起系统安装界面...");
                    Uri contentUri = FileProvider.getUriForFile(
                        MainActivity.this,
                        getPackageName() + ".fileprovider",
                        apkFile
                    );
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    runOnUiThread(() -> startActivity(intent));
                } catch (Exception e) {
                    emitProgress(0, "error", "更新下载失败：" + e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }).start();
        }
    }
}
