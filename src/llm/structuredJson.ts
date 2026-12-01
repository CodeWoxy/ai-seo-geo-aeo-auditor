/**
 * src/llm/structuredJson.ts
 * Strict JSON extraction, Zod validation, bounded tool-call loop,
 * and 1-attempt targeted repair pipeline.
 * Plan 07 §structuredJson.ts
 */

import type OpenAI from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import type { ZodType, ZodTypeDef } from "zod";
import {
  addUsage,
  callChatCompletion,
  type LlmConfig,
  type LlmUsage,
} from "./client";

// ─── Errors ────────────────────────────────────────────────────────────────────

export class JsonValidationError extends Error {
  readonly issues: string[];
  readonly raw: string;

  constructor(issues: string[], raw: string) {
    super(`JSON validation failed: ${issues.join("; ")}`);
    this.name = "JsonValidationError";
    this.issues = issues;
    this.raw = raw;
  }
}

export class AgentTimeoutError extends Error {
  readonly elapsedMs: number;

  constructor(message: string, elapsedMs: number) {
    super(message);
    this.name = "AgentTimeoutError";
    this.elapsedMs = elapsedMs;
  }
}

// ─── JSON Extractor ────────────────────────────────────────────────────────────

/**
 * Strip markdown code fences and extract the outermost balanced `{ ... }` block
 * using brace counting that respects JSON strings and escape sequences.
 */
export function extractJsonString(raw: string): string {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/im, "")
    .replace(/\s*```\s*$/im, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  if (firstBrace === -1) return cleaned;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = firstBrace; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          return cleaned.slice(firstBrace, i + 1);
        }
      }
    }
  }

  return cleaned.slice(firstBrace);
}

function tryParseAndValidate<T>(
  raw: string,
  zodSchema: ZodType<T, ZodTypeDef, unknown>
): { ok: true; data: T } | { ok: false; issues: string[] } {
  const extracted = extractJsonString(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(extracted);
  } catch (err: unknown) {
    return {
      ok: false,
      issues: [
        `JSON syntax error: ${err instanceof Error ? err.message : "invalid JSON"}`,
      ],
    };
  }

  const result = zodSchema.safeParse(parsed);
  if (result.success) {
    return { ok: true, data: result.data };
  }

  return {
    ok: false,
    issues: result.error.issues.map(
      (i) => `${i.path.join(".") || "(root)"}: ${i.message}`
    ),
  };
}

// ─── Main Pipeline ─────────────────────────────────────────────────────────────

function isRetryableTimeoutOrTransient(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const status = (err as { status?: number }).status;
  if (status === 429 || (typeof status === "number" && status >= 500)) return true;
  const msg = err.message.toLowerCase();
  return (
    err.name === "AbortError" ||
    err.name === "APIConnectionTimeoutError" ||
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("aborted") ||
    msg.includes("econnreset")
  );
}

export async function generateJson<T>(opts: {
  client: OpenAI;
  cfg: LlmConfig;
  system: string;
  user: string;
  zodSchema: ZodType<T, ZodTypeDef, unknown>;
  tools?: ChatCompletionTool[];
  onToolCall?: (name: string, args: unknown) => Promise<unknown>;
  toolBudget?: { maxRounds: number; maxCalls: number };
  repairAttempts?: number;
  deadlineMs?: number;
  shouldAbort?: () => boolean;
  onStatus?: (message: string) => void;
  onUsage?: (u: LlmUsage) => void;
}): Promise<{ value: T; warnings: string[]; usage: LlmUsage }> {
  const maxRounds = opts.toolBudget?.maxRounds ?? 3;
  const maxCalls = opts.toolBudget?.maxCalls ?? 6;
  const repairAttempts = opts.repairAttempts ?? 1;
  const warnings: string[] = [];
  const startTime = Date.now();
  const deadlineMs = opts.deadlineMs ?? 180_000;
  const deadlineAt = startTime + deadlineMs;

  const checkDeadlineOrAbort = () => {
    if (opts.shouldAbort?.()) {
      throw new Error("Audit aborted");
    }
    const elapsed = Date.now() - startTime;
    if (Date.now() >= deadlineAt) {
      throw new AgentTimeoutError(
        `Timed out after ${Math.round(deadlineMs / 1000)}s deadline`,
        elapsed
      );
    }
  };

  let totalUsage: LlmUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const recordUsage = (u: LlmUsage) => {
    totalUsage = addUsage(totalUsage, u);
    opts.onUsage?.(u);
  };

  let timedOutRetriesUsed = 0;

  const invokeChat = async (
    params: Parameters<typeof callChatCompletion>[2]
  ) => {
    while (true) {
      checkDeadlineOrAbort();
      const remainingMs = Math.max(1_000, deadlineAt - Date.now());
      // Cap single attempt so we still have room for a 1-time retry on stall if > 25s left
      const perAttemptCapMs =
        timedOutRetriesUsed === 0 && remainingMs > 45_000
          ? Math.max(45_000, Math.floor(remainingMs * 0.7))
          : remainingMs;

      const attemptCtrl = new AbortController();
      let timedOutByDeadline = false;
      const attemptTimer = setTimeout(() => {
        timedOutByDeadline = Date.now() >= deadlineAt;
        attemptCtrl.abort();
      }, perAttemptCapMs);

      const abortPoll = opts.shouldAbort
        ? setInterval(() => {
            if (opts.shouldAbort?.()) {
              attemptCtrl.abort();
            }
          }, 500)
        : null;

      try {
        return await callChatCompletion(opts.client, opts.cfg, params, {
          signal: attemptCtrl.signal,
        });
      } catch (err: unknown) {
        if (opts.shouldAbort?.()) {
          throw new Error("Audit aborted");
        }
        if (timedOutByDeadline || Date.now() >= deadlineAt) {
          throw new AgentTimeoutError(
            `Timed out after ${Math.round(deadlineMs / 1000)}s deadline`,
            Date.now() - startTime
          );
        }
        const remainingAfter = deadlineAt - Date.now();
        if (
          timedOutRetriesUsed < 1 &&
          remainingAfter > 20_000 &&
          isRetryableTimeoutOrTransient(err)
        ) {
          timedOutRetriesUsed++;
          opts.onStatus?.("LLM call timed out/stalled; retrying once with backoff (1.5s)...");
          await new Promise((r) => setTimeout(r, 1_500));
          continue;
        }
        if (isRetryableTimeoutOrTransient(err)) {
          throw new AgentTimeoutError(
            err instanceof Error ? err.message : "LLM request timed out",
            Date.now() - startTime
          );
        }
        throw err;
      } finally {
        clearTimeout(attemptTimer);
        if (abortPoll) clearInterval(abortPoll);
      }
    }
  };

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: opts.system },
    { role: "user", content: opts.user },
  ];

  let round = 0;
  let callsUsed = 0;
  let finalRaw = "";

  const hasTools = Boolean(opts.tools && opts.tools.length > 0 && opts.onToolCall);

  // ── Tool-call loop ──────────────────────────────────────────────────────────
  while (true) {
    checkDeadlineOrAbort();

    const allowToolsThisTurn = hasTools && round < maxRounds && callsUsed < maxCalls;

    const { completion, usage } = await invokeChat({
      messages,
      response_format: { type: "json_object" },
      temperature: 0.2,
      ...(allowToolsThisTurn ? { tools: opts.tools } : {}),
    });
    recordUsage(usage);

    const msg = completion.choices[0]?.message;
    const toolCalls = msg?.tool_calls ?? [];

    if (allowToolsThisTurn && toolCalls.length > 0 && opts.onToolCall) {
      round++;
      messages.push({
        role: "assistant",
        content: msg?.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        checkDeadlineOrAbort();

        if (callsUsed >= maxCalls) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              error: "Tool call budget exhausted; produce the final JSON now.",
            }),
          });
          continue;
        }

        callsUsed++;
        let toolResult: unknown;
        try {
          toolResult = await opts.onToolCall(tc.function.name, tc.function.arguments);
        } catch (err: unknown) {
          toolResult = {
            error: err instanceof Error ? err.message : "Tool execution failed",
          };
        }

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(toolResult),
        });
      }

      if (round >= maxRounds || callsUsed >= maxCalls) {
        messages.push({
          role: "assistant",
          content:
            "Tool budget exhausted; produce the final JSON now from existing evidence.",
        });
        // One final turn without tools
        const finalTurn = await invokeChat({
          messages,
          response_format: { type: "json_object" },
          temperature: 0.2,
        });
        recordUsage(finalTurn.usage);
        finalRaw = finalTurn.completion.choices[0]?.message?.content ?? "";
        break;
      }

      continue;
    }

    finalRaw = msg?.content ?? "";
    break;
  }

  // ── Validate + bounded Repair ───────────────────────────────────────────────
  let validation = tryParseAndValidate(finalRaw, opts.zodSchema);
  if (validation.ok) {
    return { value: validation.data, warnings, usage: totalUsage };
  }

  for (let attempt = 0; attempt < repairAttempts; attempt++) {
    checkDeadlineOrAbort();
    if (deadlineAt - Date.now() < 15_000) {
      warnings.push("Skipped JSON validation repair near agent deadline.");
      break;
    }

    messages.push({ role: "assistant", content: finalRaw });
    messages.push({
      role: "user",
      content: `Your JSON failed validation:\n${validation.issues.join("\n")}\nReturn the corrected complete JSON object only.`,
    });

    const repairTurn = await invokeChat({
      messages,
      response_format: { type: "json_object" },
      temperature: 0.2,
    });
    recordUsage(repairTurn.usage);

    finalRaw = repairTurn.completion.choices[0]?.message?.content ?? "";
    validation = tryParseAndValidate(finalRaw, opts.zodSchema);
    if (validation.ok) {
      warnings.push("LLM JSON output required 1 validation repair attempt.");
      return { value: validation.data, warnings, usage: totalUsage };
    }
  }

  throw new JsonValidationError(validation.issues, finalRaw);
}
