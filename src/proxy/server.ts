/**
 * server.ts — OpenAI-compatible proxy server
 *
 * 核心设计：透传 OpenClaw 请求中的 Authorization header。
 *
 * 为什么不用 config 里存的 api_key？
 * 因为 OpenClaw 使用 OAuth 认证（如 qwen-oauth），config 里存的只是一个 marker
 * 字符串（如 "qwen-oauth"），不是真正的 Bearer token。OpenClaw 的 SDK（pi-ai）
 * 在发请求前会自动把 marker 替换为真正的 OAuth access token，放在 Authorization
 * header 里。我们直接透传这个 header 就行了。
 */

import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { stream as honoStream } from "hono/streaming";
import type { ClawBuddyConfig } from "../config/types.js";
import { loadClawBuddyConfig } from "../config/init.js";
import { classifyRequest, isSystemLevelRequest, type ChatCompletionRequest } from "./filter.js";
import { routeRequest } from "./router.js";
import { collectRequest } from "../collector/collector.js";
import { classifyRequestLabel } from "../collector/labeler.js";
import { updateCachedAuth } from "./token-cache.js";

let serverInstance: ReturnType<typeof serve> | null = null;

export function createProxyApp(config: ClawBuddyConfig) {
  const app = new Hono();

  // Health check
  app.get("/health", (c) => c.json({ status: "ok", mode: config.mode }));

  // Model listing (pass through to primary, 透传 auth header)
  app.get("/v1/models", async (c) => {
    const authHeader = c.req.header("Authorization") || "";
    const resp = await fetch(`${config.primary_api.base_url}/models`, {
      headers: {
        Authorization: authHeader,
      },
    });
    const data = await resp.json();
    return c.json(data);
  });

  // Main endpoint: chat completions
  app.post("/v1/chat/completions", async (c) => {
    const body: ChatCompletionRequest = await c.req.json();
    const isStreaming = body.stream === true;

    // 从 OpenClaw 的请求中提取 Authorization header（包含真正的 OAuth token）
    const incomingAuth = c.req.header("Authorization") || "";

    // 缓存最新的 OAuth token，供 scheduler/validator 等后台任务使用
    updateCachedAuth(incomingAuth);

    // 非任务请求 → 透明 passthrough
    const classification = classifyRequest(body);
    if (classification !== "task") {
      console.log(`[proxy] ${classification} request, passthrough`);
      return forwardRequest(c, config.primary_api.base_url, incomingAuth, body, isStreaming);
    }

    // Task 请求：先同步分类 → 用 label 路由 → 转发 → 收集
    let taskLabel = "unlabeled";
    try {
      taskLabel = await classifyRequestLabel(body, config);
    } catch (err) {
      console.error("[proxy] classification failed, fallback to unlabeled:", err);
    }

    // Route decision (with real label)
    const route = routeRequest(config, taskLabel);
    console.log(`[proxy] routing to ${route.target}: ${route.reason}`);

    // 选择 auth：走 primary 时透传 OpenClaw 的 auth，走 cheap 时用 cheap_api 的 key
    const targetAuth =
      route.target === "primary"
        ? incomingAuth
        : `Bearer ${route.api_key}`;

    // Forward the request
    // 路由到 cheap model 时，替换 body 里的 model 名
    const forwardBody = route.target === "cheap"
      ? { ...body, model: route.model }
      : body;
    const targetUrl = `${route.base_url}/chat/completions`;
    const response = await forwardToUpstream(forwardBody, targetUrl, targetAuth, isStreaming);

    if (isStreaming) {
      return honoStream(c, async (stream) => {
        c.header("Content-Type", "text/event-stream");
        c.header("Cache-Control", "no-cache");
        c.header("Connection", "keep-alive");

        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        const chunks: string[] = [];

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const text = decoder.decode(value, { stream: true });
            chunks.push(text);
            await stream.write(text);
          }
        } finally {
          reader.releaseLock();
        }

        // Collect the streamed response
        const fullResponse = chunks.join("");
        collectRequest(body, fullResponse, route, config, taskLabel).catch((err) =>
          console.error("[collector] error:", err),
        );
      });
    } else {
      const data = await response.json();

      // Collect
      collectRequest(body, JSON.stringify(data), route, config, taskLabel).catch((err) =>
        console.error("[collector] error:", err),
      );

      return c.json(data);
    }
  });

  return app;
}

/**
 * Forward request to upstream API
 *
 * @param authHeader - 完整的 Authorization header 值（如 "Bearer xxx"）
 */
async function forwardToUpstream(
  body: ChatCompletionRequest,
  targetUrl: string,
  authHeader: string,
  isStreaming: boolean,
): Promise<Response> {
  const resp = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: authHeader,
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const errBody = await resp.clone().text().catch(() => "");
    console.error(`[proxy] upstream error: ${resp.status} ${resp.statusText} url=${targetUrl} body=${errBody.slice(0, 200)}`);
  }

  return resp;
}

/**
 * Simple passthrough for system-level requests
 *
 * @param authHeader - 完整的 Authorization header 值
 */
async function forwardRequest(
  c: any,
  baseUrl: string,
  authHeader: string,
  body: ChatCompletionRequest,
  isStreaming: boolean,
) {
  const targetUrl = `${baseUrl}/chat/completions`;
  const resp = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: authHeader,
    },
    body: JSON.stringify(body),
  });

  if (isStreaming) {
    return honoStream(c, async (stream) => {
      c.header("Content-Type", "text/event-stream");
      c.header("Cache-Control", "no-cache");
      c.header("Connection", "keep-alive");
      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          await stream.write(decoder.decode(value, { stream: true }));
        }
      } finally {
        reader.releaseLock();
      }
    });
  } else {
    const data = await resp.json();
    return c.json(data);
  }
}

/**
 * 检查端口是否被占用
 */
async function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const { createServer } = require("node:net");
    const server = createServer();
    server.once("error", (err: any) => {
      if (err.code === "EADDRINUSE") resolve(true);
      else resolve(false);
    });
    server.once("listening", () => {
      server.close(() => resolve(false));
    });
    server.listen(port);
  });
}

export async function startProxy(config: ClawBuddyConfig): Promise<void> {
  const port = config.proxy.port;

  // 检测端口占用（可能是上次异常退出残留的进程）
  if (await isPortInUse(port)) {
    console.log(`⚠️  Port ${port} is in use, attempting to kill old process...`);
    try {
      const { execSync } = require("node:child_process");
      execSync(`lsof -ti :${port} | xargs kill -9 2>/dev/null`, { stdio: "ignore" });
      // 等一小会儿让端口释放
      await new Promise((r) => setTimeout(r, 500));
    } catch {
      // ignore — 下面 serve() 会再报错
    }
  }

  return new Promise((resolve, reject) => {
    const app = createProxyApp(config);
    serverInstance = serve(
      {
        fetch: app.fetch,
        port,
      },
      (info) => {
        console.log(`🦞 ClawBuddy proxy listening on http://localhost:${info.port}`);
        resolve();
      },
    );
    // 捕获启动错误（如端口仍然被占用）
    (serverInstance as any).on?.("error", (err: any) => {
      reject(new Error(`Failed to start proxy on port ${port}: ${err.message}`));
    });
  });
}

export function stopProxy() {
  if (serverInstance) {
    serverInstance.close();
    serverInstance = null;
    console.log("🛑 ClawBuddy proxy stopped");
  }
}
