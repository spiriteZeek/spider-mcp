/**
 * 抖音平台实现 —— 骨架版
 *
 * 当前所有方法为 TODO 桩,只保证类型签名正确、能被调用。
 * 后续逐个填充实际浏览器自动化逻辑。
 */
import type { PlatformHandler } from "./base.js";
import type {
  AccountId,
  Comment,
  LoginResult,
  LoginState,
  Note,
  PublishRequest,
  PublishResult,
  SearchResult,
} from "../types.js";
import type { BrowserManager } from "../browser/manager.js";
import type { AssetStore } from "../assets/store.js";

export class DouyinHandler implements PlatformHandler {
  readonly platform = "douyin";

  constructor(
    private browser: BrowserManager,
    private assets: AssetStore,
  ) {}

  async login(accountId: AccountId): Promise<LoginResult> {
    // TODO: 取该 accountId 的 context → 打开 https://www.douyin.com
    //       → 触发登录弹窗 → 截取二维码 → 返回 base64
    throw new Error("DouyinHandler.login 未实现");
  }

  async getLoginState(accountId: AccountId): Promise<LoginState> {
    // TODO: 打开首页 → 检测右上角头像/cookie → 判断是否登录
    throw new Error("DouyinHandler.getLoginState 未实现");
  }

  async logout(accountId: AccountId): Promise<void> {
    // TODO: 清理该 accountId 的 userDataDir 或调用平台退出
    throw new Error("DouyinHandler.logout 未实现");
  }

  async search(accountId: AccountId, keyword: string, limit = 20): Promise<SearchResult[]> {
    // TODO: https://www.douyin.com/search/{keyword} → 抓列表卡片
    throw new Error("DouyinHandler.search 未实现");
  }

  async getNote(accountId: AccountId, url: string): Promise<Note> {
    // TODO: 打开作品页 → 提取视频/文案/作者/统计数据/媒体
    throw new Error("DouyinHandler.getNote 未实现");
  }

  async getComments(accountId: AccountId, url: string, limit = 50): Promise<Comment[]> {
    // TODO: 作品页 → 滚动加载评论 → 解析
    throw new Error("DouyinHandler.getComments 未实现");
  }

  async publish(req: PublishRequest): Promise<PublishResult> {
    // TODO: 媒体 MediaRef 解析为本地文件 → 创作者中心 https://creator.douyin.com
    //       → 上传媒体 → 填文案 → 发布
    throw new Error("DouyinHandler.publish 未实现");
  }

  async comment(accountId: AccountId, url: string, text: string, replyTo?: string): Promise<void> {
    // TODO: 作品页 → 评论框输入 → 发送
    throw new Error("DouyinHandler.comment 未实现");
  }
}
