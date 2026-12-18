/**
 * 运行时配置。改这里，不要改业务代码。
 *
 * 数据来源：API_BUNDLE 指向静态站托管的 bundle（由 refresh.yml 每天重新生成），
 * 小程序冷启动用 wx.request 拉它，失败回落缓存/包内数据——不需要云开发。
 * 需在小程序后台把 qdii.liqt91.top 加进 request 合法域名（一次性、免费）。
 *
 * 微信推送（订阅消息）需要三个值，缺一不可：
 *   1. CLOUD_ENV             云开发环境 ID（小程序 → 云开发 → 设置）
 *   2. SUBSCRIBE_TEMPLATE_ID 订阅消息模板 ID（后台 → 订阅消息 → 公共模板）
 *   3. 云函数 notify 的环境变量 TPL_ID / TPL_FIELDS（见该函数头部与 README）
 * 留空时订阅页会明确提示「未配置」，不会假装成功。
 * ★ 小程序没有邮箱订阅——q 明确要求只做微信通知。
 */
module.exports = {
  /** 每日刷新的 bundle（静态 JSON，与域名同站），小程序数据源 */
  API_BUNDLE: 'https://qdii.liqt91.top/ndx-bundle.json',

  /** 微信推送的云开发环境 ID；留空=订阅页提示未配置 */
  CLOUD_ENV: '',

  /** 订阅消息模板 ID；留空=订阅页提示未配置 */
  SUBSCRIBE_TEMPLATE_ID: '',

  /** 网页版地址：只在「关于」页作为纯文本给出，不做成可点跳转 */
  SITE_URL: 'https://qdii.liqt91.top',
  SITE_NAME: '纳指开门日报',

  /** 缓存 key 与最长有效期（小时） */
  CACHE_KEY: 'ndx_bundle_cache',
  CACHE_MAX_AGE_H: 12,
};
