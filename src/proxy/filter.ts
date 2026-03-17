/**
 * filter.ts — Classify incoming requests by type
 *
 * OpenClaw 的所有 LLM 调用都走同一个 provider/baseUrl，有以下场景：
 *
 * ┌─────────────────┬──────────────────────────────────────────────┬──────────────────────────┐
 * │ 类型             │ system prompt 特征                           │ user message 特征         │
 * ├─────────────────┼──────────────────────────────────────────────┼──────────────────────────┤
 * │ 任务执行 (task)   │ "You are a personal assistant running..."   │ 正常用户对话              │
 * │ Compaction      │ "You are a context summarization assistant." │ 包含 <conversation> 标签  │
 * │ Heartbeat       │ 同任务执行（完整 agent prompt）                │ 匹配 heartbeat prompt     │
 * │ Tool-level call │ ❌ 无 system prompt                          │ 图片/PDF/TTS/probe 等    │
 * └─────────────────┴──────────────────────────────────────────────┴──────────────────────────┘
 *
 * Tool-level calls 包括：
 *   - Image tool      (src/agents/tools/image-tool.ts)      — vision 模型处理图片
 *   - PDF tool        (src/agents/tools/pdf-tool.ts)        — vision 模型处理 PDF 页面
 *   - Model probe     (src/agents/model-scan.ts)            — 启动时探测模型能力
 *   - TTS             (src/tts/tts-core.ts)                 — 文本转语音
 *   - Media analysis  (src/media-understanding/providers/)  — 媒体内容理解
 *
 * 识别策略：
 *   1. 有 system prompt → 匹配已知前缀常量（compaction / agent）
 *   2. agent prompt + heartbeat user message → heartbeat
 *   3. 无 system prompt → tool_call（OpenClaw 内部工具级调用）
 *   4. 有 system prompt 但不匹配已知前缀 → unknown_system（保守透传）
 *
 * 只有 "task" 类型进入 clawbuddy 的收集/路由流程，其余全部透明 passthrough。
 */

export interface ChatMessage {
  role: string;
  content: string | Array<{ type: string; text?: string; [key: string]: unknown }>;
  name?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
}

export interface ChatCompletionRequest {
  model?: string;
  messages: ChatMessage[];
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
  tools?: unknown[];
  tool_choice?: unknown;
  [key: string]: unknown;
}

// ─── Constants from OpenClaw / pi-coding-agent source ──────────

/** pi-coding-agent SDK 内置的 compaction system prompt 开头 */
const COMPACTION_SYSTEM_PREFIX = "You are a context summarization assistant.";

/** OpenClaw agent system prompt 开头（src/agents/system-prompt.ts line 423） */
const AGENT_SYSTEM_PREFIX = "You are a personal assistant running inside OpenClaw.";

/** OpenClaw heartbeat 默认 prompt 的关键片段（src/auto-reply/heartbeat.ts） */
const HEARTBEAT_SIGNATURES = [
  "heartbeat.md",       // 默认 prompt 里提到 HEARTBEAT.md
  "heartbeat_ok",       // 默认 prompt 里提到 reply HEARTBEAT_OK
];

// ─── Helpers ───────────────────────────────────────────────────

function getMessageText(msg: ChatMessage): string {
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text!)
      .join(" ");
  }
  return "";
}

function hasSystemPrompt(messages: ChatMessage[]): boolean {
  return messages.some((m) => m.role === "system");
}

function getSystemPromptPrefix(messages: ChatMessage[]): string {
  const systemMsg = messages.find((m) => m.role === "system");
  if (!systemMsg) return "";
  return getMessageText(systemMsg).trimStart().slice(0, 200);
}

function getLastUserMessage(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      return getMessageText(messages[i]);
    }
  }
  return "";
}

// ─── Classification ────────────────────────────────────────────

/**
 * 请求类型枚举：
 * - task:           用户任务执行，进入 clawbuddy 收集/路由流程
 * - heartbeat:      OpenClaw 心跳检测，透传
 * - compaction:     SDK 上下文压缩，透传
 * - tool_call:      OpenClaw 内部工具级 LLM 调用（无 system prompt），透传
 * - unknown_system: 有 system prompt 但不匹配已知前缀，保守透传
 */
export type RequestClassification = "task" | "heartbeat" | "compaction" | "tool_call" | "unknown_system";

/**
 * 判定请求类型。
 *
 * 调用时机: proxy 收到每个 POST /v1/chat/completions 时，路由之前。
 *
 * 判断顺序:
 *   1. 空消息 → "unknown_system"
 *   2. 无 system prompt → "tool_call"
 *      (image-tool, pdf-tool, model-scan, tts, media-understanding 都走这条路)
 *   3. system prompt 以 compaction 常量开头 → "compaction"
 *   4. system prompt 以 agent 常量开头:
 *      a. 最后一条 user message 匹配 heartbeat 模式 → "heartbeat"
 *      b. 否则 → "task"
 *   5. 都不匹配 → "unknown_system"（保守透传）
 */
export function classifyRequest(body: ChatCompletionRequest): RequestClassification {
  if (!body.messages || body.messages.length === 0) return "unknown_system";

  // 无 system prompt → OpenClaw 内部工具级调用
  // 包括: image-tool, pdf-tool, model-scan/probe, tts, media-understanding
  // 这些调用直接用 complete()/completeSimple()，不设 system prompt
  if (!hasSystemPrompt(body.messages)) {
    return "tool_call";
  }

  const prefix = getSystemPromptPrefix(body.messages);

  // Compaction: SDK 内部的固定 system prompt
  if (prefix.startsWith(COMPACTION_SYSTEM_PREFIX)) {
    return "compaction";
  }

  // Agent prompt: OpenClaw 的标准 system prompt
  if (prefix.startsWith(AGENT_SYSTEM_PREFIX)) {
    // 检查是不是 heartbeat
    const lastUser = getLastUserMessage(body.messages).toLowerCase();
    const isHeartbeat = HEARTBEAT_SIGNATURES.some((sig) => lastUser.includes(sig));
    return isHeartbeat ? "heartbeat" : "task";
  }

  // 有 system prompt 但不匹配已知前缀 — 可能是自定义 extension、subagent 等
  return "unknown_system";
}

/**
 * 是否应跳过 clawbuddy 处理流程
 */
export function isSystemLevelRequest(body: ChatCompletionRequest): boolean {
  return classifyRequest(body) !== "task";
}

/**
 * Extract the last user message from a request
 */
export function extractUserInstruction(body: ChatCompletionRequest): string | null {
  const text = getLastUserMessage(body.messages);
  return text || null;
}
