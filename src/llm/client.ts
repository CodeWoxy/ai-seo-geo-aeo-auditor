/**
 * src/llm/client.ts
 * Dynamic OpenAI-compatible LLM client, URL normalization, connection tester,
 * reasoning_effort fallback, and token usage accounting.
 * Plan 07 §client.ts
 */

import OpenAI, { APIError } from "openai";
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletion,
} from "openai/resources/chat/completions";

// ─── Types ─────────────────────────────────────────────────────────────────────

export type LlmConfig = {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  reasoningEffort?: "low" | "medium" | "high";
};

export type LlmUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type ChatOutcome<T> = {
  value: T;
  usage: LlmUsage;
  latencyMs: number;
  raw: string;
};

export type TestConnectionResult =
  | { ok: true; latencyMs: number; replyPreview: string }
  | {
      ok: false;
      error: string;
      kind: "auth" | "notFound" | "rateLimit" | "network" | "badJson" | "unknown";
    };

// ─── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Trim whitespace, require http/https protocol, and strip trailing slashes.
 * Guards against double-slash `/chat/completions` issues.
 */
export function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error("Base URL is required.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Base URL must be a valid absolute URL (e.g. https://api.openai.com/v1).");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Base URL must use http:// or https://.");
  }

  return trimmed.replace(/\/+$/, "");
}

/**
 * Create a per-audit OpenAI-compatible client.
 * `maxRetries` is 0 so agent hard deadlines and single-retry backoff are strictly controlled.
 */
export function makeClient(cfg: LlmConfig, timeoutMs?: number): OpenAI {
  const effectiveTimeout = timeoutMs ?? (Number(process.env.LLM_TIMEOUT_MS) || 150_000);
  return new OpenAI({
    baseURL: normalizeBaseUrl(cfg.baseUrl),
    apiKey: cfg.apiKey,
    timeout: effectiveTimeout,
    maxRetries: 0,
  });
}

export function extractUsage(completion: ChatCompletion): LlmUsage {
  return {
    promptTokens: completion.usage?.prompt_tokens ?? 0,
    completionTokens: completion.usage?.completion_tokens ?? 0,
    totalTokens: completion.usage?.total_tokens ?? 0,
  };
}

export function addUsage(acc: LlmUsage, next: LlmUsage): LlmUsage {
  return {
    promptTokens: acc.promptTokens + next.promptTokens,
    completionTokens: acc.completionTokens + next.completionTokens,
    totalTokens: acc.totalTokens + next.totalTokens,
  };
}

function isReasoningEffortUnsupportedError(err: unknown): boolean {
  if (!(err instanceof APIError) && !(err instanceof Error)) return false;
  const status = (err as { status?: number }).status;
  if (status !== 400) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes("reasoning_effort") ||
    msg.includes("unrecognized") ||
    msg.includes("unknown") ||
    msg.includes("unsupported")
  );
}

/**
 * Central chat completion wrapper:
 * - Attaches `reasoning_effort` when configured
 * - Retries once without `reasoning_effort` if the provider returns a 400 rejecting it
 */
export async function callChatCompletion(
  client: OpenAI,
  cfg: LlmConfig,
  params: Omit<ChatCompletionCreateParamsNonStreaming, "model" | "reasoning_effort">,
  options?: { signal?: AbortSignal }
): Promise<{ completion: ChatCompletion; usage: LlmUsage; latencyMs: number }> {
  const start = Date.now();

  const payload: ChatCompletionCreateParamsNonStreaming = {
    ...params,
    model: cfg.modelId,
    ...(cfg.reasoningEffort ? { reasoning_effort: cfg.reasoningEffort } : {}),
  };

  const reqOpts = options?.signal ? { signal: options.signal } : undefined;

  let completion: ChatCompletion;
  try {
    completion = await client.chat.completions.create(payload, reqOpts);
  } catch (err: unknown) {
    if (cfg.reasoningEffort && isReasoningEffortUnsupportedError(err)) {
      const retryPayload: ChatCompletionCreateParamsNonStreaming = {
        ...params,
        model: cfg.modelId,
      };
      completion = await client.chat.completions.create(retryPayload, reqOpts);
    } else {
      throw err;
    }
  }

  return {
    completion,
    usage: extractUsage(completion),
    latencyMs: Date.now() - start,
  };
}

// ─── Connection Tester ─────────────────────────────────────────────────────────

export async function testConnection(cfg: LlmConfig): Promise<TestConnectionResult> {
  let client: OpenAI;
  try {
    client = makeClient(cfg);
  } catch (err: unknown) {
    return {
      ok: false,
      kind: "network",
      error: err instanceof Error ? err.message : "Invalid Base URL.",
    };
  }

  try {
    const { completion, latencyMs } = await callChatCompletion(client, cfg, {
      messages: [
        { role: "system", content: 'Reply with exactly {"status":"ok"}' },
        { role: "user", content: "ping" },
      ],
      temperature: 0,
    });

    const raw = completion.choices[0]?.message?.content?.trim() ?? "";
    const stripped = raw
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    try {
      const parsed = JSON.parse(stripped) as { status?: unknown };
      if (parsed && parsed.status === "ok") {
        return {
          ok: true,
          latencyMs,
          replyPreview: raw.slice(0, 120),
        };
      }
      return {
        ok: false,
        kind: "badJson",
        error: `Model replied with unexpected JSON: ${raw.slice(0, 120)}`,
      };
    } catch {
      return {
        ok: false,
        kind: "badJson",
        error: `Model did not return valid JSON (reply: ${raw.slice(0, 120)})`,
      };
    }
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status;
    const message = err instanceof Error ? err.message : "Unknown provider error";

    if (status === 401 || status === 403) {
      return {
        ok: false,
        kind: "auth",
        error: `${status} — Authentication failed. Check your API key.`,
      };
    }
    if (status === 404) {
      return {
        ok: false,
        kind: "notFound",
        error: "404 — Endpoint or model not found. Check that Base URL ends with the API version path, e.g. /v1.",
      };
    }
    if (status === 429) {
      return {
        ok: false,
        kind: "rateLimit",
        error: "429 — Rate limit exceeded. Wait a moment and retry.",
      };
    }

    const lower = message.toLowerCase();
    if (
      !status &&
      (lower.includes("fetch") ||
        lower.includes("network") ||
        lower.includes("econnrefused") ||
        lower.includes("enotfound") ||
        lower.includes("timeout") ||
        lower.includes("connection"))
    ) {
      return {
        ok: false,
        kind: "network",
        error: `Network error reaching provider: ${message}`,
      };
    }

    return {
      ok: false,
      kind: "unknown",
      error: status ? `HTTP ${status} — ${message}` : message,
    };
  }
}
