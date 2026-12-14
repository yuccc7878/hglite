/* ===================================================================
 * SOOP（原 AfreecaTV）直播适配器
 *
 * 实测链路（2026-12-14）：
 *   1. 列表   GET  https://sch.sooplive.co.kr/api.php
 *                  ?m=liveSearch&v=2.0&szKeyword={kw}&szOrder=view_cnt
 *                  &nPageNo={n}&nListCnt=20
 *                → { RESULT:1, HAS_MORE_LIST:bool, TOTAL_CNT, REAL_BROAD:[...] }
 *              列表有 search 才有；关键字只有三个：섹시 / 섹시댄스 / 비키니
 *
 *   2. 频道   POST https://live.sooplive.co.kr/afreeca/player_live_api.php
 *                  bid={user_id}
 *                → CHANNEL{ BNO, BJID, BSTATUS:'BROADING', CDN }
 *
 *   3. AID    POST 同地址
 *                  bno={BNO}&stream_type=common&type=aid&quality=master
 *                → CHANNEL{ AID }
 *
 *   4. CDN    GET  https://livestream-manager.sooplive.com
 *                  /broad_stream_assign.html
 *                  ?return_type={CDN}&broad_key={BNO}-common-master-hls
 *                → { view_url, stream_status }
 *
 *   5. 拼 aid view_url + '?aid=' + AID
 *                ★ 不拼会 400「AuthParam Empty Error」
 *
 *   实测：master 200 / 599B / STREAM-INF×2（1280x720, 640x360）
 *        子清单 200 / 1016B / EXTINF=6 / AES=False（不加密）
 *
 * id 形态： {user_id}/{broad_no}   复合，broad_no 每次开播都变
 * =================================================================== */

(function () {
  'use strict';

  var LIVE = 'https://live.sooplive.co.kr';
  var WWW = 'https://www.sooplive.co.kr';
  var PLAY = 'https://play.sooplive.co.kr/';
  var SCH = 'https://sch.sooplive.co.kr';
  var ASSIGN = 'https://livestream-manager.sooplive.com/broad_stream_assign.html';
  var PAGE_SIZE_SS = 20;

  /* 三个板块 -> 搜索关键词（插件里就是这个映射） */
  var KEYS = {
    sexy: '섹시',
    dance: '섹시댄스',
    bikini: '비키니'
  };

  function myBase() {
    return 'https://live.sooplive.co.kr';
  }

  function jsonGet(url, ref) {
    return fetch(url, {
      headers: { 'Accept': 'application/json', 'Referer': ref }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function formPost(url, fields) {
    var body = Object.keys(fields).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(fields[k]);
    }).join('&');
    return fetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Referer': WWW + '/',
        'Origin': WWW,
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: body
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  /* 有效 id：user_id/broad_no */
  function parseId(v) {
    var m = /^([A-Za-z0-9_]{1,64})\/([1-9]\d{0,11})$/.exec(String(v || ''));
    return m ? { bid: m[1], bno: m[2], id: m[1] + '/' + m[2] } : null;
  }

  /* 直播截图：上游给的是 liveimg.sooplive.com/m/{broad_no}
     没扩展名，直接当 img src 能显示（服务器会返回图片） */
  function coverOf(row) {
    var c = row && (row.broad_img || row.broad_thumb) || '';
    return /^https?:\/\//i.test(String(c)) ? String(c) : '';
  }

  /* 是否可看：非密码房、非订阅专属、非会员限定 */
  function playable(row) {
    if (!row) return false;
    if (row.is_password === 'Y') return false;
    if (Number(row.subscription_only) > 0) return false;
    if (Number(row.broad_grade) > 0) return false;
    return !!(row.user_id && row.broad_no);
  }

  function toItem(row) {
    if (!playable(row)) return null;
    var id = String(row.user_id) + '/' + String(row.broad_no);
    var title = String(row.broad_title || '').trim();
    if (!title) title = String(row.user_nick || row.user_id);
    return normItem({
      id: id,
      title: title,
      cover: coverOf(row),
      score: null,
      hot: Number(row.total_view_cnt) || 0,
      episode_count: 1,
      is_finished: false,
      tags: []
    }, 'soop');
  }

  window.__LIVE_SOOP = {
    key: 'soop',
    name: 'SOOP 直播',
    color: '#00C73C',
    base: LIVE,           /* 主接口域名；WWW/PLAY 在适配器内部常量 */
    coverHosts: ['https://liveimg.sooplive.com'],
    channels: [
      { cate: 'sexy',   name: '性感',   desc: '섹시' },
      { cate: 'dance',  name: '热舞',   desc: '섹시댄스' },
      { cate: 'bikini', name: '比基尼', desc: '비키니' }
    ],
    sorts: [{ key: 'view_cnt', name: '人气' }],
    hotWords: ['性感', '热舞', '比基尼'],
    listType: 'json',
    idPattern: /^[A-Za-z0-9_]{1,64}\/[1-9]\d{0,11}$/,
    /* 直播不参与聚合搜索（同 stripchat） */
    noSearch: true,
    adapter: null
  };

  window.__LIVE_SOOP_ADAPTER = {
    list: function (opts) {
      var page = opts.page || 1;
      var cate = opts.channel || 'sexy';
      var kw = KEYS[cate];
      if (!kw) {
        return Promise.resolve({
          items: [], page: page, totalPages: 1, hasNext: false,
          pagination: normPager(page, 1)
        });
      }

      var q = 'm=liveSearch&v=2.0&szKeyword=' + encodeURIComponent(kw) +
              '&szOrder=view_cnt&nPageNo=' + page + '&nListCnt=' + PAGE_SIZE_SS;

      return jsonGet(SCH + '/api.php?' + q, WWW + '/').then(function (d) {
        if (String(d && d.RESULT) !== '1') throw new Error('直播列表接口异常');
        var rows = (d && d.REAL_BROAD) || [];
        var items = [], seen = {};
        for (var i = 0; i < rows.length; i++) {
          var it = toItem(rows[i]);
          if (!it || seen[it.id]) continue;
          seen[it.id] = 1;
          items.push(it);
        }
        var hasMore = d.HAS_MORE_LIST === true;
        var total = Number(d.TOTAL_CNT) || 0;
        /* 上游只给 HAS_MORE_LIST 布尔值，没有总页数；
           用 页码 + 是否还有更多 折算出 totalPages，
           让 updateMore 的 pages 判断可用（满页才算有下一页） */
        var totalPages = hasMore ? page + 1 : page;

        return {
          items: items,
          page: page,
          totalPages: totalPages,
          hasNext: hasMore && items.length > 0,
          pagination: {
            page: page,
            pages: totalPages,
            total: total || null
          }
        };
      });
    },

    home: function () {
      return this.list({ channel: 'sexy', page: 1 }).then(function (r) {
        return { items: r.items };
      });
    },

    rank: function () {
      return Promise.resolve({ items: [], page: 1, totalPages: 1, hasNext: false });
    },

    /* 详情：拿频道信息，顺便校验还在播 */
    detail: function (id) {
      var p = parseId(id);
      if (!p) return Promise.reject(new Error('直播间不存在'));

      return formPost(LIVE + '/afreeca/player_live_api.php', { bid: p.bid })
        .then(function (d) {
          var ch = (d && d.CHANNEL) || {};
          if (String(ch.BNO) !== p.bno) throw new Error('直播间不存在');
          if (ch.BSTATUS !== 'BROADING') throw new Error('主播当前未开播');

          return fetch(WWW + '/afreeca/player_live_api.php?', {
            method: 'POST',
            headers: {
              'Accept': 'application/json',
              'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
              'Referer': WWW + '/',
              'Origin': WWW,
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: 'bno=' + encodeURIComponent(p.bno) + '&bid=' + encodeURIComponent(p.bid)
          }).then(function (r) { return r.json(); }).catch(function () { return null; })
            .then(function (extra) {
              var c2 = (extra && extra.CHANNEL) || ch;
              var title = String(c2.BJTITLE || c2.TITLE || p.bid).trim();
              return normDetail({
                id: p.id,
                title: title,
                cover: '',
                description: String(c2.BRDES || c2.BJNICK || ''),
                score: null,
                is_finished: false,
                episode_count: 1,
                episodes: [{ ep_num: 1 }],
                tags: [],
                counts: {}
              }, 'soop');
            });
        });
    },

    /* 播放：走三步（频道 -> AID -> CDN 分配），最后拼 aid */
    playback: function (id, ep) {
      var p = parseId(id);
      if (!p) return Promise.reject(new Error('直播间不存在'));

      var chRef = null;

      return formPost(LIVE + '/afreeca/player_live_api.php', { bid: p.bid })
        .then(function (d) {
          var ch = (d && d.CHANNEL) || {};
          if (String(ch.BNO) !== p.bno) throw new Error('直播间不存在');
          if (ch.BSTATUS !== 'BROADING') throw new Error('主播当前未开播');
          if (!ch.CDN) throw new Error('该直播间暂无可用播放地址');
          chRef = ch;
          return formPost(LIVE + '/afreeca/player_live_api.php', {
            bno: ch.BNO,
            stream_type: 'common',
            type: 'aid',
            quality: 'master'
          });
        })
        .then(function (d) {
          var aid = d && d.CHANNEL && d.CHANNEL.AID;
          if (typeof aid !== 'string' || !aid) throw new Error('取不到播放凭证');
          var q = 'return_type=' + encodeURIComponent(chRef.CDN) +
                  '&broad_key=' + encodeURIComponent(chRef.BNO + '-common-master-hls');
          return jsonGet(ASSIGN + '?' + q, WWW + '/').then(function (a) {
            return { aid: aid, assigned: a };
          });
        })
        .then(function (x) {
          var vu = x.assigned && x.assigned.view_url;
          if (!vu || !/\.m3u8($|\?)/i.test(String(vu))) {
            throw new Error('该直播间暂无可用播放地址');
          }
          /* ★ 关键：不拼 aid 会 400 AuthParam Empty Error */
          var sep = vu.indexOf('?') >= 0 ? '&' : '?';
          return {
            url: vu + sep + 'aid=' + encodeURIComponent(x.aid),
            headers: { 'Referer': PLAY }
          };
        });
    },

    /* 直播不支持按名字搜索（上游只有关键词搜索），返回空 */
    search: function () {
      return Promise.resolve({
        items: [], page: 1, totalPages: 0, hasNext: false,
        pagination: normPager(1, 0)
      });
    }
  };
})();