/**
 * trace-compress.ts — Compress task traces for LLM prompts
 *
 * 问题：OpenClaw 的 system prompt 动辄 2-3 万字符（包含工具定义、技能列表等），
 * 直接 JSON.stringify 再 slice 后，用户的实际指令和 assistant 的响应
 * 全部被截掉，primary model 只看到 system prompt 碎片，无法判断任务内容。
 *
 * 解决：遍历 messages，把 system prompt 截短为前 500 字 + 提示，其余角色保留完整内容。
 */

export function compressTrace(taskTrace: any[], maxLen: number = 12000): string {
  const compressed = taskTrace.map((req) => {
    const copy = { ...req };
    try {
      const messages = JSON.parse(req.request_body);
      const compressedMessages = messages.map((m: any) => {
        if (m.role === "system" && typeof m.content === "string" && m.content.length > 600) {
          return { ...m, content: m.content.slice(0, 500) + "\n...[system prompt truncated]..." };
        }
        return m;
      });
      copy.request_body = JSON.stringify(compressedMessages);
    } catch {
      // If parsing fails, keep original
    }
    return copy;
  });
  return JSON.stringify(compressed, null, 2).slice(0, maxLen);
}
