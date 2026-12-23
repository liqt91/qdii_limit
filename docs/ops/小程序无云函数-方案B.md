# 小程序去云函数：方案 B（EdgeOne Functions + Blob + schedules）

> 2026-12-21 定案：微信推送保留、数据每日自动更新，**不再使用云开发（云函数 / 云数据库）与轻量云服务器**。
> 状态：**2026-12-22 代码已实施**（EdgeOne 5 个接口、小程序去云化、门禁与冒烟同步，全部本地提交）；
> 待 mp 后台配 request 合法域名、订阅消息模板、AppSecret 与 EdgeOne 环境变量后真机验证。
> 手动步骤见「六、你需要手动操作的步骤」。

## 一、目标与边界

- 小程序数据：`wx.request` 直连静态站 `https://qdii.liqt91.top/ndx-bundle.json`，失败回落本地缓存 / 包内兜底。
- 微信推送：订阅登记、额度、每日推送全部跑在 EdgeOne（Functions + Blob + schedules）。
- 删除：`miniprogram/cloudfunctions/`、`wx.cloud.*` 调用、`CLOUD_ENV`、云开发环境。
- 保留：轻量云服务器不再承担任何职责（仅作历史备份，不参与链路）。
- 合规不变：个人主体「一次授权 = 一条消息」，用户攒次数、发成功才扣。

## 二、链路

```
【数据】
EdgeOne schedules 08:07 / 12:07 / 16:07
  → /api/jobs/dispatch（nonce + 每日闸，Blob jobs-guard）
  → GitHub Actions refresh.yml（抓取 / 门禁 / mp-sync）
  → git push → EdgeOne Pages 重建静态站
  → https://qdii.liqt91.top/ndx-bundle.json
  → 小程序 wx.request 直接拉（request 合法域名 = qdii.liqt91.top）

【推送】
小程序 wx.login() → code
  → POST /api/wx/session → EdgeOne Function → jscode2session → openid
  → 返回自建 token（Blob wx-subs: sess_<token>）
用户点「+1 次通知」
  → wx.requestSubscribeMessage（模板 ID 在 config.js）
  → 允许 → POST /api/wx/add（token）→ 额度 +1（封顶 60）
用户打开订阅页
  → POST /api/wx/quota（token）→ 显示剩余次数
EdgeOne schedules 08:20（第 4 条）
  → POST /api/wx/push（nonce + 当日闸 + 时间窗）
  → 读 Blob sub_<openid> 列表 → stable_token → subscribeMessage.send
  → 发送成功才扣 1 次
```

## 三、接口与存储

所有接口在 `edge-functions/api/wx/` 下，域名同 `qdii.liqt91.top`，小程序不需新增白名单。

| 路径 | 鉴权 | 请求 | 响应 |
|---|---|---|---|
| `POST /api/wx/session` | 无（code 由微信签发） | `{code}` | `{ok:true, token, quota, expiresAt}`；错误 `bad_code` / `wechat_error` |
| `POST /api/wx/quota` | `Authorization: Bearer <token>` | — | `{ok:true, quota}`；失效 `401 bad_session` |
| `POST /api/wx/add` | 同上 | — | `{ok:true, quota, capped}`，每次 +1，封顶 60 |
| `POST /api/wx/push` | `{cron_secret}` 或 schedule 的 `nonce` | — | `{ok, total, sent, failed, skipped}`；写 `push_last` |
| `POST /api/wx/ping` | `{cron_secret}` | — | 调 `stable_token` 探活，只返回 `{ok, errcode, errmsg}`，不返回 token 明文 |

**`/api/wx/push` 的 nonce 防护**（nonce 公开在 `edgeone.json`，必须防滥用）：

- 带 `CRON_SECRET`：随时可手动触发，不受时间窗和当日闸限制。
- 仅带 `DISPATCH_NONCE`：只允许北京时间 **08:00–09:00** 内调用，且 Blob `jobs-guard` 里 `job_sent_wx_push_<YYYY-MM-DD>` 未写入；成功后立即落闸，同日第二次返回 409。
  这样外人即使拿 nonce 也只能在推送窗口内触发一次，等价于替 schedule 干活，不能半夜偷跑刷额度。

**Blob 存储**（`@edgeone/pages-blob`，已有依赖）：

| 命名空间 | key | 值 |
|---|---|---|
| `wx-subs` | `sub_<openid>` | `{quota, updatedAt}` |
| `wx-subs` | `sess_<token>` | `{openid, exp}`（token 30 天有效，`crypto.getRandomValues` 生成） |
| `wx-subs` | `push_last` | 最近一次推送摘要 `{at, total, sent, failed, skipped, error?}` |
| `jobs-guard` | `job_sent_wx_push_<date>` | 当日推送闸（与 refresh 闸同命名空间，key 前缀 `job_`） |

> 读一律 `{ consistency: 'strong' }`；列订阅者用 `store.list({ prefix: 'sub_', consistency: 'strong' })`（SDK 已支持）。
> `onlyIfNew` 在 SDK 0.0.21 不保证原子，不能拿来当闸；仍是「读闸 → 执行 → 落闸」。

**微信接口**（全是服务端 HTTP，AppSecret 不出服务端）：

- `GET https://api.weixin.qq.com/sns/jscode2session?appid=&secret=&js_code=&grant_type=authorization_code` → `openid`（`session_key` 不落库、不回传）。
- `POST https://api.weixin.qq.com/cgi-bin/stable_token` body `{grant_type:'client_credential', appid, secret, force_refresh:false}` → `access_token`。选 stable_token 是因为**不要求配置 IP 白名单**，适合 EdgeOne 出网 IP 不固定的情况。
- `POST https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=` body `{touser, template_id, page:'pages/index/index', miniprogram_state, lang:'zh_CN', data}`。
  - `errcode === 0` → 扣 1 次（quota-1，最低 0）。
  - `errcode === 43101`（用户未授权/拒收）→ 不扣，将该用户 quota 置 0（清掉无效授权）。
  - 其他错误（如 47003 模板字段不对）→ 不扣，记入 failed；改配置后重试即可。
  - 正文映射：`headline` / `summary` / `quota` 均截到 20 字，`time` 填北京时间 `YYYY-MM-DD HH:mm`，`date` 填 `YYYY-MM-DD`；`thing` 类字段超 20 字会报 47003。
  - 当前模板 78498：`time4=time`（公告发布时间），`thing5=quota`（如「今日可投：纳指125元；标普100元」）。模板名由微信固定展示，正文用「今日可投」补足语义；家数在小程序内查看。

## 四、代码改动清单

**新增**

- `edge-functions/api/wx/session.js`、`quota.js`、`add.js`、`push.js`、`ping.js`
- `miniprogram/utils/wxapi.js`：封装 `wx.login` + token 缓存 + `wx.request` 调 `/api/wx/*`；`pages/` 仍不直接 `wx.request`（门禁保留）。
- `scripts/wx-api-smoke.mjs`：mock fetch / Blob 测 5 个接口的分支（新增到 package.json，例如 `wx:smoke`）。

**修改**

- `edgeone.json`：新增第 4 条 schedule `wx-push-0820`（cron `20 8 * * *`，path `/api/wx/push`，payload `{nonce}`，沿用现有 nonce）。
- `miniprogram/config.js`：删 `CLOUD_ENV`；加 `API_BASE: 'https://qdii.liqt91.top'`；保留 `SUBSCRIBE_TEMPLATE_ID`（客户端 `wx.requestSubscribeMessage` 需要，非机密）。
- `miniprogram/utils/store.js`：删 `fetchFromCloud`、`cloud` 来源态、云函数错误映射；`fetchLatest()` 直接 `fetchRemote()`；来源只剩 线上 / 本地缓存 / 包内兜底。
- `miniprogram/pages/subscribe/subscribe.js`：`call('notify',…)` 改为 `wxapi.queryQuota()/addQuota()`；`wx.cloud` 相关分支全删。
- `miniprogram/app.js`：注释改数据流；`App` 逻辑不变（仍 `loadCached` → `fetchLatest`）。
- `miniprogram/project.config.json`：删 `cloudfunctionRoot`。
- `scripts/mp-check.mjs`：5c/5d 改为「无云函数」断言（`wx.cloud` 全仓禁止、`wx.request` 仅在允许的模块、store 行为测试改 mock `wx.request`、订阅页用 wxapi）；删 notify 云函数断言。
- `scripts/jobs-dispatch-smoke.mjs`：schedule 数量 3 → 4，校验第 4 条 name/cron/path/payload.nonce。
- `miniprogram/README.md`、`README.md`：重写订阅与推送章节，删云开发部署说明，补 EdgeOne 环境变量与手动步骤。

**删除**

- `miniprogram/cloudfunctions/notify/`（整目录，含 package.json）。
- 小程序里全部 `wx.cloud.*` 引用。

**实施结果（2026-12-22）**：上述新增/修改/删除均已完成。五个 EdgeOne 函数保持自包含
（不跨入口相对导入，沿袭 `jobs/status.js` 的约定）；`utils/wxapi.js` 封装登录与 token 缓存，
会话失效自动重登一次。验证：`mp:check` 451/451、`jobs:smoke` 106/106、`wx:smoke` 48/48、
`check:index --no-dist` 107/107，5 项负向验证（注入云端来源态、回挂 `wx.cloud`、改错推送 cron、
去掉时间窗、去掉成功码判断）均按预期变红并逐字节还原。

## 五、环境变量（EdgeOne 控制台 → 项目 → 环境变量）

| 变量 | 值 | 说明 |
|---|---|---|
| `WX_APPID` | `wxaf6c0c1d8253e6a1` | 不机密，也可留默认 |
| `WX_APPSECRET` | 后台获取，**不要发到聊天/仓库** | 服务端调 `jscode2session` / `stable_token` |
| `WX_TPL_ID` | `YbUSmQuEjYWyf63bOOui5X_aKz546NuHC_jxk_eZpc4` | 额度重置公告提醒（编号 78498） |
| `WX_TPL_FIELDS` | `{"time4":"time","thing5":"quota"}` | 公告发布时间 + 两指数额度摘要 |
| `WX_TPL_STATE` | `trial` 或 `formal` | 体验版测 `trial`；正式发布后改 `formal` |

原有的 `GH_DISPATCH_TOKEN`、`DISPATCH_NONCE`、`CRON_SECRET` 保持不动。**改完环境变量必须点一次「重新部署」才注入函数。**

缺少 `WX_APPSECRET` / `WX_TPL_ID` 时接口返回明确错误（不静默成功），小程序订阅页显示失败原因。

## 六、你需要手动操作的步骤

按顺序做，做完每一步告诉我结果；第 1、2 步是硬前提。

### 1. 拿回服务器域名配置权

打开 <https://mp.weixin.qq.com> → 开发管理 → 开发设置 → 服务器域名：

- **页面可编辑** → 直接在「request 合法域名」加一条 `https://qdii.liqt91.top`，保存。
- **页面是灰的**（显示已托管给第三方平台）→ 先到：设置 → 第三方设置 → 管理授权（或第三方平台授权管理）→ **取消对 WorkBuddy 第三方平台的授权**（权限集 18「小程序开发与数据分析」包含服务器域名，不能只取消子项）。
  - 取消后 WorkBuddy 不能再代传代码/代发应用卡，小程序改用「微信开发者工具」上传发布。
  - 取消后再回到「开发设置 → 服务器域名」加 `https://qdii.liqt91.top`。
- 顺便确认：**小程序备案**是否已完成（没完成只能传体验版，不能上架）。

### 2. 先设置服务类目（2026-12-21 补：订阅消息提示「请先设置小程序类目」）

订阅消息模板库按小程序服务类目筛选，**没设类目时「功能 → 订阅消息」会直接提示先设置类目**，连模板库都进不去。所以这一步在申请模板之前：

1. mp.weixin.qq.com → 左下角点小程序头像/昵称 → **账号设置 → 基本信息 → 服务类目 → 详情** → 「添加类目」，管理员微信扫码验证。
2. **推荐类目**：`工具 → 信息查询`（无需资质、个人主体可申请）；可再加 `工具 → 效率`。
   - 这是展示 QDII 场外申购额度/开放状态的信息查询工具，不提供交易、不提供投资建议，与实际内容一致。
   - **不要选金融/理财/证券类**：需要金融资质，个人主体会被驳回；也不要选资讯/新闻（个人不可做）。
   - 个人主体最多选 5 个类目，每月最多添加/修改 5 次；类目必须与页面实际内容一致，否则提审被驳回。发布后改类目需要重新提审。
3. 类目保存后（一般即时生效，需资质的类目才走审核；上述两个类目无资质要求）再进入订阅消息。

### 2.1 申请订阅消息模板

> **未备案也能申请模板**：模板申请/选用只看小程序服务类目，不校验备案状态；备案只挡「提交审核 → 发布正式版 / 上架」。
> 微信官方社区答复（2024-11）：体验版测试的小程序不发布上线，不要求备案，可以测试订阅消息接口。
> 所以顺序可以是：先设类目 → 选模板 → 体验版（`WX_TPL_STATE=trial`）把订阅 + 推送跑通 → 备案完成后再提审正式版、把 `WX_TPL_STATE` 改 `formal`。
> 若后台页面实际提示需要备案/认证才能开通订阅消息，以页面提示为准，先把备案提交上。

后台 → 功能 → 订阅消息 → 公共模板库 → 选一个与类目匹配的「服务通知」类模板 → 选用（一次性订阅）。
- 公共模板库按类目自动筛选（例如「工具-信息查询」下可能只有更新/提醒类模板），**翻到最后一页**有「找不到你想要的模板？帮我们完善模板库」入口，可提交自定义模板申请（平台审核约 1–3 个工作日，模板字段格式固定不可改）。
- 个人主体只能用一次性订阅；长期订阅只对政务/医疗/交通/金融/教育等企业类目开放。
- 找不到完全匹配的模板时，优先改造相近模板（例如“待办提醒”“事项更新通知”），把标题/摘要/日期映射到已选的模板字段。

把这两样告诉我（不是机密，可直接贴）：

- **模板 ID**
- **字段名与类型**（例如 `thing1` / `thing2` / `date3`），以及你期望每个字段放什么内容（标题 / 摘要 / 日期）

注意：`thing` 类型字段最多 20 个字符（代码会截断）；字段名对不上会报 47003。

### 3. 获取 AppSecret

后台 → 开发管理 → 开发设置 → 开发者 ID → AppSecret → 生成/重置（只显示一次）。

- **不要发给我、不要写进仓库**；下面第 4 步直接填 EdgeOne 控制台。
- 如果之前有别的系统用过旧 AppSecret，重置会让旧的失效（目前没有其他系统在用）。

### 4. 在 EdgeOne 控制台填环境变量

项目 → 环境变量，新增：

```
WX_APPID      = wxaf6c0c1d8253e6a1
WX_APPSECRET  = <第 3 步拿到的 AppSecret>
WX_TPL_ID     = YbUSmQuEjYWyf63bOOui5X_aKz546NuHC_jxk_eZpc4
WX_TPL_FIELDS = {"time4":"time","thing5":"quota"}
WX_TPL_STATE  = trial
```

保存后点一次**重新部署**。原有的 `GH_DISPATCH_TOKEN`、`DISPATCH_NONCE`、`CRON_SECRET` 不要动。

### 5. 等我改完代码后 `git push`

我改完会本地提交（不 push），你在仓库根目录 `git push`，EdgeOne 自动构建并部署新函数与第 4 条 schedule。push 完告诉我，我来做：

- `curl` 验 `/api/wx/ping`（探 EdgeOne → api.weixin.qq.com 通不通）
- 验 `/api/wx/push` 的鉴权 / 时间窗 / 当日闸分支
- 检查 `/api/jobs/status` 的 refresh 三跳仍正常（第 4 条 schedule 不进 jobs 闸）

### 6. 用微信开发者工具上传体验版

安装微信开发者工具 → 导入 `miniprogram/` 目录 → AppID 用 `wxaf6c0c1d8253e6a1`（`project.config.json` 已填）→ 上传 → 在后台设为体验版 → 手机扫码。

不需要开通云开发，不要建云开发环境。真机自检：

1. 首屏显示「数据来源：线上」（不再显示包内兜底 / 云端）。
2. 订阅页显示「剩 N 次」（首次 0 或已有值）。
3. 点「+1 次通知」→ 微信弹订阅授权 → 允许 → 次数 +1。
4. 告诉我，我用 `CRON_SECRET` 手动触发一次推送（此时 `WX_TPL_STATE=trial`），确认手机收到服务通知且次数减 1。

### 7. 提审与正式版

体验版验证通过后，在后台提交审核、发布正式版（需备案完成）；发布后把 EdgeOne 环境变量 `WX_TPL_STATE` 改为 `formal` → 重新部署 → 我再手动触发一次确认正式版能收到。

## 七、验证口径（我来做）

- `scripts/wx-api-smoke.mjs`：session / quota / add / push / ping 正常与异常分支（bad_code、会话失效、模板未配、43101 不扣、成功扣 1、nonce 时间窗外拒绝、当日闸 409、CRON_SECRET 绕过）。
- 负向验证：删掉时间窗判断、删掉扣次数、把 43101 改成扣次数、把 nonce 当无条件放行——对应断言必须红，再逐字节还原。
- `mp-check`：无 `wx.cloud` 残留；`pages/` 无直接 `wx.request`；store 行为测试覆盖 线上/缓存/包内 三态与失败短因。
- `jobs-dispatch-smoke`：4 条 schedule 名称与 cron 断言；负向验证注入旧 cron 即红。
- 线上：`/api/wx/ping` 200 → 真机首屏「线上」→ 订阅加次数 → 手动 push 收到并扣次数 → 次日 08:07/08:20 看 schedule 是否自动跑。

## 八、风险与兜底

| 风险 | 应对 |
|---|---|
| EdgeOne 出网调不通 `api.weixin.qq.com` | 用 `/api/wx/ping` 实测；不通则推送发送挪到 GitHub Actions（AppSecret 放 GitHub secrets，openid 仍存 Blob，由 EdgeOne 或 Actions 读）；仍不需要轻量云 |
| Edge Function 单次执行时长不够（大批量订阅者） | 个人体量远小于限制；如不够则分批（按 list cursor 每次推 N 人，schedule 多次）或挪到 Cloud Functions（免费版 30–120s）/ GitHub Actions |
| nonce 公开被提前触发 | 08:00–09:00 时间窗 + 每日闸；CRON_SECRET 随时可手动补推 |
| AppSecret 泄露 | 只在 EdgeOne 环境变量；不写仓库、不进聊天；必要时后台重置后同步改环境变量 |
| 第三方授权取消后无法用应用卡发布 | 改用微信开发者工具或 `miniprogram-ci`；首次上传需你在开发者工具扫码登录 |
| 订阅消息模板字段不匹配（47003） | 改 `WX_TPL_FIELDS` 环境变量并重新部署；不扣次数 |
