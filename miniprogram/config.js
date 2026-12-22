/**
 * 运行时配置。改这里，不要改业务代码。
 *
 * 数据：API_BUNDLE 是静态站托管的每日 bundle（refresh.yml 生成），
 *   小程序用 wx.request 直连（需在 mp 后台把 https://qdii.liqt91.top
 *   配进 request 合法域名），失败回落本地缓存 / 包内 data/bundle.js。
 *
 * 微信推送（订阅消息）走 EdgeOne Functions + Blob，不依赖云开发环境：
 *   API_BASE              EdgeOne 接口根地址（与 API_BUNDLE 同域名）
 *   SUBSCRIBE_TEMPLATE_ID 订阅消息模板 ID（后台 → 订阅消息 → 公共模板）
 *   服务端另需 EdgeOne 环境变量 WX_APPID / WX_APPSECRET / WX_TPL_ID /
 *   WX_TPL_FIELDS / WX_TPL_STATE（见 docs/ops/小程序无云函数-方案B.md）
 * 留空时订阅页会明确提示「未配置」，不会假装成功。
 * ★ 小程序没有邮箱订阅——q 明确要求只做微信通知。
 */
module.exports = {
  /** EdgeOne 接口根地址（/api/wx/* 与静态站同域名） */
  API_BASE: 'https://qdii.liqt91.top',

  /** 每日刷新的 bundle（静态 JSON，与域名同站） */
  API_BUNDLE: 'https://qdii.liqt91.top/ndx-bundle.json',

  /** 订阅消息模板 ID：额度重置公告提醒（模板编号 78498） */
  SUBSCRIBE_TEMPLATE_ID: 'YbUSmQuEjYWyf63bOOui5X_aKz546NuHC_jxk_eZpc4',

  /** 网页版地址：只在「关于」页作为纯文本给出，不做成可点跳转 */
  SITE_URL: 'https://qdii.liqt91.top',
  SITE_NAME: '纳指开门日报',

  /** 缓存 key 与最长有效期（小时） */
  CACHE_KEY: 'ndx_bundle_cache',
  CACHE_MAX_AGE_H: 12,
};
