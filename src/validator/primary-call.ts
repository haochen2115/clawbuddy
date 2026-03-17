/**
 * primary-call.ts — Shared helper for calling the primary model
 *
 * 封装"调 primary model"逻辑，自动使用缓存的 OAuth token。
 * auth 优先级：getCachedAuth() → Bearer ${config.primary_api.api_key}
 */

import type { ClawBuddyConfig } from "../config/types.js";
import { getCachedAuth } from "../proxy/token-cache.js";

export async function callPrimaryModel(
  config: ClawBuddyConfig,
  prompt: string,
  maxTokens: number,
  temperature?: number,
): Promise<string | null> {
  const auth = getCachedAuth() ?? `Bearer ${config.primary_api.api_key}`;

  const response = await fetch(`${config.primary_api.base_url}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: auth,
    },
    body: JSON.stringify({
      model: config.primary_api.model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxTokens,
      temperature: temperature ?? 0.2,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    console.error(`[primary-call] error: ${response.status}`, text);
    return null;
  }

  const data = (await response.json()) as any;
  const content = data.choices?.[0]?.message?.content?.trim();
  return content || null;
}
