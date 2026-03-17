/**
 * labeler.ts — Task labeling via cheap model
 *
 * 调用策略：
 * - Ollama provider → 用 native API (/api/chat)，通过 think:false 关闭 thinking
 * - 其他 provider → 用 OpenAI 兼容 API (/v1/chat/completions)
 *
 * 为什么？qwen3.5 等模型在 Ollama 的 OpenAI 兼容 API 下默认开启 thinking 模式，
 * 会把 token 花在 reasoning 上导致 content 为空。Ollama native API 支持 think:false。
 */

import type { ClawBuddyConfig } from "../config/types.js";
import type { ChatCompletionRequest } from "../proxy/filter.js";
import { getDb } from "../store/db.js";

// ─── Cheap model call abstraction ──────────────────────────────

/**
 * 调用 cheap model，自动适配 Ollama native API 或 OpenAI 兼容 API
 */
async function callCheapModel(
  config: ClawBuddyConfig,
  prompt: string,
  maxTokens: number,
): Promise<string | null> {
  const isOllama = config.cheap_api.provider === "ollama"
    || config.cheap_api.base_url.includes("localhost:11434")
    || config.cheap_api.base_url.includes("127.0.0.1:11434");

  if (isOllama) {
    return callOllamaNative(config, prompt, maxTokens);
  }
  return callOpenAICompat(config, prompt, maxTokens);
}

/**
 * Ollama native API: /api/chat，支持 think:false
 */
async function callOllamaNative(
  config: ClawBuddyConfig,
  prompt: string,
  maxTokens: number,
): Promise<string | null> {
  // 从 base_url 推导 Ollama host（去掉 /v1 后缀）
  const ollamaHost = config.cheap_api.base_url.replace(/\/v1\/?$/, "");

  const response = await fetch(`${ollamaHost}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.cheap_api.model,
      messages: [{ role: "user", content: prompt }],
      stream: false,
      think: false,
      options: { num_predict: maxTokens },
    }),
  });

  if (!response.ok) {
    console.error(`[labeler] Ollama error: ${response.status}`);
    return null;
  }

  const data = await response.json() as any;
  return data.message?.content?.trim() || null;
}

/**
 * OpenAI 兼容 API: /v1/chat/completions
 */
async function callOpenAICompat(
  config: ClawBuddyConfig,
  prompt: string,
  maxTokens: number,
): Promise<string | null> {
  const response = await fetch(`${config.cheap_api.base_url}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.cheap_api.api_key}`,
    },
    body: JSON.stringify({
      model: config.cheap_api.model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxTokens,
      temperature: 0.3,
    }),
  });

  if (!response.ok) {
    console.error(`[labeler] cheap model error: ${response.status}`);
    return null;
  }

  const data = await response.json() as any;
  return data.choices?.[0]?.message?.content?.trim() || null;
}

// ─── Classify single request (real-time) ──────────────────────

/**
 * 给单个请求实时打标签（在请求进来时同步调用，用于路由决策）。
 *
 * 区别于 labelTask()（给整个 session 事后打标签），这个函数：
 * - 输入是单个 ChatCompletionRequest
 * - 在请求被转发之前调用
 * - 失败时返回 "unlabeled"（不阻塞请求）
 */
export async function classifyRequestLabel(
  body: ChatCompletionRequest,
  config: ClawBuddyConfig,
): Promise<string> {
  // Extract user text from the last user message
  const userText = extractLastUserText(body.messages);
  if (!userText || userText.length < 5) {
    return "unlabeled";
  }

  // Skip OpenClaw internal messages that look like user tasks but aren't
  if (isOpenClawInternalMessage(userText)) {
    console.log("[labeler] skipping OpenClaw internal message");
    return "unlabeled";
  }

  // Get existing labels for context — prefer reusing
  const db = getDb();
  const existingLabels = db
    .prepare("SELECT label, task_count FROM task_types ORDER BY task_count DESC LIMIT 50")
    .all() as { label: string; task_count: number }[];

  const labelList =
    existingLabels.length > 0
      ? `已有分类: ${existingLabels.map((l) => `"${l.label}" (${l.task_count}次)`).join(", ")}`
      : "暂无已有分类，请创建新分类。";

  const prompt = `你是一个任务分类助手。根据以下用户发给 AI agent 的指令，给这个任务打一个简短的中文标签（2-6个字）。

${labelList}

规则：
1. 尽量复用已有分类，不要创建过于细分的新标签（例如"讽刺诗创作"应归入"诗歌创作"）
2. 只有和已有分类明显不同的任务才创建新标签
3. 如果用户意图模糊无法判断，输出"unlabeled"
4. 只输出标签文本，不要其他内容

用户指令:
${userText.slice(0, 500)}

标签:`;

  try {
    const result = await callCheapModel(config, prompt, 50);
    const label = result?.trim();
    if (label && label.length > 0 && label.length <= 20) {
      const cleaned = label.replace(/^["'""]+|["'""。.]+$/g, "");
      // 模型输出"未明确"、"不确定"等模糊标签时，fallback 到 unlabeled
      if (FUZZY_LABELS.has(cleaned)) {
        console.log(`[labeler] model returned fuzzy label "${cleaned}", using unlabeled`);
        return "unlabeled";
      }
      console.log(`[labeler] classified as "${cleaned}"`);
      return cleaned;
    }
    console.log("[labeler] classification returned empty/invalid, using unlabeled");
    return "unlabeled";
  } catch (err) {
    console.error("[labeler] error calling cheap model:", err);
    return "unlabeled";
  }
}

/**
 * 从 messages 数组中提取最后一条 user message 的纯文本
 */
function extractLastUserText(messages: ChatCompletionRequest["messages"]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      const content = messages[i].content;
      const raw = typeof content === "string"
        ? content
        : (content as any[])
            ?.filter((p: any) => p.type === "text" && p.text)
            .map((p: any) => p.text)
            .join(" ") || "";
      return extractUserText(raw);
    }
  }
  return "";
}

// ─── Label task (legacy — for CLI export/batch relabeling) ────

/**
 * Call cheap model to label a task based on its request chain
 */
export async function labelTask(
  requests: unknown[],
  config: ClawBuddyConfig,
): Promise<string> {
  // Get existing labels for context
  const db = getDb();
  const existingLabels = db
    .prepare("SELECT label, task_count FROM task_types ORDER BY task_count DESC LIMIT 50")
    .all() as { label: string; task_count: number }[];

  const labelList =
    existingLabels.length > 0
      ? `已有分类: ${existingLabels.map((l) => `"${l.label}" (${l.task_count}次)`).join(", ")}`
      : "暂无已有分类，请创建新分类。";

  // Extract conversation summary from requests
  const summary = summarizeRequests(requests);

  const prompt = `你是一个任务分类助手。根据以下 AI agent 的对话记录，给这个任务打一个简短的中文标签（2-6个字）。

${labelList}

优先复用已有分类。如果没有合适的，创建新分类。只输出标签文本，不要其他内容。

对话摘要:
${summary}

标签:`;

  try {
    const result = await callCheapModel(config, prompt, 50);
    const label = result?.trim();
    if (label && label.length > 0 && label.length <= 20) {
      // 去掉引号、句号等常见干扰
      return label.replace(/^["'""]+|["'""。.]+$/g, "");
    }
    return "unlabeled";
  } catch (err) {
    console.error("[labeler] error calling cheap model:", err);
    return "unlabeled";
  }
}

// ─── Helpers ───────────────────────────────────────────────────

/**
 * 检测是否是 OpenClaw 内部生成的 user message（不是真正的用户指令）。
 *
 * 已知的内部 message 类型：
 * - Session startup: "/new 或 /reset 触发的初始化消息"
 * - Filename slug generation: "generate a short 1-2 word filename slug"
 * - Auto-generated tool result messages
 */
const OPENCLAW_INTERNAL_PATTERNS = [
  /^A new session was started via\b/i,                    // session startup
  /\bgenerate a short \d+-\d+ word filename slug\b/i,     // filename generation
  /^Execute your Session Startup sequence/i,              // session startup variant
];

/** 模型输出这些"模糊标签"时，说明它不确定，应 fallback 到 unlabeled */
const FUZZY_LABELS = new Set([
  "未明确", "不确定", "未知", "其他", "未分类", "不明", "无法分类",
  "unknown", "unlabeled", "other", "unclear",
]);

function isOpenClawInternalMessage(text: string): boolean {
  return OPENCLAW_INTERNAL_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * 从 user message 中提取纯用户文本，去掉 OpenClaw 注入的 metadata。
 *
 * OpenClaw 的 user message 格式：
 * ```
 * Sender (untrusted metadata):
 * ```json
 * {"label": "openclaw-control-ui", "id": "openclaw-control-ui"}
 * ```
 *
 * [Tue 2026-03-17 10:07 GMT+8] 实际用户消息在这里
 * ```
 *
 * 需要去掉 Sender metadata 块和时间戳前缀，只保留真正的用户意图。
 */
function extractUserText(content: string): string {
  // 去掉 Sender metadata 块：从 "Sender (untrusted metadata):" 到 json 代码块结束
  // JSON 块可能是多行的（带缩进和换行），所以用 [\s\S]*? 匹配
  let text = content.replace(
    /Sender\s*\(untrusted metadata\)\s*:\s*```json\s*\{[\s\S]*?\}\s*```\s*/gi,
    "",
  );
  // 去掉时间戳前缀：[Mon 2026-03-17 10:07 GMT+8]
  text = text.replace(/^\s*\[[A-Za-z]{3}\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+GMT[+-]\d+\]\s*/gm, "");
  return text.trim();
}

/**
 * Summarize request chain for labeling
 */
function summarizeRequests(requests: unknown[]): string {
  const parts: string[] = [];
  for (const req of requests.slice(0, 5)) {
    const r = req as any;
    try {
      const messages = JSON.parse(r.request_body);
      // Get the last user message
      const userMsgs = messages.filter((m: any) => m.role === "user");
      const lastUser = userMsgs[userMsgs.length - 1];
      if (lastUser) {
        const rawContent =
          typeof lastUser.content === "string"
            ? lastUser.content
            : lastUser.content
                ?.filter((p: any) => p.type === "text" && p.text)
                .map((p: any) => p.text)
                .join(" ") || "";
        const cleaned = extractUserText(rawContent);
        if (cleaned) {
          parts.push(`用户: ${cleaned.slice(0, 200)}`);
        }
      }

      // Get assistant response summary
      if (r.response_body) {
        const resp = JSON.parse(r.response_body);
        if (resp.content) {
          parts.push(`助手: ${resp.content.slice(0, 200)}`);
        }
        if (resp.tool_calls) {
          const toolNames = resp.tool_calls.map((tc: any) => tc.function?.name).filter(Boolean);
          if (toolNames.length > 0) {
            parts.push(`工具调用: ${toolNames.join(", ")}`);
          }
        }
      }
    } catch {
      // Skip malformed entries
    }
  }
  return parts.join("\n") || "无法解析对话内容";
}

// ─── Merge similar labels ──────────────────────────────────────

/**
 * Merge similar labels (called periodically)
 */
export async function mergeSimilarLabels(config: ClawBuddyConfig): Promise<void> {
  const db = getDb();
  const labels = db
    .prepare("SELECT label, task_count FROM task_types ORDER BY task_count DESC")
    .all() as { label: string; task_count: number }[];

  if (labels.length < 5) return; // Not enough labels to merge

  const prompt = `以下是一些任务分类标签及其使用频次:
${labels.map((l) => `- "${l.label}" (${l.task_count}次)`).join("\n")}

请找出可以合并的相似标签，输出 JSON 数组，格式:
[{"merge": ["标签A", "标签B"], "into": "合并后的标签"}]

如果没有需要合并的，输出空数组 []。只输出 JSON，不要其他内容。`;

  try {
    const content = await callCheapModel(config, prompt, 500);
    if (!content) return;

    const merges = JSON.parse(content);
    if (!Array.isArray(merges)) return;

    for (const merge of merges) {
      if (!merge.merge || !merge.into || !Array.isArray(merge.merge)) continue;
      const toMerge = merge.merge.filter((l: string) => l !== merge.into);
      for (const oldLabel of toMerge) {
        // Update tasks
        db.prepare("UPDATE tasks SET task_label = ? WHERE task_label = ?").run(merge.into, oldLabel);
        // Transfer counts
        const old = db.prepare("SELECT task_count FROM task_types WHERE label = ?").get(oldLabel) as any;
        if (old) {
          db.prepare(
            "UPDATE task_types SET task_count = task_count + ? WHERE label = ?",
          ).run(old.task_count, merge.into);
          db.prepare("DELETE FROM task_types WHERE label = ?").run(oldLabel);
        }
      }
    }
  } catch {
    // Silently ignore merge failures
  }
}
