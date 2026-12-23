# 纳指开门日报（静态复刻版）

线上站点：[qdii.liqt91.top](https://qdii.liqt91.top)（[纳指100](https://qdii.liqt91.top/ndx100/) · [标普500](https://qdii.liqt91.top/sp500/) · [数据口径与常见问题](https://qdii.liqt91.top/faq/)）

一个**纯静态**的「QDII 基金每日申购额度追踪」站，涵盖**纳斯达克100**与**标普500**两个指数分站。
技术栈 **Astro（SSG）**，全程**不需要服务器、数据库或运行时**。产物是纯 HTML/CSS/JS，托管在
**EdgeOne Pages**（腾讯云免费的静态网站服务，自带全球 CDN + HTTPS + DDoS 防护）；
**每日更新**由 **EdgeOne 定时任务**（`edgeone.json` 的 schedules）在北京 08:07 / 12:07 / 16:07 打到
本站边缘函数 `/api/jobs/dispatch`，由它触发 **GitHub Actions** 抓取数据、回写仓库并自动触发 EdgeOne 重建
——构建在哪天跑，页面数据就体现哪天。

## 功能

- **今日**：首屏两行总览（开门家数 + 较上一交易日变化 + 更新时间）、按基金家族分组的额度表、
  每份额 **21 天额度热力**（≤30 / 30–300 / 300–600 / >600 四档橄榄色，暂停空心、未公布斜纹）
  - `/ndx100/` 纳斯达克100（域名 `qdii.liqt91.top`）
  - `/sp500/` 标普500（同一份构建产物里的第二个分站，2026-10-23 上线）
  - `/` 只是跳转垫片：`meta refresh` 到 `/ndx100/`，带 `noindex` 与 canonical，不承载内容
- **详情** `/f/[code]`：单只基金份额的状态变化记录、历史快照、相关公告（两个指数共用一套路由）
- **历史**：不是独立路由，是看板页底部的一节（`#history` 锚点）——**周历**：每周一行、七格大格子，
  过去的交易日直接写额度；休市写原因、缺数据写「未收录」、未来一周由表下一行文字回答
  - 旧路由 `/ndx100/daily`、`/sp500/daily`、`/daily` 都是 `meta refresh` 跳转壳（跳到对应看板的
    `#history`）。2026-10-25「每日快照」账本被周历取代，历史不再有独立内容页
- **我的基金** `/my`：在浏览器 localStorage 里存基金代码，纯前端过滤展示（不上传，跨两个指数）
  - 按指数分段 + 「全部 / 纳指 / 标普500」**真筛选**（只改本地状态与 URL hash，不换页面）
  - 顶部持仓小结分指数给数、**绝不相加**（两个指数的额度是两件独立的事）
> 2026-12-18 起**不再提供邮件订阅**，站内也没有 `/subscribe` 页面；每日通知只走微信小程序订阅消息（见 `miniprogram/README.md`）。

> 注：只展示**人民币份额**。美元份额仍在 `funds.json` 目录与抓取范围内（历史数据继续累积），
> 只是不在站内首页渲染——过滤点在 `src/data/loader.ts` 的 `loadTodaySnapshot()`，日后想展示删掉那两行即可。

## 本地开发

```bash
npm install
npm run dev        # 本地预览 http://localhost:4321
npm run build      # 产出 dist/ 静态文件
npm run preview    # 预览构建产物
```

## 部署（EdgeOne Pages + GitHub Actions）

整合方案：**发布托管在 EdgeOne Pages（免费、push 触发、自带 CDN），每日调度在 EdgeOne schedules
（`edgeone.json`）→ 边缘函数触发 GitHub Actions 执行**。
两条免费链路叠加，整站零成本、零腾讯密钥。

### 1. EdgeOne Pages（一次性）

1. 登录 [EdgeOne Pages 控制台](https://console.cloud.tencent.com/edgeone/pages)，「新建项目 → 导入 Git 仓库」连到本 GitHub 仓库。
2. 框架预设选 **Astro**（连仓库后自动识别 install/build/dist）；**构建命令务必用 `npm run build`**，
   **不要**填裸 `astro build`——EdgeOne 构建 shell 里没有全局 astro，裸跑会 `command not found`（exit 127）。
3. 首次部署即用当前代码 + 已提交的 `data/` 构建出一个线上站点，分配默认域名。
   - 国内版：国内 CDN 快，绑自定义域名需 **ICP 备案**；国际版：免备案、全球快但国内慢。
4. **绑定自定义子域名 `qdii.liqt91.top`（推荐）**：在 EdgeOne 项目「自定义域名」里添加 `qdii.liqt91.top`，
   按控制台提示在 DNS 给 `qdii` 加一条 **CNAME**（指向 EdgeOne 提供的地址，或把 `liqt91.top` 整体 NS 托管给 EdgeOne），
   等证书下发后该子域名即生效。`astro.config.mjs` 的 `site` 已填 `https://qdii.liqt91.top`。

### 1b. EdgeOne 调度所需的变量与 Blob 存储（一次性，可选）

邮件链路移除后，EdgeOne 侧只剩「定时触发 → `/api/jobs/dispatch`」这一跳需要配置：

- **Blob 存储**：无需在控制台创建或绑定命名空间——函数内 `getStore('jobs-guard')` 首次调用由平台
  自动创建（依赖 `package.json` 的 `@edgeone/pages-blob`，部署时随边缘函数打包）。每日闸、事件流水、
  被拒计数都存在这里，读取全部用 `strong` 一致性。原先的 KV（`JOBS_KV`）已弃用，不需要再等审核。
- **环境变量**：

| 变量 | 说明 |
|---|---|
| `GH_DISPATCH_TOKEN` | 细粒度 PAT（Actions: write），用于调 GitHub `workflow_dispatch` |
| `GH_REPO` | 默认 `liqt91/qdii_limit`，可不填 |
| `DISPATCH_NONCE` | 随机长串，必须与 `edgeone.json` 里 `payload.nonce` 一致 |
| `CRON_SECRET` | 建议配置；`curl` 鉴权调用 `dispatch` / `wx/push` / `wx/ping` 用（当天已触发后重跑 / 手动兜底），不配则只能走 schedule 的 nonce 路径 |

**小程序订阅消息（2026-12-22 去云函数，全部跑在 EdgeOne）**：

| 变量 | 说明 |
|---|---|
| `WX_APPID` | 小程序 AppID（不机密，也可留默认） |
| `WX_APPSECRET` | 小程序后台开发者 ID 页生成，**不要写入仓库或聊天** |
| `WX_TPL_ID` | 订阅消息模板 ID（后台 → 订阅消息 → 公共模板库） |
| `WX_TPL_FIELDS` | JSON，模板字段 → 内容类型，例 `{"thing1":"headline","thing2":"summary","date3":"date"}` |
| `WX_TPL_STATE` | `trial`（体验版）/ `formal`（正式版） |

> 改环境变量后必须点一次「重新部署」才注入函数。Blob 命名空间 `wx-subs` 同样自动创建、无需绑定。
> 2026-12-18：`broadcast.yml`、`/api/subscribe`、`/api/confirm`、`/api/unsubscribe`、`/api/subscribers`
> 与 Brevo/SMTP 相关环境变量均已删除，不再需要配置。

### 2. 定时触发与 GitHub Actions（单一 workflow，已内置）

**定时不在 GitHub**——自带 schedule 实测延迟可达 2h44m（2026-10-20），已弃用。现在由
`edgeone.json` 的 schedules 在北京时间 **08:07 / 12:07 / 16:07** 触发抓取：POST 到本站边缘函数
`/api/jobs/dispatch`（payload 带 nonce），由它用 GitHub token 调 `workflow_dispatch` 跑 `refresh.yml`。
08:20 再加一条 schedule 触发 `/api/wx/push` 发微信订阅消息。也可以在 Actions 页手动触发。

| 任务 | 时间（北京） | 职责 |
|---|---|---|
| `refresh.yml` | 08:07 / 12:07 / 16:07 | 日历自检 → 每日目录候选盘点（仅首抓）→ `scrape.mjs` 抓今日数据 → 年费/跟踪误差（非阻断）→ 口径隔离门禁 → `mp-sync.mjs` 生成小程序 bundle → 回写 `data/` 并 push |
| `/api/wx/push` | 08:20 | 读 Blob `wx-subs` 的订阅者，调 `stable_token` + `subscribeMessage.send`，发成功才扣 1 次；nonce 路径限 08:00–09:00 且每天一次 |

- `scrape.mjs` 只用 Node 内置模块，**不需要 `npm ci`**，抓取那一步从 50 秒降到 15 秒级。
- **健康门禁联动**：覆盖率 < 90% 时 `scrape.mjs` 以非零码退出，job 中止、不回写、EdgeOne 保留上次好构建。
- **手动触发**：`refresh.yml` 是 `workflow_dispatch`，三条路任选：
  - GitHub 仓库 Actions 页点 `Run workflow`（最简单）；
  - 调 EdgeOne 边缘函数（带 `CRON_SECRET`，绕过每日闸）：`curl -X POST https://qdii.liqt91.top/api/jobs/dispatch -H 'content-type: application/json' -d '{"job":"refresh","cron_secret":"<CRON_SECRET>"}'`；
  - EO 端点整体不可达时，在服务器上跑兜底脚本（直连 GitHub API，用 `/root/.gh_dispatch_token`）：`/usr/local/bin/gh-dispatch.sh refresh`。
- 调度状态随时可查：`curl -s https://qdii.liqt91.top/api/jobs/status`（今日三槽触发没触发、事件流水、被拒计数、关键变量配没配）。
- 2026-12-21：运维面板（轻量云上的 `ops-panel` 服务）已下线，服务器不再承担任何生产职责；详情与历史见 `docs/ops/管理面板.md`。
- 2026-12-18 邮件链路（`broadcast.yml`、`scripts/send.mjs`、`scripts/notify.mjs` 等）已整体移除。

> 历史部署用的 `scripts/deploy-cos.sh`（coscli + COS）已弃用；如需改回 COS 见 git 历史。

## 数据从哪来（真实抓取）

数据由 `scripts/scrape.mjs` 从**天天基金详情页**（`https://fund.eastmoney.com/{code}.html`）
解析「交易状态 / 单日累计购买上限 / 官方简称」，写入两个文件：

- `data/history.json`：每只基金按天的 `{date, status, limit}`，**追加式累积**（保留 60 天，
  loader 读取时截 30 天），这是 21 天额度热力的数据源。
- `data/fund-meta.json`：每只基金的官方简称。

`src/data/loader.ts` 读取 `funds.json`(目录) + 上面两个文件（+ 可选的 `direct-overrides.json`），
装配成 `DailySnapshot`，页面直接用。**静态站「每日更新」靠 GitHub Actions 每天抓取并回写仓库**
(见 `refresh.yml`)，那次 push 触发 EdgeOne Pages 重建：重建日 = 数据日，无需服务器/数据库。

```bash
node scripts/audit-catalog.mjs       # 每日目录候选盘点（当天已跑则跳过）
node scripts/scrape.mjs            # 抓全部基金
node scripts/scrape.mjs 019736     # 只抓某只（调试）
npm run ci:build                  # 本地：抓取 + 构建一步到位（= scrape.mjs && astro build）
```

> 本地没跑 scrape 时，`loader` 会自动回退到 `src/data/mock.ts` 的兜底数据，保证能 build。

### 历史回填（一次性，`scripts/import-history.mjs`）

`scrape.mjs` 只能从今天起逐日累积，新站上线时热力图只有一两格。回填脚本从同套代码的
另一个部署（`nasdaq.jaelchen.cn` / `sp500.jaelchen.cn`）的「历史快照」表取近 30 天数据，
合并进 `data/history.json`。**源站按指数分**，`--index` 决定抓哪个站、写哪些份额，
两个指数的数据不会互串：

```bash
node scripts/import-history.mjs --dry-run              # 只打印报告，不写盘（先跑这个）
node scripts/import-history.mjs                        # 所有配了源站的指数依次回填
node scripts/import-history.mjs --index=标普500        # 只回填一个指数
node scripts/import-history.mjs --prefer=remote        # 同日冲突改以来源站为准（今日点仍受保护）
```

- **只写 A 股交易日**：来源站按自然日给数（周末/假日只是重复上个交易日），这里用 `digest.mjs`
  的 `isTradingDay` 过滤掉，与 `scrape.mjs` 口径一致。
- **同日冲突默认保留本地值**：本地是当天亲自抓的。已知口径差异——天天基金写「限大额」但补一句
  「该基金暂不开放购买」时，本站判 `STOPPED`（见 `parseTrading` 注释），来源站判 `LIMITED`。
- **最新一天永远不被覆盖**：连 `--prefer=remote` 也不许改，那是本站当天的实测，来源站只是同一天的
  另一份读数。`npm run check:index` 之外，`D:/tmp` 下的负向验证脚本会注入关掉这行保护、确认它真的在拦。
- **「限大额」但来源没给金额 → 判 `STOPPED`**，不写成可买。来源站只读东财「交易状态」字段，
  而东财对这类份额同时写着「该基金暂不开放购买」（022523、017642/017643 实测都是）；照搬会让
  热力图上亮出 3 只假绿。与 2026-10-20 定下的口径一致（`docs/worklog/2026-10-20.md`）。
- **源站没有的份额**（标普500 站不收大成等权重那 4 只）算「未收录」，不计入成功率分母——
  否则每次跑都固定扣几个百分点，80% 门禁会被慢慢耗尽。
- **单只失败不清空**：抓取失败的份额跳过，保留原历史；解析成功率低于 80% 直接拒绝写盘。
- 顺带把 `nav`（单位净值）写进 `DayPoint`（可选字段，页面暂不展示，留作以后画净值曲线）。

### 历史回填·公告版（`scripts/import-limits-from-announcements.mjs`）

有的份额两个源站都不收录（大成标普500等权重 4 个份额，`/f/096001` 实测 404），只能逐日累积，
热力图上它永远是 1 个格子。但基金公司把每天的限额写在「调整大额申购」公告里：
一条公告 = 一段区间的固定额度，按生效日展开就是逐日数据。

```bash
node scripts/import-limits-from-announcements.mjs --dry-run   # 只打印，不写盘
node scripts/import-limits-from-announcements.mjs             # 写入（幂等，只填空格子）
node scripts/import-limits-from-announcements.mjs --start=2026-09-16  # 指定对齐起点
```

- **数据源**：公告列表 `api.fund.eastmoney.com/f10/JJGG`（需 `Referer: fundf10.eastmoney.com`）+
  正文 `np-cnotice-stock.eastmoney.com/api/content/ann?art_code=<ID>` 的 `data.notice_content`。
  ★ `fund.eastmoney.com/gonggao/<code>,<ID>.html` 那个页面正文是空的（JS 渲染），别爬。
- **对齐起点从数据里推**：取本指数**其余份额**已有历史的首日，不自己造日历。这样回填出来的日期集合
  和别的份额逐日一致（当前 25 只都是 2026-09-16 → 2026-10-23 共 22 天）。
- **三条硬约束**（写错了不抛异常，只会在页面上安静地显示错的额度）：
  1. 生效日取正文的「调整大额申购起始日」，**不取发布日**。10-15 发的公告写「自 10 月 16 日起」，
     用发布日整条时间线差一天。表格日期与正文「对于…份额，X 日起」互相校验，不一致就报错；
     两处都解析不到也报错，**绝不退回「正文里第一个日期」**（那是公告送出日期）。
  2. 只取「通过各代销机构…不超过 X 元」那句（页面是东财详情页口径＝代销）。2026 年起公告分
     直销/代销两档（10-16 起代销 50 / 直销 500），取错档差 10 倍。**某币种没有代销段落 → 判
     `STOPPED`**：美元份额经代销买不到，公告只给了直销 75 美元。
  3. **回填的最后一个交易日必须等于当前实抓值**，不等就整体不写——公告到昨天、今天的点是本站自己
     抓的，对不上说明解析或口径变了，宁可中止也不能用公告覆盖实测。
- **只填空格子**：已有的本地点一个不动（那天是本站亲眼看到的）；重跑幂等。
- 交叉校验：同一区间的东财逐日 `SGZT`（`f10/lsjz`）只能是「限制大额申购/暂停申购」，出现「开放申购」
  就说明公告漏了一段。它给不了金额，只能验方向。

### 特殊渠道、共用限额与每日目录盘点

`data/direct-overrides.json` 按份额代码维护 `channel`（普通代销 / 基金公司直销 / 指定代销 / 基金投顾）、
`limitPool`（公告明确合并计算的限额池）、特殊渠道当前额度与公告来源。原始 `history.json` 始终只存
天天基金抓取点，公告覆盖只影响当前渠道展示，不改写历史。

- 首页总额是**普通代销可投**：直销 / 投顾额度单列；同一 `limitPool` 只计一次。
- 例如南方 A/C 各 10 元独立计算，I 类直销 200 元单列；华泰柏瑞 A/C/I/T 合并 5 元，合计只算 5 元。
- 网页在表格和详情页展示渠道/共用规则；小程序普通份额保持紧凑表，特殊份额默认折叠、可展开。
- `scripts/audit-catalog.mjs` 在 `refresh.yml` 每天 08:07 首抓前运行，按北京日期幂等，后续时点跳过。
  快照发现候选后用详情页核实，并反向记录「已有代码不在快照」；结果写 `data/catalog-audit.json`。
  新候选只告警、不自动改目录，上游失败也不阻断主抓取。手动重跑：`npm run audit:catalog -- --force`。

### 抓取健康门禁与数据质量

- **健康门禁**：`scrape.mjs` 跑完会统计人民币份额覆盖率（成功解析数 / 目标数），低于阈值（默认 90%，
  可用 `SCRAPE_MIN_COVERAGE` 环境变量覆盖）即以退出码 2 结束，使 `npm run ci:build` 失败、**不部署**——
  防止天天基金改版或网络抖动时把「今日全暂停 / 全未知」当真事发出来。抓取本身也做了
  指数退避 + 抖动重试、响应大小上限、HTTPS 主机白名单、原子写（`tmp → rename`）。
- **每日变化**：构建时 `loader.loadDailyChanges()` 对比每只人民币份额最近两天，产出「开门 / 暂停 /
  额度变动」清单，首页「今日变化」区块展示。
- **额度待核验**：个别份额页面显示「限大额」却未公布具体上限，`loader` 会打 `limitMissing` 标记，
  前端显示「限额待核验 / 含待核验额度（≈）」，**不臆造金额**——宁可未知、不赌错。

### 数据字段对照（`src/data/types.ts`）

对齐原站 `/api/holdings`：`purchaseStatus`(OPEN/LIMITED/STOPPED/CLOSED/UNKNOWN)、`dailyLimit`（天天基金原始点）、
`channel/channelStatus/channelLimit`（当前展示渠道与额度）、`limitPool`、`channelSourceUrl`、`history`(30 天)。

## 多指数分站（纳指100 / 标普500）

2026-10-23 从「单一纳指站」扩为**同一次构建、两个路由**的多指数站：

| 指数 | 路由 | 站名 | 份额（场外） |
|---|---|---|---|
| 纳斯达克100 | `/ndx100/` | 纳指开门日报 | 70（51 人民币 + 19 美元），17 家公司 |
| 标普500 | `/sp500/` | 标普500开门日报 | 27（18 人民币 + 9 美元），7 家公司 |

根 `/` 不承载内容，只做一次 `meta refresh` 到 `/ndx100/`（带 `noindex` + canonical）。
历史已并入看板页底部（`#history`），`/ndx100/daily`、`/sp500/daily` 只是跳转壳；
`/my`、`/f/<code>` 跨指数共用。

两个分站共用：抓取管线、数据文件（`history.json` 按 code 平铺）、交易日历、边缘函数、小程序
（小程序双指数，见 `miniprogram/README.md`）。差异只有 `indexKey` 与由它派生的文案。

**加一个指数要改三处**，其余全部自动适配：

1. `data/funds.json` 加条目，`indexKey` 填新指数名（同一指数的不同币种必须共用同一个 indexKey）
2. `src/data/loader.ts` 的 `INDEXES` 加一项（key / short / brand / path / label）
3. `src/pages/` 加两个三行的页面：`<index>/index.astro` 与 `<index>/daily.astro`

抓取会自动纳入新条目（`scrape.mjs` 遍历 `funds.json`），覆盖率门禁也按 `indexKey` 各算各的。

### ★ 口径隔离（这是本次扩张唯一容易出事的地方）

两个指数的份额躺在同一份 `history.json` 里，任何一处聚合忘了带 `indexKey`，首屏就会把两边的
额度加在一起——页面照样渲染、数字照样像真的。为此：

- `loader.ts` 的每个聚合函数都收 `indexKey`，**默认值一律是纳指**（既有页面、日报、小程序不传参时
  行为与扩容前逐字节一致）
- `digest.mjs` 的 `aggregateCny` / `computeCoverage` / `summarizeDay` 同样必须传
- `scrape.mjs` 把 fetch-meta 的**顶层字段永远写成纳指**，其它指数放进 `runs[].byIndex`
- `scripts/check-index-isolation.mjs`（`npm run check:index`）是专门的门禁，120+ 项断言覆盖
  代码集合互斥、覆盖率 ≤100%、fetch-meta 与重算值一致、dist 渲染层不串台；2026-10-23 换路由后
  又加了一节「路由结构」：根路径必须是跳 /ndx100 的壳、`/daily` 兼容壳存在、两个历史页逐日数字
  各自等于本指数重算值且彼此不同、`/my` 的 `aria-current` 恰好一个、`knownCodes` 等于两指数并集。
  已进 `refresh.yml`（`--no-dist`）；本地带 dist 跑能连渲染层一起验。

**踩过的坑（都写成了断言）**：`computeCoverage` 原本写 `codeCurrency.get(code) !== 'USD'`，
Map 对未收录的 code 返回 `undefined`，于是 `fund-meta` 里任何别的指数的份额都被算成
「本指数人民币抓取成功」——加标普500 后纳指覆盖率立刻报出 **161%**。现在只认 `=== 'CNY'`。

### 部署到独立域名（可选，当前没做）

现在两个分站在同一份 `dist/` 里，`qdii.liqt91.top/sp500/` 直接可用。若要把标普500 放到
`sp500.liqt91.top`：DNS 加 CNAME → EdgeOne 控制台绑定子域名，再加一条 rewrite
（`/` → `/sp500/index.html`）即可，不需要第二次构建。

## 订阅与推送

2026-12-18 起本站**已移除邮件订阅链路**（`/subscribe` 页面、`/api/subscribe` / `confirm` / `unsubscribe` /
`subscribers` 四个边缘函数、`broadcast.yml` 每日群发、Brevo/SMTP 配置全部删除）。

每日提醒只保留**微信小程序订阅消息**，数据与推送均不依赖云开发或轻量云服务器：

- **数据**：小程序 `wx.request` 直连静态站 `https://qdii.liqt91.top/ndx-bundle.json`（需在 mp 后台配进 request 合法域名），失败回落本地缓存 / 包内兜底。
- **订阅**：`wx.login` → `/api/wx/session` 换自建 token（存 Blob `wx-subs`）；`/api/wx/quota` 查次数；用户授权后 `/api/wx/add` 攒 1 次（封顶 60）。
- **推送**：08:20 schedule → `/api/wx/push` 读订阅者 → 微信 `subscribeMessage.send`，发成功才扣 1 次；`/api/wx/ping` 探活边缘函数到微信 API 的出网。
- 详细环境变量、手动步骤与接口契约见 `docs/ops/小程序无云函数-方案B.md` 与 `miniprogram/README.md`。

（历史方案存档见 git 历史与 `docs/worklog/`。）

## 目录结构

```
src/
  data/        数据层：types（schema）、loader（数据装配抽象）、trading-days / calendar-facts（交易日历）、mock（兜底）
  layouts/     BaseLayout
  components/  LimitHeat（21 天额度热力）、WeekCal（周历）、JumpPage（跳转垫片）、SiteHeader 等
  pages/       ndx100/、sp500/（各一页看板 + 一页历史跳转壳）、f/[code]（详情）
public/        logo / favicon / og.png / sw.js（Service Worker）/ webmanifest / ndx-bundle.json
scripts/       scrape.mjs 抓取、fetch-fees / fetch-tracking（年费/跟踪误差）、
               build-us-calendar（美股日历生成与自检）、import-history / import-limits（历史回填）、
               digest（数据口径共享模块）、check-index-isolation（门禁）、
               jobs-dispatch-smoke / wx-api-smoke / mp-check（冒烟与门禁）、
               gh-dispatch.sh（GitHub dispatch 兜底脚本）、mp-sync / mp-og-image 等
edge-functions/api/jobs/  dispatch（定时 → GitHub 触发）、status（调度只读状态）
edge-functions/api/wx/    session / quota / add / push / ping（小程序订阅消息，Blob wx-subs）
miniprogram/   微信小程序端（纳指 / 标普双指数 + 微信订阅消息）
data/          funds.json 目录、history.json / fund-meta.json / fund-fees.json / fund-tracking.json、
               calendars/（美股/A 股日历产物，refresh.yml 逐日自检）
.github/       workflows/refresh.yml 抓取+回写（workflow_dispatch）
```
