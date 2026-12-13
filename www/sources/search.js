/* ===================================================================
 * 聚合搜索 —— 一次并发打所有可用源，合并结果
 *
 * 关键约束：
 *   1. 用 allSettled，任一家挂掉不影响其他家
 *   2. 每条结果带 _src，否则跨源同 id 会串
 *   3. 只取第 1 页，三家分页不对齐，不做跨页合并
 *   4. 按 hot 降序，无 hot 的保持原序追加
 * =================================================================== */

/* 去重后的可用源列表（同一源多条线路只搜一次） */
function activeSources() {
  var seen = {}, out = [];
  for (var i = 0; i < LINES.length; i++) {
    var s = LINES[i].src;
    if (LINES[i].broken || seen[s]) continue;
    if (!SOURCES[s] || !SOURCES[s].adapter) continue;
    seen[s] = 1;
    out.push(s);
  }
  return out;
}

/* 搜索模式：aggregate（聚合，默认）| single（仅当前源） */
function searchMode() {
  return localStorage.getItem('hg_search_mode') || 'aggregate';
}

function searchAll(keyword, page, size) {
  var kw = String(keyword || '').trim();
  if (!kw) return Promise.resolve({ items: [], page: 1, totalPages: 0, hasNext: false, failed: [] });

  if (searchMode() === 'single') {
    return curAdapter().search(kw, page, size).then(function (r) {
      r.failed = [];
      return r;
    });
  }

  var srcs = activeSources();
  var jobs = srcs.map(function (s) {
    var ad = SOURCES[s].adapter;
    /* 每家都只取第 1 页：分页不对齐，跨页合并没有意义 */
    return ad.search(kw, 1, size || PAGE_SIZE)
      .then(function (r) { return { src: s, ok: true, data: r }; })
      .catch(function (e) { return { src: s, ok: false, err: e }; });
  });

  return Promise.all(jobs).then(function (results) {
    var merged = [];
    var failed = [];
    var totalPages = 0;

    results.forEach(function (r) {
      if (!r.ok) {
        failed.push({ src: r.src, name: (SOURCES[r.src] && SOURCES[r.src].name) || r.src,
                      err: (r.err && r.err.message) || '失败' });
        return;
      }
      var items = (r.data.items || []).slice();
      items.forEach(function (it) {
        it._src = r.src;              /* 必须打标，渲染层靠它区分点击目标 */
        merged.push(it);
      });
      totalPages = Math.max(totalPages, r.data.totalPages || 0);
    });

    /* 有 hot 的按热度降序排前面，无 hot 的保持原序追加 */
    var withHot = [], noHot = [];
    merged.forEach(function (it) { (it.hot > 0 ? withHot : noHot).push(it); });
    withHot.sort(function (a, b) { return b.hot - a.hot; });
    merged = withHot.concat(noHot);

    return {
      items: merged,
      page: 1,
      totalPages: totalPages,
      hasNext: false,     /* 聚合模式不提供下一页 */
      failed: failed,
      aggregated: true
    };
  });
}