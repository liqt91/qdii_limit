// GET /api/jobs/status —— 只读：暴露 EdgeOne 调度层（dispatch 这一跳）的状态，供运维/调试查看。
//
// 无鉴权：只暴露「今天各时点触没触发、今天被拒几次、最近 20 条事件、关键环境变量配没配」，
// 不含任何 secret 值。要触发动作得去 POST /api/jobs/dispatch（那边有 nonce / CRON_SECRET /
// 越权组合白名单 / 每日每时点闸）。
//
// 数据来源（全部 Blob，与 dispatch.js 同一命名空间 jobs-guard，2026-12-21 从 KV 迁来）：
//   job_sent_<job>_<slot>_<CST日期>   每日闸 key（refresh: preopen/intraday/close），
//                                    存在即「该任务该时点今天已由调度触发且 GitHub 受理」
//   job_events                        事件流水数组（最新在前，≤50），dispatch.js 每次
//                                    业务终态（204 / GitHub 错 / 网络错）都写
//   job_rejected_<CST日期>            今日被拒计数（401/403/409/400 只累加次数，不进流水）
//
// 全部读取用 strong 一致性（写后立刻可见，旧 KV 的 60s 窗口已消失）。
// 2026-12-18：邮件链路已移除，只剩 refresh 一个 job（三时点）。
// 本文件保持自包含（不 import dispatch.js）：边缘函数按入口独立打包，跨文件相对导入
// 能否被解析未经实测。

import { getStore } from '@edgeone/pages-blob';

const BLOB_STORE = 'jobs-guard';

// 测试注入：smoke 用 globalThis.JOBS_BLOB（内存桩，null 表示模拟不可用）顶掉真实 SDK；
// 生产环境不设置该全局量，走 @edgeone/pages-blob 的部署凭据自动鉴权。
function getBlob() {
  if ('JOBS_BLOB' in globalThis) return globalThis.JOBS_BLOB;
  return getStore({ name: BLOB_STORE, consistency: 'strong' });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

// CST（UTC+8）日历日，纯算术，构建机/运行时在任何时区都成立（与 dispatch.js 同款）。
function cstDate(now = Date.now()) {
  return new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

const JOBS = ['refresh'];
// 每个 job 的时点集合，必须与 dispatch.js 的 REFRESH_SLOTS 一致。
const SLOTS = {
  refresh: ['preopen', 'intraday', 'close'],
};

export async function onRequestGet({ env }) {
  let store = null;
  try {
    store = getBlob();
  } catch (e) {
    console.error('[status] Blob Store 不可用：', e.message || e);
  }
  if (!store) {
    // 与 dispatch 的 fail closed 同构：看不到存储就说不可用，不让面板把「看不见」当「没触发」
    return json(
      { ok: false, error: 'blob_not_available', hint: 'Blob 存储不可用（检查 @edgeone/pages-blob 是否随函数部署）' },
      500
    );
  }

  let events = [];
  try {
    const raw = await store.get('job_events', { consistency: 'strong' });
    if (raw) {
      events = JSON.parse(raw);
      if (!Array.isArray(events)) events = [];
    }
  } catch (e) {
    return json({ ok: false, error: 'blob_read_failed', detail: String((e && e.message) || e).slice(0, 200) }, 500);
  }

  const today = cstDate();
  const jobs = {};
  for (const job of JOBS) {
    jobs[job] = {};
    for (const slot of SLOTS[job]) {
      let guard = null;
      try {
        guard = await store.get(`job_sent_${job}_${slot}_${today}`, { consistency: 'strong' });
      } catch (e) {
        return json({ ok: false, error: 'blob_read_failed', detail: String((e && e.message) || e).slice(0, 200) }, 500);
      }
      let parsed = null;
      if (guard) {
        try {
          parsed = JSON.parse(guard);
        } catch {
          parsed = { at: String(guard) };
        }
      }
      jobs[job][slot] = {
        dispatchedToday: !!guard,
        at: parsed && parsed.at ? parsed.at : null,
        via: parsed && parsed.via ? parsed.via : null,
      };
    }
  }

  // 今日被拒次数（401 未鉴权 / 403 越权组合 / 409 闸拦截 / 400 参数错）。
  // dispatch 故意不把这类请求写进事件流水——流水只有 50 条，几十次无效请求就能把
  // 「今天三跳触没触发」的视野冲掉。这里只给次数与最后一次原因，够判断「有人在扫」
  // 与「我自己的配置写错了」两种情况。读-改-写有竞态，并发刷时这个数是下限。
  let rejected = null;
  try {
    const raw = await store.get(`job_rejected_${today}`, { consistency: 'strong' });
    if (raw) {
      rejected = JSON.parse(raw);
      if (!rejected || typeof rejected !== 'object') rejected = null;
    }
  } catch {
    rejected = null;
  }

  return json({
    ok: true,
    cstToday: today,
    jobs,
    rejected,
    events: events.slice(0, 20),
    // 只暴露「配没配」的布尔，不暴露值——面板要提醒的是「缺配置」，不需要知道内容。
    config: {
      ghToken: !!(env && env.GH_DISPATCH_TOKEN),
      cronSecret: !!(env && env.CRON_SECRET),
    },
  });
}

export async function onRequestPost() {
  return json({ ok: false, error: 'method_not_allowed', hint: '只读端点，用 GET' }, 405);
}
