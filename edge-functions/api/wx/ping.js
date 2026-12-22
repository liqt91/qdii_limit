// POST /api/wx/ping —— 探活：验证 EdgeOne 边缘运行时能否调通 api.weixin.qq.com。
// 鉴权：CRON_SECRET（body.cron_secret 或 Authorization: Bearer）。
// 只返回 {ok, errcode, errmsg}，绝不返回 access_token 明文。
//
// 部署后第一件事就是调它：GitHub API 已验证出网可用，但微信接口是另一条目标，
// 且此前踩过 EdgeOne fetch 默认不带 User-Agent 被 GitHub 403 的坑，须实测确认。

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
  if (!authed) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!env.WX_APPID || !env.WX_APPSECRET) {
    return json({ ok: false, error: 'not_configured', hint: '配置 WX_APPID / WX_APPSECRET 后重新部署' }, 500);
  }

  try {
    const res = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
      method: 'POST',
      headers: { 'user-agent': 'qdii-limit-wx-api', 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credential',
        appid: env.WX_APPID,
        secret: env.WX_APPSECRET,
        force_refresh: false,
      }),
    });
    const out = await res.json();
    if (!out || !out.access_token) {
      return json({ ok: false, errcode: out && out.errcode, errmsg: (out && out.errmsg) || 'HTTP ' + res.status }, 502);
    }
    return json({ ok: true, errcode: 0, errmsg: 'ok' });
  } catch (e) {
    return json({ ok: false, errcode: null, errmsg: String((e && e.message) || e).slice(0, 200) }, 502);
  }
}

export async function onRequestGet() {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
