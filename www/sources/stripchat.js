/* ===================================================================
 * Stripchat 亚洲直播适配器
 *
 * 上游实测（2026-12-14）：
 *   列表  GET /api/front/models?limit=20&offset=N&primaryTag=girls
 *              &filterGroupTags=[["tagLanguageChinese"]]
 *         -> { models: [...], totalCount: N }
 *         每个 model 直接带 hlsPlaylist，形如
 *           https://edge-hls.doppiocdn.media/hls/{id}/master/{id}_240p.m3u8
 *         master 清单里有 STREAM-INF 指向子清单，可直接喂 hls.js。
 *
 *   注意：HentaiPark 插件的旧写法已失效 ——
 *     - cam.streamName 现在返回空字符串
 *     - pkey 参数已不需要
 *     - 域名从 doppiocdn.org 换成 doppiocdn.media
 *   所以本适配器直接用列表里的 hlsPlaylist，不再调 cam 接口。
 *
 * 三个板块 = 三个语言 tag：
 *   zh  中文  tagLanguageChinese
 *   ja  日文  tagLanguageJapanese
 *   ko  韩文  tagLanguageKorean
 * =================================================================== */

(function () {
  'use strict';

  /* 板块 -> 上游语言 tag */
  var LANGS = {
    zh: 'tagLanguageChinese',
    ja: 'tagLanguageJapanese',
    ko: 'tagLanguageKorean'
  };
  var PAGE_SIZE_SC = 20;

  function myBase() {
    return 'https://zh.stripchat.com';
  }

  function apiGet(path) {
    var b = myBase();
    return fetch(b + path, {
      headers: {
        'Accept': 'application/json',
        'Referer': b + '/'
      }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  /* 把上游 model 转成 HGLite 的统一 Item */
  function toItem(m) {
    if (!m) return null;
    var id = m.id != null ? String(m.id) : '';
    if (!id) return null;

    /* 只保留在播的；离线的不进列表 */
    if (m.isLive !== true) return null;

    /* 封面优先用小预览图（更省流量），回落到头像 */
    var cover = m.previewUrlThumbSmall || m.avatarUrl || '';

    /* 标题用 username；topic 太长不进标题 */
    var title = m.username || id;

    /* 观看人数当热度 */
    var hot = Number(m.viewersCount) || 0;

    /* 直播没有集数概念，统一给 1 集，保证渲染层不用改 */
    return normItem({
      id: id,
      title: title,
      cover: cover,
      score: null,
      hot: hot,
      episode_count: 1,
      is_finished: false,
      tags: []
    }, 'stripchat');
  }

  window.__LIVE_STRIPCHAT = {
    key: 'stripchat',
    name: 'Stripchat 亚洲',
    color: '#FF6B9D',
    base: 'https://zh.stripchat.com',
    /* 封面域名，避免走 COVER_HOST 拼接（这里的 URL 都是完整的 https） */
    coverHosts: ['https://static-proxy.strpst.com'],
    channels: [
      { cate: 'zh', name: '中文直播', desc: '华语主播' },
      { cate: 'ja', name: '日文直播', desc: '日语主播' },
      { cate: 'ko', name: '韩文直播', desc: '韩语主播' }
    ],
    sorts: [
      { key: 'hot', name: '人气' }
    ],
    hotWords: ['中文', '日文', '韩文', '亚洲'],
    listType: 'json',
    /* 主播 id 是 6~12 位数字 */
    idPattern: /^\d{6,12}$/,
    /* 直播没有关键词搜索，排除在聚合搜索之外 */
    noSearch: true,
    adapter: null
  };

  window.__LIVE_STRIPCHAT_ADAPTER = {
    /* 列表：按板块拉对应语言 tag */
    list: function (opts) {
      var page = opts.page || 1;
      var cate = opts.channel || 'zh';
      var tag = LANGS[cate];
      if (!tag) {
        return Promise.resolve({
          items: [], page: page, totalPages: 1, hasNext: false,
          pagination: normPager(page, 1)
        });
      }

      var filter = encodeURIComponent(JSON.stringify([[tag]]));
      var offset = (page - 1) * PAGE_SIZE_SC;
      var path = '/api/front/models?limit=' + PAGE_SIZE_SC +
                 '&offset=' + offset +
                 '&primaryTag=girls' +
                 '&filterGroupTags=' + filter;

      return apiGet(path).then(function (d) {
        var models = (d && d.models) || [];
        var items = [], seen = {};
        for (var i = 0; i < models.length; i++) {
          var it = toItem(models[i]);
          if (!it || seen[it.id]) continue;
          seen[it.id] = 1;
          items.push(it);
        }
        var total = Number(d && d.totalCount) || 0;
        var totalPages = total > 0 ? Math.ceil(total / PAGE_SIZE_SC) : 1;
        /* 上游总页数很大（400+ 页），限制最多翻到 100 页避免翻太久 */
        if (totalPages > 100) totalPages = 100;
        return {
          items: items,
          page: page,
          totalPages: totalPages,
          hasNext: items.length > 0 && page < totalPages,
          pagination: normPager(page, totalPages, total)
        };
      });
    },

    /* 首页：默认给中文板块 */
    home: function () {
      return this.list({ channel: 'zh', page: 1 }).then(function (r) {
        return { items: r.items };
      });
    },

    /* 直播没有榜单，返回空 */
    rank: function () {
      return Promise.resolve({ items: [], page: 1, totalPages: 1, hasNext: false });
    },

    /* 详情：调 cam 接口拿主播信息；播放地址从列表或 cam 里取 */
    detail: function (id) {
      var sid = String(id || '');
      if (!/^\d{6,12}$/.test(sid)) {
        return Promise.reject(new Error('直播间不存在'));
      }
      return apiGet('/api/front/v2/models/' + sid + '/cam').then(function (d) {
        var user = ((d && d.user) || {}).user || {};
        var cam = (d && d.cam) || {};

        if (String(user.id) !== sid) throw new Error('直播间不存在');
        if (user.isLive !== true) throw new Error('主播当前未开播');
        if (user.status !== 'public' && user.status !== 'groupShow') {
          throw new Error('直播间暂不可用');
        }

        /* 封面：cam 里没有缩略图，回落到头像 */
        var cover = cam.previewUrlThumbSmall || cam.avatarUrl || user.avatarUrl || '';

        var topic = String(cam.topic || '').trim();

        return normDetail({
          id: sid,
          title: user.username || sid,
          cover: cover,
          description: topic,
          score: null,
          is_finished: false,
          /* 直播只有一路流，给 1 集保证渲染层正常 */
          episode_count: 1,
          episodes: [{ ep_num: 1 }],
          tags: [],
          counts: {
            hot: Number(user.viewersCount) || null,
            like: null,
            collect: null
          }
        }, 'stripchat');
      });
    },

    /* 播放：必须用 _auto.m3u8 + pkey（原站公开协议参数）。
     ★ 血泪教训：不带 pkey 时 master 只返回单码率 240p，
       而子清单内容是一段 12 秒贴片广告（#EXT-X-MOUFLON-ADVERT +
       PLAYLIST-TYPE:VOD + ENDLIST），播完就黑，看着就是「点不开」。
       带 pkey 才是真流：master 给出 source/480p/240p 三档，
       子清单有 #EXT-X-MEDIA-SEQUENCE 在滚动。
       HentaiPark 的 stripchat_asia.js 也是这个写法。 */
    playback: function (id, ep) {
      var sid = String(id || '');
      if (!/^\d{6,12}$/.test(sid)) {
        return Promise.reject(new Error('直播间不存在'));
      }
      var b = myBase();
      var PKEY = 'B0p93vi8Uj6AYyZb';
      var HOSTS = ['edge-hls.doppiocdn.media', 'edge-hls.doppiocdn.org', 'edge-hls.doppiocdn.net'];

      function liveUrl(host) {
        return 'https://' + host + '/hls/' + sid +
               '/master/' + sid + '_auto.m3u8?pkey=' + PKEY;
      }

      /* 先用 cam 里的 host（原站列表给的播放主机优先），再试备用域 */
      return apiGet('/api/front/v2/models/' + sid + '/cam').then(function (d) {
        var user = ((d && d.user) || {}).user || {};
        if (user.isLive !== true) throw new Error('主播当前未开播');

        var host = '';
        var cam = (d && d.cam) || {};
        try {
          var hint = String(cam.hlsPlaylist || user.hlsPlaylist || '');
          if (hint) host = new URL(hint).hostname;
        } catch (e2) {}
        var list = host ? [host].concat(HOSTS.filter(function (h) { return h !== host; })) : HOSTS;

        return {
          url: liveUrl(list[0]),
          /* 备用域：主域名挂了或返回广告时可切 */
          fallbackHosts: list.slice(1).map(function (h) { return liveUrl(h); }),
          headers: { 'Referer': b + '/' }
        };
      }).catch(function () {
        return {
          url: liveUrl(HOSTS[0]),
          fallbackHosts: HOSTS.slice(1).map(function (h) { return liveUrl(h); }),
          headers: { 'Referer': b + '/' }
        };
      });
    },

    /* 搜索：Stripchat 没有关键词搜索，只按名字在首页结果里过滤 */
    search: function (q, page) {
      var kw = String(q || '').trim().toLowerCase();
      if (!kw) {
        return Promise.resolve({
          items: [], page: 1, totalPages: 0, hasNext: false,
          pagination: normPager(1, 0)
        });
      }
      var self = this;
      /* 三个板块各拉一页，按名字过滤 */
      var jobs = Object.keys(LANGS).map(function (c) {
        return self.list({ channel: c, page: 1 }).catch(function () { return { items: [] }; });
      });
      return Promise.all(jobs).then(function (rs) {
        var items = [], seen = {};
        rs.forEach(function (r) {
          (r.items || []).forEach(function (it) {
            if (seen[it.id]) return;
            if (String(it.title).toLowerCase().indexOf(kw) < 0) return;
            seen[it.id] = 1;
            items.push(it);
          });
        });
        return {
          items: items, page: 1, totalPages: 1, hasNext: false,
          pagination: normPager(1, 1, items.length)
        };
      });
    }
  };
})();