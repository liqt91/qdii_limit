const app = getApp();
const store = require('../../utils/store.js');
const fmt = require('../../utils/format.js');

/** 份额详情：结构与网页 /f/<code> 一致；外链在小程序内改为复制地址。 */
Page({
  data: {
    ready: false,
    notFound: false,
    code: '',
    name: '',
    detailMeta: '',
    homePath: '/pages/index/index',
    homeLabel: '← 返回纳斯达克100',
    dataDate: '',
    status: '',
    heroLabel: '',
    heroClass: '',
    limitText: '',
    limitUnit: '',
    hasMissing: false,
    extLinks: [],
    history: [],
    anns: [],
  },

  onLoad(q) {
    this.code = q && q.code ? q.code : '';
    this.load();
  },

  onShow() {
    if (this.code) this.load();
  },

  onBundleUpdate() {
    this.load();
  },

  load() {
    const b = app.globalData.bundle;
    if (b) {
      this.apply(b);
      return;
    }
    store.loadCached().then((cached) => {
      if (cached) this.apply(cached);
    });
  },

  goHome() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack();
      return;
    }
    wx.reLaunch({ url: this.data.homePath });
  },

  copyExtLink(e) {
    const url = e.currentTarget.dataset.url;
    if (url) wx.setClipboardData({ data: url });
  },

  apply(raw) {
    const share = raw && raw.shares ? raw.shares.find((s) => s.code === this.code) : null;
    if (!share) {
      this.setData({ ready: true, notFound: true });
      return;
    }

    const allHistory = share.history || [];
    const newest = allHistory[allHistory.length - 1];
    const history = allHistory.slice(-30).reverse().map(function (d) {
      return {
        date: d.d,
        statusLabel: fmt.STATUS_LABEL[d.s] || '',
        statusClass: fmt.statusClass(d.s),
        amountText: d.l !== null && d.l !== undefined ? d.l + ' 元' : d.s === 'LIMITED' ? '待核验' : '—',
      };
    });
    const anns = ((raw.announcements && raw.announcements[this.code]) || []).map((a) => ({
      date: a.date,
      dateShort: a.date.slice(5),
      action: a.action,
      title: a.title,
    }));
    const hasLimit = share.limit !== null && share.limit !== undefined;
    const currencyLabel = share.currency === 'USD' ? '美元' : '人民币';
    const isSp = share.indexKey === '标普500';
    const heroClass = hasLimit ? 'is-open' : share.status === 'STOPPED' ? 'is-stop' : share.status === 'CLOSED' ? 'is-closed' : '';

    this.setData({
      ready: true,
      notFound: false,
      code: share.code,
      name: share.name,
      detailMeta: `${share.code} · ${share.company} · ${share.indexKey} · ${share.cls} 类 · ${currencyLabel}`,
      homePath: isSp ? '/pages/sp500/sp500' : '/pages/index/index',
      homeLabel: `← 返回${share.indexKey}`,
      dataDate: newest ? newest.d : raw.snapDate || '',
      status: share.status,
      heroLabel: hasLimit ? '单日最多可投（代销）' : '当前申购状态',
      heroClass,
      limitText: hasLimit ? String(share.limit) : fmt.STATUS_LABEL[share.status] || '',
      limitUnit: hasLimit ? '元' : '',
      hasMissing: share.limitMissing === true,
      extLinks: [
        { name: '天天基金', url: `https://fund.eastmoney.com/${share.code}.html` },
        { name: '新浪财经', url: `https://finance.sina.com.cn/fund/quotes/${share.code}/bc.shtml` },
        { name: '晨星网', url: `https://www.morningstar.cn/fund/${share.code}.html` },
      ],
      history,
      anns,
    });
  },
});
