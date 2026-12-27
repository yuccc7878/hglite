/* ===================================================================
 * 91短剧适配器（HTML 通道）
 *
 * 上游实测（2026-12）：
 *   GET  /api/list/fragment?scope=category&key={ch}&sort={s}&page={n}
 *        -> HTML 片段，卡片是 a.card，不是 .drama-card
 *   GET  /{channel}/{id}-{slug}/          详情（slug 可省略）
 *   GET  /{channel}/{id}-{slug}/{ep}/     单集
 *   POST /api/videos/{numericId}/episodes/{ep}/playback
 *   GET  /paihang/                        排行
 *   GET  /search/{kw}/{page}/             搜索
 *
 * 关键差异（相对黄果）：
 *   1. id 是复合的：duanju/10813，调 playback 时只取数字段
 *   2. 列表/详情全是 HTML，必须 DOMParser 解析
 *   3. 选集在 .ep-grid 里，href 形如 /duanju/10813-suoqingzhou1/1/
 *   4. cdn.m3u8Enabled 为 false（但代码里照样带 x-cdn-* 无害）
 *   5. 封面解密 key/iv 与黄果相同，NoPadding
 * =================================================================== */

(function () {
  'use strict';

  /* 分类 -> fragment 接口的 key。
     实测：scope=category 只认这三个 key，其他分类必须走分类页直访 */
  var FRAG_KEY = { duanju: 'duanju', manju: 'dongman-sm', shipin: 'videos' };
  /* 分类页路径（fragment 不支持的分类走这里） */
  var PAGE_PATH = { duanju: '/duanju/', manju: '/manju/', zhenrenju: '/zhenrenju/', shipin: '/shipin/', manhua: '/manhua/', xiaoshuo: '/xiaoshuo/' };

  /* 从 href 里抽作品 id 和集数
     /duanju/10813-suoqingzhou1/      -> { ch:'duanju', id:'duanju/10813', ep:null }
     /duanju/10813-suoqingzhou1/1/    -> { ch:'duanju', id:'duanju/10813', ep:'1' } */
  function parseHref(href) {
    if (!href) return null;
    var m = /^\/(duanju|manju|zhenrenju|shipin|manhua|xiaoshuo)\/([1-9]\d*)(?:-[^/]*)?(?:\/([1-9]\d*))?\/?$/.exec(href);
    if (!m) return null;
    return { ch: m[1], id: m[1] + '/' + m[2], num: m[2], ep: m[3] || null };
  }

  /* 取 id 的数字段 */
  function numericId(id) {
    var m = /([1-9]\d*)$/.exec(String(id));
    return m ? m[1] : null;
  }

  /* 底层请求：每个源用自己注册的 base，不依赖全局 BASE
     （聚合搜索时三个源并发，全局 BASE 会被互相覆盖导致串源） */
  function myBase() {
    return (SOURCES.d91 && SOURCES.d91.base) || BASE;
  }

  /* 2026-12：91crdjai.com 域名被运营商（中国移动江苏）推到反诈页，
     所有该域名的请求（含 POST playback）都必须经 CF Worker 中转。
     Worker 转发到 https://91crdjai.com，路径前缀 /91。
     注意：playback 返回的 m3u8 与 ts 是 CDN 绝对地址（bustvg.cn /
     hfdqcn.cn），CDN 未受劫持，仍保持直连，不走中转。 */
  /* 2026-12-23 改：用根域路径 yuccc.xyz/hg/91
     —— 之前用子域名 hglite.yuccc.xyz 时，CF 给的证书只含 yuccc.xyz
     （没有 *.yuccc.xyz 通配符），WebView 会报证书主机名不匹配，
     必须挂代理才能过；加一条 yuccc.xyz/hg/* → hglite-relay 路由，
     走根域证书（SAN 包含 yuccc.xyz）就不需代理了。 */
  var RELAY = 'https://yuccc.xyz/hg/91';

  /* 站点自身地址（只用于 Referer，不用于请求路径） */
  function siteBase() { return 'https://91crdjai.com'; }

  /* 直连优先，CF 兜底（见 sources/index.js 的 fetchWithCfFallback）
     域名没被劫持时走直连省 CF 配额；被劫持（反诈页/断网）自动切 CF。 */
  function fetchHTML(path) {
    var sb = siteBase();
    var opt = {
      method: 'GET',
      headers: {
        'Accept': 'text/html,application/xhtml+xml',
        'Referer': sb + '/'
      }
    };
    return fetchWithCfFallback('91', sb, path, opt).then(function (res) {
      return res.text;
    });
  }

  function parseDoc(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  /* 从一张卡片抽数据。实测结构：
     <a class="card" href="/duanju/10813-suoqingzhou1/" data-track-item-id="10813" ...>
       <div class="poster"><img class="p-img" data-src="https://pic.../x.jpeg?auth_key=...">
         <span class="eps-flag">更新中 · 6集</span></div>
       <div class="card-info"><h3>锁情咒</h3>
         <div class="meta"><span>成人短剧 · 991万热度</span><span class="score">★6.8</span></div>
       </div>
     </a> */
  function cardFrom(node) {
    var href = node.getAttribute('href');
    var p = parseHref(href);
    if (!p) return null;
    var img = node.querySelector('img.p-img') || node.querySelector('img');
    var title = node.querySelector('h3');
    if (!img || !title) return null;

    var cover = img.getAttribute('data-src') || img.getAttribute('src') || '';
    /* 占位 gif 不算 */
    if (cover.indexOf('data:image') === 0) cover = '';

    var scoreEl = node.querySelector('.score');
    var score = null;
    if (scoreEl) {
      var sm = /([\d.]+)/.exec(scoreEl.textContent || '');
      if (sm) score = parseFloat(sm[1]);
    }

    /* eps-flag: "更新中 · 6集" / "全 20 集" */
    var epsFlag = node.querySelector('.eps-flag');
    var epCount = 0;
    if (epsFlag) {
      var em = /(\d+)\s*集/.exec(epsFlag.textContent || '');
      if (em) epCount = parseInt(em[1], 10);
    }

    /* meta 里的热度："成人短剧 · 991万热度" */
    var hot = 0;
    var meta = node.querySelector('.meta');
    if (meta) {
      var hm = /([\d.]+)\s*(万|亿)?\s*热度/.exec(meta.textContent || '');
      if (hm) {
        var n = parseFloat(hm[1]);
        if (hm[2] === '万') n *= 10000;
        else if (hm[2] === '亿') n *= 100000000;
        hot = Math.round(n);
      }
    }

    return normItem({
      id: p.id,
      title: (title.textContent || '').trim(),
      cover: cover,
      score: score,
      hot: hot,
      episode_count: epCount,
      is_finished: /完结|全\s*\d+\s*集/.test(epsFlag ? epsFlag.textContent : ''),
      tags: []
    }, 'd91');
  }

  /* 解析列表页/片段的卡片集合 + 分页 */
  function parseList(html, page) {
    var doc = parseDoc(html);
    var nodes = doc.querySelectorAll('a.card[href]');
    var items = [];
    var seen = {};
    for (var i = 0; i < nodes.length; i++) {
      var it = cardFrom(nodes[i]);
      if (!it || !it.title || seen[it.id]) continue;
      seen[it.id] = 1;
      items.push(it);
    }

    /* 分页：.pg-total 文本 "共 69 页"，或 .pg[data-page] 最大值 */
    var totalPages = 1;
    var tot = doc.querySelector('.pg-total');
    if (tot) {
      var tm = /(\d+)\s*页/.exec(tot.textContent || '');
      if (tm) totalPages = parseInt(tm[1], 10);
    } else {
      var pgs = doc.querySelectorAll('.pg[data-page]');
      for (var j = 0; j < pgs.length; j++) {
        var v = parseInt(pgs[j].getAttribute('data-page'), 10);
        if (v > totalPages) totalPages = v;
      }
    }

    return {
      items: items,
      page: page,
      totalPages: totalPages,
      hasNext: items.length > 0 && page < totalPages,
      pagination: normPager(page, totalPages)
    };
  }

  SOURCES.d91.adapter = {
    list: function (opts) {
      var page = opts.page || 1;
      var ch = opts.channel || 'duanju';
      var sort = opts.sort || 'hot';

      /* 优先走 fragment 接口（快，纯片段）；不支持的分类回落到分类页 */
      if (FRAG_KEY[ch]) {
        var path = '/api/list/fragment?scope=category&key=' + encodeURIComponent(FRAG_KEY[ch]) +
                   '&sort=' + encodeURIComponent(sort) + '&page=' + page;
        return fetchHTML(path).then(function (html) { return parseList(html, page); });
      }

      var pp = PAGE_PATH[ch];
      if (!pp) return Promise.resolve({ items: [], page: page, totalPages: 1, hasNext: false, pagination: normPager(page, 1) });
      var url = pp + (page > 1 ? 'page/' + page + '/' : '');
      return fetchHTML(url).then(function (html) { return parseList(html, page); });
    },

    /* 91 没有 /api/home，用第一页列表代替 */
    home: function () {
      var self = this;
      return self.list({ channel: 'duanju', page: 1, size: PAGE_SIZE }).then(function (r) {
        return { items: r.items };
      });
    },

    rank: function (k) {
      var path = '/paihang/' + (k && k !== 'hot' ? k + '/' : '');
      return fetchHTML(path).then(function (html) {
        var doc = parseDoc(html);
        var items = [];
        var seen = {};
        /* 排行榜页面结构可能与列表不同，先按 a.card 兜底，再试 a[href*="/duanju/"] */
        var nodes = doc.querySelectorAll('a.card[href]');
        if (!nodes.length) nodes = doc.querySelectorAll('a[href*="/duanju/"], a[href*="/manju/"]');
        for (var i = 0; i < nodes.length; i++) {
          var it = cardFrom(nodes[i]);
          if (!it || !it.title || seen[it.id]) continue;
          seen[it.id] = 1;
          items.push(it);
        }
        return { items: items, page: 1, totalPages: 1, hasNext: false, pagination: normPager(1, 1) };
      });
    },

    detail: function (id) {
      var num = numericId(id);
      if (!num) return Promise.reject(new Error('无效的作品 ID：' + id));
      /* 用 /{channel}/{num}/ 直接访问，服务端会重定向到带 slug 的规范地址 */
      var ch = String(id).split('/')[0];
      return fetchHTML('/' + ch + '/' + num + '/').then(function (html) {
        var doc = parseDoc(html);

        var h1 = doc.querySelector('h1');
        var title = h1 ? (h1.textContent || '').trim() : '';
        if (!title) throw new Error('详情解析失败：无标题');

        /* 封面：91 的详情页结构是 .d-poster > img.p-img，没有 .detail-cover。
           注意不能直接 querySelector('img.p-img') —— 页面上还有推荐位的 p-img，
           会取到别的剧的封面（这正是「详情页封面显示成其他剧」的根因）。 */
        var img = doc.querySelector('.d-poster img') || doc.querySelector('.detail-cover img');
        if (!img) {
          /* 兜底：用标题匹配 alt，避免拿到推荐位封面 */
          var all = doc.querySelectorAll('img.p-img[alt]');
          for (var ii = 0; ii < all.length; ii++) {
            if ((all[ii].getAttribute('alt') || '').trim() === title) { img = all[ii]; break; }
          }
        }
        var cover = img ? (img.getAttribute('data-src') || img.getAttribute('src') || '') : '';
        if (cover.indexOf('data:image') === 0) cover = '';

        /* 简介：找 intro/desc 类 */
        var descEl = doc.querySelector('#nineDetailIntro, .d-intro, .detail-intro, .d-desc, .desc');
        var description = descEl ? (descEl.textContent || '').trim() : '';

        /* 评分 */
        var score = null;
        var sc = doc.querySelector('.detail-stats em, .score, .d-score');
        if (sc) {
          var sm = /([\d.]+)/.exec(sc.textContent || '');
          if (sm) score = parseFloat(sm[1]);
        }

        /* 标签：.d-tags a 或 .ai-tag */
        var tags = [];
        var tagNodes = doc.querySelectorAll('.d-tags a, .d-tags span, a.ai-tag');
        for (var t = 0; t < tagNodes.length; t++) {
          var tx = (tagNodes[t].textContent || '').trim();
          if (tx && tags.indexOf(tx) < 0) tags.push(tx);
        }

        /* 选集：.ep-grid a[href]，href 形如 /duanju/10813-suoqingzhou1/1/ */
        var eps = [];
        var epNodes = doc.querySelectorAll('.ep-grid a[href]');
        for (var e = 0; e < epNodes.length; e++) {
          var href = epNodes[e].getAttribute('href');
          var pe = parseHref(href);
          var epNum = pe && pe.ep ? pe.ep : (epNodes[e].textContent || '').trim();
          if (/^[1-9]\d*$/.test(String(epNum))) {
            eps.push({ ep_num: parseInt(epNum, 10) });
          }
        }
        eps.sort(function (a, b) { return a.ep_num - b.ep_num; });

        /* 完结状态：页面文案 */
        var bodyText = doc.body ? (doc.body.textContent || '') : '';
        var finished = /已完结|全集/.test(bodyText) && !/连载中|更新中/.test(bodyText);

        /* 互动数：从 videoInitialData 拿，没有就算了 */
        var counts = {};
        var vid = doc.querySelector('#videoInitialData');
        if (vid) {
          try {
            var j = JSON.parse((vid.textContent || '').trim());
            counts = {
              hot: null,
              like: j.likesNum || null,
              collect: j.collectsNum || null
            };
          } catch (err) { /* 忽略 */ }
        }

        return normDetail({
          id: String(id),
          title: title,
          cover: cover,
          description: description,
          score: score,
          is_finished: finished,
          episode_count: eps.length,
          episodes: eps,
          tags: tags,
          counts: counts
        }, 'd91');
      });
    },

    /* 漫画/小说阅读：
       漫画 (/manhua/{id}/{话}/)：.comic-page 的 data-src 为 AES 加密图片（与封面同一套 key/iv）
       小说 (/xiaoshuo/{id}/{章}/) ：<article> 内 <p> 为正文文本
       返回 { kind:'comic'|'novel', title, pages:[url]|text } */
    reader: function (id, ep) {
      var ch = String(id).split('/')[0];
      var num = numericId(id);
      var e = String(ep || 1);
      if (!num || !/^[1-9]\d*$/.test(e)) return Promise.reject(new Error('无效的阅读参数'));
      var path = '/' + ch + '/' + num + '/' + e + '/';
      return fetchHTML(path).then(function (html) {
        var doc = parseDoc(html);
        var h = doc.querySelector('.detail-title, h1, .novel-h');
        var title = h ? (h.textContent || '').trim() : '';
        if (ch === 'manhua') {
          var pages = [];
          var imgs = doc.querySelectorAll('img.comic-page');
          for (var i = 0; i < imgs.length; i++) {
            var u = imgs[i].getAttribute('data-src') || imgs[i].getAttribute('src') || '';
            if (u && u.indexOf('data:image') !== 0) pages.push(u);
          }
          return { kind: 'comic', title: title, pages: pages };
        }
        /* 小说：正文在 article 内，去掉 h2 标题行后按段拼接 */
        var art = doc.querySelector('article');
        var ps = art ? art.querySelectorAll('p') : [];
        var parts = [];
        for (var j = 0; j < ps.length; j++) {
          var t = (ps[j].textContent || '').replace(/\s+/g, ' ').trim();
          if (t) parts.push(t);
        }
        var chapTitle = '';
        var ch2 = art ? art.querySelector('h2') : null;
        if (ch2) chapTitle = (ch2.textContent || '').trim();
        return { kind: 'novel', title: title, chapter: chapTitle, text: parts.join('\n\n') };
      });
    },

    playback: function (id, ep) {
      var num = numericId(id);
      if (!num) return Promise.reject(new Error('无效的作品 ID：' + id));
      var e = String(ep || 1);
      if (!/^[1-9]\d*$/.test(e)) return Promise.reject(new Error('无效的集数：' + ep));

      var sb = siteBase();
      var opt = {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Referer': sb + '/'
        },
        body: '{}'
      };
      function check(status, text) {
        var j; try { j = JSON.parse(text); } catch (e) { return false; }
        return !!j && j.status === 1 && !!j.data;
      }
      return fetchWithCfFallback('91', sb,
          '/api/videos/' + num + '/episodes/' + e + '/playback', opt, check).then(function (res) {
        var t = res.text;
        var j;
        try { j = JSON.parse(t); } catch (err) { throw new Error('播放接口返回非 JSON'); }
        if (j.status !== 1 || !j.data) throw new Error(j.msg || '该集暂无播放地址');
        var d = j.data;
        if (String(d.id) !== String(num)) throw new Error('媒体数据无效：id 不匹配');
        var st = d.streams || {};
        var url = st.main || st.hevc || st.preview || '';
        if (!url) throw new Error('该集暂无播放地址');
        /* m3u8/ts 是 CDN 绝对地址，CDN 未被劫持，Referer 仍用原站域名 */
        return { url: url, headers: { Referer: sb + '/' }, raw: d };
      });
    },

    search: function (q, page, size) {
      page = page || 1;
      var path = '/search/' + encodeURIComponent(q) + '/' + (page > 1 ? page + '/' : '');
      return fetchHTML(path).then(function (html) { return parseList(html, page); });
    }
  };
})();