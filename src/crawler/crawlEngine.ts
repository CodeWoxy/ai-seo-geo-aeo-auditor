/**
 * src/crawler/crawlEngine.ts
 * Phases A & B: Domain manifest probes + bounded BFS crawl engine
 * with concurrency ≤ 3, 20 s/page timeout, 90 s overall budget, maxPages ≤ 25.
 * Plan 06 §crawlEngine.ts
 */

import type { Browser } from "playwright";
import { guardUrl } from "@/security/urlGuard";
import {
  evaluateRobotsPath,
  uaTypeToRobotsBot,
} from "@/security/robotsParser";
import {
  checkDomainManifests,
  type CheckDomainManifestsResult,
} from "@/tools/checkDomainManifests";
import {
  inspectRenderedPage,
  type InspectRenderedPageResult,
} from "@/tools/inspectRenderedPage";

// ─── Types ─────────────────────────────────────────────────────────────────────

export type CrawlOptions = {
  maxPages: number; // 1..25 (clamped)
  maxDepth: number; // default 3
  userAgentType: "desktop" | "mobile_bot" | "ai_bot";
  respectRobotsTxt: boolean;
  onPageCrawled: (page: CrawledPage, index: number) => void;
  onRobotsChecked?: (info: {
    allowed: boolean;
    bot: string;
    matchedRule: string | null;
    rawExcerpt: string;
    botRules: Record<string, string>;
  }) => void;
  shouldAbort: () => boolean;
};

export type CrawledPage = InspectRenderedPageResult & {
  inboundInternalLinks: number;
  clickDepth: number;
};

export type CrawlResult = {
  pages: CrawledPage[];
  manifests: CheckDomainManifestsResult;
  linkGraph: { from: string; to: string }[];
  pageCache: Map<string, InspectRenderedPageResult>;
  stats: {
    pagesCrawled: number;
    durationMs: number;
    truncated: boolean;
    robotsSkippedUrls?: string[];
    errors: string[];
  };
};

export class CrawlBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrawlBlockedError";
  }
}

// ─── Constants ─────────────────────────────────────────────────────────────────

const MAX_PAGES_CAP = 25;
const CONCURRENCY = 3;
const CRAWL_BUDGET_MS = 90_000;

// ─── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Normalize a URL for BFS deduplication:
 * - lowercase host
 * - strip fragment
 * - strip trailing slash outside root ("/")
 * - keep query string
 */
export function normalizeCrawlUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = "";
  parsed.hostname = parsed.hostname.toLowerCase();
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }
  return parsed.href;
}

function getPathDepth(rawUrl: string): number {
  try {
    const u = new URL(rawUrl);
    return u.pathname.split("/").filter(Boolean).length;
  } catch {
    return 99;
  }
}

function isUrlAllowedByManifestRobots(
  manifests: CheckDomainManifestsResult,
  uaType: CrawlOptions["userAgentType"],
  targetUrl: string
): { allowed: boolean; bot: string; matchedRule: string | null } {
  const bot = uaTypeToRobotsBot(uaType);
  if (!manifests.robotsTxt.exists) {
    return { allowed: true, bot, matchedRule: null };
  }
  return evaluateRobotsPath(manifests.robotsTxt.groups ?? [], bot, targetUrl);
}

// ─── Main Crawl Engine ─────────────────────────────────────────────────────────

export async function runCrawl(
  targetUrl: string,
  opts: CrawlOptions,
  browser: Browser
): Promise<CrawlResult> {
  const startTime = Date.now();
  const maxPages = Math.max(1, Math.min(MAX_PAGES_CAP, opts.maxPages || 10));
  const maxDepth = Math.max(0, opts.maxDepth ?? 3);

  // Guard start URL
  const guardedStart = await guardUrl(targetUrl);
  const startParsed = new URL(guardedStart.normalized);
  const targetOrigin = startParsed.origin;
  const targetHost = startParsed.hostname.toLowerCase();
  const normalizedStart = normalizeCrawlUrl(guardedStart.normalized);

  // Phase A — domain probes
  const manifests = await checkDomainManifests({ origin: targetOrigin });

  const startRobotsCheck = isUrlAllowedByManifestRobots(
    manifests,
    opts.userAgentType,
    normalizedStart
  );
  if (manifests.robotsTxt.exists) {
    console.info("[crawlEngine] robots.txt check", {
      targetOrigin,
      respectRobotsTxt: opts.respectRobotsTxt,
      uaType: opts.userAgentType,
      bot: startRobotsCheck.bot,
      allowed: startRobotsCheck.allowed,
      matchedRule: startRobotsCheck.matchedRule,
      botRules: manifests.robotsTxt.botRules,
      rawExcerpt: manifests.robotsTxt.rawExcerpt.slice(0, 400),
    });
    try {
      opts.onRobotsChecked?.({
        allowed: startRobotsCheck.allowed,
        bot: startRobotsCheck.bot,
        matchedRule: startRobotsCheck.matchedRule,
        rawExcerpt: manifests.robotsTxt.rawExcerpt,
        botRules: manifests.robotsTxt.botRules,
      });
    } catch {
      // ignore logging callback errors
    }
  }

  if (opts.respectRobotsTxt && manifests.robotsTxt.exists && !startRobotsCheck.allowed) {
    throw new CrawlBlockedError(
      `Crawl aborted: robots.txt at ${targetOrigin}/robots.txt disallows "${startParsed.pathname || "/"}" for ${startRobotsCheck.bot} (${startRobotsCheck.matchedRule ?? "Disallow: /"}).`
    );
  }

  // Seed queue: start URL + shallowest sitemap URLs (same-host only, respecting robots.txt paths)
  type QueueItem = { url: string; depth: number };
  const queue: QueueItem[] = [{ url: normalizedStart, depth: 0 }];
  const seen = new Set<string>([normalizedStart]);
  const robotsSkippedUrls = new Set<string>();

  const sitemapCandidates = (manifests.sitemapXml.sampleUrls ?? [])
    .filter((u) => {
      try {
        const parsed = new URL(u);
        return (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          parsed.hostname.toLowerCase() === targetHost
        );
      } catch {
        return false;
      }
    })
    .map((u) => ({ url: normalizeCrawlUrl(u), pathDepth: getPathDepth(u) }))
    .sort((a, b) => a.pathDepth - b.pathDepth)
    .slice(0, maxPages);

  for (const cand of sitemapCandidates) {
    if (seen.has(cand.url)) continue;
    if (opts.respectRobotsTxt && manifests.robotsTxt.exists) {
      const check = isUrlAllowedByManifestRobots(manifests, opts.userAgentType, cand.url);
      if (!check.allowed) {
        seen.add(cand.url);
        robotsSkippedUrls.add(cand.url);
        continue;
      }
    }
    seen.add(cand.url);
    queue.push({ url: cand.url, depth: 1 });
  }

  // Crawl state
  const pages: CrawledPage[] = [];
  const pageCache = new Map<string, InspectRenderedPageResult>();
  const errors: string[] = [];
  let truncated = false;
  let scheduledCount = 0;

  // Worker pool
  async function worker() {
    while (true) {
      if (opts.shouldAbort()) {
        truncated = true;
        return;
      }
      if (Date.now() - startTime >= CRAWL_BUDGET_MS) {
        truncated = true;
        return;
      }
      if (scheduledCount >= maxPages) {
        return;
      }

      const item = queue.shift();
      if (!item) return;

      scheduledCount++;
      const pageIndex = scheduledCount - 1;

      let result: InspectRenderedPageResult;
      try {
        result = await inspectRenderedPage(
          { url: item.url, userAgentType: opts.userAgentType },
          browser
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Unknown page inspection error";
        errors.push(`${item.url}: ${msg}`);
        continue;
      }

      if (result.error) {
        errors.push(`${item.url}: ${result.error}`);
      }

      // Cache by finalUrl and normalized requested url
      pageCache.set(item.url, result);
      try {
        const normFinal = normalizeCrawlUrl(result.finalUrl);
        pageCache.set(normFinal, result);
        seen.add(normFinal);
      } catch {
        // ignore invalid finalUrl
      }

      const crawledPage: CrawledPage = {
        ...result,
        inboundInternalLinks: 0,
        clickDepth: item.depth,
      };
      pages.push(crawledPage);

      try {
        opts.onPageCrawled(crawledPage, pageIndex);
      } catch {
        // never let callback crash the crawl
      }

      // Enqueue discovered internal links if within budget & depth
      const withinTime = Date.now() - startTime < CRAWL_BUDGET_MS;
      if (
        !opts.shouldAbort() &&
        withinTime &&
        item.depth < maxDepth &&
        scheduledCount + queue.length < maxPages * 2
      ) {
        for (const rawLink of result.linkStats.internalLinkUrls ?? []) {
          try {
            const linkParsed = new URL(rawLink);
            if (linkParsed.hostname.toLowerCase() !== targetHost) continue;
            const normLink = normalizeCrawlUrl(rawLink);
            if (!seen.has(normLink)) {
              seen.add(normLink);
              if (opts.respectRobotsTxt && manifests.robotsTxt.exists) {
                const check = isUrlAllowedByManifestRobots(
                  manifests,
                  opts.userAgentType,
                  normLink
                );
                if (!check.allowed) {
                  robotsSkippedUrls.add(normLink);
                  continue;
                }
              }
              queue.push({ url: normLink, depth: item.depth + 1 });
            }
          } catch {
            // skip malformed link
          }
        }
      }
    }
  }

  // Launch up to CONCURRENCY workers; note if queue grows dynamically while workers run,
  // a single worker wave might exit early if queue was briefly empty, so loop until done.
  while (
    queue.length > 0 &&
    scheduledCount < maxPages &&
    !opts.shouldAbort() &&
    Date.now() - startTime < CRAWL_BUDGET_MS
  ) {
    const activeCount = Math.min(CONCURRENCY, queue.length, maxPages - scheduledCount);
    await Promise.all(Array.from({ length: activeCount }, () => worker()));
  }

  if (
    (queue.length > 0 && scheduledCount >= maxPages) ||
    Date.now() - startTime >= CRAWL_BUDGET_MS ||
    opts.shouldAbort()
  ) {
    if (Date.now() - startTime >= CRAWL_BUDGET_MS || opts.shouldAbort()) {
      truncated = true;
    }
  }

  // Build linkGraph & compute inboundInternalLinks
  const crawledUrlSet = new Set<string>();
  const pageByNormUrl = new Map<string, CrawledPage>();

  for (const p of pages) {
    try {
      const norm = normalizeCrawlUrl(p.finalUrl || p.url);
      crawledUrlSet.add(norm);
      pageByNormUrl.set(norm, p);
    } catch {
      crawledUrlSet.add(p.url);
      pageByNormUrl.set(p.url, p);
    }
  }

  const linkGraph: { from: string; to: string }[] = [];
  const edgeSeen = new Set<string>();

  for (const p of pages) {
    let fromNorm = p.url;
    try {
      fromNorm = normalizeCrawlUrl(p.finalUrl || p.url);
    } catch {
      // keep raw
    }

    for (const rawTarget of p.linkStats.internalLinkUrls ?? []) {
      let toNorm = rawTarget;
      try {
        toNorm = normalizeCrawlUrl(rawTarget);
      } catch {
        continue;
      }

      if (fromNorm === toNorm) continue;
      const edgeKey = `${fromNorm} -> ${toNorm}`;
      if (edgeSeen.has(edgeKey)) continue;
      edgeSeen.add(edgeKey);

      if (crawledUrlSet.has(toNorm)) {
        linkGraph.push({ from: fromNorm, to: toNorm });
        const targetPage = pageByNormUrl.get(toNorm);
        if (targetPage) {
          targetPage.inboundInternalLinks++;
        }
      }
    }
  }

  return {
    pages,
    manifests,
    linkGraph,
    pageCache,
    stats: {
      pagesCrawled: pages.length,
      durationMs: Date.now() - startTime,
      truncated,
      robotsSkippedUrls: Array.from(robotsSkippedUrls),
      errors,
    },
  };
}
