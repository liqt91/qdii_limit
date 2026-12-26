const app = getApp();
const store = require('../../utils/store.js');

Page({
  data: {
    ready: false,
    skeletonRows: [1, 2, 3],
    empty: false,
    headlineParts: [],
    headline: '',
    summaryDelta: '',
    closedNote: '',
    updatedLabel: '',
    updatedTime: '',
    snapDateMd: '',
    isStale: false,
    staleText: '',
    isTrading: true,
    families: [],
    usdFamilies: [],
    usdExpanded: false,
    changes: [],
    hasChanges: false,
    sourceLabel: '',
    sourceReason: '',
    copiedCode: '',
  },

  onLoad() {
    this.load();
  },

  onShow() {
    wx.setNavigationBarTitle({ title: '标普500开门日报' });
    const tabbar = this.getTabBar && this.getTabBar();
    if (tabbar) tabbar.setData({ selected: 1 });
    this.load();
  },

  /** 云存储拉到新数据后由 app 派发过来 */
  onBundleUpdate(bundle) {
    this.apply(bundle);
  },

  onPullDownRefresh() {
    // 先收起下拉态，避免等待网络时页面停在空白顶部；数据在后台更新。
    wx.stopPullDownRefresh();
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    const previous = app.globalData.bundle;
    store.fetchLatest().then((fresh) => {
      if (!fresh) {
        wx.showToast({ title: '更新失败，显示当前数据', icon: 'none', duration: 1500 });
        return;
      }
      const changed = !previous || previous.generatedAt !== fresh.generatedAt;
      app.globalData.bundle = fresh;
      app.globalData.loadedAt = Date.now();
      this.apply(fresh);
      wx.showToast({ title: changed ? '数据已更新' : '已是最新数据', icon: 'none', duration: 1200 });
    });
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
    const a = store.assemble(raw, store.SP500_KEY);
    if (!a) {
      this.setData({ ready: true, empty: true });
      return;
    }
    const md = require('../../utils/format.js').mdLabel(a.snapDate);
    const src = store.getSource();
    this.setData({
      ready: true,
      empty: false,
      headlineParts: a.headlineParts,
      headline: a.headline,
      summaryDelta: a.summaryDelta,
      closedNote: a.closedNote || '',
      updatedLabel: a.updatedLabel,
      updatedTime: a.updatedTime || '',
      snapDateMd: md,
      isStale: a.isStale,
      staleText: a.staleText || '',
      isTrading: a.isTrading,
      families: a.families,
      usdFamilies: a.usdFamilies,
      changes: a.changes,
      hasChanges: a.changes.length > 0,
      sourceLabel: src.label,
      sourceReason: src.reason,
    });
  },

  toggleUsd() {
    this.setData({ usdExpanded: !this.data.usdExpanded });
  },

  toggleSpecial(e) {
    const key = e.currentTarget.dataset.key;
    const toggle = (list) => list.map((f) => f.key === key ? { ...f, specialExpanded: !f.specialExpanded } : f);
    this.setData({ families: toggle(this.data.families), usdFamilies: toggle(this.data.usdFamilies) });
  },

  copyCode(e) {
    const code = e.currentTarget.dataset.code;
    if (!code) return;
    wx.setClipboardData({
      data: code,
      success: () => {
        if (wx.vibrateShort) wx.vibrateShort({ type: 'light', fail: () => {} });
        this.setData({ copiedCode: code });
        if (this._copyResetTimer) clearTimeout(this._copyResetTimer);
        this._copyResetTimer = setTimeout(() => {
          if (this.data.copiedCode === code) this.setData({ copiedCode: '' });
        }, 1200);
        // 覆盖系统默认「内容已复制」，icon:none 可显示两行完整代码提示。
        setTimeout(() => wx.showToast({ title: `基金代码${code}已复制`, icon: 'none', duration: 1500 }), 60);
      },
    });
  },

  goDetail(e) {
    const code = e.currentTarget.dataset.code;
    if (!code) return;
    wx.navigateTo({ url: '/pages/detail/detail?code=' + code });
  },
});
