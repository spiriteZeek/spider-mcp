# 会话事实与当前进度

> 本文记录截至 2026-07-01 的实现/验收事实,供后续 agent 接手时快速判断哪些结论已经实测过。
> 口径:以当前工作区和本会话后续多轮验收为准,不要按初始 commit `56ff782` 的旧登录态实现理解。

## 当前完成状态

- 第 1 章 BrowserPool 已完成并验收:LRU、idle 回收、手动 close 后重建、shutdown、profile 保留均通过。
- 第 2 章 AssetStore 已完成并验收:base64 保存、`index.json` 持久化、新实例 `resolve(assetId)` 均通过。
- 第 3 章抖音登录态已完成并验收:有头与无头 + stealth 下均能获取二维码、判断登录态、logout 删除 profile。
- 第 4 章之后仍是 TODO:作品详情、搜索、评论、发布、发评论、HTTP/SSE。

## 浏览器池事实

- `BrowserManager` 以 `${platform}:${accountId}` 作为 context key,每个账号一个持久化 profile。
- `closeContext()` 只关闭 context,保留 profile;不能当作 logout。
- `deleteProfile(platform, accountId)` 才是彻底清登录态:先关闭 context,再删除 profile 目录。
- 手动 `context.close()` 后,仅靠 `context.pages()` 不可靠;当前实现使用 `closed` 标志和 `context.on("close")` 检测死亡。
- LRU/idle/maxAge 关闭 context 时必须避开正在持有账号锁的 entry。
- 运行 Playwright/Chrome 的验收命令在受限沙箱里可能因 `kill() failed: EPERM` 失败;需要提升权限运行浏览器验收。

## AssetStore 事实

- 资产文件路径为 `{dataDir}/assets/{assetId}{ext}`。
- 索引持久化在 `{dataDir}/assets/index.json`。
- 只保存索引还不够,`resolve(assetId)` 必须返回本地绝对路径。
- `data/` 是运行时目录,包含 profile/cookie/资产,已加入 `.gitignore`,不要提交。

## 抖音登录事实

详细接口事实见 [probe-facts.md](./probe-facts.md)。

- `login()` 不阻塞等待扫码成功;首次返回二维码,扫码后由调用方轮询 `login_status`。
- 登录二维码来自 `/passport/web/get_qrcode/` 的 `data.qrcode`,需要拼 `data:image/png;base64,`。
- 页面可能自动弹出登录框,所以 `login()` 不能固定假设必须先点击「登录」;应先注册 response listener,再按页面状态推进。
- Playwright text selector 用 `locator("text=登录").first()` 更稳;不要用 `page.$('text="登录"')` 这类写法。
- 扫码状态 `/passport/web/check_qrconnect/` 会出现 `new`、`scanned`、`confirmed`;`confirmed` 只说明本次扫码成功。
- `profile/self` 是当前登录态强判据:返回 `status_code=0` 且有 `user.uid` / `user.sec_uid` 才能判 `loggedIn:true`。
- cookie 不能作为登录态判据。爬虫/风控后 cookie 可能本地存在但服务端已经拒绝。
- DOM 也不能宽泛判登录。实测未登录页面也可能出现「我的」/`/user/self`/「发布视频/图文」/「创作者中心」等入口。
- `logout()` 当前采用删除 profile 的彻底方案。

历史纠偏:

- 不要恢复早期 cookie 判定逻辑。
- 不要恢复早期宽泛 DOM 兜底逻辑。
- 若 `profile/self` 不触发,应继续探测更强的账号确认接口或返回保守未登录,而不是放宽到 cookie/公共入口。

## 无头与 stealth 事实

- 默认 headless 会触发抖音「验证码中间页」。
- 必须覆盖真实 UA,避免 `HeadlessChrome`。
- 必须隐藏 `navigator.webdriver`,补 `navigator.plugins`、`navigator.languages`、`window.chrome`。
- 当前无头验收通过:
  - 新 profile `login()` 返回二维码。
  - 未扫码 `login_status` 返回未登录。
  - 已登录 profile `login_status` 返回 `loggedIn:true` + `zeek`。
  - 已登录 profile `login()` 直接返回已登录,不返回二维码。
  - `logout()` 删除 profile。

## 已知注意事项

- 有些浏览器验收脚本在输出结果后,`shutdown()` 关闭 Chromium 可能卡住;这属于进程关闭问题,不要误判为登录流程失败。
- `data/probe/trace.zip` 和 `session.har` 是事实来源,但属于运行时探针数据,不入库。
- 抖音接口带 `a_bogus` / `msToken` / `verifyFp` 等签名,不要在服务端自行构造请求;让页面 JS 发请求,只拦截响应。
