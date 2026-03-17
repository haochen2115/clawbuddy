/**
 * judge.ts — Primary model judges cheap model's execution
 */

import type { ClawBuddyConfig } from "../config/types.js";
import { callPrimaryModel } from "./primary-call.js";
import { compressTrace } from "./trace-compress.js";

export interface JudgeVerdict {
  result: "pass" | "fail" | "not_mockable";
  reason: string;
  details?: string;
}

/**
 * Call primary model to judge the cheap model's execution against the original
 */
export async function judgeExecution(
  originalTrace: unknown[],
  cheapExecutionLog: unknown[],
  workspaceState: string,
  config: ClawBuddyConfig,
): Promise<JudgeVerdict> {
  const originalStr = compressTrace(originalTrace as any[], 8000);
  const cheapStr = JSON.stringify(cheapExecutionLog, null, 2).slice(0, 8000);
  const wsState = workspaceState.slice(0, 4000);

  const prompt = `你是一个 AI agent 执行质量评审官。请比较以下两个执行记录，判断"小模型"是否成功完成了与"大模型"相同的任务。

## 大模型执行记录（参考答案）
${originalStr}

## 小模型执行记录（待评审）
${cheapStr}

## 小模型执行后的工作区状态
${wsState}

请评审：
1. 小模型是否理解了任务意图？
2. 最终结果是否等价（不要求完全相同，但核心功能和输出要一致）？
3. 是否有遗漏的关键步骤？

请以 JSON 格式输出：
{
  "result": "pass" 或 "fail",
  "reason": "简短说明原因",
  "details": "详细分析（可选）"
}

只输出 JSON。`;

  try {
    const content = await callPrimaryModel(config, prompt, 2048, 0.1);
    if (!content) {
      return { result: "fail", reason: "Empty or error response from primary model" };
    }

    const jsonStr = content.replace(/^```json?\s*\n?/, "").replace(/\n?```\s*$/, "");
    const parsed = JSON.parse(jsonStr);

    return {
      result: parsed.result === "pass" ? "pass" : "fail",
      reason: parsed.reason || "No reason given",
      details: parsed.details,
    };
  } catch (err: any) {
    return { result: "fail", reason: `Judge error: ${err.message}` };
  }
}
