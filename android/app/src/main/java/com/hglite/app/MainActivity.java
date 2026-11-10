package com.hglite.app;

import android.annotation.SuppressLint;
import android.app.DownloadManager;
import android.content.ContentValues;
import java.io.FileInputStream;
import java.io.OutputStream;
import android.content.Context;
import android.content.res.Configuration;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import android.app.Activity;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

public class MainActivity extends Activity {

    private WebView web;
    private FrameLayout root;
    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private long lastBackAt = 0L;
    private SegmentCache segCache;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window w = getWindow();
        /* 不再使用 FLAG_LAYOUT_NO_LIMITS：
           那会让 WebView 顶到状态栏下面，且 WebView 里 env(safe-area-inset-top) 为 0，
           结果顶部按钮被系统状态栏盖住点不到。改为让系统正常分配内容区。 */
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            w.getAttributes().layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_NEVER;
        }

        /* 默认锁竖屏；只有全屏播放时才通过 Bridge 切横屏 */
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        root = new FrameLayout(this);
        setContentView(root);

        segCache = new SegmentCache(getCacheDir());
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        // 关键：file:// 页面内发起的 XHR/fetch 必须放开跨域，否则接口全被拦
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setDatabaseEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(
            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/131.0.0.0 Mobile Safari/537.36");

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

        web.setBackgroundColor(0xFF0D0D10);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);

        // 让 H5 原生的 a[download] 有能力真正落盘
        WebView.setWebContentsDebuggingEnabled(true);
        web.addJavascriptInterface(new Bridge(), "HG");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return handleUrl(req.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                return handleUrl(Uri.parse(url));
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                String url = req.getUrl() == null ? null : req.getUrl().toString();
                if (!SegmentCache.isCacheable(url)) return null;
                try {
                    SegmentCache.Hit hit = segCache.obtain(url);
                    if (hit == null) return null;
                    java.util.Map<String, String> hdrs = new java.util.HashMap<>();
                    hdrs.put("Access-Control-Allow-Origin", "*");
                    hdrs.put("Cache-Control", "max-age=86400");
                    return new WebResourceResponse(hit.mime, null,
                            new ByteArrayInputStream(hit.data));
                } catch (Exception e) {
                    return null;
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback cb) {
                if (fullscreenView != null) { cb.onCustomViewHidden(); return; }
                fullscreenView = view;
                fullscreenCallback = cb;
                root.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT));
                web.setVisibility(View.GONE);
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR);
                hideSystemBars();
            }

            @Override
            public void onHideCustomView() {
                if (fullscreenView == null) return;
                root.removeView(fullscreenView);
                fullscreenView = null;
                web.setVisibility(View.VISIBLE);
                if (fullscreenCallback != null) {
                    fullscreenCallback.onCustomViewHidden();
                    fullscreenCallback = null;
                }
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                showSystemBars();
            }
        });

        // 兜底：H5 里如果直接用 <a download> 走系统下载器
        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String ua, String cd, String mime, long len) {
                try {
                    DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
                    r.setNotificationVisibility(
                        DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    r.setDestinationInExternalPublicDir(
                        Environment.DIRECTORY_DOWNLOADS,
                        "hglite_" + System.currentTimeMillis());
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    if (dm != null) dm.enqueue(r);
                    Toast.makeText(MainActivity.this, "已加入下载", Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "下载失败：" + e.getMessage(),
                            Toast.LENGTH_SHORT).show();
                }
            }
        });

        web.loadUrl("file:///android_asset/index.html");
    }

    /** http/https 交给 WebView 自己处理，其余（如 intent:// tel:）交给系统 */
    private boolean handleUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null) return false;
        if (scheme.equals("http") || scheme.equals("https") || scheme.equals("file")) {
            return false;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception ignored) { }
        return true;
    }

    /** 供 H5 保存 base64 图片到相册/下载目录 */
    public class Bridge {
        @JavascriptInterface
        public void saveImage(String base64Data, String fileName) {
            try {
                String pure = base64Data;
                int comma = pure.indexOf(',');
                if (comma > 0) pure = pure.substring(comma + 1);
                byte[] bytes = Base64.decode(pure, Base64.DEFAULT);

                File dir = new File(Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_PICTURES), "HGLite");
                if (!dir.exists()) dir.mkdirs();
                File out = new File(dir, fileName);
                FileOutputStream fos = new FileOutputStream(out);
                fos.write(bytes);
                fos.close();

                runOnUiThread(() -> Toast.makeText(MainActivity.this,
                        "已保存到 相册/HGLite", Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this,
                        "保存失败：" + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }

        /** 直接把 URL 下到 Download 目录（给封面用，绕开 blob 限制） */
        @JavascriptInterface
        public void downloadUrl(String url, String fileName) {
            new Thread(() -> {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    c.setRequestProperty("User-Agent",
                            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36");
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(30000);
                    c.connect();
                    InputStream in = c.getInputStream();

                    File dir = new File(Environment.getExternalStoragePublicDirectory(
                            Environment.DIRECTORY_PICTURES), "HGLite");
                    if (!dir.exists()) dir.mkdirs();
                    File out = new File(dir, fileName);
                    FileOutputStream fos = new FileOutputStream(out);
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
                    fos.close();
                    in.close();

                    runOnUiThread(() -> Toast.makeText(MainActivity.this,
                            "已保存到 相册/HGLite/" + fileName, Toast.LENGTH_LONG).show());
                } catch (Exception e) {
                    runOnUiThread(() -> Toast.makeText(MainActivity.this,
                            "下载失败：" + e.getMessage(), Toast.LENGTH_LONG).show());
                }
            }).start();
        }

        /** 下载单集 HLS 并封装成 MP4，落到 Movies/HGLite */
        @JavascriptInterface
        public void downloadHls(String m3u8Url, String title, String fileName) {
            File cacheDir = new File(getCacheDir(), "hls");
            if (!cacheDir.exists()) cacheDir.mkdirs();

            String safe = fileName == null ? ("video_" + System.currentTimeMillis()) : fileName;
            safe = safe.replaceAll("[\\\\/:*?\"<>|]", "_");

            final String fName = safe;
            final MainActivity act = MainActivity.this;

            HlsDownloader.download(m3u8Url, title, safe, new HlsDownloader.Progress() {
                private void toastOnUi(final String msg) {
                    runOnUiThread(() -> Toast.makeText(act, msg, Toast.LENGTH_SHORT).show());
                }
                @Override
                public void onProgress(int stage, int done, int total, String message) {
                    if (stage == 1 && total > 0) {
                        int pct = (int) (done * 100L / total);
                        if (done == total || pct % 10 == 0) {
                            toastOnUi(message + "（" + pct + "%）");
                        }
                    } else if (stage >= 2) {
                        toastOnUi(message);
                    }
                }
                @Override
                public void onDone(String path, long bytes) {
                    File src = new File(path);
                    String finalName = src.getName();
                    boolean isVideo = finalName.toLowerCase().endsWith(".mp4");
                    String published = publishToMediaStore(src, finalName, isVideo);
                    runOnUiThread(() -> Toast.makeText(act,
                            published != null
                                ? ("已保存到 相册/" + published + "（" + (bytes / 1024 / 1024) + " MB）")
                                : ("已保存到 App 目录：" + finalName + "（" + (bytes / 1024 / 1024) + " MB）"),
                            Toast.LENGTH_LONG).show());
                }
                @Override
                public void onError(String message) {
                    runOnUiThread(() -> Toast.makeText(act,
                            "下载失败：" + message, Toast.LENGTH_LONG).show());
                }
            }, cacheDir);
        }

        /** 当前缓存占用（MB，保留一位小数） */
        @JavascriptInterface
        public String cacheSizeMb() {
            try {
                long b = segCache.size();
                return String.format(java.util.Locale.US, "%.1f", b / 1024.0 / 1024.0);
            } catch (Exception e) {
                return "0.0";
            }
        }

        /** 清空缓存，返回释放的 MB 数 */
        @JavascriptInterface
        public String clearCache() {
            try {
                long b = segCache.clear();
                return String.format(java.util.Locale.US, "%.1f", b / 1024.0 / 1024.0);
            } catch (Exception e) {
                return "0.0";
            }
        }

        @JavascriptInterface
        public String platform() {
            return "android";
        }

        /** 进入横屏（仅全屏播放时调用）。 */
        @JavascriptInterface
        public void enterLandscape() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    setRequestedOrientation(
                        ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                }
            });
        }

        /** 退出横屏，锁回竖屏（浏览界面不允许横屏，避免布局错乱）。 */
        @JavascriptInterface
        public void exitLandscape() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    setRequestedOrientation(
                        ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                }
            });
        }

        /** 返回当前是否为横屏。 */
        @JavascriptInterface
        public boolean isLandscape() {
            Configuration cfg = getResources().getConfiguration();
            return cfg.orientation == Configuration.ORIENTATION_LANDSCAPE;
        }

        /** 返回状态栏高度（px），供页面计算安全区顶部内边距。 */
        @JavascriptInterface
        public int statusBarHeight() {
            int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
            if (resId > 0) {
                return getResources().getDimensionPixelSize(resId);
            }
            return 24;
        }
    }

    /**
     * 把应用私有目录里的视频发布到系统媒体库（Movies/HGLite），
     * 无需任何存储权限，Android 10+ 与低版本都走 MediaStore。
     * @return 成功返回相对路径描述，失败返回 null
     */
    private String publishToMediaStore(File src, String displayName, boolean isVideo) {
        if (src == null || !src.exists()) return null;
        String relative = (isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES)
                + "/HGLite";
        Uri collection = isVideo
                ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
        ContentValues cv = new ContentValues();
        cv.put(MediaStore.MediaColumns.DISPLAY_NAME, displayName);
        cv.put(MediaStore.MediaColumns.MIME_TYPE, isVideo ? "video/mp4" : "image/jpeg");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, relative);
            cv.put(MediaStore.MediaColumns.IS_PENDING, 1);
        }
        Uri item = null;
        try {
            item = getContentResolver().insert(collection, cv);
            if (item == null) return null;
            try (InputStream in = new FileInputStream(src);
                 OutputStream out = getContentResolver().openOutputStream(item)) {
                if (out == null) return null;
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                out.flush();
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                getContentResolver().update(item, done, null, null);
            }
            // 发布成功后删掉私有副本
            try { src.delete(); } catch (Exception ignored) { }
            return relative.substring(relative.indexOf('/') + 1);
        } catch (Exception e) {
            if (item != null) {
                try { getContentResolver().delete(item, null, null); } catch (Exception ignored) { }
            }
            return null;
        }
    }

    private void hideSystemBars() {
        View d = getWindow().getDecorView();
        d.setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE
          | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
          | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
          | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
          | View.SYSTEM_UI_FLAG_FULLSCREEN
          | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }

    private void showSystemBars() {
        View d = getWindow().getDecorView();
        /* 只清掉沉浸标记，让状态栏/导航栏正常占位，
           页面顶部控件不会被系统 UI 压住 */
        d.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onBackPressed() {
        if (fullscreenView != null) {
            if (fullscreenCallback != null) {
                fullscreenCallback.onCustomViewHidden();
            }
            return;
        }
        // 先让 H5 处理返回（关闭弹层/播放器/回退页面）
        web.evaluateJavascript(
            "(function(){"
          + "var s=document.getElementById('sheet');"
          + "var p=document.getElementById('player');"
          + "if(s&&s.classList.contains('on')){window.dispatchEvent(new Event('popstate'));return 'handled';}"
          + "if(p&&p.classList.contains('on')){window.dispatchEvent(new Event('popstate'));return 'handled';}"
          + "history.back();return 'back';"
          + "})()",
            value -> {
                if (value != null && value.contains("back")) {
                    long now = System.currentTimeMillis();
                    if (now - lastBackAt < 2000) {
                        finish();
                    } else {
                        lastBackAt = now;
                        Toast.makeText(this, "再按一次退出", Toast.LENGTH_SHORT).show();
                    }
                }
            });
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            root.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
