// 数据口径共享模块：读取 data/、覆盖率、交易日判定、当日聚合与「今日能买」清单。
// scrape.mjs、check-index-isolation.mjs、import-history.mjs、src/data/loader.ts 共用本模块，
// 保证口径一致、不会漂移。
//
// 2026-12-18：邮件链路（日报正文 email 构建 / 群发 / 发信门禁）已整体移除，
// 本模块只保留数据层函数，不再产出任何邮件标题或正文。
//
// 依赖：仅 Node 22 内置。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');

// 分指数口径（2026-10-23 起 funds.json 里有纳指100 与标普500 两个 indexKey）。
// ★ 所有聚合都必须显式带 indexKey：省略 = 纳指。不存在「不分指数的全量聚合」这种用法——
//   那会静默把两个指数的额度加在一起。与 src/data/loader.ts 的 NDX / SP500 常量必须逐字一致。
export const NDX = '纳斯达克100';
export const SP500 = '标普500';
export const INDEX_KEYS = [NDX, SP500];

/** 按指数过滤 funds.json 条目。indexKey 省略时原样返回（调用方自己去保证语义）。 */
export function fundsOfIndex(funds, indexKey) {
  if (!indexKey) return funds;
  return funds.filter((f) => f.indexKey === indexKey);
}

/** 某个指数名下的全部份额代码。 */
export function codesOfIndex(funds, indexKey) {
  const set = new Set();
  for (const f of fundsOfIndex(funds, indexKey)) for (const c of f.codes) set.add(c.code);
  return set;
}

export function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  } catch {
    return fallback;
  }
}

// 特殊渠道与共用限额元数据。模块加载时读一次，避免历史 60 天逐日聚合反复打磁盘。
// 原始 history 不被覆盖：这里只决定「普通代销合计」是否纳入以及如何按 pool 去重。
const CHANNEL_OVERRIDES = readJson('direct-overrides.json', {});

// 人民币份额覆盖率（分母只算人民币份额，与 scrape 门禁口径一致）。
// indexKey 默认纳指：调用方大多只关心纳指，而「不传 = 纳指」是本仓库的既有契约。
export function computeCoverage(funds, meta, indexKey = NDX) {
  const scoped = fundsOfIndex(funds, indexKey);
  let cnyTargets = 0;
  let cnyOk = 0;
  const codeCurrency = new Map();
  for (const f of scoped)
    for (const c of f.codes) {
      codeCurrency.set(c.code, f.currency);
      if (f.currency !== 'USD') cnyTargets++;
    }
  // ★ 只认「明确记在本指数名录里、且为 CNY」的代码。早先写的是 `!== 'USD'`，
  //   而 Map 对未收录的 code 返回 undefined，`undefined !== 'USD'` 恒真——
  //   fund-meta 里任何别的指数的份额都会被算成「本指数人民币抓取成功」。
  //   2026-10-23 加标普500 后这个隐患立刻显形：纳指覆盖率报出 161%。
  for (const code in meta) {
    if (codeCurrency.get(code) === 'CNY' && meta[code] && meta[code].name) cnyOk++;
  }
  return cnyTargets ? cnyOk / cnyTargets : 1;
}

// 交易日判定（与 src/data/dates.ts 同源：data/market-holidays.json）。
// 交易日 = 工作日 且 非法定休市日；调休补班日若在周末市场仍休市，无需单独处理。
//
// 星期的算法只能用 UTC：`new Date(date + 'T00:00:00+08:00').getDay()` 在 UTC 构建机
// （GitHub Actions 默认）上会把时刻回退 16 小时，「周一」判成「周日」——抓取侧表现为
// 每周少一天、且周六反而照常抓。本地开发机在 UTC+8，永远看不出这个偏差。
export function dowOf(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export function shiftDate(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
export function loadHolidays() {
  return new Set(readJson('market-holidays.json', []));
}
export function isTradingDay(date, holidays) {
  const dow = dowOf(date);
  if (dow === 0 || dow === 6) return false; // 周末
  return !holidays.has(date);
}
export function prevTradingDay(date, holidays) {
  for (let i = 1; i <= 30; i++) {
    const cand = shiftDate(date, -i);
    if (isTradingDay(cand, holidays)) return cand;
  }
  return null;
}

// ── 双市场四态（与 src/data/trading-days.ts 同规则）──────────────────────
// isTradingDay 只判 A 股，供历史导入保留原始记录；抓取门禁与「能不能买」必须走
// isBuyableDay：QDII 要沪、纽两地同时开门，美股假日虽有营业日但没有可申购额度。
const CN_COVERAGE = readJson('calendars/cn-coverage.json', { years: {} });
const CN_NAMES = readJson('calendars/cn-holiday-names.json', { years: {} });
const CN_HOLIDAY_NAME = new Map();
for (const spans of Object.values(CN_NAMES.years || {})) {
  for (const span of spans) {
    for (let d = span.from; d <= span.to; d = shiftDate(d, 1)) CN_HOLIDAY_NAME.set(d, span.name);
  }
}
const US_CAL = readJson('calendars/us-nasdaq.json', { coveredFrom: '', coveredTo: '', closed: [], days: [] });
const US_DAYS = new Set(US_CAL.days || []);
const US_CLOSED = new Map((US_CAL.closed || []).map((h) => [h.date, h]));

/** 双市场四态判定，字段与 src/data/trading-days.ts 的 dayInfo 对齐。 */
export function dayInfo(date, holidays = loadHolidays()) {
  const dow = dowOf(date);
  const usHol = US_CLOSED.get(date) || null;
  const co = CN_COVERAGE.years && CN_COVERAGE.years[date.slice(0, 4)]
    ? (dow === 0 || dow === 6 ? false : !holidays.has(date))
    : null;
  const uo = !US_CAL.coveredFrom || date < US_CAL.coveredFrom || date > US_CAL.coveredTo
    ? null
    : US_DAYS.has(date);
  let state;
  if (co === null || uo === null) state = 'UNKNOWN';
  else if (co && uo) state = 'TRADING';
  else if (co && !uo) state = 'US_CLOSED';
  else if (!co && uo) state = 'CN_CLOSED';
  else state = 'BOTH_CLOSED';
  const weekend = dow === 0 || dow === 6;
  const cnName = CN_HOLIDAY_NAME.get(date) || null;
  const cnReason = co === null ? '日历未覆盖' : co ? '正常交易' : cnName ? `${cnName}假期` : weekend ? '周末' : '法定假日';
  const usReason = uo === null ? '日历未覆盖' : uo ? '正常交易' : usHol ? usHol.nameZh : weekend ? '周末' : '假日';
  return { date, state, cnOpen: co, usOpen: uo, usHoliday: usHol ? usHol.nameZh : null, cnReason, usReason, weekend };
}

/** 这一天 QDII 能不能申购（两市同开）。 */
export function isBuyableDay(date, holidays = loadHolidays()) {
  return dayInfo(date, holidays).state === 'TRADING';
}

// 普通人民币代销的当日聚合：按「公司 + 基金名」成组，组内任一普通代销份额可买即算开门。
// 直销 / 指定代销 / 投顾额度另列，不进普通代销总额；公告明确合并计算的 limitPool 只计一次。
// ★ 必须传 indexKey：两个指数的份额混算会得出「24 家开门」这种既不是纳指也不是标普的数。
export function aggregateCny(funds, pointByCode, indexKey = NDX) {
  const groups = new Map();
  for (const f of fundsOfIndex(funds, indexKey)) {
    if (f.currency !== 'CNY') continue;
    const key = `${f.company}|${f.baseName}`;
    if (!groups.has(key)) groups.set(key, { buyable: false, total: 0, pools: new Set() });
    const g = groups.get(key);
    for (const c of f.codes) {
      const p = pointByCode[c.code];
      if (!p) continue;
      const ov = CHANNEL_OVERRIDES[c.code] || {};
      const channel = ov.channel ?? c.channel ?? 'agency';
      if (channel !== 'agency') continue;
      if (p.status === 'OPEN' || p.status === 'LIMITED') {
        g.buyable = true;
        if (p.limit != null) {
          const pool = ov.limitPool ?? c.limitPool ?? null;
          if (pool && g.pools.has(pool)) continue;
          if (pool) g.pools.add(pool);
          g.total += p.limit;
        }
      }
    }
  }
  const arr = [...groups.values()];
  return { opened: arr.filter((g) => g.buyable).length, total: arr.reduce((a, g) => a + g.total, 0), families: arr.length };
}

/** 指定日期的人民币聚合（history 里每只基金取该日那条）。 */
export function summarizeDay(funds, history, date, indexKey = NDX) {
  const pts = {};
  for (const code in history) {
    const arr = history[code];
    if (!Array.isArray(arr)) continue;
    const hit = arr.find((d) => d.date === date);
    if (hit) pts[code] = hit;
  }
  return aggregateCny(funds, pts, indexKey);
}

// ── 今日能买的份额清单（代码 + 额度）──
// 一句话结论（「7 家开门 · 合计 135 元可投」）只回答了「能不能买」；读者真要下单时
// 还得知道「买哪只、代码是多少、能买多少」。页面与数据层共用这一份实现。
//
// 只收当日点位里 status 为 OPEN/LIMITED 的份额：暂停的、封闭的、没数据的都不进来
// （「今日能买」是这一节唯一的含义，混进买不到的就变成「全部份额表」）。
// ★ 取点日期必须与 summarizeDay 同一个 date，否则清单里的额度加不出标题里的合计。
//
// 额度三种写法，都不许退化成 0：
//   有数字 → 「10元」（美元份额「10美元」）
//   OPEN 且没数字 → 「不限」
//   LIMITED 但没数字 → 「待核验」（抓到了限额却读不出数目，不能当 0 报）
export function buyableFamilies({ funds, history, date, indexKey }) {
  const out = [];
  for (const f of fundsOfIndex(funds, indexKey)) {
    const shares = [];
    for (const c of f.codes) {
      const arr = history[c.code];
      if (!Array.isArray(arr)) continue;
      const p = arr.find((d) => d.date === date);
      if (!p) continue;
      if (p.status !== 'OPEN' && p.status !== 'LIMITED') continue;
      const unit = f.currency === 'USD' ? '美元' : '元';
      shares.push({
        cls: c.cls,
        code: c.code,
        status: p.status,
        limit: p.limit == null ? null : p.limit,
        amount: p.limit != null ? `${p.limit}${unit}` : p.status === 'OPEN' ? '不限' : '待核验',
      });
    }
    if (!shares.length) continue;
    out.push({
      company: f.company,
      baseName: f.baseName,
      currency: f.currency,
      // 与家族卡同名（美元份额带「美元」后缀）
      name: `${f.company}${f.baseName}${f.currency === 'USD' ? '美元' : ''}`,
      shares,
    });
  }
  return out;
}
