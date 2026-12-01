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

export const zCodeFix = z
  .object({
    language: z.enum(["html", "json", "text", "nginx", "ts"]),
    filenameHint: z.string().min(1),
    snippet: z.string().min(1),
  })
  .nullable()
  .optional()
  .transform((val): CodeFix => val ?? null);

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
  jsonLd: z.string().min(1),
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
  effort: z.enum(["minutes", "hours"]),
  fixSummary: z.string().min(1),
});

export const zFinalReport = z.object({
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
