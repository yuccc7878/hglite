/* ===================================================================
 * 聚合搜索 —— 并发打所有可用源，按源分组返回
 *
 * 与旧版（合并成一条列表）的区别：
 *   现在返回 groups: [{ src, name, color, items, total, failed }]
 *   UI 按源分区渲染，每个源一个标题 + 网格，互不混杂。
 *
 * 关键约束：
 *   1. 用 allSettled，任一家挂掉不影响其他家
 *   2. 只取第 1 页（三家分页不对齐，跨页合并没有意义）
 *   3. 每条结果仍带 _src，防止点击时串源
 * =================================================================== */

/* 去重后的可用源列表（同一源多条线路只搜一次）
 * 排除 noSearch 的源：直播类没有关键词搜索接口，
 * 硬塞进聚合搜索只会多发请求且结果基本为空。 */
function activeSources() {
  var seen = {}, out = [];
  for (var i = 0; i < LINES.length; i++) {
    var s = LINES[i].src;
    if (LINES[i].broken || seen[s]) continue;
    if (!SOURCES[s] || !SOURCES[s].adapter) continue;
    if (SOURCES[s].noSearch === true) continue;   /* 直播等不参与聚合搜索 */
    seen[s] = 1;
    out.push(s);
  }
  return out;
}

/* 搜索模式：aggregate（聚合分区，默认）| single（仅当前源） */
function searchMode() {
  return localStorage.getItem('hg_search_mode') || 'aggregate';
}

/* 返回结构：
   {
     groups: [
       { src, name, color, items: [...], total: n, failed: false, err: null }
     ],
     failed: [{ src, name, err }],
     aggregated: true
   } */
function searchAll(keyword, page, size) {
  var kw = String(keyword || '').trim();
  if (!kw) {
    return Promise.resolve({ groups: [], failed: [], aggregated: true });
  }

  /* 仅当前源模式：只出一个分区 */
  if (searchMode() === 'single') {
    var cur = currentSource;
    return curAdapter().search(kw, page, size).then(function (r) {
      var conf = SOURCES[cur] || {};
      return {
        groups: [{
          src: cur,
          name: conf.name || cur,
          color: conf.color || '#888',
          items: (r.items || []).map(function (it) { it._src = cur; return it; }),
          total: r.pagination && r.pagination.total ? r.pagination.total : (r.items || []).length,
          failed: false,
          err: null
        }],
        failed: [],
        aggregated: false
      };
    });
  }

  var srcs = activeSources();
  var jobs = srcs.map(function (s) {
    var ad = SOURCES[s].adapter;
    return ad.search(kw, 1, size || PAGE_SIZE)
      .then(function (r) { return { src: s, ok: true, data: r }; })
      .catch(function (e) { return { src: s, ok: false, err: e }; });
  });

  return Promise.all(jobs).then(function (results) {
    var groups = [];
    var failed = [];

    results.forEach(function (r) {
      var conf = SOURCES[r.src] || {};
      if (!r.ok) {
        var f = {
          src: r.src,
          name: conf.name || r.src,
          color: conf.color || '#888',
          items: [],
          total: 0,
          failed: true,
          err: (r.err && r.err.message) || '搜索失败'
        };
        groups.push(f);
        failed.push({ src: r.src, name: f.name, err: f.err });
        return;
      }
      var items = (r.data.items || []).slice();
      items.forEach(function (it) { it._src = r.src; });
      groups.push({
        src: r.src,
        name: conf.name || r.src,
        color: conf.color || '#888',
        items: items,
        total: (r.data.pagination && r.data.pagination.total) || items.length,
        failed: false,
        err: null
      });
    });

    /* 有结果的源排前面，失败的排最后 */
    groups.sort(function (a, b) {
      if (a.failed !== b.failed) return a.failed ? 1 : -1;
      return b.items.length - a.items.length;
    });

    return { groups: groups, failed: failed, aggregated: true };
  });
}