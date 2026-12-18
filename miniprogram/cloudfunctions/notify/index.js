/**
 * 云函数：订阅消息额度与每日推送
 *
 * 动作：
 *   action=query     查当前用户还剩几次推送额度（要用户上下文）
 *   action=add       攒额度（用户点一次「+1 次通知」= 一次授权 = 一条）
 *   action=test      自检：读线上 bundle + 渲染模板数据，不发消息、不扣额度
 *   action=dispatch  每日推送：给所有额度 > 0 的用户发一条，发成功才扣一次
 *
 * 额度存在云数据库（不是本地存储）：换设备、清缓存、重新安装都不影响。
 * 发送失败**不扣**额度——用户攒了 50 次结果一次都没发出去，是最坏的体验。
 *
 * ★ 模板配置走环境变量，不在代码里写死模板 ID：
 *   TPL_ID             订阅消息模板 ID（小程序后台 → 订阅消息 → 公共模板）
 *   TPL_FIELDS         JSON，模板字段 → 内容类型，例：
 *                      {"thing1":"headline","thing2":"summary","date3":"date"}
 *                      内容类型：headline / summary / date / 其他=纯文本
 *   TPL_STATE          miniprogramState：trial（体验版）/ formal（正式版），默认 trial
 *   BUNDLE_URL         线上 bundle 地址，默认 https://qdii.liqt91.top/ndx-bundle.json
 *
 * ★ 数据不再从云存储下载：bundle 现在由 refresh.yml 推到静态站，云存储那份早就不更新了。
 *   云函数用 Node 内置 https 拉线上 JSON（云函数出网不受 request 合法域名限制）。
 *
 * 定时触发：dispatch 要在云开发控制台给本函数配定时触发器（每天 14:50），
 * 开发工具里改 config.json 无效。详见 miniprogram/README.md。
 */
const cloud = require('wx-server-sdk');
const https = require('https');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;

const COLLECTION = 'subs';
const MAX_QUOTA = 60;

const DISPATCH = {
  templateId: process.env.TPL_ID || '',
  fields: parseFields(process.env.TPL_FIELDS),
  miniprogramState: process.env.TPL_STATE || 'trial',
  page: 'pages/index/index',
  bundleUrl: process.env.BUNDLE_URL || 'https://qdii.liqt91.top/ndx-bundle.json',
};

function parseFields(raw) {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

/** 云函数里拉线上 bundle：Node 内置 https，无第三方依赖，不受 request 合法域名限制。 */
function fetchBundle(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 8000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 4 * 1024 * 1024) req.destroy(new Error('bundle 太大'));
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error('bundle 不是合法 JSON'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('拉取超时')));
    req.on('error', reject);
  });
}

/** 把两个指数的摘要拼成一条推送文本。summary 是老字段（纳指），summaries 是分指数的。 */
async function readSummary() {
  const bundle = await fetchBundle(DISPATCH.bundleUrl);
  const summaries = bundle.summaries || {};
  const keys = Object.keys(summaries);
  if (!keys.length && bundle.summary) return { headline: bundle.summary.headline, text: pushText(bundle.summary) };
  if (!keys.length) return null;
  const parts = keys.map((k) => summaries[k]);
  return {
    headline: parts[0].headline,
    text: parts.map(pushText).join('；'),
    updatedLabel: parts[0].updatedLabel,
  };
}

function pushText(s) {
  return `${s.headline}。${s.summaryDelta || ''}`.trim();
}

exports.main = async (event) => {
  const action = (event && event.action) || 'query';

  // ── 取数：小程序拉最新 bundle 的水管 ──
  // 真机 wx.request 被第三方平台的合法域名白名单拦住（2026-12-18 实测「包内兜底」），
  // wx.cloud.callFunction 走微信私有协议、不占 request 合法域名；云函数出网也不受限，
  // 所以由本函数 https.get 静态站 bundle 再回传。不经过云存储、不需要 CI 密钥。
  // 返回体积 ≈ bundle.json（当前 208 KB），远低于云函数返回上限。
  if (action === 'bundle') {
    try {
      const bundle = await fetchBundle(DISPATCH.bundleUrl);
      if (!bundle || !bundle.shares) return { ok: false, error: '线上 bundle 没有份额数据' };
      return { ok: true, bundle: bundle, fetchedAt: Date.now() };
    } catch (e) {
      return { ok: false, error: '拉线上数据失败：' + (e && e.message ? e.message : e) };
    }
  }

  // ── 自检：不发消息、不扣额度，验证模板配置 + 线上数据 + 字段渲染都通 ──
  if (action === 'test') {
    const out = {
      ok: false,
      templateId: DISPATCH.templateId ? '已配置' : '未配置（环境变量 TPL_ID）',
      fields: Object.keys(DISPATCH.fields),
      state: DISPATCH.miniprogramState,
      bundleUrl: DISPATCH.bundleUrl,
    };
    if (!DISPATCH.templateId) {
      out.error = '模板未配置：先在云函数环境变量里设 TPL_ID';
      return out;
    }
    try {
      const summary = await readSummary();
      if (!summary) {
        out.error = '线上 bundle 没有摘要数据';
        return out;
      }
      out.summary = summary.text;
      out.data = buildData(summary);
      out.ok = true;
      return out;
    } catch (e) {
      out.error = '拉线上数据失败：' + (e && e.message ? e.message : e);
      return out;
    }
  }

  // ── 定时推送：不需要用户上下文 ──
  if (action === 'dispatch') {
    if (!DISPATCH.templateId) return { ok: false, error: '模板未配置（环境变量 TPL_ID）' };
    let summary;
    try {
      summary = await readSummary();
    } catch (e) {
      return { ok: false, error: '拉线上数据失败：' + (e && e.message ? e.message : e) };
    }
    if (!summary) return { ok: false, error: '线上 bundle 没有摘要数据' };

    let sent = 0;
    let failed = 0;
    let cursor = 0;
    const pageSize = 100;
    for (;;) {
      const res = await db
        .collection(COLLECTION)
        .where({ quota: _.gt(0) })
        .skip(cursor)
        .limit(pageSize)
        .get();
      const list = res.data || [];
      if (!list.length) break;
      for (const u of list) {
        try {
          await cloud.openapi.subscribeMessage.send({
            touser: u._id,
            templateId: DISPATCH.templateId,
            page: DISPATCH.page,
            miniprogramState: DISPATCH.miniprogramState,
            data: buildData(summary),
          });
          await db.collection(COLLECTION).doc(u._id).update({ data: { quota: _.inc(-1) } });
          sent++;
        } catch (e) {
          failed++; // 不扣额度
        }
      }
      cursor += list.length;
      if (list.length < pageSize) break;
    }
    return { ok: true, sent: sent, failed: failed };
  }

  // ── 以下都要用户上下文 ──
  const ctx = cloud.getWXContext();
  const openid = ctx.OPENID;
  if (!openid) return { ok: false, error: '拿不到 openid' };

  if (action === 'query') {
    const cur = await db
      .collection(COLLECTION)
      .doc(openid)
      .get()
      .catch(() => null);
    const quota = cur && cur.data && typeof cur.data.quota === 'number' ? cur.data.quota : 0;
    return { ok: true, quota: quota };
  }

  if (action === 'add') {
    let count = Number(event.count);
    if (!isFinite(count) || count < 1) count = 1;
    if (count > 10) count = 10; // 单次最多加 10，攒 50 次要点 5 下太累

    const cur = await db
      .collection(COLLECTION)
      .doc(openid)
      .get()
      .catch(() => null);
    const have = cur && cur.data && typeof cur.data.quota === 'number' ? cur.data.quota : 0;
    if (have >= MAX_QUOTA) return { ok: true, quota: have, capped: true };

    const add = Math.min(count, MAX_QUOTA - have);
    try {
      await db.collection(COLLECTION).doc(openid).update({ data: { quota: _.inc(add), updatedAt: Date.now() } });
    } catch (e) {
      // 文档还不存在 → 建一个
      await db.collection(COLLECTION).doc(openid).set({ data: { quota: add, updatedAt: Date.now() } });
    }
    const after = await db.collection(COLLECTION).doc(openid).get();
    const quota = after && after.data && typeof after.data.quota === 'number' ? after.data.quota : 0;
    return { ok: true, quota: quota, capped: quota >= MAX_QUOTA };
  }

  return { ok: false, error: '未知动作：' + action };
};

/**
 * 把摘要填进模板字段。
 * 字段名由申请的模板决定，用环境变量 TPL_FIELDS 映射；没配映射就按 thing1 猜。
 * 字段名对不上会报 47003——那是模板配错了，不是数据问题——不扣额度，改好重试即可。
 */
function buildData(summary) {
  const text = summary.text || `${summary.headline}。`.trim();
  const data = {};
  for (const key of Object.keys(DISPATCH.fields)) {
    const kind = DISPATCH.fields[key];
    if (kind === 'headline') data[key] = { value: cut(summary.headline, 20) };
    else if (kind === 'summary') data[key] = { value: cut(text, 20) };
    else if (kind === 'date') data[key] = { value: summary.updatedLabel || '今日' };
    else data[key] = { value: cut(text, 20) };
  }
  if (!Object.keys(data).length) {
    data.thing1 = { value: cut(text, 20) };
  }
  return data;
}

/** 微信 thing 类型字段最多 20 个字符，超了会报 47003。 */
function cut(s, n) {
  const str = String(s == null ? '' : s);
  return str.length > n ? str.slice(0, n - 1) + '…' : str;
}
