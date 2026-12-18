/**
 * 纳指开门日报 · 小程序
 *
 * 定位：只读的展示壳。真正的数据在网页版（https://qdii.liqt91.top），
 * 小程序里不放任何开户 / 购买 / 跳转入口——这是它能被个人主体上架的前提。
 *
 * 数据流：
 *   抓取脚本 → data/*.json → scripts/mp-sync.mjs → public/ndx-bundle.json
 *     → 静态站 https://qdii.liqt91.top/ndx-bundle.json
 *     → 云函数 notify(action=bundle) 代取 → 小程序 wx.cloud.callFunction 拉回
 *   ★ 2026-12-18 真机实测：静态站域名不在 request 合法域名里（第三方平台代管、
 *     后台改不了），wx.request 直连被拦。云函数走微信私有协议，不占白名单，
 *     所以配了 config.CLOUD_ENV 后一律走云函数（store.fetchLatest）。
 *   包内 data/bundle.js 是兜底：未配云环境/断网/云函数失败时也能看到最近一次的数据
 *   （微信 require 不认 .json，兜底必须是 module.exports 的 JS 模块）。
 */
const store = require('./utils/store.js');

App({
  globalData: {
    /** 当前 bundle（已装配好首屏与列表） */
    bundle: null,
    /** bundle 载入时间戳（毫秒） */
    loadedAt: 0,
  },

  onLaunch() {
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
