#!/usr/bin/env node
/**
 * 微信订阅接口冒烟（零外网）：mock fetch / Blob 真跑 5 个 EdgeOne 函数。
 * 覆盖：session 登录换 token、quota/add 会话鉴权与封顶、push 的 nonce 防护
 * （时间窗 / 当日闸 / CRON_SECRET 绕过）、订阅消息发送与三种 errcode 扣减口径、
 * ping 探活不泄漏 token、所有请求带 User-Agent、edgeone.json 第 4 条 schedule 契约。
 *
 * 用法：node scripts/wx-api-smoke.mjs
 */
import { readFileSync } from 'node:fs';

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) {
    pass++;
  } else {
    fail++;
    console.log(`FAIL  ${name}${detail ? '  → ' + detail : ''}`);
  }
}

const EO = JSON.parse(readFileSync(new URL('../edgeone.json', import.meta.url), 'utf8'));
const EO_NONCE = '1440685b9dca09d0c26840248fdfac205ed0b4f1ddbe1ac4';
const ENV = {
  WX_APPID: 'wxaf6c0c1d8253e6a1',
  WX_APPSECRET: 'fake-secret',
  WX_TPL_ID: 'tpl-fake-001',
  WX_TPL_FIELDS: JSON.stringify({ time4: 'time', thing5: 'quota' }),
  WX_TPL_STATE: 'trial',
  DISPATCH_NONCE: EO_NONCE,
  CRON_SECRET: 'cron-secret-123',
};

function makeBlob() {
  const m = new Map();
  const reads = [];
  return {
    _m: m,
    _reads: reads,
    _throwOnGet: false,
    _throwOnSet: false,
    async get(k, opts) {
      reads.push({ k, opts });
      if (this._throwOnGet) throw new Error('blob get failed');
      return m.has(k) ? m.get(k) : null;
    },
    async set(k, v) {
      if (this._throwOnSet) throw new Error('blob set failed');
      m.set(k, String(v));
    },
    async list(opts = {}) {
      const keys = [...m.keys()].filter((k) => !opts.prefix || k.startsWith(opts.prefix));
      return { blobs: keys.map((key) => ({ key })), directories: [] };
    },
  };
}

let fetchImpl = () => {};
let fetchCalls = [];
let storeCalls = [];
let wxBlob = null;
let jobsBlob = null;

function makeFetch(url, body, headers) {
  return new Request(url || 'https://qdii.liqt91.top/api/wx/test', {
    method: 'POST',
    body: body === undefined ? '' : JSON.stringify(body),
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
  });
}
function getReq(url = 'https://qdii.liqt91.top/api/wx/x') {
  return new Request(url);
}

function loadFn(name) {
  const src = readFileSync(new URL(`../edge-functions/api/wx/${name}.js`, import.meta.url), 'utf8')
    .replace(/^\s*import\s+\{[^}]+\}\s+from\s+['"]@edgeone\/pages-blob['"];?\s*$/m, '')
    .replace(/export async function /g, 'async function ');
  const factory = new Function(
    'Response', 'fetch', 'crypto', 'getStore',
    src + '\nreturn { onRequestPost, onRequestGet };'
  );
  return factory(
    Response,
    (...args) => { fetchCalls.push(args); return fetchImpl(...args); },
    globalThis.crypto,
    (opts) => {
      storeCalls.push(opts);
      return opts.name === 'jobs-guard' ? jobsBlob : wxBlob;
    }
  );
}

const session = loadFn('session');
const quota = loadFn('quota');
const add = loadFn('add');
const push = loadFn('push');
const ping = loadFn('ping');

const BUNDLE = {
  shares: {},
  summaries: {
    ndx: { headline: '今天 8 家开门，1084 元可投', summaryDelta: '较上个交易日 +200', updatedLabel: '12-22 08:07', opened: 8, total: 1084 },
    sp500: { headline: '标普 3 家开门，300 元可投', summaryDelta: '较上个交易日 -50', updatedLabel: '12-22 08:07', opened: 3, total: 300 },
  },
};

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function setNow(ms) {
  const real = Date.now;
  Date.now = () => ms;
  return () => { Date.now = real; };
}

function reset() {
  wxBlob = makeBlob();
  jobsBlob = makeBlob();
  fetchCalls = [];
  storeCalls = [];
  fetchImpl = (url, init) => {
    const u = String(url);
    if (u.includes('jscode2session')) {
      return jsonResp({ openid: 'openid_abc', session_key: 'SK_SHOULD_NOT_LEAK' });
    }
    if (u.includes('stable_token')) return jsonResp({ access_token: 'ACCESS_TOKEN_SECRET' });
    if (u.includes('message/subscribe/send')) return jsonResp({ errcode: 0, errmsg: 'ok' });
    if (u.includes('ndx-bundle.json')) return jsonResp(BUNDLE);
    return jsonResp({ errcode: 40001, errmsg: 'unexpected url ' + u });
  };
}

function seedToken(openid = 'openid_abc', exp = Date.now() + 3600000) {
  wxBlob._m.set('sess_tok123', JSON.stringify({ openid, exp }));
  return 'tok123';
}

// ── session ───────────────────────────────────────────────────
reset();
check('session GET → 405', (await session.onRequestGet()).status === 405);
{
  const r = await session.onRequestPost({ request: makeFetch('', { code: 'c' }), env: {} });
  check('缺 WX_APPSECRET → 500 wechat_not_configured', r.status === 500 && (await r.json()).error === 'wechat_not_configured');
}
{
  const r = await session.onRequestPost({ request: makeFetch('', {}), env: ENV });
  check('空 code → 400 bad_code', r.status === 400 && (await r.json()).error === 'bad_code');
}
fetchImpl = () => jsonResp({ errcode: 40029, errmsg: 'invalid js_code' });
{
  const r = await session.onRequestPost({ request: makeFetch('', { code: 'bad' }), env: ENV });
  const j = await r.json();
  check('微信 jscode2session 报错 → 502 wechat_error', r.status === 502 && j.error === 'wechat_error' && j.errcode === 40029);
}
reset();
wxBlob._m.set('sub_openid_abc', JSON.stringify({ quota: 4, updatedAt: '2026-12-22' }));
{
  const r = await session.onRequestPost({ request: makeFetch('', { code: 'good' }), env: ENV });
  const j = await r.json();
  check('session 成功 → 200 ok + 48 位 hex token', r.status === 200 && j.ok === true && /^[0-9a-f]{48}$/.test(j.token));
  check('session 返回已有额度 4', j.quota === 4);
  check('session 不泄漏 openid 与 session_key', !JSON.stringify(j).includes('openid_abc') && !JSON.stringify(j).includes('SK_SHOULD_NOT_LEAK'));
  const stored = JSON.parse(wxBlob._m.get('sess_' + j.token));
  check('session 存 sess_<token>，含 openid 与 30 天 exp', stored.openid === 'openid_abc' && stored.exp - Date.now() > 29 * 86400000);
  check('session 所有请求带 User-Agent', fetchCalls.every((c) => c[1] && c[1].headers && c[1].headers['user-agent']));
}
reset();
wxBlob = null;
{
  const r = await session.onRequestPost({ request: makeFetch('', { code: 'good' }), env: ENV });
  check('session Blob 不可用 → 500 blob_not_available', r.status === 500 && (await r.json()).error === 'blob_not_available');
}

// ── quota ─────────────────────────────────────────────────────
reset();
check('quota GET → 405', (await quota.onRequestGet()).status === 405);
{
  const r = await quota.onRequestPost({ request: makeFetch('', {}) });
  check('quota 无 token → 401 bad_session', r.status === 401 && (await r.json()).error === 'bad_session');
}
{
  const t = seedToken('openid_abc', Date.now() - 1000);
  const r = await quota.onRequestPost({ request: makeFetch('', {}, { Authorization: 'Bearer ' + t }), env: ENV });
  check('quota token 过期 → 401 bad_session', r.status === 401 && (await r.json()).error === 'bad_session');
}
{
  const t = seedToken();
  const readStart = wxBlob._reads.length;
  wxBlob._m.set('sub_openid_abc', JSON.stringify({ quota: 7 }));
  const r = await quota.onRequestPost({ request: makeFetch('', {}, { Authorization: 'Bearer ' + t }), env: ENV });
  check('quota Bearer 有效 → 200 quota=7', r.status === 200 && (await r.json()).quota === 7);
  check('quota 读取全部用 strong 一致性', wxBlob._reads.every((x) => x.opts && x.opts.consistency === 'strong'));
  const r2 = await quota.onRequestPost({ request: makeFetch('', { token: t }), env: ENV });
  check('quota 也接受 body.token', r2.status === 200 && (await r2.json()).quota === 7);
  check('quota 第二次复用 session 缓存（sess 只读 1 次）', wxBlob._reads.slice(readStart).filter((x) => x.k === 'sess_tok123').length === 1);
}

// ── add ───────────────────────────────────────────────────────
reset();
{
  const r = await add.onRequestPost({ request: makeFetch('', {}), env: ENV });
  check('add 无 token → 401 bad_session', r.status === 401);
}
{
  const t = seedToken();
  const r = await add.onRequestPost({ request: makeFetch('', {}, { Authorization: 'Bearer ' + t }), env: ENV });
  const j = await r.json();
  check('add 首次 → quota=1', r.status === 200 && j.quota === 1 && j.capped === false);
  check('add 写 sub_openid_abc', JSON.parse(wxBlob._m.get('sub_openid_abc')).quota === 1);
  const r2 = await add.onRequestPost({ request: makeFetch('', {}, { Authorization: 'Bearer ' + t }), env: ENV });
  check('add 第二次 → quota=2', (await r2.json()).quota === 2);
  check('add 第二次复用 session 缓存（sess 只读 1 次）', wxBlob._reads.filter((x) => x.k === 'sess_tok123').length === 1);
}
{
  const t = seedToken();
  wxBlob._m.set('sub_openid_abc', JSON.stringify({ quota: 60 }));
  const r = await add.onRequestPost({ request: makeFetch('', {}, { Authorization: 'Bearer ' + t }), env: ENV });
  const j = await r.json();
  check('add 封顶 60 → capped=true 且不累积', j.quota === 60 && j.capped === true && JSON.parse(wxBlob._m.get('sub_openid_abc')).quota === 60);
}

// ── push 鉴权 / 时间窗 / 当日闸 ───────────────────────────────
const CST_0820 = Date.parse('2026-12-22T00:20:00Z'); // 北京 08:20
reset();
check('push GET → 405', (await push.onRequestGet()).status === 405);
{
  const r = await push.onRequestPost({ request: makeFetch('', {}), env: ENV });
  check('push 无鉴权 → 401 unauthorized', r.status === 401 && (await r.json()).error === 'unauthorized');
}
{
  const r = await push.onRequestPost({ request: makeFetch('', { nonce: 'wrong' }), env: ENV });
  check('push nonce 错 → 401 unauthorized', r.status === 401);
}
{
  const restore = setNow(Date.parse('2026-12-22T02:00:00Z')); // 北京 10:00
  try {
    const r = await push.onRequestPost({ request: makeFetch('', { nonce: EO_NONCE }), env: ENV });
    check('push nonce 窗口外 → 403 outside_window', r.status === 403 && (await r.json()).error === 'outside_window');
    check('outside_window 不调微信接口', fetchCalls.length === 0);
  } finally {
    restore();
  }
}
{
  const restore = setNow(CST_0820);
  try {
    jobsBlob._m.set('job_sent_wx_push_2026-12-22', JSON.stringify({ at: 'already' }));
    const r = await push.onRequestPost({ request: makeFetch('', { nonce: EO_NONCE }), env: ENV });
    check('push nonce 同日已触发 → 409 already_triggered_today', r.status === 409 && (await r.json()).error === 'already_triggered_today');
    check('409 不调微信接口', fetchCalls.length === 0);
  } finally {
    restore();
  }
}
{
  const restore = setNow(Date.parse('2026-12-22T15:00:00Z')); // 北京 23:00
  try {
    const r = await push.onRequestPost({ request: makeFetch('', { cron_secret: ENV.CRON_SECRET }), env: ENV });
    check('CRON_SECRET 绕过时间窗与当日闸 → 200', r.status === 200 && (await r.json()).ok === true);
  } finally {
    restore();
  }
}

// ── push 发送与扣减口径 ───────────────────────────────────────
function seedSubs() {
  wxBlob._m.set('sub_u1', JSON.stringify({ quota: 2 }));
  wxBlob._m.set('sub_u2', JSON.stringify({ quota: 1 }));
  wxBlob._m.set('sub_u3', JSON.stringify({ quota: 0 }));
  wxBlob._m.set('sess_other', JSON.stringify({ openid: 'other', exp: Date.now() + 3600000 }));
}
reset();
seedSubs();
{
  const restore = setNow(CST_0820);
  try {
    const r = await push.onRequestPost({ request: makeFetch('', { nonce: EO_NONCE }), env: ENV });
    const j = await r.json();
    check('push 成功 → total=2 sent=2', r.status === 200 && j.total === 2 && j.sent === 2 && j.failed === 0 && j.skipped === 1, JSON.stringify(j));
    check('发送成功后才扣 1 次', JSON.parse(wxBlob._m.get('sub_u1')).quota === 1 && JSON.parse(wxBlob._m.get('sub_u2')).quota === 0);
    check('nonce 执行后落当日闸', !!jobsBlob._m.get('job_sent_wx_push_2026-12-22'));
    check('写 push_last 摘要', JSON.parse(wxBlob._m.get('push_last')).sent === 2);
    const sends = fetchCalls.filter((c) => String(c[0]).includes('message/subscribe/send'));
    check('发送 2 条，且带 user-agent', sends.length === 2 && sends.every((c) => c[1].headers['user-agent'] === 'qdii-limit-wx-api'));
    const body = JSON.parse(sends[0][1].body);
    check('78498 模板映射 time4/thing5，时间合法且今日可投摘要 ≤20 字', body.template_id === 'tpl-fake-001' && body.miniprogram_state === 'trial' && body.data.time4.value === '2026-12-22 08:20' && body.data.thing5.value === '今日可投：纳指1084元；标普300元' && body.data.thing5.value.length <= 20, JSON.stringify(body.data));
    check('不回传 access_token 明文', !JSON.stringify(j).includes('ACCESS_TOKEN_SECRET'));
  } finally {
    restore();
  }
}

// 休市日照常发送（用户订阅的是「每天能不能买」），但必须写清休市与原因，
// 绝不能把最近交易日额度说成「今日可投」。
for (const [label, cal, expect] of [
  ['周末两市休市', { s: 'BOTH_CLOSED', cr: '周末', ur: '周末' }, '今日休市（周末）'],
  ['圣诞节美股休市', { s: 'US_CLOSED', cr: '正常交易', ur: '圣诞节', uh: '圣诞节' }, '今晚美股休市（圣诞节）'],
]) {
  reset();
  seedSubs();
  fetchImpl = (u) => {
    if (String(u).includes('message/subscribe/send')) return jsonResp({ errcode: 0, errmsg: 'ok' });
    if (String(u).includes('ndx-bundle.json')) {
      return jsonResp(Object.assign({}, BUNDLE, { snapDate: '2026-12-23', calendar: { '2026-12-22': cal } }));
    }
    return jsonResp({ access_token: 'ACCESS_TOKEN_SECRET' });
  };
  const restore = setNow(CST_0820);
  try {
    const r = await push.onRequestPost({ request: makeFetch('', { nonce: EO_NONCE }), env: ENV });
    const j = await r.json();
    const sends = fetchCalls.filter((c) => String(c[0]).includes('message/subscribe/send'));
    const body = JSON.parse(sends[0][1].body);
    check(`${label} 推送不跳过、仍扣额度`, r.status === 200 && j.total === 2 && j.sent === 2 && j.failed === 0 && j.skipped === 1, JSON.stringify(j));
    check(`${label} 写清休市与原因、不写「今日可投」`, body.data.thing5.value.includes(expect) && !body.data.thing5.value.includes('今日可投') && body.data.thing5.value.length <= 20, JSON.stringify(body.data));
  } finally {
    restore();
  }
}
reset();
seedSubs();
fetchImpl = (u) => {
  if (String(u).includes('message/subscribe/send')) return jsonResp({ errcode: 43101, errmsg: 'user refuse to accept' });
  if (String(u).includes('ndx-bundle.json')) return jsonResp(BUNDLE);
  return jsonResp({ access_token: 'ACCESS_TOKEN_SECRET' });
};
{
  const r = await push.onRequestPost({ request: makeFetch('', { cron_secret: ENV.CRON_SECRET }), env: ENV });
  const j = await r.json();
  check('43101 拒收 → 不扣次数，清 quota=0', j.sent === 0 && JSON.parse(wxBlob._m.get('sub_u1')).quota === 0 && JSON.parse(wxBlob._m.get('sub_u2')).quota === 0, JSON.stringify(j));
}
reset();
seedSubs();
fetchImpl = (u) => {
  if (String(u).includes('message/subscribe/send')) return jsonResp({ errcode: 47003, errmsg: 'invalid template data' });
  if (String(u).includes('ndx-bundle.json')) return jsonResp(BUNDLE);
  return jsonResp({ access_token: 'ACCESS_TOKEN_SECRET' });
};
{
  const r = await push.onRequestPost({ request: makeFetch('', { cron_secret: ENV.CRON_SECRET }), env: ENV });
  const j = await r.json();
  check('47003 模板错 → failed=2 且不扣额度', j.failed === 2 && JSON.parse(wxBlob._m.get('sub_u1')).quota === 2, JSON.stringify(j));
}
reset();
seedSubs();
fetchImpl = () => jsonResp({ errcode: 40001, errmsg: 'invalid credential' });
{
  const r = await push.onRequestPost({ request: makeFetch('', { cron_secret: ENV.CRON_SECRET }), env: ENV });
  check('stable_token 失败 → 502 upstream_error', r.status === 502 && (await r.json()).error === 'upstream_error');
}
reset();
seedSubs();
{
  const r = await push.onRequestPost({ request: makeFetch('', { cron_secret: ENV.CRON_SECRET }), env: Object.assign({}, ENV, { WX_TPL_ID: '' }) });
  check('缺 WX_TPL_ID → 500 not_configured', r.status === 500 && (await r.json()).error === 'not_configured');
}

// ── ping ──────────────────────────────────────────────────────
reset();
check('ping GET → 405', (await ping.onRequestGet()).status === 405);
{
  const r = await ping.onRequestPost({ request: makeFetch('', {}), env: ENV });
  check('ping 无 CRON_SECRET → 401', r.status === 401);
}
{
  const r = await ping.onRequestPost({ request: makeFetch('', { cron_secret: ENV.CRON_SECRET }), env: Object.assign({}, ENV, { WX_APPSECRET: '' }) });
  check('ping 缺配置 → 500 not_configured', r.status === 500 && (await r.json()).error === 'not_configured');
}
{
  const r = await ping.onRequestPost({ request: makeFetch('', { cron_secret: ENV.CRON_SECRET }), env: ENV });
  const j = await r.json();
  check('ping 成功 → ok:true errcode:0，不含 token', r.status === 200 && j.ok === true && j.errcode === 0 && !JSON.stringify(j).includes('ACCESS_TOKEN_SECRET'));
  check('ping 调微信带 User-Agent', fetchCalls.every((c) => c[1].headers['user-agent'] === 'qdii-limit-wx-api'));
}
fetchImpl = () => jsonResp({ errcode: 40001, errmsg: 'invalid credential' });
{
  const r = await ping.onRequestPost({ request: makeFetch('', { cron_secret: ENV.CRON_SECRET }), env: ENV });
  const j = await r.json();
  check('ping 微信失败 → 502 带 errcode', r.status === 502 && j.ok === false && j.errcode === 40001);
}

// ── edgeone.json 第 4 条 schedule 契约 ───────────────────────
{
  const s = EO.schedules.find((x) => x.name === 'wx-push-0820');
  check('wx-push-0820 存在且 cron=20 8（在 08:07 抓数后、08:00–09:00 窗口内）', !!s && s.cron === '20 8 * * *' && s.timezone === 'Asia/Shanghai');
  check('wx-push-0820 path/method/payload 与 push.js 一致', !!s && s.path === '/api/wx/push' && s.method === 'POST' && s.payload && s.payload.nonce === EO_NONCE && Object.keys(s.payload).length === 1);
}

console.log(`\n${fail === 0 ? '全部通过' : '存在失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
