# spider-mcp 实现方案

> 本文是后续开发的执行手册。每个章节可独立交付,按依赖顺序排列。
> 执行 agent 请逐章实现,每章完成后 `bun run typecheck` 并在 Claude Code 里手动验证。

---

## 0. 当前基线

已完成(无需重做):

- MCP server(stdio),9 个 tool 已注册并通过协议验证
- 类型契约:`src/types.ts`、`src/platforms/base.ts`、`src/tools/schemas.ts`
- 平台路由:`src/registry.ts`、`src/server.ts`
- `BrowserManager`(`src/browser/manager.ts`):多租户持久化 context + 双重锁
- 集中配置:`src/config.ts`

未完成(本手册覆盖):

| 序号 | 内容 | 文件 | 依赖 |
|------|------|------|------|
| 1 | 浏览器池自治化(BrowserPool) | `src/browser/manager.ts` | 无 |
| 2 | AssetStore 落地 | `src/assets/store.ts` | 无 |
| 3 | 抖音登录 + 登录态 | `src/platforms/douyin.ts` | 1 |
| 4 | 抖音抓取作品详情 | `src/platforms/douyin.ts` | 1、3 |
| 5 | 抖音搜索 | `src/platforms/douyin.ts` | 1、3 |
| 6 | 抖音抓评论 | `src/platforms/douyin.ts` | 1、3 |
| 7 | 抖音发布 | `src/platforms/douyin.ts` | 1、2、3 |
| 8 | 抖音发评论 | `src/platforms/douyin.ts` | 1、3 |
| 9 | HTTP/SSE 传输入口 | `src/http.ts` | 无 |

实现顺序建议:**1 → 2 → 3 → 4/5/6(并行) → 7 → 8 → 9**。

> 第 1 章(浏览器池)是所有 handler 的地基,必须最先做。

---

## 通用约定

- 所有选择器写在文件顶部常量区(`const SELECTOR = {...}`),抖音前端经常改版,集中维护。
- 抓取用「页面等待 + DOM 解析」;必要时拦截网络请求(`page.on("response")`)直接取 JSON,比解析 DOM 稳得多,**优先用拦截**。
- 抖音有反爬滑动验证码;本阶段先不做自动过验证,遇到验证码就抛清晰错误,让上层人工处理。
- 超时统一用 `config.navTimeout`;登录轮询用 `config.loginTimeout` / `config.loginPollInterval`。
- 每个 handler 方法内部优先用 `this.browser.run("douyin", accountId, async (page) => {...})`;登录等需复用 page 的场景,用 `this.browser.withContext("douyin", accountId, async (ctx) => {...})` 在同一账号锁内手动管 page。不要直接裸用 `getContext()` 绕过账号锁。

---

## 1. 浏览器池自治化(BrowserPool)

**文件**:`src/browser/manager.ts`(重构现有 BrowserManager)

**目标**:从「绑调用方的懒缓存」升级为「服务内部自治的浏览器池」,池自己管 LRU 上限、空闲回收、心跳探活、老化重建。handler 不关心浏览器什么时候活什么时候死。

**已有基础**:多租户 context 池、globalLock + per-account Mutex、持久化 profile。本章在这些之上加自治策略。

### 1.1 context 元数据

Map 的 value 从 `{context, lock}` 扩展为:

```ts
interface PoolEntry {
  context: BrowserContext;
  lock: Mutex;
  createdAt: number;   // 老化重建依据
  lastUsedAt: number;  // LRU + 空闲回收依据
  opCount: number;     // 操作计数(可观测)
}
```

每次 `getEntry` 命中时更新 `lastUsedAt`、`opCount++`。

`Mutex` 需要扩展出可观测状态:

```ts
class Mutex {
  get locked(): boolean;
  run<T>(fn: () => Promise<T>): Promise<T>;
}
```

LRU、idle、maxAge 都依赖 `locked` 判断是否能安全关闭 context。

### 1.2 LRU 上限淘汰

`getEntry` 创建新 context 前,若 `contexts.size >= maxContexts`,挑 `lastUsedAt` 最小的 entry 关闭并从 Map 移除(保留 profile 目录,下次重建复用 cookie)。

> 淘汰前若该 context 正被占用(锁被持有),跳过它挑下一个,避免踢掉正在干活的。
> 注意:这段逻辑运行在 `globalLock` 内,不要调用会再次获取 `globalLock` 的公开 `closeContext()`。实现一个内部 helper,如 `closeEntryNoLock(key, entry, reason)`。

### 1.3 空闲回收(idleTimeout)

池构造时启动一个定时器(`healthCheckInterval` 节拍),扫所有 entry:

- `now - lastUsedAt > idleTimeout` 且锁未被持有 → `closeContext`(保留 profile)
- `idleTimeout=0` 时整段跳过

### 1.4 心跳探活(healthCheckInterval)

同一定时器内,对每个 entry 跑 `context.pages()`:

- 抛错 → 视为已死,从 Map 删除(profile 保留,下次重建)
- `healthCheckInterval=0` 时整段跳过

### 1.5 老化重建(maxAge)

`getEntry` 命中时,若 `now - createdAt > maxAge` 且锁空闲:先关旧 context,再重建新的。规避长时间运行后的内存泄漏/状态污染。

### 1.6 定时器与关闭

- 定时器在池构造时启动,`shutdown()` 时 `clearInterval` 停掉
- `shutdown()` = 停定时器 + closeAll + 清空 Map
- **入口层职责**:`stdio.ts`/`http.ts` 仅在进程退出时调一次 `pool.shutdown()`,不操心内部
- `createServer()` 需要把 shutdown 暴露给入口层。建议改为返回 `{ server, shutdown }`,其中 `shutdown` 至少调用 `browser.shutdown()`。

### 1.7 账号锁内复用 context

新增:

```ts
async withContext<T>(
  platform: Platform,
  accountId: AccountId,
  fn: (context: BrowserContext) => Promise<T>,
): Promise<T>
```

语义:获取 entry 后进入该账号 `lock.run`,再把 `context` 交给回调。登录二维码、扫码后状态轮询、需要复用已有 page 的流程用这个方法,避免裸 `getContext()` 绕过 per-account lock。

### 1.8 可观测

- `stats()`:返回 `{[key]: {createdAt, lastUsedAt, opCount, alive}}` 便于调试
- 统一 log:创建/淘汰(LRU)/回收(idle)/重建(maxAge)/死亡检测 事件

**验收**:
- 开 `maxContexts+2` 个 accountId 调用,池稳定在上限(最旧的被 LRU 淘汰)
- 某 context 空闲超过 `idleTimeout` 后被回收(Map 移除、profile 目录还在)
- 手动 `context.close()` 一个,心跳检测到后移除,下次访问自动重建
- `shutdown()` 关闭所有 context 并停定时器,无孤儿浏览器进程

---

## 2. AssetStore 落地

**文件**:`src/assets/store.ts`

**目标**:`upload_asset` tool 可用,`publish` 能用 assetId 取回本地文件路径。

**实现**:

- 存储目录:`{config.dataDir}/assets`
- `assetId` 用 `crypto.randomUUID()`,文件路径为 `{config.dataDir}/assets/{assetId}{ext}`
- 维护索引 `{assetId → {filename, path, size}}`。建议直接持久化到 `{config.dataDir}/assets/index.json`,否则进程重启后已有文件无法通过 `assetId` resolve。
- `save(data, filename)`:
  1. `Buffer.from(data, "base64")`
  2. 从 filename 取扩展名
  3. 写入 `{assets}/{assetId}{ext}`
  4. 更新索引并落盘
  5. 返回 `{assetId, filename, size}`
- `resolve(assetId)` → 返回本地绝对路径

**验收**:
- `bun run typecheck` 通过
- 在 Claude Code 调 `upload_asset`(传一段 base64)返回 assetId;调 `publish` 时(即便 publish 没实现)MediaRef 解析层能 resolve 出路径

---

## 3. 抖音登录 + 登录态

**文件**:`src/platforms/douyin.ts`(`login` / `getLoginState` / `logout`)

**目标**:扫码登录,返回二维码 base64;`login_status` 能判在线。

### 3.1 login(accountId)

流程:

1. `await this.browser.withContext("douyin", accountId, async (ctx) => {...})`
2. 复用 ctx 已有 page(没有就 newPage):`const page = ctx.pages()[0] ?? await ctx.newPage()`
3. `page.goto(config.sites.douyin.home)`,等待首页加载
4. **检测是否已登录**:若右上角已是头像(有登录态),直接返回 `{loggedIn: true, message: "已登录"}`
5. 否则触发登录弹窗:点击「登录」按钮 → 出现二维码
6. 等待二维码 `<img>`/`<canvas>` 出现,截图或取 src:
   - 二维码若为 `<img src="data:image/...;base64,...">` → 直接取 src 当 `qrcode`
   - 若为 canvas / 跨域图片 → `const buf = await element.screenshot({type:"png"})` → `buf.toString("base64")` → 拼 `data:image/png;base64,...`
7. 返回 `{loggedIn: false, qrcode: "data:image/png;base64,...", message: "请用抖音 App 扫码"}`

> **重要决策**:login **不**在单次调用里阻塞轮询等登录成功。首次只返回二维码,agent 展示给用户扫码后自行调 `login_status` 轮询。这样工具调用不会长时间挂起,更符合 MCP 工具的交互范式。

### 3.2 getLoginState(accountId)

1. `this.browser.run("douyin", accountId, async (page) => {...})`
2. `page.goto(home)`,等待加载
3. 判断登录态的可靠信号:
   - 强判据:`https://www.douyin.com/aweme/v1/web/user/profile/self/` 返回 `status_code=0` 且有 `user.uid` / `user.sec_uid`
   - DOM 只能作为弱兜底,且必须是明确账号信息节点;导航里的「我的」/`/user/self`/「发布视频」等公共入口不能判已登录
   - **不要用 cookie 判登录**:`sessionid` / `sid_tt` 等可能本地仍存在,但服务端已风控或失效
4. 取账号昵称:登录态下从 DOM 或接口取 uid/昵称
5. 返回 `LoginState`

### 3.3 logout(accountId)

- 方案 A(彻底):新增 `browser.deleteProfile("douyin", accountId)` 或 `browser.clearSession(...)`:先关闭 context,再删除该账号 profile 目录,确保 cookie 全清
- 方案 B(温和):页面里点退出登录菜单
- **建议先用 A**,简单可靠;需要保留浏览器实例只清登录态时再考虑 B

> 注意:`closeContext()` 只关闭持久化 context,不删除 profile 目录,因此不会清 cookie,不能当作 logout。

**验收**:
- 调 `login` 返回二维码图片(agent 能展示)
- 手机扫码后,隔几秒调 `login_status` 返回 `loggedIn: true` + 昵称
- 重启 MCP server 再调 `login_status` 仍为已登录(验证持久化生效)

---

## 4. 抖音抓取作品详情

**文件**:`src/platforms/douyin.ts`(`getNote`)

**目标**:给定作品 URL,返回 `Note`(正文/作者/统计/媒体)。

**优先方案:拦截网络请求取 JSON**

抖音作品页 URL 形如:
- `https://www.douyin.com/video/{aweme_id}`
- `https://www.douyin.com/discover?modal_id={aweme_id}`
- 分享短链 `https://v.douyin.com/xxxxx/`(需先跟随跳转拿到真实 URL)

流程:

1. 解析出 `aweme_id`
2. `page.on("response")` 监听,匹配详情接口(实现时在浏览器 devtools network 里抓真实接口,常见为 `aweme/v1/web/aweme/detail/`)
3. `page.goto(videoUrl)`,等待拦截到详情 JSON
4. 从 JSON 解析:`desc`(文案)、`author`(昵称/uid/头像)、`statistics`(点赞/评论/分享)、`video.play_addr`(视频地址)/`images`(图文)
5. 组装 `Note` 返回

**降级方案:DOM 解析**(JSON 接口拿不到时):
- 文案:`[data-e2e="video-desc"]`
- 作者:`[data-e2e="video-author-nickname"]`
- 点赞:`[data-e2e="video-like-count"]` 等

**视频下载**:本 tool 只返回视频 URL,不下载文件(下载是另一个能力,需要时再加 `download_media` tool)。

> 网络拦截建议封装 helper:注册 response listener → 等待匹配响应 → finally 移除 listener,避免多次 tool 调用堆积监听器。

**验收**:用几个公开作品 URL 测试,字段完整;断网/反爬时抛清晰错误。

---

## 5. 抖音搜索

**文件**:`src/platforms/douyin.ts`(`search`)

流程:

1. `page.goto(`${config.sites.douyin.search}/${encodeURIComponent(keyword)}`)`;实际 URL 以实测页面为准,如果抖音改版为 query 参数形式,实现时同步调整
2. 等待结果列表加载(`[data-e2e="scroll-list"]` 或搜索卡片选择器)
3. **优先拦截**搜索接口 JSON(如 `aweme/v1/web/general/search/single/`),解析 `data` 数组
4. 滚动加载直到达到 `limit` 或无更多
5. 每条映射为 `SearchResult`(id/url/title/author/stats)

**注意**:
- 抖音搜索结果分综合/视频/用户等 tab,默认抓「综合」或「视频」tab,参数化 `sort_type` 留扩展
- 需登录态(匿名搜索限制大)

**验收**:常见关键词搜索返回条目,limit 生效。

---

## 6. 抖音抓评论

**文件**:`src/platforms/douyin.ts`(`getComments`)

**优先方案:拦截接口**

评论接口常见:`aweme/v1/web/comment/list/`,参数 `aweme_id`、`cursor`。

流程:

1. 解析 `aweme_id`
2. `page.goto(videoUrl)`(复用作品页)
3. 监听 comment/list 响应,滚动评论区触发分页
4. 收集到 `limit` 条为止
5. 每条映射为 `Comment`(id/author/text/likes/publishedAt/replyTo)

**验收**:返回评论列表,limit 生效,有二级回复时结构正确。

---

## 7. 抖音发布

**文件**:`src/platforms/douyin.ts`(`publish`)

这是最复杂的一步,依赖第 2 章的 MediaRef 解析。

### 7.1 MediaRef → 本地文件 解析器

新增私有方法 `resolveMedia(media: MediaRef[]): Promise<string[]>`:

- `url`:用 `fetch` 下载到 `{dataDir}/tmp/{uuid}{ext}`,返回路径;需要处理下载超时、HTTP 非 2xx、扩展名兜底
- `asset`:调 `AssetStore.resolve(assetId)`
- `base64`:写 `{dataDir}/tmp/{uuid}{ext}`
- `path`:本地开发直接用(校验存在)
- 返回所有解析后的本地绝对路径数组

`DouyinHandler` 需要能访问同一个 `AssetStore` 实例。建议把 `createHandlers(browser, assets)` 和 `new DouyinHandler(browser, assets)` 改成显式注入,不要在 handler 内部再创建新 store。

### 7.2 publish(req)

流程:

1. 校验登录态(未登录抛错)
2. `media = await this.resolveMedia(req.media)`
3. `page.goto(config.sites.douyin.creator)`(创作者上传页)
4. 用 `page.setInputFiles()` 上传第一个文件(`input[type=file]`,可能 hidden,用 `page.setInputFiles` 而非点击)
5. 等待上传 + 处理完成(进度条消失、封面出现)
6. 填写文案(`req.title` + `req.desc` + `req.tags` 拼 hashtag)到文案输入框
7. (视频)若有,设置话题、合集等(本阶段可选)
8. 点发布按钮,等待跳转到管理页 / 成功提示
9. 返回 `PublishResult`(尽量抓发布后的作品 URL)

**注意**:
- 上传 input 可能是 `input[type=file]`,抖音上传组件常隐藏真实 input,用 `page.setInputFiles(selector, paths)` 最稳
- 视频处理耗时,`navTimeout` 要放宽(或单独配置 `uploadTimeout`)
- 抖音对自动化上传风控较严,首版可能触发验证,记录现象待优化

**验收**:能成功上传一张图片 + 文案,抖音 App 里能看到该作品。

---

## 8. 抖音发评论

**文件**:`src/platforms/douyin.ts`(`comment`)

流程:

1. 校验登录态
2. `page.goto(videoUrl)`,等评论输入框出现
3. 点击评论输入框 → 输入 `text`
4. 点发送按钮,等待评论出现在列表(或拦截 comment/post 接口 200)
5. `replyTo` 指定时:先定位该评论 → 点回复 → 输入 → 发送

**验收**:发一条评论,作品评论区能看到。

---

## 9. HTTP/SSE 传输入口

**文件**:`src/http.ts`

**目标**:线上部署用,多租户远程连接。本地开发仍用 stdio。

方案二选一(实现时确认 SDK 版本支持情况,优先 A):

- **A. StreamableHTTP**(MCP 当前推荐):
  - 用 `StreamableHTTPServerTransport`
  - 挂到 `Bun.serve` 的某条路由,如 `/mcp`
  - 注意 sessionId 管理(每连接一个 session)
- **B. SSE**(旧版兼容,部分老客户端需要):
  - 用 `SSEServerTransport` + 单独的 message endpoint

实现要点:

- `createServer()` 已和 stdio 共用,直接调
- Bun.serve 监听端口(端口进 config,如 `SPIDER_PORT`)
- 单进程内 `BrowserManager` 是共享单例,多连接天然共享 context 池(靠 accountId 隔离)
- 加个 `/health` 路由方便探活
- 明确生命周期:每个 HTTP session 使用独立 transport/MCP server 连接对象,但共享同一组业务单例(`BrowserManager`、`AssetStore`)。不要为每个 session 创建独立浏览器池。
- `createServer()` 若改为 `{ server, shutdown }`,HTTP 入口要在进程退出时调用共享 `shutdown`。

**验收**:`SPIDER_PORT=3000 bun run src/http.ts` 起服务,远程 MCP 客户端能连上并调通 tool。

---

## 全局验收清单

完成后逐项过:

- [ ] `bun run typecheck` 零错误
- [ ] 多账号隔离:两个 accountId 互不串登录态
- [ ] 持久化:重启 server 后登录态仍在
- [ ] 并发:同一 accountId 并发调用不冲突(锁生效)
- [ ] 错误处理:所有 tool 异常都返回 `{error: ...}` 而非进程崩溃
- [ ] README 更新:每个 tool 的实际行为/参数示例补全
- [ ] 环境变量文档:`config.ts` 里所有 `SPIDER_*` 写进 README

---

## 反爬风险与对策(供实现时参考)

| 风险 | 对策 |
|------|------|
| 登录二维码识别为自动化 | `--disable-blink-features` 已加;必要时注入 stealth 脚本 |
| 接口签名(a_bogus/X-Bogus) | 本方案走浏览器,**不自己签名**,由页面自身 JS 产生请求,只拦截响应 |
| 滑动验证码 | 首版抛错,不自动过;后续可接打码或人工 |
| 频控/IP 限制 | 抓取加节流(每请求间隔);线上可配代理池(预留 `SPIDER_PROXY` 配置位) |
| 选择器变更 | 所有选择器集中常量化,便于一处改 |

> 代理池预留:可在 `config.ts` 加 `proxy` 字段,`BrowserManager` 启动 context 时传 `proxy: {server, username, password}`。本阶段不做,留扩展位。
