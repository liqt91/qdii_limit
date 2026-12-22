/**
 * 纳指开门日报 · 小程序
 *
 * 定位：只读的展示壳。真正的数据在网页版（https://qdii.liqt91.top），
 * 小程序里不放任何开户 / 购买 / 跳转入口——这是它能被个人主体上架的前提。
 *
 * 数据流：
 *   抓取脚本 → data/*.json → scripts/mp-sync.mjs → public/ndx-bundle.json
 *     → 静态站 https://qdii.liqt91.top/ndx-bundle.json
 *     → 小程序 wx.request 直连静态站（store.fetchLatest）
 *   ★ 2026-12-22 去云化：不再走 wx.cloud / 云函数 notify(action=bundle)；
 *     需在 mp 后台把 https://qdii.liqt91.top 配进 request 合法域名。
 *   包内 data/bundle.js 是兜底：断网/线上失败时也能看到最近一次的数据
 *   （微信 require 不认 .json，兜底必须是 module.exports 的 JS 模块）。
 */
const store = require('./utils/store.js');
const wxapi = require('./utils/wxapi.js');

App({
  globalData: {
    /** 当前 bundle（已装配好首屏与列表） */
    bundle: null,
    /** bundle 载入时间戳（毫秒） */
    loadedAt: 0,
    /** 启动时预取订阅次数；订阅页与这里复用 wxapi 内同一个进行中的请求 */
    quotaPrefetch: null,
  },

  onLaunch() {
    // 与首屏数据并行预取：进入订阅页前 token 与次数通常已准备好；失败不阻断首页。
    this.globalData.quotaPrefetch = wxapi.queryQuota().catch((e) => {
      console.warn('[app] 订阅次数预取失败：', e && e.message ? e.message : e);
      return null;
    });

    // 冷启动时先读缓存渲染，再异步拉线上静态 JSON 覆盖：首屏不等网络
    store.loadCached().then((cached) => {
      if (cached) this.globalData.bundle = cached;
      store.fetchLatest().then((fresh) => {
        if (fresh) {
          this.globalData.bundle = fresh;
          this.globalData.loadedAt = Date.now();
          // 数据变了就通知当前页面重绘
          const pages = getCurrentPages();
          if (pages.length) {
            const top = pages[pages.length - 1];
            if (top && typeof top.onBundleUpdate === 'function') top.onBundleUpdate(fresh);
          }
        }
      });
    });
  },
});
