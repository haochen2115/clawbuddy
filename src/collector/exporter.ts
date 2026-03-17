/**
 * exporter.ts — Export collected data in various formats
 */

import fs from "node:fs";
import { getDb } from "../store/db.js";

export interface ExportOptions {
  format: "jsonl" | "llamafactory";
  output: string;
  label?: string;
  from?: string;   // ISO date string
  to?: string;     // ISO date string
}

export interface DataPreviewOptions {
  page?: number;        // 默认 1
  pageSize?: number;    // 默认 20
  label?: string;       // 按标签筛选
  from?: string;        // ISO date string
  to?: string;          // ISO date string
}

export interface DataPreviewItem {
  id: string;
  task_label: string;
  session_id: string;
  model: string;
  created_at: string;
  user_preview: string;     // 用户消息前 150 字
  assistant_preview: string; // 助手回复前 150 字
}

/**
 * Get paginated preview of training data with optional filters
 */
export function getDataPreview(options: DataPreviewOptions): {
  items: DataPreviewItem[];
  total: number;
  page: number;
  pageSize: number;
} {
  const db = getDb();
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 20;
  const offset = (page - 1) * pageSize;

  const { whereClause, params } = buildWhereClause(options);

  const countQuery = `SELECT COUNT(*) as count FROM tasks${whereClause}`;
  const total = (db.prepare(countQuery).get(...params) as any).count;

  const dataQuery = `SELECT * FROM tasks${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  const tasks = db.prepare(dataQuery).all(...params, pageSize, offset) as any[];

  const items: DataPreviewItem[] = [];
  for (const task of tasks) {
    try {
      const requests = JSON.parse(task.requests);
      const messages = buildTrainingMessages(requests);

      let userPreview = "";
      let assistantPreview = "";
      for (let i = messages.length - 1; i >= 0; i--) {
        if (!assistantPreview && messages[i].role === "assistant") {
          assistantPreview = (messages[i].content || "").slice(0, 150);
        }
        if (!userPreview && messages[i].role === "user") {
          userPreview = (messages[i].content || "").slice(0, 150);
        }
        if (userPreview && assistantPreview) break;
      }

      items.push({
        id: task.id,
        task_label: task.task_label,
        session_id: task.session_id,
        model: task.model || "",
        created_at: task.created_at,
        user_preview: userPreview,
        assistant_preview: assistantPreview,
      });
    } catch {
      // Skip malformed tasks
      items.push({
        id: task.id,
        task_label: task.task_label,
        session_id: task.session_id,
        model: task.model || "",
        created_at: task.created_at,
        user_preview: "(解析失败)",
        assistant_preview: "(解析失败)",
      });
    }
  }

  return { items, total, page, pageSize };
}

/**
 * Build WHERE clause for task queries with label/date filters
 */
function buildWhereClause(options: { label?: string; from?: string; to?: string }): {
  whereClause: string;
  params: string[];
} {
  const conditions: string[] = [];
  const params: string[] = [];

  if (options.label) {
    conditions.push("task_label = ?");
    params.push(options.label);
  }
  if (options.from) {
    conditions.push("created_at >= ?");
    params.push(options.from);
  }
  if (options.to) {
    conditions.push("created_at <= ?");
    params.push(options.to);
  }

  const whereClause = conditions.length > 0 ? " WHERE " + conditions.join(" AND ") : "";
  return { whereClause, params };
}

/**
 * Export tasks as JSONL for training
 */
export function exportData(options: ExportOptions): { count: number; path: string } {
  const db = getDb();

  const { whereClause, params } = buildWhereClause(options);
  const query = `SELECT * FROM tasks${whereClause} ORDER BY created_at`;

  const tasks = db.prepare(query).all(...params) as any[];

  if (options.format === "jsonl") {
    return exportJsonl(tasks, options.output);
  } else if (options.format === "llamafactory") {
    return exportLlamaFactory(tasks, options.output);
  }

  throw new Error(`Unknown format: ${options.format}`);
}

function exportJsonl(tasks: any[], outputPath: string): { count: number; path: string } {
  const lines: string[] = [];

  for (const task of tasks) {
    try {
      const requests = JSON.parse(task.requests);
      // Build messages array from request chain
      const messages = buildTrainingMessages(requests);
      if (messages.length === 0) continue;

      lines.push(
        JSON.stringify({
          messages,
          metadata: {
            task_label: task.task_label,
            session_id: task.session_id,
            model: task.model,
            timestamp: task.created_at,
          },
        }),
      );
    } catch {
      // Skip malformed tasks
    }
  }

  fs.writeFileSync(outputPath, lines.join("\n") + "\n");
  return { count: lines.length, path: outputPath };
}

function exportLlamaFactory(tasks: any[], outputDir: string): { count: number; path: string } {
  fs.mkdirSync(outputDir, { recursive: true });

  const dataset: any[] = [];

  for (const task of tasks) {
    try {
      const requests = JSON.parse(task.requests);
      const messages = buildTrainingMessages(requests);
      if (messages.length === 0) continue;

      dataset.push({
        conversations: messages.map((m: any) => ({
          from: m.role === "assistant" ? "gpt" : m.role === "user" ? "human" : "system",
          value: m.content || "",
        })),
      });
    } catch {
      // Skip
    }
  }

  const outputPath = `${outputDir}/clawbuddy_dataset.json`;
  fs.writeFileSync(outputPath, JSON.stringify(dataset, null, 2));

  // Write dataset_info.json for LLaMA-Factory
  const infoPath = `${outputDir}/dataset_info.json`;
  fs.writeFileSync(
    infoPath,
    JSON.stringify(
      {
        clawbuddy: {
          file_name: "clawbuddy_dataset.json",
          formatting: "sharegpt",
          columns: { messages: "conversations" },
        },
      },
      null,
      2,
    ),
  );

  return { count: dataset.length, path: outputPath };
}

/**
 * Build a flat messages array from the request log chain.
 * Takes the last request's full messages + the assistant response.
 */
function buildTrainingMessages(requests: any[]): any[] {
  if (requests.length === 0) return [];

  // Use the last request which has the most complete conversation
  const lastReq = requests[requests.length - 1];
  const messages: any[] = [];

  try {
    const reqMessages = JSON.parse(lastReq.request_body);
    for (const msg of reqMessages) {
      messages.push({
        role: msg.role,
        content: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content),
      });
    }
  } catch {
    return [];
  }

  // Add the assistant response
  try {
    const response = JSON.parse(lastReq.response_body);
    if (response.choices?.[0]?.message) {
      messages.push(response.choices[0].message);
    } else if (response.content || response.role === "assistant") {
      messages.push(response);
    }
  } catch {
    // No response to add
  }

  return messages;
}

/**
 * Get export statistics
 */
export function getExportStats(): {
  totalTasks: number;
  labelDistribution: { label: string; count: number }[];
} {
  const db = getDb();
  const total = db.prepare("SELECT COUNT(*) as count FROM tasks").get() as any;
  const labels = db
    .prepare("SELECT task_label as label, COUNT(*) as count FROM tasks GROUP BY task_label ORDER BY count DESC")
    .all() as { label: string; count: number }[];

  return {
    totalTasks: total.count,
    labelDistribution: labels,
  };
}
