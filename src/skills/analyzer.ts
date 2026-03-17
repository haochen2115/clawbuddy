/**
 * analyzer.ts — Analyze failure patterns across tasks
 */

import { getDb } from "../store/db.js";

export interface FailureAnalysis {
  label: string;
  failedCount: number;
  commonPatterns: string[];
  failedTraces: any[];
  successTraces: any[];
}

/**
 * Analyze failure patterns for a task label
 */
export function analyzeFailures(label: string): FailureAnalysis {
  const db = getDb();

  // Get failed validations
  const failures = db
    .prepare(
      "SELECT * FROM validations WHERE task_label = ? AND result = 'fail' ORDER BY timestamp DESC LIMIT 10",
    )
    .all(label) as any[];

  // Get successful traces (from original tasks)
  const successTasks = db
    .prepare("SELECT * FROM tasks WHERE task_label = ? ORDER BY created_at DESC LIMIT 5")
    .all(label) as any[];

  // Extract common failure reasons
  const reasons = failures.map((f) => f.reason).filter(Boolean);
  const commonPatterns = findCommonPatterns(reasons);

  return {
    label,
    failedCount: failures.length,
    commonPatterns,
    failedTraces: failures,
    successTraces: successTasks,
  };
}

/**
 * Find common patterns in failure reasons
 */
function findCommonPatterns(reasons: string[]): string[] {
  if (reasons.length === 0) return [];

  // Simple word frequency analysis
  const wordCounts = new Map<string, number>();
  for (const reason of reasons) {
    const words = reason.toLowerCase().split(/\s+/);
    const seen = new Set<string>();
    for (const word of words) {
      if (word.length > 3 && !seen.has(word)) {
        seen.add(word);
        wordCounts.set(word, (wordCounts.get(word) || 0) + 1);
      }
    }
  }

  // Words that appear in majority of reasons
  const threshold = Math.max(2, reasons.length * 0.5);
  return [...wordCounts.entries()]
    .filter(([, count]) => count >= threshold)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([word]) => word);
}
