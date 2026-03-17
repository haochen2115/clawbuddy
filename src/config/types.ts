// ClawBuddy config types

export interface ClawBuddyConfig {
  mode: "mode1" | "mode2";
  proxy: {
    port: number;
    dashboard_port: number;
  };
  primary_api: ApiConfig;
  cheap_api: ApiConfig;
  collector: {
    enabled: boolean;
    export_format: "jsonl" | "llamafactory";
    max_storage_mb: number;
  };
  validation: {
    min_tasks_to_start: number;
    certify_after_n_passes: number;
    schedule: "idle" | "manual";
    mock_workspace: string;
  };
  skills: {
    auto_generate: boolean;
    trigger_after_n_failures: number;
    output_dir: string;
  };
}

export interface ApiConfig {
  provider: string;
  base_url: string;
  api_key: string;
  model: string;
}

export const DEFAULT_CONFIG: ClawBuddyConfig = {
  mode: "mode2",
  proxy: {
    port: 18790,
    dashboard_port: 18791,
  },
  primary_api: {
    provider: "qwen-portal",
    base_url: "https://portal.qwen.ai/v1",
    api_key: "qwen-oauth",
    model: "coder-model",
  },
  cheap_api: {
    provider: "ollama",
    base_url: "http://localhost:11434/v1",
    api_key: "ollama",
    model: "qwen3.5:9b",
  },
  collector: {
    enabled: true,
    export_format: "jsonl",
    max_storage_mb: 500,
  },
  validation: {
    min_tasks_to_start: 3,
    certify_after_n_passes: 5,
    schedule: "idle",
    mock_workspace: "~/.clawbuddy/mock/",
  },
  skills: {
    auto_generate: true,
    trigger_after_n_failures: 3,
    output_dir: "~/.openclaw/workspace/skills/",
  },
};

// OpenClaw config types (subset we care about)
export interface OpenClawModelDef {
  id: string;
  name: string;
  reasoning: boolean;
  input: string[];
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  contextWindow: number;
  maxTokens: number;
}

export interface OpenClawProviderConfig {
  baseUrl: string;
  apiKey: string;
  api: string;
  models: OpenClawModelDef[];
  headers?: Record<string, string>;
}

export interface OpenClawConfig {
  meta?: unknown;
  wizard?: unknown;
  auth?: unknown;
  models: {
    providers: Record<string, OpenClawProviderConfig>;
  };
  agents: {
    defaults: {
      model: {
        primary: string;
      };
      models?: Record<string, unknown>;
      workspace?: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}
