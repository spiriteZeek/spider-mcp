/**
 * 网络拦截辅助 —— 注册一次性 response listener,等匹配响应,完事自动移除。
 *
 * 抖音页面 JS 自带签名(a_bogus 等),我们不自己签名,只拦截响应取 JSON。
 */
import type { Page, Response } from "playwright";

export interface InterceptOptions {
  /** URL 子串匹配 */
  urlIncludes: string;
  /** 匹配成功后从 JSON 取数据 */
  /** 超时(ms),默认 config.navTimeout * 2 */
  timeout?: number;
}

/**
 * 访问 page 并等待匹配的响应。
 *
 * @param page 页面
 * @param gotoUrl 要导航到的 URL(null 表示不导航,只监听)
 * @param pred 命中判定(返回 true 即视为目标响应)
 * @param onMatch 拿到目标 response 后解析(通常 .json())
 * @param timeout 超时
 */
export async function interceptResponse<T>(
  page: Page,
  gotoUrl: string | null,
  pred: (res: Response) => boolean,
  onMatch: (res: Response) => Promise<T>,
  timeout: number,
): Promise<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const done = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  let settled = false;

  const handler = async (res: Response) => {
    if (settled) return;
    let matched = false;
    try {
      matched = pred(res);
    } catch {
      matched = false;
    }
    if (!matched) return;
    try {
      const v = await onMatch(res);
      settled = true;
      resolve(v);
    } catch (e) {
      settled = true;
      reject(e);
    }
  };

  page.on("response", handler);

  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    reject(new Error(`等待响应超时(${timeout}ms)`));
  }, timeout);

  try {
    if (gotoUrl) {
      await page.goto(gotoUrl, { waitUntil: "domcontentloaded" });
    }
    return await done;
  } finally {
    clearTimeout(timer);
    page.off("response", handler);
  }
}

/** 跟随短链跳转,拿到最终真实 URL */
export async function resolveShortUrl(
  page: Page,
  url: string,
  timeout = 15_000,
): Promise<string> {
  if (!/v\.douyin\.com|iesdouyin\.com/.test(url)) return url;
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    return page.url();
  } catch {
    return url;
  }
}

/** 从各类抖音作品 URL 里解析 aweme_id */
export function parseAwemeId(url: string): string | null {
  // /video/{id}
  let m = url.match(/\/(?:video|note)\/(\d+)/);
  if (m && m[1]) return m[1];
  // modal_id={id}
  m = url.match(/[?&]modal_id=(\d+)/);
  if (m && m[1]) return m[1];
  return null;
}
