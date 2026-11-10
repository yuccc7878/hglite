package com.hglite.app;

import android.util.Base64;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * 分片磁盘缓存：把 .ts 分片和 crypt.key 落到应用私有目录，
 * 同一集再次播放时直接命中本地，不再走网络。
 *
 * 设计取舍：
 *  - 只缓存视频/密钥资源，其余请求一律放行返回 null；
 *  - 用 URL 的 SHA-1 做文件名，天然规避非法字符与过长路径；
 *  - 单文件上限 8MB，总容量上限 512MB，超出按最旧淘汰；
 *  - 命中时给足 Cache-Control，让 WebView 也保留一份内存副本。
 */
public class SegmentCache {

    private static final long MAX_ENTRY = 8L * 1024 * 1024;      /* 单文件 8MB */
    private static final long MAX_TOTAL = 512L * 1024 * 1024;    /* 总 512MB */
    private static final String UA =
            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/131.0.0.0 Mobile Safari/537.36";

    public static class Hit {
        public final byte[] data;
        public final String mime;
        Hit(byte[] d, String m) { data = d; mime = m; }
    }

    private final File dir;

    public SegmentCache(File baseDir) {
        this.dir = new File(baseDir, "segcache");
        if (!dir.exists()) dir.mkdirs();
    }

    /** 该 URL 是否值得缓存（分片、密钥、m3u8）。 */
    public static boolean isCacheable(String url) {
        if (url == null) return false;
        String u = url.toLowerCase();
        if (!u.startsWith("http")) return false;
        return u.contains(".ts") || u.contains(".m3u8") || u.contains("crypt.key");
    }

    private File fileFor(String url) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] h = md.digest(url.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder();
            for (byte b : h) sb.append(String.format("%02x", b));
            return new File(dir, sb.toString());
        } catch (Exception e) {
            return new File(dir, String.valueOf(url.hashCode()));
        }
    }

    private static String guessMime(String url) {
        String u = url.toLowerCase();
        if (u.contains(".m3u8")) return "application/vnd.apple.mpegurl";
        if (u.contains("crypt.key")) return "application/octet-stream";
        return "video/mp2t";
    }

    /**
     * 取资源：先查磁盘，未命中则下载并写盘。
     * 返回 null 表示这个 URL 不该走缓存（调用方自行放行）。
     */
    public Hit obtain(String url) {
        if (!isCacheable(url)) return null;
        File f = fileFor(url);
        byte[] data = readAll(f);
        if (data != null && data.length > 0) {
            /* 命中缓存，刷新一下时间戳便于 LRU 淘汰 */
            try { f.setLastModified(System.currentTimeMillis()); } catch (Exception ignored) { }
            return new Hit(data, guessMime(url));
        }
        data = httpGet(url);
        if (data == null) return null;
        if (data.length <= MAX_ENTRY) {
            writeAll(f, data);
            trimIfNeeded();
        }
        return new Hit(data, guessMime(url));
    }

    /** 清空全部缓存。 */
    public long clear() {
        long freed = 0;
        File[] fs = dir.listFiles();
        if (fs != null) {
            for (File f : fs) {
                freed += f.length();
                try { f.delete(); } catch (Exception ignored) { }
            }
        }
        return freed;
    }

    /** 当前缓存占用字节数。 */
    public long size() {
        long total = 0;
        File[] fs = dir.listFiles();
        if (fs != null) {
            for (File f : fs) total += f.length();
        }
        return total;
    }

    /** 超出总容量时按最后修改时间从旧到新删除。 */
    private void trimIfNeeded() {
        File[] fs = dir.listFiles();
        if (fs == null) return;
        long total = 0;
        for (File f : fs) total += f.length();
        if (total <= MAX_TOTAL) return;

        java.util.Arrays.sort(fs, new java.util.Comparator<File>() {
            @Override public int compare(File a, File b) {
                return Long.compare(a.lastModified(), b.lastModified());
            }
        });
        for (File f : fs) {
            if (total <= MAX_TOTAL) break;
            long len = f.length();
            if (f.delete()) total -= len;
        }
    }

    /* ---------------- IO ---------------- */

    private static byte[] readAll(File f) {
        if (!f.exists()) return null;
        InputStream in = null;
        try {
            in = new FileInputStream(f);
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toByteArray();
        } catch (Exception e) {
            return null;
        } finally {
            try { if (in != null) in.close(); } catch (Exception ignored) { }
        }
    }

    private static void writeAll(File f, byte[] data) {
        OutputStream out = null;
        try {
            File tmp = new File(f.getAbsolutePath() + ".tmp");
            out = new FileOutputStream(tmp);
            out.write(data);
            out.flush();
            out.close();
            out = null;
            if (f.exists()) f.delete();
            tmp.renameTo(f);
        } catch (Exception e) {
            try { if (out != null) out.close(); } catch (Exception ignored) { }
        }
    }

    private static byte[] httpGet(String urlStr) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(urlStr).openConnection();
            c.setRequestProperty("User-Agent", UA);
            c.setConnectTimeout(20000);
            c.setReadTimeout(30000);
            c.connect();
            int code = c.getResponseCode();
            if (code < 200 || code >= 300) return null;
            InputStream in = c.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            in.close();
            return bos.toByteArray();
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }
}