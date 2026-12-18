// POST /api/jobs/dispatch —— 由 edgeone.json 的 schedules 定时触发（或面板/curl 带
// CRON_SECRET 手动重跑），调用 GitHub API workflow_dispatch 触发 refresh.yml 抓数。
// 时区 Asia/Shanghai；本函数只负责「这一跳」，抓取/回写/构建都在 GitHub 与 EdgeOne Pages。
//
// 两种触发方式：
//   1) EdgeOne schedules：POST + payload { job, slot, nonce }。schedule 不能带
//      Authorization 头，且 edgeone.json 在公开仓库里、放不下真 secret——nonce 只是防扫描
//      的隐匿层，不是鉴权。对它的实际约束是下面的「每日一次」KV 闸。
//   2) 面板 / curl / 当天重跑：body.cron_secret 或 Authorization: Bearer 带 CRON_SECRET
//      （只存在于 EdgeOne 控制台环境变量，不进仓库）。鉴权调用不受每日闸限制。
//
// 每日闸为什么必须 fail closed：nonce 在公开仓库里，任何人都能照着 POST；没有闸的话
// 匿名调用就能反复触发 workflow。KV 未绑定时拒绝未鉴权调用（500 guard_not_configured），
// 而不是悄悄跳过。闸只在 GitHub 真的受理（204）后才落 key——失败重试不被卡。
// KV 最终一致性最长 60s，60s 内的连发理论上能漏过去一两次，可接受。
//
// 2026-12-18：邮件链路（订阅群发 broadcast / Brevo 告警）已整体移除，本函数只保留
// refresh 一个 job。部署前提（EdgeOne 控制台，项目 → 环境变量）：
//     GH_DISPATCH_TOKEN   细粒度 PAT（Actions: write）
//     GH_REPO             默认 liqt91/qdii_limit
//     DISPATCH_NONCE      随机长字符串，必须与 edgeone.json 里 payload.nonce 一致
//     CRON_SECRET         建议配置；面板/curl 鉴权用，配了才能当天重跑
//   KV：JOBS_KV 已绑定到本项目（每日闸 / 事件流水 / 被拒计数，key 前缀 job_）。

const JOBS = {
  refresh: { workflow: 'refresh.yml' },
};

const MAX_BODY = 4096;

// 时点（slot）：refresh 用 payload.slot（抓取时刻由 scrape.mjs 自己判定，这里只用于分闸）。
// 为什么键里必须带 slot：一天三抓（07:50 / 09:40 / 14:30），闸不按时点分键，第二次调用
// 会被 409 already_triggered_today 静默挡掉，后面的抓取永远发不出去。
//   09:40 这一抓（slot=intraday）覆盖早盘公告窗口（07:51 之后才发的当日额度调整）。
const REFRESH_SLOTS = ['preopen', 'intraday', 'close'];

// 调度表里真实存在的 job×slot 组合（必须与 edgeone.json 的 schedules 一致）：
// 未鉴权调用只许这些组合，否则匿名者可以凭空造出调度表里没有的动作。
const SCHEDULED = {
  refresh: REFRESH_SLOTS,
};

// 显式校验，不做「认不出来就当默认值」的静默归一：slot 写错若被静默归到 preopen，
// 后果是这个时点被前面那次占掉、整天静默少抓一次。认不出来就 400，让它在拒绝计数里露头。
function resolveSlot(data) {
  const raw = data.slot;
  if (raw == null || raw === '') return { slot: 'preopen' };
  const s = String(raw);
  if (!REFRESH_SLOTS.includes(s)) return { error: 'bad_slot', slot: s, hint: `refresh 的 slot 取值：${REFRESH_SLOTS.join(' | ')}` };
  return { slot: s };
}

// 调度事件流水：KV 单 key 存数组，最新在前，最多 50 条。给 /api/jobs/status（运维
// 面板聚合用）当数据源。读-改-写在最终一致性窗口内有丢更新风险，但只有真正走到
// GitHub 的业务终态才写这里（每天 ≤3 条），可接受；写失败绝不影响 dispatch 本身的结果。
const EVENTS_KEY = 'job_events';
const MAX_EVENTS = 50;

// 被拒计数：未鉴权 401 / 越权组合 403 / 每日闸拦截 409 / 参数错 400 一律不写事件流水，
// 只把当天的次数与最后一次原因累加进一个 key——流水只有 50 条，公网端点被扫时会被灌满，
// 监控被噪声挤掉比被刷本身的危害更大。
const REJECTED_PREFIX = 'job_rejected_';

async function bumpRejected(kv, info) {
  if (!kv) return;
  const key = `${REJECTED_PREFIX}${cstDate()}`;
  try {
    let cur = null;
    const raw = await kv.get(key);
    if (raw) {
      try {
        cur = JSON.parse(raw);
      } catch {
        cur = null;
      }
    }
    const now = new Date().toISOString();
    await kv.put(
      key,
      JSON.stringify({
        n: (cur && Number.isFinite(cur.n) ? cur.n : 0) + 1,
        first: (cur && cur.first) || now,
        last: now,
        lastError: info.error,
        lastStatus: info.status,
        lastJob: info.job || null,
        lastSlot: info.slot || null,
      })
    );
  } catch (e) {
    // 计数失败不影响响应：它是监控辅助，不是业务结果
    console.error('[dispatch] 拒绝计数写入失败：', e.message || e);
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

// CST（UTC+8）日历日。不用 toLocaleDateString：边缘运行时不保证带中文区 ICU 数据，
// 本地时区也不可依赖；加 8 小时再取 UTC 日期是纯算术，构建机在哪都是 UTC 也成立。
function cstDate(now = Date.now()) {
  return new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// 变长比较会通过耗时泄露「对了多少字符」，先要求等长再逐位比。
function secretEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0) return false;
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// 绑定命名空间后 KV 是全局变量（与其它边缘函数同款两种取法）。
function getKV(env) {
  return globalThis.JOBS_KV ?? (env && env.JOBS_KV);
}

// 事件落流水（best-effort）：面板的「调度」卡片完全靠它，写不进去也只是监控降级，
// 不能把一次成功的 dispatch 报成失败。
async function recordEvent(kv, evt) {
  if (!kv) return;
  try {
    let arr = [];
    const raw = await kv.get(EVENTS_KEY);
    if (raw) {
      try {
        arr = JSON.parse(raw);
      } catch {
        arr = [];
      }
      if (!Array.isArray(arr)) arr = [];
    }
    arr.unshift(evt);
    if (arr.length > MAX_EVENTS) arr = arr.slice(0, MAX_EVENTS);
    await kv.put(EVENTS_KEY, JSON.stringify(arr));
  } catch (e) {
    console.error('[dispatch] 事件流水写入失败（不影响本次结果）：', e.message || e);
  }
}

function hintFor(status) {
  if (status === 401)
    return 'PAT 可能已过期或权限不足。重新生成细粒度 PAT（Actions: write），同步更新 EdgeOne 控制台 GH_DISPATCH_TOKEN。';
  if (status === 404) return '仓库名或 workflow 文件名不对（检查 GH_REPO 与 JOBS 表）。';
  if (status === 422) return 'ref 或 inputs 不合法（分支名写错，或 workflow 已改名）。';
  return '看 EdgeOne 日志分析与 GitHub Status 页确认。';
}

async function callGitHub(env, job) {
  const spec = JOBS[job];
  const body = { ref: 'main' };
  const url = `https://api.github.com/repos/${env.GH_REPO || 'liqt91/qdii_limit'}/actions/workflows/${spec.workflow}/dispatches`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return { spec, res, url, body };
}

export async function onRequestPost({ request, env }) {
  if (!env || !env.GH_DISPATCH_TOKEN) {
    console.error('[dispatch] GH_DISPATCH_TOKEN 未配置');
    return json({ ok: false, error: 'not_configured', hint: '在 EdgeOne 控制台项目环境变量里配置 GH_DISPATCH_TOKEN' }, 500);
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ ok: false, error: 'too_large' }, 413);

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: 'bad_json' }, 400);
  }
  if (!data || typeof data !== 'object') return json({ ok: false, error: 'bad_body' }, 400);

  const job = data.job;
  if (!Object.prototype.hasOwnProperty.call(JOBS, job)) {
    return json({ ok: false, error: 'bad_job', hint: 'job 取值：refresh' }, 400);
  }
  const rs = resolveSlot(data);
  if (rs.error) {
    // 参数错不写流水（同「被拒」口径：任何人都能构造，写进去就是灌流水）
    await bumpRejected(getKV(env), { job, slot: rs.slot, error: rs.error, status: 400 });
    return json({ ok: false, error: rs.error, job, slot: rs.slot, hint: rs.hint }, 400);
  }
  const slot = rs.slot;

  const authHeader = request.headers.get('authorization') || '';
  const bearer = authHeader.replace(/^Bearer\s+/i, '');
  const authed =
    !!env.CRON_SECRET &&
    (secretEqual(data.cron_secret, env.CRON_SECRET) || secretEqual(bearer, env.CRON_SECRET));

  if (!authed && (!env.DISPATCH_NONCE || !secretEqual(data.nonce, env.DISPATCH_NONCE))) {
    console.error('[dispatch] 鉴权失败：nonce 不匹配且未提供有效 CRON_SECRET', JSON.stringify({ job, slot }));
    await bumpRejected(getKV(env), { job, slot, error: 'unauthorized', status: 401 });
    return json({ ok: false, error: 'unauthorized' }, 401);
  }

  const kv = getKV(env);
  const guardKey = `job_sent_${job}_${slot}_${cstDate()}`;
  if (!authed) {
    if (!kv) {
      // fail closed：没有闸就不能放未鉴权调用进来，而不是悄悄跳过
      console.error('[dispatch] JOBS_KV 未绑定，拒绝未鉴权调用（fail closed）');
      return json({ ok: false, error: 'guard_not_configured', hint: '绑定 JOBS_KV，或改用 CRON_SECRET 鉴权调用' }, 500);
    }
    if (!SCHEDULED[job].includes(slot)) {
      console.error('[dispatch] 越权组合（不在调度表内）：', JSON.stringify({ job, slot }));
      await bumpRejected(kv, { job, slot, error: 'slot_not_scheduled', status: 403 });
      return json(
        {
          ok: false,
          error: 'slot_not_scheduled',
          job,
          slot,
          hint: `未鉴权调用只接受调度表内的组合：${SCHEDULED[job].map((s) => `${job}(${s})`).join('、')}；其他组合请带 CRON_SECRET`,
        },
        403
      );
    }
    const sent = await kv.get(guardKey);
    if (sent) {
      await bumpRejected(kv, { job, slot, error: 'already_triggered_today', status: 409 });
      return json(
        {
          ok: false,
          error: 'already_triggered_today',
          job,
          slot,
          date: cstDate(),
          hint: '未鉴权调用每任务每天每时点仅一次；当天重跑请带 CRON_SECRET',
        },
        409
      );
    }
  }

  let out;
  try {
    out = await callGitHub(env, job);
  } catch (e) {
    const detail = String((e && e.message) || e).slice(0, 300);
    const hint = 'EdgeOne 出口到 api.github.com 不通？先用探针函数验证（见部署文档冒烟清单）。';
    console.error('[dispatch] GitHub 请求异常：', detail);
    await recordEvent(getKV(env), {
      at: new Date().toISOString(),
      job,
      slot,
      via: authed ? 'cron_secret' : 'nonce',
      status: null,
      ok: false,
      error: 'network_error',
    });
    return json({ ok: false, error: 'dispatch_failed', detail, hint }, 502);
  }

  if (out.res.status !== 204) {
    const detail = (await out.res.text().catch(() => '')).slice(0, 300);
    console.error('[dispatch] GitHub 非 204：', out.res.status, detail);
    await recordEvent(getKV(env), {
      at: new Date().toISOString(),
      job,
      slot,
      via: authed ? 'cron_secret' : 'nonce',
      status: out.res.status,
      ok: false,
      error: 'github_error',
    });
    return json({ ok: false, error: 'github_error', status: out.res.status, detail, hint: hintFor(out.res.status) }, 502);
  }

  if (!authed) {
    try {
      // 只在 GitHub 真的受理后落闸；失败重试不被卡
      await kv.put(guardKey, JSON.stringify({ at: new Date().toISOString(), via: 'nonce', slot }));
    } catch (e) {
      // dispatch 已成功，落闸失败不能把成功报成失败；日志留痕，最坏是当天可多重跑一次
      console.error('[dispatch] 每日闸落 key 失败（dispatch 已成功）：', e.message || e);
    }
  }
  console.log(`[dispatch] ${job}/${slot} → ${JOBS[job].workflow} HTTP 204（${authed ? 'CRON_SECRET 鉴权' : 'nonce，已记每日闸'}）`);
  await recordEvent(getKV(env), {
    at: new Date().toISOString(),
    job,
    slot,
    via: authed ? 'cron_secret' : 'nonce',
    status: 204,
    ok: true,
    error: null,
  });
  return json({ ok: true, job, slot, workflow: JOBS[job].workflow, status: 204 });
}

export async function onRequestGet() {
  return json(
    { ok: false, error: 'method_not_allowed', hint: 'POST JSON：{ job: "refresh", slot, nonce }，或带 CRON_SECRET' },
    405
  );
}
