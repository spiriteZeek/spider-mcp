/**
 * 平台 handler 注册表
 *
 * 把 platform 字符串映射到具体的 PlatformHandler 实现。
 * 新增平台(如 xiaohongshu)只需在这里注册。
 */
import type { Platform } from "./types.js";
import type { PlatformHandler } from "./platforms/base.js";
import { DouyinHandler } from "./platforms/douyin.js";
import type { BrowserManager } from "./browser/manager.js";
import type { AssetStore } from "./assets/store.js";

export function createHandlers(
  browser: BrowserManager,
  assets: AssetStore,
): Partial<Record<Platform, PlatformHandler>> {
  return {
    douyin: new DouyinHandler(browser, assets),
    // xiaohongshu: new XiaohongshuHandler(browser, assets),
  };
}
