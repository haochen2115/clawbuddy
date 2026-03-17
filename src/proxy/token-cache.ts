/**
 * token-cache.ts — Resolve auth for primary model API calls
 *
 * 三层 auth 来源（优先级从高到低）：
 * 1. 从 proxy 请求中缓存的 Authorization header（最新的 OAuth token）
 * 2. 从 OpenClaw auth-profiles.json 中读取的 API key / OAuth token
 * 3. config.primary_api.api_key（fallback，可能只是 "qwen-oauth" 之类的 marker）
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

let cachedAuthHeader: string | null = null;

export function updateCachedAuth(authHeader: string) {
  if (authHeader && authHeader.startsWith("Bearer ")) {
    cachedAuthHeader = authHeader;
  }
}

export function getCachedAuth(): string | null {
  if (cachedAuthHeader) return cachedAuthHeader;

  // Fallback: read from OpenClaw auth-profiles.json
  const fromProfile = readAuthFromProfile();
  if (fromProfile) return fromProfile;

  return null;
}

/**
 * Read auth from OpenClaw's auth-profiles.json
 *
 * OpenClaw 把认证信息存在 ~/.openclaw/agents/main/agent/auth-profiles.json 里。
 * 格式：profiles["{provider}:default"] = { type: "api_key", key: "..." } 或 { type: "oauth", access: "..." }
 *
 * 我们读取 primary provider 对应的 profile。
 */
function readAuthFromProfile(): string | null {
  try {
    // 先读 clawbuddy config 拿到 primary provider name
    const cbConfigPath = path.join(os.homedir(), ".clawbuddy", "config.json");
    if (!fs.existsSync(cbConfigPath)) return null;
    const cbConfig = JSON.parse(fs.readFileSync(cbConfigPath, "utf-8"));
    const providerName = cbConfig._original_provider || cbConfig.primary_api?.provider;
    if (!providerName) return null;

    // 读 auth-profiles.json
    const authProfilePath = path.join(
      os.homedir(),
      ".openclaw",
      "agents",
      "main",
      "agent",
      "auth-profiles.json",
    );
    if (!fs.existsSync(authProfilePath)) return null;
    const authProfiles = JSON.parse(fs.readFileSync(authProfilePath, "utf-8"));
    const profile = authProfiles.profiles?.[`${providerName}:default`];
    if (!profile) return null;

    if (profile.type === "api_key" && profile.key) {
      return `Bearer ${profile.key}`;
    }
    if (profile.type === "oauth" && profile.access) {
      // 检查是否过期
      if (profile.expires && profile.expires < Date.now()) {
        console.warn("[token-cache] OAuth token from auth-profiles.json has expired");
        return null;
      }
      return `Bearer ${profile.access}`;
    }
  } catch (err) {
    // 静默失败 — 让调用方走其他 fallback
  }
  return null;
}
