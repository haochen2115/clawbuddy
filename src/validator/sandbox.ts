/**
 * sandbox.ts — Mock workspace creation and management
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";

const MOCK_BASE_DIR = path.join(os.homedir(), ".clawbuddy", "mock");

export interface MockRun {
  runId: string;
  runDir: string;
  workspaceDir: string;
  setupScript: string;
  executionLogDir: string;
}

/**
 * Create a new mock run directory
 */
export function createMockRun(taskLabel: string): MockRun {
  const runId = `run_${Date.now()}_${taskLabel.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, "_")}`;
  const runDir = path.join(MOCK_BASE_DIR, runId);
  const workspaceDir = path.join(runDir, "workspace");
  const executionLogDir = path.join(runDir, "execution_log");

  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(executionLogDir, { recursive: true });

  return {
    runId,
    runDir,
    workspaceDir,
    setupScript: path.join(runDir, "setup.sh"),
    executionLogDir,
  };
}

/**
 * Execute the setup script to initialize the mock environment
 */
export function executeSetupScript(mockRun: MockRun): { success: boolean; error?: string } {
  if (!fs.existsSync(mockRun.setupScript)) {
    return { success: false, error: "Setup script not found" };
  }

  try {
    // Make executable
    fs.chmodSync(mockRun.setupScript, 0o755);

    // Run with workspace dir as both CWD and env var
    execSync(`bash "${mockRun.setupScript}"`, {
      cwd: mockRun.workspaceDir,
      env: {
        ...process.env,
        MOCK_WORKSPACE: mockRun.workspaceDir,
      },
      timeout: 30_000, // 30 seconds max
      stdio: "pipe",
    });

    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Setup script failed",
    };
  }
}

/**
 * Save verdict to the mock run directory
 */
export function saveVerdict(
  mockRun: MockRun,
  verdict: {
    result: "pass" | "fail" | "not_mockable";
    reason: string;
    details?: unknown;
  },
) {
  fs.writeFileSync(
    path.join(mockRun.runDir, "verdict.json"),
    JSON.stringify(verdict, null, 2),
  );
}

/**
 * Save execution log
 */
export function saveExecutionLog(mockRun: MockRun, log: unknown[]) {
  fs.writeFileSync(
    path.join(mockRun.executionLogDir, "execution.json"),
    JSON.stringify(log, null, 2),
  );
}

/**
 * Clean up old mock runs, keeping the most recent N
 */
export function cleanupOldRuns(keepCount: number = 50) {
  if (!fs.existsSync(MOCK_BASE_DIR)) return;

  const entries = fs
    .readdirSync(MOCK_BASE_DIR)
    .filter((e) => e.startsWith("run_"))
    .map((e) => ({
      name: e,
      path: path.join(MOCK_BASE_DIR, e),
      mtime: fs.statSync(path.join(MOCK_BASE_DIR, e)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const entry of entries.slice(keepCount)) {
    fs.rmSync(entry.path, { recursive: true, force: true });
  }
}

/**
 * Get workspace state after execution (for judging)
 */
export function getWorkspaceState(workspaceDir: string): string {
  try {
    const result = execSync(
      `find "${workspaceDir}" -type f | head -100 | while read f; do echo "=== $f ==="; head -50 "$f" 2>/dev/null; done`,
      { timeout: 10_000, encoding: "utf-8" },
    );
    return result;
  } catch {
    return "(unable to read workspace state)";
  }
}
