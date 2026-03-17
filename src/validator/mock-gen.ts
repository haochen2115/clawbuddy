/**
 * mock-gen.ts — Generate mock setup script via primary model
 */

import fs from "node:fs";
import type { ClawBuddyConfig } from "../config/types.js";
import { callPrimaryModel } from "./primary-call.js";
import { compressTrace } from "./trace-compress.js";

export interface MockGenResult {
  mockable: boolean;
  reason?: string;
  setupScript?: string;
}

/**
 * Call the primary model to generate a mock setup script
 */
export async function generateMockSetup(
  taskTrace: unknown[],
  config: ClawBuddyConfig,
): Promise<MockGenResult> {
  const traceStr = compressTrace(taskTrace as any[]);

  const prompt = `以下是一个 AI agent 完成任务的完整执行记录：

${traceStr}

请分析：
1. 这个任务是否适合在 mock 环境中验证？如果不适合（例如严重依赖无法模拟的外部状态、网络 API 等），请说明原因。
2. 如果适合，请生成一个 bash 脚本，在 $MOCK_WORKSPACE 目录下还原出任务开始前的初始环境。
   包括：需要的文件/目录结构、文件内容、必要的环境变量等。
   如果某些外部依赖无法还原（如特定 API），请用注释标明。

请以 JSON 格式回答：
{
  "mockable": true/false,
  "reason": "原因说明",
  "setup_script": "#!/bin/bash\\n..."
}

只输出 JSON，不要其他内容。`;

  try {
    const content = await callPrimaryModel(config, prompt, 4096, 0.2);
    if (!content) {
      return { mockable: false, reason: "Empty or error response from primary model" };
    }

    // Parse JSON from response (handle markdown code blocks)
    const jsonStr = content.replace(/^```json?\s*\n?/, "").replace(/\n?```\s*$/, "");
    const parsed = JSON.parse(jsonStr);

    return {
      mockable: parsed.mockable === true,
      reason: parsed.reason || "",
      setupScript: parsed.setup_script || undefined,
    };
  } catch (err: any) {
    console.error("[mock-gen] error:", err);
    return { mockable: false, reason: `Error: ${err.message}` };
  }
}

/**
 * Write setup script to disk
 */
export function writeSetupScript(scriptPath: string, script: string) {
  fs.writeFileSync(scriptPath, script, { mode: 0o755 });
}
