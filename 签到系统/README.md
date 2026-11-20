# 签到大屏

左侧展示 **活动编码 / 动态二维码**，右侧窄条实时显示 **未签到名单**。按「先志愿汇、后第二课堂」两阶段推进，全程只读，不对平台做任何写入。

```
http://127.0.0.1:7801/          大屏 / 控制台，顶部选项卡切换（F2 也可切换）
```

当前状态：**第二课堂已完整打通**（登录 → 选活动 → 名单 520 人 / 已验证 419 人 → 亮码正常），接口参数来自 2026-11-18 的实测。志愿汇还差活动 ID。

---

## 1. 快速开始

双击 `start.bat`，或：

```bash
node server/index.js
```

首次使用四步：

1. 控制台顶部 **操作人验证**：姓名（2~10 个汉字）+ 操作密码 `xqx-gly-hdqd`。每次启动填一次。
2. 顶栏右侧 **登录第二课堂**（或 **登录志愿汇**，跟随当前阶段）：程序自动开浏览器、代填账号密码，操作人只需点「登录」（出现验证码时再输入）。账密由服务端从 `.local/*.txt` 读取，不下发到前端。
3. 控制台 **从平台拉取近期活动** → 点中目标活动绑定。换绑其他活动会注销操作人，需要重新验证。
4. 大屏的「立即同步」或等 20 秒，看「已签到 / 应到」是否变成真实数字（防艾观影11.14 为 520 人）。

**顶栏布局**：`签到系统 ｜ 大屏 控制台 ｜ 志愿汇 第二课堂 ｜ … ｜ 登录第二课堂 ｜ 全屏`。
阶段切换、平台登录都收在顶栏；控制台只负责操作人与活动绑定。大屏右下角是 `特殊签到途径（仅二课） 刷新二维码/编码 立即同步`。

浏览器用持久化 profile（`data/browser-profile`），登录一次后下次启动通常仍是登录态。想先看界面不登录：把 `config.demo.json` 复制成 `config.json`。

---

## 2. 操作人验证

控制台顶部有「操作人验证」卡：姓名 2~10 个汉字，密码固定 `xqx-gly-hdqd`。

- **首次进入验证一次即可**，之后持续操作不会掉线；**60 秒无操作自动退出**，需重新验证。
- 会话只存在内存里，进程重启即失效。
- 未验证时控制台其余卡片置灰、不可点击；后端同时拦截控制类接口（返回 401），不是只做前端遮挡。
- 换绑活动**不再**注销（换活动是连续工作）。
- 目的是防止非校青协管理人员误操作，不是账号体系。

---

## 2.5 大屏五视图

顶栏中间是视图切换：**流程说明 / 座位表 / 第二课堂 / 志愿汇 / 补签单**；对应的工具组也在顶栏，位于「全屏」左侧。

| 视图 | 顶栏工具 | 内容 |
|---|---|---|
| 流程说明 | 编辑 / 粗体 / 字号± / 字体 / 字色 / 底色 / ⟳重置 | 文本按行分段，样式落盘 |
| 座位表 | 导入图片 / 导入 Excel / 自由缩放 / ⟳重置 | 滚轮缩放，自由缩放时拖八个把手拉伸 |
| 第二课堂 | （无） | 动态二维码 + 报名名单 |
| 志愿汇 | 手动修改编码（登录按钮左侧） | 编码 + 已签到名单（按签到时间倒序） |
| 补签单 | ‹ 页码 › / 添加 / 重置 / 删除 | 最多 5 张 |
| 点名签到 | 导入名单 / 导出 / 重置 | Excel 名单，点卡片循环切换 签到→请假→缺勤 |

- 「手动修改编码」只在志愿汇页出现；弹窗里「确认」写入、「取消」退出、「重置」清除并回到自动读取。手动编码无论是否登录都会立即展示。
- 座位表导入 Excel 时优先调用本机 Excel（COM）按原生外观导出 PNG；没有 Office 或 COM 被禁用时自动回退到 HTML 渲染。
- 只有停在两个平台视图时，右上角才出现登录按钮；两个平台登录状态独立判定。
- 切换视图会同步切换轮询阶段并清空上一场的名单，避免「未登录却显示上次记录」。

**时间/地点来源**（都是平台里你申请时填的字段，不是静态文案）：

- 第二课堂：活动列表接口的 `activity_start` / `activity_end` / `activity_addr`。
- 志愿汇：活动设置页（`/activity/manage_cp/edit.do?id=`）内嵌 JSON 的 `actstarttime` / `actendtime` / `placeName` / `actaddress`。注意这些值在页面源码里，`innerText` 读不到，早期版本因此在页面上抓不到。

---

## 3. 两阶段流程

| 阶段 | 平台 | 屏幕显示 | 未签到怎么算 |
|---|---|---|---|
| ① 志愿汇 | 活动编码 | 六位活动编码 | 本地应到名单 − 志愿汇已签到 |
| ② 第二课堂 | 动态二维码 | 平台亮码 | 报名名单 − 验证状态为「已验证」 |

阶段在控制台切换，大屏立即跟随，已完成的阶段打勾。

大屏的几条展示规则：

- **名单按姓名拼音排序**（`Intl.Collator('zh')`），学号同列展示，便于现场按姓名找人。
- **「刚签到」只算 10 分钟内的验证记录**，且必须是相对上一份快照新增的人。历史数据不会被误报成刚签到；换活动时对比基线也会重建。
- 底部落款 = `config.activity.signature` + 阶段名 + 当前操作人，例如「应急管理大学 青年志愿者协会　第二课堂签到　操作人：祁雪阳」。
- 「刷新二维码」与「刚签到」同一行、底部对齐，方便右手盲操作。

---

## 4. 第二课堂：实测接口

以下全部来自实录（`data/record/session-20261118-093641`），不是猜测。

**认证**：金智教育 CAS，`http://dekt.ncist.edu.cn/ → /sys → /login → /cas → https://auth.ncist.edu.cn/authserver/login`。密码前端加密，可能要求验证码。**登录已自动化**：代填 `#username` / `#password`，操作人点「登录」即可；复用持久化 profile。

这里有个时序坑：`dekt → CAS` 是 302 跳转，`goto` 在 dekt 页 `domcontentloaded` 就返回了，此时 URL 还不是 `authserver`。若按 URL 判断会误判为“已登录”并提前返回，结果就是登录页空白、什么都没填。正确做法是直接等 `#username` 出现，填完回读校验；框架不认程序赋值时用真实键盘兜底。

**名单**：

```
POST /sys/activitysignup/list
Content-Type: application/x-www-form-urlencoded; charset=UTF-8
activity_id=<32位活动ID>&sortname=student_code&sortorder=asc&page=1&pagesize=500
```

返回体是 `{"data":[...],"startIndex":1,"totalPage":2,"totalSize":520}` —— 分页总数在 `totalSize`，不是 `total`。

字段（实测）：`student_code` 学号、`student_name` 姓名、`class_name` 班级、`org_name` 院系、
`signup_time` 报名时间、`signup_state` 报名状态、**`verify_state` 验证状态**、`verify_time` 验证时间。

`verify_state` 是枚举：**1 = 已验证、0 = 未验证**（用 `verify_time` 是否为空交叉确认过）。
所以「未签到」= 全部报名记录 − `verify_state=1`。

> ⚠️ 这一版最大的坑：用 `fetch` 传字符串 body 时，浏览器默认按 `text/plain` 发送。平台只解析
> `application/x-www-form-urlencoded`，缺这个头会导致**参数被整体忽略**——接口照样 200，但
> `totalSize` 永远是 0、亮码返回空字节。三个故障（名单 0 条、亮码无图、活动列表参数不生效）
> 全是这一个原因。`server/browser.js` 现在会强制补上这个头。

**亮码**：

```
GET /sys/activity/ercode?id=<32位活动ID>&activity_mode=0     ← 亮码页
GET /sys/activity/erCodeImg?id=<32位活动ID>&v=<时间戳>        ← 真正的二维码图
```

亮码页里 `<img id="ercodeimg">` 每 **10 秒**换一次 src。本系统不截屏，而是用页面会话直接把 `erCodeImg` 拉成 base64——因为后台标签页的 `setTimeout` 会被浏览器降频到分钟级，截屏会拿到过期码。取图节奏 `captureEveryMs` 设为 6 秒，始终比平台轮换快一步。

`erCodeImg` **不返回 Content-Type**，所以判断是否为图片不能看响应头，要嗅探文件头（PNG/JPEG/GIF/WEBP 的 magic bytes），再自行拼 data URL。

**活动绑定**：不再硬编码。控制台「活动绑定」→ 选阶段 → 从平台拉取近期活动 → 点标题绑定，点「详情」展开该活动的全部原始字段。

绑定结果写入 `data/selection.json`，优先级高于 `config.json`；换活动不用改配置文件，也不用重启。

字段名未知，因此按**逐行唯一性**判定，而不是猜键名：活动名和活动 ID 在列表里必然每行不同，而「校级活动」这类字典值会重复——重复值一律不可能是标题，共享的 32 位十六进制也一律不可能是活动 ID。这一步很关键：

> 早期版本取「第一个 32 位十六进制」当 ID，结果每一行都拿到了同一个字典 ID。表现为：所有行都显示「当前」、绑定后名单返回 0 条、亮码接口取不到图——三个故障其实是同一个根因。

若解析失败，报错里会带出字段名；每次成功读取还会自动留一份结构快照到 `data/diag/last-activities.json` 与 `last-signup.json`（仅字段名 + 两条样例），排障时不用再复现操作。控制台的「导出接口结构」可导出完整快照。

**会话过期**：CAS 会话不长，过期后接口会返回登录页。适配器会抛出 `AUTH_EXPIRED`，控制台与大屏都显示「登录已过期 / 等待登录」，并把轮询降到 60 秒，不会拿失效会话反复撞。重新点「登录第二课堂」登录即可恢复。

---

## 5. 志愿汇：还差一步

```json
"config": {
  "activityId": "",          // ← 必填
  "manualCode": "",
  "codePageUrl": "/activity/sign/activity.do?id={activityId}",
  "codeRegex": "活动编码[：:\\s]*([0-9]{4,10})",
  "rosterFile": "data/roster.csv"
}
```

- `activityId`：浏览器打开该活动的签到记录页，地址栏 `id=` 后面那串。**不要用活动名匹配**——平台是包含匹配，会同时命中往年同名活动（见操作手册 §6）。
- **活动选择器已接上**。菜单「签到管理 → 签到活动管理」加载 `/activity/manage_cp/index.do`，列表接口：

  ```
  POST /activity/manage_cp/listFromCache.do
  page=1&rows=200&year=2026&sort=createtime&order=desc&title=&actcode=&status=&createtimeFrom=&createtimeTo=&acttypeStr=
  ```

  筛选条件按你的要求：**所属组织 = 应急管理大学青年志愿者**（id 从 `/sys/department/listFromCache.do` 按名称解析）+ **发布时间近 30 天**。

  两个必须本地过滤的原因：后端的 `deptid` 参数**不生效**（传了照样返回全校活动，200 条里只有 58 条属于校青协）；`createtimeFrom/To` 传常见日期格式直接返回 0 条。所以程序拉全量后按 `deptid`/`deptname` 和 `createtime` 本地筛选、倒序排列，实测得到 79 个活动，`详情` 里能看到 `actcode`（活动编码）。

  活动 `_id` 即 `activityid`，用于 `historyVolunteerDuration.do` 取该活动的权威签到名单。
- 数据来源 `POST /activity/sign/historyVolunteerDuration.do`，分页取全量，每页 500、页间 350ms。
- 志愿汇只返回「谁签到了」，所以未签到必须靠本地排班表：`data/roster.csv`，两列「姓名,学号」。样例见 `data/roster.sample.csv`。
- 活动编码抓不到时，填 `manualCode` 直接显示，最稳。
- **登录已自动化**（实测冷启动可用）。这套登录比看上去绕，三个坑都踩过：
  1. `doSubmit()` 不直接提交表单：先 RSA 加密，再请求 `/find/needResetPwdIdcard.do` 判断是否必须先改密，只有 `needReset=0` 才 `submit()`；出错就 `alert` + `reload`。
  2. RSA 公钥由 `/rsa/keyPair.do` 异步取，填入 `#exponent` / `#modulus`，页面刚加载时可能为空。
  3. 密码 = `base64(RSA(明文) + ticket)`，ticket 随页面下发（本部署是 518865）。

  **不要自己重算加密**——照操作手册的配方，填字段后点页面自己的登录按钮即可。之前的错误实现硬编码了 ticket 并自行 `submit()`，平台返回「用户名或密码错误」，一度误判为账密问题。

  另一个坑：不能把 `el.click()` 写在 `page.evaluate` 里。`doSubmit` 的同步加密 + ajax 会占满 evaluate 的调用栈，evaluate 永不返回，接口表现为挂死。必须用 CDP 派发的真实点击（`page.type` / `elementHandle.click`），再用 URL 轮询等跳转，不碰渲染线程。

---

## 6. 关于「会不会把平台点爆」

**不点导出**——导出在服务端生成文件，是重操作且有副作用，平台侧通常有审计。改打列表读接口，和页面自己渲染列表用的是同一个。

**不整页刷新**——会重建 DOM、丢掉亮码状态，且「刷完是不是最新」取决于平台缓存。改用增量接口轮询，数据新鲜度 = 轮询间隔，并显示在大屏右下角（「10s 前同步 · 下次 9s」）。

节奏四重约束：

| 机制 | 行为 |
|---|---|
| 硬下限 `minMs` | 10 秒，配置再小也压不住 |
| 单飞 | 上一次没返回就跳过，请求不堆积 |
| 自适应 | 活跃 20s；空闲 2 分钟→30s，5 分钟→50s，10 分钟→60s |
| 指数退避 | 失败 40s→80s→…→180s；未登录直接降到 60s 且不空转 |

没有大屏连接时自动降到最慢。每次请求落盘 `data/logs/requests-YYYY-MM-DD.jsonl`，控制台可看「近 1 分钟 / 1 小时」次数。以 520 人、2 小时估算，约 **400–500 次读接口**。

---

## 7. 只读护栏

`server/guard.js` 在请求发出前硬拦截：命中 `pass.do / unpass.do / revoke.do / auth.do / authBack.do / export / import / save / submit / delete / update / reset` 等特征词直接抛错，功能宁可不可用，也不放行。

审核、补录、导出不在本系统职责内，请继续走原有手工流程。

---

## 8. 会话录制探针

平台改版或换活动时，用它重新采一份事实依据：

```
双击 start-record.bat → 选平台 → 登录并正常操作 → 回窗口按 Enter
```

产出 `data/record/session-<时间>/`：`summary.md`（页面顺序 / 操作时间线 / 接口清单 / 疑似名单接口）、`events.jsonl`、`network.jsonl`（含响应体，单条 200KB）、`screens/`。

隐私：密码框值与 `password/pwd/token/captcha` 参数一律 `***`，Cookie / Set-Cookie / Authorization 不记录。

排查环境不启动浏览器：`set RECORD_DRYRUN=1` 后再运行。

---

## 9. 边界与待确认

已具备：两阶段大屏、未签到实时名单、只读轮询、审计日志、录制探针、真实名单接口、亮码自动轮换。

需要真机确认的两点：

1. **名单字段名**。适配器按「值像不像已验证/未验证」推断字段，实录里推出来应是 `verify_status`。首次同步后看控制台的「字段识别」，若异常，在 config 的 dekt 阶段加 `verifyKey` / `nameKey` / `noKey` 覆盖，不用改代码。
2. **志愿汇的活动 ID 与编码抓取**。不同签到类型（人脸/快速/市民卡）页面可能不同，抓不到就用 `manualCode`。

尚未做：签到成功音效、并发去重、断网续传、exe 打包。

**特殊签到途径**：控制台「操作」里有这个按钮，目标是生成一次性签到验证码。目前只找到平台的核验侧入口，没找到生成侧，因此接口已预留、点击会明确报错（`requestSpecialCode()` 返回 `NOT_IMPLEMENTED`）。确认生成地址后，把 url/params 填进 `server/adapters/dekt.js` 即可。

---

## 10. 目录

```
签到系统/
├─ server/
│  ├─ index.js          HTTP + SSE + 路由
│  ├─ engine.js         轮询引擎（单飞/自适应/退避）+ 亮码重取定时
│  ├─ browser.js        Edge 持久化会话 + 按站点复用标签页 + 页内 fetch
│  ├─ guard.js          只读护栏
│  ├─ audit.js          请求审计（JSONL）
│  ├─ roster.js         应到名单 CSV 解析（UTF-8/GBK 自适应）
│  ├─ selection.js      活动绑定（运行时选择，优先于 config）
│  ├─ auth.js           操作人验证（内存会话，重启即失效）
│  ├─ credentials.js    平台账密（只服务端读，不下发前端）
│  └─ adapters/         mock · zyh（志愿汇）· dekt（第二课堂）
├─ web/                 app.html（选项卡）+ display.js / admin.js / tabs.js / style.css
├─ data/                logs · record · browser-profile · selection.json · roster.sample.csv
├─ tools/               record.mjs（录制）· shot.mjs · selftest.mjs · test-dekt-map.mjs
├─ config.json          真实配置
└─ config.demo.json     演示配置（不访问平台）
```

自检：

```bash
node tools/selftest.mjs        # 只读守卫 / 名单解析 / 轮询节奏（19 项）
node tools/test-dekt-map.mjs   # 第二课堂字段推断（11 项）
node tools/test-record.mjs     # 录制器端到端（10 项）
```

---

## 11. 常见问题

**大屏显示「等待登录」** — 控制台点「登录第二课堂」，登录后点「立即同步」。

**显示「未识别验证状态」** — 接口字段名与预期不同，按第 8 节用 `verifyKey` 覆盖。

**浏览器打不开 dekt（`ERR_BLOCKED_BY_CLIENT`）** — 该域名解析到内网 `10.30.2.98`，Chromium 默认拦截公网访问私有网络。程序已自动加 `--unsafely-treat-insecure-origin-as-secure` 放行（不关证书校验）。换地址时在阶段 config 里填 `loginUrl`。

**应到人数不对** — 名单接口按 `activity_id` 取，先确认 ID 是目标活动；520 条是 防艾观影11.14 的报名数。

**想投到副屏** — 大屏页拖到副屏 → `F` 全屏。浏览器缩放保持 100%。
