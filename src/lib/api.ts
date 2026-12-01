/**
 * src/lib/api.ts
 * Typed client fetch wrapper, DTOs, and localStorage persistence helpers.
 * Plan 10 §UX rules & State machine
 */

import type { FinalReport, IssueDraft, Severity } from "@/skills/contracts";
import type { RawHtmlSnapshot } from "@/tools/inspectRawHtml";

export type AuditStatus =
  | "queued"
  | "crawling"
  | "analyzing"
  | "completed"
  | "failed"
  | "cancelled";

export type CategoryScores = {
  technical: number;
  onPage: number;
  contentAndEEAT: number;
  schemaAndGEO: number;
};

export type DefaultEnvProviderInfo = {
  configured: boolean;
  modelId: string | null;
  reasoningEffort: "low" | "medium" | "high";
};

export type ProviderPublic = {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  reasoningEffort: "low" | "medium" | "high";
  defaultMaxPages: number;
  isDefault: boolean;
  hasApiKey: boolean;
  apiKeyPreview: string;
  createdAt: string;
  updatedAt: string;
};

export type AuditListItem = {
  id: string;
  targetUrl: string;
  domain: string;
  status: AuditStatus;
  progressPct: number;
  currentStage: string | null;
  overallScore: number | null;
  categoryScores: CategoryScores | null;
  pagesRequested: number;
  pagesCrawled: number;
  modelUsed: string | null;
  totalTokens: number;
  durationMs: number | null;
  createdAt: string;
  completedAt: string | null;
};

export type CrawledPageTelemetry = {
  url: string;
  finalUrl: string;
  status: number | null;
  loadTimeMs: number;
  redirectChain: { from: string; to: string; status: number }[];
  title: string | null;
  description: string | null;
  canonical: string | null;
  robotsMeta: string | null;
  viewport: string | null;
  lang: string | null;
  charset: string | null;
  ogTags?: Record<string, string>;
  twitterTags?: Record<string, string>;
  headings: { level: number; text: string }[];
  hierarchySkips: string[];
  wordCount: number;
  textToHtmlRatio: number;
  mainTextExcerpt: string;
  imageStats: {
    totalImages: number;
    missingAltCount: number;
    emptyAltCount: number;
    missingDimensionsCount: number;
    sampleSelectors: string[];
  };
  linkStats: {
    internalLinks: number;
    externalLinks: number;
    brokenOrSuspiciousHrefs: number;
    genericAnchorCount: number;
    internalLinkUrls?: string[];
    externalLinkUrls?: string[];
  };
  jsonLdBlocks: unknown[];
  rawHtml?: RawHtmlSnapshot;
  inboundInternalLinks: number;
  clickDepth: number;
  error?: string;
};

export type AuditDetail = AuditListItem & {
  crawlTelemetry: {
    origin?: string;
    pages?: CrawledPageTelemetry[];
    domainManifests?: Record<string, unknown>;
    deterministicFindings?: Record<string, unknown>;
    _truncated?: { pagesCrawled: number; maxPages: number };
  } | null;
  report: FinalReport | null;
  errorMessage: string | null;
};

export type PreviousAudit = {
  id: string;
  overallScore: number | null;
  categoryScores: CategoryScores | null;
  createdAt: string;
} | null;

export type LocalProviderSettings = {
  providerId?: string;
  presetName?: string;
  baseUrl: string;
  apiKey: string;
  apiKeyPreview?: string;
  modelId: string;
  reasoningEffort: "low" | "medium" | "high";
  maxPages: number;
  maxDepth: number;
  userAgentType: "desktop" | "mobile_bot" | "ai_bot";
  respectRobotsTxt: boolean;
  agentTimeoutSec: number;
  synthesizerTimeoutSec: number;
};

export type TestConnectionResponse =
  | { ok: true; latencyMs: number; replyPreview: string }
  | { ok: false; error: string; kind: string };

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (res.status === 204) {
    return undefined as T;
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    if (!res.ok) {
      throw new ApiClientError(
        res.status,
        "internal",
        `Request failed with status ${res.status}`
      );
    }
  }

  if (!res.ok) {
    const errObj = (data ?? {}) as { error?: string; code?: string };
    throw new ApiClientError(
      res.status,
      errObj.code ?? "internal",
      errObj.error ?? `Request failed with status ${res.status}`
    );
  }

  return data as T;
}

// ─── LocalStorage Persistence ──────────────────────────────────────────────────

const PROVIDER_STORAGE_KEY = "seoAuditor.provider";
const ACTIVE_AUDIT_STORAGE_KEY = "seoAuditor.activeAudit";

export const DEFAULT_PROVIDER_SETTINGS: LocalProviderSettings = {
  baseUrl: "",
  apiKey: "",
  modelId: "",
  reasoningEffort: "medium",
  maxPages: 10,
  maxDepth: 3,
  userAgentType: "desktop",
  respectRobotsTxt: true,
  agentTimeoutSec: 180,
  synthesizerTimeoutSec: 120,
};

export function loadLocalProviderSettings(): LocalProviderSettings {
  if (typeof window === "undefined") return DEFAULT_PROVIDER_SETTINGS;
  try {
    const raw = window.localStorage.getItem(PROVIDER_STORAGE_KEY);
    if (!raw) return DEFAULT_PROVIDER_SETTINGS;
    return { ...DEFAULT_PROVIDER_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PROVIDER_SETTINGS;
  }
}

export function saveLocalProviderSettings(settings: LocalProviderSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PROVIDER_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export function loadActiveAuditId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(ACTIVE_AUDIT_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveActiveAuditId(auditId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (auditId) {
      window.localStorage.setItem(ACTIVE_AUDIT_STORAGE_KEY, auditId);
    } else {
      window.localStorage.removeItem(ACTIVE_AUDIT_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export type { FinalReport, IssueDraft, Severity };
