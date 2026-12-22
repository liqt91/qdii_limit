// POST /api/wx/session —— 小程序登录换自建 token（替代云函数 notify 的用户上下文）。
// 小程序 wx.login() 拿 code → 本函数调微信 jscode2session 换 openid → 发 30 天有效的
// 随机 token（存 Blob wx-subs: sess_<token>），后续 /api/wx/quota、/add 用它鉴权。
// session_key 不落库、不回传；openid 只作为 Blob key 的一部分，不出现在响应里。
//
// 配置（EdgeOne 控制台环境变量）：WX_APPID、WX_APPSECRET
// 存储：Blob 命名空间 wx-subs（自动创建，读用 strong 一致性）
// 本文件保持自包含（不 import 其他边缘函数入口）：边缘函数按入口独立打包。

import { getStore } from '@edgeone/pages-blob';

const BLOB_STORE = 'wx-subs';
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

// 测试注入：smoke 用 globalThis.WX_BLOB（内存桩，null 表示模拟不可用）顶掉真实 SDK。
function getBlob() {
  if ('WX_BLOB' in globalThis) return globalThis.WX_BLOB;
  return getStore({ name: BLOB_STORE, consistency: 'strong' });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function newToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

async function jscode2session(env, code) {
  const url =
    'https://api.weixin.qq.com/sns/jscode2session' +
    `?appid=${encodeURIComponent(env.WX_APPID)}` +
    `&secret=${encodeURIComponent(env.WX_APPSECRET)}` +
    `&js_code=${encodeURIComponent(code)}` +
    '&grant_type=authorization_code';
  const res = await fetch(url, {
    headers: { 'user-agent': 'qdii-limit-wx-api', accept: 'application/json' },
  });
  return await res.json();
}

export async function onRequestPost({ request, env }) {
  if (!env || !env.WX_APPID || !env.WX_APPSECRET) {
    return json({ ok: false, error: 'wechat_not_configured', hint: '在 EdgeOne 环境变量配置 WX_APPID / WX_APPSECRET' }, 500);
  }
  const raw = await request.text();
  if (raw.length > 4096) return json({ ok: false, error: 'too_large' }, 413);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: 'bad_json' }, 400);
  }
  const code = data && data.code;
  if (typeof code !== 'string' || !code.trim()) {
    return json({ ok: false, error: 'bad_code' }, 400);
  }

  let store = null;
  try {
    store = getBlob();
  } catch (e) {
    console.error('[wx/session] Blob 不可用：', e.message || e);
  }
  if (!store) return json({ ok: false, error: 'blob_not_available' }, 500);

  let wx;
  try {
    wx = await jscode2session(env, code.trim());
  } catch (e) {
    return json({ ok: false, error: 'wechat_error', detail: String((e && e.message) || e).slice(0, 200) }, 502);
  }
  if (!wx || wx.errcode) {
    return json({ ok: false, error: 'wechat_error', errcode: wx && wx.errcode, errmsg: wx && wx.errmsg }, 502);
  }
  if (!wx.openid) return json({ ok: false, error: 'wechat_error', errmsg: 'jscode2session 未返回 openid' }, 502);

  const token = newToken();
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  try {
    await store.set(`sess_${token}`, JSON.stringify({ openid: wx.openid, exp: expiresAt }));
  } catch (e) {
    console.error('[wx/session] token 写入失败：', e.message || e);
    return json({ ok: false, error: 'blob_write_failed' }, 500);
  }

  let quota = 0;
  try {
    const rawSub = await store.get(`sub_${wx.openid}`, { consistency: 'strong' });
    if (rawSub) {
      const sub = JSON.parse(rawSub);
      if (sub && Number.isFinite(sub.quota)) quota = Math.max(0, Math.floor(sub.quota));
    }
  } catch (e) {
    // 读额度失败按 0 处理，不阻断登录
    console.error('[wx/session] 额度读取失败：', e.message || e);
  }
  return json({ ok: true, token, quota, expiresAt });
}

export async function onRequestGet() {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
