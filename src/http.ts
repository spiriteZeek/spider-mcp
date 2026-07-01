/**
 * HTTP/SSE 入口 —— 线上服务器部署用(多租户远程连接)。
 *
 * 骨架版:传输层留待确认协议细节后填充。
 * MCP 当前推荐 StreamableHTTP;旧版用 SSE。
 * 本地开发用 stdio.ts 即可,这个入口先占位。
 */
import { createServer } from "./server.js";

const server = createServer();

// TODO: 接入 StreamableHTTP transport,挂到 Bun.serve 或独立 http server
//       例: new StreamableHTTPServerTransport({ sessionIdGenerator: ... })
void server;
console.error("[spider-mcp] http 入口尚未实现,本地开发请用 src/stdio.ts");
