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
    const cached = wxapi.getCachedQuota();
    this.setData({
      templateReady: !!(config.SUBSCRIBE_TEMPLATE_ID),
      quota: cached,
      quotaMsg: cached === null ? '正在读取订阅次数…' : '正在更新…',
    });
    // 查询只放 onShow：onLoad + onShow 各查一次会在首开时重复登录、重复请求。
  },

  onShow() {
    this.queryQuota();
  },

  queryQuota() {
    return wxapi.queryQuota()
      .then((r) => {
        if (this._pendingAdd) return;
        this.setData({
          quota: typeof r.quota === 'number' ? r.quota : 0,
          quotaMsg: '',
          msgClass: '',
        });
      })
      .catch((e) => {
        if (this._pendingAdd) return;
        const hasCached = typeof this.data.quota === 'number';
        this.setData({
          quotaMsg: (hasCached ? '更新失败，显示上次保存次数：' : '查询失败：') + (e && e.message ? e.message : e),
          msgClass: 'is-err',
        });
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
        const previousQuota = this.data.quota;
        const baseQuota = typeof previousQuota === 'number' ? previousQuota : 0;
        this._pendingAdd = true;
        this.setData({
          busyText: '正在同步 +1…',
          quota: baseQuota + 1,
          quotaMsg: '已授权，正在同步…',
          msgClass: '',
        });
        wxapi.addQuota()
          .then((r) => {
            this._pendingAdd = false;
            this.setData({
              busy: false,
              busyText: '',
              quota: typeof r.quota === 'number' ? r.quota : baseQuota,
              quotaMsg: r.capped ? '已到上限，本次没有增加。' : '已保存，可推送次数 +1。',
              msgClass: r.capped ? 'is-err' : 'is-ok',
            });
          })
          .catch((e) => {
            this._pendingAdd = false;
            this.setData({
              busy: false,
              busyText: '',
              quota: previousQuota,
              quotaMsg: '同步失败，本次未计入：' + (e && e.message ? e.message : e),
              msgClass: 'is-err',
            });
          });
      },
      fail: (e) => {
        this.setData({ busy: false, busyText: '', quotaMsg: '请求授权失败：' + (e && e.errMsg ? e.errMsg : e), msgClass: 'is-err' });
      },
    });
  },
});
