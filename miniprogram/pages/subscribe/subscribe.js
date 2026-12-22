/**
 * 订阅页：微信订阅通知一条通道。
 *
 * 平台规则是「一次授权 = 一条消息」。所以这里用攒次数的办法：
 * 每点一次按钮就请求一次订阅授权，用户允许了才记一条发送额度；攒够 N 次就能推 N 天。
 * 登录换 token、查额度、攒额度都走 EdgeOne 接口（utils/wxapi.js），
 * 存在 Blob wx-subs 里（换设备、清缓存都不丢），不再依赖云开发环境。
 *
 * ★ 没有邮箱订阅——q 明确要求小程序只做微信通知。
 */
const config = require('../../config.js');
const wxapi = require('../../utils/wxapi.js');

Page({
  data: {
    templateReady: false,
    quota: null,
    quotaMsg: '',
    msgClass: '',
    busy: false,
    busyText: '',
  },

  onLoad() {
    this.setData({ templateReady: !!(config.SUBSCRIBE_TEMPLATE_ID) });
    // 查询只放 onShow：onLoad + onShow 各查一次会在首开时重复登录、重复请求。
  },

  onShow() {
    this.queryQuota();
  },

  queryQuota() {
    return wxapi.queryQuota()
      .then((r) => {
        this.setData({
          quota: typeof r.quota === 'number' ? r.quota : 0,
          quotaMsg: '',
          msgClass: '',
        });
      })
      .catch((e) => {
        this.setData({ quotaMsg: '查询失败：' + (e && e.message ? e.message : e), msgClass: 'is-err' });
      });
  },

  /** 攒一次发送额度：先请求订阅授权，用户允许了才记次数 */
  addQuota() {
    if (this.data.busy) return;
    if (!config.SUBSCRIBE_TEMPLATE_ID) {
      this.setData({ quotaMsg: '还没配置订阅消息模板（config.js 的 SUBSCRIBE_TEMPLATE_ID）', msgClass: 'is-err' });
      return;
    }
    this.setData({ busy: true, busyText: '等待授权…', quotaMsg: '', msgClass: '' });

    wx.requestSubscribeMessage({
      tmplIds: [config.SUBSCRIBE_TEMPLATE_ID],
      success: (res) => {
        const state = res[config.SUBSCRIBE_TEMPLATE_ID];
        if (state !== 'accept') {
          this.setData({
            busy: false,
            busyText: '',
            msgClass: 'is-err',
            quotaMsg: state === 'reject'
              ? '你拒绝了通知授权，之后不会再弹窗。可在「设置-小程序-通知」里重新打开。'
              : '这次没有授权成功。',
          });
          return;
        }
        this.setData({ busyText: '正在保存 +1…', quotaMsg: '已授权，正在保存…', msgClass: '' });
        wxapi.addQuota()
          .then((r) => {
            this.setData({
              busy: false,
              busyText: '',
              quota: typeof r.quota === 'number' ? r.quota : this.data.quota,
              quotaMsg: r.capped ? '已到上限，攒太多了用不完。' : '已保存，可推送次数 +1。',
              msgClass: r.capped ? 'is-err' : 'is-ok',
            });
          })
          .catch((e) => {
            this.setData({ busy: false, busyText: '', quotaMsg: '记账失败：' + (e && e.message ? e.message : e), msgClass: 'is-err' });
          });
      },
      fail: (e) => {
        this.setData({ busy: false, busyText: '', quotaMsg: '请求授权失败：' + (e && e.errMsg ? e.errMsg : e), msgClass: 'is-err' });
      },
    });
  },
});
