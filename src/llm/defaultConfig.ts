/**
 * src/llm/defaultConfig.ts
 * Server-side environment fallback LLM configuration.
 * Secrets stay strictly on the server; only non-secret status/modelId is exposed to the UI.
 */

import { normalizeBaseUrl, type LlmConfig } from "./client";

export type DefaultEnvProviderInfo = {
  configured: boolean;
  modelId: string | null;
  reasoningEffort: "low" | "medium" | "high";
};

function parseEffort(
  raw: string | undefined
): "low" | "medium" | "high" {
  const v = raw?.trim().toLowerCase();
  if (v === "low" || v === "high") return v;
  return "medium";
}

export function getDefaultEnvLlmConfig(): LlmConfig | null {
  const baseUrlRaw = process.env.DEFAULT_LLM_BASE_URL?.trim();
  const apiKey = process.env.DEFAULT_LLM_API_KEY?.trim();
  const modelId = process.env.DEFAULT_LLM_MODEL_ID?.trim();

  if (!baseUrlRaw || !apiKey || !modelId) {
    return null;
  }

  try {
    return {
      baseUrl: normalizeBaseUrl(baseUrlRaw),
      apiKey,
      modelId,
      reasoningEffort: parseEffort(process.env.DEFAULT_LLM_REASONING_EFFORT),
    };
  } catch {
    return null;
  }
}

export function getDefaultEnvProviderInfo(): DefaultEnvProviderInfo {
  const cfg = getDefaultEnvLlmConfig();
  if (!cfg) {
    return {
      configured: false,
      modelId: null,
      reasoningEffort: "medium",
    };
  }
  return {
    configured: true,
    modelId: cfg.modelId,
    reasoningEffort: cfg.reasoningEffort ?? "medium",
  };
}
