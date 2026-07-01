/**
 * 网络拦截 helper —— 在浏览器页面里等待匹配的 JSON 响应
 *
 * 抖音所有接口都带 a_bogus / msToken / sign 等签名,服务端无法自己构造。
 * 策略:让页面 JS 自己发请求,这里只 `page.on("response")` 拦截响应取 JSON。
 *
 * 来源事实见 docs/probe-facts.md。
 */
import type { Page, Response } from "playwright";

export interface AwaitResponseOpts {
  /** 最长等待 ms,默认 30s */
  timeout?: number;
  /** 校验响应体;返回 false 当作没命中,继续等下一个(用于跳过空响应等) */
  validate?: (json: unknown) => boolean;
}

/**
 * 等待第一个匹配的 JSON 响应,解析其 body 返回。
 * 监听器在 resolve/reject 时自动清理,不会泄漏到后续调用。
 */
export function awaitJsonResponse<T = unknown>(
  page: Page,
  match: (url: URL) => boolean,
  opts: AwaitResponseOpts = {},
): Promise<T> {
  const { timeout = 30_000, validate } = opts;
  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      page.off("response", onResp);
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    const timer = setTimeout(
      () => finish(() => reject(new Error(`等待响应超时(${timeout}ms)`))),
      timeout,
    );

    const onResp = async (resp: Response) => {
      if (settled) return;
      let url: URL;
      try {
        url = new URL(resp.url());
      } catch {
        return;
      }
      if (!match(url)) return;
      const ct = resp.headers()["content-type"] ?? "";
      if (!ct.includes("json")) return;
      let body: unknown;
      try {
        body = await resp.json();
      } catch {
        return; // 非 JSON / 空 body → 跳过,继续等下一条
      }
      if (validate && !validate(body)) return;
      finish(() => resolve(body as T));
    };

    page.on("response", onResp);
  });
}

/** 构造一个「pathname 含某子串」的匹配函数 */
export const matchPath =
  (sub: string) =>
  (u: URL): boolean =>
    u.pathname.includes(sub);
