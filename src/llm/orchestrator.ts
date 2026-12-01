/**
 * src/llm/orchestrator.ts
 * Multi-agent orchestrator: runs Agents 1–3 in parallel with bounded tool loops,
 * then Agent 4 synthesis (with deterministic fallback scorer on failure).
 * Plan 07 §orchestrator.ts
 */

import type { Browser } from "playwright";
import type { ZodType, ZodTypeDef } from "zod";
import type { CrawlResult } from "@/crawler/crawlEngine";
import type { DeterministicFindings } from "@/crawler/deterministicRules";
import type { CompactTelemetryContext } from "@/crawler/telemetry";
import {
  zAgentVerdict,
  zFinalReport,
  zSchemaGeoVerdict,
  type AgentVerdict,
  type FinalReport,
  type GeneratedAssets,
  type IssueCategory,
  type IssueDraft,
  type SchemaGeoVerdict,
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
import { generateJson } from "./structuredJson";

// ─── Types ─────────────────────────────────────────────────────────────────────

export type OrchestrationEvent = (
  evt:
    | { type: "agent_started"; agent: string }
    | { type: "agent_update"; agent: string; message: string }
    | { type: "agent_finished"; agent: string; score: number | null; issueCount: number }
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

// ─── Deterministic Fallback Scorer ─────────────────────────────────────────────

const SEVERITY_PENALTY: Record<IssueDraft["severity"], number> = {
  critical: 18,
  high: 10,
  medium: 5,
  low: 2,
};

function scoreCategoryFromIssues(
  issues: IssueDraft[],
  category: IssueCategory,
  agentScore?: number
): number {
  const catIssues = issues.filter((i) => i.category === category);
  if (catIssues.length === 0 && typeof agentScore === "number") {
    return Math.max(0, Math.min(100, Math.round(agentScore)));
  }
  const penalty = catIssues.reduce(
    (sum, issue) => sum + (SEVERITY_PENALTY[issue.severity] ?? 5),
    0
  );
  const computed = Math.max(0, Math.min(100, 100 - penalty));
  if (typeof agentScore === "number") {
    return Math.round((agentScore + computed) / 2);
  }
  return computed;
}

export function buildFallbackReport(input: {
  agentOutputs: {
    technical?: AgentVerdict;
    onpage_eeat?: AgentVerdict;
    schema_geo?: SchemaGeoVerdict;
  };
  warnings: string[];
}): FinalReport {
  const allIssues: IssueDraft[] = [
    ...(input.agentOutputs.technical?.issues ?? []),
    ...(input.agentOutputs.onpage_eeat?.issues ?? []),
    ...(input.agentOutputs.schema_geo?.issues ?? []),
  ];

  const technical = scoreCategoryFromIssues(
    allIssues,
    "Technical",
    input.agentOutputs.technical?.score
  );
  const onPage = scoreCategoryFromIssues(
    allIssues,
    "On-Page",
    input.agentOutputs.onpage_eeat?.score
  );
  const contentAndEEAT = scoreCategoryFromIssues(
    allIssues,
    "Content & E-E-A-T",
    input.agentOutputs.onpage_eeat?.score
  );
  const schemaAndGEO = scoreCategoryFromIssues(
    allIssues,
    "Schema & GEO",
    input.agentOutputs.schema_geo?.score
  );

  // Plan 00 invariant: weights 0.30 / 0.25 / 0.20 / 0.25, rounded once
  const overallScore = Math.round(
    technical * 0.3 +
      onPage * 0.25 +
      contentAndEEAT * 0.2 +
      schemaAndGEO * 0.25
  );

  const generatedAssets: GeneratedAssets = input.agentOutputs.schema_geo
    ?.generatedAssets ?? {
    llmsTxtDraft: null,
    robotsTxtSnippet: null,
    recommendedJsonLd: null,
  };

  return {
    executiveSummary:
      "Analysis completed without full LLM synthesis. Scores and issues below reflect deterministic aggregation of surviving agent findings.",
    overallScore,
    categoryScores: {
      technical,
      onPage,
      contentAndEEAT,
      schemaAndGEO,
    },
    issues: allIssues,
    quickWins: allIssues
      .filter((i) => i.severity === "critical" || i.severity === "high")
      .slice(0, 5)
      .map((i) => ({
        title: i.title,
        expectedGain: i.impact,
        effort: "hours" as const,
        fixSummary: i.fixSummary,
      })),
    generatedAssets,
    warnings: input.warnings,
  };
}

// ─── Main Orchestrator ─────────────────────────────────────────────────────────

export async function runAgents(input: {
  telemetry: CompactTelemetryContext;
  findings: DeterministicFindings;
  crawl: CrawlResult;
  cfg: LlmConfig;
  browser: Browser | null;
  shouldAbort: () => boolean;
  onEvent: OrchestrationEvent;
}): Promise<{ report: FinalReport; usage: LlmUsage; warnings: string[] }> {
  if (input.shouldAbort()) {
    throw new AuditAbortedError();
  }

  const client = makeClient(input.cfg);
  const toolDefs = openAiToolDefs(AGENT_TOOLS);
  const telemetryJson = JSON.stringify(input.telemetry);
  const warnings: string[] = [];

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

    // Fast path: reuse crawl pageCache for validate_structured_data if cached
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
        // fall through to dispatchTool for normal validation/error reporting
      }
    }

    return dispatchTool(name, argsJson, toolCtx);
  };

  // ── Phase D1: Agents 1–3 in parallel ────────────────────────────────────────
  const techSkill = loadSkill("technical");
  const onpageSkill = loadSkill("onpage_eeat");
  const schemaSkill = loadSkill("schema_geo");

  const runSpecialist = async <T extends AgentVerdict>(
    agentId: "technical" | "onpage_eeat" | "schema_geo",
    skill: ReturnType<typeof loadSkill>,
    zodSchema: ZodType<T, ZodTypeDef, unknown>,
    staggerMs = 0
  ): Promise<T> => {
    if (staggerMs > 0) {
      await new Promise((r) => setTimeout(r, staggerMs));
    }
    input.onEvent({ type: "agent_started", agent: agentId });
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
      shouldAbort: input.shouldAbort,
      onUsage: handleUsage,
    });

    for (const w of res.warnings) warnings.push(`[${agentId}] ${w}`);
    input.onEvent({
      type: "agent_finished",
      agent: agentId,
      score: res.value.score,
      issueCount: res.value.issues.length,
    });
    return res.value;
  };

  const [techResult, onpageResult, schemaResult] = await Promise.allSettled([
    runSpecialist<AgentVerdict>("technical", techSkill, zAgentVerdict, 0),
    runSpecialist<AgentVerdict>("onpage_eeat", onpageSkill, zAgentVerdict, 500),
    runSpecialist<SchemaGeoVerdict>("schema_geo", schemaSkill, zSchemaGeoVerdict, 1000),
  ]);

  if (input.shouldAbort()) {
    throw new AuditAbortedError();
  }

  const agentOutputs: {
    technical?: AgentVerdict;
    onpage_eeat?: AgentVerdict;
    schema_geo?: SchemaGeoVerdict;
  } = {};

  if (techResult.status === "fulfilled") {
    agentOutputs.technical = techResult.value;
  } else {
    const reason =
      techResult.reason instanceof Error ? techResult.reason.message : String(techResult.reason);
    warnings.push(`Agent technical failed: ${reason}`);
    input.onEvent({ type: "agent_finished", agent: "technical", score: null, issueCount: 0 });
  }

  if (onpageResult.status === "fulfilled") {
    agentOutputs.onpage_eeat = onpageResult.value;
  } else {
    const reason =
      onpageResult.reason instanceof Error
        ? onpageResult.reason.message
        : String(onpageResult.reason);
    warnings.push(`Agent onpage_eeat failed: ${reason}`);
    input.onEvent({ type: "agent_finished", agent: "onpage_eeat", score: null, issueCount: 0 });
  }

  if (schemaResult.status === "fulfilled") {
    agentOutputs.schema_geo = schemaResult.value;
  } else {
    const reason =
      schemaResult.reason instanceof Error
        ? schemaResult.reason.message
        : String(schemaResult.reason);
    warnings.push(`Agent schema_geo failed: ${reason}`);
    input.onEvent({ type: "agent_finished", agent: "schema_geo", score: null, issueCount: 0 });
  }

  // ── Phase D2: Agent 4 Remediation Synthesizer ───────────────────────────────
  const synthSkill = loadSkill("remediation_synthesizer");
  input.onEvent({ type: "agent_started", agent: "remediation_synthesizer" });

  let report: FinalReport;
  const preservedAssets: GeneratedAssets = agentOutputs.schema_geo
    ?.generatedAssets ?? {
    llmsTxtDraft: null,
    robotsTxtSnippet: null,
    recommendedJsonLd: null,
  };

  try {
    const synthSystem = buildAgentSystemPrompt(synthSkill);
    // Avoid forcing Agent 4 to echo large generatedAssets verbatim (preserved directly below)
    const compactAgentOutputs = {
      ...agentOutputs,
      ...(agentOutputs.schema_geo
        ? {
            schema_geo: {
              agent: agentOutputs.schema_geo.agent,
              score: agentOutputs.schema_geo.score,
              issues: agentOutputs.schema_geo.issues,
              generatedAssets: {
                llmsTxtDraft: preservedAssets.llmsTxtDraft
                  ? "[preserved verbatim]"
                  : null,
                robotsTxtSnippet: preservedAssets.robotsTxtSnippet
                  ? "[preserved verbatim]"
                  : null,
                recommendedJsonLd: preservedAssets.recommendedJsonLd
                  ? `[${preservedAssets.recommendedJsonLd.length} blocks preserved verbatim]`
                  : null,
              },
            },
          }
        : {}),
    };
    const synthUser = JSON.stringify({
      origin: input.telemetry.origin,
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
      shouldAbort: input.shouldAbort,
      onUsage: handleUsage,
    });

    for (const w of synthRes.warnings) warnings.push(`[remediation_synthesizer] ${w}`);
    report = {
      ...synthRes.value,
      generatedAssets: preservedAssets,
      warnings: [...new Set([...warnings, ...(synthRes.value.warnings ?? [])])],
    };

    input.onEvent({
      type: "agent_finished",
      agent: "remediation_synthesizer",
      score: report.overallScore,
      issueCount: report.issues.length,
    });
  } catch (err: unknown) {
    if (err instanceof AuditAbortedError || input.shouldAbort()) {
      throw new AuditAbortedError();
    }
    const reason = err instanceof Error ? err.message : String(err);
    warnings.push(`Agent remediation_synthesizer failed: ${reason}; deterministic fallback used.`);
    report = buildFallbackReport({ agentOutputs, warnings });
    input.onEvent({
      type: "agent_finished",
      agent: "remediation_synthesizer",
      score: report.overallScore,
      issueCount: report.issues.length,
    });
  }

  return { report, usage: totalUsage, warnings };
}
