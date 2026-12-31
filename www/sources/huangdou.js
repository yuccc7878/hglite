/* ===================================================================
 * 黄豆适配器（HTML 通道）
 *
 * 上游实测（2026-12）：
 *   GET  /api/list/fragment?scope=ninechannel&key={ch}&sort={s}&page={n}
 *        -> HTML 片段，卡片 article.drama-card > a.poster-link[href="/drama/{id}/"]
 *   GET  /drama/{id}/          详情
 *   POST /api/videos/{id}/episodes/{ep}/playback
 *   GET  /rankings/            热门榜
 *   GET  /rankings/week/       推荐榜
 *   GET  /rankings/rising/     潜力榜
 *   GET  /search/video/{kw}/{page}/   搜索
 *
 * 与 91 的差异：
 *   1. 作品 id 是纯数字（不是复合 id）
 *   2. fragment 的 scope 是 ninechannel（不是 category）
 *   3. 分类 key：duanju / dongman-sm / videos，没有 zhenrenju
 *   4. 选集 href 形如 /video/{id}/{ep}/，第 1 集是 /video/{id}/
 *   5. 详情有 data-drama-id 可校验
 *   6. 封面解密同 key/iv（NoPadding 与 PKCS7 结果一致）
 * =================================================================== */

(function () {
  'use strict';

  /* 分类 -> fragment 的 key。实测只认这三个 */
  var FRAG_KEY = { duanju: 'duanju', manju: 'dongman-sm', mogai: 'videos' };

  /* ================= 备用域名（官方镜像） =================
     黄豆主域 aihuangdou.com 在直连网络下会被墙（15s 超时），
     但站点自己的镜像域名在直连下能 200。
     镜像列表来自官方发布页 huangdoudj.pages.dev/publish.js：
         var urls = ['fqbsvqpl.cc', 'mcdkghtu.cc', ...]
         var subdomains = ['thu','pku',...]
     拼法：https://<前缀>.<域名> 。直连下实测只有 sezbfidww.cc 系列可用。
     拉取结果缓存一天（localStorage）。 */
  var MIRROR_PUBLISH = 'https://huangdoudj.pages.dev/publish.js';
  var STATIC_MIRRORS = [
    'https://a0de7.sezbfidww.cc',
    'https://drby.sezbfidww.cc',
    'https://t1ls31.sezbfidww.cc'
  ];
  var MIRROR_KEY = 'hg_hd_mirrors';
  var _mirrors = null;

  function loadMirrorCache() {
    try {
      var raw = localStorage.getItem(MIRROR_KEY);
      if (!raw) return null;
      var j = JSON.parse(raw);
      if (j && j.day === todayStamp() && j.list && j.list.length) return j.list;
    } catch (e) {}
    return null;
  }

  /* 先从 publish.js 拉动态域名，失败/过期就用缓存 + 静态兜底 */
  function fetchMirrors() {
    var cached = loadMirrorCache();
    if (cached) return Promise.resolve(cached);
    return timeoutFetch(MIRROR_PUBLISH, { method: 'GET', headers: { 'Accept': 'application/javascript' } }, 6000)
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (txt) {
        var list = [];
        var um = /var\s+urls\s*=\s*\[([\s\S]*?)\]/.exec(txt || '');
        var sm = /var\s+subdomains\s*=\s*\[([\s\S]*?)\]/.exec(txt || '');
        if (um && sm) {
          var domains = (um[1].match(/'([^']+)'/g) || []).map(function (x) { return x.replace(/'/g, '').trim(); });
          var subs = (sm[1].match(/'([a-z0-9]+)'/g) || []).map(function (x) { return x.replace(/'/g, '').trim(); });
          for (var i = 0; i < subs.length && list.length < 8; i++) {
            for (var j = 0; j < domains.length && list.length < 8; j++) {
              list.push('https://' + subs[i] + '.' + domains[j]);
            }
          }
        }
        if (!list.length) list = STATIC_MIRRORS.slice();
        try { localStorage.setItem(MIRROR_KEY, JSON.stringify({ day: todayStamp(), list: list })); } catch (e) {}
        return list;
      })
      .catch(function () { return STATIC_MIRRORS.slice(); });
  }

  /* 主域 + 镜像作为候选。
     顺序：静态兜底（直连实测可用的 sezbfidww.cc）→ 动态镜像 → 主域。
     主域放最后，因为它被墙时不白占探测名额。 */
  function myBases() {
    var main = (SOURCES.huangdou && SOURCES.huangdou.base) || BASE;
    var list = STATIC_MIRRORS.slice();
    if (_mirrors) list = list.concat(_mirrors);
    if (SOURCES.huangdou && SOURCES.huangdou.bases) list = list.concat(SOURCES.huangdou.bases);
    list.push(main);
    var seen = {}, out = [];
    for (var i = 0; i < list.length; i++) {
      if (!seen[list[i]]) { seen[list[i]] = 1; out.push(list[i]); }
    }
    return out.slice(0, 6);   /* 最多 6 个候选，控制并发探测 */
  }

  /* 首次请求前先探一次镜像列表 */
  function ensureMirrors() {
    if (_mirrors) return Promise.resolve();
    return fetchMirrors().then(function (l) { _mirrors = l; });
  }

  /* 直连优先，CF 中转兜底（见 sources/index.js 的 fetchWithCfFallback） */
  function fetchHTML(path) {
    return ensureMirrors().then(function () {
      var bases = myBases();
      var b = bases[0];
      var opt = {
        method: 'GET',
        headers: {
          'Accept': 'text/html,application/xhtml+xml',
          'Referer': b + '/'
        }
      };
      return fetchWithCfFallback('huangdou', bases, path, opt);
    }).then(function (res) {
      return res.text;
    });
  }

  function parseDoc(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  /* 从 /drama/{id}/ 或 /video/{id}/{ep}/ 抽数字 id */
  function numericId(id) {
    var m = /([1-9]\d*)/.exec(String(id));
    return m ? m[1] : null;
  }

  /* 从一张 drama-card 抽数据。实测结构：
     <article class="drama-card">
       <a class="poster-link" href="/drama/3848/" data-track-item-id="3848">
         <div class="poster-art"><img class="poster-img" data-src="https://pic.../x.jpg?auth_key=...">
         <span class="card-badges"><em class="card-score">...9.6<i>分</i></em></span>
         <span class="eps-flag">更新中 · 35集</span>
       </a>
       <div class="card-info"><a href="/drama/3848/"><h3>我的岳母苏沛真</h3></a></div>
     </article> */
  function cardFrom(article) {
    var link = article.querySelector('a.poster-link[href]') || article.querySelector('a[href*="/drama/"]');
    if (!link) return null;

    var href = link.getAttribute('href') || '';
    var m = /^\/drama\/([1-9]\d*)\/?$/.exec(href);
    if (!m) return null;
    var id = m[1];

    var img = article.querySelector('img.poster-img') || article.querySelector('img');
    var cover = '';
    if (img) {
      cover = img.getAttribute('data-src') || img.getAttribute('src') || '';
      /* 占位图不算 */
      if (cover.indexOf('data:image') === 0 || cover.indexOf('/static/web/images/') === 0) cover = '';
    }

    var titleEl = article.querySelector('.card-info h3') || article.querySelector('h3');
    var title = titleEl ? (titleEl.textContent || '').trim() : '';
    if (!title) return null;

    /* 评分：<em class="card-score">...9.6<i>分</i></em> */
    var score = null;
    var scEl = article.querySelector('.card-score');
    if (scEl) {
      var sm = /([\d.]+)/.exec(scEl.textContent || '');
      if (sm) score = parseFloat(sm[1]);
    }

    /* eps-flag: "更新中 · 35集" / "全 20 集" / "单片上线" */
    var epCount = 0, finished = false;
    var flagEl = article.querySelector('.eps-flag');
    if (flagEl) {
      var ft = flagEl.textContent || '';
      var em = /(\d+)\s*集/.exec(ft);
      if (em) epCount = parseInt(em[1], 10);
      finished = /已完结|全集|全\s*\d+\s*集/.test(ft) && !/更新中|连载/.test(ft);
    }

    return normItem({
      id: id,
      title: title,
      cover: cover,
      score: score,
      hot: 0,          /* 卡片上没热度数字，只有 hover 简介 */
      episode_count: epCount,
      is_finished: finished,
      tags: []
    }, 'huangdou');
  }

  /* 解析列表 + 分页。分页器：<div data-page-jump data-page="1" data-pages="74"> */
  function parseList(html, page) {
    var doc = parseDoc(html);
    var nodes = doc.querySelectorAll('article.drama-card');
    var items = [], seen = {};
    for (var i = 0; i < nodes.length; i++) {
      var it = cardFrom(nodes[i]);
      if (!it || seen[it.id]) continue;
      seen[it.id] = 1;
      items.push(it);
    }

    var totalPages = 1;
    /* 分页器可能写成 [data-page-jump] 或 .page-jump[data-page-jump]，两种都试 */
    var jumper = doc.querySelector('[data-page-jump]') || doc.querySelector('.page-jump[data-page-jump]');
    if (jumper) {
      var tp = parseInt(jumper.getAttribute('data-pages'), 10);
      if (tp > 0) totalPages = tp;
    }

    return {
      items: items,
      page: page,
      totalPages: totalPages,
      hasNext: items.length > 0 && page < totalPages,
      pagination: normPager(page, totalPages)
    };
  }

  /* 排行榜页面结构（实测，2026-12）：
     .rank-podium 里只有 3 个 article（冠军 rank-lead + 两个 rank-runner）
     其余名次在 .rank-list 里，不在 article 中
     最可靠的方式：扫所有 data-track-item-id / data-track-item-name（实测 51 条）

     <a href="/drama/39544/" data-track-item-id="39544"
        data-track-item-type="video" data-track-item-name="唯一的男人"> */
  function parseRanking(html) {
    var doc = parseDoc(html);
    var items = [], seen = {};

    var nodes = doc.querySelectorAll('[data-track-item-id][data-track-item-name]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var id = el.getAttribute('data-track-item-id');
      var title = (el.getAttribute('data-track-item-name') || '').trim();
      if (!id || !/^[1-9]\d*$/.test(id) || !title || seen[id]) continue;

      /* 该条目最近的容器里找封面与评分 */
      var box = el.closest('article, .rank-list li, li, .rank-lead, .rank-runner') || el.parentElement;
      var cover = '';
      if (box) {
        var img = box.querySelector('img.poster-img') || box.querySelector('img');
        if (img) {
          cover = img.getAttribute('data-src') || img.getAttribute('src') || '';
          if (cover.indexOf('data:image') === 0 || cover.indexOf('/static/web/images/') === 0) cover = '';
        }
      }

      var score = null;
      if (box) {
        var scEl = box.querySelector('.card-score, .rank-score, .rank-lead-meta em');
        if (scEl) {
          var sm = /([\d.]+)/.exec(scEl.textContent || '');
          if (sm) score = parseFloat(sm[1]);
        }
      }

      /* 热度：rank-runner-side 里 <b>7966</b><small>热力指数</small> */
      var hot = 0;
      if (box) {
        var hotEl = box.querySelector('.rank-runner-side b, .rank-lead-meta b');
        if (hotEl) {
          var hv = parseInt((hotEl.textContent || '').replace(/[^\d]/g, ''), 10);
          if (hv > 0) hot = hv;
        }
      }

      seen[id] = 1;
      items.push(normItem({
        id: id, title: title, cover: cover, score: score, hot: hot,
        episode_count: 0, is_finished: false, tags: []
      }, 'huangdou'));
    }

    return { items: items, page: 1, totalPages: 1, hasNext: false, pagination: normPager(1, 1) };
  }

  SOURCES.huangdou.adapter = {
    list: function (opts) {
      var page = opts.page || 1;
      var ch = opts.channel || 'duanju';
      var sort = opts.sort || 'hot';
      var key = FRAG_KEY[ch];
      if (!key) return Promise.resolve({ items: [], page: page, totalPages: 1, hasNext: false, pagination: normPager(page, 1) });

      var path = '/api/list/fragment?scope=ninechannel&key=' + encodeURIComponent(key) +
                 '&sort=' + encodeURIComponent(sort) + '&page=' + page;
      return fetchHTML(path).then(function (html) { return parseList(html, page); });
    },

    /* 首页推荐：优先 /api/home，失败回落列表 */
    home: function () {
      var self = this;
      return fetchHTML('/').then(function (html) {
        var doc = parseDoc(html);
        var items = [], seen = {};
        var cards = doc.querySelectorAll('article.drama-card');
        for (var i = 0; i < cards.length; i++) {
          var it = cardFrom(cards[i]);
          if (it && !seen[it.id]) { seen[it.id] = 1; items.push(it); }
        }
        if (items.length) return { items: items };
        return self.list({ channel: 'duanju', page: 1 });
      });
    },

    rank: function (k) {
      var map = { hot: '', week: 'week/', rising: 'rising/' };
      var seg = map[k] !== undefined ? map[k] : '';
      return fetchHTML('/rankings/' + seg).then(parseRanking);
    },

    detail: function (id) {
      var num = numericId(id);
      if (!num) return Promise.reject(new Error('无效的作品 ID：' + id));

      return fetchHTML('/drama/' + num + '/').then(function (html) {
        var doc = parseDoc(html);

        var top = doc.querySelector('.detail-top[data-drama-id]');
        if (top) {
          var did = top.getAttribute('data-drama-id');
          if (String(did) !== String(num)) throw new Error('详情解析失败：id 不匹配');
        }

        var h1 = doc.querySelector('.detail-top h1') || doc.querySelector('h1');
        var title = h1 ? (h1.textContent || '').trim() : '';
        if (!title) throw new Error('详情解析失败：无标题');

        /* 封面：限定在 .detail-top 范围内找，避免拿到推荐位的图 */
        var topEl = doc.querySelector('.detail-top') || doc;
        var img = topEl.querySelector('.detail-cover img') || topEl.querySelector('img.poster-img');
        if (!img) {
          /* 兜底：用标题匹配 alt */
          var all = topEl.querySelectorAll('img[alt]');
          for (var ii = 0; ii < all.length; ii++) {
            var al = (all[ii].getAttribute('alt') || '');
            if (al.indexOf(title) >= 0) { img = all[ii]; break; }
          }
        }
        var cover = img ? (img.getAttribute('data-src') || img.getAttribute('src') || '') : '';
        if (cover.indexOf('data:image') === 0 || cover.indexOf('/static/web/images/') === 0) cover = '';

        var introEl = doc.querySelector('#nineDetailIntro');
        var description = introEl ? (introEl.textContent || '').trim() : '';

        var score = null;
        var stEl = doc.querySelector('.detail-stats em');
        if (stEl) {
          var sm = /([\d.]+)/.exec(stEl.textContent || '');
          if (sm) score = parseFloat(sm[1]);
        }

        /* 标签：详情页 a[href*="/tag/"] */
        var tags = [];
        var tagNodes = doc.querySelectorAll('a[href*="/tag/"]');
        for (var t = 0; t < tagNodes.length; t++) {
          var tx = (tagNodes[t].textContent || '').trim();
          if (tx && tags.indexOf(tx) < 0) tags.push(tx);
        }

        /* 选集：<div id="nineEpisodeGrid" data-total="35">
             <a href="/video/3848/" title="第 1 集"><b>1</b></a>
             <a href="/video/3848/2/" title="第 2 集"><b>2</b></a> */
        var grid = doc.querySelector('#nineEpisodeGrid');
        var eps = [];
        if (grid) {
          var links = grid.querySelectorAll('a[href]');
          for (var e = 0; e < links.length; e++) {
            var href = links[e].getAttribute('href') || '';
            /* /video/{id}/     -> 第 1 集
               /video/{id}/{n}/ -> 第 n 集 */
            var em = /^\/video\/([1-9]\d*)\/(?:([1-9]\d*)\/)?$/.exec(href);
            if (!em) continue;
            if (em[1] !== String(num)) continue;
            var n = em[2] ? parseInt(em[2], 10) : 1;
            eps.push({ ep_num: n });
          }
        }
        /* 去重 + 排序 */
        var seenEp = {}, clean = [];
        eps.forEach(function (x) { if (!seenEp[x.ep_num]) { seenEp[x.ep_num] = 1; clean.push(x); } });
        clean.sort(function (a, b) { return a.ep_num - b.ep_num; });

        /* 单片上线：detail-cover-status 文案为「单片上线」时无选集 */
        var statusEl = doc.querySelector('.detail-cover-status');
        var statusText = statusEl ? (statusEl.textContent || '').trim() : '';
        var isSingle = /单片/.test(statusText);

        var bodyText = doc.body ? (doc.body.textContent || '') : '';
        var finished = /已完结/.test(bodyText) && !/更新中|连载中/.test(bodyText);

        return normDetail({
          id: String(num),
          title: title,
          cover: cover,
          description: description,
          score: score,
          is_finished: finished,
          episode_count: clean.length || (grid ? parseInt(grid.getAttribute('data-total'), 10) || 0 : 0),
          episodes: isSingle && !clean.length ? [] : clean,
          tags: tags,
          counts: {}
        }, 'huangdou');
      });
    },

    playback: function (id, ep) {
      var num = numericId(id);
      if (!num) return Promise.reject(new Error('无效的作品 ID：' + id));
      var e = String(ep || 1);
      if (!/^[1-9]\d*$/.test(e)) return Promise.reject(new Error('无效的集数：' + ep));

      var bases = myBases();
      var b = bases[0];
      var opt = {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Referer': b + '/'
        },
        body: '{}'
      };
      function check(status, text) {
        var j; try { j = JSON.parse(text); } catch (e) { return false; }
        return !!j && j.status === 1 && !!j.data;
      }
      return ensureMirrors().then(function () {
        bases = myBases();
        return fetchWithCfFallback('huangdou', bases,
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
        return { url: url, headers: { Referer: b + '/' }, raw: d };
        });
      });
    },

    search: function (q, page, size) {
      page = page || 1;
      var path = '/search/video/' + encodeURIComponent(q) + '/' + (page > 1 ? page + '/' : '');
      return fetchHTML(path).then(function (html) { return parseList(html, page); });
    }
  };
})();