package com.hglite.app;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.os.Environment;
import android.util.Base64;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.security.spec.AlgorithmParameterSpec;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * HLS 下载器：m3u8 -> 并发拉分片 -> AES-128 解密 -> 合并 TS -> remux 成 MP4。
 * 全程零第三方依赖：解密用 JCE，封装用系统 MediaExtractor/MediaMuxer。
 */
public class HlsDownloader {

    private static final String UA =
            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/131.0.0.0 Mobile Safari/537.36";

    public interface Progress {
        /** stage: 0=解析, 1=下载分片, 2=解密合并, 3=封装MP4, 4=完成 */
        void onProgress(int stage, int done, int total, String message);
        void onDone(String path, long bytes);
        void onError(String message);
    }

    /** 把 TS 里的音视频轨重新封装成标准 MP4。 */
    public static boolean remuxToMp4(File ts, File mp4) {
        MediaExtractor ex = null;
        MediaMuxer mux = null;
        RandomAccessFile raf = null;
        try {
            ex = new MediaExtractor();
            ex.setDataSource(ts.getAbsolutePath());

            int videoIdx = -1, audioIdx = -1;
            MediaFormat videoFmt = null, audioFmt = null;
            for (int i = 0; i < ex.getTrackCount(); i++) {
                MediaFormat f = ex.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime == null) continue;
                if (mime.startsWith("video/") && videoIdx < 0) {
                    videoIdx = i;
                    videoFmt = f;
                } else if (mime.startsWith("audio/") && audioIdx < 0) {
                    audioIdx = i;
                    audioFmt = f;
                }
            }
            if (videoIdx < 0 && audioIdx < 0) return false;

            mux = new MediaMuxer(mp4.getAbsolutePath(),
                    MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            int vOut = -1, aOut = -1;
            if (videoFmt != null) vOut = mux.addTrack(videoFmt);
            if (audioFmt != null) aOut = mux.addTrack(audioFmt);
            mux.start();

            ByteBuffer buf = ByteBuffer.allocateDirect(1024 * 1024);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();

            if (videoIdx >= 0) copyTrack(ex, mux, videoIdx, vOut, buf, info);
            if (audioIdx >= 0) copyTrack(ex, mux, audioIdx, aOut, buf, info);

            mux.stop();
            return true;
        } catch (Exception e) {
            return false;
        } finally {
            try { if (mux != null) mux.release(); } catch (Exception ignored) { }
            try { if (ex != null) ex.release(); } catch (Exception ignored) { }
            try { if (raf != null) raf.close(); } catch (Exception ignored) { }
        }
    }

    private static void copyTrack(MediaExtractor ex, MediaMuxer mux, int inTrack, int outTrack,
                                  ByteBuffer buf, MediaCodec.BufferInfo info) {
        ex.selectTrack(inTrack);
        while (true) {
            int size = ex.readSampleData(buf, 0);
            if (size < 0) break;
            info.offset = 0;
            info.size = size;
            info.presentationTimeUs = ex.getSampleTime();
            info.flags = ex.getSampleFlags();
            mux.writeSampleData(outTrack, buf, info);
            ex.advance();
        }
        ex.unselectTrack(inTrack);
    }

    /** 主入口：在后台线程执行。 */
    public static void download(String m3u8Url, String title, String outName,
                                Progress cb, File cacheDir) {
        new Thread(() -> {
            File ts = new File(cacheDir, outName + ".ts");
            /* targetSdk 34 下无法直接写公共 Movies 目录，
               先落到应用私有外部目录（零权限），完成后由 MainActivity 通过 MediaStore 发布 */
            File mp4 = new File(cacheDir.getParentFile(), "out");
            try {
                if (!mp4.exists()) mp4.mkdirs();
                File out = new File(mp4, outName + ".mp4");

                cb.onProgress(0, 0, 0, "解析播放列表…");
                String curUrl0 = m3u8Url;
                String playlist = httpGetString(curUrl0);

                // 处理 master playlist
                if (playlist.contains("#EXT-X-STREAM-INF")) {
                    String sub = firstNonCommentUrl(playlist);
                    if (sub != null) {
                        curUrl0 = resolve(curUrl0, sub);
                        playlist = httpGetString(curUrl0);
                    }
                }
                final String playUrl = curUrl0;

                byte[] key = null;
                byte[] iv = null;
                Matcher km = Pattern.compile("#EXT-X-KEY:METHOD=AES-128,URI=\"([^\"]+)\"(?:,IV=0x([0-9a-fA-F]+))?")
                        .matcher(playlist);
                if (km.find()) {
                    String keyUrl = resolve(playUrl, km.group(1));
                    key = httpGetBytes(keyUrl);
                    if (km.group(2) != null) iv = hexToBytes(km.group(2));
                }

                List<String> segs = new ArrayList<>();
                for (String line : playlist.split("\n")) {
                    line = line.trim();
                    if (line.isEmpty() || line.startsWith("#")) continue;
                    segs.add(resolve(playUrl, line));
                }
                if (segs.isEmpty()) { cb.onError("播放列表里没有分片"); return; }

                int total = segs.size();
                cb.onProgress(1, 0, total, "下载分片 0/" + total);

                // 并发下载
                int threads = Math.min(6, total);
                ExecutorService pool = Executors.newFixedThreadPool(threads);
                List<Future<byte[]>> futures = new ArrayList<>();
                final byte[] fKey = key;
                final byte[] fIv = iv;
                final List<String> fSegs = segs;
                for (int i = 0; i < total; i++) {
                    final int idx = i;
                    futures.add(pool.submit(new Callable<byte[]>() {
                        @Override public byte[] call() {
                            try {
                                byte[] raw = httpGetBytes(fSegs.get(idx));
                                if (fKey != null) return decryptAes(raw, fKey, fIv, idx);
                                return raw;
                            } catch (Exception e) {
                                return null;
                            }
                        }
                    }));
                }

                FileOutputStream fos = new FileOutputStream(ts);
                int done = 0, ok = 0;
                for (int i = 0; i < futures.size(); i++) {
                    byte[] data = null;
                    try { data = futures.get(i).get(); } catch (Exception ignored) { }
                    if (data != null && data.length > 0) {
                        fos.write(data);
                        ok++;
                    }
                    done++;
                    if (done % 3 == 0 || done == total) {
                        cb.onProgress(1, done, total, "下载分片 " + done + "/" + total);
                    }
                }
                fos.flush();
                fos.close();
                pool.shutdown();

                if (ok == 0) { cb.onError("所有分片下载失败"); return; }

                cb.onProgress(2, total, total, "合并完成，共 " + ts.length() / 1024 / 1024 + " MB");
                cb.onProgress(3, total, total, "封装 MP4…");

                boolean remuxOk = remuxToMp4(ts, out);
                if (remuxOk) {
                    long sz = out.length();
                    try { ts.delete(); } catch (Exception ignored) { }
                    cb.onDone(out.getAbsolutePath(), sz);
                } else {
                    // 兜底：remux 失败就把 TS 改名保留，至少能播
                    File fallback = new File(mp4, outName + ".ts");
                    try {
                        if (fallback.exists()) fallback.delete();
                        ts.renameTo(fallback);
                    } catch (Exception ignored) { }
                    cb.onDone(fallback.getAbsolutePath(), fallback.length());
                }
            } catch (Exception e) {
                cb.onError(String.valueOf(e.getMessage()));
            }
        }).start();
    }

    /* ---------------- 工具 ---------------- */

    private static byte[] decryptAes(byte[] data, byte[] key, byte[] iv, int seq) throws Exception {
        Cipher c = Cipher.getInstance("AES/CBC/PKCS5Padding");
        byte[] useIv = iv;
        if (useIv == null || useIv.length != 16) {
            useIv = new byte[16];
            // 默认 IV = 分片序号（大端 16 字节）
            long s = seq;
            for (int i = 15; i >= 8; i--) {
                useIv[i] = (byte) (s & 0xFF);
                s >>= 8;
            }
        }
        c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new IvParameterSpec(useIv));
        return c.doFinal(data);
    }

    private static String resolve(String base, String url) {
        try {
            if (url.startsWith("http://") || url.startsWith("https://")) return url;
            URL b = new URL(base);
            if (url.startsWith("/")) {
                return b.getProtocol() + "://" + b.getAuthority() + url;
            }
            String dir = base.substring(0, base.lastIndexOf('/') + 1);
            return dir + url;
        } catch (Exception e) {
            return url;
        }
    }

    private static String firstNonCommentUrl(String text) {
        for (String line : text.split("\n")) {
            line = line.trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            return line;
        }
        return null;
    }

    private static byte[] hexToBytes(String hex) {
        int n = hex.length() / 2;
        byte[] out = new byte[n];
        for (int i = 0; i < n; i++) {
            out[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return out;
    }

    private static String httpGetString(String url) throws Exception {
        return new String(httpGetBytes(url), "UTF-8");
    }

    private static byte[] httpGetBytes(String urlStr) throws Exception {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(urlStr).openConnection();
            c.setRequestProperty("User-Agent", UA);
            c.setConnectTimeout(20000);
            c.setReadTimeout(30000);
            c.connect();
            InputStream in = c.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            in.close();
            return bos.toByteArray();
        } finally {
            if (c != null) c.disconnect();
        }
    }
}