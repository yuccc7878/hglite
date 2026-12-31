/* ===================================================================
 * KoreanBJ.club 录播适配器（HTML 通道）
 *
 * 上游实测（2026-12-31）：
 *   列表   GET  /?filter=most-viewed | /?filter=latest
 *                （第 2 页起 /page/2/?filter=...）
 *   详情   GET  /video/{slug}/
 *   播放   GET  详情页 <iframe src="/embed/splay.php?v=<URL编码mp4>">
 *          GET  embed 页里有带签名的 mp4: xxx.mp4?md5=...&expires=...
 *          → video 直接播（Range 206 / video/mp4）
 *
 * 注意：
 *   1. 裸 mp4 会 403，必须从 embed 页拿带签名的地址
 *   2. 签名会过期，playback 每次都重新走 embed 页
 *   3. id 是站内 slug（URL 编码的韩文），原样拼进 /video/{id}/
 * =================================================================== */

(function () {
  'use strict';

  function myBase() {
    return (SOURCES.kbjrec && SOURCES.kbjrec.base) || BASE;
  }

  function fetchHTML(path) {
    var b = myBase();
    var opt = {
      method: 'GET',
      headers: {
        'Accept': 'text/html,application/xhtml+xml',
        'Referer': b + '/'
      }
    };
    return fetchWithCfFallback('kbjrec', b, path, opt).then(function (res) {
      return res.text;
    });
  }

  function parseDoc(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  function absUrl(u, base) {
    try { return new URL(u, base).href; } catch (e) { return u || ''; }
  }

  /* 从 article.loop-video 抽一条 */
  function cardFrom(node, base) {
    var a = node.querySelector('a[href*="/video/"]');
    if (!a) return null;
    var href = a.getAttribute('href') || '';
    var m = /\/video\/([^\/?#]+)\/?/.exec(href);
    if (!m) return null;
    var img = node.querySelector('.post-thumbnail img');
    if (!img) return null;
    var cover = img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('src') || '';
    if (/placeholder\.png$/i.test(cover)) cover = '';
    cover = absUrl(cover, base);
    var t = (a.getAttribute('title') || '').trim();
    if (!t) {
      var hd = node.querySelector('.entry-header');
      t = hd ? (hd.textContent || '').trim() : '';
    }
    if (!t) return null;
    var viewsEl = node.querySelector('.views');
    var views = 0;
    if (viewsEl) {
      var vm = /(\d+)/.exec(viewsEl.textContent || '');
      if (vm) views = parseInt(vm[1], 10);
    }
    return normItem({
      id: m[1],
      title: t,
      cover: cover,
      hot: views,
      score: null,
      episode_count: 0,
      is_finished: true,
      tags: []
    }, 'kbjrec');
  }

  function parseList(html, page) {
    var base = myBase();
    var doc = parseDoc(html);
    var nodes = doc.querySelectorAll('article.loop-video');
    var items = [];
    var seen = {};
    for (var i = 0; i < nodes.length; i++) {
      var it = cardFrom(nodes[i], base);
      if (!it || !it.title || seen[it.id]) continue;
      seen[it.id] = 1;
      items.push(it);
    }
    var hasNext = !!doc.querySelector('link[rel="next"], .pagination a.next, a.next.page-numbers');
    return {
      items: items,
      page: page,
      totalPages: hasNext ? page + 1 : page,
      hasNext: hasNext && items.length > 0,
      pagination: normPager(page, hasNext ? page + 1 : page)
    };
  }

  /* io12379storege.xyz 的加密配置解码：
     脚本里的字符串 -> ROT13(字母) -> 删去 @$ ^^ ~@ %? *~ !! #& -> base64
     -> 每字节 -3 -> 反转 -> base64 -> JSON -> .source (m3u8) */
  function decodeVoeConfig(str) {
    var rot = str.replace(/[a-zA-Z]/g, function (ch) {
      var lower = ch.toLowerCase();
      var code = ch.charCodeAt(0) + (lower <= 'm' ? 13 : -13);
      return String.fromCharCode(code);
    });
    rot = rot.replace(/@\$|\^\^|~@|%\?|\*~|!!|#&/g, '');
    var raw = atob(rot);
    var shifted = '';
    for (var i = 0; i < raw.length; i++) shifted += String.fromCharCode(raw.charCodeAt(i) - 3);
    shifted = shifted.split('').reverse().join('');
    var inner = atob(shifted);
    try {
      var cfg = JSON.parse(inner);
      if (cfg && cfg.source) return cfg.source;
    } catch (e) {}
    return '';
  }

  /* 跨域地址（io12379storege.xyz）不能拼 base，直接 fetch + 超时。
     该域会 302 到别的域（brittanytotalunder.com），浏览器 fetch 会自动跟随，
     但某些环境不会——这里手动跟 1 次。 */
  function fetchAny(url) {
    function one(u, depth) {
      return timeoutFetch(u, { method: 'GET', headers: { 'Accept': 'text/html', 'User-Agent': 'Mozilla/5.0' } }, 15000)
        .then(function (r) {
          var loc = r.headers && r.headers.get && r.headers.get('location');
          if (r.status >= 300 && r.status < 400 && loc && depth < 3) {
            var nx;
            try { nx = new URL(loc, u).href; } catch (e) { nx = loc; }
            if (nx !== u) return one(nx, depth + 1);
          }
          return r.text();
        });
    }
    return one(url, 0);
  }

  function embedUrlToPath(url, base) {
    if (url.indexOf(base) === 0) return url.slice(base.length) || '/';
    return url;
  }

  SOURCES.kbjrec.adapter = {
    list: function (opts) {
      var page = opts.page || 1;
      var ch = opts.channel || 'popular';
      var filter = (ch === 'latest') ? 'latest' : 'most-viewed';
      var path = page > 1 ? ('/page/' + page + '/?filter=' + filter) : ('/?filter=' + filter);
      return fetchHTML(path).then(function (html) { return parseList(html, page); });
    },

    home: function () {
      return this.list({ channel: 'popular', page: 1 }).then(function (r) {
        return { items: r.items };
      });
    },

    rank: function (k) {
      var ch = (k === 'latest') ? 'latest' : 'popular';
      return this.list({ channel: ch, page: 1 });
    },

    detail: function (id) {
      var path = '/video/' + String(id) + '/';
      return fetchHTML(path).then(function (html) {
        var doc = parseDoc(html);
        var h1 = doc.querySelector('h1');
        var title = h1 ? (h1.textContent || '').trim() : '';
        /* 不少页面没有 h1，用 og:title 兜底 */
        if (!title) {
          var ogt = doc.querySelector('meta[property="og:title"]');
          title = ogt ? (ogt.getAttribute('content') || '').trim() : '';
        }
        if (!title) throw new Error('详情解析失败：无标题');
        var og = doc.querySelector('meta[property="og:image"]');
        var cover = og ? (og.getAttribute('content') || '') : '';
        var tags = [];
        var tns = doc.querySelectorAll('.tags-list a');
        for (var i = 0; i < tns.length; i++) {
          var tx = (tns[i].textContent || '').trim();
          if (tx && tags.indexOf(tx) < 0) tags.push(tx);
        }
        return normDetail({
          id: String(id),
          title: title,
          cover: cover,
          description: '',
          score: null,
          is_finished: true,
          episode_count: 1,
          episodes: [{ ep_num: 1 }],
          tags: tags
        }, 'kbjrec');
      });
    },

    playback: function (id, ep) {
      var path = '/video/' + String(id) + '/';
      var base = myBase();
      return fetchHTML(path).then(function (html) {
        var doc = parseDoc(html);
        /* 两种播放器形态：
           A) <iframe src="/embed/splay.php?v=<编码mp4>"> → 打开后取带签名的 mp4
           B) <iframe src="https://31cek.xyz/embed/kbj.php?url=<mp4>"> → url 参数直接就是 mp4 */
        var ifr = doc.querySelector('iframe[src*="splay.php"]') ||
                  doc.querySelector('iframe[src*="oct4-play.php"]') ||
                  doc.querySelector('iframe[src*="tt_plyr.php"]') ||
                  doc.querySelector('iframe[src*="kbj.php"]') ||
                  doc.querySelector('iframe[src*="/embed/"]');
        var src = ifr ? (ifr.getAttribute('src') || '') : '';

        /* 第三种：iframe 是 onclick 后才插入的，地址在 inline script 里
           setAttribute('src', 'https://io12379storege.xyz/e/<id>/') */
        if (!src) {
          var m3 = /https:\/\/io12379storege\.xyz\/e\/[a-z0-9]+\//.exec(html);
          if (m3) src = m3[0];
        }
        if (!src) throw new Error('该录播暂无播放地址');
        var embedUrl = absUrl(src, base);

        if (embedUrl.indexOf('io12379storege.xyz') >= 0) {
          return fetchAny(embedUrl).then(function (body) {
            var mm = /<script type=\"application\/json\">(.*?)<\/script>/.exec(body);
            if (!mm) throw new Error('解密配置失败');
            var arr = JSON.parse(mm[1]);
            var inner = Array.isArray(arr) ? arr[0] : arr;
            var srcUrl = decodeVoeConfig(inner);
            if (!srcUrl) throw new Error('解密配置失败');
            return { url: srcUrl, headers: { Referer: base + '/' }, raw: { kind: 'm3u8' } };
          });
        }
        /* tt_plyr.php 形态：页面 const src = "/embed/recordplay.php?.." */
        if (embedUrl.indexOf('tt_plyr.php') >= 0) {
          return fetchAny(embedUrl).then(function (body) {
            var sm = /const\s+src\s*=\s*[\"']([^\"']+)[\"']/.exec(body);
            if (!sm) throw new Error('未找到播放地址');
            var su = sm[1].replace(/\\\//g, '/');
            if (su.indexOf('/') === 0) su = absUrl(su, embedUrl);
            return { url: su, headers: { Referer: base + '/' }, raw: { kind: 'm3u8' } };
          });
        }
        /* 第四种：kbj.31cek.xyz/embed/oct4-play.php?token=...
           页面里 const source = "/embed/ppcheck-prox.php?pp=..."
           → 该 URL 直接返回 m3u8 文本 */
        if (embedUrl.indexOf('oct4-play.php') >= 0) {
          return fetchAny(embedUrl).then(function (body) {
            var sm = /const\s+source\s*=\s*["']([^"']+)["']/.exec(body);
            if (!sm) throw new Error('未找到播放地址');
            var su = sm[1].split("\\/").join("/");
            if (su.indexOf('/') === 0) su = absUrl(su, embedUrl);
            return { url: su, headers: { Referer: base + '/' }, raw: { kind: 'm3u8' } };
          });
        }
        /* 先看是不是 B 形态：embed 的 query 里 url= 已经是 mp4 */
        var qm = /[?&]url=([^&]+)/.exec(embedUrl);
        if (qm) {
          var cand = decodeURIComponent(qm[1]);
          if (/\.mp4(\?|$)/i.test(cand)) {
            return { url: cand, headers: { Referer: embedUrl }, raw: { kind: 'mp4' } };
          }
        }
        /* A 形态：打开 embed 页找带签名的 mp4 */
        return fetchWithCfFallback('kbjrec', base, embedUrlToPath(embedUrl, base), {
          method: 'GET',
          headers: { 'Accept': 'text/html', 'Referer': base + '/' }
        }).then(function (res) {
          var u = res.text;
          var m = /https?:\/\/[^"'\s<>]+\.mp4[^"'\s<>]*/.exec(u);
          if (!m) throw new Error('未找到播放地址');
          return { url: m[0].replace(/&amp;/g, '&'), headers: { Referer: base + '/' }, raw: { kind: 'mp4' } };
        });
      });
    },

    search: function (q, page) {
      page = page || 1;
      var path = '/?s=' + encodeURIComponent(q) + '&filter=latest' +
                 (page > 1 ? '&paged=' + page : '');
      return fetchHTML(path).then(function (html) { return parseList(html, page); });
    }
  };
})();
