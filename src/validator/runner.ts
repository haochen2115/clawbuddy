/**
 * runner.ts — Run cheap model in mock sandbox
 */

import type { ClawBuddyConfig } from "../config/types.js";
import type { MockRun } from "./sandbox.js";
import { saveExecutionLog } from "./sandbox.js";

interface ExecutionStep {
  role: string;
  content: string | null;
  tool_calls?: any[];
  tool_results?: any[];
}

/**
 * Run the cheap model against the same user instruction in the mock workspace.
 * This simulates a simplified agent loop: the cheap model gets the same task,
 * makes tool calls, and we execute them in the sandbox.
 */
export async function runCheapModelInSandbox(
  userInstruction: string,
  systemPrompt: string,
  mockRun: MockRun,
  config: ClawBuddyConfig,
  options: {
    maxTurns?: number;
    skills?: string[];
  } = {},
): Promise<{
  success: boolean;
  executionLog: ExecutionStep[];
  error?: string;
}> {
  const maxTurns = options.maxTurns || 10;
  const executionLog: ExecutionStep[] = [];

  // Build system prompt with workspace context
  let fullSystemPrompt = systemPrompt;
  if (options.skills && options.skills.length > 0) {
    fullSystemPrompt += "\n\n# 补充技能\n" + options.skills.join("\n\n");
  }
  fullSystemPrompt += `\n\n工作目录: ${mockRun.workspaceDir}`;

  const messages: any[] = [
    { role: "system", content: fullSystemPrompt },
    { role: "user", content: userInstruction },
  ];

  // Simple tools for file operations in sandbox
  const tools = [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a file from the workspace",
        parameters: {
          type: "object",
          properties: { path: { type: "string", description: "File path relative to workspace" } },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "write_file",
        description: "Write content to a file in the workspace",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "File path relative to workspace" },
            content: { type: "string", description: "File content" },
          },
          required: ["path", "content"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "list_files",
        description: "List files in a directory",
        parameters: {
          type: "object",
          properties: { path: { type: "string", description: "Directory path relative to workspace" } },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_command",
        description: "Run a shell command in the workspace",
        parameters: {
          type: "object",
          properties: { command: { type: "string", description: "Shell command to run" } },
          required: ["command"],
        },
      },
    },
  ];

  try {
    for (let turn = 0; turn < maxTurns; turn++) {
      const response = await fetch(`${config.cheap_api.base_url}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.cheap_api.api_key}`,
        },
        body: JSON.stringify({
          model: config.cheap_api.model,
          messages,
          tools,
          max_tokens: 4096,
          temperature: 0.1,
        }),
      });

      if (!response.ok) {
        const errText = await response.text();
        return {
          success: false,
          executionLog,
          error: `Cheap model error: ${response.status} ${errText}`,
        };
      }

      const data = await response.json() as any;
      const choice = data.choices?.[0];
      if (!choice) break;

      const assistantMsg = choice.message;
      messages.push(assistantMsg);
      executionLog.push({
        role: "assistant",
        content: assistantMsg.content,
        tool_calls: assistantMsg.tool_calls,
      });

      // If no tool calls, the model is done
      if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
        break;
      }

      // Execute tool calls in sandbox
      for (const tc of assistantMsg.tool_calls) {
        const result = await executeTool(tc, mockRun);
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: result,
        });
        executionLog.push({
          role: "tool",
          content: result,
          tool_results: [{ id: tc.id, result }],
        });
      }

      // Check finish reason
      if (choice.finish_reason === "stop") break;
    }

    saveExecutionLog(mockRun, executionLog);
    return { success: true, executionLog };
  } catch (err: any) {
    saveExecutionLog(mockRun, executionLog);
    return { success: false, executionLog, error: err.message };
  }
}

/**
 * Execute a tool call within the sandbox
 */
async function executeTool(toolCall: any, mockRun: MockRun): Promise<string> {
  const { execSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const path = await import("node:path");

  const fnName = toolCall.function?.name;
  let args: any;
  try {
    args = JSON.parse(toolCall.function?.arguments || "{}");
  } catch {
    return "Error: Invalid JSON arguments";
  }

  const resolvePath = (p: string) => {
    const resolved = path.resolve(mockRun.workspaceDir, p);
    // Security: ensure path stays within workspace
    if (!resolved.startsWith(mockRun.workspaceDir)) {
      throw new Error("Path escape attempt blocked");
    }
    return resolved;
  };

  try {
    switch (fnName) {
      case "read_file": {
        const fullPath = resolvePath(args.path);
        return fs.readFileSync(fullPath, "utf-8");
      }
      case "write_file": {
        const fullPath = resolvePath(args.path);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, args.content);
        return "File written successfully";
      }
      case "list_files": {
        const fullPath = resolvePath(args.path || ".");
        const entries = fs.readdirSync(fullPath, { withFileTypes: true });
        return entries
          .map((e) => `${e.isDirectory() ? "[dir] " : ""}${e.name}`)
          .join("\n");
      }
      case "run_command": {
        const result = execSync(args.command, {
          cwd: mockRun.workspaceDir,
          timeout: 15_000,
          encoding: "utf-8",
          env: { ...process.env, HOME: mockRun.workspaceDir },
        });
        return result.slice(0, 5000); // Truncate large outputs
      }
      default:
        return `Unknown tool: ${fnName}`;
    }
  } catch (err: any) {
    return `Error: ${err.message}`;
  }
}
