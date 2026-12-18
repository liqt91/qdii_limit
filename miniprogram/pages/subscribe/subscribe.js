const config = require('../../config.js');

/**
 * 订阅页：微信订阅通知一条通道。
 *
 * 平台规则是「一次授权 = 一条消息」。所以这里用攒次数的办法：
 * 每点一次按钮就请求一次订阅授权，用户允许了才记一条发送额度；攒够 N 次就能推 N 天。
 * 次数存在云数据库（换设备、清缓存都不丢），由云函数 notify 管理。
 *
 * ★ 没有邮箱订阅——q 明确要求小程序只做微信通知。
 */
Page({
  data: {
    cloudReady: false,
    templateReady: false,
    quota: null,
    quotaMsg: '',
    busy: false,
  },

  onLoad() {
    this.setData({
      cloudReady: !!(config.CLOUD_ENV),
      templateReady: !!(config.SUBSCRIBE_TEMPLATE_ID),
    });
    if (config.CLOUD_ENV) this.queryQuota();
  },

  onShow() {
    if (config.CLOUD_ENV) this.queryQuota();
  },

  call(name, data) {
    if (!config.CLOUD_ENV) {
      return Promise.reject(new Error('未配置云开发环境'));
    }
    if (!wx.cloud) {
      return Promise.reject(new Error('基础库不支持云开发'));
    }
    try {
      wx.cloud.init({ env: config.CLOUD_ENV, traceUser: false });
    } catch (e) {
      /* 已初始化时忽略 */
    }
    return wx.cloud.callFunction({ name: name, data: data });
  },

  queryQuota() {
    this.call('notify', { action: 'query' })
      .then((res) => {
        const r = res && res.result ? res.result : {};
        this.setData({
          quota: typeof r.quota === 'number' ? r.quota : 0,
          quotaMsg: r.ok ? '' : r.error || '',
        });
      })
      .catch((e) => {
        this.setData({ quotaMsg: '云函数调用失败：' + (e && e.message ? e.message : e) });
      });
  },

  /** 攒一次发送额度：先请求订阅授权，用户允许了才记次数 */
  addQuota() {
    if (this.data.busy) return;
    if (!config.CLOUD_ENV) {
      this.setData({ quotaMsg: '还没开通云开发环境（config.js 的 CLOUD_ENV）' });
      return;
    }
    if (!config.SUBSCRIBE_TEMPLATE_ID) {
      this.setData({ quotaMsg: '还没配置订阅消息模板（config.js 的 SUBSCRIBE_TEMPLATE_ID）' });
      return;
    }
    this.setData({ busy: true, quotaMsg: '' });

    wx.requestSubscribeMessage({
      tmplIds: [config.SUBSCRIBE_TEMPLATE_ID],
      success: (res) => {
        const state = res[config.SUBSCRIBE_TEMPLATE_ID];
        if (state !== 'accept') {
          this.setData({
            busy: false,
            quotaMsg: state === 'reject'
              ? '你拒绝了通知授权，之后不会再弹窗。可在「设置-小程序-通知」里重新打开。'
              : '这次没有授权成功。',
          });
          return;
        }
        this.call('notify', { action: 'add', count: 1 })
          .then((r) => {
            const rr = r && r.result ? r.result : {};
            this.setData({
              busy: false,
              quota: typeof rr.quota === 'number' ? rr.quota : this.data.quota,
              quotaMsg: rr.capped ? '已到上限，攒太多了用不完。' : '',
            });
          })
          .catch((e) => {
            this.setData({ busy: false, quotaMsg: '记账失败：' + (e && e.message ? e.message : e) });
          });
      },
      fail: (e) => {
        this.setData({ busy: false, quotaMsg: '请求授权失败：' + (e && e.errMsg ? e.errMsg : e) });
      },
    });
  },
});
