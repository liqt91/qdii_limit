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
const fmt = require('../../utils/format.js');
const NOTIFY_TIME = '08:20'; // 与 edgeone.json 的 wx-push-0820（cron 20 8 * * *）一致

Page({
  data: {
    templateReady: false,
    quota: null,
    quotaMsg: '',
    msgClass: '',
    busy: false,
    busyText: '',
    days: [],
    coverageText: '',
  },

  onLoad() {
    const cached = wxapi.getCachedQuota();
    this.setData({
      templateReady: !!(config.SUBSCRIBE_TEMPLATE_ID),
      quota: cached,
      quotaMsg: cached === null ? '正在读取订阅次数…' : '正在更新…',
    });
    this._addQueue = Promise.resolve();
    this._pendingAdd = 0;
    this._syncVersion = 0;
    this.renderDays();
    // 查询只放 onShow：onLoad + onShow 各查一次会在首开时重复登录、重复请求。
  },

  /** 按每天 08:20 推送估算：今天已过点就从明天开始，剩余次数能覆盖到哪天。 */
  renderDays() {
    const quota = typeof this.data.quota === 'number' ? Math.max(0, this.data.quota) : 0;
    const today = fmt.todayCST();
    const first = fmt.shiftDate(today, fmt.nowHM() >= NOTIFY_TIME ? 1 : 0);
    const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const days = [];
    for (let i = 0; i < 7; i++) {
      const date = fmt.shiftDate(first, i);
      days.push({
        date,
        label: `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`,
        week: week[fmt.dowOf(date)],
        covered: i < quota,
        notify: `${NOTIFY_TIME} 通知`,
      });
    }
    let coverageText = '0 次可推送';
    if (quota > 0) {
      const last = fmt.shiftDate(first, quota - 1);
      coverageText = `${quota} 次可推送 · 可用到 ${last.slice(5)}（${week[fmt.dowOf(last)]}）`;
    }
    if (this.data.quota === null) coverageText = '正在读取…';
    this.setData({ days, coverageText });
  },

  onShow() {
    wx.setNavigationBarTitle({ title: '订阅' });
    const tabbar = this.getTabBar && this.getTabBar();
    if (tabbar) tabbar.setData({ selected: 2 });
    this.renderDays();
    this.queryQuota();
  },

  queryQuota() {
    const version = this._syncVersion || 0;
    return wxapi.queryQuota()
      .then((r) => {
        if (this._pendingAdd || version !== (this._syncVersion || 0)) return;
        this.setData({
          quota: typeof r.quota === 'number' ? r.quota : 0,
          quotaMsg: '',
          msgClass: '',
        });
        this.renderDays();
      })
      .catch((e) => {
        if (this._pendingAdd || version !== (this._syncVersion || 0)) return;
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
        const baseQuota = typeof this.data.quota === 'number' ? this.data.quota : 0;
        this._pendingAdd = (this._pendingAdd || 0) + 1;
        this.setData({
          busy: false,
          busyText: '',
          quota: baseQuota + 1,
          quotaMsg: '已授权，后台同步…',
          msgClass: '',
        });
        this.renderDays();
        this._addQueue = this._addQueue
          .then(() => wxapi.addQuota())
          .then((r) => {
            this._pendingAdd = Math.max(0, (this._pendingAdd || 1) - 1);
            this._syncVersion = (this._syncVersion || 0) + 1;
            const pending = this._pendingAdd;
            this.setData({
              quota: typeof r.quota === 'number' ? r.quota + pending : this.data.quota,
              quotaMsg: pending > 0 ? '后台同步…' : r.capped ? '已到上限，本次没有增加。' : '已保存，次数已更新。',
              msgClass: pending > 0 ? '' : r.capped ? 'is-err' : 'is-ok',
            });
            this.renderDays();
          })
          .catch((e) => {
            this._pendingAdd = Math.max(0, (this._pendingAdd || 1) - 1);
            this._syncVersion = (this._syncVersion || 0) + 1;
            this.setData({
              quota: Math.max(0, this.data.quota - 1),
              quotaMsg: '有一次同步失败，已撤回：' + (e && e.message ? e.message : e),
              msgClass: 'is-err',
            });
            this.renderDays();
          });
      },
      fail: (e) => {
        this.setData({ busy: false, busyText: '', quotaMsg: '请求授权失败：' + (e && e.errMsg ? e.errMsg : e), msgClass: 'is-err' });
      },
    });
  },
});
