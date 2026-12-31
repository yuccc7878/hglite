/* ===================================================================
 * 源注册表 —— 多源统一入口
 *
 * 设计原则：
 *   1. 渲染层（cardHTML / openDetail / playEp）不感知源的存在，
 *      全部读取 adapter 输出的「归一化」结构。
 *   2. 每条线路 = { name, base, src, broken? }
 *      - src 相同视为同源不同线路，切线路不重置业务状态
 *      - src 不同必须重置（不同源数据不通用）
 *   3. 新增源 = 写一个 adapter 文件 + 在这里注册一行。
 * =================================================================== */

var SOURCES = {
  huangguo: {
    key: 'huangguo',
    name: '黄果',
    color: '#FF9A3C',
    base: 'https://huangguoai.io',
    /* 三条备用域名，自动降级（实测 2026-12：.io 可用，.com/.ai 被劫持） */
    bases: ['https://huangguodrama.io', 'https://huangguoai.io', 'https://huangguoai.com', 'https://f17d8.gcnvuvpqf.cc', 'https://xr6w.gcnvuvpqf.cc'],
    /* 封面图床，按尝试顺序排列，首个失败自动降级 */
    coverHosts: ['https://pic.hfdqcn.cn', 'https://pic.qnlycc.cn', 'https://pic.drleao.cn'],
    /* 分类：cate 为接口参数，name 为展示名 */
    channels: [
      { cate: 'ai-duanju', name: 'AI成人短剧', desc: '高能反转' },
      { cate: 'ai-manju', name: 'AI成人漫剧', desc: '国创漫剧' }
    ],
    sorts: [
      { key: 'hot', name: '热门' },
      { key: 'new', name: '最新' }
    ],
    hotWords: ['神瞳', '换脸', '母亲', '白洁', '漫剧', 'NTR', '人妻', '催眠', '姐姐', '魔改'],
    /* 列表通道：json | html */
    listType: 'json',
    /* 作品 id 规则 */
    idPattern: /^[1-9]\d*$/,
    adapter: null   /* 由 sources/huangguo.js 填充 */
  },

  /* ---------- 黄豆 ---------- */
  huangdou: {
    key: 'huangdou',
    name: '黄豆',
    color: '#FFC857',
    base: 'https://aihuangdou.com',
    coverHosts: ['https://pic.hfdqcn.cn', 'https://pic.qnlycc.cn', 'https://pic.drleao.cn'],
    /* 分类 key 必须是接口认的：duanju / dongman-sm / videos */
    channels: [
      { cate: 'duanju', name: 'AI短剧', desc: '高能反转' },
      { cate: 'manju',  name: 'AI漫剧', desc: '国创漫剧' },
      { cate: 'mogai',  name: 'AI魔改', desc: '魔改脑洞' }
    ],
    sorts: [
      { key: 'hot', name: '热门' },
      { key: 'new', name: '最新' },
      { key: 'score', name: '高分' },
      { key: 'collect', name: '收藏' }
    ],
    hotWords: ['总裁', '岳母', '母亲', '人妻', 'NTR', '催眠', '姐姐', '漫剧', '魔改', '重生'],
    listType: 'html',
    idPattern: /^[1-9]\d*$/,
    adapter: null   /* 由 sources/huangdou.js 填充 */
  },

  d91: {
    key: 'd91',
    name: '91短剧',
    color: '#E6C87A',
    base: 'https://91crdjai.com',
    coverHosts: ['https://pic.bnghgs.cn'],
    channels: [
      { cate: 'duanju',    name: '成人短剧', desc: 'AI 与真人' },
      { cate: 'manju',     name: '成人漫剧', desc: '国创漫剧' },
      { cate: 'zhenrenju', name: '真人剧',   desc: '实拍短剧' },
      { cate: 'shipin',    name: '成人视频', desc: '长视频' },
      { cate: 'manhua',    name: '成人漫画', desc: '图集阅读' },
      { cate: 'xiaoshuo',  name: '成人小说', desc: '文字阅读' }
    ],
    sorts: [
      { key: 'hot', name: '热门' },
      { key: 'new', name: '最新' }
    ],
    hotWords: ['神瞳', '换脸', '母亲', '白洁', '漫剧', 'NTR', '人妻', '催眠', '姐姐', '魔改'],
    listType: 'html',
    /* 91 的 id 是复合的：duanju/10813 */
    idPattern: /^(?:duanju|manju|zhenrenju|shipin|manhua|xiaoshuo)\/[1-9]\d*$/,
    adapter: null   /* 由 sources/d91.js 填充 */
  },

  /* 直播源：sources/live.js 里注册（合并 Stripchat + SOOP，6 个板块）。
     这里占位只为了让它出现在 SOURCES 键里，live.js 会整体覆盖。 */
  live: {
    key: 'live',
    name: '直播',
    color: '#FF6B9D',
    base: 'https://zh.stripchat.com',
    coverHosts: ['https://static-proxy.strpst.com', 'https://liveimg.sooplive.com'],
    channels: [],
    sorts: [{ key: 'hot', name: '人气' }],
    hotWords: [],
    listType: 'json',
    idPattern: /^(?:\d{6,12}|[A-Za-z0-9_]{1,64}\/[1-9]\d{0,11})$/,
    noSearch: true,
    adapter: null
  },

  /* KoreanBJ.club 录播（韩主播回放）。
     id 是站内 slug（URL 编码的韩文），含 % 和 - 下划线。 */
  kbjrec: {
    key: 'kbjrec',
    name: '韩B录屏',
    color: '#8D2738',
    base: 'https://ww1.koreanbj.club',
    coverHosts: ['https://ww1.koreanbj.club'],
    channels: [
      { cate: 'popular', name: '热门', desc: '最多观看' },
      { cate: 'latest',  name: '最新', desc: '最近更新' }
    ],
    sorts: [
      { key: 'popular', name: '热门' },
      { key: 'latest',  name: '最新' }
    ],
    hotWords: ['韩国', '主播', '录播'],
    listType: 'html',
    idPattern: /^[A-Za-z0-9%._~-]{1,220}$/,
    noSearch: true,
    adapter: null   /* 由 sources/koreanbj.js 填充 */
  }
};

/* 线路表：一个源可以有多条线路（备用域名） */
var LINES = [
  /* 黄果三条域名已合并为一个源：请求时自动按 io → com → ai 降级，不再手动选线路 */
  { name: '黄果',          base: 'https://huangguoai.io',  src: 'huangguo' },
  { name: '黄豆',          base: 'https://aihuangdou.com', src: 'huangdou' },
  { name: '91短剧',        base: 'https://91crdjai.com',   src: 'd91' },
  { name: '直播',          base: 'https://zh.stripchat.com', src: 'live' },
  { name: '韩B录屏',      base: 'https://ww1.koreanbj.club', src: 'kbjrec' }
];

/* 当前状态 */
var currentSource = 'huangguo';
var LINE_IDX = 0;

/* ---------- 工具 ---------- */

function srcConf(key) {
  return SOURCES[key || currentSource];
}

function lineSrc(idx) {
  return LINES[idx] ? LINES[idx].src : 'huangguo';
}

function lineBase(idx) {
  return LINES[idx] ? LINES[idx].base : SOURCES.huangguo.base;
}

/* 取当前源的 adapter */
function curAdapter() {
  var s = srcConf();
  if (!s || !s.adapter) throw new Error('源未就绪：' + currentSource);
  return s.adapter;
}

/* 从 localStorage 恢复状态；非法值一律回落默认。
   优先按 hg_src 恢复（LINES 表变更后下标会错位，如黄果三线合并）。 */
function restoreSourceState() {
  var src = localStorage.getItem('hg_src');
  if (src) {
    for (var k = 0; k < LINES.length; k++) {
      if (LINES[k].src === src && !LINES[k].broken) {
        LINE_IDX = k; currentSource = LINES[k].src; return k;
      }
    }
  }
  var li = parseInt(localStorage.getItem('hg_line') || '0', 10);
  if (!(li >= 0 && li < LINES.length)) li = 0;
  if (LINES[li].broken) {
    for (var i = 0; i < LINES.length; i++) {
      if (!LINES[i].broken && LINES[i].src === LINES[li].src) { li = i; break; }
    }
    if (LINES[li].broken) li = 0;
  }
  LINE_IDX = li;
  currentSource = LINES[li].src;
  return li;
}

/* 存储 key 加源前缀，避免三源作品 id 重号冲突 */
function skey(id) {
  return currentSource + ':' + id;
}

/* ---------- 归一化 ---------- */

/* 渲染层的 updateMore() 读 d.pagination.pages / .total / .page，
   所以适配器返回里统一补一份 pagination，保持向后兼容。 */
function normPager(page, totalPages, total) {
  return {
    page: page || 1,
    pages: totalPages || 1,
    total: total || null
  };
}

/* 统一 Item：卡片渲染只认这些字段 */
function normItem(raw, src) {
  if (!raw) return null;
  return {
    id: String(raw.id),
    title: raw.title || '',
    cover: raw.cover || '',
    score: typeof raw.score === 'number' ? raw.score : (parseFloat(raw.score) || null),
    hot: Number(raw.hot) || 0,
    episode_count: Number(raw.episode_count) || 0,
    is_finished: !!raw.is_finished,
    tags: raw.tags || [],
    _src: src || currentSource
  };
}

/* 统一 Detail */
function normDetail(raw, src) {
  if (!raw) return null;
  var eps = (raw.episodes || []).map(function (e, i) {
    /* 兼容 {ep_num} / {n} / 纯数字 */
    var n = (e && (e.ep_num != null ? e.ep_num : e.n)) != null ? (e.ep_num != null ? e.ep_num : e.n) : (i + 1);
    return { ep_num: Number(n) };
  });
  var counts = raw.counts || {
    hot: raw.hot, like: raw.like_count, collect: raw.collect_count
  };
  return {
    id: String(raw.id),
    title: raw.title || '',
    cover: raw.cover || '',
    description: raw.description || '',
    score: typeof raw.score === 'number' ? raw.score : (parseFloat(raw.score) || null),
    is_finished: !!raw.is_finished,
    episode_count: Number(raw.episode_count) || eps.length,
    episodes: eps,
    tags: raw.tags || [],
    counts: counts,
    _src: src || currentSource
  };
}

/* ===================================================================
 * 统一 API（渲染层调这里，不直接碰 adapter）
 *
 * 详情/播放必须按「作品所属的源」路由，不能一律用当前源：
 * 聚合搜索结果里混着三个源的作品，在黄豆源下点 91 的结果，
 * 若仍用当前源 adapter 就会拼出 /drama/duanju/12182/ 这种错路径返回 404。
 * =================================================================== */

/* 当前正在看的作品属于哪个源（由 openDetail 写入） */
var detailSource = null;

/* ---------- 按天缓存 ----------
 * 91 源有很大部分请求走 CF Worker（免费 10 万/天）。
 * 列表/详情内容当天内基本不变（实测同一个 fragment 连拉 md5 完全一致），
 * 所以按「天」缓存：当天首次拉取后，后续当天内命中缓存直接返回，
 * 次日（按本地日期）自动失效重新拉。
 *
 * 不缓存的东西：
 *   - play 播放地址：带 auth_key 时效，缓存会过期播不了
 *   - search 搜索：关键词每次不同，缓存意义不大
 *
 * 存储：既放内存（dayCache）也放 localStorage（重启 App 保留），
 * 空间不够（QuotaExceeded）就只存内存。
 */
var DAY_CACHE_KEY = 'hg_day_cache';
var dayCache = {};          /* key -> { d: '2026-12-23', v: data } */
var dayCacheDirty = false;

function todayStamp() {
  var d = new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

/* 启动检测：比较缓存里记录的日期和今天。
   要求（用户 2026-12-23）：
   - 如果上次打开与本次日期隔天了 → 自动清掉全部缓存，重新获取
   - 如果还是当天 → 直接用旧缓存
   实现：localStorage 另存上次日期 hg_cache_day；不一致就整个 removeItem */
var DAY_STAMP_KEY = 'hg_cache_day';

(function loadDayCache() {
  var today = todayStamp();
  try {
    var lastDay = localStorage.getItem(DAY_STAMP_KEY);

    /* 跨天：整块清掉（含上次的 day cache） */
    if (lastDay && lastDay !== today) {
      localStorage.removeItem(DAY_CACHE_KEY);
      localStorage.removeItem(DAY_STAMP_KEY);
      return;
    }

    /* 同日：恢复缓存 */
    var raw = localStorage.getItem(DAY_CACHE_KEY);
    if (raw) {
      var json = JSON.parse(raw);
      Object.keys(json || {}).forEach(function (k) {
        var e = json[k];
        if (e && e.d === today) dayCache[k] = e;
      });
    }
    if (!lastDay) localStorage.setItem(DAY_STAMP_KEY, today);
  } catch (e) { /* 坏数据忽略 */ }
})();

function saveDayCache() {
  if (!dayCacheDirty) return;
  dayCacheDirty = false;
  try {
    localStorage.setItem(DAY_CACHE_KEY, JSON.stringify(dayCache));
    localStorage.setItem(DAY_STAMP_KEY, todayStamp());
  } catch (e) { /* 超配额：保留内存缓存即可 */ }
}

/* 包装：当天命中直接返回，否则请求并写入缓存 */
function dayCached(srcKey, key, fetcher) {
  var k = srcKey + '|' + key;
  var today = todayStamp();
  var e = dayCache[k];
  if (e && e.d === today) return Promise.resolve(e.v);
  return fetcher().then(function (v) {
    dayCache[k] = { d: today, v: v };
    dayCacheDirty = true;
    saveDayCache();
    return v;
  });
}

/* ================== 直连优先，CF 中转兜底 ==================
 * 背景：黄果 / 黄豆 / 91 的域名可能被运营商 DNS/SNI 劫持（返回反诈页），
 *       或被防火长城阻断（fetch reject / SSL 失败）。
 *       而 CF Worker 在境外，能正常访问。
 *
 * 策略：先试直连，判定「失败」就改走 CF。
 *   「失败」包括：
 *     1. fetch reject（网络错误 / 证书 / 超时）
 *     2. HTTP 非 2xx
 *     3. HTTP 200 但是反诈页（页面里含「反诈中心」字样）
 *     4. 内容不是预期格式（可选，调用方传 validator）
 *
 * CF 中转路径约定：
 *   https://yuccc.xyz/hg/<key>/<原路径>     key = 91 | huangguo | huangdou
 * Worker 会把 /hg/<key>/xxx 转发到对应源站。
 */
var CF_BASE = 'https://yuccc.xyz/hg';

/* 判定是 Cloudflare 的拦截页（目标站 WAF 挡 Worker 出口 IP 时常见） */
function isCfBlocked(text) {
  if (!text) return false;
  return text.indexOf('Attention Required! | Cloudflare') >= 0 ||
         text.indexOf('Sorry, you have been blocked') >= 0 ||
         (text.indexOf('cloudflare') >= 0 && text.indexOf('Ray ID') >= 0 && text.length < 8000);
}

/* 判定一段响应文本看起来是不是运营商反诈页 */
function isAntiFraud(text) {
  if (!text) return false;
  return text.indexOf('反诈中心') >= 0 || text.indexOf('反诈') >= 0 && text.length < 20000;
}

/* 通用请求封装：多 base 依次尝试 → 全部失败再切 CF 中转
 *   key      : CF 里的源标识（'huangguo' / 'huangdou' / '91'）
 *   base     : 直连用的 base，或 base 数组（黄果三条域名：io → com → ai）
 *   path     : 接口路径（以 / 开头）
 *   opt      : { method, headers, body }
 *   check    : 可选校验函数 (status, text) => boolean；false 就视为失败
 * 返回：{ resp, text, via }  via = 'direct' | 'cf'
 */
/* 单次请求超时（毫秒）。被劫持的域名会挂到系统默认超时（十几秒），
   必须自己掐掉，否则首页三个请求会串行等很久。 */
var REQ_TIMEOUT_MS = 2500;

/* 记住每个源上次成功的链路（'direct:<base>' 或 'cf'），下次优先走它，
   避免每次都对已挂的域名重试一遍。内存级，重启后重新探测。 */
var _viaMemo = {};
/* 同一源正在探测时，其他并发请求先等它出结果，避免首页 3 个接口各自并发探测 3 个域名 */
var _probing = {};

function timeoutFetch(url, init, ms) {
  if (typeof AbortController === 'undefined') return fetch(url, init);
  var ctrl = new AbortController();
  var timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms || REQ_TIMEOUT_MS);
  var opt2 = {};
  for (var k in init) if (Object.prototype.hasOwnProperty.call(init, k)) opt2[k] = init[k];
  opt2.signal = ctrl.signal;
  return fetch(url, opt2).then(function (r) {
    clearTimeout(timer);
    return r;
  }).catch(function (e) {
    clearTimeout(timer);
    throw e;
  });
}

function fetchWithCfFallback(key, base, path, opt, check) {
  opt = opt || {};
  var method = opt.method || 'GET';
  var headers = opt.headers || {};
  var bases = Array.isArray(base) ? base.slice() : [base];
  var timeoutMs = opt.timeoutMs || REQ_TIMEOUT_MS;

  function attempt(urlBase, tag, toMs) {
    var h = {};
    for (var k in headers) if (Object.prototype.hasOwnProperty.call(headers, k)) h[k] = headers[k];
    var init = { method: method, headers: h };
    if (opt.body !== undefined && opt.body !== null) init.body = opt.body;

    return timeoutFetch(urlBase + path, init, toMs || timeoutMs).then(function (r) {
      return r.text().then(function (text) {
        /* 判定失败：非 2xx / 反诈页 / 校验不过 */
        var bad = !r.ok || isAntiFraud(text) || isCfBlocked(text);
        if (!bad && typeof check === 'function') bad = !check(r.status, text);
        if (bad) {
          var err = new Error(tag + '_failed');
          err.cfBlocked = (tag === 'cf') && isCfBlocked(text);
          throw err;
        }
        return { resp: r, text: text, via: tag, base: urlBase };
      });
    });
  }

  /* memo 按「源 + 方法」分：GET 可能 CF 正常，POST playback 却被 WAF 拦，不能共用 */
  var mkey = key + '|' + method;

  /* 记忆命中：直接走上次成功的那条，失败再回退到完整探测 */
  var memo = _viaMemo[mkey];
  var prefer = null;
  if (memo === 'cf') {
    prefer = attempt(CF_BASE + '/' + key, 'cf');
  } else if (memo && memo.indexOf('direct:') === 0) {
    var mb = memo.slice(7);
    if (bases.indexOf(mb) >= 0) prefer = attempt(mb, 'direct');
  }

  function probeAll(looseMs) {
    var to = looseMs || timeoutMs;
    /* 直连：对 bases 并发探测，取最先通过校验的那个（黄果三条域名） */
    if (bases.length === 1) {
      return attempt(bases[0], 'direct', to).then(function (res) {
        _viaMemo[mkey] = 'direct:' + bases[0];
        return res;
      }).catch(function () {
        return attempt(CF_BASE + '/' + key, 'cf', to).then(function (res) {
          _viaMemo[mkey] = 'cf';
          return res;
        }).catch(function (e) {
          /* CF 被目标站 WAF 拦：直连可能是被 2.5s 超时误杀，放宽到 8s 再试一次 */
          if (e && e.cfBlocked) return attempt(bases[0], 'direct', 8000);
          throw e;
        });
      });
    }
    function race(innerMs) {
      return new Promise(function (resolve, reject) {
        var pending = bases.length, failed = [];
        bases.forEach(function (b) {
          attempt(b, 'direct', innerMs).then(function (res) {
            if (res && res.__won) return;
            res.__won = true; resolve(res);
          }, function (e) {
            failed.push(b);
            if (failed.length === bases.length) reject(new Error('all direct failed'));
          });
        });
      });
    }
    return race().then(function (res) {
      _viaMemo[mkey] = 'direct:' + (res.base || bases[0]);
      return res;
    }).catch(function () {
      return attempt(CF_BASE + '/' + key, 'cf').then(function (res) {
        _viaMemo[mkey] = 'cf';
        return res;
      }).catch(function (e) {
        if (e && e.cfBlocked) {
          /* 放宽超时重试直连 */
          return race(8000);
        }
        throw e;
      });
    });
  }

  if (prefer) {
    return prefer.catch(function (e) {
      /* 命中的链路挂了（尤其是 cf 被 WAF 挡）：清掉记忆重新探测 */
      delete _viaMemo[mkey];
      return probeAll();
    });
  }

  /* 已有同源探测进行中：等它出结果后直接用它的链路 */
  if (_probing[mkey]) {
    return _probing[mkey].then(function () {
      var m2 = _viaMemo[mkey];
      if (m2 === 'cf') return attempt(CF_BASE + '/' + key, 'cf');
      if (m2 && m2.indexOf('direct:') === 0) {
        var b2 = m2.slice(7);
        if (bases.indexOf(b2) >= 0) return attempt(b2, 'direct');
      }
      return probeAll();
    }, function () { return probeAll(); });
  }

  var pr = probeAll().catch(function (e) {
    /* 直连与 CF 都失败：把原因讲清楚 */
    if (e && e.cfBlocked) throw new Error('直连被阻，CF 中转被目标站拦截（WAF）');
    throw e;
  });
  _probing[mkey] = pr.then(function () { delete _probing[mkey]; }, function () { delete _probing[mkey]; });
  return pr;
}

var api = {
  feed: function (p, s) {
    return dayCached(currentSource, 'feed|' + p + '|' + s, function () {
      return curAdapter().list({ page: p, size: s });
    });
  },
  home: function () {
    return dayCached(currentSource, 'home', function () { return curAdapter().home(); });
  },
  category: function (c, p, s) {
    return dayCached(currentSource, 'cate|' + c + '|' + p + '|' + s, function () {
      return curAdapter().list({ channel: c, page: p, size: s });
    });
  },
  rank: function (k) {
    return dayCached(currentSource, 'rank|' + k, function () { return curAdapter().rank(k); });
  },
  search: function (q, p, s) { return searchAll(q, p, s); },

  /* id 可带源前缀，或显式传 src */
  video: function (id, src) {
    var s = src || detailSource || currentSource;
    var ad = (SOURCES[s] && SOURCES[s].adapter) || curAdapter();
    return dayCached(s, 'detail|' + id, function () { return ad.detail(id); });
  },
  /* 播放不缓存：auth_key 有短时效 */
  play: function (id, ep, src) {
    var s = src || detailSource || currentSource;
    var ad = (SOURCES[s] && SOURCES[s].adapter) || curAdapter();
    return ad.playback(id, ep);
  },

  /* 漫画 / 小说阅读（不缓存：页内图片带签名的 auth_key） */
  read: function (id, ep, src) {
    var s = src || detailSource || currentSource;
    var ad = (SOURCES[s] && SOURCES[s].adapter) || curAdapter();
    if (!ad.reader) return Promise.reject(new Error('该源不支持阅读'));
    return ad.reader(id, ep);
  }
};
