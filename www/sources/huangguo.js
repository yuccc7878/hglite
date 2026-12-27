/* ===================================================================
 * 黄果适配器（JSON 通道）
 *
 * 上游现状（2026-12 实测）：
 *   GET  /api/videos?page=&size=              列表
 *   GET  /api/home                            首页聚合
 *   GET  /api/videos/category/{cate}?page=&size=  分类
 *   GET  /api/ranks/{k}                       榜单
 *   GET  /api/search?q=&page=&size=           搜索
 *   GET  /api/videos/{id}                     详情
 *   POST /api/videos/{id}/episodes/{ep}/playback  播放地址
 *
 * 返回统一信封 { data, status, msg, req_time }，status===1 才算成功。
 * 实测 CDN 层不校验 x-cdn-auth / x-cdn-app，裸请求即可取 m3u8。
 * =================================================================== */

(function () {
  'use strict';

  /* 底层请求用的黄果域名候选表：
     三条域名已合并为一个源，自动降级（io → com → ai）。
     全局 BASE 若指向其中一个，把它提到最前（保留向后兼容）。 */
  function myBases() {
    var conf = SOURCES.huangguo || {};
    var list = (conf.bases && conf.bases.length ? conf.bases : [conf.base]).slice();
    if (BASE && list.indexOf(BASE) >= 0) {
      list = [BASE].concat(list.filter(function (x) { return x !== BASE; }));
    }
    return list;
  }

  /* 直连多域名依次试，全失败再走 CF 中转（见 sources/index.js 的 fetchWithCfFallback） */
  function edge(path, method, body) {
    var bases = myBases();
    var b = bases[0];
    var m = method || 'GET';
    var opt = {
      method: m,
      headers: { 'Accept': 'application/json', 'Referer': b + '/' }
    };
    if (body !== undefined && body !== null && m !== 'GET') {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    /* 校验：返回的必须是 JSON 且 status===1 */
    function check(status, text) {
      var j = null;
      try { j = JSON.parse(text); } catch (e) { return false; }
      return !!j && j.status === 1;
    }
    return fetchWithCfFallback('huangguo', bases, path, opt, check).then(function (res) {
      var t = res.text;
      var j = null;
      try { j = JSON.parse(t); } catch (e) {}
      if (!j) throw new Error('HTTP ' + res.resp.status + ' 响应非 JSON');
      if (j.status !== 1) throw new Error(j.msg || ('接口异常 ' + res.resp.status));
      return j.data;
    });
  }

  /* 列表返回 {items, pagination}；pagination 字段名各版略有差异，做兼容 */
  function normPage(d, page, size) {
    var items = (d.items || []).map(function (x) { return normItem(x, 'huangguo'); })
      .filter(function (x) { return x && x.id && x.title; });
    var pag = d.pagination || {};
    var totalPages = Number(pag.total_pages || pag.last_page || pag.pages || 0) || 1;
    return {
      items: items,
      page: page,
      totalPages: totalPages,
      hasNext: items.length > 0 && page < totalPages,
      pagination: normPager(page, totalPages)
    };
  }

  SOURCES.huangguo.adapter = {
    /* 列表：不传 channel 时走全站 feed */
    list: function (opts) {
      var page = opts.page || 1;
      var size = opts.size || PAGE_SIZE;
      var p;
      if (opts.channel) {
        p = edge('/api/videos/category/' + encodeURIComponent(opts.channel) +
                 '?page=' + page + '&size=' + size);
      } else {
        p = edge('/api/videos?page=' + page + '&size=' + size);
      }
      return p.then(function (d) { return normPage(d, page, size); });
    },

    /* 首页聚合：/api/home 结构比较特殊，原样返回给调用方 */
    home: function () {
      return edge('/api/home');
    },

    rank: function (k) {
      return edge('/api/ranks/' + encodeURIComponent(k));
    },

    /* 详情：上游返回 {episodes:[{ep_num,...}], tags:[], counts:{}} */
    detail: function (id) {
      return edge('/api/videos/' + id).then(function (v) {
        return normDetail(v, 'huangguo');
      });
    },

    /* 播放地址：取 main → hevc → preview 首个非空 */
    playback: function (id, ep) {
      return edge('/api/videos/' + id + '/episodes/' + ep + '/playback', 'POST', {})
        .then(function (d) {
          var st = (d && d.streams) || {};
          var url = st.main || st.hevc || st.preview || '';
          if (!url) throw new Error('该集暂无播放地址');
          return { url: url, headers: {}, raw: d };
        });
    },

    /* 单源搜索（聚合搜索由 sources/index.js 的 searchAll 统一调度） */
    search: function (q, page, size) {
      page = page || 1;
      size = size || PAGE_SIZE;
      return edge('/api/search?q=' + encodeURIComponent(q) + '&page=' + page + '&size=' + size)
        .then(function (d) { return normPage(d, page, size); });
    }
  };
})();