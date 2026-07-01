/**
 * MCP tool 定义(多租户版)—— 参数 schema
 *
 * 所有写/会话类 tool 都带 accountId,用于路由到隔离的浏览器 profile。
 * 读取类(get_note / get_comments / search)理论上可不绑定账号(匿名也能看),
 * 但抖音匿名访问限制大,统一要求 accountId 以复用登录态。
 */
import { z } from "zod";

/** 平台枚举 schema */
export const PlatformSchema = z.enum(["douyin", "xiaohongshu"]);

/** 账号 id schema(字符串即可,由调用方/上层分配) */
export const AccountIdSchema = z
  .string()
  .min(1)
  .describe("账号标识,对应一套隔离的登录态/浏览器 profile");

/** 媒体引用 schema(publish 用) */
export const MediaRefSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("url"),
    url: z.string(),
    filename: z.string().optional(),
  }),
  z.object({
    type: z.literal("asset"),
    assetId: z.string(),
  }),
  z.object({
    type: z.literal("base64"),
    data: z.string(),
    filename: z.string().optional(),
  }),
  z.object({
    type: z.literal("path"),
    path: z.string(),
  }),
]);

/** 所有 tool 的输入 schema 集合 */
export const ToolSchemas = {
  // ─── 会话 ───────────────────────────────────────────
  login: {
    platform: PlatformSchema,
    accountId: AccountIdSchema,
  },
  login_status: {
    platform: PlatformSchema,
    accountId: AccountIdSchema,
  },
  logout: {
    platform: PlatformSchema,
    accountId: AccountIdSchema,
  },

  // ─── 读取 ───────────────────────────────────────────
  search: {
    platform: PlatformSchema,
    accountId: AccountIdSchema,
    keyword: z.string().describe("搜索关键词"),
    limit: z.number().optional().default(20).describe("返回条数上限"),
  },
  get_note: {
    platform: PlatformSchema,
    accountId: AccountIdSchema,
    url: z.string().describe("作品页 URL"),
  },
  get_comments: {
    platform: PlatformSchema,
    accountId: AccountIdSchema,
    url: z.string(),
    limit: z.number().optional().default(50),
  },

  // ─── 写入 ───────────────────────────────────────────
  publish: {
    platform: PlatformSchema,
    accountId: AccountIdSchema,
    type: z.enum(["video", "image"]),
    media: z.array(MediaRefSchema).min(1).describe("媒体引用列表"),
    title: z.string(),
    desc: z.string().optional(),
    tags: z.array(z.string()).optional(),
  },
  comment: {
    platform: PlatformSchema,
    accountId: AccountIdSchema,
    url: z.string(),
    text: z.string(),
    replyTo: z.string().optional().describe("回复目标评论 id,不填为顶级评论"),
  },

  // ─── 资产 ───────────────────────────────────────────
  upload_asset: {
    /** base64 上传;大文件场景由上层分片调用或后续扩展 */
    data: z.string().describe("文件内容 base64"),
    filename: z.string(),
  },
} as const;

/** tool 名称列表 */
export type ToolName = keyof typeof ToolSchemas;
