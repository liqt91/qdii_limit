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
    channelRules: [],
    channelNote: '',
    channelSource: '',
    historyTitle: '历史记录 · 近 30 天',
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
    const hasLimit = share.channelLimit !== null && share.channelLimit !== undefined;
    const displayStatus = share.channelStatus || share.status;
    const channel = share.channel || 'agency';
    const channelTitle = { agency: '代销平台', direct: '基金公司直销', 'selected-agency': '限定销售渠道', advisory: '基金投顾' }[channel] || '普通代销';
    const limitKind = share.limitPool ? '共用限额' : channel !== 'agency' && hasLimit ? '独立限额' : '';
    const currencyLabel = share.currency === 'USD' ? '美元' : '人民币';
    const heroClass = hasLimit ? 'is-open' : displayStatus === 'STOPPED' ? 'is-stop' : displayStatus === 'CLOSED' ? 'is-closed' : '';
    const channelRules = [];
    if (channel !== 'agency' || share.limitPool) {
      channelRules.push({ label: '购买渠道', value: channelTitle });
      if (share.limitPoolLabel) channelRules.push({ label: '限额范围', value: share.limitPoolLabel });
      channelRules.push({ label: '首页合计', value: channel === 'agency' ? (share.limitPool ? '同一限额池只计算一次' : '计入普通代销合计') : '不计入普通代销，按渠道单列' });
    }
    const sourceParts = [];
    if (share.channelSourceTitle) sourceParts.push(share.channelSourceTitle);
    if (share.channelSourceDate) sourceParts.push(share.channelSourceDate + ' 发布');
    if (share.channelEffectiveDate) sourceParts.push(share.channelEffectiveDate + ' 生效');

    this.setData({
      ready: true,
      notFound: false,
      code: share.code,
      name: share.name,
      detailMeta: `${share.code} · ${share.company} · ${share.indexKey} · ${share.cls} 类 · ${currencyLabel}`,
      status: displayStatus,
      heroLabel: hasLimit ? `${channelTitle} · 单日最多可投${limitKind ? `（${limitKind}）` : ''}` : `当前申购状态（${channelTitle}）`,
      heroClass,
      limitText: hasLimit ? String(share.channelLimit) : fmt.STATUS_LABEL[displayStatus] || '',
      limitUnit: hasLimit ? '元' : '',
      hasMissing: share.channelLimitMissing === true,
      channelRules,
      channelNote: share.channelNote || '',
      channelSource: sourceParts.join(' · '),
      historyTitle: channel === 'agency' ? '历史记录 · 近 30 天' : '历史记录 · 天天基金原始抓取',
      history,
      anns,
    });
  },
});
