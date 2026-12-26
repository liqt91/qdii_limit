/**
 * 数据加载与装配。
 *
 * 三层来源，优先级从高到低：
 *   1. 静态站 ndx-bundle.json（wx.request 直连，refresh.yml 每天 08:07/12:07/16:07 更新）
 *   2. 本地缓存（storage，上次成功拿到的，12 小时内直接用）
 *   3. 包内 data/bundle.js（构建期打包的兜底，断网/线上失败时也能看）
 *
 * 2026-12-22 去云化：不再使用 wx.cloud / 云函数 notify(action=bundle)，
 * 数据主路径改为直连静态站（需在 mp 后台把 https://qdii.liqt91.top 配进 request 合法域名）。
 *
 * 装配（assemble）把原始 bundle 变成页面直接能渲染的结构，口径与网页版一致：
 *   - 分组：company + baseName + currency
 *   - 首屏开门家数：组内任一份额可买即算开门
 *   - 家族卡状态：可买/不可买混合 → 部分可投（PARTIAL），与网页版 FamilyCard 同口径
 *   - 家族额度：可买份额的单日上限之和；含「额度未公布」的可买份额时用 ≈ 标注
 *   - 家族热力：合并组内各份额的历史，任一可买即当日开门，额度取当日家族合计
 */
const config = require('../config.js');
const fmt = require('./format.js');

/* 家族顺序：两指数共用公司拼音序，避免抓取名录顺序决定页面顺序。
   不用 localeCompare：不同手机 ICU/系统语言可能给出不同中文排序。
   新增公司需补进此表；未登记公司稳定排在已登记公司之后。 */
const COMPANY_ORDER = [
  '宝盈', '博时', '大成', '广发', '国泰', '华安', '华泰柏瑞', '华夏', '汇添富',
  '嘉实', '建信', '摩根', '南方', '天弘', '万家', '易方达', '招商',
];

/* ── 数据来源标记 ────────────────────────────────────────────
   页面首屏显示「数据来源：线上 / 本地缓存 / 包内兜底」。
     · 线上      → wx.request 直连静态站成功
     · 本地缓存  → 拉取失败，用设备上上次成功的缓存（带失败短因）
     · 包内兜底  → 拉取失败且无缓存，用随包发布的数据（带失败短因）
   reason 只对失败态赋值，成功时清空；读源统一走 getSource()，别在页面里
   另存一份状态——两个页面共享同一份加载链，重复记账必然对不上。
   ------------------------------------------------------------ */
var SOURCE_LABEL = {
  online: '线上',
  cache: '本地缓存',
  bundled: '包内兜底',
};
var sourceState = { source: '', reason: '' };

function setSource(source, reason) {
  sourceState.source = source;
  sourceState.reason = reason || '';
}

function getSource() {
  return { source: sourceState.source, reason: sourceState.reason, label: SOURCE_LABEL[sourceState.source] || '' };
}

/** 把 wx.request 的 errMsg 压成一眼能读的短因，不把整串英文错误抛给用户 */
function shortReason(errMsg) {
  var s = String(errMsg || '');
  if (/not in domain list|url not in domain/i.test(s)) return '域名未放行';
  if (/timeout|timed out/i.test(s)) return '超时';
  if (/ssl|certificate/i.test(s)) return '证书错误';
  return '网络失败';
}

/* ── 原始数据 ─────────────────────────────────────────────── */

function readBundled() {
  try {
    // 包内兜底数据（由 scripts/mp-sync.mjs 生成）。
    // ★ 必须是 .js 模块：微信 require 不认 .json，发布编译会报
    //   "Couldn't resolve the Js file"。bundle.js = module.exports = <bundle.json>。
    return require('../data/bundle.js');
  } catch (e) {
    return null;
  }
}

function readCache() {
  try {
    const c = wx.getStorageSync(config.CACHE_KEY);
    if (!c || !c.bundle) return null;
    const ageH = (Date.now() - c.savedAt) / 3600000;
    if (ageH > config.CACHE_MAX_AGE_H) return null;
    return c.bundle;
  } catch (e) {
    return null;
  }
}

function writeCache(bundle) {
  try {
    wx.setStorageSync(config.CACHE_KEY, { savedAt: Date.now(), bundle: bundle });
  } catch (e) {
    /* 缓存写失败不影响主流程 */
  }
}

/* ── 线上静态 JSON ─────────────────────────────────────────── */

/** res.data 在基础库里可能是对象也可能是字符串，统一成 bundle 对象 */
function parseBundle(data) {
  if (!data) return null;
  if (typeof data === 'object') return data.shares ? data : null;
  try {
    const obj = JSON.parse(data);
    return obj && obj.shares ? obj : null;
  } catch (e) {
    return null;
  }
}

/**
 * 从静态站拉最新 bundle。
 * 未配合法域名 / 网络失败 / 内容不合法 → 返回 null，调用方回落到缓存与包内数据。
 * 加时间戳查询参数绕开 CDN/本地对 URL 的缓存，保证「打开即新数据」。
 */
function fetchRemote() {
  return new Promise(function (resolve) {
    if (!config.API_BUNDLE) {
      resolve(null);
      return;
    }
    wx.request({
      url: config.API_BUNDLE,
      data: { t: Date.now() },
      method: 'GET',
      dataType: 'json',
      success: function (res) {
        if (res.statusCode !== 200) {
          setSource(sourceState.source || 'bundled', 'HTTP ' + res.statusCode);
          resolve(null);
          return;
        }
        const bundle = parseBundle(res.data);
        if (!bundle) {
          setSource(sourceState.source || 'bundled', '数据无效');
          resolve(null);
          return;
        }
        setSource('online', '');
        writeCache(bundle);
        resolve(bundle);
      },
      fail: function (err) {
        setSource(sourceState.source || 'bundled', shortReason(err && err.errMsg));
        resolve(null);
      },
    });
  });
}

/** 拉最新：直连静态站（失败由调用方回落到缓存与包内数据） */
function fetchLatest() {
  return fetchRemote();
}

/** 缓存优先的加载：先给缓存（能立刻渲染），再给线上最新 */
function loadCached() {
  return new Promise(function (resolve) {
    const c = readCache();
    if (c) {
      setSource('cache', sourceState.reason);
      resolve(c);
      return;
    }
    const b = readBundled();
    setSource('bundled', sourceState.reason);
    resolve(b);
  });
}

/* ── 装配 ─────────────────────────────────────────────────── */

function isBuyable(status) {
  return status === 'LIMITED' || status === 'OPEN';
}

/** 家族状态摘要：与网页版 FamilyCard 同口径 */
function familyStatus(shares) {
  var buyable = 0;
  var stopped = 0;
  var closed = 0;
  var unknown = 0;
  var hasOpen = false;
  for (var i = 0; i < shares.length; i++) {
    var s = shares[i].status;
    if (isBuyable(s)) {
      buyable++;
      if (s === 'OPEN') hasOpen = true;
    } else if (s === 'STOPPED') stopped++;
    else if (s === 'CLOSED') closed++;
    else if (s === 'UNKNOWN') unknown++;
  }
  var nonBuyable = stopped + closed + unknown;
  if (buyable > 0 && nonBuyable > 0) return 'PARTIAL';
  if (buyable > 0) return hasOpen ? 'OPEN' : 'LIMITED';
  if (closed > 0) return 'CLOSED';
  if (unknown > 0) return 'UNKNOWN';
  return 'STOPPED';
}

var FAM_LABEL = {
  OPEN: '开放申购',
  LIMITED: '限额申购',
  STOPPED: '暂停申购',
  CLOSED: '封闭期',
  UNKNOWN: '额度未公布',
  PARTIAL: '部分可投',
};

function famLabel(s) {
  return FAM_LABEL[s] || '';
}

function famCls(s) {
  if (s === 'STOPPED') return 'tag-stop';
  if (s === 'CLOSED') return 'tag-closed';
  if (s === 'UNKNOWN') return 'tag-unknown';
  // 限额与部分可投同色（橄榄＝热力条那一支），与网页 FamilyCard 同口径。
  // 2026-10-26 之前 LIMITED 走 tag-ok（松绿），一张卡里会出现松绿标签 + 橄榄热力两支行。
  if (s === 'LIMITED') return 'tag-limit';
  if (s === 'PARTIAL') return 'tag-partial';
  return 'tag-ok';
}

/** 普通代销家族额度：特殊渠道另列；公告明确合并计算的 pool 只算一次。 */
function familyTotal(shares) {
  var total = 0;
  var missing = false;
  var pools = {};
  for (var i = 0; i < shares.length; i++) {
    var s = shares[i];
    if ((s.channel || 'agency') !== 'agency' || !isBuyable(s.status)) continue;
    if (s.limit === null || s.limit === undefined) {
      missing = true;
      continue;
    }
    if (s.limitPool && pools[s.limitPool]) continue;
    if (s.limitPool) pools[s.limitPool] = true;
    total += s.limit;
  }
  return { total: total, missing: missing };
}

/** 家族 21 天热力：任一可买即当日开门，额度取当日家族合计 */
function familyHistory(shares, n) {
  var byDate = {};
  var order = [];
  for (var i = 0; i < shares.length; i++) {
    var hist = shares[i].history || [];
    for (var j = 0; j < hist.length; j++) {
      var d = hist[j].d;
      if (!byDate[d]) {
        byDate[d] = [];
        order.push(d);
      }
      byDate[d].push(hist[j]);
    }
  }
  order.sort();
  var out = order.slice(-n);
  return out.map(function (d) {
    var entries = byDate[d];
    var open = entries.filter(function (e) {
      return isBuyable(e.s);
    });
    var closed = entries.find(function (e) {
      return e.s === 'CLOSED';
    });
    var unknown = entries.find(function (e) {
      return e.s === 'UNKNOWN';
    });
    var status = open.length
      ? 'LIMITED'
      : closed
        ? 'CLOSED'
        : unknown
          ? 'UNKNOWN'
          : 'STOPPED';
    var sum = 0;
    for (var k = 0; k < open.length; k++) sum += open[k].l || 0;
    return { d: d, s: status, l: open.length && sum > 0 ? sum : null };
  });
}

/** 变化分类：与网页版 classifyChange 同规则 */
function classifyChange(from, to) {
  var fromBuy = isBuyable(from.s);
  var toBuy = isBuyable(to.s);
  if (to.s === 'UNKNOWN' && from.s !== 'UNKNOWN') return 'unknown';
  if (!fromBuy && toBuy) return 'opened';
  if (fromBuy && !toBuy) return 'stopped';
  if (fromBuy && toBuy) {
    if (from.l === null && to.l !== null) return 'limit-set';
    if (from.l !== null && to.l === null) return 'limit-clear';
    if (from.l !== null && to.l !== null && from.l !== to.l) {
      return to.l > from.l ? 'limit-up' : 'limit-down';
    }
  }
  return 'other';
}

/** 仅作日历缺省时的兜底：今天是 A 股交易日吗（周末 + 法定休市） */
function isTradingDay(date, holidays) {
  var dow = fmt.dowOf(date);
  if (dow === 0 || dow === 6) return false;
  return !(holidays && holidays.indexOf(date) >= 0);
}

/** 日历条目的休市大字：与网页版 headlineForDay / 推送文案逐字一致 */
function headlineForCal(cal) {
  if (!cal || !cal.s) return '今日休市（非交易日）';
  if (cal.s === 'TRADING') return '';
  if (cal.s === 'US_CLOSED') return '今晚美股休市（' + (cal.uh || cal.ur) + '）';
  if (cal.s === 'UNKNOWN') return '日历数据缺失（不猜今天开不开）';
  var reason = cal.s === 'BOTH_CLOSED'
    ? cal.cr === cal.ur ? cal.cr : cal.cr + '；美股' + cal.ur
    : cal.cr;
  return '今日休市（' + reason + '）';
}

function offReasonForCal(cal) {
  if (!cal || !cal.s) return null;
  if (cal.s === 'US_CLOSED') return cal.uh ? '美国·' + cal.uh : '美股休市';
  if (cal.s === 'CN_CLOSED' || cal.s === 'BOTH_CLOSED') return cal.cr || null;
  if (cal.s === 'UNKNOWN') return '日历未覆盖';
  return null;
}

function closedNoteForCal(cal) {
  if (!cal || !cal.s) return '';
  if (cal.s === 'US_CLOSED') return 'QDII 按境外收盘估值，今日申购普遍暂停，净值顺延至下一交易日。';
  if (cal.s === 'UNKNOWN') return '日历覆盖不足，无法确定今天是否可申购。';
  return '';
}

/**
 * 装配：原始 bundle → 页面用的结构。
 * 装配放在客户端做（而不是在抓取脚本里算好），是为了让「今天休市吗」「数据过期了吗」
 * 这类判断跟着设备当前日期走——静态站靠客户端脚本做同一件事。
 */
function assemble(raw, indexKey) {
  if (!raw || !raw.shares || !raw.shares.length) return null;
  // 一份 bundle 装两个指数，按 indexKey 过滤后再算首屏、分组与变化。
  // 不传 indexKey = 纳指（历史默认，兼容关于页/门禁的调用）。
  var boardKey = indexKey || '纳斯达克100';
  var allShares = raw.shares.filter(function (s) {
    return s.indexKey === boardKey;
  });
  if (!allShares.length) return null;

  var today = fmt.todayCST();
  var holidays = raw.holidays || [];
  var cal = raw.calendar && raw.calendar[today] ? raw.calendar[today] : null;
  // 日历在 bundle 里已经给全了五态：两市同开才算可申购；美股休市日不报「今天可投」。
  // 只有 bundle 太旧、日历覆盖不到今天时才退回 A 股单市场口径。
  var dayState = cal ? cal.s : (isTradingDay(today, holidays) ? 'TRADING' : 'UNKNOWN');
  var trading = dayState === 'TRADING';
  var snapDate = raw.snapDate || today;
  var stale = trading && snapDate !== today;

  // 分组
  var map = {};
  var order = [];
  for (var i = 0; i < allShares.length; i++) {
    var s = allShares[i];
    var key = s.company + '|' + s.baseName + '|' + s.currency;
    if (!map[key]) {
      map[key] = { key: key, company: s.company, baseName: s.baseName, currency: s.currency, shares: [] };
      order.push(key);
    }
    map[key].shares.push(s);
  }
  var groups = order.map(function (k) {
    return map[k];
  });
  groups.sort(function (a, b) {
    var ai = COMPANY_ORDER.indexOf(a.company);
    var bi = COMPANY_ORDER.indexOf(b.company);
    ai = ai < 0 ? COMPANY_ORDER.length : ai;
    bi = bi < 0 ? COMPANY_ORDER.length : bi;
    if (ai !== bi) return ai - bi;
    if (a.company !== b.company) return a.company < b.company ? -1 : 1;
    if (a.baseName !== b.baseName) return a.baseName < b.baseName ? -1 : 1;
    return a.currency === b.currency ? 0 : a.currency === 'USD' ? 1 : -1;
  });
  for (var gi = 0; gi < groups.length; gi++) {
    groups[gi].shares.sort(function (a, b) {
      return fmt.classRank(a.cls) - fmt.classRank(b.cls);
    });
  }

  // 家族卡
  function buildFamily(g, no) {
    var poolCounts = {};
    for (var pi = 0; pi < g.shares.length; pi++) {
      var pool = g.shares[pi].limitPool;
      if (pool) poolCounts[pool] = (poolCounts[pool] || 0) + 1;
    }
    function viewShare(s) {
      var status = s.channelStatus || s.status;
      var limit = s.channelLimit !== undefined ? s.channelLimit : s.limit;
      var buy = isBuyable(status);
      return {
        code: s.code,
        cls: s.cls,
        name: s.name,
        status: status,
        limit: limit,
        limitText: limit === null || limit === undefined ? '未公布' : limit + '元',
        missing: s.channelLimitMissing === true,
        statusLabel: fmt.STATUS_LABEL[status] || '',
        statusShort: fmt.STATUS_SHORT[status] || '',
        feeText: typeof s.annualFee === 'number' ? s.annualFee.toFixed(2) + '%' : '—',
        amountText: buy ? (limit === null || limit === undefined ? '待核验' : String(limit)) : '—',
        amountClass: buy ? (limit === null || limit === undefined ? 'is-warn' : '') : 'is-off',
        channel: s.channel || 'agency',
        channelLabel: s.channelLabel || '代销',
        limitPool: s.limitPool || null,
        limitPoolLabel: s.limitPoolLabel || null,
        shared: !!(s.limitPool && poolCounts[s.limitPool] > 1),
        channelNote: s.channelNote || null,
      };
    }
    var allView = g.shares.map(viewShare);
    var shares = allView.filter(function (s) { return s.channel === 'agency'; });
    var specialShares = allView.filter(function (s) { return s.channel !== 'agency'; });
    var st = familyStatus(shares);
    var tt = familyTotal(shares);
    var hist = familyHistory(g.shares, 21);
    var tracked = g.shares.find(function (s) { return typeof s.trackingError === 'number'; });
    var seenSpecialPools = {};
    var familyPoolNotes = [];
    for (var ai = 0; ai < allView.length; ai++) {
      var av = allView[ai];
      if (!av.shared || !av.limitPool || seenSpecialPools[av.limitPool]) continue;
      seenSpecialPools[av.limitPool] = true;
      var members = allView.filter(function (x) { return x.limitPool === av.limitPool; }).map(function (x) { return x.cls; }).join('');
      familyPoolNotes.push(members + '共用' + (av.limit !== null && av.limit !== undefined ? av.limit + '元' : ''));
    }
    return {
      no: ('0' + no).slice(-2),
      key: g.key,
      name: g.company + g.baseName + (g.currency === 'USD' ? '美元' : ''),
      // 与网页 FundTable 一致：列表只显示公司名，指数名已由整页上下文交代。
      displayName: g.company + (g.currency === 'USD' ? '美元' : ''),
      currency: g.currency,
      status: st,
      statusLabel: famLabel(st),
      statusClass: famCls(st),
      total: tt.total,
      totalText: tt.total > 0 ? (tt.missing ? '≈' : '') + fmt.money(tt.total) : tt.missing ? '待核验' : '',
      totalUnit: tt.total > 0 ? '元' : '',
      hasMissing: tt.missing,
      trackingText: tracked ? tracked.trackingError.toFixed(2) + '%' : '—',
      shares: shares,
      specialShares: specialShares,
      specialCount: specialShares.length,
      familyLimitNote: familyPoolNotes.join('；'),
      specialExpanded: false,
      heat: hist.map(function (d) {
        return { kind: fmt.heatKind(d.s, d.l), tip: fmt.prettyDate(d.d) + ' ' + heatTip(d) };
      }),
      heatFrom: hist.length ? hist[0].d : '',
      heatTo: hist.length ? hist[hist.length - 1].d : '',
    };
  }

  function heatTip(d) {
    var dayCal = raw.calendar && raw.calendar[d.d];
    if (dayCal && dayCal.s === 'US_CLOSED') {
      return isBuyable(d.s) ? '美股休市·平台预放节后额度，当日不可申购' : '美股休市（' + (dayCal.uh || dayCal.ur) + '）';
    }
    if (isBuyable(d.s)) {
      return d.l === null ? '可申购，额度未公布' : d.l + '元';
    }
    if (d.s === 'CLOSED') return '封闭期';
    if (d.s === 'UNKNOWN') return '状态未公布';
    return '暂停申购';
  }

  var cnyFamilies = [];
  var usdFamilies = [];
  for (var g2 = 0; g2 < groups.length; g2++) {
    if (groups[g2].currency === 'USD') usdFamilies.push(buildFamily(groups[g2], usdFamilies.length + 1));
    else cnyFamilies.push(buildFamily(groups[g2], cnyFamilies.length + 1));
  }

  // 首屏：开门家数 = 组内任一份额可买；总额 = 可买份额上限之和
  var opened = 0;
  var total = 0;
  for (var c = 0; c < cnyFamilies.length; c++) {
    var fam = cnyFamilies[c];
    var any = fam.shares.some(function (x) {
      return isBuyable(x.status);
    });
    if (any) {
      opened++;
      var pools = {};
      for (var t = 0; t < fam.shares.length; t++) {
        var sh = fam.shares[t];
        if (!isBuyable(sh.status) || sh.limit === null || sh.limit === undefined) continue;
        if (sh.limitPool && pools[sh.limitPool]) continue;
        if (sh.limitPool) pools[sh.limitPool] = true;
        total += sh.limit;
      }
    }
  }

  // 今日变化：与上一交易日比较
  var changes = [];
  var prevDate = raw.prevDate || null;
  if (prevDate) {
    for (var ci = 0; ci < cnyFamilies.length; ci++) {
      for (var si = 0; si < cnyFamilies[ci].shares.length; si++) {
        var share = cnyFamilies[ci].shares[si];
        var full = null;
        for (var fi = 0; fi < allShares.length; fi++) {
          if (allShares[fi].code === share.code) {
            full = allShares[fi];
            break;
          }
        }
        if (!full || !full.history || full.history.length < 2) continue;
        var to = full.history[full.history.length - 1];
        var from = full.history[full.history.length - 2];
        var kind = classifyChange(from, to);
        if (kind === 'other') continue;
        var ann = null;
        if (raw.announcements && raw.announcements[share.code]) {
          for (var ai = 0; ai < raw.announcements[share.code].length; ai++) {
            var a = raw.announcements[share.code][ai];
            if (a.date >= fmt.shiftDate(snapDate, -3)) {
              ann = a;
              break;
            }
          }
        }
        changes.push({
          code: share.code,
          name: share.name,
          kind: kind,
          fromStatus: from.s,
          toStatus: to.s,
          fromLimit: from.l,
          toLimit: to.l,
          fromText: sideText(from.s, from.l),
          toText: sideText(to.s, to.l),
          ann: ann ? { action: ann.action, title: ann.title, date: ann.date } : null,
        });
      }
    }
    changes.sort(function (x, y) {
      var orderMap = {
        opened: 0, stopped: 1, 'limit-up': 2, 'limit-down': 3,
        'limit-set': 4, 'limit-clear': 5, unknown: 6, other: 7,
      };
      return (orderMap[x.kind] || 7) - (orderMap[y.kind] || 7);
    });
  }

  function sideText(status, limit) {
    if (status === 'LIMITED' && limit !== null && limit !== undefined) return '限 ' + limit + ' 元';
    return fmt.STATUS_SHORT[status] || '';
  }

  var openedCount = changes.filter(function (x) {
    return x.kind === 'opened';
  }).length;
  var stoppedCount = changes.filter(function (x) {
    return x.kind === 'stopped';
  }).length;
  var limitCount = changes.filter(function (x) {
    return x.kind.indexOf('limit') === 0;
  }).length;

  var parts = [];
  if (openedCount) parts.push(openedCount + ' 只开门');
  if (stoppedCount) parts.push(stoppedCount + ' 只暂停');
  if (limitCount) parts.push(limitCount + ' 只调额度');
  var verdict = parts.length ? parts.join('，') : '没有变化';

  // 首屏结论句：可申购日以「今天」开头；数据未更新时直说待更新；休市日写明休市与原因
  var headline;
  if (stale) {
    headline = '今日数据尚未更新（展示 ' + fmt.mdLabel(snapDate) + ' 快照）';
  } else if (!trading) {
    headline = headlineForCal(cal);
  } else if (opened === 0) {
    headline = '今天 ' + cnyFamilies.length + ' 家全部暂停';
  } else if (opened === cnyFamilies.length) {
    headline = '今天 ' + opened + ' 家全部开门，代销平台 ' + fmt.money(total) + '元可投';
  } else {
    headline = '今天 ' + opened + ' 家开门，代销平台 ' + fmt.money(total) + '元可投';
  }

  var updatedLabel = snapDate === today ? '今日' : fmt.mdLabel(snapDate);
  var summaryDelta = '';
  var closedNote = '';
  if (trading && prevDate) {
    summaryDelta = (stale ? '较 ' + fmt.mdLabel(prevDate) : '较上个交易日（' + prevDate + '）') + verdict + '。';
  } else if (!trading) {
    closedNote = closedNoteForCal(cal);
    if (snapDate) {
      summaryDelta = '最近可申购交易日（' + snapDate + '）' + opened + ' 家开门 · 代销平台 ' + fmt.money(total) + ' 元可投。';
    }
  }

  // 数据新鲜度分档：与网页版 IndexBoard 的三档一致（08:07 前预计更新 / 时点滞后 / 隔夜未更新）
  var staleText = '';
  if (stale) {
    var nowHM = fmt.nowHM();
    var fetchedTime = raw.fetch ? raw.fetch.time : null;
    if (snapDate === today && fetchedTime) {
      if (fetchedTime < '12:07' && nowHM >= '12:40') {
        staleText = '今日午间数据尚未更新，当前是今晨 ' + fetchedTime + ' 的结果。';
      } else if (fetchedTime < '16:07' && nowHM >= '16:40') {
        staleText = '今日收盘后数据尚未更新，当前是 ' + fetchedTime + ' 的结果。';
      }
    } else if (nowHM < '08:07') {
      staleText = '今日数据预计 08:07 更新，当前展示 ' + fmt.mdLabel(snapDate) + ' 的数据。';
    }
    if (!staleText) staleText = '今日数据尚未更新，当前展示 ' + fmt.mdLabel(snapDate) + ' 的数据。';
  }

  return {
    snapDate: snapDate,
    prevDate: prevDate,
    today: today,
    state: dayState,
    todayReason: trading ? null : offReasonForCal(cal),
    closedNote: closedNote,
    isTrading: trading,
    isStale: stale,
    staleText: staleText,
    headline: headline,
    headlineParts: headlineParts(headline),
    summaryDelta: summaryDelta,
    updatedLabel: updatedLabel,
    updatedTime: raw.fetch ? raw.fetch.time : null,
    slot: raw.fetch ? raw.fetch.slot : null,
    families: cnyFamilies,
    usdFamilies: usdFamilies,
    changes: changes,
    opened: opened,
    total: total,
    monitored: cnyFamilies.length,
    calendar: raw.calendar || {},
    holidays: holidays,
    generatedAt: raw.generatedAt || '',
  };
}

/** 把结论句拆成「文本 + 数字」两段，页面上数字用等宽 */
function headlineParts(text) {
  var re = /(\d[\d,]*)/g;
  var out = [];
  var last = 0;
  var m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ t: text.slice(last, m.index), num: false });
    out.push({ t: m[1], num: true });
    last = m.index + m[1].length;
  }
  if (last < text.length) out.push({ t: text.slice(last), num: false });
  return out;
}

module.exports = {
  NDX_KEY: '纳斯达克100',
  SP500_KEY: '标普500',
  getSource: getSource,
  SOURCE_LABEL: SOURCE_LABEL,
  assemble: assemble,
  loadCached: loadCached,
  fetchRemote: fetchRemote,
  fetchLatest: fetchLatest,
  readBundled: readBundled,
  isTradingDay: isTradingDay,
  isBuyable: isBuyable,
  familyHistory: familyHistory,
};
