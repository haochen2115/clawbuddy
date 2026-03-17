/**
 * scheduler.ts — Async validation scheduling
 */

import { getDb } from "../store/db.js";
import type { ClawBuddyConfig } from "../config/types.js";
import { createMockRun, executeSetupScript, saveVerdict, getWorkspaceState } from "./sandbox.js";
import { generateMockSetup, writeSetupScript } from "./mock-gen.js";
import { runCheapModelInSandbox } from "./runner.js";
import { judgeExecution } from "./judge.js";
import { extractUserInstruction } from "../proxy/filter.js";
import { generateSkillForLabel } from "../skills/generator.js";

let schedulerTimer: NodeJS.Timeout | null = null;
let isRunning = false;

/**
 * Start the validation scheduler
 */
export function startScheduler(config: ClawBuddyConfig) {
  if (config.mode !== "mode2") return;

  // Check every 5 minutes
  schedulerTimer = setInterval(() => {
    if (!isRunning) {
      runScheduledValidations(config).catch((err) =>
        console.error("[scheduler] error:", err),
      );
    }
  }, 5 * 60 * 1000);

  console.log("[scheduler] started (checking every 5 minutes)");
}

export function stopScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
    console.log("[scheduler] stopped");
  }
}

/**
 * Run validations for eligible task labels
 */
export async function runScheduledValidations(config: ClawBuddyConfig) {
  isRunning = true;
  try {
    const db = getDb();

    // Find task labels ready for validation:
    // - In 'collecting' phase
    // - Have >= min_tasks_to_start tasks
    // - Not force_primary
    const eligible = db
      .prepare(
        `SELECT * FROM task_types
         WHERE phase = 'collecting'
           AND task_count >= ?
           AND (user_override IS NULL OR user_override != 'force_primary')
           AND (mockable IS NULL OR mockable = 1)`,
      )
      .all(config.validation.min_tasks_to_start) as any[];

    for (const taskType of eligible) {
      console.log(`[scheduler] validating label: "${taskType.label}"`);
      await validateTaskLabel(taskType.label, config);
    }
  } finally {
    isRunning = false;
  }
}

/**
 * Validate a specific task label by running mock tests
 */
export async function validateTaskLabel(
  label: string,
  config: ClawBuddyConfig,
): Promise<void> {
  const db = getDb();

  // Get tasks for this label
  const tasks = db
    .prepare("SELECT * FROM tasks WHERE task_label = ? ORDER BY created_at DESC LIMIT 5")
    .all(label) as any[];

  if (tasks.length === 0) return;

  // Update phase
  db.prepare("UPDATE task_types SET phase = 'validating', updated_at = ? WHERE label = ?").run(
    new Date().toISOString(),
    label,
  );

  // Get existing skills for this label
  const taskType = db.prepare("SELECT skills_applied FROM task_types WHERE label = ?").get(label) as any;
  const existingSkills: string[] = taskType?.skills_applied ? JSON.parse(taskType.skills_applied) : [];

  let passCount = 0;
  let failCount = 0;

  for (const task of tasks) {
    try {
      const requests = JSON.parse(task.requests);
      if (requests.length === 0) continue;

      // Extract user instruction from the first request
      const firstReq = requests[0];
      const messages = JSON.parse(firstReq.request_body);
      const userInstruction =
        messages
          .filter((m: any) => m.role === "user")
          .map((m: any) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
          .join("\n") || "No instruction found";

      const systemPrompt =
        messages.find((m: any) => m.role === "system")?.content || "";

      // Step 1: Generate mock setup
      const mockGenResult = await generateMockSetup(requests, config);

      if (!mockGenResult.mockable) {
        // Mark as not mockable
        db.prepare("UPDATE task_types SET mockable = 0, updated_at = ? WHERE label = ?").run(
          new Date().toISOString(),
          label,
        );
        db.prepare(
          `INSERT INTO validations (task_id, task_label, cheap_model, result, reason, timestamp)
           VALUES (?, ?, ?, 'not_mockable', ?, ?)`,
        ).run(task.id, label, config.cheap_api.model, mockGenResult.reason, new Date().toISOString());
        console.log(`[scheduler] "${label}" task ${task.id}: not mockable - ${mockGenResult.reason}`);
        continue;
      }

      // Step 2: Create mock environment
      const mockRun = createMockRun(label);
      if (mockGenResult.setupScript) {
        writeSetupScript(mockRun.setupScript, mockGenResult.setupScript);
        const setupResult = executeSetupScript(mockRun);
        if (!setupResult.success) {
          console.error(`[scheduler] setup failed for "${label}":`, setupResult.error);
          continue;
        }
      }

      // Step 3: Run cheap model
      const runResult = await runCheapModelInSandbox(
        userInstruction,
        systemPrompt,
        mockRun,
        config,
        { skills: existingSkills },
      );

      if (!runResult.success) {
        failCount++;
        db.prepare(
          `INSERT INTO validations (task_id, task_label, cheap_model, result, reason, skills_used, mock_run_path, timestamp)
           VALUES (?, ?, ?, 'fail', ?, ?, ?, ?)`,
        ).run(
          task.id, label, config.cheap_api.model,
          runResult.error || "Execution failed",
          JSON.stringify(existingSkills), mockRun.runDir, new Date().toISOString(),
        );
        continue;
      }

      // Step 4: Judge the result
      const workspaceState = getWorkspaceState(mockRun.workspaceDir);
      const verdict = await judgeExecution(requests, runResult.executionLog, workspaceState, config);

      saveVerdict(mockRun, verdict);

      if (verdict.result === "pass") {
        passCount++;
      } else {
        failCount++;
      }

      db.prepare(
        `INSERT INTO validations (task_id, task_label, cheap_model, result, reason, skills_used, mock_run_path, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        task.id, label, config.cheap_api.model,
        verdict.result, verdict.reason,
        JSON.stringify(existingSkills), mockRun.runDir, new Date().toISOString(),
      );

      console.log(`[scheduler] "${label}" task ${task.id}: ${verdict.result} - ${verdict.reason}`);
    } catch (err: any) {
      console.error(`[scheduler] error validating task ${task.id}:`, err);
      failCount++;
    }
  }

  // Update task_type counts
  db.prepare(
    `UPDATE task_types SET
      validated_count = validated_count + ?,
      failed_count = failed_count + ?,
      updated_at = ?
     WHERE label = ?`,
  ).run(passCount, failCount, new Date().toISOString(), label);

  // Check if we should certify
  const updated = db.prepare("SELECT * FROM task_types WHERE label = ?").get(label) as any;
  if (updated.validated_count >= config.validation.certify_after_n_passes) {
    db.prepare("UPDATE task_types SET phase = 'validated', updated_at = ? WHERE label = ?").run(
      new Date().toISOString(),
      label,
    );
    console.log(`✅ "${label}" validated! Ready for offload.`);
  } else if (failCount >= config.skills.trigger_after_n_failures && config.skills.auto_generate) {
    // Trigger skill generation, then schedule re-validation with the new skill
    console.log(`[scheduler] triggering skill generation for "${label}" (${failCount} failures)`);
    try {
      const skillResult = await generateSkillForLabel(label, config);
      if (skillResult.success) {
        // Reset phase to collecting so next scheduler tick will re-validate with the new skill
        db.prepare(
          "UPDATE task_types SET phase = 'collecting', updated_at = ? WHERE label = ?",
        ).run(new Date().toISOString(), label);
        console.log(`[scheduler] re-validating "${label}" with new skill...`);
        // Immediate re-validation with the new skill
        await validateTaskLabel(label, config);
      }
    } catch (err) {
      console.error(`[scheduler] skill generation failed for "${label}":`, err);
    }
  } else {
    db.prepare("UPDATE task_types SET phase = 'collecting', updated_at = ? WHERE label = ?").run(
      new Date().toISOString(),
      label,
    );
  }
}
