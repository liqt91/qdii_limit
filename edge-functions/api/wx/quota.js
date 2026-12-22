// POST /api/wx/quota —— 查当前用户的剩余推送次数（替代云函数 notify action=query）。
// 鉴权：Authorization: Bearer <token> 或 body.token（由 /api/wx/session 签发）。
// 存储：Blob wx-subs（sess_<token> → openid，sub_<openid> → {quota, updatedAt}）。
// 本文件保持自包含（不 import 其他边缘函数入口）：边缘函数按入口独立打包。

import { getStore } from '@edgeone/pages-blob';

const BLOB_STORE = 'wx-subs';
const SESSION_CACHE_TTL_MS = 45000;
const sessionCache = new Map();

async function readSession(store, token) {
  const hit = sessionCache.get(token);
  if (hit && hit.expiresAt > Date.now()) return hit.sess;
  const raw = await store.get(`sess_${token}`, { consistency: 'strong' });
  if (!raw) return null;
  const sess = JSON.parse(raw);
  if (sess && sess.openid && Number.isFinite(sess.exp) && sess.exp > Date.now()) {
    sessionCache.set(token, { sess, expiresAt: Math.min(sess.exp, Date.now() + SESSION_CACHE_TTL_MS) });
  }
  return sess;
}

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

export async function onRequestPost({ request }) {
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
  const token = bearer || data.token;
  if (!token) return json({ ok: false, error: 'bad_session' }, 401);

  let store = null;
  try {
    store = getBlob();
  } catch (e) {
    console.error('[wx/quota] Blob 不可用：', e.message || e);
  }
  if (!store) return json({ ok: false, error: 'blob_not_available' }, 500);
  let sess;
  const sessionStarted = Date.now();
  try {
    sess = await readSession(store, token);
  } catch (e) {
    console.error('[wx/quota] session 读取失败：', e.message || e);
  }
  const sessionMs = Date.now() - sessionStarted;
  if (!sess || !sess.openid || !Number.isFinite(sess.exp) || sess.exp <= Date.now()) {
    return json({ ok: false, error: 'bad_session', hint: '会话已失效，重新登录' }, 401);
  }

  const quotaStarted = Date.now();
  let quota = 0;
  try {
    const sub = await store.get(`sub_${sess.openid}`, { consistency: 'strong' });
    if (sub) {
      const o = JSON.parse(sub);
      if (o && Number.isFinite(o.quota)) quota = Math.max(0, Math.floor(o.quota));
    }
  } catch (e) {
    console.error('[wx/quota] 额度读取失败：', e.message || e);
  }
  console.info('[wx/quota] timing', JSON.stringify({ sessionMs, quotaMs: Date.now() - quotaStarted }));
  return json({ ok: true, quota });
}

export async function onRequestGet() {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
