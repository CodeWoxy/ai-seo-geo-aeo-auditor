/**
 * src/llm/orchestrator.ts
 * Multi-agent orchestrator: runs Agents 1–3 in parallel with hard per-agent
 * deadlines, then Agent 4 synthesis with fast deterministic fallback and
 * reproducible deterministic-base scoring.
 */

import type { Browser } from "playwright";
import type { ZodType, ZodTypeDef } from "zod";
import { normalizeCrawlUrl, type CrawlResult } from "@/crawler/crawlEngine";
import {
  computeDeterministicBaseline,
  type DeterministicBaseline,
  type DeterministicFindings,
} from "@/crawler/deterministicRules";
import type { CompactTelemetryContext } from "@/crawler/telemetry";
import {
  zAgentVerdict,
  zFinalReport,
  zSchemaGeoVerdict,
  type AgentExecutionStatus,
  type AgentRunInfo,
  type AgentVerdict,
  type FinalReport,
  type GeneratedAssets,
  type IssueCategory,
  type IssueDraft,
  type ReportExecutionMeta,
  type SchemaGeoVerdict,
  type Severity,
} from "@/skills/contracts";
import {
  buildAgentSystemPrompt,
  buildAgentUserPrompt,
  loadSkill,
} from "@/skills/skillLoader";
import { dispatchTool, openAiToolDefs, type ToolContext } from "@/tools/registry";
import { validateStructuredData } from "@/tools/validateStructuredData";
import {
  addUsage,
  makeClient,
  type LlmConfig,
  type LlmUsage,
} from "./client";
import { AgentTimeoutError, generateJson } from "./structuredJson";

// ─── Types ─────────────────────────────────────────────────────────────────────

export type OrchestrationEvent = (
  evt:
    | { type: "agent_started"; agent: string; deadlineMs: number }
    | { type: "agent_update"; agent: string; message: string }
    | {
        type: "agent_finished";
        agent: string;
        status: AgentExecutionStatus;
        elapsedMs: number;
        score: number | null;
        issueCount: number;
        error?: string;
      }
    | { type: "usage"; tokens: number }
) => void;

export class AuditAbortedError extends Error {
  constructor(message = "Audit was cancelled.") {
    super(message);
    this.name = "AuditAbortedError";
  }
}

const AGENT_TOOLS = [
  "validate_structured_data",
  "check_url_batch_status",
  "measure_core_vitals",
];

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const NOVEL_LLM_PENALTY: Record<Severity, number> = {
  critical: 4,
  high: 2,
  medium: 1,
  low: 1,
};

const MAX_LLM_DELTA_PER_CATEGORY = 5;

// ─── Helpers: Asset & Issue Reconciliation (P2-9 + P0-4) ───────────────────────

function safeNormUrl(raw: string): string | null {
  try {
    return normalizeCrawlUrl(raw.trim());
  } catch {
    return null;
  }
}

export function sanitizeGeneratedAssets(
  assets: GeneratedAssets,
  crawl: CrawlResult | undefined,
  warnings: string[]
): GeneratedAssets {
  if (!crawl || crawl.pages.length === 0) return assets;

  const crawledSet = new Set<string>();
  const linkedSet = new Set<string>();

  for (const p of crawl.pages) {
    const f = safeNormUrl(p.finalUrl || p.url);
    const u = safeNormUrl(p.url);
    if (f) crawledSet.add(f);
    if (u) crawledSet.add(u);
    for (const link of p.linkStats.internalLinkUrls ?? []) {
      const nl = safeNormUrl(link);
      if (nl) linkedSet.add(nl);
    }
  }

  let llmsTxtDraft = assets.llmsTxtDraft;
  if (llmsTxtDraft) {
    const keptLines: string[] = [];
    for (const line of llmsTxtDraft.split(/\r?\n/)) {
      const mdLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
      let match: RegExpExecArray | null;
      let dropLine = false;
      let hasUncrawledLinked = false;
      const lineLinks: string[] = [];

      while ((match = mdLinkRegex.exec(line)) !== null) {
        lineLinks.push(match[2]);
      }

      for (const href of lineLinks) {
        const norm = safeNormUrl(href);
        if (norm && crawledSet.has(norm)) {
          continue;
        }
        if (norm && linkedSet.has(norm)) {
          hasUncrawledLinked = true;
        } else {
          dropLine = true;
          warnings.push(`Removed unverified/uncrawled URL from llmsTxtDraft: ${href}`);
          break;
        }
      }

      if (dropLine) continue;
      if (hasUncrawledLinked && !/linked,\s*not crawled/i.test(line)) {
        keptLines.push(`${line} (linked, not crawled)`);
      } else {
        keptLines.push(line);
      }
    }
    llmsTxtDraft = keptLines.join("\n").trim() || null;
  }

  let recommendedJsonLd = assets.recommendedJsonLd;
  if (recommendedJsonLd && recommendedJsonLd.length > 0) {
    const filtered = recommendedJsonLd.filter((entry) => {
      const norm = safeNormUrl(entry.pageUrl);
      if (norm && crawledSet.has(norm)) return true;
      warnings.push(
        `Removed JSON-LD recommendation for uncrawled URL: ${entry.pageUrl}`
      );
      return false;
    });
    recommendedJsonLd = filtered.length > 0 ? filtered : null;
  }

  return {
    llmsTxtDraft,
    robotsTxtSnippet: assets.robotsTxtSnippet,
    recommendedJsonLd,
  };
}

function reconcileCrawledCountText(
  text: string,
  actualCrawledCount: number
): string {
  return text.replace(
    /\b(\d+)\s+content-rich\s+pages\b/gi,
    (_full, numStr: string) => {
      const num = parseInt(numStr, 10);
      if (num === actualCrawledCount) return `${actualCrawledCount} crawled pages`;
      return `${actualCrawledCount} crawled pages`;
    }
  );
}

function normalizeIssueKey(issue: IssueDraft): string {
  return `${issue.category}:${issue.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
}

function mergeIssuesWithBaseline(
  baselineIssues: IssueDraft[],
  llmIssues: IssueDraft[],
  actualCrawledCount?: number
): { merged: IssueDraft[]; novelLlmIssues: IssueDraft[] } {
  const merged: IssueDraft[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();

  for (const base of baselineIssues) {
    merged.push(base);
    seenIds.add(base.id);
    seenKeys.add(normalizeIssueKey(base));
  }

  const novelLlmIssues: IssueDraft[] = [];
  for (const rawIssue of llmIssues) {
    const issue =
      typeof actualCrawledCount === "number"
        ? {
            ...rawIssue,
            evidence: reconcileCrawledCountText(
              rawIssue.evidence,
              actualCrawledCount
            ),
          }
        : rawIssue;

    const key = normalizeIssueKey(issue);
    if (seenIds.has(issue.id) || seenKeys.has(key)) {
      continue;
    }

    // Also skip obvious semantic overlap on key deterministic topics
    const lowerTitle = issue.title.toLowerCase();
    const overlapsBaseline = baselineIssues.some((b) => {
      if (b.category !== issue.category) return false;
      const bt = b.title.toLowerCase();
      if (
        (bt.includes("robots.txt") && lowerTitle.includes("robots.txt")) ||
        (bt.includes("llms.txt") && lowerTitle.includes("llms.txt")) ||
        (bt.includes("json-ld") && lowerTitle.includes("json-ld")) ||
        (bt.includes("og:image") && lowerTitle.includes("og:image")) ||
        (bt.includes("meta description") && lowerTitle.includes("meta description")) ||
        (bt.includes("<h1>") && lowerTitle.includes("h1")) ||
        (bt.includes("<title>") && lowerTitle.includes("title")) ||
        (bt.includes("http") && bt.includes("redirect") && lowerTitle.includes("redirect") && lowerTitle.includes("http"))
      ) {
        return true;
      }
      return false;
    });

    seenIds.add(issue.id);
    seenKeys.add(key);
    merged.push(issue);
    if (!overlapsBaseline) {
      novelLlmIssues.push(issue);
    }
  }

  merged.sort((a, b) => {
    const sDiff = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
    if (sDiff !== 0) return sDiff;
    return a.category.localeCompare(b.category);
  });

  return { merged, novelLlmIssues };
}

function anchorScoresToBaseline(
  baseline: DeterministicBaseline,
  novelLlmIssues: IssueDraft[]
): {
  overallScore: number;
  categoryScores: FinalReport["categoryScores"];
} {
  const applyBoundedDelta = (baseScore: number, cat: IssueCategory): number => {
    const novel = novelLlmIssues.filter((i) => i.category === cat);
    const extraPenalty = Math.min(
      MAX_LLM_DELTA_PER_CATEGORY,
      novel.reduce((sum, i) => sum + (NOVEL_LLM_PENALTY[i.severity] ?? 1), 0)
    );
    return Math.max(0, Math.min(100, baseScore - extraPenalty));
  };

  const technical = applyBoundedDelta(baseline.categoryScores.technical, "Technical");
  const onPage = applyBoundedDelta(baseline.categoryScores.onPage, "On-Page");
  const contentAndEEAT = applyBoundedDelta(
    baseline.categoryScores.contentAndEEAT,
    "Content & E-E-A-T"
  );
  const schemaAndGEO = applyBoundedDelta(
    baseline.categoryScores.schemaAndGEO,
    "Schema & GEO"
  );

  // Plan 00 invariant: weights 0.30 / 0.25 / 0.20 / 0.25, rounded once
  const overallScore = Math.round(
    technical * 0.3 +
      onPage * 0.25 +
      contentAndEEAT * 0.2 +
      schemaAndGEO * 0.25
  );

  return {
    overallScore,
    categoryScores: { technical, onPage, contentAndEEAT, schemaAndGEO },
  };
}

// ─── Deterministic Fallback Scorer ─────────────────────────────────────────────

const FALLBACK_PENALTY: Record<IssueDraft["severity"], number> = {
  critical: 18,
  high: 9,
  medium: 5,
  low: 2,
};

function scoreCategoryWithoutBaseline(
  issues: IssueDraft[],
  category: IssueCategory
): number {
  const penalty = issues
    .filter((i) => i.category === category)
    .reduce((sum, issue) => sum + (FALLBACK_PENALTY[issue.severity] ?? 5), 0);
  return Math.max(0, Math.min(100, 100 - penalty));
}

export function buildFallbackReport(input: {
  agentOutputs: {
    technical?: AgentVerdict;
    onpage_eeat?: AgentVerdict;
    schema_geo?: SchemaGeoVerdict;
  };
  warnings: string[];
  baseline?: DeterministicBaseline;
  crawl?: CrawlResult;
  executionMeta?: ReportExecutionMeta;
  summaryNote?: string;
}): FinalReport {
  const llmIssues: IssueDraft[] = [
    ...(input.agentOutputs.technical?.issues ?? []),
    ...(input.agentOutputs.onpage_eeat?.issues ?? []),
    ...(input.agentOutputs.schema_geo?.issues ?? []),
  ];

  const mergedResult = input.baseline
    ? mergeIssuesWithBaseline(
        input.baseline.issues,
        llmIssues,
        input.crawl?.pages.length
      )
    : { merged: llmIssues, novelLlmIssues: llmIssues };

  const scores = input.baseline
    ? anchorScoresToBaseline(input.baseline, mergedResult.novelLlmIssues)
    : (() => {
        const technical = scoreCategoryWithoutBaseline(mergedResult.merged, "Technical");
        const onPage = scoreCategoryWithoutBaseline(mergedResult.merged, "On-Page");
        const contentAndEEAT = scoreCategoryWithoutBaseline(
          mergedResult.merged,
          "Content & E-E-A-T"
        );
        const schemaAndGEO = scoreCategoryWithoutBaseline(
          mergedResult.merged,
          "Schema & GEO"
        );
        return {
          overallScore: Math.round(
            technical * 0.3 +
              onPage * 0.25 +
              contentAndEEAT * 0.2 +
              schemaAndGEO * 0.25
          ),
          categoryScores: { technical, onPage, contentAndEEAT, schemaAndGEO },
        };
      })();

  const rawAssets: GeneratedAssets = input.agentOutputs.schema_geo
    ?.generatedAssets ?? {
    llmsTxtDraft: null,
    robotsTxtSnippet: null,
    recommendedJsonLd: null,
  };

  const warnings = [...input.warnings];
  const generatedAssets = sanitizeGeneratedAssets(rawAssets, input.crawl, warnings);

  return {
    executiveSummary:
      input.summaryNote ??
      "Completed using deterministic rules and synthesis fallback. Scores are anchored to deterministic crawl and raw-HTML/rendered-DOM checks.",
    overallScore: scores.overallScore,
    categoryScores: scores.categoryScores,
    issues: mergedResult.merged,
    quickWins: mergedResult.merged
      .filter((i) => i.severity === "critical" || i.severity === "high")
      .slice(0, 5)
      .map((i) => ({
        title: i.title,
        expectedGain: i.impact,
        effort: "hours" as const,
        fixSummary: i.fixSummary,
      })),
    generatedAssets,
    warnings: Array.from(new Set(warnings)),
    ...(input.executionMeta ? { executionMeta: input.executionMeta } : {}),
  };
}

// ─── Main Orchestrator ─────────────────────────────────────────────────────────

export async function runAgents(input: {
  telemetry: CompactTelemetryContext;
  findings: DeterministicFindings;
  crawl: CrawlResult;
  cfg: LlmConfig;
  browser: Browser | null;
  agentTimeoutMs?: number;
  synthesizerTimeoutMs?: number;
  shouldAbort: () => boolean;
  onEvent: OrchestrationEvent;
}): Promise<{ report: FinalReport; usage: LlmUsage; warnings: string[] }> {
  if (input.shouldAbort()) {
    throw new AuditAbortedError();
  }

  const orchestratorStart = Date.now();
  const agentTimeoutMs = Math.max(
    30_000,
    Math.min(300_000, input.agentTimeoutMs ?? 180_000)
  );
  const synthesizerTimeoutMs = Math.max(
    30_000,
    Math.min(240_000, input.synthesizerTimeoutMs ?? 120_000)
  );

  const client = makeClient(input.cfg, Math.min(agentTimeoutMs, 150_000));
  const toolDefs = openAiToolDefs(AGENT_TOOLS);
  const telemetryJson = JSON.stringify(input.telemetry);
  const warnings: string[] = [];
  const baseline = computeDeterministicBaseline(input.crawl, input.findings);

  let totalUsage: LlmUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const handleUsage = (u: LlmUsage) => {
    totalUsage = addUsage(totalUsage, u);
    input.onEvent({ type: "usage", tokens: u.totalTokens });
  };

  const toolCtx: ToolContext = {
    origin: input.telemetry.origin,
    browser: input.browser,
    uaProfile: String(input.telemetry.crawlOptions.userAgentType ?? "desktop"),
  };

  const makeToolHandler = (agentName: string) => async (name: string, args: unknown) => {
    const argsJson = typeof args === "string" ? args : JSON.stringify(args);
    input.onEvent({
      type: "agent_update",
      agent: agentName,
      message: `Agent ${agentName}: calling ${name}`,
    });

    if (name === "validate_structured_data") {
      try {
        const parsed = JSON.parse(argsJson) as { url?: string };
        if (parsed.url) {
          const cached = input.crawl.pageCache.get(parsed.url);
          if (cached) {
            return validateStructuredData({ url: parsed.url }, { pageResult: cached });
          }
        }
      } catch {
        // fall through to dispatchTool
      }
    }

    return dispatchTool(name, argsJson, toolCtx);
  };

  const agentStatuses: ReportExecutionMeta["agentStatuses"] = {
    technical: { status: "unavailable", elapsedMs: 0, issueCount: 0 },
    onpage_eeat: { status: "unavailable", elapsedMs: 0, issueCount: 0 },
    schema_geo: { status: "unavailable", elapsedMs: 0, issueCount: 0 },
    remediation_synthesizer: { status: "unavailable", elapsedMs: 0, issueCount: 0 },
  };

  // ── Phase D1: Agents 1–3 in parallel with hard deadlines ────────────────────
  const techSkill = loadSkill("technical");
  const onpageSkill = loadSkill("onpage_eeat");
  const schemaSkill = loadSkill("schema_geo");

  const runSpecialist = async <T extends AgentVerdict>(
    agentId: "technical" | "onpage_eeat" | "schema_geo",
    skill: ReturnType<typeof loadSkill>,
    zodSchema: ZodType<T, ZodTypeDef, unknown>,
    staggerMs = 0
  ): Promise<{ value: T; elapsedMs: number }> => {
    if (staggerMs > 0) {
      await new Promise((r) => setTimeout(r, staggerMs));
    }
    const agentStart = Date.now();
    input.onEvent({
      type: "agent_started",
      agent: agentId,
      deadlineMs: agentTimeoutMs,
    });

    try {
      const system = buildAgentSystemPrompt(skill);
      const user = buildAgentUserPrompt({
        telemetryJson,
        origin: input.telemetry.origin,
        toolNames: AGENT_TOOLS,
      });

      const res = await generateJson<T>({
        client,
        cfg: input.cfg,
        system,
        user,
        zodSchema,
        tools: toolDefs,
        onToolCall: makeToolHandler(agentId),
        toolBudget: { maxRounds: 3, maxCalls: 6 },
        repairAttempts: 1,
        deadlineMs: agentTimeoutMs,
        shouldAbort: input.shouldAbort,
        onStatus: (msg) =>
          input.onEvent({
            type: "agent_update",
            agent: agentId,
            message: `Agent ${agentId}: ${msg}`,
          }),
        onUsage: handleUsage,
      });

      const elapsedMs = Date.now() - agentStart;
      for (const w of res.warnings) warnings.push(`[${agentId}] ${w}`);
      agentStatuses[agentId] = {
        status: "done",
        elapsedMs,
        issueCount: res.value.issues.length,
      };
      input.onEvent({
        type: "agent_finished",
        agent: agentId,
        status: "done",
        elapsedMs,
        score: res.value.score,
        issueCount: res.value.issues.length,
      });
      return { value: res.value, elapsedMs };
    } catch (err: unknown) {
      const elapsedMs = Date.now() - agentStart;
      const isTimeout = err instanceof AgentTimeoutError;
      const status: AgentExecutionStatus = isTimeout ? "timed_out" : "unavailable";
      const reason = err instanceof Error ? err.message : String(err);
      agentStatuses[agentId] = {
        status,
        elapsedMs,
        issueCount: 0,
        error: reason,
      };
      warnings.push(
        isTimeout
          ? `Agent ${agentId} timed out after ${Math.round(elapsedMs / 1000)}s (agent unavailable; deterministic baseline kept).`
          : `Agent ${agentId} unavailable: ${reason} (deterministic baseline kept).`
      );
      input.onEvent({
        type: "agent_finished",
        agent: agentId,
        status,
        elapsedMs,
        score: null,
        issueCount: 0,
        error: reason,
      });
      throw err;
    }
  };

  const [techResult, onpageResult, schemaResult] = await Promise.allSettled([
    runSpecialist<AgentVerdict>("technical", techSkill, zAgentVerdict, 0),
    runSpecialist<AgentVerdict>("onpage_eeat", onpageSkill, zAgentVerdict, 400),
    runSpecialist<SchemaGeoVerdict>("schema_geo", schemaSkill, zSchemaGeoVerdict, 800),
  ]);

  if (input.shouldAbort()) {
    throw new AuditAbortedError();
  }

  const agentOutputs: {
    technical?: AgentVerdict;
    onpage_eeat?: AgentVerdict;
    schema_geo?: SchemaGeoVerdict;
  } = {};

  if (techResult.status === "fulfilled") agentOutputs.technical = techResult.value.value;
  if (onpageResult.status === "fulfilled") agentOutputs.onpage_eeat = onpageResult.value.value;
  if (schemaResult.status === "fulfilled") agentOutputs.schema_geo = schemaResult.value.value;

  // ── Phase D2: Agent 4 Remediation Synthesizer (fast-fail deadline) ───────────
  const synthSkill = loadSkill("remediation_synthesizer");
  const synthStart = Date.now();
  input.onEvent({
    type: "agent_started",
    agent: "remediation_synthesizer",
    deadlineMs: synthesizerTimeoutMs,
  });

  let report: FinalReport;
  const rawPreservedAssets: GeneratedAssets = agentOutputs.schema_geo
    ?.generatedAssets ?? {
    llmsTxtDraft: null,
    robotsTxtSnippet: null,
    recommendedJsonLd: null,
  };
  const sanitizedAssets = sanitizeGeneratedAssets(
    rawPreservedAssets,
    input.crawl,
    warnings
  );

  let synthesisMode: ReportExecutionMeta["synthesisMode"] = "llm";
  let synthesisReason: string | null = null;

  try {
    const synthSystem = buildAgentSystemPrompt(synthSkill);
    const compactAgentOutputs = {
      ...agentOutputs,
      ...(agentOutputs.schema_geo
        ? {
            schema_geo: {
              agent: agentOutputs.schema_geo.agent,
              score: agentOutputs.schema_geo.score,
              issues: agentOutputs.schema_geo.issues,
              generatedAssets: {
                llmsTxtDraft: sanitizedAssets.llmsTxtDraft
                  ? "[preserved verbatim]"
                  : null,
                robotsTxtSnippet: sanitizedAssets.robotsTxtSnippet
                  ? "[preserved verbatim]"
                  : null,
                recommendedJsonLd: sanitizedAssets.recommendedJsonLd
                  ? `[${sanitizedAssets.recommendedJsonLd.length} blocks preserved verbatim]`
                  : null,
              },
            },
          }
        : {}),
    };

    const synthUser = JSON.stringify({
      origin: input.telemetry.origin,
      crawledUrls: input.telemetry.crawledUrls,
      pagesCrawled: input.crawl.pages.length,
      deterministicBaselineScores: baseline.categoryScores,
      agentOutputs: compactAgentOutputs,
      warnings,
    });

    const synthRes = await generateJson<FinalReport>({
      client,
      cfg: input.cfg,
      system: synthSystem,
      user: synthUser,
      zodSchema: zFinalReport,
      repairAttempts: 1,
      deadlineMs: synthesizerTimeoutMs,
      shouldAbort: input.shouldAbort,
      onStatus: (msg) =>
        input.onEvent({
          type: "agent_update",
          agent: "remediation_synthesizer",
          message: `Agent remediation_synthesizer: ${msg}`,
        }),
      onUsage: handleUsage,
    });

    const synthElapsed = Date.now() - synthStart;
    for (const w of synthRes.warnings) warnings.push(`[remediation_synthesizer] ${w}`);

    const merged = mergeIssuesWithBaseline(
      baseline.issues,
      synthRes.value.issues,
      input.crawl.pages.length
    );
    const anchored = anchorScoresToBaseline(baseline, merged.novelLlmIssues);

    agentStatuses.remediation_synthesizer = {
      status: "done",
      elapsedMs: synthElapsed,
      issueCount: merged.merged.length,
    };

    const executionMeta: ReportExecutionMeta = {
      modelUsed: input.cfg.modelId,
      synthesisMode: "llm",
      synthesisReason: null,
      totalTokens: totalUsage.totalTokens,
      durationMs: Date.now() - orchestratorStart,
      agentStatuses,
    };

    report = {
      ...synthRes.value,
      overallScore: anchored.overallScore,
      categoryScores: anchored.categoryScores,
      issues: merged.merged,
      generatedAssets: sanitizedAssets,
      warnings: Array.from(new Set([...warnings, ...(synthRes.value.warnings ?? [])])),
      executionMeta,
    };

    input.onEvent({
      type: "agent_finished",
      agent: "remediation_synthesizer",
      status: "done",
      elapsedMs: synthElapsed,
      score: report.overallScore,
      issueCount: report.issues.length,
    });
  } catch (err: unknown) {
    if (err instanceof AuditAbortedError || input.shouldAbort()) {
      throw new AuditAbortedError();
    }
    const synthElapsed = Date.now() - synthStart;
    const isTimeout = err instanceof AgentTimeoutError;
    const reason = err instanceof Error ? err.message : String(err);
    synthesisMode = "deterministic_fallback";
    synthesisReason = isTimeout
      ? "deterministic synthesis — LLM synthesis timed out"
      : `deterministic synthesis — LLM synthesis failed (${reason})`;

    warnings.push(
      isTimeout
        ? `deterministic synthesis — LLM synthesis timed out after ${Math.round(synthElapsed / 1000)}s.`
        : `deterministic synthesis — Agent remediation_synthesizer failed: ${reason}.`
    );

    agentStatuses.remediation_synthesizer = {
      status: isTimeout ? "timed_out" : "fallback",
      elapsedMs: synthElapsed,
      issueCount: 0,
      error: reason,
    };

    const executionMeta: ReportExecutionMeta = {
      modelUsed: input.cfg.modelId,
      synthesisMode,
      synthesisReason,
      totalTokens: totalUsage.totalTokens,
      durationMs: Date.now() - orchestratorStart,
      agentStatuses,
    };

    report = buildFallbackReport({
      agentOutputs,
      warnings,
      baseline,
      crawl: input.crawl,
      executionMeta,
      summaryNote: isTimeout
        ? "Completed using deterministic synthesis (LLM synthesis timed out). Scores reflect deterministic crawl, raw-HTML vs rendered-DOM checks, and completed specialist findings."
        : "Completed using deterministic synthesis fallback. Scores reflect deterministic crawl, raw-HTML vs rendered-DOM checks, and completed specialist findings.",
    });

    input.onEvent({
      type: "agent_finished",
      agent: "remediation_synthesizer",
      status: isTimeout ? "timed_out" : "fallback",
      elapsedMs: synthElapsed,
      score: report.overallScore,
      issueCount: report.issues.length,
      error: synthesisReason,
    });
  }

  return { report, usage: totalUsage, warnings };
}
