package com.hglite.app;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;

/**
 * 分片磁盘缓存（按"剧集"组织，可统计某一集缓存了几成）。
 *
 * 目录结构：
 *   cache/segcache/<taskKey>/seg_0000.ts, seg_0001.ts ...
 *   cache/segcache/<taskKey>/key.bin
 *   cache/segcache/<taskKey>/meta.json   —— 记录总片数、m3u8、标题等
 *
 * taskKey = sha1(剧id + "_" + 集号)
 *
 * 这样既能回答"这一集缓存了多少"，也能在用户点"保存"时
 * 只补齐缺失分片，再交给 HlsDownloader 合并成 MP4。
 */
public class SegmentCache {

    private static final long MAX_ENTRY = 8L * 1024 * 1024;
    private static final long MAX_TOTAL = 1024L * 1024 * 1024;   /* 总 1GB */
    private static final String UA =
            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/131.0.0.0 Mobile Safari/537.36";

    public static class Hit {
        public final byte[] data;
        public final String mime;
        Hit(byte[] d, String m) { data = d; mime = m; }
    }

    private final File root;

    public SegmentCache(File baseDir) {
        this.root = new File(baseDir, "segcache");
        if (!root.exists()) root.mkdirs();
    }

    /* ---------------- 任务目录 ---------------- */

    public static String taskKeyFor(long videoId, int ep) {
        return sha1("hg_" + videoId + "_" + ep);
    }

    /** 支持复合 id（如 91 的 "duanju/10813"），保证不同源同号作品不共目录 */
    public static String taskKeyFor(String videoIdStr, int ep) {
        if (videoIdStr == null || videoIdStr.isEmpty()) return taskKeyFor(0L, ep);
        /* 纯数字走原逻辑，保持已缓存数据可用 */
        if (videoIdStr.matches("^\\d+$")) {
            try { return taskKeyFor(Long.parseLong(videoIdStr), ep); }
            catch (Exception ignored) { }
        }
        return sha1("hg_" + videoIdStr + "_" + ep);
    }

    private File taskDir(String taskKey) {
        File d = new File(root, taskKey);
        if (!d.exists()) d.mkdirs();
        return d;
    }

    /** 初始化/更新某集的缓存任务元信息。 */
    public void beginTask(String taskKey, String title, long videoId, int ep,
                          int totalSegs, String m3u8Url) {
        File d = taskDir(taskKey);
        String json = "{\"title\":\"" + jsonEsc(title) + "\",\"videoId\":" + videoId +
                ",\"ep\":" + ep + ",\"total\":" + totalSegs +
                ",\"m3u8\":\"" + jsonEsc(m3u8Url) + "\",\"ts\":" + System.currentTimeMillis() + "}";
        writeAll(new File(d, "meta.json"), json.getBytes());
    }

    /** 读取某集已缓存的分片数。 */
    public int cachedCount(String taskKey) {
        File d = new File(root, taskKey);
        if (!d.exists()) return 0;
        File[] fs = d.listFiles();
        if (fs == null) return 0;
        int n = 0;
        for (File f : fs) {
            if (f.getName().startsWith("seg_") && f.getName().endsWith(".ts")) n++;
        }
        return n;
    }

    /** 读 meta.json 里的 total 字段（0 表示没有任务）。 */
    public int totalCount(String taskKey) {
        File f = new File(new File(root, taskKey), "meta.json");
        byte[] b = readAll(f);
        if (b == null) return 0;
        String s = new String(b);
        int i = s.indexOf("\"total\":");
        if (i < 0) return 0;
        int j = i + 8;
        StringBuilder sb = new StringBuilder();
        while (j < s.length() && Character.isDigit(s.charAt(j))) sb.append(s.charAt(j++));
        try { return Integer.parseInt(sb.toString()); } catch (Exception e) { return 0; }
    }

    /**
     * 缓存一个分片：URL 属于某集时按序号落盘，否则退回平铺 sha1 存储。
     * 返回该分片内容（缓存命中或刚下载的），失败返回 null。
     */
    /**
     * 取分片（供播放器使用）。
     *
     * 磁盘上统一存"明文 TS"，合并保存时可直接拼接；
     * 但 hls.js 拿到密文会自己解密，所以：
     *   - 有加密：磁盘写明文，返回原始密文给 hls.js
     *   - 无加密：磁盘写原样，返回原样
     */
    public byte[] cacheSegment(String url, String taskKey, int segIndex,
                               byte[] key, byte[] iv) {
        File dir = taskDir(taskKey);
        File f = new File(dir, String.format("seg_%04d.ts", segIndex));

        byte[] plain = readAll(f);
        if (plain != null && plain.length > 0 && looksLikeTs(plain)) {
            try { f.setLastModified(System.currentTimeMillis()); } catch (Exception ignored) { }
            if (key == null) return plain;
        } else if (plain != null && plain.length > 0) {
            /* 旧版本留下的密文，丢弃重下 */
            try { f.delete(); } catch (Exception ignored) { }
        }

        byte[] raw = httpGet(url);
        if (raw == null) return null;

        if (key == null) {
            /* key 还没就绪（并发时序）：不要把加密数据当明文落盘，
               否则下次读到 looksLikeTs 失败会反复重下，表现为「反复加载同一个分片」。
               直接返回原始字节给 hls.js，由它自己处理。 */
            return raw;
        }

        byte[] dec = HlsDownloader.decrypt(raw, key, iv, segIndex);
        if (dec != null && looksLikeTs(dec)) {
            if (dec.length <= MAX_ENTRY) { writeAll(f, dec); trimIfNeeded(); }
        } else {
            /* 解密失败：说明 key/iv 不对（典型原因是切集后用了旧 key）。
               删掉该目录下的 key 缓存，下次会重新拉取。 */
            purgeKeys(taskDir(taskKey));
        }
        /* 播放器要的是原始（加密）字节，交给 hls.js 自己解 */
        return raw;
    }

    /** 清掉某任务目录下的所有 key 缓存 */
    public void purgeKeys(File dir) {
        try {
            File[] fs = dir.listFiles((d, n) -> n.startsWith("key_") && n.endsWith(".bin"));
            if (fs == null) return;
            for (File x : fs) { try { x.delete(); } catch (Exception ignored) { } }
        } catch (Exception ignored) { }
    }

    /**
     * 取明文分片（供合并保存使用）。
     * 已缓存且为明文时直接返回，否则下载并解密。
     */
    public byte[] plainSegment(String url, String taskKey, int segIndex,
                               byte[] key, byte[] iv) {
        File dir = taskDir(taskKey);
        File f = new File(dir, String.format("seg_%04d.ts", segIndex));

        byte[] plain = readAll(f);
        if (plain != null && plain.length > 0 && looksLikeTs(plain)) return plain;

        byte[] raw = httpGet(url);
        if (raw == null) return null;
        if (key == null) return raw;

        byte[] dec = HlsDownloader.decrypt(raw, key, iv, segIndex);
        if (dec != null && looksLikeTs(dec)) {
            if (dec.length <= MAX_ENTRY) { writeAll(f, dec); trimIfNeeded(); }
            return dec;
        }
        return null;
    }

    /** 粗判是否为 TS：首字节与 188 对齐处都应是 0x47。 */
    static boolean looksLikeTs(byte[] b) {
        if (b == null || b.length < 188 * 2) return false;
        if ((b[0] & 0xFF) != 0x47) return false;
        for (int i = 188; i < b.length && i < 188 * 6; i += 188) {
            if ((b[i] & 0xFF) != 0x47) return false;
        }
        return true;
    }

    /** 缓存密钥。 */
    /** 取 AES 密钥。
     *  注意：上游 key 是「按集」变化的（同一作品不同集 key 不同），
     *  所以缓存必须带 URL 指纹，不能只按 taskKey 存一个 key.bin，
     *  否则切集后仍用旧 key 解密，表现为「有进度条有码率但画面出不来」。 */
    public byte[] cacheKey(String url, String taskKey) {
        File dir = taskDir(taskKey);
        String fp = sha1(url);
        File f = new File(dir, "key_" + fp.substring(0, 12) + ".bin");

        byte[] data = readAll(f);
        if (data != null && data.length == 16) return data;

        data = httpGet(url);
        if (data != null && data.length == 16) {
            writeAll(f, data);
            /* 清理同目录下其它集的旧 key，避免堆积 */
            trimOldKeys(dir, f.getName());
        }
        return data;
    }

    /** 同目录只保留最近的若干 key 文件 */
    private void trimOldKeys(File dir, String keepName) {
        try {
            File[] fs = dir.listFiles((d, n) -> n.startsWith("key_") && n.endsWith(".bin"));
            if (fs == null || fs.length <= 4) return;
            java.util.Arrays.sort(fs, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            for (int i = 4; i < fs.length; i++) {
                if (fs[i].getName().equals(keepName)) continue;
                try { fs[i].delete(); } catch (Exception ignored) { }
            }
        } catch (Exception ignored) { }
    }

    /** m3u8 不落盘（有时效），只透传。 */
    public byte[] fetchM3u8(String url) {
        return httpGet(url);
    }

    /* ---------------- 列表 / 统计 ---------------- */

    /** 列出所有缓存任务，返回 "taskKey|title|ep|cached|total|bytes" 行。 */
    public String listTasks() {
        File[] dirs = root.listFiles();
        if (dirs == null) return "";
        StringBuilder sb = new StringBuilder();
        for (File d : dirs) {
            if (!d.isDirectory()) continue;
            byte[] mb = readAll(new File(d, "meta.json"));
            if (mb == null) continue;
            String meta = new String(mb);
            String title = extract(meta, "\"title\":\"", "\"");
            String ep = extract(meta, "\"ep\":", ",");
            String total = extract(meta, "\"total\":", ",");
            String ts = extract(meta, "\"ts\":", "}");
            int cached = cachedCount(d.getName());
            long bytes = dirSize(d);
            if (sb.length() > 0) sb.append("\n");
            String vid = extract(meta, "\"videoId\":", ",");
            sb.append(d.getName()).append("|")
              .append(title).append("|")
              .append(ep).append("|")
              .append(cached).append("|")
              .append(total).append("|")
              .append(bytes).append("|")
              .append(ts).append("|")
              .append(vid);
        }
        return sb.toString();
    }

    private static String extract(String s, String from, String to) {
        int i = s.indexOf(from);
        if (i < 0) return "";
        int st = i + from.length();
        int e = s.indexOf(to, st);
        if (e < 0) e = s.length();
        return s.substring(st, e).replace("\"", "");
    }

    private static long dirSize(File d) {
        long t = 0;
        File[] fs = d.listFiles();
        if (fs != null) for (File f : fs) t += f.length();
        return t;
    }

    /** 读取某集的任务目录（供 HlsDownloader 做合并用）。 */
    public File dirOf(String taskKey) {
        return new File(root, taskKey);
    }

    /* ---------------- 清理 ---------------- */

    public long clear() {
        long freed = 0;
        File[] dirs = root.listFiles();
        if (dirs != null) {
            for (File d : dirs) {
                freed += dirSize(d);
                deleteTree(d);
            }
        }
        return freed;
    }

    /** 删除单集缓存。 */
    public long clearTask(String taskKey) {
        File d = new File(root, taskKey);
        long freed = dirSize(d);
        deleteTree(d);
        return freed;
    }

    private static void deleteTree(File f) {
        if (f.isDirectory()) {
            File[] fs = f.listFiles();
            if (fs != null) for (File c : fs) deleteTree(c);
        }
        try { f.delete(); } catch (Exception ignored) { }
    }

    public long size() {
        long t = 0;
        File[] dirs = root.listFiles();
        if (dirs != null) for (File d : dirs) t += dirSize(d);
        return t;
    }

    private void trimIfNeeded() {
        File[] dirs = root.listFiles();
        if (dirs == null) return;
        long total = size();
        if (total <= MAX_TOTAL) return;
        Arrays.sort(dirs, new Comparator<File>() {
            @Override public int compare(File a, File b) {
                return Long.compare(a.lastModified(), b.lastModified());
            }
        });
        for (File d : dirs) {
            if (total <= MAX_TOTAL) break;
            long len = dirSize(d);
            deleteTree(d);
            total -= len;
        }
    }

    /* ---------------- IO ---------------- */

    static byte[] readAll(File f) {
        if (f == null || !f.exists()) return null;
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

    static void writeAll(File f, byte[] data) {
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

    static byte[] httpGet(String urlStr) {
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

    static String sha1(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] h = md.digest(s.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder();
            for (byte b : h) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return String.valueOf(s.hashCode());
        }
    }

    static String jsonEsc(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"");
    }
}