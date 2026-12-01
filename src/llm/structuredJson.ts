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
  shouldAbort?: () => boolean;
  onUsage?: (u: LlmUsage) => void;
}): Promise<{ value: T; warnings: string[]; usage: LlmUsage }> {
  const maxRounds = opts.toolBudget?.maxRounds ?? 3;
  const maxCalls = opts.toolBudget?.maxCalls ?? 6;
  const repairAttempts = opts.repairAttempts ?? 1;
  const warnings: string[] = [];

  let totalUsage: LlmUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const recordUsage = (u: LlmUsage) => {
    totalUsage = addUsage(totalUsage, u);
    opts.onUsage?.(u);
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
    if (opts.shouldAbort?.()) {
      throw new Error("Audit aborted");
    }

    const allowToolsThisTurn = hasTools && round < maxRounds && callsUsed < maxCalls;

    const { completion, usage } = await callChatCompletion(opts.client, opts.cfg, {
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
        if (opts.shouldAbort?.()) {
          throw new Error("Audit aborted");
        }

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
        const finalTurn = await callChatCompletion(opts.client, opts.cfg, {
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

  // ── Validate + 1-attempt Repair ─────────────────────────────────────────────
  let validation = tryParseAndValidate(finalRaw, opts.zodSchema);
  if (validation.ok) {
    return { value: validation.data, warnings, usage: totalUsage };
  }

  for (let attempt = 0; attempt < repairAttempts; attempt++) {
    if (opts.shouldAbort?.()) {
      throw new Error("Audit aborted");
    }

    messages.push({ role: "assistant", content: finalRaw });
    messages.push({
      role: "user",
      content: `Your JSON failed validation:\n${validation.issues.join("\n")}\nReturn the corrected complete JSON object only.`,
    });

    const repairTurn = await callChatCompletion(opts.client, opts.cfg, {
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
