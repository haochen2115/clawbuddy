import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { ClawBuddyConfig, OpenClawConfig, OpenClawProviderConfig } from "./types.js";
import { DEFAULT_CONFIG } from "./types.js";

const OPENCLAW_CONFIG_PATH = path.join(os.homedir(), ".openclaw", "openclaw.json");
const CLAWBUDDY_DIR = path.join(os.homedir(), ".clawbuddy");
const CLAWBUDDY_CONFIG_PATH = path.join(CLAWBUDDY_DIR, "config.json");
const BACKUP_PATH = path.join(CLAWBUDDY_DIR, "openclaw.json.backup");

export { CLAWBUDDY_DIR, CLAWBUDDY_CONFIG_PATH, OPENCLAW_CONFIG_PATH, BACKUP_PATH };

function ensureClawBuddyDir() {
  fs.mkdirSync(CLAWBUDDY_DIR, { recursive: true });
  fs.mkdirSync(path.join(CLAWBUDDY_DIR, "mock"), { recursive: true });
  fs.mkdirSync(path.join(CLAWBUDDY_DIR, "data"), { recursive: true });
}

export function loadClawBuddyConfig(): ClawBuddyConfig {
  ensureClawBuddyDir();
  if (fs.existsSync(CLAWBUDDY_CONFIG_PATH)) {
    const raw = fs.readFileSync(CLAWBUDDY_CONFIG_PATH, "utf-8");
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  }
  return { ...DEFAULT_CONFIG };
}

export function saveClawBuddyConfig(config: ClawBuddyConfig) {
  ensureClawBuddyDir();
  fs.writeFileSync(CLAWBUDDY_CONFIG_PATH, JSON.stringify(config, null, 2));
}

export function loadOpenClawConfig(): OpenClawConfig {
  const raw = fs.readFileSync(OPENCLAW_CONFIG_PATH, "utf-8");
  return JSON.parse(raw);
}

export function saveOpenClawConfig(config: OpenClawConfig) {
  fs.writeFileSync(OPENCLAW_CONFIG_PATH, JSON.stringify(config, null, 2));
}

// ─── Inject / Uninject ─────────────────────────────────────────

/**
 * 检查 OpenClaw 配置是否已被注入 proxy
 *
 * 检测方法：看 primary provider 的 baseUrl 是否指向本地 proxy
 */
export function isProxyInjected(): boolean {
  if (!fs.existsSync(OPENCLAW_CONFIG_PATH)) return false;
  try {
    const config = loadOpenClawConfig();
    const cbConfig = loadClawBuddyConfig();
    const primary = config.agents?.defaults?.model?.primary;
    if (!primary) return false;
    const [providerName] = primary.split("/");
    const provider = config.models?.providers?.[providerName];
    if (!provider) return false;
    return provider.baseUrl === `http://localhost:${cbConfig.proxy.port}/v1`;
  } catch {
    return false;
  }
}

/**
 * 注入 proxy 到 OpenClaw 配置。
 *
 * 新策略：不创建新 provider，直接修改原 provider 的 baseUrl 指向本地 proxy。
 *
 * 为什么？因为 OpenClaw 的 auth 系统（auth-profiles.json）是按 provider name
 * 查找认证信息的。如果创建一个叫 "clawbuddy-proxy" 的新 provider，auth 系统
 * 找不到它的认证信息，就会报 "No API key found" 错误。
 *
 * 直接改 baseUrl 的好处：
 *   - Provider name 不变，auth 系统正常工作（OAuth、API key 都没问题）
 *   - apiKey 字段不变，SDK 该怎么处理就怎么处理
 *   - 对 OpenClaw 的侵入最小——只改一个字段
 *
 * 做的事情：
 *   1. 备份完整配置（仅首次）
 *   2. 记录原始 baseUrl 到 clawbuddy config
 *   3. 把 primary provider 的 baseUrl 改为 http://localhost:{port}/v1
 *
 * OpenClaw 通过 chokidar 监听文件变化，会自动 hot-reload。
 */
export function injectProxy(): { success: boolean; message: string } {
  ensureClawBuddyDir();

  if (!fs.existsSync(OPENCLAW_CONFIG_PATH)) {
    return { success: false, message: `OpenClaw config not found at ${OPENCLAW_CONFIG_PATH}` };
  }

  const openclawConfig = loadOpenClawConfig();
  const cbConfig = loadClawBuddyConfig();
  const proxyBaseUrl = `http://localhost:${cbConfig.proxy.port}/v1`;

  // 找到当前 primary model
  const currentPrimary = openclawConfig.agents?.defaults?.model?.primary;
  if (!currentPrimary) {
    return { success: false, message: "No primary model configured in OpenClaw" };
  }

  const [providerName, modelId] = currentPrimary.split("/");
  const provider = openclawConfig.models?.providers?.[providerName];
  if (!provider) {
    return { success: false, message: `Provider '${providerName}' not found in config` };
  }

  // 已经注入过了，跳过
  if (provider.baseUrl === proxyBaseUrl) {
    console.log("🔧 Proxy already injected, skipping");
    return { success: true, message: "Proxy already injected" };
  }

  // 备份（仅首次，不覆盖已有备份）
  if (!fs.existsSync(BACKUP_PATH)) {
    fs.copyFileSync(OPENCLAW_CONFIG_PATH, BACKUP_PATH);
    console.log(`📦 Backed up OpenClaw config to ${BACKUP_PATH}`);
  }

  // 保存原始信息到 clawbuddy config
  cbConfig.primary_api = {
    provider: providerName,
    base_url: provider.baseUrl,
    api_key: provider.apiKey,
    model: modelId,
  };
  // 记录原始 baseUrl 和 provider name，uninject 时用
  (cbConfig as any)._original_base_url = provider.baseUrl;
  (cbConfig as any)._original_provider = providerName;
  saveClawBuddyConfig(cbConfig);

  // 直接修改原 provider 的 baseUrl，指向本地 proxy
  provider.baseUrl = proxyBaseUrl;
  saveOpenClawConfig(openclawConfig);

  console.log(`🔧 Injected proxy into ${providerName} provider`);
  console.log(`🎯 ${providerName}.baseUrl: ${cbConfig.primary_api.base_url} → ${proxyBaseUrl}`);

  return { success: true, message: "Proxy injected" };
}

/**
 * 从 OpenClaw 配置中移除 proxy 注入。
 *
 * 精准还原——只把 baseUrl 改回原始值，其他字段不动。
 */
export function uninjectProxy(): { success: boolean; message: string } {
  if (!fs.existsSync(OPENCLAW_CONFIG_PATH)) {
    return { success: false, message: `OpenClaw config not found at ${OPENCLAW_CONFIG_PATH}` };
  }

  const openclawConfig = loadOpenClawConfig();
  const cbConfig = loadClawBuddyConfig();

  const providerName = (cbConfig as any)._original_provider as string | undefined;
  const originalBaseUrl = (cbConfig as any)._original_base_url as string | undefined;

  if (!providerName || !originalBaseUrl) {
    // fallback: 从备份文件读
    if (fs.existsSync(BACKUP_PATH)) {
      const backupRaw = fs.readFileSync(BACKUP_PATH, "utf-8");
      const backupConfig = JSON.parse(backupRaw) as OpenClawConfig;
      const backupPrimary = backupConfig.agents?.defaults?.model?.primary;
      if (backupPrimary) {
        const [bProvider] = backupPrimary.split("/");
        const bProviderConfig = backupConfig.models?.providers?.[bProvider];
        if (bProviderConfig && openclawConfig.models?.providers?.[bProvider]) {
          openclawConfig.models.providers[bProvider].baseUrl = bProviderConfig.baseUrl;
          saveOpenClawConfig(openclawConfig);
          console.log(`🔧 Restored ${bProvider}.baseUrl from backup`);
          return { success: true, message: "Provider baseUrl restored from backup" };
        }
      }
    }
    return { success: false, message: "Cannot determine original baseUrl. No saved state or backup found." };
  }

  const provider = openclawConfig.models?.providers?.[providerName];
  if (!provider) {
    return { success: true, message: `Provider '${providerName}' no longer exists, nothing to restore` };
  }

  const proxyBaseUrl = `http://localhost:${cbConfig.proxy.port}/v1`;
  if (provider.baseUrl !== proxyBaseUrl) {
    // baseUrl 已经不是 proxy 了，可能用户手动改过
    return { success: true, message: "Provider baseUrl is not pointing to proxy, nothing to restore" };
  }

  // 还原 baseUrl
  provider.baseUrl = originalBaseUrl;

  // 清理旧的 clawbuddy-proxy provider（如果存在，从之前版本遗留的）
  if (openclawConfig.models.providers["clawbuddy-proxy"]) {
    delete openclawConfig.models.providers["clawbuddy-proxy"];
  }

  // 清理旧的 clawbuddy-proxy alias（如果存在）
  if (openclawConfig.agents?.defaults?.models) {
    for (const key of Object.keys(openclawConfig.agents.defaults.models)) {
      if (key.startsWith("clawbuddy-proxy/")) {
        delete openclawConfig.agents.defaults.models[key];
      }
    }
  }

  // 如果 primary 还指向旧的 clawbuddy-proxy，也要还原
  const currentPrimary = openclawConfig.agents?.defaults?.model?.primary;
  if (currentPrimary?.startsWith("clawbuddy-proxy/")) {
    const modelId = currentPrimary.split("/")[1];
    openclawConfig.agents.defaults.model.primary = `${providerName}/${modelId}`;
  }

  saveOpenClawConfig(openclawConfig);

  console.log(`🔧 Restored ${providerName}.baseUrl → ${originalBaseUrl}`);

  return { success: true, message: "Provider baseUrl restored" };
}

// ─── Legacy aliases ─────────────────────────────────────────────

/** @deprecated Use injectProxy() */
export function initClawBuddy() { return injectProxy(); }

/** @deprecated Use uninjectProxy() */
export function restoreOpenClawConfig() { return uninjectProxy(); }
