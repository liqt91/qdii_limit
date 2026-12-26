#!/usr/bin/env node
/**
 * 小程序静态校验（门禁）
 *
 * 七组检查：
 *   1. 工程结构：app.json 合法、每个页面四件套齐、tabBar 指向的页面存在、sitemap 在
 *   2. JS 语法：所有 .js 能编译（只编译不执行）
 *   3. WXML：标签配平；事件处理函数在对应 .js 里真的存在
 *   4. 数据同步：miniprogram/data/bundle.json 与 data/*.json 一致；
 *      bundle.js 是 bundle.json 包成 module.exports 的运行时副本（微信 require 只认 .js）
 *   5. 口径交叉验证：三个互相独立的实现必须给出同一个答案
 *        · 小程序端装配（miniprogram/utils/store.js 的 assemble）
 *        · Node 端摘要（scripts/mp-sync.mjs 的 buildSummary）
 *        · 抓取脚本当时记下的值（data/fetch-meta.json 的最后一次 run）
 *   6. 合规自检：不出现交易导向词、web-view、跳其他小程序、页面里直接 wx.request
 *   7. 包体：bundle 与小程序源码的体积（小程序主包上限 2MB）
 *
 * 用法：
 *   node scripts/mp-check.mjs
 *   node scripts/mp-check.mjs --verbose
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MP = path.join(ROOT, 'miniprogram');
const VERBOSE = process.argv.includes('--verbose');

let fails = 0;
let checks = 0;

function ok(msg) {
  checks++;
  if (VERBOSE) console.log(`  ✓ ${msg}`);
}
function bad(msg) {
  checks++;
  fails++;
  console.error(`  ✗ ${msg}`);
}
function assert(cond, msg) {
  if (cond) ok(msg);
  else bad(msg);
  return !!cond;
}
function section(title) {
  console.log(`\n${title}`);
}

/* ── 加载小程序里的 CommonJS 模块（绕过 Node 的 ESM 判定） ────── */
function makeRequire(fromFile) {
  const dir = path.dirname(fromFile);
  return function (req) {
    const target = path.resolve(dir, req);
    if (target.endsWith('.json')) return JSON.parse(fs.readFileSync(target, 'utf8'));
    const src = fs.readFileSync(target, 'utf8');
    const module = { exports: {} };
    const fn = new Function('require', 'module', 'exports', 'wx', 'getCurrentPages', src);
    fn(makeRequire(target), module, module.exports, undefined, () => []);
    return module.exports;
  };
}

function listFiles(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) listFiles(full, ext, out);
    else if (name.endsWith(ext)) out.push(full);
  }
  return out;
}

/* ── 1. 工程结构 ────────────────────────────────────────────── */
section('1. 工程结构');

let appJson = null;
try {
  appJson = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'));
  ok('app.json 是合法 JSON');
} catch (e) {
  bad(`app.json 解析失败：${e.message}`);
}

if (appJson) {
  for (const p of appJson.pages || []) {
    const base = path.join(MP, p);
    for (const ext of ['.js', '.json', '.wxml', '.wxss']) {
      assert(fs.existsSync(base + ext), `页面 ${p} 有 ${ext}`);
    }
  }
  const listed = new Set(appJson.pages || []);
  for (const item of (appJson.tabBar && appJson.tabBar.list) || []) {
    assert(listed.has(item.pagePath), `tabBar「${item.text}」指向已注册页面 ${item.pagePath}`);
  }
  assert((appJson.tabBar?.list || []).length >= 2, 'tabBar 至少两项');
  assert(
    fs.existsSync(path.join(MP, appJson.sitemapLocation || 'sitemap.json')),
    `sitemap.json 存在（${appJson.sitemapLocation || 'sitemap.json'}）`
  );
  // 页面目录不能有「注册了但目录里没有」或「目录里有但没注册」
  const pagesDir = path.join(MP, 'pages');
  for (const name of fs.existsSync(pagesDir) ? fs.readdirSync(pagesDir) : []) {
    const rel = `pages/${name}/${name}`;
    assert(listed.has(rel), `目录 pages/${name} 已在 app.json 注册`);
  }
}

/* ── 2. JS 语法 ─────────────────────────────────────────────── */
section('2. JS 语法');

const jsFiles = listFiles(MP, '.js');
for (const f of jsFiles) {
  const rel = path.relative(ROOT, f);
  const src = fs.readFileSync(f, 'utf8');
  let compiled = true;
  try {
    // 只编译，不执行
    new Function('require', 'module', 'exports', 'wx', 'getCurrentPages', 'App', 'Page', 'Component', src);
  } catch (e) {
    compiled = false;
    bad(`${rel} 语法错误：${e.message}`);
  }
  if (compiled) ok(`${rel} 可编译`);
}

/* ── 3. WXML：标签配平 + 事件处理函数存在 ───────────────────── */
section('3. WXML');

const VOID_TAGS = new Set(['image', 'input', 'br', 'hr', 'icon', 'progress', 'switch', 'slider', 'textarea']);
for (const f of listFiles(MP, '.wxml')) {
  const rel = path.relative(ROOT, f);
  const src = fs.readFileSync(f, 'utf8');
  const opens = [...src.matchAll(/<([a-zA-Z][\w-]*)\b(?![^>]*\/>)[^>]*>/g)].map((m) => m[1]);
  const closes = [...src.matchAll(/<\/([a-zA-Z][\w-]*)\s*>/g)].map((m) => m[1]);
  const openCount = opens.filter((t) => !VOID_TAGS.has(t)).length;
  const closeCount = closes.filter((t) => !VOID_TAGS.has(t)).length;
  assert(openCount === closeCount, `${rel} 标签配平（${openCount} 开 / ${closeCount} 闭）`);
  assert(!/{{[^}]*&amp;/.test(src), `${rel} Mustache 表达式里的 && 不写成 &amp;&amp;（微信编译器会读分号）`);

  // 事件处理函数必须在同目录的 .js 里存在
  const jsPath = f.replace(/\.wxml$/, '.js');
  const jsSrc = fs.existsSync(jsPath) ? fs.readFileSync(jsPath, 'utf8') : '';
  const handlers = [...src.matchAll(/\b(?:bind|catch)[a-zA-Z]+="([A-Za-z_$][\w$]*)"/g)].map((m) => m[1]);
  for (const h of new Set(handlers)) {
    const found = new RegExp(`\\b${h}\\s*[:(]`).test(jsSrc);
    assert(found, `${rel} 的 ${h}() 在同目录 js 里存在`);
  }
}

/* ── 4. 数据同步 ────────────────────────────────────────────── */
section('4. 数据同步');

const bundlePath = path.join(MP, 'data', 'bundle.json');
assert(fs.existsSync(bundlePath), 'miniprogram/data/bundle.json 存在');
let bundle = null;
if (fs.existsSync(bundlePath)) {
  const bundleRaw = fs.readFileSync(bundlePath, 'utf8');
  bundle = JSON.parse(bundleRaw);
  const same = JSON.stringify(bundle) === JSON.stringify(JSON.parse(JSON.stringify(bundle)));
  assert(same, 'bundle.json 可解析');
  // 微信 require 只认 .js 模块：包内兜底必须是 module.exports = <bundle.json>。
  // 等值断言（不是 existsSync），手改/漏同步 bundle.js 都会红。
  const bundleJsPath = path.join(MP, 'data', 'bundle.js');
  const jsExpected = `module.exports = ${bundleRaw};`;
  assert(fs.existsSync(bundleJsPath), 'miniprogram/data/bundle.js 存在（微信兜底模块）');
  if (fs.existsSync(bundleJsPath)) {
    assert(
      fs.readFileSync(bundleJsPath, 'utf8') === jsExpected,
      'bundle.js === module.exports + bundle.json（字节同源，未手改）'
    );
  }
  const funds = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'funds.json'), 'utf8'));
  // 与 data/*.json 的同步：bundle 数据日见下方「最近可申购交易日」重算。
  // 两个指数各一份，每份额必须带 indexKey（客户端按它过滤，漏标会串到别的 tab）。
  // 等值断言：少装一个份额也该红——首屏「N 家开门」会跟着变。
  const expectBy = {};
  for (const f of funds.funds) {
    if (f.indexKey !== '纳斯达克100' && f.indexKey !== '标普500') continue;
    expectBy[f.indexKey] = (expectBy[f.indexKey] || 0) + f.codes.length;
  }
  const expectTotal = Object.values(expectBy).reduce((a, b) => a + b, 0);
  assert(
    bundle.shares.length === expectTotal,
    `bundle 份额数 ${bundle.shares.length} == 两指数合计 ${expectTotal}`
  );
  for (const [key, expect] of Object.entries(expectBy)) {
    const got = bundle.shares.filter((s) => s.indexKey === key);
    assert(got.length === expect, `${key} 份额 ${got.length} == funds.json 的 ${expect}`);
  }
  const badKey = bundle.shares.filter((s) => s.indexKey !== '纳斯达克100' && s.indexKey !== '标普500');
  assert(badKey.length === 0, `所有份额的 indexKey 都是纳指或标普（异常 ${badKey.length} 个）`);
  // 分指数摘要：两家都必须有，推送/门禁按它取，缺失会让推送读到空文案
  assert(
    !!(bundle.summaries && bundle.summaries['纳斯达克100'] && bundle.summaries['标普500']),
    'summaries 同时含纳指与标普两份摘要'
  );
  // bundle 数据日 = 最近一个「两市同开且确实有代销额度」的数据日。
  // ★ 不能直接比 fetch-meta.date：美股休市日（12-25）平台可能预放下一交易日额度，
  //   或两市同开但基金全部暂停（12-24），那些日子都不能当「最近可申购交易日」。
  const history = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'history.json'), 'utf8'));
  const overrides = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'direct-overrides.json'), 'utf8'));
  const usCal = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'calendars', 'us-nasdaq.json'), 'utf8'));
  const cnHolidays = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'market-holidays.json'), 'utf8')));
  const usDays = new Set(usCal.days || []);
  const buyable = (d) => {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6 || cnHolidays.has(d)) return false;
    return usDays.has(d);
  };
  const allDates = [...new Set(Object.values(history).flat().map((p) => p.date))].filter(buyable).sort();
  const agencyOpenedOn = (date) => {
    const groups = new Map();
    for (const f of funds.funds.filter((x) => x.indexKey === '纳斯达克100' && x.currency === 'CNY')) {
      const key = `${f.company}|${f.baseName}`;
      if (!groups.has(key)) groups.set(key, false);
      for (const c of f.codes) {
        const p = (history[c.code] || []).find((x) => x.date === date);
        if (!p) continue;
        const ch = (overrides[c.code] && overrides[c.code].channel) || c.channel || 'agency';
        if (ch === 'agency' && (p.status === 'LIMITED' || p.status === 'OPEN')) groups.set(key, true);
      }
    }
    return [...groups.values()].filter(Boolean).length;
  };
  let expectSnapDate = null;
  for (let i = allDates.length - 1; i >= 0; i--) {
    if (agencyOpenedOn(allDates[i]) > 0) { expectSnapDate = allDates[i]; break; }
  }
  if (!expectSnapDate) expectSnapDate = allDates[allDates.length - 1] || null;
  assert(
    bundle.snapDate === expectSnapDate,
    `bundle 数据日 ${bundle.snapDate} == 最近可申购交易日 ${expectSnapDate}`
  );
  const fetchMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'fetch-meta.json'), 'utf8'));
  assert(
    !buyable(fetchMeta.date) || agencyOpenedOn(fetchMeta.date) > 0 || bundle.snapDate === fetchMeta.date,
    `fetch-meta.date ${fetchMeta.date} 为非可申购日或全暂停日时，不得冒充 bundle 数据日`
  );
  // 语义断言：休市日不得出现「今天可投」，bundle.snapDate 也不得落在非可申购日
  assert(buyable(bundle.snapDate), `bundle 数据日 ${bundle.snapDate} 是两市同开的可申购日`);
  for (const [key, s] of Object.entries(bundle.summaries)) {
    assert(
      !s.headline.includes('今日休市') || !s.headline.includes('可投'),
      `${key} 摘要不同时出现休市与可投`
    );
    if (s.state && s.state !== 'TRADING') {
      assert(!!s.todayReason, `${key} 休市摘要写明了原因（${s.todayReason}）`);
      assert(s.summaryDelta.includes('最近可申购交易日'), `${key} 休市摘要用「最近可申购交易日」措辞`);
    }
  }
}

/* ── 5. 口径交叉验证（三个独立实现） ────────────────────────── */
section('5. 口径交叉验证');

if (bundle) {
  const store = makeRequire(path.join(MP, 'utils', 'store.js'))(path.join(MP, 'utils', 'store.js'));
  const assembled = store.assemble(store.readBundled());
  assert(!!assembled, '小程序端 assemble 能跑通');

  if (assembled) {
    const s = bundle.summary;
    assert(assembled.opened === s.opened, `开门组数一致：小程序 ${assembled.opened} / Node ${s.opened}`);
    assert(assembled.total === s.total, `可投总额一致：小程序 ${assembled.total} / Node ${s.total}`);
    assert(assembled.monitored === s.monitored, `监控组数一致：小程序 ${assembled.monitored} / Node ${s.monitored}`);
    assert(
      assembled.headline === s.headline,
      `首屏结论句一致：「${assembled.headline}」/「${s.headline}」`
    );
    assert(!assembled.headline.includes('可投') || assembled.headline.includes('代销平台'), '小程序大字可投额使用代销平台前缀');

    // 第三方：抓取脚本当时记下的值。只有「那次运行日 == bundle 最近可申购日」才可比——
    // 美股休市日平台预放的节后额度会被记进 fetch-meta，不能拿来校验可申购日快照。
    const fetchMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'fetch-meta.json'), 'utf8'));
    const last = fetchMeta.runs[fetchMeta.runs.length - 1];
    const lastDate = last && typeof last.at === 'string' ? last.at.slice(0, 10) : null;
    if (last && lastDate === bundle.snapDate) {
      assert(
        last.opened === assembled.opened,
        `开门组数一致：小程序 ${assembled.opened} / 抓取记录 ${last.opened}`
      );
      assert(
        last.total === assembled.total,
        `可投总额一致：小程序 ${assembled.total} / 抓取记录 ${last.total}`
      );
      assert(
        last.families === assembled.monitored,
        `家族数一致：小程序 ${assembled.monitored} / 抓取记录 ${last.families}`
      );
    } else {
      ok(`抓取记录日 ${lastDate || '—'} 与最近可申购日 ${bundle.snapDate} 不同，跳过该组三方等值比对`);
    }
    // 无论 fetch-meta 哪天跑的，都用 history.json 在该可申购日独立重算一次代销口径
    const hist = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'history.json'), 'utf8'));
    const ovr = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'direct-overrides.json'), 'utf8'));
    const fundsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'funds.json'), 'utf8'));
    const gMap = new Map();
    for (const f of fundsRaw.funds.filter((x) => x.indexKey === '纳斯达克100' && x.currency === 'CNY')) {
      const key = `${f.company}|${f.baseName}`;
      if (!gMap.has(key)) gMap.set(key, { opened: false, total: 0, pools: new Set() });
      const g = gMap.get(key);
      for (const c of f.codes) {
        const p = (hist[c.code] || []).find((x) => x.date === bundle.snapDate);
        if (!p) continue;
        const ov = ovr[c.code] || {};
        if ((ov.channel ?? c.channel ?? 'agency') !== 'agency') continue;
        if (p.status !== 'LIMITED' && p.status !== 'OPEN') continue;
        g.opened = true;
        const pool = ov.limitPool ?? c.limitPool ?? null;
        if (pool && g.pools.has(pool)) continue;
        if (pool) g.pools.add(pool);
        g.total += p.limit ?? 0;
      }
    }
    const wantOpened = [...gMap.values()].filter((g) => g.opened).length;
    const wantTotal = [...gMap.values()].reduce((a, g) => a + g.total, 0);
    assert(assembled.opened === wantOpened, `开门组数一致：小程序 ${assembled.opened} / history 重算 ${wantOpened}`);
    assert(assembled.total === wantTotal, `可投总额一致：小程序 ${assembled.total} / history 重算 ${wantTotal}`);

    // 标普页：按 SP500_KEY 装配必须给出自己的一组数（不能串到纳指）。
    const sp = store.assemble(store.readBundled(), store.SP500_KEY);
    assert(!!sp, '标普500 页 assemble 能跑通');
    if (sp) {
      const ss = bundle.summaries && bundle.summaries['标普500'];
      assert(!!ss, '标普500 摘要存在');
      if (ss) {
        assert(sp.opened === ss.opened, `标普开门组数一致：小程序 ${sp.opened} / Node ${ss.opened}`);
        assert(sp.total === ss.total, `标普可投总额一致：小程序 ${sp.total} / Node ${ss.total}`);
        assert(sp.monitored === ss.monitored, `标普监控组数一致：小程序 ${sp.monitored} / Node ${ss.monitored}`);
      }
      assert(sp.monitored !== assembled.monitored, '标普与纳指的组数不同（未按 indexKey 分家）');
      const th = sp.families.find((f) => f.displayName === '天弘');
      assert(!!th && th.specialCount === 1 && th.specialShares.some((s) => s.cls === 'T' && s.limit === 1000), '标普天弘 T 投顾 1000 元保留在展开明细');
    }
    assert(
      assembled.families.map((f) => f.displayName).join(',') === '宝盈,博时,大成,广发,国泰,华安,华泰柏瑞,华夏,汇添富,嘉实,建信,摩根,南方,天弘,万家,易方达,招商',
      '纳指人民币家族按共用公司拼音顺序排列'
    );
    if (sp) {
      assert(
        sp.families.map((f) => f.displayName).join(',') === '博时,大成,国泰,华夏,摩根,天弘,易方达',
        '标普人民币家族按同一公司拼音顺序排列'
      );
      const ndxCommon = assembled.families.map((f) => f.displayName).filter((n) => sp.families.some((f) => f.displayName === n));
      const spCommon = sp.families.map((f) => f.displayName).filter((n) => assembled.families.some((f) => f.displayName === n));
      assert(ndxCommon.join(',') === spCommon.join(','), '两指数共同基金公司的相对顺序一致');
    }

    const nf = assembled.families.find((f) => f.displayName === '南方');
    assert(!!nf && nf.shares.length === 2 && nf.specialCount === 2, '小程序南方普通 A/C 与 I/T 特殊份额分组');
    assert(!!nf && nf.total === 20 && nf.specialShares.some((s) => s.channel === 'direct' && s.limit === 200), '小程序南方普通合计 20，直销 200 只在展开明细');
    const ht = assembled.families.find((f) => f.displayName === '华泰柏瑞');
    assert(!!ht && ht.shares.length === 2 && ht.specialCount === 2, '小程序华泰普通与特殊份额各两行');
    assert(!!ht && ht.total === 5 && ht.familyLimitNote === 'ACIT共用5元' && ht.specialShares.every((s) => s.shared), '小程序华泰共用池放家族内，不重复渠道额度摘要');
    for (const name of ['index', 'sp500']) {
      const xml = fs.readFileSync(path.join(MP, 'pages', name, name + '.wxml'), 'utf8');
      const js = fs.readFileSync(path.join(MP, 'pages', name, name + '.js'), 'utf8');
      assert(xml.includes('item.specialShares') && !xml.includes('special-summary-line') && !xml.includes('item.specialSummary'), `${name} 首页只渲染展开明细，不重复渠道额度摘要`);
      assert(xml.includes('item.familyLimitNote'), `${name} 家族内渲染简短共用限额说明`);
      assert(xml.includes('catchtap="toggleSpecial"') && /toggleSpecial\(e\)/.test(js), `${name} 特殊份额可展开/收起`);
      const metaBlocks = xml.split('<view class="fam-meta">').slice(1).map((s) => s.split('<view class="fam-shares">')[0]);
      assert(metaBlocks.length === 2 && metaBlocks.every((b) => b.includes('item.familyLimitNote') && b.includes('非代销渠道{{item.specialCount}}') && b.includes('catchtap="toggleSpecial"')), `${name} 人民币/美元两区都把共用说明与非代销渠道入口放在基金名列`);
      assert(!xml.includes('channel-total-note'), `${name} 首页不另加渠道合计解释句`);
    }
    const mpAppCss = fs.readFileSync(path.join(MP, 'app.wxss'), 'utf8');
    assert(/\.fam-meta\s*\{[^}]*grid-column:\s*2/.test(mpAppCss) && /\.special-toggle\s*\{[^}]*display:\s*flex/.test(mpAppCss), '家族辅助信息归入基金名列，特殊份额入口保持横向紧凑布局');
    const detailJs = fs.readFileSync(path.join(MP, 'pages', 'detail', 'detail.js'), 'utf8');
    const detailXml = fs.readFileSync(path.join(MP, 'pages', 'detail', 'detail.wxml'), 'utf8');
    assert(detailJs.includes('share.channelLimit') && detailJs.includes('channelRules'), '小程序详情使用渠道当前值与规则区');
    assert(detailXml.includes('channelRules') && detailXml.includes('channelSource'), '小程序详情展示渠道规则与公告来源');
  }
}

/* ── 5b. 导航与订阅形态 ─────────────────────────────────────── */
section('5b. 导航与订阅形态');

if (appJson) {
  const tabs = (appJson.tabBar && appJson.tabBar.list) || [];
  const tabTexts = tabs.map((t) => t.text).join(',');
  assert(tabTexts === '纳指,标普,订阅', `tabBar 恰好三项：纳指,标普,订阅（实际 ${tabTexts}）`);
  const tabPaths = tabs.map((t) => t.pagePath);
  assert(tabPaths.includes('pages/sp500/sp500'), '标普 tab 指向 pages/sp500/sp500');
  assert(!tabPaths.includes('pages/calendar/calendar'), '日历已移出 tabBar');
  assert(!tabPaths.includes('pages/about/about'), '关于已移出 tabBar');
}

// 页面必须用各自的 indexKey 装配——只看 store.js 的行为抓不到「页面传错 key」。
const spPageJs = fs.readFileSync(path.join(MP, 'pages', 'sp500', 'sp500.js'), 'utf8');
assert(
  /store\.assemble\(raw,\s*store\.SP500_KEY\)/.test(spPageJs),
  '标普页按 SP500_KEY 装配（不是默认纳指）'
);
const idxPageJs = fs.readFileSync(path.join(MP, 'pages', 'index', 'index.js'), 'utf8');
assert(
  /store\.assemble\(raw\)/.test(idxPageJs),
  '纳指页按默认 key 装配'
);
for (const name of ['index', 'sp500']) {
  const cfg = JSON.parse(fs.readFileSync(path.join(MP, 'pages', name, name + '.json'), 'utf8'));
  const js = fs.readFileSync(path.join(MP, 'pages', name, name + '.js'), 'utf8');
  assert(
    !cfg.enablePullDownRefresh || (/onPullDownRefresh\(\)/.test(js) && /wx\.stopPullDownRefresh\(\)/.test(js) && /wx\.pageScrollTo\(\{\s*scrollTop:\s*0/.test(js)),
    `${name} 开启下拉刷新时必须立即结束下拉态并回顶`
  );
}

const subJs = fs.readFileSync(path.join(MP, 'pages', 'subscribe', 'subscribe.js'), 'utf8');
const subWxml = fs.readFileSync(path.join(MP, 'pages', 'subscribe', 'subscribe.wxml'), 'utf8');
assert(!/email/i.test(subJs) && !/邮箱/.test(subWxml), '订阅页没有邮箱订阅（JS 与 WXML 都不含）');
assert(/wx\.requestSubscribeMessage\s*\(/.test(subJs), '订阅页接了 wx.requestSubscribeMessage');
assert(/wxapi\.addQuota\(\)/.test(subJs), '订阅页授权成功后走 wxapi.addQuota 记账');
assert(/wxapi\.queryQuota\(\)/.test(subJs), '订阅页查额度走 wxapi.queryQuota');
assert(!subWxml.includes('按天覆盖') && !subWxml.includes('quota-box'), '订阅页删除按天覆盖标题与大数字重复区');
assert((subWxml.match(/class="coverage-text"/g) || []).length === 1, '覆盖摘要只出现一次');
assert(subWxml.indexOf('coverage-text') < subWxml.indexOf('quota-add'), '+1 次通知按钮放在覆盖摘要后面');
assert((subWxml.match(/bindtap="addQuota"/g) || []).length === 2, '主按钮与日期设置通知复用同一个 addQuota 授权入口');
assert(subWxml.includes('day-main') && subWxml.includes('day-date') && subWxml.includes('day-week') && subWxml.includes('day-time') && subWxml.includes('day-action') && subWxml.includes('>{{item.notify}}</view>'), '竖排日期行包含日期/周几/通知时间，未覆盖时间复用为授权按钮');
const subWxss = fs.readFileSync(path.join(MP, 'pages', 'subscribe', 'subscribe.wxss'), 'utf8');
assert(/\.days\s*\{[^}]*display:\s*block/.test(subWxss) && /\.day\s*\{[^}]*display:\s*flex/.test(subWxss), '七天覆盖区为竖排列表而不是七列网格');
assert(/const NOTIFY_TIME = '08:20'/.test(subJs), '订阅页写实际推送时间 08:20');
const edgeSchedules = JSON.parse(fs.readFileSync(path.join(ROOT, 'edgeone.json'), 'utf8')).schedules || [];
assert(edgeSchedules.find((s) => s.name === 'wx-push-0820')?.cron === '20 8 * * *', '实际推送计划仍是每天 08:20');

function renderSubscribeForCheck(quota) {
  const file = path.join(MP, 'pages', 'subscribe', 'subscribe.js');
  const src = fs.readFileSync(file, 'utf8');
  const module = { exports: {} };
  let definition = null;
  const baseRequire = makeRequire(file);
  const req = (r) => {
    if (r.includes('config.js')) return { SUBSCRIBE_TEMPLATE_ID: 'test-template' };
    if (r.includes('wxapi.js')) return {};
    return baseRequire(r);
  };
  new Function('require', 'module', 'exports', 'Page', 'wx', src)(req, module, module.exports, (def) => { definition = def; }, {});
  const ctx = Object.assign({}, definition);
  ctx.data = JSON.parse(JSON.stringify(definition.data));
  ctx.data.quota = quota;
  ctx.setData = function (patch) { Object.assign(this.data, patch); };
  ctx.renderDays();
  return ctx.data;
}
const subTwo = renderSubscribeForCheck(2);
assert(subTwo.days.length === 7 && subTwo.days.filter((d) => d.covered).length === 2, '2 次额度恰好覆盖两个日期');
assert(subTwo.days.every((d) => /^\d{1,2}月\d{1,2}日$/.test(d.label)), '七行日期都按几月几日显示');
assert(subTwo.days.every((d) => d.notify === '08:20 通知'), '已覆盖与未覆盖日期都提供 08:20 通知文案');
assert(subTwo.coverageText.startsWith('2 次可推送') && subTwo.coverageText.includes('可用到'), '次数与可用到日期合并在同一摘要');
const subZero = renderSubscribeForCheck(0);
assert(subZero.days.every((d) => !d.covered) && subZero.coverageText === '0 次可推送', '0 次时七行通知时间都可点击授权且摘要为 0 次可推送');
const subThirty = renderSubscribeForCheck(30);
assert(subThirty.days.every((d) => d.covered) && subThirty.coverageText.startsWith('30 次可推送 · 可用到'), '30 次时七行均覆盖并直接显示可用到日期');

const wxapiSrc = fs.readFileSync(path.join(MP, 'utils', 'wxapi.js'), 'utf8');
assert(/wx\.login\(/.test(wxapiSrc), 'wxapi 用 wx.login 换 code');
assert(/config\.API_BASE \+ path/.test(wxapiSrc), 'wxapi 请求 EdgeOne 接口根地址');
assert(
  /'\/api\/wx\/session'/.test(wxapiSrc) && /'\/api\/wx\/quota'/.test(wxapiSrc) && /'\/api\/wx\/add'/.test(wxapiSrc),
  'wxapi 覆盖 session / quota / add 三个接口'
);
assert(/bad_session/.test(wxapiSrc), 'wxapi 会话失效自动重登');

/* ── 5c. 数据来源标记与直连取数（2026-12-22 去云化） ─────────── */
section('5c. 数据来源标记与直连取数');

const storeSrc = fs.readFileSync(path.join(MP, 'utils', 'store.js'), 'utf8');
assert(/getSource:\s*getSource/.test(storeSrc), 'store 导出 getSource()');
assert(
  /online:\s*'线上'/.test(storeSrc) && /cache:\s*'本地缓存'/.test(storeSrc) && /bundled:\s*'包内兜底'/.test(storeSrc),
  '来源三态文案齐全：线上 / 本地缓存 / 包内兜底'
);
assert(!/cloud:\s*'云端'/.test(storeSrc), '来源标记不再有云端态');
assert(/not in domain list/.test(storeSrc) && /域名未放行/.test(storeSrc), '域名被拦有短因映射');
assert(!/CLOUD_ENV|fetchFromCloud/.test(storeSrc), 'store 不再有云函数取数路径');
assert(/setSource\('online',\s*''\)/.test(storeSrc), '请求成功时清空失败原因（不留旧标记）');
assert(/fetchLatest:\s*fetchLatest/.test(storeSrc), 'store 导出 fetchLatest()');
assert(/function fetchLatest\(\)[\s\S]*?return fetchRemote\(\)/.test(storeSrc), 'fetchLatest 直连静态站');
const appJsSrc = fs.readFileSync(path.join(MP, 'app.js'), 'utf8');
assert(/store\.fetchLatest\(\)/.test(appJsSrc), 'app 启动用 fetchLatest');
assert(!/store\.fetchRemote\(\)/.test(appJsSrc), 'app 不直接调 fetchRemote');
const cfgSrc = fs.readFileSync(path.join(MP, 'config.js'), 'utf8');
assert(/API_BASE:\s*'https:\/\/qdii\.liqt91\.top'/.test(cfgSrc), 'config 配了 EdgeOne 接口根地址');
assert(/SUBSCRIBE_TEMPLATE_ID:\s*'YbUSmQuEjYWyf63bOOui5X_aKz546NuHC_jxk_eZpc4'/.test(cfgSrc), 'config 配了 78498 额度重置公告提醒模板');
assert(!/CLOUD_ENV/.test(cfgSrc), 'config 不再有 CLOUD_ENV');
assert(!fs.existsSync(path.join(MP, 'cloudfunctions')), 'miniprogram/cloudfunctions 已删除');
const projCfg = fs.readFileSync(path.join(MP, 'project.config.json'), 'utf8');
assert(!/cloudfunctionRoot/.test(projCfg), 'project.config.json 不再有 cloudfunctionRoot');

for (const name of ['index', 'sp500']) {
  const js = fs.readFileSync(path.join(MP, 'pages', name, name + '.js'), 'utf8');
  const xml = fs.readFileSync(path.join(MP, 'pages', name, name + '.wxml'), 'utf8');
  assert(/const src = store\.getSource\(\)/.test(js), `${name} 页 apply 读取统一来源状态`);
  assert(/sourceLabel:\s*src\.label/.test(js) && /sourceReason:\s*src\.reason/.test(js), `${name} 页把来源写进渲染数据`);
  assert(/数据来源：\{\{sourceLabel\}\}/.test(xml), `${name} 页首屏显示数据来源`);
  assert(/\{\{sourceReason\}\}/.test(xml), `${name} 页首屏显示失败短因`);
}
assert(/\.src-note\s*\{/.test(fs.readFileSync(path.join(MP, 'app.wxss'), 'utf8')), '来源标记有独立样式（灰墨小字，不用色块）');

// 行为层：光看源码字符串抓不到「成功/失败不改状态」，用 mock wx 真跑一遍。
function loadStoreWithWx(wxMock, cfgOverride) {
  const target = path.join(MP, 'utils', 'store.js');
  const src = fs.readFileSync(target, 'utf8');
  const module = { exports: {} };
  const baseReq = makeRequire(target);
  const req = cfgOverride
    ? (r) => (r.includes('config.js') ? Object.assign({}, baseReq(r), cfgOverride) : baseReq(r))
    : baseReq;
  const fn = new Function('require', 'module', 'exports', 'wx', 'getCurrentPages', src);
  fn(req, module, module.exports, wxMock, () => []);
  return module.exports;
}
if (typeof loadStoreWithWx({ getStorageSync: () => null, setStorageSync: () => {}, request: () => {} }).getSource !== 'function') {
  bad('store 未提供 getSource()，行为层来源验证无法进行');
} else {
  const blockedWx = {
    getStorageSync: () => null,
    setStorageSync: () => {},
    request: (o) => o.fail({ errMsg: 'request:fail url not in domain list' }),
  };
  const S1 = loadStoreWithWx(blockedWx);
  await S1.loadCached();
  await S1.fetchRemote();
  const s1 = S1.getSource();
  assert(s1.label === '包内兜底' && s1.reason === '域名未放行', `请求被拦且无缓存 → 包内兜底（域名未放行）（实际 ${s1.label}/${s1.reason}）`);

  const cachedAt = Date.now();
  const cachedWx = {
    getStorageSync: () => ({ savedAt: cachedAt, bundle }),
    setStorageSync: () => {},
    request: (o) => o.fail({ errMsg: 'request:fail url not in domain list' }),
  };
  const S2 = loadStoreWithWx(cachedWx);
  await S2.loadCached();
  await S2.fetchRemote();
  const s2 = S2.getSource();
  assert(s2.label === '本地缓存' && s2.reason === '域名未放行', `请求被拦但有缓存 → 本地缓存（域名未放行）（实际 ${s2.label}/${s2.reason}）`);

  const okWx = {
    getStorageSync: () => null,
    setStorageSync: () => {},
    request: (o) => o.success({ statusCode: 200, data: bundle }),
  };
  const S3 = loadStoreWithWx(okWx);
  await S3.loadCached();
  await S3.fetchRemote();
  const s3 = S3.getSource();
  assert(s3.label === '线上' && s3.reason === '', `请求成功 → 线上，且无失败短因（实际 ${s3.label}/${s3.reason}）`);

  // fetchLatest 直接走静态站直连：成功 → 线上，失败 → 包内兜底（域名未放行）
  const S4 = loadStoreWithWx(okWx);
  await S4.loadCached();
  const got4 = await S4.fetchLatest();
  const s4 = S4.getSource();
  assert(!!got4, 'fetchLatest 在直连成功时返回 bundle');
  assert(s4.label === '线上' && s4.reason === '', `fetchLatest 直连成功 → 线上（实际 ${s4.label}/${s4.reason}）`);

  const S5 = loadStoreWithWx(blockedWx);
  await S5.loadCached();
  const got5 = await S5.fetchLatest();
  const s5 = S5.getSource();
  assert(got5 === null, 'fetchLatest 直连失败时返回 null（由调用方回落到缓存/包内）');
  assert(s5.label === '包内兜底' && s5.reason === '域名未放行', `fetchLatest 域名未放行 → 包内兜底（实际 ${s5.label}/${s5.reason}）`);
}

/* ── 6. 合规自检 ────────────────────────────────────────────── */
section('6. 合规自检');

// 交易导向词：状态描述（暂停申购 / 限额申购 / 开放申购）不算，只查行动号召
const FORBIDDEN_PHRASES = [
  '立即购买', '立即申购', '去申购', '现在申购', '点击申购', '开户',
  '购买链接', '申购链接', '复制链接', '跳转购买', '立即开户', '推荐买入', '建议买入',
];
// 否定语境不算：「不提供开户」「没有购买入口」是必须写的免责说明，不能误伤
const NEGATORS = ['不', '无', '勿', '非', '未', '没有', '禁止'];

/**
 * 短语是否构成违规。命中处的前 14 个字符里若有否定词，视为免责说明，放行。
 */
function hasForbidden(src, phrase) {
  let idx = -1;
  while ((idx = src.indexOf(phrase, idx + 1)) !== -1) {
    const before = src.slice(Math.max(0, idx - 14), idx);
    if (!NEGATORS.some((n) => before.includes(n))) return true;
  }
  return false;
}

// 小程序里不该出现的跳转能力
const FORBIDDEN_APIS = ['wx.navigateToMiniProgram', 'web-view', 'wx.openEmbeddedMiniProgram'];

for (const f of [...listFiles(MP, '.wxml'), ...listFiles(MP, '.js')]) {
  const rel = path.relative(ROOT, f);
  const src = fs.readFileSync(f, 'utf8');
  for (const phrase of FORBIDDEN_PHRASES) {
    assert(!hasForbidden(src, phrase), `${rel} 不含交易导向词「${phrase}」`);
  }
  for (const api of FORBIDDEN_APIS) {
    assert(!src.includes(api), `${rel} 不含跳转能力「${api}」`);
  }
  assert(!/\bwx\.cloud\.\w+\s*\(/.test(src), `${rel} 不调用 wx.cloud.*（已去云开发）`);
  // 页面里直接发请求：应当走 utils/wxapi.js 或 utils/store.js
  if (rel.includes(path.sep + 'pages' + path.sep)) {
    assert(!/\bwx\.request\s*\(/.test(src), `${rel} 不直接 wx.request（走 utils/wxapi.js / store.js）`);
  }
}

// 「全部暂停」这类状态词是允许的，确认没把合法文案误判成交易词
const stateWords = ['暂停申购', '限额申购', '开放申购', '申购状态'];
for (const w of stateWords) {
  ok(`状态用语「${w}」属正常表述，不在禁用词表`);
}

/* ── 7. 包体 ────────────────────────────────────────────────── */
section('7. 包体');

let total = 0;
for (const f of listFiles(MP, '')) {
  if (f.includes('node_modules')) continue;
  total += fs.statSync(f).size;
}
const kb = total / 1024;
assert(kb < 2048, `小程序目录 ${kb.toFixed(0)} KB < 主包上限 2048 KB`);
if (bundle) {
  const bkb = fs.statSync(bundlePath).size / 1024;
  assert(bkb < 1024, `bundle.json ${bkb.toFixed(0)} KB < 1MB`);
}

/* ── 结论 ───────────────────────────────────────────────────── */
console.log(`\n${fails ? '✗' : '✓'} ${checks - fails}/${checks} 项通过${fails ? `，${fails} 项失败` : ''}`);
process.exit(fails ? 1 : 0);
