/**
 * MCP server —— 注册全部 tool,转发调用到对应 PlatformHandler。
 *
 * 传输层无关:本文件只负责 tool 注册与路由,
 * 具体 transport(stdio / http)由入口文件注入。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  AccountIdSchema,
  MediaRefSchema,
  PlatformSchema,
  ToolSchemas,
} from "./tools/schemas.js";
import { createHandlers } from "./registry.js";
import { BrowserManager } from "./browser/manager.js";
import { AssetStore } from "./assets/store.js";
import type { Platform } from "./types.js";

/** 统一把结果包成 MCP tool 返回内容(文本 JSON) */
function json(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

/** login 返回二维码时,额外附一张图片块方便 agent 直接展示 */
function withImage(base: ReturnType<typeof json>, image?: string) {
  if (!image) return base;
  // image 是 data URL(base64),拆出 mimeType + data
  const m = image.match(/^data:(.+?);base64,(.*)$/);
  if (!m || m[1] === undefined || m[2] === undefined) return base;
  return {
    content: [
      ...base.content,
      { type: "image" as const, data: m[2], mimeType: m[1] },
    ],
  };
}

/** 进程退出时的统一清理(关浏览器池等) */
export interface ServerHandle {
  server: McpServer;
  /** 关闭所有浏览器 context、停定时器 */
  shutdown: () => Promise<void>;
}

export function createServer(): ServerHandle {
  const browser = new BrowserManager();
  browser.start();
  const assets = new AssetStore();
  const handlers = createHandlers(browser, assets);

  const server = new McpServer({
    name: "spider-mcp",
    version: "0.1.0",
  });

  /** 取平台 handler 的快捷方法 */
  const h = (platform: string) => {
    const handler = handlers[platform as Platform];
    if (!handler) throw new Error(`不支持的平台: ${platform}`);
    return handler;
  };

  // ─── 会话 ───────────────────────────────────────────
  server.tool(
    "login",
    "发起登录,返回二维码图片(base64),首次 loggedIn=false。agent 展示二维码给用户扫码后,用 login_status 轮询。",
    ToolSchemas.login,
    async ({ platform, accountId }) => {
      try {
        const r = await h(platform).login(accountId);
        return withImage(json(r), r.qrcode);
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  server.tool(
    "login_status",
    "查询某账号当前登录态(是否在线、账号信息)。",
    ToolSchemas.login_status,
    async ({ platform, accountId }) => {
      try {
        return json(await h(platform).getLoginState(accountId));
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  server.tool(
    "logout",
    "退出登录并清理该账号 session。",
    ToolSchemas.logout,
    async ({ platform, accountId }) => {
      try {
        await h(platform).logout(accountId);
        return json({ ok: true });
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  // ─── 读取 ───────────────────────────────────────────
  server.tool(
    "search",
    "搜索作品,返回结果列表(标题/作者/统计)。",
    ToolSchemas.search,
    async ({ platform, accountId, keyword, limit }) => {
      try {
        return json(await h(platform).search(accountId, keyword, limit));
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  server.tool(
    "get_note",
    "抓取单个作品详情(正文/作者/统计/媒体)。",
    ToolSchemas.get_note,
    async ({ platform, accountId, url }) => {
      try {
        return json(await h(platform).getNote(accountId, url));
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  server.tool(
    "get_comments",
    "抓取作品评论列表。",
    ToolSchemas.get_comments,
    async ({ platform, accountId, url, limit }) => {
      try {
        return json(await h(platform).getComments(accountId, url, limit));
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  // ─── 写入 ───────────────────────────────────────────
  server.tool(
    "publish",
    "发布内容(图文/视频)。媒体用 MediaRef(url/asset/base64/path)。",
    ToolSchemas.publish,
    async (args) => {
      try {
        return json(await h(args.platform).publish(args));
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  server.tool(
    "comment",
    "对作品发评论。replyTo 指定则回复该评论。",
    ToolSchemas.comment,
    async ({ platform, accountId, url, text, replyTo }) => {
      try {
        await h(platform).comment(accountId, url, text, replyTo);
        return json({ ok: true });
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  // ─── 资产 ───────────────────────────────────────────
  server.tool(
    "upload_asset",
    "上传媒体(base64),返回 assetId,供 publish 引用。",
    ToolSchemas.upload_asset,
    async ({ data, filename }) => {
      try {
        return json(await assets.save(data, filename));
      } catch (e) {
        return json({ error: String(e) });
      }
    },
  );

  return {
    server,
    shutdown: async () => {
      await browser.shutdown();
    },
  };
}

// 导出 schema 工具,供入口或测试复用
export { PlatformSchema, AccountIdSchema, MediaRefSchema };
