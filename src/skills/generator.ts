/**
 * generator.ts — Generate SKILL.md for OpenClaw
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { ClawBuddyConfig } from "../config/types.js";
import { getDb } from "../store/db.js";
import { analyzeFailures } from "./analyzer.js";
import { callPrimaryModel } from "../validator/primary-call.js";

/**
 * Generate a skill for a task label based on failure analysis
 */
export async function generateSkillForLabel(
  label: string,
  config: ClawBuddyConfig,
): Promise<{ success: boolean; skillPath?: string; error?: string }> {
  const analysis = analyzeFailures(label);

  if (analysis.failedCount < config.skills.trigger_after_n_failures) {
    return { success: false, error: "Not enough failures to trigger skill generation" };
  }

  // Build context for the primary model
  const failedSummary = analysis.failedTraces
    .slice(0, 5)
    .map((f: any) => `失败原因: ${f.reason}`)
    .join("\n");

  const successSummary = analysis.successTraces
    .slice(0, 3)
    .map((t: any) => {
      try {
        const requests = JSON.parse(t.requests);
        return `成功案例 (${requests.length}步):\n${JSON.stringify(requests).slice(0, 2000)}`;
      } catch {
        return "";
      }
    })
    .filter(Boolean)
    .join("\n\n");

  const prompt = `你是一个 AI agent 技能编写专家。

任务类型: "${label}"
小模型在这类任务上反复失败，以下是失败分析和成功参照。

## 失败模式
${failedSummary}

## 共性关键词
${analysis.commonPatterns.join(", ") || "无明显共性"}

## 成功参照（大模型的执行方式）
${successSummary}

请生成一个 SKILL.md 文件，帮助小模型更好地完成这类任务。

要求:
1. 用 YAML frontmatter 格式（name, description, tags）
2. name 以 "clawbuddy-" 开头
3. 包含常见错误模式和建议步骤
4. 简洁实用，不超过 500 字
5. 用中文书写

直接输出完整的 SKILL.md 内容，不要其他包装。`;

  try {
    let skillContent = await callPrimaryModel(config, prompt, 2048, 0.3);
    if (!skillContent) {
      return { success: false, error: "Empty or error response from primary model" };
    }

    // Strip markdown code blocks if present
    skillContent = skillContent
      .replace(/^```(?:markdown|md)?\s*\n?/, "")
      .replace(/\n?```\s*$/, "");

    // Write to OpenClaw skills directory
    const safeName = label.replace(/[^a-zA-Z0-9\u4e00-\u9fa5-]/g, "-").toLowerCase();
    const skillDir = path.join(
      config.skills.output_dir.replace("~", os.homedir()),
      `clawbuddy-${safeName}`,
    );
    fs.mkdirSync(skillDir, { recursive: true });

    const skillPath = path.join(skillDir, "SKILL.md");
    fs.writeFileSync(skillPath, skillContent);

    // Update task_types
    const db = getDb();
    const existing = db.prepare("SELECT skills_applied FROM task_types WHERE label = ?").get(label) as any;
    const skills = existing?.skills_applied ? JSON.parse(existing.skills_applied) : [];
    skills.push(skillContent);
    db.prepare("UPDATE task_types SET skills_applied = ?, updated_at = ? WHERE label = ?").run(
      JSON.stringify(skills),
      new Date().toISOString(),
      label,
    );

    console.log(`📝 Generated skill for "${label}" at ${skillPath}`);
    return { success: true, skillPath };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

/**
 * List all clawbuddy-generated skills
 */
export function listGeneratedSkills(config: ClawBuddyConfig): {
  name: string;
  path: string;
  label: string;
}[] {
  const skillsDir = config.skills.output_dir.replace("~", os.homedir());
  if (!fs.existsSync(skillsDir)) return [];

  return fs
    .readdirSync(skillsDir)
    .filter((d) => d.startsWith("clawbuddy-"))
    .map((d) => ({
      name: d,
      path: path.join(skillsDir, d, "SKILL.md"),
      label: d.replace(/^clawbuddy-/, ""),
    }))
    .filter((s) => fs.existsSync(s.path));
}

/**
 * Delete a generated skill
 */
export function deleteGeneratedSkill(
  skillName: string,
  config: ClawBuddyConfig,
): boolean {
  const skillsDir = config.skills.output_dir.replace("~", os.homedir());
  const skillDir = path.join(skillsDir, skillName);
  if (fs.existsSync(skillDir) && skillName.startsWith("clawbuddy-")) {
    fs.rmSync(skillDir, { recursive: true, force: true });
    return true;
  }
  return false;
}
