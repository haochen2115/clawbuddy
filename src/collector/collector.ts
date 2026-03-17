/**
 * collector.ts — Request collection (per-request, real-time labeling)
 *
 * 改造后的收集策略：
 * - 每个 task 类请求在进来时就已经被 labeler.ts 同步打好标签
 * - server.ts 把 label 传进来，collector 直接写 tasks 表
 * - 不再做 session 合并和 60s debounce 延迟分类
 * - 每个 task 请求 = 一条 tasks 记录 = 一条训练数据
 */

import crypto from "node:crypto";
import { getDb } from "../store/db.js";
import type { ChatCompletionRequest } from "../proxy/filter.js";
import type { RouteDecision } from "../proxy/router.js";
import type { ClawBuddyConfig } from "../config/types.js";

/**
 * Parse streaming SSE response to extract assistant content
 */
function parseStreamingResponse(rawResponse: string): string {
  const lines = rawResponse.split("\n");
  const contentParts: string[] = [];
  const toolCalls: unknown[] = [];

  for (const line of lines) {
    if (!line.startsWith("data: ")) continue;
    const data = line.slice(6).trim();
    if (data === "[DONE]") break;

    try {
      const parsed = JSON.parse(data);
      const delta = parsed.choices?.[0]?.delta;
      if (delta?.content) {
        contentParts.push(delta.content);
      }
      if (delta?.tool_calls) {
        // Accumulate tool call deltas
        for (const tc of delta.tool_calls) {
          if (!toolCalls[tc.index]) {
            toolCalls[tc.index] = { id: tc.id, type: tc.type, function: { name: "", arguments: "" } };
          }
          const existing = toolCalls[tc.index] as any;
          if (tc.function?.name) existing.function.name += tc.function.name;
          if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
        }
      }
    } catch {
      // Skip malformed lines
    }
  }

  return JSON.stringify({
    role: "assistant",
    content: contentParts.join("") || null,
    tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
  });
}

/**
 * Collect a request/response pair.
 *
 * 收集策略：
 * - 所有 task 请求都写 request_log（统计 + 调试用）
 * - Mode 2 下走 cheap model 的请求只记 request_log，不写 tasks（不变）
 * - 走 primary 的请求直接用传入的 taskLabel 写 tasks 表
 * - 每个请求独立成一条 task 记录（不再做 session 合并）
 *
 * @param taskLabel - server.ts 在请求进来时已同步分好的 label
 */
export async function collectRequest(
  body: ChatCompletionRequest,
  rawResponse: string,
  route: RouteDecision,
  config: ClawBuddyConfig,
  taskLabel: string,
) {
  if (!config.collector.enabled) return;

  const db = getDb();
  const isStreaming = body.stream === true;

  // Parse response
  const responseContent = isStreaming ? parseStreamingResponse(rawResponse) : rawResponse;

  // 所有请求都写 request_log（统计 + 调试用）
  const requestId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO request_log (session_id, request_body, response_body, route_target, route_reason, model, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    requestId,  // 用 requestId 代替 sessionId，每个请求独立
    JSON.stringify(body.messages),
    responseContent,
    route.target,
    route.reason,
    body.model || route.model,
    new Date().toISOString(),
  );

  // 只有走大模型的请求才写 tasks 表（训练数据）
  // cheap model 的响应质量不够，不能作为训练数据或验证证据
  if (route.target === "primary") {
    const taskId = crypto.randomUUID();
    const now = new Date().toISOString();

    // 写 tasks 表 — 每个请求独立一条记录
    db.prepare(
      `INSERT INTO tasks (id, task_label, session_id, requests, model, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      taskId,
      taskLabel,
      requestId,
      JSON.stringify([{
        request_body: JSON.stringify(body.messages),
        response_body: responseContent,
        route_target: route.target,
        model: body.model || route.model,
        timestamp: now,
      }]),
      body.model || route.model,
      now,
    );

    // 更新 task_types 计数
    const existingType = db.prepare("SELECT * FROM task_types WHERE label = ?").get(taskLabel);
    if (existingType) {
      db.prepare(
        "UPDATE task_types SET task_count = task_count + 1, last_evidence_at = ?, updated_at = ? WHERE label = ?",
      ).run(now, now, taskLabel);
    } else {
      db.prepare(
        `INSERT INTO task_types (label, task_count, first_seen_at, updated_at, last_evidence_at)
         VALUES (?, 1, ?, ?, ?)`,
      ).run(taskLabel, now, now, now);
    }

    console.log(`[collector] task ${taskId} (label: "${taskLabel}", route: ${route.target})`);
  }
}
