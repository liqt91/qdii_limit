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
小程序冷启动 wx.request 拉取 ↑ → 失败回落本地缓存 / 包内 bundle.js
```

数据不打包进小程序包当作**唯一来源**：包内数据随版本发布走，而数据每天变，打进包里
每更新一次就得重新提审一次。线上真身走静态站，小程序每次打开都拉，零云服务、不需发版；
包内那份 `data/bundle.js` 只是断网/线上失败时的兜底。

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

> **服务器域名**：小程序数据走 `wx.request` 直连 `https://qdii.liqt91.top/ndx-bundle.json`，
> 需在后台把它加进「request 合法域名」。主域名 `liqt91.top` 已在境内备案，子域名随备案覆盖，
> 微信后台保存时会校验备案。具体配置步骤见「五、本地开发」。

## 二、云开发环境（仅订阅功能用，数据接入不需要）

**数据接入不需要云开发**——bundle 走静态站 `API_BUNDLE`。云开发只服务于订阅次数
（`CLOUD_ENV`，`notify` 云函数）和邮件订阅转发，不配也能正常看数据。

要开订阅功能：小程序 → 云开发 → 开通环境（选按量付费或免费额度），记下**环境 ID**。

需要建一个集合 `subs`（云数据库 → 新建集合），用于存订阅推送次数。

然后把 `miniprogram/config.js` 填上（`API_BUNDLE` 已有值，不要动）：

```js
module.exports = {
  API_BUNDLE: 'https://qdii.liqt91.top/ndx-bundle.json',  // 数据源，已配好
  CLOUD_ENV: '你的环境 ID',                               // 仅订阅次数用，留空=不启用
  SUBSCRIBE_TEMPLATE_ID: '订阅消息模板 ID',
  API_SUBSCRIBE: 'https://qdii.liqt91.top/api/subscribe',
  ...
};
```

`SUBSCRIBE_TEMPLATE_ID` 在小程序后台「订阅消息 → 公共模板」里挑一个「服务通知」类的，
把模板 ID 填进来；字段名要与模板一致，否则发送会报 47003。

## 三、云函数

两个函数在 `miniprogram/cloudfunctions/` 下，用微信开发者工具「上传并部署：云端安装依赖」：

| 函数 | 作用 |
| --- | --- |
| `notify` | 查/攒推送次数；`action=dispatch` 时给所有额度 > 0 的用户发一条订阅消息并扣 1 次 |
| `subscribe-email` | 把小程序里的邮箱订阅转发到网页版的 `/api/subscribe`（名单仍在 EdgeOne KV） |

**每日推送**：`notify` 的 `dispatch` 需要一个定时触发器。在云开发控制台给该函数配
「定时触发器」，cron 填 `0 50 14 * * *`（每天 14:50，对齐抓取的收盘前那次）。
定时触发器只能在控制台配，开发者工具里改 `config.json` 无效。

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

`mp-check` 里有三组口径交叉验证：小程序端的装配、Node 端的摘要、抓取脚本当时记下的值，
三者必须给出同一个答案——数字对不上说明某处口径漂了。

## 五、账号、合法域名与本地开发

### 配置 request 合法域名（上架必做，一次性）

小程序数据走 `wx.request`，必须把域名加进白名单，否则真机上拉不到（会回落包内兜底）：

1. 注册小程序：在 <https://mp.weixin.qq.com> 用邮箱注册、个人主体实名。
   `project.config.json` 里 `appid` 已经是真实账号（`wxaf6c0c1d8253e6a1`），后台即在上述网址登录。
2. 登录后进入：**开发 → 开发管理 → 开发设置 → 服务器域名 → request 合法域名 → 修改**
   （需管理员微信扫码验证）。
3. 填 `qdii.liqt91.top`（**不带** `https://`）。主域名 `liqt91.top` 已备案，微信保存时
   会校验备案，能通过。
4. 下载微信给的校验文件 `MP_verify_xxx.txt`，放进仓库 `public/` 根目录，commit + push
   让 EdgeOne 重建上线，确认 `https://qdii.liqt91.top/MP_verify_xxx.txt` 可访问。
5. 回后台点「保存并提交」，约 5 分钟生效；**改域名后需重新提交一次代码审核**。

同一页面还能配 `uploadFile`/`downloadFile` 合法域名——本项目只用 `wx.request`，填 request 一项即可。

### 本地开发

用微信开发者工具打开 `miniprogram/` 目录（`project.config.json` 里 `miniprogramRoot` 是 `./`），
换成自己的 AppID（`cloudfunctionRoot` 已指向 `cloudfunctions/`）。

调试期可在开发者工具勾「不校验合法域名」先跑通；体验版即可自测，不必等小程序备案与审核
（但真机体验版拉数据仍需合法域名配好，建议按上面配完再测）。

## 六、已知的坑

- **别把额度数据塞进包内 JSON 就完事**：那样每次数据更新都要重新提审，走不通。
  线上真身在静态站，包内那份只兜底。
- **数据请求必须走统一数据层**：`wx.request` 只在 `utils/store.js` 的 `fetchRemote` 里发，
  不要散到页面里——门禁禁止 `pages/` 下直接 `wx.request`（集中管理和失败回落）。
- **订阅次数必须存在云端**：本地存储换设备、清缓存就丢，用户会莫名发现额度没了。
- **`wx.requestSubscribeMessage` 一次授权只对应一条消息**：想每天推就得让用户攒次数，
  攒够 50 次 = 推 50 天。UI 上要写清规则，否则用户点一下发现只多一条会以为被骗。
- **不要在小程序里放外链跳转**：`web-view` 的业务域名要在目标域名根目录放校验文件，
  第三方域名放不了。
- **合规自检在 `mp-check.mjs` 里**：新增页面若出现「立即购买」这类行动号召、
  `web-view`、或页面里直接 `wx.request`，门禁会变红。
