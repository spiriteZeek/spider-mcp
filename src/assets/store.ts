/**
 * 资产存储 —— 本地文件系统实现
 *
 * upload_asset 把媒体存到服务器本地,publish 时用 assetId 取回。
 * 线上可换成对象存储(OSS/S3);本地开发先用文件系统。
 *
 * 目录布局:
 *   {dataDir}/assets/{assetId}{ext}   文件本体
 *   {dataDir}/assets/index.json       {assetId → {filename, path, size}} 索引(持久化)
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { config } from "../config.js";
import type { UploadAssetResult } from "../types.js";

interface AssetRecord {
  filename: string;
  path: string; // 绝对路径
  size: number;
}

export class AssetStore {
  private readonly dir: string;
  private readonly indexFile: string;
  private index = new Map<string, AssetRecord>();
  private loaded = false;

  constructor() {
    this.dir = join(resolve(config.dataDir), "assets");
    this.indexFile = join(this.dir, "index.json");
  }

  /** 懒加载索引(进程重启后仍可 resolve 既有 assetId) */
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await readFile(this.indexFile, "utf-8");
      const obj = JSON.parse(raw) as Record<string, AssetRecord>;
      for (const [id, rec] of Object.entries(obj)) {
        this.index.set(id, rec);
      }
    } catch {
      // 索引不存在视为空
    }
  }

  private async flushIndex(): Promise<void> {
    const obj: Record<string, AssetRecord> = {};
    for (const [id, rec] of this.index) obj[id] = rec;
    await writeFile(this.indexFile, JSON.stringify(obj, null, 2), "utf-8");
  }

  /** 保存 base64 资产,返回 assetId */
  async save(data: string, filename: string): Promise<UploadAssetResult> {
    await this.ensureLoaded();
    await mkdir(this.dir, { recursive: true });

    const buf = Buffer.from(data, "base64");
    const assetId = randomUUID();
    const ext = extname(filename) || "";
    const filePath = join(this.dir, `${assetId}${ext}`);

    await writeFile(filePath, buf);

    const record: AssetRecord = {
      filename,
      path: filePath,
      size: buf.length,
    };
    this.index.set(assetId, record);
    await this.flushIndex();

    return { assetId, filename, size: buf.length };
  }

  /** 根据 assetId 取回本地绝对路径 */
  async resolve(assetId: string): Promise<string> {
    await this.ensureLoaded();
    const rec = this.index.get(assetId);
    if (!rec) throw new Error(`assetId 不存在: ${assetId}`);
    return rec.path;
  }
}
