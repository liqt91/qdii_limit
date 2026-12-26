// POST /api/wx/push —— 每日微信订阅消息推送（替代云函数 notify action=dispatch）。
// 定时由 edgeone.json 第 4 条 schedule wx-push-0820 触发（北京时间 08:20，在 08:07 抓数之后）。
//
// 鉴权与防滥用（nonce 公开在 edgeone.json，不能当密钥）：
//   · 带 CRON_SECRET（body 或 Authorization）：随时手动触发，不受时间窗/当日闸限制。
//   · 仅带 DISPATCH_NONCE：只允许北京时间 08:00–09:00 调用，且 jobs-guard 里
//     job_sent_wx_push_<CST日期> 未写入；执行后即落闸，同日第二次 409。
//     这样外人拿到 nonce 至多替 schedule 干活，不能半夜偷跑或反复骚扰订阅者。
//   · 与 dispatch 不同：本函数一旦开始执行就落闸（不管单条发送成败），因为重发会
//     重复打扰用户；单条失败不扣额度，下次窗口仍可再发。
//
// 配置：WX_APPID、WX_APPSECRET、WX_TPL_ID、WX_TPL_FIELDS、WX_TPL_STATE、CRON_SECRET、DISPATCH_NONCE
// 存储：Blob wx-subs（sub_<openid> / push_last）与 jobs-guard（当日闸）
// 本文件保持自包含（不 import 其他边缘函数入口）：边缘函数按入口独立打包。

import { getStore } from '@edgeone/pages-blob';

const SUBS_STORE = 'wx-subs';
const GUARD_STORE = 'jobs-guard';
const BUNDLE_URL = 'https://qdii.liqt91.top/ndx-bundle.json';
const UA = 'qdii-limit-wx-api';

function getSubs() {
  if ('WX_BLOB' in globalThis) return globalThis.WX_BLOB;
  return getStore({ name: SUBS_STORE, consistency: 'strong' });
}
function getGuard() {
  if ('JOBS_BLOB' in globalThis) return globalThis.JOBS_BLOB;
  return getStore({ name: GUARD_STORE, consistency: 'strong' });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function secretEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.length || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function cstNow(now = Date.now()) {
  return new Date(now + 8 * 3600 * 1000).toISOString();
}
function cstDate(now = Date.now()) {
  return cstNow(now).slice(0, 10);
}
function cstHM(now = Date.now()) {
  return cstNow(now).slice(11, 16);
}
function cstTimestamp(now = Date.now()) {
  return cstNow(now).slice(0, 16).replace('T', ' ');
}

function parseFields(raw) {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** 微信 thing 类型字段最多 20 字符，超了报 47003。 */
function cut(s, n) {
  const str = String(s == null ? '' : s);
  return str.length > n ? str.slice(0, n - 1) + '…' : str;
}

function pushText(s) {
  return `${s.headline}。${s.summaryDelta || ''}`.trim();
}

/** 今天休市吗、为什么。与 src/data/trading-days.ts 的 headlineForDay 逐字一致。
 *  休市日照常推送（用户已用额度订阅「每天告诉我能不能买」），但必须写清休市与原因，
 *  绝不能拿最近交易日的额度冒充「今日可投」。 */
function closedInfo(bundle, date) {
  const cal = bundle && bundle.calendar && bundle.calendar[date];
  if (!cal || !cal.s || cal.s === 'TRADING') return null;
  if (cal.s === 'US_CLOSED') {
    const headline = `今晚美股休市（${cal.uh || cal.ur || '假日'}）`;
    return { headline, quotaText: `${headline}，今日不开放申购` };
  }
  if (cal.s === 'UNKNOWN') {
    return { headline: '日历数据缺失（不猜今天开不开）', quotaText: '日历数据缺失，今日不确定' };
  }
  const reason = cal.s === 'BOTH_CLOSED'
    ? (cal.cr === cal.ur ? cal.cr : `${cal.cr}；美股${cal.ur}`)
    : cal.cr;
  const headline = `今日休市（${reason}）`;
  return { headline, quotaText: `${headline}，今日不开放申购` };
}

/** 从静态站 bundle 拼一条推送正文（沿用云函数 notify 的口径） */
async function readSummary() {
  const res = await fetch(BUNDLE_URL, {
    headers: { 'user-agent': UA, accept: 'application/json' },
  });
  if (!res.ok) throw new Error('bundle HTTP ' + res.status);
  const bundle = await res.json();
  const summaries = bundle && bundle.summaries || {};
  const keys = Object.keys(summaries);
  const closed = closedInfo(bundle, cstDate());
  if (!keys.length && bundle && bundle.summary) {
    const s = bundle.summary;
    return {
      headline: closed ? closed.headline : s.headline,
      text: closed ? `${closed.quotaText}。最近可申购交易日 ${bundle.snapDate || ''} 数据见小程序。` : pushText(s),
      quotaText: closed ? closed.quotaText : s.headline,
    };
  }
  if (!keys.length) return null;
  const parts = keys.map((k) => summaries[k]);
  const labelOf = (k) => (String(k).includes('标普') || String(k).toLowerCase().includes('sp') ? '标普' : '纳指');
  if (closed) {
    return {
      headline: closed.headline,
      text: `${closed.quotaText}。最近可申购交易日（${bundle.snapDate || ''}）${parts.map((s, i) => `${labelOf(keys[i])}${Number.isFinite(s.total) ? s.total + '元' : '见小程序'}`).join('；')}。`,
      quotaText: closed.quotaText,
      updatedLabel: parts[0].updatedLabel,
      closed: true,
    };
  }
  // 模板名「额度重置公告提醒」不可改，正文必须自己交代语义；20 字内优先保留金额。
  const quotaText = parts.every((s) => Number.isFinite(s.total))
    ? `今日可投：${parts.map((s, i) => `${labelOf(keys[i])}${s.total}元`).join('；')}`
    : parts.map((s) => s.headline).join('；');
  return {
    headline: parts[0].headline,
    text: parts.map(pushText).join('；'),
    quotaText,
    updatedLabel: parts[0].updatedLabel,
  };
}

function buildData(summary, fields) {
  const text = summary.text || `${summary.headline}。`.trim();
  const data = {};
  for (const key of Object.keys(fields)) {
    const kind = fields[key];
    if (kind === 'headline') data[key] = { value: cut(summary.headline, 20) };
    else if (kind === 'summary') data[key] = { value: cut(text, 20) };
    else if (kind === 'quota') data[key] = { value: cut(summary.quotaText || text, 20) };
    else if (kind === 'time') data[key] = { value: cstTimestamp() };
    else if (kind === 'date') data[key] = { value: cstDate() };
    else data[key] = { value: cut(text, 20) };
  }
  if (!Object.keys(data).length) data.thing1 = { value: cut(text, 20) };
  return data;
}

async function stableToken(env) {
  const res = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
    method: 'POST',
    headers: { 'user-agent': UA, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credential',
      appid: env.WX_APPID,
      secret: env.WX_APPSECRET,
      force_refresh: false,
    }),
  });
  const out = await res.json();
  if (!out || !out.access_token) {
    throw new Error('stable_token: ' + (out && out.errmsg ? out.errmsg : 'HTTP ' + res.status));
  }
  return out.access_token;
}

async function sendSubscribe(env, accessToken, openid, data) {
  const res = await fetch(
    `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(accessToken)}`,
    {
      method: 'POST',
      headers: { 'user-agent': UA, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        touser: openid,
        template_id: env.WX_TPL_ID,
        page: 'pages/index/index',
        miniprogram_state: env.WX_TPL_STATE || 'trial',
        lang: 'zh_CN',
        data,
      }),
    }
  );
  return await res.json();
}

export async function onRequestPost({ request, env }) {
  const raw = await request.text();
  if (raw.length > 4096) return json({ ok: false, error: 'too_large' }, 413);
  let data = {};
  if (raw.trim()) {
    try {
      data = JSON.parse(raw);
    } catch {
      return json({ ok: false, error: 'bad_json' }, 400);
    }
  }

  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const authed =
    !!env &&
    !!env.CRON_SECRET &&
    (secretEqual(data.cron_secret, env.CRON_SECRET) || secretEqual(bearer, env.CRON_SECRET));
  const nonceOk = !!env && !!env.DISPATCH_NONCE && secretEqual(data.nonce, env.DISPATCH_NONCE);
  if (!authed && !nonceOk) return json({ ok: false, error: 'unauthorized' }, 401);

  let guard = null;
  let subs = null;
  try {
    guard = getGuard();
    subs = getSubs();
  } catch (e) {
    console.error('[wx/push] Blob 不可用：', e.message || e);
  }
  if (!authed) {
    if (!guard || !subs) {
      return json({ ok: false, error: 'guard_not_configured', hint: 'Blob 不可用，未鉴权推送已拒绝' }, 500);
    }
    const hm = cstHM();
    if (hm < '08:00' || hm >= '09:00') {
      return json({ ok: false, error: 'outside_window', hint: 'nonce 推送只在北京时间 08:00–09:00 放行' }, 403);
    }
    const key = `job_sent_wx_push_${cstDate()}`;
    let sent = null;
    try {
      sent = await guard.get(key, { consistency: 'strong' });
    } catch (e) {
      console.error('[wx/push] 每日闸读取失败：', e.message || e);
      return json({ ok: false, error: 'guard_unavailable' }, 500);
    }
    if (sent) return json({ ok: false, error: 'already_triggered_today' }, 409);
  }

  if (!env || !env.WX_APPID || !env.WX_APPSECRET || !env.WX_TPL_ID) {
    return json({ ok: false, error: 'not_configured', hint: '配置 WX_APPID / WX_APPSECRET / WX_TPL_ID 后重新部署' }, 500);
  }

  let summary;
  let accessToken;
  try {
    summary = await readSummary();
    accessToken = await stableToken(env);
  } catch (e) {
    return json({ ok: false, error: 'upstream_error', detail: String((e && e.message) || e).slice(0, 200) }, 502);
  }
  if (!summary) return json({ ok: false, error: 'no_summary' }, 502);

  const fields = parseFields(env.WX_TPL_FIELDS);
  const tplData = buildData(summary, fields);
  let total = 0;
  let sentCount = 0;
  let failed = 0;
  let skipped = 0;
  let list = [];
  try {
    const res = await subs.list({ prefix: 'sub_', consistency: 'strong' });
    list = (res && res.blobs) || [];
  } catch (e) {
    return json({ ok: false, error: 'list_failed', detail: String((e && e.message) || e).slice(0, 200) }, 500);
  }

  for (const b of list) {
    const key = b && b.key;
    if (typeof key !== 'string' || !key.startsWith('sub_')) continue;
    const openid = key.slice(4);
    if (!openid) continue;
    let quota = 0;
    try {
      const rawSub = await subs.get(key, { consistency: 'strong' });
      if (rawSub) {
        const o = JSON.parse(rawSub);
        if (o && Number.isFinite(o.quota)) quota = Math.max(0, Math.floor(o.quota));
      }
    } catch (e) {
      failed++;
      continue;
    }
    if (quota <= 0) {
      skipped++;
      continue;
    }
    total++;
    let out;
    try {
      out = await sendSubscribe(env, accessToken, openid, tplData);
    } catch (e) {
      failed++;
      continue;
    }
    if (out && out.errcode === 0) {
      try {
        await subs.set(key, JSON.stringify({ quota: quota - 1, updatedAt: new Date().toISOString() }));
      } catch (e) {
        failed++; // 消息已发出但扣次数失败，记入失败，下次重发风险由 08:20 当日闸控制
        continue;
      }
      sentCount++;
    } else if (out && out.errcode === 43101) {
      // 用户未授权/拒收：清掉无效授权，不扣次数
      try {
        await subs.set(key, JSON.stringify({ quota: 0, updatedAt: new Date().toISOString() }));
      } catch (e) {
        console.error('[wx/push] 清无效授权失败：', e.message || e);
      }
      skipped++;
    } else {
      failed++;
    }
  }

  const result = { ok: true, total, sent: sentCount, failed, skipped };
  try {
    await subs.set('push_last', JSON.stringify({ at: new Date().toISOString(), ...result }));
  } catch (e) {
    console.error('[wx/push] push_last 写入失败：', e.message || e);
  }
  if (!authed) {
    try {
      await guard.set(`job_sent_wx_push_${cstDate()}`, JSON.stringify({ at: new Date().toISOString(), via: 'nonce' }));
    } catch (e) {
      console.error('[wx/push] 每日闸落 key 失败：', e.message || e);
    }
  }
  return json(result);
}

export async function onRequestGet() {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
