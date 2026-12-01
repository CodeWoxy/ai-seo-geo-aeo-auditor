/**
 * src/crawler/telemetry.ts
 * Assembles the compact TelemetryContext JSON handed to LLM agents,
 * enforcing the 60,000-char prompt budget from Plan 05.
 * Plan 06 §telemetry.ts
 */

import type { CrawlResult } from "./crawlEngine";
import type { DeterministicFindings } from "./deterministicRules";

// ─── Constants ─────────────────────────────────────────────────────────────────

const MAX_TELEMETRY_CHARS = 58_000; // safe margin under 60,000-char limit in skillLoader.ts
const LINK_LIST_CAP = 30;
const EXCERPT_CAP = 1_500;

// ─── Helpers ───────────────────────────────────────────────────────────────────

function capLinks(links: string[]): string[] {
  if (links.length <= LINK_LIST_CAP) return links;
  const remaining = links.length - LINK_LIST_CAP;
  return [...links.slice(0, LINK_LIST_CAP), `…and ${remaining} more`];
}

// ─── Builder ───────────────────────────────────────────────────────────────────

export interface CompactTelemetryContext {
  origin: string;
  crawlOptions: Record<string, unknown>;
  domainManifests: CrawlResult["manifests"];
  pages: Array<Record<string, unknown>>;
  deterministicFindings: DeterministicFindings;
  _truncated?: { pagesCrawled: number; maxPages: number };
}

export function buildTelemetryContext(
  crawl: CrawlResult,
  findings: DeterministicFindings,
  crawlOptions: {
    maxPages: number;
    maxDepth: number;
    userAgentType: string;
    respectRobotsTxt: boolean;
  },
  origin: string
): CompactTelemetryContext {
  const compactPages = crawl.pages.map((p) => ({
    url: p.url,
    finalUrl: p.finalUrl,
    status: p.status,
    loadTimeMs: p.loadTimeMs,
    redirectChain: p.redirectChain,
    title: p.title,
    description: p.description,
    canonical: p.canonical,
    robotsMeta: p.robotsMeta,
    viewport: p.viewport,
    lang: p.lang,
    charset: p.charset,
    hreflangAlternates: p.hreflangAlternates,
    ogTags: p.ogTags,
    twitterTags: p.twitterTags,
    headings: p.headings,
    hierarchySkips: p.hierarchySkips,
    wordCount: p.wordCount,
    textToHtmlRatio: p.textToHtmlRatio,
    mainTextExcerpt: (p.mainTextExcerpt ?? "").slice(0, EXCERPT_CAP),
    imageStats: p.imageStats,
    linkStats: {
      internalLinks: p.linkStats.internalLinks,
      externalLinks: p.linkStats.externalLinks,
      brokenOrSuspiciousHrefs: p.linkStats.brokenOrSuspiciousHrefs,
      genericAnchorCount: p.linkStats.genericAnchorCount,
      internalLinkUrls: capLinks(p.linkStats.internalLinkUrls ?? []),
      externalLinkUrls: capLinks(p.linkStats.externalLinkUrls ?? []),
    },
    jsonLdBlocks: p.jsonLdBlocks,
    inboundInternalLinks: p.inboundInternalLinks,
    clickDepth: p.clickDepth,
    ...(p.error ? { error: p.error } : {}),
  }));

  const context: CompactTelemetryContext = {
    origin,
    crawlOptions,
    domainManifests: crawl.manifests,
    pages: compactPages,
    deterministicFindings: findings,
    ...(crawl.stats.truncated
      ? {
          _truncated: {
            pagesCrawled: crawl.stats.pagesCrawled,
            maxPages: crawlOptions.maxPages,
          },
        }
      : {}),
  };

  // Enforce < 60,000-char prompt budget:
  // Step 1: drop raw jsonLdBlocks if over budget
  if (JSON.stringify(context).length >= MAX_TELEMETRY_CHARS) {
    for (const page of context.pages) {
      const blocks = page.jsonLdBlocks as unknown[] | undefined;
      if (blocks && blocks.length > 0) {
        page.jsonLdBlocks = [
          {
            _omitted: true,
            count: blocks.length,
            note: "Use validate_structured_data tool to inspect",
          },
        ];
      }
    }
  }

  // Step 2: shrink mainTextExcerpt depth progressively if still over budget
  const excerptSteps = [600, 250, 0];
  for (const limit of excerptSteps) {
    if (JSON.stringify(context).length < MAX_TELEMETRY_CHARS) break;
    for (const page of context.pages) {
      const text = typeof page.mainTextExcerpt === "string" ? page.mainTextExcerpt : "";
      page.mainTextExcerpt = limit > 0 ? text.slice(0, limit) : "";
    }
  }

  return context;
}
