/**
 * api.ts — Dashboard REST API + static file serving
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { getDb } from "../store/db.js";
import type { ClawBuddyConfig } from "../config/types.js";
import { loadClawBuddyConfig, saveClawBuddyConfig } from "../config/init.js";
import { exportData, getExportStats, getDataPreview } from "../collector/exporter.js";
import { listGeneratedSkills, deleteGeneratedSkill } from "../skills/generator.js";
import { validateTaskLabel } from "../validator/scheduler.js";
import { DASHBOARD_HTML } from "./static/index.js";

let dashboardServer: ReturnType<typeof serve> | null = null;

export function createDashboardApp(config: ClawBuddyConfig) {
  const app = new Hono();

  // Serve dashboard HTML
  app.get("/", (c) => {
    return c.html(DASHBOARD_HTML);
  });

  // ============ API Routes ============

  // Overview
  app.get("/api/overview", (c) => {
    const db = getDb();
    const cbConfig = loadClawBuddyConfig();

    const totalTasks = (db.prepare("SELECT COUNT(*) as count FROM tasks").get() as any).count;
    const totalRequests = (db.prepare("SELECT COUNT(*) as count FROM request_log").get() as any).count;
    const taskTypes = db.prepare("SELECT * FROM task_types ORDER BY task_count DESC").all();
    const recentValidations = db
      .prepare("SELECT * FROM validations ORDER BY timestamp DESC LIMIT 20")
      .all();

    return c.json({
      mode: cbConfig.mode,
      totalTasks,
      totalRequests,
      taskTypes,
      recentValidations,
      primary_api: { provider: cbConfig.primary_api.provider, model: cbConfig.primary_api.model },
      cheap_api: { provider: cbConfig.cheap_api.provider, model: cbConfig.cheap_api.model },
    });
  });

  // Task labels
  app.get("/api/task-types", (c) => {
    const db = getDb();
    const types = db.prepare("SELECT * FROM task_types ORDER BY task_count DESC").all();
    return c.json(types);
  });

  // Update task type (merge, override)
  app.post("/api/task-types/:label/override", async (c) => {
    const label = c.req.param("label");
    const body = await c.req.json() as { override: string | null };
    const db = getDb();
    db.prepare("UPDATE task_types SET user_override = ?, updated_at = ? WHERE label = ?").run(
      body.override,
      new Date().toISOString(),
      label,
    );
    return c.json({ success: true });
  });

  // Offload enable/disable
  app.post("/api/task-types/:label/offload", async (c) => {
    const label = c.req.param("label");
    const body = await c.req.json() as { enabled: boolean };
    const db = getDb();
    const phase = body.enabled ? "offloaded" : "validated";
    const override = body.enabled ? "force_cheap" : null;
    db.prepare(
      "UPDATE task_types SET phase = ?, user_override = ?, updated_at = ? WHERE label = ?",
    ).run(phase, override, new Date().toISOString(), label);
    return c.json({ success: true });
  });

  // Trigger validation manually
  app.post("/api/task-types/:label/validate", async (c) => {
    const label = c.req.param("label");
    const cbConfig = loadClawBuddyConfig();
    // Run async
    validateTaskLabel(label, cbConfig).catch((err) =>
      console.error(`[dashboard] validation error for "${label}":`, err),
    );
    return c.json({ success: true, message: "Validation started" });
  });

  // Data / Export stats
  app.get("/api/data/stats", (c) => {
    return c.json(getExportStats());
  });

  // Data preview with pagination and filters
  app.get("/api/data/preview", (c) => {
    const page = parseInt(c.req.query("page") || "1", 10);
    const pageSize = parseInt(c.req.query("pageSize") || "20", 10);
    const label = c.req.query("label") || undefined;
    const from = c.req.query("from") || undefined;
    const to = c.req.query("to") || undefined;

    const result = getDataPreview({ page, pageSize, label, from, to });
    return c.json(result);
  });

  // Data export (file download)
  app.get("/api/data/export", (c) => {
    const format = (c.req.query("format") || "jsonl") as "jsonl" | "llamafactory";
    const label = c.req.query("label") || undefined;
    const from = c.req.query("from") || undefined;
    const to = c.req.query("to") || undefined;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawbuddy-export-"));
    const outputPath = format === "jsonl"
      ? path.join(tmpDir, "clawbuddy_export.jsonl")
      : tmpDir;

    try {
      const result = exportData({ format, output: outputPath, label, from, to });
      const filePath = result.path;
      const content = fs.readFileSync(filePath, "utf-8");
      const fileName = format === "jsonl"
        ? "clawbuddy_export.jsonl"
        : "clawbuddy_dataset.json";
      const contentType = format === "jsonl"
        ? "application/x-jsonlines"
        : "application/json";

      return new Response(content, {
        headers: {
          "Content-Type": contentType,
          "Content-Disposition": `attachment; filename="${fileName}"`,
        },
      });
    } finally {
      // Clean up temp files
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  // Validations for a label
  app.get("/api/validations/:label", (c) => {
    const label = c.req.param("label");
    const db = getDb();
    const validations = db
      .prepare("SELECT * FROM validations WHERE task_label = ? ORDER BY timestamp DESC")
      .all(label);
    return c.json(validations);
  });

  // Skills
  app.get("/api/skills", (c) => {
    const cbConfig = loadClawBuddyConfig();
    return c.json(listGeneratedSkills(cbConfig));
  });

  app.delete("/api/skills/:name", (c) => {
    const name = c.req.param("name");
    const cbConfig = loadClawBuddyConfig();
    const deleted = deleteGeneratedSkill(name, cbConfig);
    return c.json({ success: deleted });
  });

  // Config
  app.get("/api/config", (c) => {
    const cbConfig = loadClawBuddyConfig();
    // Mask API keys
    return c.json({
      ...cbConfig,
      primary_api: { ...cbConfig.primary_api, api_key: "***" },
      cheap_api: { ...cbConfig.cheap_api, api_key: "***" },
    });
  });

  app.post("/api/config", async (c) => {
    const body = await c.req.json();
    const cbConfig = loadClawBuddyConfig();
    const updated = { ...cbConfig, ...body };
    saveClawBuddyConfig(updated);
    return c.json({ success: true });
  });

  return app;
}

export function startDashboard(config: ClawBuddyConfig): Promise<void> {
  return new Promise((resolve) => {
    const app = createDashboardApp(config);
    dashboardServer = serve(
      {
        fetch: app.fetch,
        port: config.proxy.dashboard_port,
      },
      (info) => {
        console.log(`📊 ClawBuddy dashboard at http://localhost:${info.port}`);
        resolve();
      },
    );
  });
}

export function stopDashboard() {
  if (dashboardServer) {
    dashboardServer.close();
    dashboardServer = null;
  }
}
