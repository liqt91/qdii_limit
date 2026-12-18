# 纳指开门日报 · 微信小程序

这是网页版（<https://qdii.liqt91.top>）的**只读展示壳**。真身在网页版，小程序里不放任何开户、
购买、跳转入口——这是它能被个人主体上架的前提。

```
抓取脚本 → data/*.json → scripts/mp-sync.mjs
                            ├─ public/ndx-bundle.json       线上真身
                            ├─ miniprogram/data/bundle.json 包内数据副本（供门禁比对）
                            └─ miniprogram/data/bundle.js   包内兜底（store.js require 它）
public/ndx-bundle.json 随 refresh.yml 每日 push → EdgeOne Pages 重建
                            → https://qdii.liqt91.top/ndx-bundle.json
云函数 notify(action=bundle) 用 https.get 代取 ↑
                            → 小程序 wx.cloud.callFunction 拉回（真机可用路径）
→ 失败回落本地缓存 / 包内 bundle.js
```

> **2026-12-18 真机实测**：第三方平台代管了服务器域名，mp 后台的「request 合法域名」是灰的，
> 改不了。体验版扫码首屏显示「数据来源：包内兜底（域名未放行）」，说明 `wx.request` 直连
> 静态站被白名单拦死。**所以数据主路径改为云函数代取**：`wx.cloud.callFunction` 走微信私有
> 协议、不占 request 合法域名，云函数出网也不受限。代价 = 必须开通云开发环境并部署 notify。

数据不打包进小程序包当作**唯一来源**：包内数据随版本发布走，而数据每天变，打进包里
每更新一次就得重新提审一次。线上真身走静态站，云函数每天代取，小程序每次打开都拉最新，
不用发版；包内那份 `data/bundle.js` 只是未配云环境 / 断网时的兜底。

> **为什么兜底是 `.js` 不是 `.json`**：微信小程序的 `require()` 只接受 JS 模块，直接
> `require('../data/bundle.json')` 会在上传/发布编译期报
> `Couldn't resolve the Js file "../data/bundle.json"`（预览和 Node 自检都不报，只有真发布报）。
> `bundle.js` 的内容就是 `module.exports = <bundle.json>`，由 `mp-sync.mjs` 同步生成，
> 门禁会逐字节校验两者同源。别把它改回 `.json`。

## 一、上架前要办的三件事

1. **注册小程序**（个人主体即可）。在 <https://mp.weixin.qq.com> 走完注册与实名。
2. **选服务类目**：推荐「信息查询、办公、备忘录」这类工具类目。名称建议避开
   「基金 / 理财 / 额度 / 投资」等词（例如「纳指开门日报」），并在「关于」页写清
   口径与免责。本项目只做信息汇总，不提供交易入口——类目与内容必须一致。
3. **小程序备案**：自 2023-09 起强制，个人主体也能办，在后台提交即可（1–20 个工作日）。
   备案只影响上架，不影响开发与体验版。

> **服务器域名（★ 已实测，别再走旧路）**：本项目发布走 WorkBuddy 第三方平台代管，mp 后台
> 「开发管理 → 服务器域名」是灰的，**你我都加不了白名单**。2026-12-18 体验版扫码首屏显示
> `数据来源：包内兜底（域名未放行）` → `wx.request` 直连静态站被拦死。
> 现在数据主路径改为**云函数代取**（见「五、云开发环境与本地开发」）：配好 `CLOUD_ENV` 后
> 首屏来源显示「云端」即通；未配时仍显示「包内兜底」。

## 二、微信推送（订阅消息）

**小程序没有邮箱订阅**——只有微信通知这一条通道。数据和推送现在都依赖云开发环境：
数据靠 `notify(action=bundle)` 代取线上 bundle，推送靠同一云函数的 `add`/`dispatch`。
没配云环境时能看包内兜底数据，订阅页会提示「还没开通云开发环境」。

一次订阅授权 = 一条消息（平台规则）。所以订阅页用「攒次数」：每点一次按钮弹一次授权，
用户允许了才记一条额度，攒够 N 次就能推 N 天。次数存在云数据库（换设备不丢）。

要开推送，四步（缺一不可，全在微信侧操作）：

1. **开通云开发环境**：小程序 → 云开发 → 开通环境，记下**环境 ID**。
2. **建集合 `subs`**：云数据库 → 新建集合，权限选「仅创建者可读写」。
3. **申请订阅消息模板**：后台 → 订阅消息 → 公共模板，挑一个「服务通知」类的模板，
   记下**模板 ID**和它的**字段名**（如 `thing1` / `date2`）。
4. **填 `config.js`**（`API_BUNDLE` 已有值，不要动）：

```js
module.exports = {
  API_BUNDLE: 'https://qdii.liqt91.top/ndx-bundle.json',  // 数据源，已配好
  CLOUD_ENV: '你的环境 ID',                               // 第 1 步
  SUBSCRIBE_TEMPLATE_ID: '订阅消息模板 ID',               // 第 3 步
  ...
};
```

字段名对不上会报 47003——那是模板配错了，不是数据问题。

> **合规提醒**：个人主体小程序**不能用订阅消息每天群发**。平台只允许「一次授权 = 一条」
> 的一次性订阅；「长期订阅」（含每日一次）只对政务民生 / 医疗 / 交通 / 金融等线下公共服务
> 类目开放，本日报不符。所以这里的攒次数是唯一合规的做法，别改成「一次订阅天天推」。

## 三、云函数

`miniprogram/cloudfunctions/notify/index.js` 一个函数，用微信开发者工具
「上传并部署：云端安装依赖」。五个动作：

| action | 作用 |
| --- | --- |
| `bundle` | **取数**：https 拉线上 bundle 回传给小程序（配了 CLOUD_ENV 后首屏数据来源显示「云端」） |
| `query` | 查当前用户还剩几次推送额度 |
| `add` | 攒额度（用户授权成功后记一条） |
| `test` | **自检**：读线上 bundle + 渲染模板数据，不发消息、不扣额度 |
| `dispatch` | 每日推送：给所有额度 > 0 的用户发一条，发成功才扣 1 次 |

`bundle` 不需要任何环境变量（`BUNDLE_URL` 不填就用默认静态站地址），部署完云函数就能用；
推送相关的四个动作才依赖 `TPL_ID` 等变量。

**云函数环境变量**（控制台 → 云函数 → notify → 配置，改完要重新部署）：

| 变量 | 值 | 说明 |
| --- | --- | --- |
| `TPL_ID` | 模板 ID | 必须填，否则 dispatch 直接返回「模板未配置」 |
| `TPL_FIELDS` | `{"thing1":"headline","date2":"date"}` | 模板字段 → 内容类型（`headline`/`summary`/`date`/其他=纯文本） |
| `TPL_STATE` | `trial` 或 `formal` | 体验版用 `trial`，正式版用 `formal`；默认 `trial` |
| `BUNDLE_URL` | `https://qdii.liqt91.top/ndx-bundle.json` | 推送内容来源，一般不用改 |

**部署后先自检**：云开发控制台 → 云函数 → notify → 测试，传 `{"action":"test"}`。
返回 `ok: true` 且带 `summary` / `data` 才算模板和线上数据都通了；再手跑一次
`{"action":"dispatch"}` 确认真能发出去。

**每日推送**：给 notify 配定时触发器，cron 填 `0 50 14 * * *`（每天 14:50，对齐抓取的
收盘前那次）。触发器只能在控制台配，开发者工具里改 `config.json` 无效。

**数据从哪来**：notify 用 Node 内置 `https` 拉线上 bundle（云函数出网不受 request 合法域名
限制），不再从云存储下载——那份早已不更新。小程序端配了 `CLOUD_ENV` 后直接调
`notify(action=bundle)` 取数，不经过 wx.request；云函数不需要上传任何数据文件。

额度上限 60 次；发送失败**不扣**额度（用户攒了 50 次一次都没收到是最坏的体验）。

## 四、数据更新（全自动，无需人工）

`refresh.yml` 每天抓取回写后会自动跑 `node scripts/mp-sync.mjs`，同时生成
`public/ndx-bundle.json`（线上真身）和 `miniprogram/data/bundle.json` + `bundle.js`（包内兜底），
三份随本次 push 一起上线——EdgeOne Pages 重建后，`https://qdii.liqt91.top/ndx-bundle.json`
就是当天最新数据。**不需要手动上传，也不需要重新发小程序版本。**

本地改了 `data/*.json` 后想手动同步、或要校验三份是否一致：

```bash
node scripts/mp-sync.mjs          # 重新生成三份 bundle
node scripts/mp-sync.mjs --check  # 只校验三份与 data/ 一致，不写文件（CI 用）
```

校验（建议进 CI，与抓取同一个 job 里跑）：

```bash
node scripts/mp-check.mjs      # 结构 / 语法 / 事件绑定 / 数据同步 / 口径交叉验证 / 合规自检
```

`mp-check` 里每个指数都有三组口径交叉验证：小程序端的装配、Node 端的摘要、抓取脚本
当时记下的值，三者必须给出同一个答案——数字对不上说明某处口径漂了。纳指和标普各自验一遍。

导航是三项：纳指 / 标普 / 订阅。日历和关于页仍在包里注册，但从 tabBar 移除了——
它们不算主导航，需要时可从网页版看。

## 五、云开发环境与本地开发

### 必须做：开通云开发 + 部署 notify（数据与推送都靠它）

第三方平台（WorkBuddy）代管了服务器域名，mp 后台配不了 request 合法域名（2026-12-18 核实）。
所以：

1. **开通云开发环境**：<https://mp.weixin.qq.com> 登录 → 左侧「云开发」→ 开通环境（个人主体可用，
   按平台计费）→ 在「设置 → 环境」复制**环境 ID**。
2. **填环境 ID**：`config.js` 的 `CLOUD_ENV` 填上刚才的环境 ID（`SUBSCRIBE_TEMPLATE_ID` 做推送时再填）。
3. **部署云函数**：微信开发者工具打开 `miniprogram/` → 右键 `cloudfunctions/notify` →
   「上传并部署：云端安装依赖」。
4. **重新发布体验版**：真机扫码，首屏应显示「数据来源：云端」。

没做第 1–3 步时：首屏显示「数据来源：包内兜底」，订阅页点「+1 次通知」提示
「还没开通云开发环境（config.js 的 CLOUD_ENV）」——这是配置缺失的明确提示，不是 bug。

云端配置好后**不需要**在云开发控制台手动上传 bundle：`notify(action=bundle)` 每次现拉
`https://qdii.liqt91.top/ndx-bundle.json`，跟着 refresh.yml 每天自动最新。

### 本地开发

用微信开发者工具打开 `miniprogram/` 目录（`project.config.json` 里 `miniprogramRoot` 是 `./`），
换成自己的 AppID（`cloudfunctionRoot` 已指向 `cloudfunctions/`）。

没配 `CLOUD_ENV` 时数据走 `wx.request` 直连静态站；开发者工具勾「不校验合法域名」能跑通，
真机体验版不通（已被白名单拦）。

## 六、已知的坑

- **别把额度数据塞进包内 JSON 就完事**：那样每次数据更新都要重新提审，走不通。
  线上真身在静态站，包内那份只兜底。
- **数据请求必须走统一数据层**：`wx.request` 只在 `utils/store.js` 的 `fetchRemote` 里发，
  云函数取数只在 `fetchFromCloud` 里调、统一入口是 `fetchLatest`（配了 `CLOUD_ENV` 优先云函数）。
  不要散到页面里——门禁禁止 `pages/` 下直接 `wx.request`（集中管理和失败回落）。
- **订阅次数必须存在云端**：本地存储换设备、清缓存就丢，用户会莫名发现额度没了。
- **`wx.requestSubscribeMessage` 一次授权只对应一条消息**：想每天推就得让用户攒次数，
  攒够 50 次 = 推 50 天。UI 上要写清规则，否则用户点一下发现只多一条会以为被骗。
- **不要在小程序里放外链跳转**：`web-view` 的业务域名要在目标域名根目录放校验文件，
  第三方域名放不了。
- **合规自检在 `mp-check.mjs` 里**：新增页面若出现「立即购买」这类行动号召、
  `web-view`、或页面里直接 `wx.request`，门禁会变红。
