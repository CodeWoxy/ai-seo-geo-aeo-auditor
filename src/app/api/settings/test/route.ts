/**
 * POST /api/settings/test
 * Plan 09 §POST /api/settings/test
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJsonBody } from "@/lib/apiResponse";
import { normalizeBaseUrl, testConnection } from "@/llm/client";
import { guardUrl, UnsafeUrlError } from "@/security/urlGuard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TestSettingsSchema = z.object({
  baseUrl: z.string().min(1, "baseUrl is required"),
  apiKey: z.string().min(1, "apiKey is required"),
  modelId: z.string().min(1, "modelId is required"),
  reasoningEffort: z.enum(["low", "medium", "high"]).optional(),
});

export async function POST(req: Request) {
  const body = await parseJsonBody(req, TestSettingsSchema);
  if (!body.ok) return body.response;

  const { baseUrl, apiKey, modelId, reasoningEffort } = body.data;

  try {
    await guardUrl(baseUrl.trim());
  } catch (err: unknown) {
    const msg =
      err instanceof UnsafeUrlError
        ? err.message
        : "Provider Base URL is not allowed.";
    return apiError(400, msg, "unsafe_url");
  }

  let normalizedBaseUrl: string;
  try {
    normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  } catch (err: unknown) {
    return apiError(
      400,
      err instanceof Error ? err.message : "Invalid baseUrl.",
      "bad_request"
    );
  }

  const result = await testConnection({
    baseUrl: normalizedBaseUrl,
    apiKey,
    modelId,
    reasoningEffort,
  });

  return NextResponse.json(result, { status: 200 });
}
