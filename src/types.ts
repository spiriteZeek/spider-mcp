/**
 * spider-mcp 共享类型定义
 *
 * 多租户:每个 accountId 拥有独立的浏览器 profile 与登录态。
 */

/** 支持的平台 */
export type Platform = "douyin" | "xiaohongshu";

/**
 * 账号标识 —— 一个 accountId = 一套隔离 session(一个浏览器 profile)。
 * 一个真实用户可以有多个 accountId(对应多个平台账号)。
 */
export type AccountId = string;

/** 登录状态 */
export interface LoginState {
  platform: Platform;
  accountId: AccountId;
  loggedIn: boolean;
  /** 账号昵称/UID,未登录时为 null */
  account: string | null;
  /** 登录态上次校验时间 (ms) */
  checkedAt: number;
}

/** 登录工具的返回:包含二维码让 agent 展示给远端用户扫 */
export interface LoginResult {
  platform: Platform;
  accountId: AccountId;
  /** 二维码图片 base64 (data URL),agent 可直接展示 */
  qrcode?: string;
  /** 二维码扫码链接 */
  qrcodeUrl?: string;
  /** 登录是否已成功(首次返回 false + 二维码,agent 用 login_status 轮询) */
  loggedIn: boolean;
  message: string;
}

/** 作者信息 */
export interface Author {
  uid: string;
  nickname: string;
  avatar?: string;
}

/** 统计数据 */
export interface Stats {
  likes?: number;
  comments?: number;
  shares?: number;
  collects?: number;
  views?: number;
}

/** 作品/笔记 */
export interface Note {
  platform: Platform;
  id: string;
  url: string;
  type: "video" | "image" | "text";
  title: string;
  desc: string;
  author: Author;
  stats: Stats;
  /** 媒体资源 URL(视频/图片) */
  media: string[];
  /** 发布时间 (ms) */
  publishedAt?: number;
  /** 抓取时间 (ms) */
  scrapedAt: number;
}

/** 评论 */
export interface Comment {
  id: string;
  author: Author;
  text: string;
  likes?: number;
  /** 父评论 id,回复某条评论时填 */
  replyTo?: string;
  publishedAt?: number;
}

/** 搜索结果条目 */
export interface SearchResult {
  id: string;
  url: string;
  title: string;
  author: Author;
  stats: Stats;
}

/** 发布内容的媒体类型 */
export type PublishType = "video" | "image";

/**
 * 媒体引用 —— publish 的 media 用这个,适配服务端场景。
 *  - url:     服务器去下载再上传(线上首选)
 *  - asset:   先调 upload_asset 拿到的 assetId(大文件/分片首选)
 *  - base64:  直接塞数据(小文件兜底)
 *  - path:    本地路径(仅 stdio 本地开发,agent 与服务器同机时可用)
 */
export type MediaRef =
  | { type: "url"; url: string; filename?: string }
  | { type: "asset"; assetId: string }
  | { type: "base64"; data: string; filename?: string }
  | { type: "path"; path: string };

/** 发布请求 */
export interface PublishRequest {
  platform: Platform;
  accountId: AccountId;
  type: PublishType;
  media: MediaRef[];
  title: string;
  desc?: string;
  tags?: string[];
}

/** 发布结果 */
export interface PublishResult {
  platform: Platform;
  accountId: AccountId;
  success: boolean;
  /** 发布成功后的作品 URL */
  url?: string;
  message: string;
}

/** 上传资产的返回 */
export interface UploadAssetResult {
  assetId: string;
  filename: string;
  size: number;
}
