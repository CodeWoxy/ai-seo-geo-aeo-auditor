/**
 * POST /api/audits
 * GET /api/audits
 * Plan 09 §POST /api/audits & GET /api/audits
 */

import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createAudit, db, listAudits } from "@/db";
import { providerConfigs } from "@/db/schema";
import { apiError, parseJsonBody } from "@/lib/apiResponse";
import { normalizeBaseUrl, type LlmConfig } from "@/llm/client";
import { getDefaultEnvLlmConfig } from "@/llm/defaultConfig";
import { enqueueAudit } from "@/queue/auditWorker";
import { decryptSecret } from "@/security/crypto";
import { guardUrl, UnsafeUrlError } from "@/security/urlGuard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CreateAuditSchema = z.object({
  targetUrl: z.string().min(1, "targetUrl is required"),
  providerConfig: z
    .object({
      baseUrl: z.string().min(1, "providerConfig.baseUrl is required"),
      apiKey: z.string().min(1, "providerConfig.apiKey is required"),
      modelId: z.string().min(1, "providerConfig.modelId is required"),
      reasoningEffort: z.enum(["low", "medium", "high"]).optional(),
    })
    .optional(),
  providerId: z.string().min(1).optional(),
  crawlOptions: z
    .object({
      maxPages: z.number().int().optional(),
      maxDepth: z.number().int().optional(),
      userAgentType: z.enum(["desktop", "mobile_bot", "ai_bot"]).optional(),
      respectRobotsTxt: z.boolean().optional(),
    })
    .optional(),
  timeouts: z
    .object({
      agentTimeoutSec: z.number().int().optional(),
      synthesizerTimeoutSec: z.number().int().optional(),
    })
    .optional(),
});

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const domain = searchParams.get("domain")?.trim() || undefined;
  const limitParam = searchParams.get("limit");
  const parsedLimit = limitParam ? parseInt(limitParam, 10) : 20;
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(50, Math.max(1, parsedLimit))
    : 20;

  const audits = listAudits({ domain, limit });
  return NextResponse.json({ audits }, { status: 200 });
}

export async function POST(req: Request) {
  const body = await parseJsonBody(req, CreateAuditSchema);
  if (!body.ok) return body.response;

  const { targetUrl, providerConfig, providerId, crawlOptions, timeouts } = body.data;

  // Mutual exclusivity check
  if (providerConfig && providerId) {
    return apiError(
      400,
      "Provide either providerConfig or providerId, not both.",
      "bad_request"
    );
  }

  // SSRF guard on targetUrl BEFORE any DB write or enqueue
  let guardedTarget;
  try {
    guardedTarget = await guardUrl(targetUrl);
  } catch (err: unknown) {
    const msg =
      err instanceof UnsafeUrlError
        ? err.message
        : "Target URL is not allowed.";
    return apiError(400, msg, "unsafe_url");
  }

  // Resolve LLM config (optional: null = deterministic-only run)
  let llm: LlmConfig | null = null;
  let modelUsed: string | null = null;

  if (providerConfig) {
    try {
      await guardUrl(providerConfig.baseUrl.trim());
    } catch (err: unknown) {
      const msg =
        err instanceof UnsafeUrlError
          ? err.message
          : "Provider Base URL is not allowed.";
      return apiError(400, msg, "unsafe_url");
    }

    let normalizedBaseUrl: string;
    try {
      normalizedBaseUrl = normalizeBaseUrl(providerConfig.baseUrl);
    } catch (err: unknown) {
      return apiError(
        400,
        err instanceof Error ? err.message : "Invalid providerConfig.baseUrl.",
        "bad_request"
      );
    }

    llm = {
      baseUrl: normalizedBaseUrl,
      apiKey: providerConfig.apiKey,
      modelId: providerConfig.modelId,
      reasoningEffort: providerConfig.reasoningEffort,
    };
    modelUsed = providerConfig.modelId;
  } else if (providerId) {
    const row = db
      .select()
      .from(providerConfigs)
      .where(eq(providerConfigs.id, providerId))
      .get();

    if (!row) {
      return apiError(404, "Provider configuration not found.", "not_found");
    }

    let decryptedKey: string;
    try {
      decryptedKey = decryptSecret(row.apiKeyEncrypted);
    } catch {
      return apiError(
        500,
        "Failed to decrypt stored provider API key. Please re-save provider settings.",
        "internal"
      );
    }

    llm = {
      baseUrl: row.baseUrl,
      apiKey: decryptedKey,
      modelId: row.modelId,
      reasoningEffort: row.reasoningEffort,
    };
    modelUsed = row.modelId;
  } else {
    const envDefault = getDefaultEnvLlmConfig();
    if (envDefault) {
      try {
        await guardUrl(envDefault.baseUrl);
        llm = envDefault;
        modelUsed = envDefault.modelId;
      } catch {
        // Ignore unsafe env default baseUrl and fall back to deterministic-only
      }
    }
  }

  // Clamp crawl options
  const maxPages = Math.min(25, Math.max(1, crawlOptions?.maxPages ?? 10));
  const maxDepth = Math.min(5, Math.max(1, crawlOptions?.maxDepth ?? 3));
  const userAgentType = crawlOptions?.userAgentType ?? "desktop";
  const respectRobotsTxt = crawlOptions?.respectRobotsTxt ?? true;

  const auditId = createAudit({
    targetUrl: guardedTarget.normalized,
    domain: guardedTarget.host,
    pagesRequested: maxPages,
    modelUsed,
  });

  const agentTimeoutSec = Math.min(
    300,
    Math.max(30, timeouts?.agentTimeoutSec ?? 180)
  );
  const synthesizerTimeoutSec = Math.min(
    240,
    Math.max(30, timeouts?.synthesizerTimeoutSec ?? 120)
  );

  enqueueAudit({
    auditId,
    targetUrl: guardedTarget.normalized,
    crawlOptions: {
      maxPages,
      maxDepth,
      userAgentType,
      respectRobotsTxt,
    },
    llm,
    modelUsed,
    timeouts: {
      agentTimeoutMs: agentTimeoutSec * 1000,
      synthesizerTimeoutMs: synthesizerTimeoutSec * 1000,
    },
  });

  return NextResponse.json(
    {
      auditId,
      streamUrl: `/api/audits/${auditId}/stream`,
    },
    { status: 202 }
  );
}
