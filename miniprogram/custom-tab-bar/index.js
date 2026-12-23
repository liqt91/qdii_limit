Component({
  data: {
    selected: 0,
    isDesktop: false,
    items: [
      { key: 'ndx', path: '/pages/index/index', text: '纳指' },
      { key: 'sp500', path: '/pages/sp500/sp500', text: '标普' },
      { key: 'subscribe', path: '/pages/subscribe/subscribe', text: '订阅' },
    ],
  },

  attached() {
    const info = wx.getSystemInfoSync();
    this.setData({ isDesktop: info.platform === 'windows' || info.platform === 'mac' });
  },

  methods: {
    switchTab(e) {
      const index = Number(e.currentTarget.dataset.index);
      const item = this.data.items[index];
      if (!item || index === this.data.selected) return;
      this.setData({ selected: index });
      wx.switchTab({ url: item.path });
    },
  },
});
