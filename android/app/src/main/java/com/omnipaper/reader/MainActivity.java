package com.omnipaper.reader;

import android.content.Intent;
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
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * MainActivity — 面向 vivo Pad 6 Pro 13.3" 深度优化的原生容器 + 应用内直连下载安装器
 *
 * 教学说明：
 * 1. `setTextZoom(100)` + `setUseWideViewPort(true)` 保证 13.3" 3K 高分屏 1:1 锐利显示；
 * 2. 注入 `window.AndroidUpdater.downloadAndInstall(url)`：发现新版本时，直接在 App 内部
 *    后台下载新版 `.apk` 到缓存目录、实时回传百分比进度给前端进度条，下载完立刻通过 FileProvider
 *    唤起安卓系统安装界面，完全无需跳浏览器或 GitHub！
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

        // 锁定 13.3" 3K 高分屏 WebView 锐利渲染参数，并注入应用内热更新安装桥接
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
