#!/usr/bin/env node
/**
 * 小程序数据打包：data/*.json → miniprogram/data/bundle.json
 *
 * 为什么要有这一步：
 *   小程序的包内 JSON 是「随版本发布」的，而数据每天变。把数据打进包里，
 *   每更新一次数据就得重新提审一次（审核要几小时到几天），这条链路走不通。
 *   所以数据的真身放在静态站上（public/ndx-bundle.json → 上线后根路径可访问），
 *   这个脚本负责把多份 JSON 合成一份 bundle，并写三个落点：
 *     1. public/ndx-bundle.json —— 线上真身，refresh.yml 每天重新生成并随 push 上线，
 *        小程序冷启动用 wx.request 拉它（零云服务、不需发版）
 *     2. miniprogram/data/bundle.json —— 包内数据的同源副本（源产物，供门禁比对）
 *     3. miniprogram/data/bundle.js —— 包内兜底模块，store.js require 它
 *        ★ 微信小程序的 require() 只认 .js 模块，直接 require .json 会在上传/发布时
 *          报 "Couldn't resolve the Js file"。所以兜底必须是 module.exports = {...}
 *          的 JS 文件（内容就是那份 JSON，字节同源）；bundle.json 仅留作比对源。
 *   1/2 字节完全相同，3 是 2 包成 module.exports，--check 会同时校验三份。
 *
 * 口径全部沿用网页版（src/data/loader.ts、src/data/trading-days.ts）：
 *   - 分组：company + baseName + currency
 *   - 只保留「两市同开」的可申购日（周末 / A 股休市 / 美股休市都不算）
 *   - 日历四态：TRADING / US_CLOSED / CN_CLOSED / BOTH_CLOSED / UNKNOWN
 * 改口径时两处一起改。
 *
 * 用法：
 *   node scripts/mp-sync.mjs            生成三份 bundle（public json + 包内 json/js）
 *   node scripts/mp-sync.mjs --check    只校验，不写文件（CI 用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const WEB_OUT = path.join(ROOT, 'public', 'ndx-bundle.json');
const OUT = path.join(ROOT, 'miniprogram', 'data', 'bundle.json');
// 微信小程序 require 只认 .js 模块；兜底数据必须是 JS 形态，否则发布编译期报
// "Couldn't resolve the Js file"。内容就是 OUT 那份 JSON 包成 module.exports。
const BUNDLE_JS = path.join(ROOT, 'miniprogram', 'data', 'bundle.js');

const CHECK_ONLY = process.argv.includes('--check');

// 小程序服务两个指数（与 src/data/loader.ts 的 NDX / SP500 逐字一致）。
// 一份 bundle 装两份份额，每份额带 indexKey，客户端按 tab 过滤。
const NDX = '纳斯达克100';
const SP500 = '标普500';

/* ── 读取源数据 ─────────────────────────────────────────────── */

function readJson(rel, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, rel), 'utf8'));
  } catch {
    return fallback;
  }
}

/* ── 日期工具（纯字符串 + UTC，不碰本地时区） ────────────────── */

function dowOf(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function shiftDate(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function todayCST() {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const g = (t) => parts.find((p) => p.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

/* ── A 股日历 ───────────────────────────────────────────────── */

const CN_HOLIDAYS = new Set(readJson('market-holidays.json', []));
const CN_COVERAGE = readJson('calendars/cn-coverage.json', { years: {} });
const CN_NAMES = readJson('calendars/cn-holiday-names.json', { years: {} });
const CN_HOLIDAY_NAME = new Map();
for (const spans of Object.values(CN_NAMES.years || {})) {
  for (const span of spans) {
    for (let d = span.from; d <= span.to; d = shiftDate(d, 1)) CN_HOLIDAY_NAME.set(d, span.name);
  }
}

const US = readJson('calendars/us-nasdaq.json', { coveredFrom: '', coveredTo: '', closed: [], days: [] });
const US_DAYS = new Set(US.days || []);
const US_CLOSED = new Map((US.closed || []).map((h) => [h.date, h]));

function cnOpen(date) {
  const y = date.slice(0, 4);
  if (!CN_COVERAGE.years || !CN_COVERAGE.years[y]) return null;
  const dow = dowOf(date);
  if (dow === 0 || dow === 6) return false;
  return !CN_HOLIDAYS.has(date);
}

function usOpen(date) {
  if (!US.coveredFrom || date < US.coveredFrom || date > US.coveredTo) return null;
  return US_DAYS.has(date);
}

const WEEK_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 与 src/data/trading-days.ts 的 dayInfo 同规则 */
function dayInfo(date) {
  const dow = dowOf(date);
  const usHol = US_CLOSED.get(date) || null;
  const co = cnOpen(date);
  const uo = usOpen(date);

  let state;
  if (co === null || uo === null) state = 'UNKNOWN';
  else if (co && uo) state = 'TRADING';
  else if (co && !uo) state = 'US_CLOSED';
  else if (!co && uo) state = 'CN_CLOSED';
  else state = 'BOTH_CLOSED';

  const weekend = dow === 0 || dow === 6;
  const cnName = CN_HOLIDAY_NAME.get(date) || null;

  let cnReason;
  if (co === null) cnReason = '日历未覆盖';
  else if (co) cnReason = '正常交易';
  else if (cnName) cnReason = `${cnName}假期`;
  else if (weekend) cnReason = '周末';
  else cnReason = '法定假日';

  let usReason;
  if (uo === null) usReason = '日历未覆盖';
  else if (uo) usReason = '正常交易';
  else if (usHol) usReason = usHol.nameZh;
  else if (weekend) usReason = '周末';
  else usReason = '假日';

  return {
    state,
    cnOpen: co,
    usOpen: uo,
    cnReason,
    usReason,
    usHoliday: usHol ? usHol.nameZh : null,
    cnHoliday: CN_HOLIDAYS.has(date),
    weekZh: WEEK_ZH[dow],
    title: `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日 ${WEEK_ZH[dow]}：A 股${
      co === null ? '未知' : co ? '开市' : '休市'
    }·${cnReason}；美股${uo === null ? '未知' : uo ? '开市' : '休市'}·${usReason}`,
  };
}

/** 与 src/data/trading-days.ts 的 headlineForDay / offReason / closedNote 逐字一致 */
function headlineOf(info) {
  if (info.state === 'TRADING') return '';
  if (info.state === 'US_CLOSED') return `今晚美股休市（${info.usHoliday || info.usReason}）`;
  if (info.state === 'UNKNOWN') return '日历数据缺失（不猜今天开不开）';
  const reason =
    info.state === 'BOTH_CLOSED'
      ? info.cnReason === info.usReason
        ? info.cnReason
        : `${info.cnReason}；美股${info.usReason}`
      : info.cnReason;
  return `今日休市（${reason}）`;
}

function offReasonOf(info) {
  if (info.state === 'US_CLOSED') return info.usHoliday ? `美国·${info.usHoliday}` : '美股休市';
  if (info.state === 'CN_CLOSED' || info.state === 'BOTH_CLOSED') return info.cnReason;
  if (info.state === 'UNKNOWN') return '日历未覆盖';
  return '';
}

function closedNoteOf(info) {
  if (info.state === 'US_CLOSED') return 'QDII 按境外收盘估值，今日申购普遍暂停，净值顺延至下一交易日。';
  if (info.state === 'UNKNOWN') return '日历覆盖不足，无法确定今天是否可申购。';
  return '';
}

/* ── 组装 ───────────────────────────────────────────────────── */

function build() {
  // 小程序装两个指数（tab：纳指 / 标普）。每份额带 indexKey，由 store.assemble 按 tab 过滤。
  // ★ 首屏「N 家开门」必须按 indexKey 过滤后再算——不过滤会把标普的组混进纳指，
  //   数字从 17 变 24，而那一页没有任何位置解释这多出来的 7 家。
  const allFunds = readJson('funds.json', { funds: [] }).funds || [];
  const funds = allFunds.filter((f) => f.indexKey === NDX || f.indexKey === SP500);
  const history = readJson('history.json', {});
  const meta = readJson('fund-meta.json', {});
  const annRaw = readJson('announcements.json', { codes: {} });
  const fetchMeta = readJson('fetch-meta.json', null);
  const overrides = readJson('direct-overrides.json', {});
  const feeCodes = readJson('fund-fees.json', { codes: {} }).codes || {};
  const trackingCodes = readJson('fund-tracking.json', { codes: {} }).codes || {};

  // 只保留两市同开的可申购日（与 loader.filterTradingDays 同规则）
  const tradingHistory = {};
  for (const code of Object.keys(history)) {
    const kept = history[code].filter((d) => dayInfo(d.date).state === 'TRADING');
    if (kept.length) tradingHistory[code] = kept;
  }

  // 可申购日全集（两市同开 + 有数据）
  const tradeDates = [...new Set(Object.values(tradingHistory).flat().map((d) => d.date))].sort();

  // 某日普通代销口径开门组数（与 buildSummary 同口径）
  function openedOn(date) {
    const byGroup = new Map();
    for (const f of funds) {
      for (const c of f.codes) {
        const e = (tradingHistory[c.code] || []).find((d) => d.date === date);
        if (!e) continue;
        const ov = overrides[c.code] || {};
        const ch = ov.channel ?? c.channel ?? 'agency';
        const key = `${f.company}|${f.baseName}|${f.currency}`;
        if (!byGroup.has(key)) byGroup.set(key, []);
        byGroup.get(key).push({ e, ch });
      }
    }
    let opened = 0;
    for (const [key, es] of byGroup) {
      if (!key.endsWith('CNY')) continue;
      if (es.some((x) => x.ch === 'agency' && (x.e.status === 'LIMITED' || x.e.status === 'OPEN'))) opened++;
    }
    return opened;
  }

  // 数据日 = 最近一个「两市同开且确实有代销额度」的日子。
  // 不能只取最后一天：12-24 两市开但全部暂停（0 家），拿它当「最近可申购日」
  // 会让首页大字说 8 家开门而主表全是大横杠。全部为 0 时才退回最近有数据日。
  let snapDate = null;
  for (let i = tradeDates.length - 1; i >= 0; i--) {
    if (openedOn(tradeDates[i]) > 0) { snapDate = tradeDates[i]; break; }
  }
  if (!snapDate) snapDate = tradeDates[tradeDates.length - 1] || todayCST();
  const snapIdx = tradeDates.indexOf(snapDate);
  const prevDate = snapIdx > 0 ? tradeDates[snapIdx - 1] : null;

  const shares = [];
  for (const f of funds) {
    for (const c of f.codes) {
      const code = c.code;
      const hist = (tradingHistory[code] || []).filter((d) => d.date <= snapDate).slice(-30);
      const last = hist[hist.length - 1];
      const status = last ? last.status : 'UNKNOWN';
      const limit = last ? last.limit : null;
      const ov = overrides[code] || {};
      const channel = ov.channel ?? c.channel ?? 'agency';
      const hasChannelPoint = Object.prototype.hasOwnProperty.call(ov, 'status') || Object.prototype.hasOwnProperty.call(ov, 'limit');
      const channelStatus = hasChannelPoint ? (ov.status ?? status) : status;
      const channelLimit = Object.prototype.hasOwnProperty.call(ov, 'limit') ? ov.limit : limit;
      shares.push({
        code,
        indexKey: f.indexKey,
        name: meta[code]?.name || `${f.company}${f.baseName}${f.currency === 'USD' ? '美元' : ''}${c.cls}类`,
        company: f.company,
        baseName: f.baseName,
        cls: c.cls,
        currency: f.currency,
        status,
        limit,
        limitMissing: status === 'LIMITED' && limit == null,
        minPurchase: limit != null ? (ov.minPurchase ?? 1) : null,
        directLimitText: ov.directLimitText ?? null,
        channel,
        channelLabel: ov.channelLabel ?? (channel === 'agency' ? '代销' : channel),
        channelStatus,
        channelLimit,
        channelLimitMissing: channelStatus === 'LIMITED' && channelLimit == null,
        limitPool: ov.limitPool ?? c.limitPool ?? null,
        limitPoolLabel: ov.limitPoolLabel ?? c.limitPoolLabel ?? null,
        channelNote: ov.note ?? null,
        channelSourceTitle: ov.sourceTitle ?? null,
        channelSourceUrl: ov.sourceUrl ?? null,
        channelSourceDate: ov.sourceDate ?? null,
        channelEffectiveDate: ov.effectiveDate ?? null,
        // 当前附加信息：年费按份额，跟踪误差由客户端按家族取第一个有值份额。
        annualFee: feeCodes[code] && feeCodes[code].ok !== false && Number.isFinite(feeCodes[code].annualTotal) ? feeCodes[code].annualTotal : null,
        trackingError: trackingCodes[code] && trackingCodes[code].ok !== false && Number.isFinite(trackingCodes[code].trackingError) ? trackingCodes[code].trackingError : null,
        history: hist.map((d) => ({ d: d.date, s: d.status, l: d.limit })),
      });
    }
  }

  // 公告：只留最近 6 条、3 天内的（页面只认 3 天内）
  const announcements = {};
  for (const code of Object.keys(annRaw.codes || {})) {
    const from = shiftDate(snapDate, -3);
    const list = (annRaw.codes[code] || [])
      .filter((a) => a.date >= from)
      .slice(0, 6)
      .map((a) => ({ date: a.date, kind: a.kind, action: a.action, title: a.title }));
    if (list.length) announcements[code] = list;
  }

  // 日历窗口：过去 60 天 + 未来 400 天
  const calendar = {};
  const today = todayCST();
  for (let i = -60; i <= 400; i++) {
    const d = shiftDate(today, i);
    const info = dayInfo(d);
    calendar[d] = {
      s: info.state,
      cr: info.cnReason,
      ur: info.usReason,
      uh: info.usHoliday,
      w: info.weekZh,
      t: info.title,
    };
  }

  // 抓取时刻必须属于所展示的数据日：不能用休市日那次错误抓取的 16:07
  const time = fetchMeta && fetchMeta.fetchedAt && fetchMeta.date === snapDate
    ? String(fetchMeta.fetchedAt).match(/T(\d{2}:\d{2})/)?.[1] || null
    : null;

  // 摘要：给云函数「每日推送」用——它不需要整个 bundle，只要能填进模板的那句话。
  // 这里算一遍首屏口径（与 miniprogram/utils/store.js 的 assemble 独立实现，
  // 两者由 scripts/mp-check.mjs 交叉验证：数字必须完全相等）。
  // 每个指数各算一份摘要。NDX 那份保留在 summary（历史字段，门禁与云函数都读它）；
  // summaries 是两家的完整版，推送/标普页按 indexKey 取。
  const summaries = {};
  for (const key of [NDX, SP500]) {
    const own = shares.filter((s) => s.indexKey === key);
    if (own.length) summaries[key] = buildSummary({ shares: own, prevDate, snapDate, fetchMeta, time });
  }
  const summary = summaries[NDX] || null;

  return {
    generatedAt: fetchMeta?.fetchedAt || new Date().toISOString(),
    snapDate,
    prevDate,
    fetch: { time, slot: time ? fetchMeta?.slot || null : null },
    summary,
    summaries,
    shares,
    announcements,
    calendar,
    holidays: [...CN_HOLIDAYS].sort(),
  };
}

/* ── 首屏摘要（口径见上） ──────────────────────────────────── */

function isBuyable(s) {
  return s === 'LIMITED' || s === 'OPEN';
}

function buildSummary({ shares, prevDate, snapDate, fetchMeta, time }) {
  // 分组：company + baseName + currency
  const groups = new Map();
  for (const s of shares) {
    const key = `${s.company}|${s.baseName}|${s.currency}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const cny = [...groups.values()].filter((g) => g[0].currency === 'CNY');

  let opened = 0;
  let total = 0;
  for (const g of cny) {
    const any = g.some((s) => (s.channel || 'agency') === 'agency' && isBuyable(s.status));
    if (!any) continue;
    opened++;
    const pools = new Set();
    for (const s of g) {
      if ((s.channel || 'agency') !== 'agency' || !isBuyable(s.status) || s.limit == null) continue;
      if (s.limitPool && pools.has(s.limitPool)) continue;
      if (s.limitPool) pools.add(s.limitPool);
      total += s.limit;
    }
  }

  // 变化计数（与网页版 classifyChange 同规则）
  let openedCnt = 0;
  let stoppedCnt = 0;
  let limitCnt = 0;
  for (const s of shares) {
    if (s.currency !== 'CNY') continue;
    const h = s.history;
    if (!h || h.length < 2) continue;
    const to = h[h.length - 1];
    const from = h[h.length - 2];
    const fromBuy = isBuyable(from.s);
    const toBuy = isBuyable(to.s);
    let kind = 'other';
    if (to.s === 'UNKNOWN' && from.s !== 'UNKNOWN') kind = 'unknown';
    else if (!fromBuy && toBuy) kind = 'opened';
    else if (fromBuy && !toBuy) kind = 'stopped';
    else if (fromBuy && toBuy) {
      if (from.l === null && to.l !== null) kind = 'limit-set';
      else if (from.l !== null && to.l === null) kind = 'limit-clear';
      else if (from.l !== null && to.l !== null && from.l !== to.l) {
        kind = to.l > from.l ? 'limit-up' : 'limit-down';
      }
    }
    if (kind === 'opened') openedCnt++;
    else if (kind === 'stopped') stoppedCnt++;
    else if (kind.startsWith('limit')) limitCnt++;
  }

  const parts = [];
  if (openedCnt) parts.push(`${openedCnt} 只开门`);
  if (stoppedCnt) parts.push(`${stoppedCnt} 只暂停`);
  if (limitCnt) parts.push(`${limitCnt} 只调额度`);
  const verdict = parts.length ? parts.join('，') : '没有变化';

  const today = todayCST();
  const info = dayInfo(today);
  const trading = info.state === 'TRADING';

  const mdOf = (d) => `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
  const stale = trading && snapDate !== today;
  let headline;
  if (stale) {
    headline = `今日数据尚未更新（展示 ${mdOf(snapDate)} 快照）`;
  } else if (!trading) {
    headline = headlineOf(info);
  } else if (opened === 0) {
    headline = `今天 ${cny.length} 家全部暂停`;
  } else if (opened === cny.length) {
    headline = `今天 ${opened} 家全部开门，代销平台 ${total.toLocaleString('zh-CN')}元可投`;
  } else {
    headline = `今天 ${opened} 家开门，代销平台 ${total.toLocaleString('zh-CN')}元可投`;
  }

  const summaryDelta = trading
    ? prevDate ? `${stale ? `较 ${mdOf(prevDate)}` : `较上个交易日（${prevDate}）`}${verdict}。` : ''
    : snapDate
      ? `最近可申购交易日（${snapDate}）${opened} 家开门 · 代销平台 ${total.toLocaleString('zh-CN')} 元可投。`
      : '';
  const updatedLabel = snapDate === today ? '今日' : `${Number(snapDate.slice(5, 7))}月${Number(snapDate.slice(8, 10))}日`;

  return {
    headline,
    summaryDelta,
    state: info.state,
    todayReason: trading ? null : offReasonOf(info) || null,
    closedNote: closedNoteOf(info) || null,
    updatedLabel,
    updatedTime: time,
    opened,
    total,
    monitored: cny.length,
  };
}

/* ── 主流程 ─────────────────────────────────────────────────── */

const bundle = build();
const text = JSON.stringify(bundle);
// 微信 require 的兜底模块：与 JSON 字节同源，只包一层 module.exports。
// 一份大对象字面量直接赋值即可，JSON 文本本身是合法 JS 表达式。
// ★ 刻意不加结尾换行：bundle.json 是单行无换行，js 若留一个 LF，在
//   core.autocrlf=true 的机器上 checkout 会变 CRLF，让字节等值门禁假红。
//   零 LF 的文件 autocrlf 无从转换，跨平台字节恒等。
const jsText = `module.exports = ${text};`;

const TARGETS = [
  [OUT, text],
  [WEB_OUT, text],
  [BUNDLE_JS, jsText],
];

if (CHECK_ONLY) {
  for (const [p, expected] of TARGETS) {
    const cur = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    if (cur !== expected) {
      console.error(`✗ ${path.relative(ROOT, p)} 与 data/*.json 不同步，请跑 node scripts/mp-sync.mjs`);
      process.exit(1);
    }
  }
  console.log('✓ bundle 与 data/ 一致（包内 json/js + public/ 三份）');
  process.exit(0);
}

for (const [p, content] of TARGETS) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf8');
}

const kb = (Buffer.byteLength(text) / 1024).toFixed(1);
console.log(`✓ 写出 ${path.relative(ROOT, OUT)}`);
console.log(`✓ 写出 ${path.relative(ROOT, BUNDLE_JS)}（包内兜底，微信 require 的 JS 模块）`);
console.log(`✓ 写出 ${path.relative(ROOT, WEB_OUT)}（静态站托管，小程序数据源）`);
console.log(
  `  数据日 ${bundle.snapDate} · 基准日 ${bundle.prevDate || '—'} · 份额 ${bundle.shares.length} · ` +
    `公告 ${Object.keys(bundle.announcements).length} 码 · 日历 ${Object.keys(bundle.calendar).length} 天 · ${kb} KB`
);
