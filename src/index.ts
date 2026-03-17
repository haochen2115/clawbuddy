/**
 * ClawBuddy CLI — OpenClaw 的降本 buddy
 *
 * 核心理念：start 一键启动，stop 一键恢复。
 */

import { Command } from "commander";
import {
  injectProxy,
  uninjectProxy,
  isProxyInjected,
  loadClawBuddyConfig,
  saveClawBuddyConfig,
} from "./config/init.js";
import { startProxy, stopProxy } from "./proxy/server.js";
import { startDashboard, stopDashboard } from "./dashboard/api.js";
import { startScheduler, stopScheduler, validateTaskLabel } from "./validator/scheduler.js";
import { exportData } from "./collector/exporter.js";
import { closeDb, getDb } from "./store/db.js";
import type { ClawBuddyConfig } from "./config/types.js";

const program = new Command();

program
  .name("clawbuddy")
  .description("🦞 OpenClaw 的降本 buddy。让你的 AI 助手越用越便宜。")
  .version("0.1.0");

// ============ start ============
program
  .command("start")
  .description("Start clawbuddy — inject proxy, launch server and dashboard")
  .option("--mode <mode>", "Operating mode: mode1 or mode2")
  .option("--port <port>", "Proxy port", String)
  .option("--cheap-provider <provider>", "Cheap model provider")
  .option("--cheap-model <model>", "Cheap model name")
  .option("--cheap-base-url <url>", "Cheap model API base URL")
  .option("--cheap-api-key <key>", "Cheap model API key")
  .action(async (opts) => {
    // 1. 加载 / 应用配置
    const config = loadClawBuddyConfig();

    if (opts.mode) {
      if (opts.mode !== "mode1" && opts.mode !== "mode2") {
        console.error("❌ Mode must be 'mode1' or 'mode2'");
        process.exit(1);
      }
      config.mode = opts.mode as ClawBuddyConfig["mode"];
    }
    if (opts.port) config.proxy.port = parseInt(opts.port, 10);
    if (opts.cheapProvider) config.cheap_api.provider = opts.cheapProvider;
    if (opts.cheapModel) config.cheap_api.model = opts.cheapModel;
    if (opts.cheapBaseUrl) config.cheap_api.base_url = opts.cheapBaseUrl;
    if (opts.cheapApiKey) config.cheap_api.api_key = opts.cheapApiKey;

    saveClawBuddyConfig(config);

    console.log(`🦞 Starting ClawBuddy (${config.mode})...`);

    // 2. 注入 proxy 到 OpenClaw 配置（自动备份，幂等）
    const injectResult = injectProxy();
    if (!injectResult.success) {
      console.error(`❌ ${injectResult.message}`);
      process.exit(1);
    }

    // 重新加载（injectProxy 可能更新了 primary_api）
    const finalConfig = loadClawBuddyConfig();

    // 3. 初始化 DB
    getDb();

    // 4. 启动服务（失败时自动回滚 proxy 注入）
    try {
      await startProxy(finalConfig);
      await startDashboard(finalConfig);
    } catch (err: any) {
      console.error(`❌ ${err.message}`);
      console.log("🔧 Rolling back proxy injection...");
      uninjectProxy();
      closeDb();
      process.exit(1);
    }

    // 5. Mode 2: 启动验证调度器
    if (finalConfig.mode === "mode2") {
      startScheduler(finalConfig);
    }

    console.log("\n✅ ClawBuddy is running!");
    console.log(`   Proxy:     http://localhost:${finalConfig.proxy.port}`);
    console.log(`   Dashboard: http://localhost:${finalConfig.proxy.dashboard_port}`);
    console.log(`   Primary:   ${finalConfig.primary_api.provider}/${finalConfig.primary_api.model}`);
    console.log(`   Cheap:     ${finalConfig.cheap_api.provider}/${finalConfig.cheap_api.model}`);
    console.log(`   Mode:      ${finalConfig.mode}`);
    console.log("\n按 Ctrl+C 停止（自动还原 OpenClaw 配置）");

    // Graceful shutdown
    const shutdown = () => {
      console.log("\n🛑 Shutting down...");
      stopScheduler();
      stopProxy();
      stopDashboard();
      closeDb();

      // 精准还原 OpenClaw 配置（只改 model 相关，不碰其他字段）
      const restoreResult = uninjectProxy();
      if (restoreResult.success) {
        console.log(`✅ ${restoreResult.message}`);
      } else {
        console.error(`⚠️  ${restoreResult.message}`);
      }

      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

// ============ stop ============
program
  .command("stop")
  .description("Stop clawbuddy and restore OpenClaw config")
  .action(() => {
    // 如果用户单独运行 stop（比如 start 异常退出后），也能还原配置
    if (isProxyInjected()) {
      const result = uninjectProxy();
      if (result.success) {
        console.log(`✅ ${result.message}`);
      } else {
        console.error(`❌ ${result.message}`);
        process.exit(1);
      }
    } else {
      console.log("ℹ️  OpenClaw config is clean, no proxy to remove.");
    }
  });

// ============ config ============
const configCmd = program.command("config").description("View or modify clawbuddy config");

configCmd
  .command("show")
  .description("Show current config")
  .action(() => {
    const config = loadClawBuddyConfig();
    console.log(JSON.stringify(config, null, 2));
  });

configCmd
  .command("set <key> <value>")
  .description("Set a config value (e.g., mode mode1, cheap_api.model qwen3.5:0.8b)")
  .action((key: string, value: string) => {
    const config = loadClawBuddyConfig();
    setNestedValue(config, key, value);
    saveClawBuddyConfig(config);
    console.log(`✅ Set ${key} = ${value}`);
  });

// ============ offload ============
const offloadCmd = program.command("offload").description("Manage task offloading");

offloadCmd
  .command("enable <label>")
  .description("Enable offload for a task label")
  .action((label: string) => {
    const db = getDb();
    db.prepare(
      "UPDATE task_types SET phase = 'offloaded', user_override = 'force_cheap', updated_at = ? WHERE label = ?",
    ).run(new Date().toISOString(), label);
    console.log(`✅ Offload enabled for "${label}"`);
    closeDb();
  });

offloadCmd
  .command("disable <label>")
  .description("Disable offload for a task label")
  .action((label: string) => {
    const db = getDb();
    db.prepare(
      "UPDATE task_types SET phase = 'validated', user_override = NULL, updated_at = ? WHERE label = ?",
    ).run(new Date().toISOString(), label);
    console.log(`✅ Offload disabled for "${label}"`);
    closeDb();
  });

offloadCmd
  .command("list")
  .description("List offloaded task labels")
  .action(() => {
    const db = getDb();
    const offloaded = db
      .prepare("SELECT label, task_count FROM task_types WHERE phase = 'offloaded'")
      .all() as any[];
    if (offloaded.length === 0) {
      console.log("No offloaded labels.");
    } else {
      for (const o of offloaded) {
        console.log(`  🟢 ${o.label} (${o.task_count} tasks)`);
      }
    }
    closeDb();
  });

// ============ export ============
program
  .command("export")
  .description("Export collected training data")
  .option("--format <format>", "Export format: jsonl or llamafactory", "jsonl")
  .option("--output <path>", "Output file/directory path", "./training_data.jsonl")
  .option("--label <label>", "Filter by task label")
  .action((opts) => {
    const result = exportData({
      format: opts.format,
      output: opts.output,
      label: opts.label,
    });
    console.log(`✅ Exported ${result.count} tasks to ${result.path}`);
    closeDb();
  });

// ============ validate ============
program
  .command("validate <label>")
  .description("Manually trigger validation for a task label")
  .action(async (label: string) => {
    const config = loadClawBuddyConfig();
    console.log(`🔄 Validating "${label}"...`);
    await validateTaskLabel(label, config);
    console.log(`✅ Validation complete for "${label}"`);
    closeDb();
  });

// ============ status ============
program
  .command("status")
  .description("Show clawbuddy status")
  .action(() => {
    const config = loadClawBuddyConfig();
    const injected = isProxyInjected();

    console.log("🦞 ClawBuddy Status");
    console.log(`  Mode:      ${config.mode}`);
    console.log(`  Proxy:     ${injected ? "🟢 injected" : "⚪ not active"}`);
    console.log(`  Port:      ${config.proxy.port}`);
    console.log(`  Dashboard: ${config.proxy.dashboard_port}`);
    console.log(`  Primary:   ${config.primary_api.provider}/${config.primary_api.model}`);
    console.log(`  Cheap:     ${config.cheap_api.provider}/${config.cheap_api.model}`);

    try {
      const db = getDb();
      const taskCount = (db.prepare("SELECT COUNT(*) as c FROM tasks").get() as any).c;
      const typeCount = (db.prepare("SELECT COUNT(*) as c FROM task_types").get() as any).c;
      const offloaded = (
        db.prepare("SELECT COUNT(*) as c FROM task_types WHERE phase = 'offloaded'").get() as any
      ).c;
      console.log(`  Tasks:     ${taskCount} collected`);
      console.log(`  Types:     ${typeCount} labels`);
      console.log(`  Offloaded: ${offloaded} labels`);
      closeDb();
    } catch {
      console.log("  Database:  not initialized");
    }
  });

// ─── Helpers ───────────────────────────────────────────────────

/**
 * Set a nested value on an object using dot-notation key.
 * e.g., setNestedValue(obj, "cheap_api.model", "qwen3.5:0.8b")
 */
function setNestedValue(obj: any, key: string, value: string) {
  const parts = key.split(".");
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (current[parts[i]] === undefined) {
      current[parts[i]] = {};
    }
    current = current[parts[i]];
  }
  // 尝试解析为数字/布尔值
  const lastKey = parts[parts.length - 1];
  if (value === "true") current[lastKey] = true;
  else if (value === "false") current[lastKey] = false;
  else if (!isNaN(Number(value)) && value.trim() !== "") current[lastKey] = Number(value);
  else current[lastKey] = value;
}

program.parse();
