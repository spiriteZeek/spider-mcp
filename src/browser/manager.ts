/**
 * 浏览器池(自治化) —— 多租户持久化 context 池
 *
 * 职责:
 *  - 按 `${platform}:${accountId}` 维护多个持久化浏览器 context
 *    (每个账号一个独立 userDataDir,隔离登录态)
 *  - 同一账号的浏览器操作串行化(每账号一把锁),避免并发驱动同一 context 冲突
 *  - 自治策略:LRU 上限淘汰、空闲回收、心跳探活、老化重建
 *  - handler 不关心浏览器何时活何时死,池自己管
 *
 * profile 目录:./data/profile-{platform}-{accountId}(回收/淘汰后保留,下次重建复用 cookie)
 */
import { chromium, type BrowserContext, type Page } from "playwright";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { config } from "../config.js";
import type { AccountId, Platform } from "../types.js";

/** context 池 key */
const ctxKey = (platform: Platform, accountId: AccountId) =>
  `${platform}:${accountId}`;

const profileDir = (platform: Platform, accountId: AccountId) =>
  join(resolve(config.dataDir), `profile-${platform}-${accountId}`);

/** 一个简单的 promise 互斥锁(带可观测状态) */
class Mutex {
  private chain: Promise<void> = Promise.resolve();
  private _depth = 0;

  /** 锁是否被持有(有人在跑) */
  get locked(): boolean {
    return this._depth > 0;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.chain;
    this.chain = new Promise<void>((r) => (release = r));
    await prev;
    this._depth++;
    try {
      return await fn();
    } finally {
      this._depth--;
      release();
    }
  }
}

interface PoolEntry {
  context: BrowserContext;
  lock: Mutex;
  createdAt: number;
  lastUsedAt: number;
  opCount: number;
  /** context 是否已被关闭(由 'close' 事件或主动关闭置位) */
  closed: boolean;
}

export interface PoolEntryStats {
  createdAt: number;
  lastUsedAt: number;
  opCount: number;
  alive: boolean;
}

function logPoolEvent(event: string, detail?: unknown) {
  if (process.env.SPIDER_LOG_POOL === "1") {
    console.error(
      `[pool] ${event}${detail !== undefined ? " " + JSON.stringify(detail) : ""}`,
    );
  }
}

/**
 * 反检测注入脚本:抹掉无头浏览器的自动化指纹。
 * 抖音无头探测实测(见 docs/probe-facts.md)按 UA 里的 HeadlessChrome +
 * window.chrome 缺失拦到「验证码中间页」;补上这些指纹后可正常加载。
 */
const STEALTH_INIT_SCRIPT = `
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  Object.defineProperty(navigator, 'plugins', { get: () => [1,2,3,4,5] });
  Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN','zh','en'] });
  if (!window.chrome) window.chrome = { runtime: {} };
`;

export class BrowserManager {
  private contexts = new Map<string, PoolEntry>();
  private globalLock = new Mutex();
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;

  /** 池启动:启动自治定时器 */
  start(): void {
    if (this.started) return;
    this.started = true;
    const interval = config.pool.healthCheckInterval;
    if (interval > 0) {
      this.timer = setInterval(() => {
        this.healthTick().catch((e) => {
          logPoolEvent("health_tick_error", String(e));
        });
      }, interval);
      // 不阻止进程退出
      if (this.timer && typeof this.timer === "object" && "unref" in this.timer) {
        (this.timer as NodeJS.Timeout).unref();
      }
    }
  }

  /** 获取(或启动)某账号的浏览器 context(线程安全) */
  async getContext(
    platform: Platform,
    accountId: AccountId,
  ): Promise<BrowserContext> {
    return (await this.getEntry(platform, accountId)).context;
  }

  /**
   * 在账号锁内复用 context,把 context 交给回调。
   * 登录二维码、需要复用已有 page 的流程用这个,避免裸 getContext() 绕过 per-account lock。
   */
  async withContext<T>(
    platform: Platform,
    accountId: AccountId,
    fn: (context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    const entry = await this.getEntry(platform, accountId);
    return entry.lock.run(async () => fn(entry.context));
  }

  /** 内部:获取 context 池条目(含锁),不存在则启动 */
  private async getEntry(
    platform: Platform,
    accountId: AccountId,
  ): Promise<PoolEntry> {
    return this.globalLock.run(async () => {
      const key = ctxKey(platform, accountId);
      const now = Date.now();
      const existing = this.contexts.get(key);

      if (existing) {
        // 'close' 事件置位的 closed 标志优先判断(比 pages() 抽样可靠)
        if (existing.closed) {
          logPoolEvent("dead_detected", { key, reason: "closed flag" });
          this.contexts.delete(key);
          // 落到下方重建
        } else {
          try {
            existing.context.pages(); // 额外存活检查
          } catch {
            logPoolEvent("dead_detected", { key, reason: "pages() threw" });
            this.contexts.delete(key);
          }
        }

        // 老化重建:超过 maxAge 且锁空闲 → 关旧重建
        const e = this.contexts.get(key);
        if (e) {
          const maxAge = config.pool.maxAge;
          if (
            maxAge > 0 &&
            now - e.createdAt > maxAge &&
            !e.lock.locked
          ) {
            logPoolEvent("aged_rebuild", { key, age: now - e.createdAt });
            await this.closeEntryNoLock(key, e, "aged").catch(() => {});
          } else {
            e.lastUsedAt = now;
            e.opCount++;
            return e;
          }
        }
      }

      // LRU 上限淘汰:创建新 context 前,若超上限,挑 lastUsedAt 最小且锁空闲的关掉
      await this.evictIfFull();

      const dir = profileDir(platform, accountId);
      await mkdir(dir, { recursive: true });
      const context = await chromium.launchPersistentContext(dir, {
        channel: config.browserChannel,
        headless: !config.headed,
        viewport: config.browser.viewport,
        locale: config.browser.locale,
        timezoneId: config.browser.timezoneId,
        userAgent: config.browser.userAgent,
        args: [...config.browser.args],
      });
      // 反检测注入(无头下抖音按 HeadlessChrome UA / window.chrome 缺失拦截)
      await context.addInitScript(STEALTH_INIT_SCRIPT);
      const entry: PoolEntry = {
        context,
        lock: new Mutex(),
        createdAt: now,
        lastUsedAt: now,
        opCount: 1,
        closed: false,
      };
      // 监听关闭事件,置位 closed 标志(比 pages() 抽样可靠)
      context.on("close", () => {
        entry.closed = true;
        logPoolEvent("close_event", { key });
      });
      this.contexts.set(key, entry);
      logPoolEvent("created", { key });
      return entry;
    });
  }

  /** LRU 上限淘汰(运行在 globalLock 内) */
  private async evictIfFull(): Promise<void> {
    const max = config.pool.maxContexts;
    if (max <= 0 || this.contexts.size < max) return;

    // 候选:锁空闲的,按 lastUsedAt 升序
    const candidates = [...this.contexts.entries()]
      .filter(([, e]) => !e.lock.locked)
      .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);

    for (const [key, entry] of candidates) {
      if (this.contexts.size < max) return;
      logPoolEvent("lru_evict", { key });
      await this.closeEntryNoLock(key, entry, "lru");
    }
  }

  /**
   * 在某账号 context 下执行操作(自动取该账号锁,串行化)。
   * 每次调用新建一个临时 page,执行完关闭。
   */
  async run<T>(
    platform: Platform,
    accountId: AccountId,
    fn: (page: Page) => Promise<T>,
  ): Promise<T> {
    const entry = await this.getEntry(platform, accountId);
    return entry.lock.run(async () => {
      const page = await entry.context.newPage();
      try {
        return await fn(page);
      } finally {
        await page.close().catch(() => {});
      }
    });
  }

  /** 销毁指定账号的 context(保留 profile) */
  async closeContext(
    platform: Platform,
    accountId: AccountId,
  ): Promise<void> {
    return this.globalLock.run(async () => {
      const key = ctxKey(platform, accountId);
      const entry = this.contexts.get(key);
      if (!entry) return;
      await this.closeEntryNoLock(key, entry, "manual");
    });
  }

  /** 关闭所有 context(保留 profile) */
  async closeAll(): Promise<void> {
    return this.globalLock.run(async () => {
      const entries = [...this.contexts.entries()];
      this.contexts.clear();
      await Promise.all(
        entries.map(([key, e]) =>
          this.closeEntryNoLock(key, e, "shutdown"),
        ),
      );
    });
  }

  /** 关闭并移除一个 entry(必须已在 globalLock 内调用) */
  private async closeEntryNoLock(
    key: string,
    entry: PoolEntry,
    reason: string,
  ): Promise<void> {
    entry.closed = true;
    this.contexts.delete(key);
    logPoolEvent("closed", { key, reason });
    await entry.context.close().catch(() => {});
  }

  /** 自治定时器:空闲回收 + 心跳探活 */
  private async healthTick(): Promise<void> {
    return this.globalLock.run(async () => {
      const now = Date.now();
      const idleTimeout = config.pool.idleTimeout;

      for (const [key, entry] of [...this.contexts.entries()]) {
        // 锁被持有的跳过
        if (entry.lock.locked) continue;

        // 死亡检测:closed 标志优先,再 heartbeat pages()
        if (entry.closed) {
          logPoolEvent("dead_detected", { key, reason: "closed flag (heartbeat)" });
          this.contexts.delete(key);
          continue;
        }
        try {
          entry.context.pages();
        } catch {
          logPoolEvent("dead_detected", { key, reason: "heartbeat" });
          this.contexts.delete(key);
          continue;
        }

        // 空闲回收
        if (idleTimeout > 0 && now - entry.lastUsedAt > idleTimeout) {
          logPoolEvent("idle_reclaim", {
            key,
            idleMs: now - entry.lastUsedAt,
          });
          await this.closeEntryNoLock(key, entry, "idle");
        }
      }
    });
  }

  /** 进程退出时调用:停定时器 + closeAll */
  async shutdown(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.started = false;
    await this.closeAll();
  }

  /** 删除某账号的 profile 目录(登出彻底清 cookie 用) */
  async deleteProfile(
    platform: Platform,
    accountId: AccountId,
  ): Promise<void> {
    // 先关 context(会持有 profile 锁)
    await this.closeContext(platform, accountId);
    const dir = profileDir(platform, accountId);
    const { rm } = await import("node:fs/promises");
    await rm(dir, { recursive: true, force: true });
    logPoolEvent("profile_deleted", { key: ctxKey(platform, accountId) });
  }

  /** 可观测:池状态快照 */
  stats(): Record<string, PoolEntryStats> {
    const out: Record<string, PoolEntryStats> = {};
    for (const [key, entry] of this.contexts) {
      let alive = !entry.closed;
      if (alive) {
        try {
          entry.context.pages();
        } catch {
          alive = false;
        }
      }
      out[key] = {
        createdAt: entry.createdAt,
        lastUsedAt: entry.lastUsedAt,
        opCount: entry.opCount,
        alive,
      };
    }
    return out;
  }
}
