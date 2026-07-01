/**
 * stdio 入口 —— 本地开发调试用。
 *
 * agent(Claude Desktop / Cursor / pi)通过子进程拉起本文件,走 stdin/stdout 通信。
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

const { server, shutdown } = createServer();
const transport = new StdioServerTransport();
await server.connect(transport);

// 进程退出时关浏览器池,避免孤儿进程
process.on("SIGINT", () => void shutdown().finally(() => process.exit(0)));
process.on("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
