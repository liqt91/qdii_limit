const app = getApp();
const store = require('../../utils/store.js');
const fmt = require('../../utils/format.js');

/** 份额详情：网页同口径的状态、近30天记录与申购公告。 */
Page({
  data: {
    ready: false,
    notFound: false,
    code: '',
    name: '',
    detailMeta: '',
    status: '',
    heroLabel: '',
    heroClass: '',
    limitText: '',
    limitUnit: '',
    hasMissing: false,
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

  apply(raw) {
    const share = raw && raw.shares ? raw.shares.find((s) => s.code === this.code) : null;
    if (!share) {
      this.setData({ ready: true, notFound: true });
      return;
    }

    const allHistory = share.history || [];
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
    const heroClass = hasLimit ? 'is-open' : share.status === 'STOPPED' ? 'is-stop' : share.status === 'CLOSED' ? 'is-closed' : '';

    this.setData({
      ready: true,
      notFound: false,
      code: share.code,
      name: share.name,
      detailMeta: `${share.code} · ${share.company} · ${share.indexKey} · ${share.cls} 类 · ${currencyLabel}`,
      status: share.status,
      heroLabel: hasLimit ? '单日最多可投（代销）' : '当前申购状态',
      heroClass,
      limitText: hasLimit ? String(share.limit) : fmt.STATUS_LABEL[share.status] || '',
      limitUnit: hasLimit ? '元' : '',
      hasMissing: share.limitMissing === true,
      history,
      anns,
    });
  },
});
