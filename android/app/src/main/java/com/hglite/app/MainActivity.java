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
    /* 当前播放上下文：供分片缓存归档到正确的任务目录 */
    private volatile String curTaskKey = null;
    private volatile String curVideoIdStr = "";
    private volatile long curVideoId = 0L;
    private volatile int curEp = 0;
    private volatile String curVideoTitle = "";
    /* 分片 URL -> 序号，由 m3u8 解析时填充 */
    private final java.util.Map<String, Integer> segIndexMap =
            new java.util.concurrent.ConcurrentHashMap<>();
    /* 当前播放用的 AES 密钥与 IV。
     * 上游 key 按集变化，且 hls.js 会并发请求多个分片，
     * 所以不能只用一个全局值 —— 按 taskKey 分别缓存，避免互相覆盖。 */
    private volatile byte[] curAesKey = null;
    private volatile byte[] curAesIv = null;
    /* taskKey -> key / iv，供并发分片请求取用 */
    private final java.util.Map<String, byte[]> aesKeyMap =
            new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.Map<String, byte[]> aesIvMap =
            new java.util.concurrent.ConcurrentHashMap<>();
    /* 上游 m3u8 与 crypt.key 的 URL 里带同一段 32 位 hash（/videos5/{hash}/...），
       用它做索引可以精确匹配到分片所属的 key/iv，不依赖全局状态。
       hash -> key / iv */
    private final java.util.Map<String, byte[]> hashKeyMap =
            new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.Map<String, byte[]> hashIvMap =
            new java.util.concurrent.ConcurrentHashMap<>();

    /** 从 URL 里抽 /videos5/{32位hash}/ 段，抽不到返回 null */
    private static String mediaHash(String url) {
        if (url == null) return null;
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("/videos5/([0-9a-f]{32})/").matcher(url);
        return m.find() ? m.group(1) : null;
    }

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
                if (url == null) return null;
                String u = url.toLowerCase();
                boolean isSeg = u.contains(".ts");
                boolean isKey = u.contains("crypt.key") || u.contains("enc.key");
                boolean isM3u8 = u.contains(".m3u8");
                if (!isSeg && !isKey && !isM3u8) return null;

                /* 抓取本请求所属 taskKey 的快照，避免并发请求读到别的集/别的源的状态 */
                final String taskKey = curTaskKey;
                final long vidSnap = curVideoId;
                final int epSnap = curEp;

                try {
                    byte[] data = null;
                    String mime;

                    if (isM3u8) {
                        /* m3u8 带时效，不缓存；但要记下分片总数用于进度展示 */
                        data = segCache.fetchM3u8(url);
                        mime = "application/vnd.apple.mpegurl";
                        if (data != null) {
                            String text = new String(data, "UTF-8");
                            /* 抓 IV（同一条 m3u8 内 IV 固定） */
                            java.util.regex.Matcher im = java.util.regex.Pattern
                                    .compile("IV=0x([0-9a-fA-F]{32})").matcher(text);
                            if (im.find()) {
                                byte[] iv = hexToBytes(im.group(1));
                                curAesIv = iv;
                                if (taskKey != null) aesIvMap.put(taskKey, iv);
                                /* 按 m3u8 的 hash 索引，供该集的 key 请求匹配 */
                                String h = mediaHash(url);
                                if (h != null) hashIvMap.put(h, iv);
                            }
                            if (taskKey != null) {
                                int n = countSegments(text, url);
                                if (n > 0) segCache.beginTask(taskKey, curVideoTitle,
                                        vidSnap, epSnap, n, url);
                            }
                        }
                    } else if (isKey) {
                        mime = "application/octet-stream";
                        data = taskKey != null
                                ? segCache.cacheKey(url, taskKey)
                                : SegmentCache.httpGet(url);
                        /* 记住密钥，供后续解密/合并使用 */
                        if (data != null && data.length == 16) {
                            curAesKey = data;
                            if (taskKey != null) aesKeyMap.put(taskKey, data);
                            /* 按 hash 索引：key URL 与 m3u8/分片同 hash */
                            String h = mediaHash(url);
                            if (h != null) hashKeyMap.put(h, data);
                        }
                    } else {
                        mime = "video/mp2t";
                        if (taskKey != null) {
                            int idx = segmentIndexOf(url);
                            /* 解密参数优先级：
                               1) 分片 URL 的 hash 精确匹配（最可靠，并发安全）
                               2) 该 taskKey 缓存的值
                               3) 全局兜底 */
                            String h = mediaHash(url);
                            byte[] k = null, v2 = null;
                            if (h != null) {
                                k = hashKeyMap.get(h);
                                v2 = hashIvMap.get(h);
                            }
                            if (k == null) k = aesKeyMap.get(taskKey);
                            if (v2 == null) v2 = aesIvMap.get(taskKey);
                            if (k == null) k = curAesKey;
                            if (v2 == null) v2 = curAesIv;
                            data = segCache.cacheSegment(url, taskKey, idx, k, v2);
                        } else {
                            data = SegmentCache.httpGet(url);
                        }
                    }

                    if (data == null) return null;
                    java.util.Map<String, String> hdrs = new java.util.HashMap<>();
                    hdrs.put("Access-Control-Allow-Origin", "*");
                    return new WebResourceResponse(mime, null,
                            new ByteArrayInputStream(data));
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
        /** 供 H5 读取真实版本号，避免设置页回落到硬编码的 1.0.0 */
        @JavascriptInterface
        public String appVersion() {
            try {
                android.content.pm.PackageInfo pi = getPackageManager()
                        .getPackageInfo(getPackageName(), 0);
                long code;
                if (android.os.Build.VERSION.SDK_INT >= 28) {
                    code = pi.getLongVersionCode();
                } else {
                    //noinspection deprecation
                    code = pi.versionCode;
                }
                return pi.versionName + " (" + code + ")";
            } catch (Exception e) {
                return "";
            }
        }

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

        /** 播放开始时登记当前上下文，后续分片才会归档到这一集的目录里。
         *  id 用 String 接收，兼容 91 的复合 id（如 "duanju/10813"）。 */
        @JavascriptInterface
        public void setPlayContext(String videoId, int ep, String title) {
            curVideoIdStr = videoId == null ? "" : videoId;
            curVideoId = safeParseLong(videoId);
            curEp = ep;
            curVideoTitle = title == null ? "" : title;
            curTaskKey = SegmentCache.taskKeyFor(curVideoIdStr, ep);
            segIndexMap.clear();
            curAesKey = null;
            curAesIv = null;
            aesKeyMap.clear();
            aesIvMap.clear();
            hashKeyMap.clear();
            hashIvMap.clear();
        }

        /** 兼容旧调用（纯数字 id） */
        @JavascriptInterface
        public void setPlayContext(long videoId, int ep, String title) {
            setPlayContext(String.valueOf(videoId), ep, title);
        }

        private long safeParseLong(String s) {
            if (s == null) return 0L;
            /* 复合 id 取最后一段数字 */
            java.util.regex.Matcher m = java.util.regex.Pattern
                    .compile("(\\d+)\\s*$").matcher(s);
            if (m.find()) {
                try { return Long.parseLong(m.group(1)); } catch (Exception ignored) { }
            }
            return 0L;
        }

        /** 播放结束/退出时清理上下文。 */
        @JavascriptInterface
        public void clearPlayContext() {
            curTaskKey = null;
            segIndexMap.clear();
            curAesKey = null;
            curAesIv = null;
            aesKeyMap.clear();
            aesIvMap.clear();
            hashKeyMap.clear();
            hashIvMap.clear();
        }

        /** 查询某集缓存进度，返回 "cached|total|bytes"。 */
        @JavascriptInterface
        public String cacheProgress(long videoId, int ep) {
            try {
                String key = SegmentCache.taskKeyFor(videoId, ep);
                int c = segCache.cachedCount(key);
                int t = segCache.totalCount(key);
                long b = 0;
                File d = segCache.dirOf(key);
                File[] fs = d.listFiles();
                if (fs != null) for (File f : fs) b += f.length();
                return c + "|" + t + "|" + b;
            } catch (Exception e) {
                return "0|0|0";
            }
        }

        /** 列出所有已缓存的集，每行 "taskKey|title|ep|cached|total|bytes|ts"。 */
        @JavascriptInterface
        public String listCachedEps() {
            try { return segCache.listTasks(); } catch (Exception e) { return ""; }
        }

        /** 把某集缓存补齐并合并成 MP4 存到相册。 */
        @JavascriptInterface
        public void saveFromCache(String taskKey, String m3u8Url, String title, int ep) {
            final MainActivity act = MainActivity.this;
            File segDir = segCache.dirOf(taskKey);
            File cacheDir = new File(getCacheDir(), "hls");
            if (!cacheDir.exists()) cacheDir.mkdirs();
            String safe = (title == null ? "video" : title)
                    .replaceAll("[\\\\/:*?\"<>|]", "_") + "_第" + ep + "集";

            HlsDownloader.finishFromCache(taskKey, segDir, m3u8Url, title, safe,
                new HlsDownloader.Progress() {
                    private void t(final String m) {
                        runOnUiThread(() -> Toast.makeText(act, m, Toast.LENGTH_SHORT).show());
                    }
                    @Override
                    public void onProgress(int stage, int done, int total, String message) {
                        if (stage == 1 && total > 0) {
                            int pct = (int) (done * 100L / total);
                            if (done == total || pct % 20 == 0) t(message + "（" + pct + "%）");
                        } else if (stage >= 2) {
                            t(message);
                        }
                    }
                    @Override
                    public void onDone(String path, long bytes) {
                        File src = new File(path);
                        String name = src.getName();
                        boolean isVideo = name.toLowerCase().endsWith(".mp4");
                        String published = publishToMediaStore(src, name, isVideo);
                        runOnUiThread(() -> Toast.makeText(act,
                                published != null
                                    ? ("已保存到 相册/" + published + "（" + (bytes / 1024 / 1024) + " MB）")
                                    : ("已保存到 App 目录：" + name),
                                Toast.LENGTH_LONG).show());
                    }
                    @Override
                    public void onError(String message) {
                        runOnUiThread(() -> Toast.makeText(act,
                                "保存失败：" + message, Toast.LENGTH_LONG).show());
                    }
                }, cacheDir);
        }

        /** 删除某一集的缓存。 */
        @JavascriptInterface
        public String clearCacheTask(String taskKey) {
            try {
                long b = segCache.clearTask(taskKey);
                return String.format(java.util.Locale.US, "%.1f", b / 1024.0 / 1024.0);
            } catch (Exception e) {
                return "0.0";
            }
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

    /** 从 m3u8 文本统计分片数，并把分片 URL 与序号登记到 segIndexMap。 */
    private int countSegments(String playlist, String baseUrl) {
        int n = 0;
        for (String line : playlist.split("\n")) {
            String t = line.trim();
            if (t.isEmpty() || t.startsWith("#")) continue;
            String abs = resolveUrl(baseUrl, t);
            segIndexMap.put(abs, n);
            n++;
        }
        return n;
    }

    /** 十六进制字符串转字节数组。 */
    private static byte[] hexToBytes(String hex) {
        int n = hex.length() / 2;
        byte[] out = new byte[n];
        for (int i = 0; i < n; i++) {
            out[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return out;
    }

    /** 相对路径补全为绝对 URL。 */
    private static String resolveUrl(String base, String rel) {
        try {
            if (rel.startsWith("http://") || rel.startsWith("https://")) return rel;
            java.net.URL b = new java.net.URL(base);
            if (rel.startsWith("/")) {
                return b.getProtocol() + "://" + b.getAuthority() + rel;
            }
            return base.substring(0, base.lastIndexOf('/') + 1) + rel;
        } catch (Exception e) {
            return rel;
        }
    }

    /** 取分片在该集中的序号（0 起）。找不到时按 URL 里的数字兜底。 */
    private int segmentIndexOf(String url) {
        /* 首选：m3u8 解析时建立的 URL -> 序号表（最可靠） */
        Integer v = segIndexMap.get(url);
        if (v != null) return v;
        /* 次选：忽略 query（auth_key 会变）后按路径匹配 */
        String path = url.split("\\?")[0];
        for (java.util.Map.Entry<String, Integer> e : segIndexMap.entrySet()) {
            if (e.getKey().split("\\?")[0].equals(path)) return e.getValue();
        }
        /* 兜底：上游命名是 {32位hash}{序号}.ts（如 a2106...ec80.ts、...ec81.ts），
           序号紧贴 hash 尾部，没有分隔符。
           必须先把 32 位 hash 摘掉，剩下的才是序号 ——
           否则 (\d+)\.ts 会把 hash 尾部的数字（如 "80"）误当序号，
           多个分片算出同一 index 互相覆盖，表现为反复加载同一片。 */
        String name = path.substring(path.lastIndexOf('/') + 1);
        if (name.endsWith(".ts")) {
            String stem = name.substring(0, name.length() - 3);
            /* 去掉 32 位 hex hash 前缀 */
            String idx = stem.replaceFirst("^[0-9a-fA-F]{32}", "");
            if (!idx.isEmpty() && idx.matches("\\d+")) {
                try { return Integer.parseInt(idx); } catch (Exception ignored) { }
            }
            /* 再兜底：取末尾连续数字 */
            java.util.regex.Matcher m =
                    java.util.regex.Pattern.compile("(\\d+)$").matcher(stem);
            if (m.find()) {
                try { return Integer.parseInt(m.group(1)); } catch (Exception ignored) { }
            }
        }
        /* 最后兜底：用 URL hash 保证不同分片不撞车 */
        return Math.abs(url.hashCode() % 1000000);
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
