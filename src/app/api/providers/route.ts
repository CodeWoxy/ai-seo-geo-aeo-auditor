/**
 * GET /api/providers
 * POST /api/providers
 * Plan 09 §GET /api/providers & POST /api/providers
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { listProviders, upsertProvider } from "@/db";
import { apiError, parseJsonBody } from "@/lib/apiResponse";
import { normalizeBaseUrl } from "@/llm/client";
import { getDefaultEnvProviderInfo } from "@/llm/defaultConfig";
import { encryptSecret } from "@/security/crypto";
import { guardUrl, UnsafeUrlError } from "@/security/urlGuard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UpsertProviderSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1, "name is required"),
  baseUrl: z.string().min(1, "baseUrl is required"),
  apiKey: z.string().optional(),
  modelId: z.string().min(1, "modelId is required"),
  reasoningEffort: z.enum(["low", "medium", "high"]).optional(),
  defaultMaxPages: z.number().int().optional(),
  isDefault: z.boolean().optional(),
});

export async function GET() {
  const providers = listProviders();
  const defaultEnvProvider = getDefaultEnvProviderInfo();
  return NextResponse.json(
    { providers, defaultEnvProvider },
    { status: 200 }
  );
}

export async function POST(req: Request) {
  const body = await parseJsonBody(req, UpsertProviderSchema);
  if (!body.ok) return body.response;

  const data = body.data;

  // On create (no id), apiKey is required
  if (!data.id && (!data.apiKey || data.apiKey.trim().length === 0)) {
    return apiError(
      400,
      "apiKey is required when creating a new provider.",
      "bad_request"
    );
  }

  try {
    await guardUrl(data.baseUrl.trim());
  } catch (err: unknown) {
    const msg =
      err instanceof UnsafeUrlError
        ? err.message
        : "Provider Base URL is not allowed.";
    return apiError(400, msg, "unsafe_url");
  }

  let normalizedBaseUrl: string;
  try {
    normalizedBaseUrl = normalizeBaseUrl(data.baseUrl);
  } catch (err: unknown) {
    return apiError(
      400,
      err instanceof Error ? err.message : "Invalid baseUrl.",
      "bad_request"
    );
  }

  const apiKeyEncrypted =
    data.apiKey && data.apiKey.trim().length > 0
      ? encryptSecret(data.apiKey.trim())
      : undefined;

  try {
    const provider = upsertProvider({
      id: data.id,
      name: data.name.trim(),
      baseUrl: normalizedBaseUrl,
      apiKeyEncrypted,
      modelId: data.modelId.trim(),
      reasoningEffort: data.reasoningEffort,
      defaultMaxPages: data.defaultMaxPages,
      isDefault: data.isDefault,
    });
    return NextResponse.json({ provider }, { status: 201 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Failed to save provider.";
    if (msg.startsWith("Provider not found")) {
      return apiError(404, msg, "not_found");
    }
    return apiError(500, msg, "internal");
  }
}
