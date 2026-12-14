/* ===================================================================
 * 直播源（合并 Stripchat + SOOP）—— 一个源、六个板块
 *
 * 板块 -> 后端适配器：
 *   zh  中文直播   → stripchat  tagLanguageChinese
 *   ja  日文直播   → stripchat  tagLanguageJapanese
 *   ko  韩文直播   → stripchat  tagLanguageKorean
 *   sexy  性感     → soop       섹시
 *   dance 热舞     → soop       섹시댄스
 *   bikini 比基尼  → soop       비키니
 *
 * 两个后端适配器分别在 sources/stripchat.js、sources/soop.js 里，
 * 它们不再自己注册源，只暴露 __LIVE_STRIPCHAT / __LIVE_SOOP
 *（配置）和各自的 adapter。这里统一收口成本源的一个 adapter。
 *
 * id 形态分两种（按含不含 '/' 区分）：
 *   纯数字（6~12 位）      → stripchat
 *   user_id/broad_no 复合 → soop
 * =================================================================== */

(function () {
  'use strict';

  var SC = window.__LIVE_STRIPCHAT || null;
  var SC_AD = window.__LIVE_STRIPCHAT_ADAPTER || null;
  var SS = window.__LIVE_SOOP || null;
  var SS_AD = window.__LIVE_SOOP_ADAPTER || null;

  /* 六个板块 -> 属于哪个后端 */
  var CH_BACKEND = {
    zh: 'stripchat',
    ja: 'stripchat',
    ko: 'stripchat',
    sexy: 'soop',
    dance: 'soop',
    bikini: 'soop'
  };

  function backendOf(cate) {
    return CH_BACKEND[cate] || 'stripchat';
  }

  /* 按作品 id 推断后端：带 '/' 的是 SOOP，纯数字是 Stripchat */
  function backendOfId(id) {
    return String(id || '').indexOf('/') >= 0 ? 'soop' : 'stripchat';
  }

  function adapterOf(which) {
    if (which === 'soop') return SS_AD;
    return SC_AD;
  }

  SOURCES.live = {
    key: 'live',
    name: '直播',
    color: '#FF6B9D',
    /* base 用 Stripchat 的（多数板块），SOOP 的地址在两个适配器内部固定 */
    base: (SC && SC.base) || 'https://zh.stripchat.com',
    /* 两个后端的封面域都要能取 */
    coverHosts: ['https://static-proxy.strpst.com', 'https://liveimg.sooplive.com'],
    channels: [
      { cate: 'zh',     name: '中文直播', desc: '华语主播' },
      { cate: 'ja',     name: '日文直播', desc: '日语主播' },
      { cate: 'ko',     name: '韩文直播', desc: '韩语主播' },
      { cate: 'sexy',   name: '性感',     desc: '韩文 섹시' },
      { cate: 'dance',  name: '热舞',     desc: '韩文 섹시댄스' },
      { cate: 'bikini', name: '比基尼',   desc: '韩文 비키니' }
    ],
    sorts: [{ key: 'hot', name: '人气' }],
    hotWords: ['中文', '日文', '韩文', '性感', '热舞', '比基尼'],
    listType: 'json',
    /* 两种 id 形态都接受 */
    idPattern: /^(?:\d{6,12}|[A-Za-z0-9_]{1,64}\/[1-9]\d{0,11})$/,
    /* 直播不参与聚合搜索 */
    noSearch: true,
    adapter: null
  };

  SOURCES.live.adapter = {
    list: function (opts) {
      var cate = opts.channel || 'zh';
      var ad = adapterOf(backendOf(cate));
      if (!ad) {
        return Promise.resolve({
          items: [], page: opts.page || 1, totalPages: 1, hasNext: false,
          pagination: normPager(opts.page || 1, 1)
        });
      }
      return ad.list({ channel: cate, page: opts.page || 1 });
    },

    home: function () {
      /* 默认给中文直播板块 */
      return SOURCES.live.adapter.list({ channel: 'zh', page: 1 })
        .then(function (r) { return { items: r.items }; });
    },

    rank: function () {
      return Promise.resolve({ items: [], page: 1, totalPages: 1, hasNext: false });
    },

    detail: function (id) {
      var ad = adapterOf(backendOfId(id));
      if (!ad) return Promise.reject(new Error('直播间不存在'));
      return ad.detail(id);
    },

    playback: function (id, ep) {
      var ad = adapterOf(backendOfId(id));
      if (!ad) return Promise.reject(new Error('直播间不存在'));
      return ad.playback(id, ep);
    },

    search: function () {
      return Promise.resolve({
        items: [], page: 1, totalPages: 0, hasNext: false,
        pagination: normPager(1, 0)
      });
    }
  };
})();