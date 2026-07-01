# 抖音接口事实表(录制挖掘)

> 来源:录制真实浏览行为(`scripts/probe/record.ts`)+ 挖掘(`scripts/probe/mine.ts` / `extract.ts`)。
> 这是 `src/platforms/douyin.ts` 各 handler 的**字段事实来源**。抖音改版后重录重挖即可更新。

## 核心原则:拦截响应,不构造请求

抖音所有接口都带 `a_bogus` / `msToken` / `verifyFp` / `sign` 等签名,自己构造几乎不可能。
我们的策略是**在浏览器里让页面 JS 自己发请求,我们只 `page.on("response")` 拦截响应取 JSON**。
→ handler 不需要任何签名逻辑,只需匹配响应 URL 的 pathname。

## 无头模式反检测(必须)

抖音会检测无头浏览器并拦到「验证码中间页」(标题即此)。实测泄露点:

| 指纹 | 默认 headless | 修复 |
|------|------|------|
| User-Agent 含 `HeadlessChrome` | ✅ 泄露 | 覆盖为真实 Chrome UA(`config.browser.userAgent`) |
| `window.chrome` 缺失 | ✅ 泄露 | 注入 `window.chrome = { runtime: {} }` |
| `navigator.webdriver` | 已被 `--disable-blink-features` 处理 | 再注入 `get: () => undefined` 兑底 |

修复已集成进 `BrowserManager`:启动 context 时传真实 UA + `addInitScript(STEALTH_INIT_SCRIPT)`。
验证:无头下 `getLoginState` 返回已登录昵称、`login` 能拿到二维码,不再进验证码页。
→ 所有 handler 在有头/无头下行为一致,`http.ts` 线上无头部署可用。

封装一个网络拦截 helper(注册监听 → 等待匹配响应 → finally 移除监听,避免泄漏):

```ts
async function awaitResponse<T>(
  page: Page,
  urlMatch: (u: URL) => boolean,
  parse: (json: any) => T,
  timeout = config.navTimeout,
): Promise<T>
```

---

## 3. 登录 / 登录态

### 3.1 获取二维码 — `GET https://login.douyin.com/passport/web/get_qrcode/`

页面打开登录弹窗时**自己会调**这个接口。拦截它的响应:

```jsonc
{
  "data": {
    "qrcode": "iVBORw0KGgo...",      // ← 原始 base64 PNG(无 data: 前缀)
    "token": "4344957c..._lq",        // ← 二维码 token,后续轮询用
    "qrcode_index_url": "https://...", // App 扫码落地页(不用)
    "expire_time": 1782906415,
    "error_code": 0
  },
  "message": "success"
}
```

→ `login()` 返回 `qrcode: "data:image/png;base64," + data.qrcode`,并把 `token` 留存待轮询。

### 3.2 轮询扫码状态 — `POST https://login.douyin.com/passport/web/check_qrconnect/`

页面**自己会循环轮询**(body 含 `token`)。拦截其响应读状态:

```jsonc
{ "data": { "status": "new", "error_code": 0, ... }, "message": "success" }
```

`data.status` 取值(标准 passport 协议):
| status | 含义 |
|--------|------|
| `"new"` | 二维码待扫 |
| `"scanned"` | 已扫码,待手机确认 |
| `"confirmed"` | 确认登录成功(cookie 已下发) |
| 其他 + `error_code != 0` | 失败/过期 |

→ `login()` 不阻塞等待;`getLoginState()` 拦截 `check_qrconnect` 的 `status==="confirmed"` 判定登录成功。

### 3.3 登录态判据 — `GET https://www.douyin.com/aweme/v1/web/user/profile/self/`

已登录时页面会调此接口(200 + body);未登录时不会触发/返回错误。
拦截响应取用户信息(注意:首个响应可能 body 为空,取**非空**的那条):

```jsonc
{
  "status_code": 0,
  "user": {
    "nickname": "zeek", "uid": "1180254569770521",
    "sec_uid": "MS4wLj...", "short_id": "24356650882",
    "avatar_thumb": { "url_list": ["https://..."] },
    "follower_count": 0, "following_count": 1, "aweme_count": 0
  }
}
```

→ `getLoginState()`:导航首页 → 拦截 `profile/self` → 命中且有 `user` → `loggedIn: true` + 昵称。
**兜底判据**:cookie 里是否有 `sessionid` / `sid_tt`(拦截不到接口时用)。

### 3.4 logout

`browser.deleteProfile("douyin", accountId)` 删 profile 目录清 cookie(已有实现)。

---

## 4. 作品详情 getNote — `POST https://www.douyin.com/aweme/v1/web/multi/aweme/detail/`

请求 body(表单):`aweme_ids=[{id}]`(注意是**多 id 批量接口**,我们只传一个)。
导航到 `https://www.douyin.com/video/{aweme_id}` 后页面自动调用,拦截响应:

```jsonc
{
  "status_code": 0,
  "aweme_details": {                       // ← 按 aweme_id 做 key 的 map
    "7656428049512545393": {
      "aweme_id": "...", "desc": "文案...", "create_time": 1782658001,
      "aweme_type": 0, "duration": 2188040,   // ms
      "statistics": {
        "digg_count": 238753, "comment_count": 9841,
        "collect_count": 15126, "share_count": 62995,
        "play_count": 0                       // play_count 常为 0(抖音隐藏播放量)
      },
      "author": {
        "nickname": "骏良", "uid": "2146713585322983",
        "sec_uid": "MS4wLj...", "signature": "...",
        "avatar_thumb": { "url_list": ["https://..."] }
      },
      "video": {                             // 纯视频才有;图文走 images
        "play_addr": { "url_list": ["https://v11-weba.douyinvod.com/..."], "width":1080,"height":1920 },
        "cover": { "url_list": ["https://..."] },
        "duration": 2188040
      },
      "images": null,                        // 图文作品: [{ url_list:[...] }] 数组
      "cha_list": [{ "cha_name": "巴西菲勒" }], // hashtag
      "music": { "title": "...", "author": "..." },
      "text_extra": [{ "hashtag_name": "狗狗洗澡", "type":1 }] // 文案里的标签定位
    }
  }
}
```

→ `getNote`:取 `aweme_details[aweme_id]`,映射到 `Note`。视频/图文分支:`images` 非空走图文,否则取 `video.play_addr`。
> 短链 `https://v.douyin.com/xxxxx/` 需先 `page.goto` 跟随 302 拿到真实 `/video/{id}` URL。

---

## 6. 评论列表 getComments — `GET https://www.douyin.com/aweme/v1/web/comment/list/`

query 关键参数:`aweme_id`、`cursor`、`count`。导航到作品页后页面自动调用,滚动评论区触发翻页。
拦截响应:

```jsonc
{
  "status_code": 0, "total": 4026, "cursor": 10, "has_more": 1,
  "comments": [
    {
      "cid": "76481304...", "text": "评论内容", "digg_count": 4154,
      "create_time": 1780719132, "ip_label": "广东", "level": 1,
      "user": { "nickname": "...", "uid": "...", "sec_uid": "..." },
      "reply_id": "0",                          // "0"=一级评论
      "reply_comment_total": 25,                // 子回复总数
      "reply_comment": [ {...}, {...} ]         // 预览的前几条子回复(结构同评论)
    }, ...
  ]
}
```

→ `getComments`:滚动触发 `comment/list`,累积去重直到 `limit` 或 `has_more==0`。
每条映射 `Comment`:`cid`/`text`/`user`/`digg_count`/`create_time`/`ip_label`;
子回复用 `reply_comment`(预览)+ 单独的 `comment/list/reply/` 接口(若需完整二级,待挖)。

---

## 8. 发评论 comment — `POST https://www.douyin.com/aweme/v1/web/comment/publish`

**注意:这条是最稳的做法 —— 直接用页面评论框输入发送,拦截此接口的 200 响应确认成功**,而不是自己 POST。
原因:body 里 `comment_send_celltime`/`comment_video_celltime` 等是反爬指纹,自己拼易触发风控。

请求 body(表单,页面发送时自带):
```
aweme_id=7647984220534886883&text=在哪？&text_extra=[]&comment_send_celltime=...&...
```
- 回复他人时额外带 `reply_id={目标评论cid}`

成功响应:
```jsonc
{ "status_code": 0, "comment": { "cid":"...", "text":"在哪？", "status":7, "user":{...} } }
```

→ `comment`:聚焦评论框 → `page.fill` 文本 → 点发送 → 拦截 `comment/publish` 的 `status_code===0` 判成功。
→ `replyTo` 指定时:先点目标评论的「回复」按钮展开回复框,再填再发(拦截时校验 `reply_id` 匹配)。

---

## 5. 搜索 search(待录)

本次录制未覆盖搜索行为,`general/search/single/` 等接口未挖到。
→ 实现前再录一次:在搜索框输入关键词、切 tab、滚动。然后用 `mine.ts search` 挖。

---

## 7. 发布 publish(待录)

`creator.douyin.com` 上传流程未录。需要单独录制:打开创作者页 → 上传文件 → 填文案 → 点发布。
挖 `aweme/v1/creator/...` 相关接口 + 上传 input 选择器。

---

## 事实文件索引(都在 `data/probe/`,gitignore)

| 文件 | 内容 |
|------|------|
| `session.har` | 全量请求/响应(录制产物) |
| `trace.zip` | DOM 快照+截图回放(`bunx playwright show-trace`) |
| `endpoints.json` | 所有 JSON 接口聚合(按频次排序) |
| `facts-qrcode-get.json` | 登录二维码接口完整结构 |
| `facts-qrcode-check.json` | 扫码状态轮询接口完整结构 |
| `facts-profile-self.json` | 登录态用户信息接口完整结构 |
| `facts-aweme-detail.json` | 作品详情接口完整结构 |
| `facts-comment-list.json` | 评论列表接口完整结构 |
| `facts-comment-publish.json` | 发评论接口完整结构 |
