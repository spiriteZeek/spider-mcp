/**
 * 集中配置 —— 所有可调参数在此一处定义,通过环境变量覆盖。
 *
 * 环境变量约定:前缀 SPIDER_
 *   SPIDER_HEADED=false           无头模式(线上)
 *   SPIDER_DATA_DIR=./data        数据根目录(profile / assets)
 *   SPIDER_BROWSER_CHANNEL=chrome 浏览器通道(chrome / chromium)
 *   SPIDER_NAV_TIMEOUT=30000      页面导航超时(ms)
 *   ... 其余见下方默认值
 */

/** 解析布尔环境变量 */
const bool = (v: string | undefined, def: boolean) =>
  v === undefined ? def : v === "1" || v === "true";

/** 解析整数环境变量 */
const int = (v: string | undefined, def: number) =>
  v === undefined ? def : Number.parseInt(v, 10) || def;

export const config = {
  /** 是否有头浏览器(本地开发 true,线上 false) */
  headed: bool(process.env.SPIDER_HEADED, true),

  /** 数据根目录:浏览器 profile、资产等 */
  dataDir: process.env.SPIDER_DATA_DIR ?? "./data",

  /** 浏览器通道:chrome=系统 Chrome,chromium=Playwright 自带 */
  browserChannel: process.env.SPIDER_BROWSER_CHANNEL ?? "chromium",

  /** 页面导航超时(ms) */
  navTimeout: int(process.env.SPIDER_NAV_TIMEOUT, 30_000),

  /** 登录轮询:单次 login 调用最长等待(ms) */
  loginTimeout: int(process.env.SPIDER_LOGIN_TIMEOUT, 120_000),

  /** 登录轮询间隔(ms) */
  loginPollInterval: int(process.env.SPIDER_LOGIN_POLL_INTERVAL, 2_000),

  /** 浏览器池配置(自治) */
  pool: {
    /** 同时常驻的 context 上限,超出按 LRU 淘汰最久未用的 */
    maxContexts: int(process.env.SPIDER_POOL_MAX_CONTEXTS, 10),
    /** 空闲超时(ms):超过未访问则关闭 context(保留 profile),0=关闭 */
    idleTimeout: int(process.env.SPIDER_POOL_IDLE_TIMEOUT, 30 * 60_000),
    /** 心跳探活间隔(ms):0=关闭 */
    healthCheckInterval: int(process.env.SPIDER_POOL_HEALTH_CHECK, 60_000),
    /** 老化重建(ms):连续运行超过则下次访问时重建,0=关闭 */
    maxAge: int(process.env.SPIDER_POOL_MAX_AGE, 6 * 60 * 60_000),
  },

  browser: {
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    /** 真实 Chrome UA(无头下必须覆盖:抖音按 UA 里的 HeadlessChrome 拦截到验证码页) */
    userAgent:
      process.env.SPIDER_BROWSER_UA ??
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
    args: [
      "--disable-blink-features=AutomationControlled",
      "--no-default-browser-check",
    ],
  },

  /** 各平台站点 URL */
  sites: {
    douyin: {
      home: "https://www.douyin.com",
      search: "https://www.douyin.com/search",
      creator: "https://creator.douyin.com/creator-micro/content/upload",
    },
    xiaohongshu: {
      home: "https://www.xiaohongshu.com",
    },
  },
} as const;

export type Config = typeof config;
