/**
 * 微信订阅接口客户端（EdgeOne Functions + Blob，替代云函数 notify）。
 *
 * 三个接口都在 https://qdii.liqt91.top 下，与 ndx-bundle.json 共用同一个
 * request 合法域名，不新增白名单条目：
 *   POST /api/wx/session  {code}  → 签发 30 天 token
 *   POST /api/wx/quota            → 查剩余次数
 *   POST /api/wx/add              → 攒 1 次（授权成功后调用）
 *
 * token 缓存在本地 storage；401 bad_session 自动重新登录一次。
 * 页面不直接发 wx.request，统一经本模块（见 scripts/mp-check.mjs 合规自检）。
 */
const config = require('../config.js');

const SESSION_KEY = 'wxapi_session';
let sessionPromise = null;
let quotaPromise = null;

function callOnce(path, data, token) {
  return new Promise(function (resolve, reject) {
    wx.request({
      url: config.API_BASE + path,
      method: 'POST',
      data: data || {},
      header: Object.assign(
        { 'content-type': 'application/json' },
        token ? { Authorization: 'Bearer ' + token } : {}
      ),
      success: function (res) {
        const r = res && res.data;
        if (res.statusCode >= 200 && res.statusCode < 300 && r && r.ok) {
          resolve(r);
          return;
        }
        const msg = (r && (r.errmsg || r.hint || r.error)) || 'HTTP ' + (res && res.statusCode);
        reject(new Error(msg));
      },
      fail: function (err) {
        reject(new Error((err && err.errMsg) || '网络失败'));
      },
    });
  });
}

function getCachedQuota() {
  try {
    const s = wx.getStorageSync(SESSION_KEY);
    return s && typeof s.quota === 'number' ? s.quota : null;
  } catch (e) {
    return null;
  }
}

function cacheQuota(quota) {
  if (typeof quota !== 'number') return;
  try {
    const s = wx.getStorageSync(SESSION_KEY);
    if (s && s.token) {
      s.quota = quota;
      wx.setStorageSync(SESSION_KEY, s);
    }
  } catch (e) {
    /* 缓存只负责首开即时展示，写失败不影响服务端结果 */
  }
}

function loginCode() {
  return new Promise(function (resolve, reject) {
    wx.login({
      success: function (r) {
        if (r && r.code) resolve(r.code);
        else reject(new Error('wx.login 未返回 code'));
      },
      fail: function (e) {
        reject(new Error((e && e.errMsg) || '微信登录失败'));
      },
    });
  });
}

/** 取有效会话；force=true 时强制重新登录 */
async function ensureSession(force) {
  if (!force) {
    try {
      const s = wx.getStorageSync(SESSION_KEY);
      if (s && s.token && s.expiresAt > Date.now() + 60000) return s;
    } catch (e) {
      /* 缓存不可用则重新登录 */
    }
  }
  // 首开时查询额度与用户点击 +1 可能同时发生；共享同一次登录，避免并行 wx.login/session。
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async function () {
    const code = await loginCode();
    const r = await callOnce('/api/wx/session', { code: code }, null);
    const s = { token: r.token, expiresAt: r.expiresAt, quota: r.quota };
    try {
      wx.setStorageSync(SESSION_KEY, s);
    } catch (e) {
      /* 缓存写失败不影响本次调用 */
    }
    return s;
  })();
  try {
    return await sessionPromise;
  } finally {
    sessionPromise = null;
  }
}

async function api(path, data) {
  let s = await ensureSession(false);
  try {
    return await callOnce(path, data || {}, s.token);
  } catch (e) {
    if (!/bad_session|会话已失效/.test(e && e.message ? e.message : '')) throw e;
    s = await ensureSession(true);
    return await callOnce(path, data || {}, s.token);
  }
}

async function queryQuota() {
  if (quotaPromise) return quotaPromise;
  quotaPromise = (async function () {
    const r = await api('/api/wx/quota');
    cacheQuota(r.quota);
    return r;
  })();
  try {
    return await quotaPromise;
  } finally {
    quotaPromise = null;
  }
}

async function addQuota() {
  const r = await api('/api/wx/add');
  cacheQuota(r.quota);
  return r;
}

module.exports = { ensureSession: ensureSession, getCachedQuota: getCachedQuota, queryQuota: queryQuota, addQuota: addQuota };
