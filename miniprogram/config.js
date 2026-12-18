/**
 * 运行时配置。改这里，不要改业务代码。
 *
 * 数据来源：API_BUNDLE 指向静态站托管的 bundle（由 refresh.yml 每天重新生成），
 * 小程序冷启动用 wx.request 拉它，失败回落缓存/包内数据——不需要云开发。
 * 需在小程序后台把 qdii.liqt91.top 加进 request 合法域名（一次性、免费）。
 *
 * 订阅消息模板 ID：SUBSCRIBE_TEMPLATE_ID 留空时订阅按钮提示「未配置」；
 * 邮箱订阅走 API_SUBSCRIBE/API_UNSUBSCRIBE。订阅次数走云函数（CLOUD_ENV 留空=未启用，
 * 与本次数据接入无关，保留占位避免订阅页逻辑改动）。
 */
module.exports = {
  /** 每日刷新的 bundle（静态 JSON，与域名同站），小程序数据源 */
  API_BUNDLE: 'https://qdii.liqt91.top/ndx-bundle.json',

  /** 订阅次数的云开发环境；留空=该能力未启用（不在本次数据接入范围） */
  CLOUD_ENV: '',

  SUBSCRIBE_TEMPLATE_ID: '',

  /** 邮箱订阅接口（由云函数转发，避开小程序的 request 合法域名限制） */
  API_SUBSCRIBE: 'https://qdii.liqt91.top/api/subscribe',
  API_UNSUBSCRIBE: 'https://qdii.liqt91.top/api/unsubscribe',

  /** 网页版地址：只在「关于」页作为纯文本给出，不做成可点跳转 */
  SITE_URL: 'https://qdii.liqt91.top',
  SITE_NAME: '纳指开门日报',

  /** 缓存 key 与最长有效期（小时） */
  CACHE_KEY: 'ndx_bundle_cache',
  CACHE_MAX_AGE_H: 12,
};
