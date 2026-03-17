/**
 * evidence.ts — Evidence pool management and new pattern detection
 */

import { getDb } from "../store/db.js";
import type { ClawBuddyConfig } from "../config/types.js";

/**
 * Check if new tasks have introduced novel patterns for a label.
 * This triggers re-validation when new evidence arrives.
 */
export async function detectNewEvidence(
  label: string,
  config: ClawBuddyConfig,
): Promise<{ hasNewEvidence: boolean; reason?: string }> {
  const db = getDb();

  // Get the last evidence check time
  const taskType = db
    .prepare("SELECT last_evidence_at, updated_at FROM task_types WHERE label = ?")
    .get(label) as any;

  if (!taskType) return { hasNewEvidence: false };

  // Get tasks added since last evidence check
  const newTasks = db
    .prepare("SELECT * FROM tasks WHERE task_label = ? AND created_at > ? ORDER BY created_at")
    .all(label, taskType.last_evidence_at || "1970-01-01") as any[];

  if (newTasks.length === 0) return { hasNewEvidence: false };

  // Get existing tasks (the evidence pool)
  const existingTasks = db
    .prepare("SELECT * FROM tasks WHERE task_label = ? AND created_at <= ? ORDER BY created_at")
    .all(label, taskType.last_evidence_at || new Date().toISOString()) as any[];

  if (existingTasks.length === 0) {
    return { hasNewEvidence: true, reason: "First tasks in evidence pool" };
  }

  // Compare tool usage patterns
  const existingToolPatterns = extractToolPatterns(existingTasks);
  const newToolPatterns = extractToolPatterns(newTasks);

  // Check for novel tool combinations or sequences
  const novelPatterns = newToolPatterns.filter(
    (p) => !existingToolPatterns.some((ep) => ep === p),
  );

  if (novelPatterns.length > 0) {
    return {
      hasNewEvidence: true,
      reason: `New tool patterns detected: ${novelPatterns.slice(0, 3).join(", ")}`,
    };
  }

  // Check for significantly different message lengths (different approach)
  const existingAvgLen = avgRequestLength(existingTasks);
  const newAvgLen = avgRequestLength(newTasks);
  if (Math.abs(newAvgLen - existingAvgLen) > existingAvgLen * 0.5) {
    return {
      hasNewEvidence: true,
      reason: `Significantly different approach detected (avg length: ${existingAvgLen} → ${newAvgLen})`,
    };
  }

  return { hasNewEvidence: false };
}

/**
 * Extract tool usage patterns from tasks
 */
function extractToolPatterns(tasks: any[]): string[] {
  const patterns: string[] = [];

  for (const task of tasks) {
    try {
      const requests = JSON.parse(task.requests);
      const toolSequence: string[] = [];

      for (const req of requests) {
        try {
          const response = JSON.parse(req.response_body);
          if (response.tool_calls) {
            for (const tc of response.tool_calls) {
              const name = tc.function?.name;
              if (name) toolSequence.push(name);
            }
          }
        } catch {
          // Skip
        }
      }

      if (toolSequence.length > 0) {
        patterns.push(toolSequence.join(" → "));
      }
    } catch {
      // Skip
    }
  }

  return patterns;
}

/**
 * Calculate average request chain length
 */
function avgRequestLength(tasks: any[]): number {
  if (tasks.length === 0) return 0;
  let total = 0;
  for (const task of tasks) {
    try {
      const requests = JSON.parse(task.requests);
      total += requests.length;
    } catch {
      // Skip
    }
  }
  return total / tasks.length;
}

/**
 * Update the last evidence timestamp for a label
 */
export function markEvidenceChecked(label: string) {
  const db = getDb();
  db.prepare("UPDATE task_types SET last_evidence_at = ?, updated_at = ? WHERE label = ?").run(
    new Date().toISOString(),
    new Date().toISOString(),
    label,
  );
}
