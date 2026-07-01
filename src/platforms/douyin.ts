/**
 * 抖音平台实现
 *
 * 第三章已落地:login / getLoginState / logout(扫码登录 + 登录态持久化)。
 * 第四~八章为 TODO 桩,待后续填充。
 *
 * 核心策略:所有接口走「页面 JS 自己发请求 + 拦截响应取 JSON」,
 * 不在服务端构造签名请求(a_bogus / msToken 由页面生成)。
 * 接口路径与响应字段的事实来源:docs/probe-facts.md(录制挖掘)。
 */
import type { PlatformHandler } from "./base.js";
import type {
  AccountId,
  Comment,
  LoginResult,
  LoginState,
  Note,
  Platform,
  PublishRequest,
  PublishResult,
  SearchResult,
} from "../types.js";
import type { BrowserManager } from "../browser/manager.js";
import type { AssetStore } from "../assets/store.js";
import type { Page } from "playwright";
import { awaitJsonResponse, matchPath } from "../browser/net.js";
import { config } from "../config.js";

const PLATFORM: Platform = "douyin";

// ─── 接口路径事实(录制挖掘,见 docs/probe-facts.md) ─────────────────
const API = {
  /** 登录二维码:GET,页面开弹窗时自动调,返回 data.qrcode(base64)+ data.token */
  qrcode: "/passport/web/get_qrcode/",
  /** 扫码状态轮询:POST,页面自动循环调,返回 data.status(new/scanned/confirmed) */
  qrCheck: "/passport/web/check_qrconnect/",
  /** 登录态用户信息:GET,已登录时页面自动调,返回 user.{nickname,uid,...} */
  profileSelf: "/aweme/v1/web/user/profile/self/",
  /** 作品详情(批量):POST,返回 aweme_details[id] map */
  awemeDetail: "/aweme/v1/web/multi/aweme/detail/",
  /** 评论列表:GET,返回 comments[]/total/cursor/has_more */
  commentList: "/aweme/v1/web/comment/list/",
  /** 发评论:POST,用页面评论框输入发送后拦截确认 */
  commentPublish: "/aweme/v1/web/comment/publish",
} as const;

// ─── DOM 选择器(抖音改版频繁,集中维护;按数组顺序匹配) ───────────
const SELECTOR = {
  /** 触发登录弹窗的候选入口 */
  loginEntry: [
    "text=登录",
    '[data-e2e*="login" i]',
    '[class*="login" i]',
  ],
  /** 登录弹窗已打开的判定特征(命中任一即视为弹窗在) */
  loginDialog: [
    "text=扫码登录",
    "text=密码登录",
    "text=验证码登录",
    '[class*="passport" i]',
    '[class*="login" i][class*="modal" i]',
    '[class*="modal" i]',
  ],
  /** 登录弹窗内切到「扫码登录」tab */
  qrTab: ["text=扫码登录"],
  /** 二维码元素(DOM 兑底用) */
  qrImage: [
    'img[src^="data:image"]',
    'img[src*="qrcode"]',
    "canvas",
  ],
  /** 验证码页特征 */
  captchaText: [
    "text=请完成下列验证后继续",
    "text=验证码中间页",
    "text=拖动滑块",
  ],
} as const;

/** 已登录探测窗口:首页加载后 profile/self 通常几秒内出现;超时即视为未登录 */
const STATE_PROBE_MS = 12_000;
/** login 内「已登录」短路窗口(短于 STATE_PROBE_MS,加快响应) */
const LOGGED_IN_SHORT_MS = 5_000;
/** 二维码出现后的等待上限 */
const QRCODE_WAIT_MS = 60_000;

// ─── 响应体类型(仅字段,见 probe-facts.md) ──────────────────────────
interface QrCodeResponse {
  data?: { qrcode?: string; token?: string; error_code?: number };
}
interface ProfileSelfResponse {
  user?: { nickname?: string; uid?: string; sec_uid?: string };
}

export class DouyinHandler implements PlatformHandler {
  readonly platform = PLATFORM;

  constructor(
    private browser: BrowserManager,
    private assets: AssetStore,
  ) {}

  // ─── 第三章:登录 / 登录态 / 登出 ──────────────────────────────────

  async login(accountId: AccountId): Promise<LoginResult> {
    return this.browser.withContext(PLATFORM, accountId, async (ctx) => {
      const page = ctx.pages()[0] ?? (await ctx.newPage());

      // 两个拦截在导航前就注册好,避免错过首页自动弹窗触发的请求
      const profileProbe = awaitJsonResponse<ProfileSelfResponse>(
        page,
        matchPath(API.profileSelf),
        {
          timeout: STATE_PROBE_MS,
          validate: (b) => Boolean((b as ProfileSelfResponse)?.user),
        },
      )
        .then((b) => b?.user?.nickname ?? null)
        .catch(() => null);

      const qrProbe = awaitJsonResponse<QrCodeResponse>(
        page,
        matchPath(API.qrcode),
        {
          timeout: QRCODE_WAIT_MS,
          validate: (b) => Boolean((b as QrCodeResponse)?.data?.qrcode),
        },
      ).catch(() => null);

      await page.goto(config.sites.douyin.home, {
        waitUntil: "domcontentloaded",
        timeout: config.navTimeout,
      });
      await page.waitForTimeout(1500);
      await this.assertNoCaptcha(page);

      // —— 状态 1:已登录(profile/self 命中) ——
      const nick = await Promise.race([
        profileProbe,
        new Promise<null>((r) => setTimeout(() => r(null), LOGGED_IN_SHORT_MS)),
      ]);
      if (nick !== null) {
        return this.loginResult(
          accountId,
          true,
          undefined,
          `已登录${nick ? `: ${nick}` : ""}`,
        );
      }

      // —— 状态 2/3:弹窗已开(首页自动弹出) 或 需点登录入口 ——
      const dialogAlreadyOpen = await this.hasAny(page, SELECTOR.loginDialog);
      if (dialogAlreadyOpen) {
        // 首页自动弹出登录框:直接切扫码 tab,拿二维码
        await this.clickFirst(page, SELECTOR.qrTab);
      } else {
        // 未弹窗:点登录入口
        const clicked = await this.clickFirst(page, SELECTOR.loginEntry);
        if (!clicked) {
          await this.assertNoCaptcha(page);
          throw new Error("未找到抖音登录入口,也未检测到登录弹窗");
        }
        await page.waitForTimeout(1000);
        await this.clickFirst(page, SELECTOR.qrTab);
      }
      await this.assertNoCaptcha(page);

      // —— 取二维码:接口优先,DOM 截图兑底 ——
      const qr = await qrProbe;
      if (qr?.data?.qrcode) {
        return this.loginResult(
          accountId,
          false,
          `data:image/png;base64,${qr.data.qrcode}`,
          "请用抖音 App 扫码,然后调用 login_status 轮询登录结果",
        );
      }

      const domQr = await this.extractQrFromDom(page);
      if (domQr) {
        return this.loginResult(
          accountId,
          false,
          domQr,
          "请用抖音 App 扫码,然后调用 login_status 轮询登录结果",
        );
      }

      throw new Error(
        "未能获取登录二维码:未捕获二维码接口响应,页面中也未找到二维码元素",
      );
    });
  }

  async getLoginState(accountId: AccountId): Promise<LoginState> {
    return this.browser.run(PLATFORM, accountId, async (page) => {
      const { loggedIn, nickname } = await this.probeLoggedIn(page);
      return {
        platform: PLATFORM,
        accountId,
        loggedIn,
        account: nickname,
        checkedAt: Date.now(),
      };
    });
  }

  async logout(accountId: AccountId): Promise<void> {
    // 删除该账号 profile 目录,彻底清 cookie/登录态(关 context 在 deleteProfile 内完成)
    await this.browser.deleteProfile(PLATFORM, accountId);
  }

  // ─── 第四章起:TODO 桩(保留接口签名,后续填充) ────────────────────

  async search(
    _accountId: AccountId,
    _keyword: string,
    _limit = 20,
  ): Promise<SearchResult[]> {
    throw new Error("DouyinHandler.search 未实现(见 docs/implementation-plan.md 第5章)");
  }

  async getNote(_accountId: AccountId, _url: string): Promise<Note> {
    throw new Error("DouyinHandler.getNote 未实现(见 docs/implementation-plan.md 第4章)");
  }

  async getComments(
    _accountId: AccountId,
    _url: string,
    _limit = 50,
  ): Promise<Comment[]> {
    throw new Error("DouyinHandler.getComments 未实现(见 docs/implementation-plan.md 第6章)");
  }

  async publish(_req: PublishRequest): Promise<PublishResult> {
    throw new Error("DouyinHandler.publish 未实现(见 docs/implementation-plan.md 第7章)");
  }

  async comment(
    _accountId: AccountId,
    _url: string,
    _text: string,
    _replyTo?: string,
  ): Promise<void> {
    throw new Error("DouyinHandler.comment 未实现(见 docs/implementation-plan.md 第8章)");
  }

  // ─── 内部 helper ──────────────────────────────────────────────────

  /**
   * 探测登录态:导航首页 → 等 profile/self 命中(已登录)。
   * 拦不到时回退到 cookie 判断(sessionid 存在视为已登录)。
   */
  private async probeLoggedIn(
    page: Page,
  ): Promise<{ loggedIn: boolean; nickname: string | null }> {
    const probe = awaitJsonResponse<ProfileSelfResponse>(
      page,
      matchPath(API.profileSelf),
      {
        timeout: STATE_PROBE_MS,
        validate: (b) => Boolean((b as ProfileSelfResponse)?.user),
      },
    )
      .then((b) => ({ loggedIn: true, nickname: b?.user?.nickname ?? null }))
      .catch(() => null);

    await page.goto(config.sites.douyin.home, {
      waitUntil: "domcontentloaded",
      timeout: config.navTimeout,
    });

    const r = await probe;
    if (r?.loggedIn) return r;

    // 回退:profile/slef 超时(可能网络慢或匿名),用 cookie 兜底
    const cookies = await page.context().cookies();
    const hasSession = cookies.some((c) => c.name === "sessionid");
    return hasSession
      ? { loggedIn: true, nickname: null }
      : { loggedIn: false, nickname: null };
  }

  /** 页面上是否存在任一选择器命中的元素 */
  private async hasAny(page: Page, selectors: readonly string[]): Promise<boolean> {
    for (const sel of selectors) {
      if ((await page.locator(sel).count().catch(() => 0)) > 0) return true;
    }
    return false;
  }

  /** 按顺序点击第一个命中的元素,返回是否点中 */
  private async clickFirst(page: Page, selectors: readonly string[]): Promise<boolean> {
    for (const sel of selectors) {
      const loc = page.locator(sel).first();
      if ((await loc.count().catch(() => 0)) === 0) continue;
      await loc.click({ timeout: 3000 }).catch(() => {});
      return true;
    }
    return false;
  }

  /** 检测验证码页(标题或特征文案),命中则抛清晰错误 */
  private async assertNoCaptcha(page: Page): Promise<void> {
    const title = await page.title().catch(() => "");
    if (title.includes("验证码")) {
      throw new Error("抖音触发验证码,请在有头浏览器中手动完成验证后重试 login");
    }
    if (await this.hasAny(page, SELECTOR.captchaText)) {
      throw new Error("抖音触发验证码,请在有头浏览器中手动完成验证后重试 login");
    }
  }

  /** 二维码 DOM 兑底:优先取 img 的 data:src,否则元素截图转 base64 */
  private async extractQrFromDom(page: Page): Promise<string | null> {
    for (const sel of SELECTOR.qrImage) {
      const loc = page.locator(sel).first();
      if ((await loc.count().catch(() => 0)) === 0) continue;

      if (sel.startsWith("img")) {
        const src = await loc.getAttribute("src").catch(() => null);
        if (src?.startsWith("data:image")) return src;
      }

      const buf = await loc.screenshot({ type: "png" }).catch(() => null);
      if (buf) return `data:image/png;base64,${buf.toString("base64")}`;
    }
    return null;
  }

  private loginResult(
    accountId: AccountId,
    loggedIn: boolean,
    qrcode: string | undefined,
    message: string,
  ): LoginResult {
    return { platform: PLATFORM, accountId, loggedIn, qrcode, message };
  }
}
