/**
 * router.ts — Decide where to route a request
 */

import type { ClawBuddyConfig } from "../config/types.js";
import { getDb } from "../store/db.js";

export interface RouteDecision {
  target: "primary" | "cheap";
  base_url: string;
  api_key: string;
  model: string;
  reason: string;
}

/**
 * Decide where to route a request based on mode, task label, and user config.
 */
export function routeRequest(
  config: ClawBuddyConfig,
  taskLabel: string | null,
): RouteDecision {
  // Mode 1: always route to primary, we just collect data
  if (config.mode === "mode1") {
    return {
      target: "primary",
      base_url: config.primary_api.base_url,
      api_key: config.primary_api.api_key,
      model: config.primary_api.model,
      reason: "mode1: always primary",
    };
  }

  // Mode 2: check if this task_label is offloaded
  if (taskLabel) {
    const db = getDb();
    const taskType = db
      .prepare("SELECT * FROM task_types WHERE label = ?")
      .get(taskLabel) as { user_override?: string; phase?: string } | undefined;

    if (taskType) {
      // User forced primary
      if (taskType.user_override === "force_primary") {
        return {
          target: "primary",
          base_url: config.primary_api.base_url,
          api_key: config.primary_api.api_key,
          model: config.primary_api.model,
          reason: `force_primary override for "${taskLabel}"`,
        };
      }

      // User forced cheap or phase is offloaded
      if (taskType.user_override === "force_cheap" || taskType.phase === "offloaded") {
        return {
          target: "cheap",
          base_url: config.cheap_api.base_url,
          api_key: config.cheap_api.api_key,
          model: config.cheap_api.model,
          reason: `offloaded: "${taskLabel}"`,
        };
      }
    }
  }

  // Default: route to primary
  return {
    target: "primary",
    base_url: config.primary_api.base_url,
    api_key: config.primary_api.api_key,
    model: config.primary_api.model,
    reason: "default: primary",
  };
}
