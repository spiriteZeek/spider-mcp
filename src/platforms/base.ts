/**
 * Platform 抽象接口(多租户版)
 *
 * 每个方法携带 accountId,实现内部用 accountId 路由到对应的浏览器 profile。
 */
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

export interface PlatformHandler {
  readonly platform: Platform;

  // ─── 会话 ───────────────────────────────────────────
  /** 发起登录(返回二维码图片) */
  login(accountId: AccountId): Promise<LoginResult>;
  /** 查询当前登录态 */
  getLoginState(accountId: AccountId): Promise<LoginState>;
  /** 退出登录,清理该账号 session */
  logout(accountId: AccountId): Promise<void>;

  // ─── 读取 ───────────────────────────────────────────
  /** 搜索作品 */
  search(accountId: AccountId, keyword: string, limit?: number): Promise<SearchResult[]>;
  /** 抓取单个作品详情 */
  getNote(accountId: AccountId, url: string): Promise<Note>;
  /** 抓取作品评论 */
  getComments(accountId: AccountId, url: string, limit?: number): Promise<Comment[]>;

  // ─── 写入 ───────────────────────────────────────────
  /** 发布内容(媒体先解析为本地文件再上传) */
  publish(req: PublishRequest): Promise<PublishResult>;
  /** 对作品发评论 */
  comment(accountId: AccountId, url: string, text: string, replyTo?: string): Promise<void>;
}
