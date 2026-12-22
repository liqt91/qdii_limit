#!/usr/bin/env node
// 每日基金目录候选盘点：在当天第一次额度抓取前运行。
// - 快照只负责发现候选，基金详情页负责确认代码/名称；绝不自动改 funds.json。
// - 同时反向检查「已有代码不在快照中」，防止把上游缺项误当成目录完整。
// - 默认按北京日期幂等；当天后续抓取跳过。上游失败写 degraded 报告但退出 0，不阻断主抓取。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchSnapshot, scanNasdaq100, scanSp500, excludeExchangeTraded } from './em-snapshot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const OUT = path.join(DATA, 'catalog-audit.json');
const FORCE = process.argv.includes('--force');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const MAX_VERIFY = 40;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeAtomic(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}
function nowCST() {
  const fmt = (opts) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', ...opts }).format(new Date());
  return { date: fmt({}), iso: fmt({ year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(' ', 'T') + '+08:00' };
}

async function verifyFundPage(code) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const res = await fetch(`https://fund.eastmoney.com/${code}.html`, {
      headers: { 'User-Agent': UA, Referer: 'https://fund.eastmoney.com/' },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const html = res.ok ? await res.text() : '';
    const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.trim() || null;
    const name = title?.replace(`(${code})基金净值_估值_行情走势—天天基金网`, '').trim() || null;
    return { code, verified: !!name, name, http: res.status };
  } catch (e) {
    return { code, verified: false, name: null, error: String(e?.message || e) };
  }
}

/** 把当日候选与历史 firstSeen 合并；返回纯数组，便于夹具做双向负向验证。 */
export function mergeCandidates(previous, current, date) {
  const old = new Map((previous || []).map((r) => [r.code, r]));
  return current
    .map((r) => ({
      code: r.code,
      name: r.name,
      indexKey: r.indexKey,
      type: r.type || null,
      verified: r.verified !== false,
      firstSeen: old.get(r.code)?.firstSeen || date,
      lastSeen: date,
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

async function main() {
  const now = nowCST();
  const previous = readJson(OUT, null);
  if (!FORCE && previous?.date === now.date && previous?.status === 'ok') {
    console.log(`目录盘点 ${now.date} 已完成，后续时点跳过（--force 可重跑）。`);
    return;
  }

  const catalog = readJson(path.join(DATA, 'funds.json'), { funds: [] }).funds || [];
  const known = new Map();
  for (const f of catalog) for (const c of f.codes) known.set(c.code, { code: c.code, indexKey: f.indexKey, name: `${f.company}${f.baseName}${c.cls}` });
  const base = { date: now.date, generatedAt: now.iso, status: 'ok', source: null, byIndex: {}, newCandidates: [], sourceOmissions: [], warnings: [] };

  const snap = await fetchSnapshot();
  if (!snap) {
    writeAtomic(OUT, { ...base, status: 'degraded', warnings: ['全市场快照不可用，本次未完成候选盘点'] });
    console.warn('::warning::目录盘点快照不可用；主额度抓取继续，下一时点会重试盘点。');
    return;
  }
  base.source = { rows: snap.rows.size, record: snap.record, showday: snap.showday };

  const allCandidates = [];
  for (const [indexKey, scan] of [['纳斯达克100', scanNasdaq100], ['标普500', scanSp500]]) {
    const scoped = scan(snap.rows);
    const { exchange, over } = excludeExchangeTraded(scoped);
    const outside = over.filter((r) => !known.has(r.code)).slice(0, MAX_VERIFY);
    const verified = [];
    for (const row of outside) {
      const page = await verifyFundPage(row.code);
      verified.push({ ...row, ...page, name: page.name || row.name, indexKey });
      if (!page.verified) base.warnings.push(`${row.code} 候选详情页暂未核实`);
    }
    const prev = previous?.byIndex?.[indexKey]?.candidates || [];
    const candidates = mergeCandidates(prev, verified, now.date);
    base.byIndex[indexKey] = {
      scoped: scoped.length,
      offExchange: over.length,
      excludedExchange: exchange.length,
      candidates,
    };
    allCandidates.push(...candidates);
  }
  base.newCandidates = allCandidates.filter((r) => r.firstSeen === now.date && r.verified);

  // 反向源健康检查：目录内代码不在快照，不代表基金消失。逐页确认后单列 sourceOmissions。
  const missingKnown = [...known.values()].filter((r) => !snap.rows.has(r.code)).slice(0, MAX_VERIFY);
  for (const row of missingKnown) {
    const page = await verifyFundPage(row.code);
    if (page.verified) base.sourceOmissions.push({ ...row, name: page.name || row.name, reason: '已有份额未出现在快照，详情页仍存在' });
    else base.warnings.push(`${row.code} 不在快照且详情页暂未核实`);
  }

  writeAtomic(OUT, base);
  console.log(`✓ 目录盘点：新增候选 ${base.newCandidates.length}；快照漏收已有份额 ${base.sourceOmissions.length}；警告 ${base.warnings.length}`);
  for (const r of base.newCandidates) console.warn(`::warning::发现名单外${r.indexKey}候选 ${r.code} ${r.name}；请人工确认渠道与限额池后补录。`);
  for (const r of base.sourceOmissions) console.warn(`::warning::快照漏收已有份额 ${r.code} ${r.name}；已用详情页确认，不按基金清盘处理。`);
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch((e) => {
    // 盘点是旁路：即使报告也写不进去，也只警告，不把当天主额度抓取一起卡死。
    console.warn(`::warning::目录盘点异常：${String(e?.message || e).slice(0, 300)}；主额度抓取继续。`);
  });
}
