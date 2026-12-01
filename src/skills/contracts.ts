/**
 * src/skills/contracts.ts
 * Shared TypeScript types and Zod schemas for agent inputs, verdicts, and final reports.
 * Plan 05 §contracts.ts
 */

import { z } from "zod";
import type { InspectRenderedPageResult } from "@/tools/inspectRenderedPage";

// ─── Domain Types ──────────────────────────────────────────────────────────────

export type Severity = "critical" | "high" | "medium" | "low";

export type IssueCategory =
  | "Technical"
  | "On-Page"
  | "Content & E-E-A-T"
  | "Schema & GEO";

export type CodeFix = {
  language: "html" | "json" | "text" | "nginx" | "ts";
  filenameHint: string;
  snippet: string;
} | null;

export type IssueDraft = {
  id: string;
  severity: Severity;
  category: IssueCategory;
  title: string;
  affectedUrls: string[];
  evidence: string;
  impact: string;
  fixSummary: string;
  codeFix: CodeFix;
};

export type AgentVerdict = {
  agent: string;
  score: number;
  issues: IssueDraft[];
};

export type RecommendedJsonLd = {
  pageUrl: string;
  schemaType: string;
  jsonLd: string;
};

export type GeneratedAssets = {
  llmsTxtDraft: string | null;
  robotsTxtSnippet: string | null;
  recommendedJsonLd: RecommendedJsonLd[] | null;
};

export type SchemaGeoVerdict = AgentVerdict & {
  generatedAssets: GeneratedAssets;
};

export type QuickWin = {
  title: string;
  expectedGain: string;
  effort: "minutes" | "hours";
  fixSummary: string;
};

export type AgentExecutionStatus =
  | "done"
  | "timed_out"
  | "fallback"
  | "unavailable"
  | "skipped";

export type AgentRunInfo = {
  status: AgentExecutionStatus;
  elapsedMs: number;
  issueCount: number;
  error?: string;
};

export type ReportExecutionMeta = {
  modelUsed: string | null;
  synthesisMode: "llm" | "deterministic_fallback" | "deterministic_only";
  synthesisReason?: string | null;
  totalTokens: number;
  durationMs: number;
  agentStatuses: {
    technical: AgentRunInfo;
    onpage_eeat: AgentRunInfo;
    schema_geo: AgentRunInfo;
    remediation_synthesizer: AgentRunInfo;
  };
};

export type FinalReport = {
  executiveSummary: string;
  overallScore: number;
  categoryScores: {
    technical: number;
    onPage: number;
    contentAndEEAT: number;
    schemaAndGEO: number;
  };
  issues: IssueDraft[];
  quickWins: QuickWin[];
  generatedAssets: GeneratedAssets;
  warnings: string[];
  executionMeta?: ReportExecutionMeta;
};

export type PageTelemetry = InspectRenderedPageResult & {
  inboundInternalLinks: number;
  clickDepth: number;
};

export type TelemetryContext = {
  origin: string;
  crawlOptions: Record<string, unknown>;
  domainManifests: Record<string, unknown>;
  pages: PageTelemetry[];
  deterministicFindings: Record<string, unknown>;
  _truncated?: boolean;
};

// ─── Zod Schemas ───────────────────────────────────────────────────────────────

export const zSeverity = z.enum(["critical", "high", "medium", "low"]);

export const zIssueCategory = z.enum([
  "Technical",
  "On-Page",
  "Content & E-E-A-T",
  "Schema & GEO",
]);

const ALLOWED_FIX_LANGS = new Set(["html", "json", "text", "nginx", "ts"]);

function normalizeCodeLanguage(
  raw: unknown
): "html" | "json" | "text" | "nginx" | "ts" {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (ALLOWED_FIX_LANGS.has(s)) {
    return s as "html" | "json" | "text" | "nginx" | "ts";
  }
  if (s === "js" || s === "javascript" || s === "tsx" || s === "typescript") {
    return "ts";
  }
  return "text";
}

export const zCodeFix = z
  .object({
    language: z.unknown().transform(normalizeCodeLanguage),
    filenameHint: z
      .string()
      .optional()
      .transform((v) => (v && v.trim() ? v.trim() : "fix")),
    snippet: z.string(),
  })
  .nullable()
  .optional()
  .transform((val): CodeFix => {
    if (!val || !val.snippet.trim()) return null;
    return val;
  });

export const zIssueDraft = z.object({
  id: z.string().min(1),
  severity: zSeverity,
  category: zIssueCategory,
  title: z.string().min(1),
  affectedUrls: z.array(z.string()).default([]),
  evidence: z.string().min(1),
  impact: z.string().min(1),
  fixSummary: z.string().min(1),
  codeFix: zCodeFix,
});

export const zAgentVerdict = z.object({
  agent: z.string().min(1),
  score: z.coerce.number().min(0).max(100),
  issues: z.array(zIssueDraft),
});

export const zRecommendedJsonLd = z.object({
  pageUrl: z.string().min(1),
  schemaType: z.string().min(1),
  jsonLd: z.union([
    z.string().min(1),
    z
      .record(z.unknown())
      .transform((obj) => JSON.stringify(obj, null, 2)),
    z
      .array(z.unknown())
      .transform((arr) => JSON.stringify(arr, null, 2)),
  ]),
});

export const zGeneratedAssets = z
  .object({
    llmsTxtDraft: z.string().nullable().optional().transform((v) => v ?? null),
    robotsTxtSnippet: z.string().nullable().optional().transform((v) => v ?? null),
    recommendedJsonLd: z
      .array(zRecommendedJsonLd)
      .nullable()
      .optional()
      .transform((v) => v ?? null),
  })
  .optional()
  .transform(
    (v): GeneratedAssets =>
      v ?? {
        llmsTxtDraft: null,
        robotsTxtSnippet: null,
        recommendedJsonLd: null,
      }
  );

export const zSchemaGeoVerdict = zAgentVerdict.extend({
  generatedAssets: zGeneratedAssets,
});

export const zQuickWin = z.object({
  title: z.string().min(1),
  expectedGain: z.string().min(1),
  effort: z
    .string()
    .transform((v): "minutes" | "hours" =>
      v.toLowerCase().includes("min") ? "minutes" : "hours"
    ),
  fixSummary: z.string().min(1),
});

const zFinalReportInner = z.object({
  executiveSummary: z.string().min(1),
  overallScore: z.coerce.number().min(0).max(100),
  categoryScores: z.object({
    technical: z.coerce.number().min(0).max(100),
    onPage: z.coerce.number().min(0).max(100),
    contentAndEEAT: z.coerce.number().min(0).max(100),
    schemaAndGEO: z.coerce.number().min(0).max(100),
  }),
  issues: z.array(zIssueDraft),
  quickWins: z.array(zQuickWin).default([]),
  generatedAssets: zGeneratedAssets,
  warnings: z.array(z.string()).default([]),
});

export const zFinalReport = z.preprocess((val) => {
  if (
    val &&
    typeof val === "object" &&
    "report" in val &&
    !("overallScore" in val)
  ) {
    return (val as { report: unknown }).report;
  }
  return val;
}, zFinalReportInner);
