# 纳指开门日报 · 微信小程序

> **2026-12-22 去云化**：云开发（云函数 `notify` / 云数据库 `subs` / `CLOUD_ENV`）已整体移除。
> 数据由 `wx.request` 直连静态站，订阅与推送全部跑在 **EdgeOne Functions + Blob**。
> 不需要云开发环境，也不需要轻量云服务器。完整方案见 `docs/ops/小程序无云函数-方案B.md`。

这是网页版（<https://qdii.liqt91.top>）的**只读展示壳**。真身在网页版，小程序里不放任何开户、
购买、跳转入口——这是它能被个人主体上架的前提。

首页普通 A/C 等份额保持紧凑表格；直销、指定渠道、投顾等特殊份额默认折叠，摘要保留
「直销 200 元」或「A/C/I/T 共用 5 元」等关键结论，展开后显示渠道与限额说明。首页总额只算
普通代销且按 `limitPool` 去重，特殊渠道额度单列；详情页展示公告来源与生效日期。

```
抓取脚本 → data/*.json → scripts/mp-sync.mjs
                            ├─ public/ndx-bundle.json       线上真身
                            ├─ miniprogram/data/bundle.json 包内数据副本（供门禁比对）
                            └─ miniprogram/data/bundle.js   包内兜底（store.js require 它）
public/ndx-bundle.json 随 refresh.yml 每日 push → EdgeOne Pages 重建
                            → https://qdii.liqt91.top/ndx-bundle.json
                            → 小程序 wx.request 直连（主路径）
→ 失败回落本地缓存 / 包内 bundle.js
```

数据不打包进小程序包当作**唯一来源**：包内数据随版本发布走，而数据每天变，打进包里
每更新一次就得重新提审一次。线上真身走静态站，小程序每次打开都拉最新，不用发版；
包内那份 `data/bundle.js` 只是断网 / 域名未放行时的兜底。

> **为什么兜底是 `.js` 不是 `.json`**：微信小程序的 `require()` 只接受 JS 模块，直接
> `require('../data/bundle.json')` 会在上传/发布编译期报
> `Couldn't resolve the Js file "../data/bundle.json"`（预览和 Node 自检都不报，只有真发布报）。
> `bundle.js` 的内容就是 `module.exports = <bundle.json>`，由 `mp-sync.mjs` 同步生成，
> 门禁会逐字节校验两者同源。别把它改回 `.json`。

## 一、上架前要办的事

1. **注册小程序**（个人主体即可），在 <https://mp.weixin.qq.com> 走完注册与实名。
2. **设服务类目**：左下角头像 → 账号设置 → 基本信息 → 服务类目 → 添加 `工具 → 信息查询`。
   **订阅消息模板库按类目筛选，没设类目会提示「请先设置小程序类目」**，所以这一步在选模板之前。
   不要选金融/理财/证券类（需资质，个人主体驳回），名称也避开「基金 / 理财 / 纳指 / 额度 / 投资」等词。
3. **配 request 合法域名**：开发管理 → 开发设置 → 服务器域名 →「request 合法域名」加一条
   `https://qdii.liqt91.top`（主域名 `liqt91.top` 已备案，HTTPS 正常）。
   - 若页面是**灰色**（仍挂在 WorkBuddy 第三方平台授权下）：设置 → 第三方设置 → 管理授权 →
     取消该授权，再回来配域名；此后发布改用微信开发者工具，不再走应用卡。
   - 开发者工具勾「不校验合法域名」不能作为真机依据；真机首屏显示「数据来源：线上」才算通。
4. **小程序备案**：自 2023-09 起强制，个人主体也能办（1–20 个工作日）。**备案只挡上架，
   不挡体验版，也不挡申请订阅消息模板**；提交后名称会锁定，先定好名字再提交。
5. **申请订阅消息模板**：功能 → 订阅消息 → 公共模板库 → 选用一次性订阅模板，记下**模板 ID**
   和**字段名**（如 `thing1` / `date3`）；找不到合适的可翻到最后一页「帮我们完善模板库」提交自定义模板。

微信认证**不需要**：不影响发布、类目和订阅消息，个人主体也不解锁支付等能力。

## 二、微信推送（订阅消息）

小程序没有邮箱订阅，只有微信通知一条通道。平台规则是「一次授权 = 一条消息」，
所以订阅页用「攒次数」：每点一次 `+1 次通知` 弹一次授权，允许了才记 1 条发送额度，
攒够 N 次就能推 N 天，封顶 60 次。次数存 Blob `wx-subs`（换设备、清缓存都不丢）。

客户端只需在 `config.js` 填 `SUBSCRIBE_TEMPLATE_ID`（非机密，授权弹窗要用）；
登录、查额度、攒额度由 `utils/wxapi.js` 发 `wx.request` 到 EdgeOne 接口：

| 接口 | 作用 | 鉴权 |
|---|---|---|
| `POST /api/wx/session` | `wx.login` 的 code 换 openid，签发 30 天 token | 无（code 由微信签发） |
| `POST /api/wx/quota` | 查剩余次数 | `Authorization: Bearer <token>` |
| `POST /api/wx/add` | 攒 1 次（授权成功后调用） | 同上 |
| `POST /api/wx/push` | 每日推送，08:20 schedule 触发 | nonce（限 08:00–09:00 且每天一次）或 `CRON_SECRET` |
| `POST /api/wx/ping` | 探活 EdgeOne 到微信 API 的出网 | `CRON_SECRET` |

- `session_key` 不落库、不回传；openid 只作 Blob key 的一部分。
- 订阅消息发送失败**不扣**次数；`43101`（用户拒收）清掉无效授权；`47003`（模板字段不对）记失败、改环境变量重试。
- 08:20 的 schedule 在 `edgeone.json` 里是第 4 条 `wx-push-0820`，用与 refresh 相同的 nonce。

> **合规提醒**：个人主体小程序**不能用订阅消息每天群发**。平台只允许「一次授权 = 一条」
> 的一次性订阅；「长期订阅」（含每日一次）只对政务民生 / 医疗 / 交通 / 金融等线下公共服务
> 类目开放，本日报不符。所以攒次数是唯一合规的做法，别改成「一次订阅天天推」。

## 三、EdgeOne 环境变量与验证

在 EdgeOne 控制台 → 项目 → 环境变量配置，**改完必须点一次「重新部署」**：

| 变量 | 值 | 说明 |
|---|---|---|
| `WX_APPID` | `wxaf6c0c1d8253e6a1` | 小程序 AppID |
| `WX_APPSECRET` | 后台「开发设置 → 开发者 ID」生成 | **不要写入仓库或聊天** |
| `WX_TPL_ID` | `YbUSmQuEjYWyf63bOOui5X_aKz546NuHC_jxk_eZpc4` | 额度重置公告提醒（编号 78498） |
| `WX_TPL_FIELDS` | `{"time4":"time","thing5":"quota"}` | 发布时间 + 两指数额度摘要（≤20 字） |
| `WX_TPL_STATE` | `trial` / `formal` | 体验版 `trial`，正式版发布后改 `formal` |

原有的 `GH_DISPATCH_TOKEN`、`DISPATCH_NONCE`、`CRON_SECRET` 不变；Blob 命名空间 `wx-subs`
无需绑定，首次调用自动创建。

部署后按顺序验证：

```bash
# 1. 探活 EdgeOne 能否调通 api.weixin.qq.com（返回 ok:true 才算通）
curl -X POST https://qdii.liqt91.top/api/wx/ping \
  -H 'content-type: application/json' -d '{"cron_secret":"<CRON_SECRET>"}'

# 2. 手动推送一次（此时 WX_TPL_STATE=trial），手机应收到服务通知、订阅页次数 -1
curl -X POST https://qdii.liqt91.top/api/wx/push \
  -H 'content-type: application/json' -d '{"cron_secret":"<CRON_SECRET>"}'
```

若 ping 报网络错，说明 EdgeOne 出网到微信 API 不通，退路是 GitHub Actions 执行推送脚本
（AppSecret 放 GitHub secrets，订阅者仍存 Blob），同样不需要云服务器。

## 四、数据更新（全自动，无需人工）

`refresh.yml` 每天 08:07 / 12:07 / 16:07 抓取回写后会自动跑 `node scripts/mp-sync.mjs`，同时生成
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
node scripts/wx-api-smoke.mjs  # EdgeOne 微信订阅接口冒烟（mock fetch / Blob，零外网）
```

`mp-check` 里每个指数都有三组口径交叉验证：小程序端的装配、Node 端的摘要、抓取脚本
当时记下的值，三者必须给出同一个答案——数字对不上说明某处口径漂了。纳指和标普各自验一遍。

导航是三项：纳指 / 标普 / 订阅。日历和关于页仍在包里注册，但从 tabBar 移除了——
它们不算主导航，需要时可从网页版看。

## 五、本地开发

用微信开发者工具打开 `miniprogram/` 目录（`project.config.json` 里 `miniprogramRoot` 是 `./`，
AppID 已填 `wxaf6c0c1d8253e6a1`）。开发者工具勾「不校验合法域名」可本地调试；
真机体验版必须完成上面的「request 合法域名」配置，否则首屏显示「数据来源：包内兜底（域名未放行）」。

### 不装开发者工具：miniprogram-ci 上传

1. 在 mp 后台「开发管理 → 开发设置 → 小程序代码上传密钥」生成并下载密钥，同时配置上传 IP 白名单。
2. 把密钥放到仓库根目录 `private.wxaf6c0c1d8253e6a1.key`（已被 `.gitignore` 排除），或用 `MP_PRIVATE_KEY_PATH` 指定本机其他路径。不要把密钥发到聊天或提交到 Git。
3. 在仓库根目录执行：

```bash
npm run mp:upload -- --version 0.1.0
# 自定义版本管理里的项目备注：
npm run mp:upload -- --version 0.1.0 --desc "紧凑表格与订阅优化"
```

`--desc` 会传给官方 CLI 的 `--ud`。`--robot N` 只能把开发者显示为 `ci机器人N`，不能自定义姓名。

脚本会先跑 `mp-check`，通过后才调用官方 `miniprogram-ci` 上传。成功后到 mp 后台
「管理 → 版本管理 → 开发版本」把它设为体验版；上传不会自动提审或发布。
若报 `-10008 invalid ip`，把错误中列出的**当前出口 IP** 加入上传 IP 白名单后重跑；
使用代理时出口 IP 可能变化，以微信报错里的 IP 为准。

## 六、已知的坑

- **别把额度数据塞进包内 JSON 就完事**：那样每次数据更新都要重新提审，走不通。
  线上真身在静态站，包内那份只兜底。
- **数据请求必须走统一数据层**：`wx.request` 只在 `utils/store.js` 的 `fetchRemote` 里发，
  订阅接口只在 `utils/wxapi.js` 里发；统一入口是 `fetchLatest`。不要散到页面里——
  门禁禁止 `pages/` 下直接 `wx.request`（集中管理和失败回落）。
- **订阅次数必须存在服务端**：本地存储换设备、清缓存就丢，用户会莫名发现额度没了。
- **`wx.requestSubscribeMessage` 一次授权只对应一条消息**：想每天推就得让用户攒次数，
  攒够 50 次 = 推 50 天。UI 上要写清规则，否则用户点一下发现只多一条会以为被骗。
- **不要在小程序里放外链跳转**：`web-view` 的业务域名要在目标域名根目录放校验文件，
  第三方域名放不了。
- **合规自检在 `mp-check.mjs` 里**：新增页面若出现「立即购买」这类行动号召、
  `web-view`、`wx.cloud.*`、或页面里直接 `wx.request`，门禁会变红。
