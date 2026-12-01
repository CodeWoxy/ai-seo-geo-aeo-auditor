/**
 * src/crawler/deterministicRules.ts
 * Zero-token deterministic rule checks over CrawlResult.
 * Emits exact machine facts (duplicates, canonicals, broken links, orphans, thin pages, etc.)
 * Plan 06 §deterministicRules.ts
 */

import { checkUrlBatchStatus } from "@/tools/checkUrlBatchStatus";
import {
  evaluateRobotsPath,
  parseRobotsTxt,
  TRACKED_ROBOTS_BOTS,
} from "@/security/robotsParser";
import type { IssueCategory, IssueDraft } from "@/skills/contracts";
import { normalizeCrawlUrl, type CrawlResult } from "./crawlEngine";

// ─── Types ─────────────────────────────────────────────────────────────────────

export type RawVsRenderedMismatch = {
  url: string;
  field:
    | "title"
    | "description"
    | "canonical"
    | "robotsMeta"
    | "ogTags"
    | "twitterTags"
    | "h1"
    | "jsonLd"
    | "lang"
    | "viewport";
  rawValue: string;
  renderedValue: string;
  message: string;
};

export type DeterministicFindings = {
  duplicateTitles: { title: string; urls: string[] }[];
  duplicateDescriptions: { urls: string[] }[];
  canonicalMismatches: { url: string; canonical: string; problem: string }[];
  brokenInternalLinks: { onUrl: string; href: string; status: number | "error" }[];
  redirectChains: { url: string; hops: number; finalStatus: number }[];
  sitemapUrlsNon200: { url: string; status: number }[];
  orphanPages: string[];
  thinPages: { url: string; wordCount: number }[];
  missingAltImages: { url: string; count: number; sample: string[] }[];
  missingLang: string[];
  missingViewport: string[];
  genericAnchors: { onUrl: string; anchorText: string; count: number; targets: string[] }[];
  robotsBlocksCorePages: { bot: string; rule: string }[];
  robotsPartialDisallows: { bot: string; paths: string[] }[];
  aiBotRules: Record<string, "allowed" | "blocked" | "unknown">;
  rawVsRenderedMismatches: RawVsRenderedMismatch[];
};

// ─── Constants ─────────────────────────────────────────────────────────────────

const MAX_DUPLICATE_GROUPS = 20;
const THIN_WORD_THRESHOLD = 250;
const UTILITY_PATH_REGEX =
  /\/(login|signin|sign-in|signup|sign-up|register|logout|wp-admin|wp-login|admin|cart|checkout|account|privacy|terms|legal|cookie-policy|tag|tags|category|archive)(\/|$)/i;

// ─── Helpers ───────────────────────────────────────────────────────────────────

function isUtilityPath(rawUrl: string): boolean {
  try {
    const pathname = new URL(rawUrl).pathname;
    return UTILITY_PATH_REGEX.test(pathname);
  } catch {
    return false;
  }
}

function getOrigin(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

// ─── Main Rule Engine ──────────────────────────────────────────────────────────

export async function computeDeterministicFindings(
  crawl: CrawlResult
): Promise<DeterministicFindings> {
  const { pages, manifests } = crawl;

  // 1. Duplicate titles & descriptions (worse of raw HTML and rendered DOM, exact match after trim + casefold)
  const titleGroups = new Map<string, { display: string; urls: Set<string> }>();
  const descGroups = new Map<string, Set<string>>();

  for (const p of pages) {
    const pageUrl = p.finalUrl || p.url;
    const rawOk = p.rawHtml && !p.rawHtml.error;
    const candidateTitles = [p.title, rawOk ? p.rawHtml?.title : null];
    for (const t of candidateTitles) {
      if (t) {
        const key = t.trim().toLowerCase();
        if (key) {
          const entry = titleGroups.get(key) ?? {
            display: t.trim(),
            urls: new Set<string>(),
          };
          entry.urls.add(pageUrl);
          titleGroups.set(key, entry);
        }
      }
    }
    const candidateDescs = [p.description, rawOk ? p.rawHtml?.description : null];
    for (const d of candidateDescs) {
      if (d) {
        const key = d.trim().toLowerCase();
        if (key) {
          const set = descGroups.get(key) ?? new Set<string>();
          set.add(pageUrl);
          descGroups.set(key, set);
        }
      }
    }
  }

  const duplicateTitles = Array.from(titleGroups.values())
    .filter((g) => g.urls.size > 1)
    .slice(0, MAX_DUPLICATE_GROUPS)
    .map((g) => ({ title: g.display, urls: Array.from(g.urls) }));

  const duplicateDescriptions = Array.from(descGroups.values())
    .filter((urls) => urls.size > 1)
    .slice(0, MAX_DUPLICATE_GROUPS)
    .map((urls) => ({ urls: Array.from(urls) }));

  // 2. Canonical mismatches + collect suspicious canonical targets for batch check
  const canonicalMismatches: DeterministicFindings["canonicalMismatches"] = [];
  const canonicalTargetsToVerify = new Set<string>();
  const canonicalToPageMap = new Map<string, { url: string; canonical: string }[]>();

  for (const p of pages) {
    const pageUrl = p.finalUrl || p.url;
    if (!p.canonical) continue;

    const pageOrigin = getOrigin(pageUrl);
    let canonUrl: URL;
    try {
      canonUrl = new URL(p.canonical, pageUrl);
    } catch {
      canonicalMismatches.push({
        url: pageUrl,
        canonical: p.canonical,
        problem: "Malformed canonical URL",
      });
      continue;
    }

    if (pageOrigin && canonUrl.origin !== pageOrigin) {
      canonicalMismatches.push({
        url: pageUrl,
        canonical: p.canonical,
        problem: `Cross-host canonical (${canonUrl.origin} != ${pageOrigin})`,
      });
      continue;
    }

    // Check if canonical target was already crawled and is non-200
    let normCanon: string;
    try {
      normCanon = normalizeCrawlUrl(canonUrl.href);
    } catch {
      normCanon = canonUrl.href;
    }

    const cachedTarget = crawl.pageCache.get(normCanon);
    if (cachedTarget) {
      if (cachedTarget.status !== null && cachedTarget.status >= 300) {
        canonicalMismatches.push({
          url: pageUrl,
          canonical: p.canonical,
          problem: `Canonical target returned HTTP ${cachedTarget.status}`,
        });
      }
    } else if (normCanon !== normalizeCrawlUrl(pageUrl)) {
      canonicalTargetsToVerify.add(canonUrl.href);
      const list = canonicalToPageMap.get(canonUrl.href) ?? [];
      list.push({ url: pageUrl, canonical: p.canonical });
      canonicalToPageMap.set(canonUrl.href, list);
    }
  }

  // 3. Collect internal links not in pageCache + sitemap sample URLs for batch verification
  const internalLinkTargetsToVerify = new Set<string>();
  const internalLinkSources = new Map<string, Set<string>>(); // targetHref -> Set<onUrl>

  for (const p of pages) {
    const onUrl = p.finalUrl || p.url;
    for (const href of p.linkStats.internalLinkUrls ?? []) {
      let normHref: string;
      try {
        normHref = normalizeCrawlUrl(href);
      } catch {
        continue;
      }

      const cached = crawl.pageCache.get(normHref);
      if (cached) {
        if (cached.error || (cached.status !== null && cached.status >= 400)) {
          const sources = internalLinkSources.get(href) ?? new Set<string>();
          sources.add(onUrl);
          internalLinkSources.set(href, sources);
        }
      } else {
        internalLinkTargetsToVerify.add(href);
        const sources = internalLinkSources.get(href) ?? new Set<string>();
        sources.add(onUrl);
        internalLinkSources.set(href, sources);
      }
    }
  }

  const sitemapUrlsToVerify = new Set<string>();
  for (const sUrl of manifests.sitemapXml.sampleUrls ?? []) {
    try {
      const normS = normalizeCrawlUrl(sUrl);
      if (!crawl.pageCache.has(normS)) {
        sitemapUrlsToVerify.add(sUrl);
      }
    } catch {
      // ignore invalid
    }
  }

  // Batch-check up to 50 uncached URLs (canonicals + sitemap + uncached internal links)
  const batchUrls = Array.from(
    new Set([
      ...canonicalTargetsToVerify,
      ...sitemapUrlsToVerify,
      ...internalLinkTargetsToVerify,
    ])
  ).slice(0, 50);

  const batchStatusMap = new Map<string, { status: number | null; error?: string }>();
  if (batchUrls.length > 0) {
    const batchRes = await checkUrlBatchStatus({ urls: batchUrls });
    for (const item of batchRes.results) {
      batchStatusMap.set(item.url, { status: item.status, error: item.error });
    }
  }

  // Resolve canonical batch checks
  for (const [canonHref, refs] of canonicalToPageMap.entries()) {
    const res = batchStatusMap.get(canonHref);
    if (!res) continue;
    if (res.error) {
      for (const ref of refs) {
        canonicalMismatches.push({
          url: ref.url,
          canonical: ref.canonical,
          problem: `Canonical target unreachable: ${res.error}`,
        });
      }
    } else if (res.status !== null && res.status >= 300) {
      for (const ref of refs) {
        canonicalMismatches.push({
          url: ref.url,
          canonical: ref.canonical,
          problem: `Canonical target returned HTTP ${res.status}`,
        });
      }
    }
  }

  // 4. Broken internal links (status >= 400 or error, deduped by onUrl + href)
  const brokenInternalLinks: DeterministicFindings["brokenInternalLinks"] = [];
  const brokenSeen = new Set<string>();

  for (const [href, sources] of internalLinkSources.entries()) {
    let status: number | "error" | null = null;

    let normHref = href;
    try {
      normHref = normalizeCrawlUrl(href);
    } catch {
      // keep raw
    }

    const cached = crawl.pageCache.get(normHref);
    if (cached) {
      if (cached.error || cached.status === null) status = "error";
      else if (cached.status >= 400) status = cached.status;
    } else {
      const batch = batchStatusMap.get(href);
      if (batch) {
        if (batch.error || batch.status === null) status = "error";
        else if (batch.status >= 400) status = batch.status;
      }
    }

    if (status !== null) {
      for (const onUrl of sources) {
        const key = `${onUrl}::${href}`;
        if (!brokenSeen.has(key)) {
          brokenSeen.add(key);
          brokenInternalLinks.push({ onUrl, href, status });
        }
      }
    }
  }

  // 5. Redirect chains
  const redirectChains: DeterministicFindings["redirectChains"] = pages
    .filter((p) => p.redirectChain.length > 0)
    .map((p) => ({
      url: p.url,
      hops: p.redirectChain.length,
      finalStatus: p.status ?? 0,
    }));

  // 6. Sitemap URLs non-200
  const sitemapUrlsNon200: DeterministicFindings["sitemapUrlsNon200"] = [];
  for (const sUrl of manifests.sitemapXml.sampleUrls ?? []) {
    let normS = sUrl;
    try {
      normS = normalizeCrawlUrl(sUrl);
    } catch {
      continue;
    }
    const cached = crawl.pageCache.get(normS);
    if (cached && cached.status !== null && cached.status !== 200) {
      sitemapUrlsNon200.push({ url: sUrl, status: cached.status });
    } else {
      const batch = batchStatusMap.get(sUrl);
      if (batch && batch.status !== null && batch.status !== 200) {
        sitemapUrlsNon200.push({ url: sUrl, status: batch.status });
      }
    }
  }

  // 7. Orphan pages (excluding start URL at index 0 / clickDepth 0, inboundInternalLinks === 0)
  const orphanPages = pages
    .filter((p, idx) => idx > 0 && p.clickDepth > 0 && p.inboundInternalLinks === 0)
    .map((p) => p.finalUrl || p.url);

  // 8. Thin pages (worse of rawHtml and rendered DOM wordCount < 250 on non-utility 200 pages)
  const thinPages = pages
    .filter((p) => {
      if (p.error || p.status !== 200 || isUtilityPath(p.finalUrl || p.url)) {
        return false;
      }
      const rawOk = p.rawHtml && !p.rawHtml.error;
      const effectiveWords = rawOk
        ? Math.min(p.wordCount, p.rawHtml!.wordCount)
        : p.wordCount;
      return effectiveWords < THIN_WORD_THRESHOLD;
    })
    .map((p) => {
      const rawOk = p.rawHtml && !p.rawHtml.error;
      const effectiveWords = rawOk
        ? Math.min(p.wordCount, p.rawHtml!.wordCount)
        : p.wordCount;
      return { url: p.finalUrl || p.url, wordCount: effectiveWords };
    });

  // 9. Missing alt images
  const missingAltImages = pages
    .filter((p) => p.imageStats.missingAltCount > 0)
    .map((p) => ({
      url: p.finalUrl || p.url,
      count: p.imageStats.missingAltCount,
      sample: p.imageStats.sampleSelectors.slice(0, 5),
    }));

  // 10. Missing lang & viewport (worse of rawHtml and rendered DOM)
  const missingLang = pages
    .filter(
      (p) =>
        !p.error &&
        (!p.lang || Boolean(p.rawHtml && !p.rawHtml.error && !p.rawHtml.lang))
    )
    .map((p) => p.finalUrl || p.url);

  const missingViewport = pages
    .filter(
      (p) =>
        !p.error &&
        (!p.viewport ||
          Boolean(p.rawHtml && !p.rawHtml.error && !p.rawHtml.viewport))
    )
    .map((p) => p.finalUrl || p.url);

  // 11. Generic anchors grouped by (onUrl, anchorText)
  const genericAnchors: DeterministicFindings["genericAnchors"] = [];
  for (const p of pages) {
    const onUrl = p.finalUrl || p.url;
    const byText = new Map<string, { count: number; targets: Set<string> }>();
    for (const g of p.linkStats.genericAnchors ?? []) {
      const entry = byText.get(g.anchorText) ?? { count: 0, targets: new Set<string>() };
      entry.count++;
      entry.targets.add(g.target);
      byText.set(g.anchorText, entry);
    }
    for (const [anchorText, data] of byText.entries()) {
      genericAnchors.push({
        onUrl,
        anchorText,
        count: data.count,
        targets: Array.from(data.targets).slice(0, 10),
      });
    }
  }

  // 12. Robots blocks core pages & AI bot rules (using shared RFC 9309 parser)
  const parsedRobots =
    manifests.robotsTxt.exists &&
    (!manifests.robotsTxt.groups || manifests.robotsTxt.groups.length === 0) &&
    manifests.robotsTxt.rawExcerpt
      ? parseRobotsTxt(manifests.robotsTxt.rawExcerpt)
      : null;
  const groups =
    manifests.robotsTxt.groups && manifests.robotsTxt.groups.length > 0
      ? manifests.robotsTxt.groups
      : parsedRobots?.groups ?? [];
  const aiBotRules =
    Object.keys(manifests.robotsTxt.botRules ?? {}).length > 0
      ? { ...manifests.robotsTxt.botRules }
      : { ...(parsedRobots?.botRules ?? {}) };

  const robotsBlocksCorePages: { bot: string; rule: string }[] = [];
  const robotsPartialDisallows: { bot: string; paths: string[] }[] = [];

  if (manifests.robotsTxt.exists) {
    if (groups.length > 0) {
      for (const bot of TRACKED_ROBOTS_BOTS) {
        const rootEval = evaluateRobotsPath(groups, bot, "/");
        if (!rootEval.allowed) {
          robotsBlocksCorePages.push({
            bot,
            rule: rootEval.matchedRule ?? "Disallow: /",
          });
        }
        const disallows = manifests.robotsTxt.disallowedPaths?.[bot] ?? [];
        if (rootEval.allowed && disallows.length > 0) {
          robotsPartialDisallows.push({ bot, paths: disallows });
        }
      }
    } else {
      // Fallback when only botRules map is present in legacy/mock fixtures
      for (const [bot, verdict] of Object.entries(aiBotRules)) {
        if (verdict === "blocked") {
          robotsBlocksCorePages.push({ bot, rule: "Disallow: /" });
        }
      }
    }
    console.info("[deterministicRules] robots.txt evaluated", {
      rawExcerpt: manifests.robotsTxt.rawExcerpt.slice(0, 400),
      robotsBlocksCorePages,
      robotsPartialDisallows,
      aiBotRules,
    });
  }

  // 13. Raw HTML vs Rendered DOM mismatches (material diffs across 10 crawler-facing fields)
  const normStr = (v: string | null | undefined) =>
    (v ?? "").replace(/\s+/g, " ").trim();
  const normCanon = (v: string | null | undefined, base: string): string => {
    const s = normStr(v);
    if (!s) return "";
    try {
      return normalizeCrawlUrl(new URL(s, base).href);
    } catch {
      return s;
    }
  };

  const rawVsRenderedMismatches: RawVsRenderedMismatch[] = [];
  for (const p of pages) {
    if (p.error || !p.rawHtml || p.rawHtml.error) continue;
    const raw = p.rawHtml;
    const pageUrl = p.finalUrl || p.url;

    // 1. Title
    const rTitle = normStr(raw.title);
    const dTitle = normStr(p.title);
    if (!rTitle && dTitle) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "title",
        rawValue: "(missing)",
        renderedValue: dTitle,
        message: "Title present in rendered DOM but missing/empty in raw HTML — set server-side",
      });
    } else if (rTitle && dTitle && rTitle.toLowerCase() !== dTitle.toLowerCase()) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "title",
        rawValue: rTitle,
        renderedValue: dTitle,
        message: `Raw HTML title ("${rTitle}") differs from rendered DOM title ("${dTitle}") — set descriptive title server-side`,
      });
    }

    // 2. Meta description
    const rDesc = normStr(raw.description);
    const dDesc = normStr(p.description);
    if (!rDesc && dDesc) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "description",
        rawValue: "(missing)",
        renderedValue: dDesc,
        message: "Meta description present in rendered DOM but missing in raw HTML — set server-side",
      });
    } else if (rDesc && dDesc && rDesc.toLowerCase() !== dDesc.toLowerCase()) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "description",
        rawValue: rDesc,
        renderedValue: dDesc,
        message: "Raw HTML meta description differs materially from rendered DOM",
      });
    }

    // 3. Canonical
    const rCanon = normCanon(raw.canonical, pageUrl);
    const dCanon = normCanon(p.canonical, pageUrl);
    if (!rCanon && dCanon) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "canonical",
        rawValue: "(missing)",
        renderedValue: dCanon,
        message: "Canonical link present in rendered DOM but missing in raw HTML — render server-side",
      });
    } else if (rCanon && dCanon && rCanon !== dCanon) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "canonical",
        rawValue: rCanon,
        renderedValue: dCanon,
        message: `Raw HTML canonical (${rCanon}) differs from rendered DOM (${dCanon})`,
      });
    }

    // 4. Robots meta
    const rRobots = normStr(raw.robotsMeta).toLowerCase();
    const dRobots = normStr(p.robotsMeta).toLowerCase();
    if (rRobots !== dRobots) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "robotsMeta",
        rawValue: rRobots || "(none)",
        renderedValue: dRobots || "(none)",
        message: "Robots meta directive differs between raw HTML and rendered DOM",
      });
    }

    // 5. Open Graph / og:image
    const rOgImg = normStr(raw.ogTags?.["og:image"]);
    const dOgImg = normStr(p.ogTags?.["og:image"]);
    const rOgCount = Object.keys(raw.ogTags ?? {}).length;
    const dOgCount = Object.keys(p.ogTags ?? {}).length;
    if ((!rOgImg && dOgImg) || (rOgCount === 0 && dOgCount > 0)) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "ogTags",
        rawValue: rOgImg ? `${rOgCount} tags (og:image set)` : `${rOgCount} tags (og:image missing)`,
        renderedValue: dOgImg ? `${dOgCount} tags (og:image set)` : `${dOgCount} tags`,
        message: "Open Graph tags / og:image present in rendered DOM but missing in raw HTML — social scrapers do not run JS",
      });
    }

    // 6. Twitter tags
    const rTwCount = Object.keys(raw.twitterTags ?? {}).length;
    const dTwCount = Object.keys(p.twitterTags ?? {}).length;
    if (rTwCount === 0 && dTwCount > 0) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "twitterTags",
        rawValue: "0 tags",
        renderedValue: `${dTwCount} tags`,
        message: "Twitter Card tags present in rendered DOM but missing in raw HTML — social scrapers do not run JS",
      });
    }

    // 7. H1 count + text
    const dH1Texts = p.headings
      .filter((h) => h.level === 1)
      .map((h) => normStr(h.text));
    const rH1Text = normStr(raw.h1Texts[0]);
    const dH1Text = dH1Texts[0] ?? "";
    if (raw.h1Count === 0 && dH1Texts.length > 0) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "h1",
        rawValue: "0 H1s",
        renderedValue: `${dH1Texts.length} H1 (${dH1Text})`,
        message: "H1 heading present in rendered DOM but missing in raw HTML — render primary H1 server-side",
      });
    } else if (
      raw.h1Count !== dH1Texts.length ||
      (raw.h1Count > 0 && rH1Text.toLowerCase() !== dH1Text.toLowerCase())
    ) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "h1",
        rawValue: `${raw.h1Count} H1 (${rH1Text || "none"})`,
        renderedValue: `${dH1Texts.length} H1 (${dH1Text || "none"})`,
        message: `H1 differs between raw HTML (${raw.h1Count}: "${rH1Text}") and rendered DOM (${dH1Texts.length}: "${dH1Text}")`,
      });
    }

    // 8. JSON-LD
    const dLdCount = p.jsonLdBlocks?.length ?? 0;
    if (raw.jsonLdCount === 0 && dLdCount > 0) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "jsonLd",
        rawValue: "0 blocks",
        renderedValue: `${dLdCount} block(s)`,
        message: "JSON-LD structured data present in rendered DOM but missing in raw HTML — render JSON-LD server-side",
      });
    } else if (raw.jsonLdCount !== dLdCount) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "jsonLd",
        rawValue: `${raw.jsonLdCount} block(s)`,
        renderedValue: `${dLdCount} block(s)`,
        message: `JSON-LD block count differs between raw HTML (${raw.jsonLdCount}) and rendered DOM (${dLdCount})`,
      });
    }

    // 9. Lang
    const rLang = normStr(raw.lang).toLowerCase();
    const dLang = normStr(p.lang).toLowerCase();
    if (!rLang && dLang) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "lang",
        rawValue: "(missing)",
        renderedValue: dLang,
        message: "<html lang> present in rendered DOM but missing in raw HTML",
      });
    }

    // 10. Viewport
    const rVp = normStr(raw.viewport);
    const dVp = normStr(p.viewport);
    if (!rVp && dVp) {
      rawVsRenderedMismatches.push({
        url: pageUrl,
        field: "viewport",
        rawValue: "(missing)",
        renderedValue: dVp,
        message: "<meta name=\"viewport\"> present in rendered DOM but missing in raw HTML",
      });
    }
  }

  return {
    duplicateTitles,
    duplicateDescriptions,
    canonicalMismatches,
    brokenInternalLinks,
    redirectChains,
    sitemapUrlsNon200,
    orphanPages,
    thinPages,
    missingAltImages,
    missingLang,
    missingViewport,
    genericAnchors,
    robotsBlocksCorePages,
    robotsPartialDisallows,
    aiBotRules,
    rawVsRenderedMismatches,
  };
}

// ─── Deterministic Baseline Scorer & Issue Builder (P0-2 + P0-4) ───────────────

const SEVERITY_PENALTY: Record<IssueDraft["severity"], number> = {
  critical: 18,
  high: 9,
  medium: 5,
  low: 2,
};

const SEARCH_CRAWLER_BOTS = new Set(["googlebot", "*"]);
const AI_CITATION_BOTS = new Set(["oai-searchbot", "claude-searchbot", "perplexitybot"]);

export type DeterministicBaseline = {
  overallScore: number;
  categoryScores: {
    technical: number;
    onPage: number;
    contentAndEEAT: number;
    schemaAndGEO: number;
  };
  issues: IssueDraft[];
};

export function computeDeterministicBaseline(
  crawl: CrawlResult,
  findings: DeterministicFindings
): DeterministicBaseline {
  const { pages, manifests } = crawl;
  const issues: IssueDraft[] = [];
  const origin = (() => {
    try {
      return new URL(pages[0]?.finalUrl || pages[0]?.url || "https://example.com").origin;
    } catch {
      return "https://example.com";
    }
  })();

  const corePages = pages.filter((p) => !p.error);
  const okPages = corePages.filter((p) => p.status === 200);

  // Helper to evaluate worse-of-raw/rendered text field
  const rawReady = (p: (typeof pages)[number]) => Boolean(p.rawHtml && !p.rawHtml.error);

  // ── TECHNICAL ISSUES ────────────────────────────────────────────────────────
  const blockedSearchBots = findings.robotsBlocksCorePages.filter((r) =>
    SEARCH_CRAWLER_BOTS.has(r.bot.toLowerCase())
  );
  if (blockedSearchBots.length > 0) {
    issues.push({
      id: "technical-robots-blocks-sitewide",
      severity: "critical",
      category: "Technical",
      title: "robots.txt blocks search engine crawlers sitewide",
      affectedUrls: [`${origin}/robots.txt`],
      evidence: blockedSearchBots.map((b) => `${b.bot}: ${b.rule}`).join("; "),
      impact: "Search crawlers are prevented from indexing pages across the domain.",
      fixSummary: "Remove Disallow: / for Googlebot and * or restrict only private/admin paths.",
      codeFix: {
        language: "text",
        filenameHint: "public/robots.txt",
        snippet: `User-agent: *\nAllow: /\nDisallow: /admin/\n\nSitemap: ${origin}/sitemap.xml`,
      },
    });
  } else if (!manifests.robotsTxt.exists) {
    issues.push({
      id: "technical-robots-missing",
      severity: "low",
      category: "Technical",
      title: "No /robots.txt manifest found",
      affectedUrls: [`${origin}/robots.txt`],
      evidence: `GET ${origin}/robots.txt returned HTTP ${manifests.robotsTxt.status ?? "error"}`,
      impact: "Crawler directives and sitemap discovery are unmanaged.",
      fixSummary: "Publish a /robots.txt file declaring Allow: / and your sitemap URL.",
      codeFix: {
        language: "text",
        filenameHint: "public/robots.txt",
        snippet: `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml`,
      },
    });
  }

  // HTTP -> HTTPS redirect check (no redirect OR temporary 302/307)
  if (manifests.httpRedirect && !manifests.httpRedirect.error) {
    const hr = manifests.httpRedirect;
    if (!hr.redirectsToHttps && hr.status !== null && hr.status < 400) {
      issues.push({
        id: "technical-http-no-https-redirect",
        severity: "high",
        category: "Technical",
        title: "HTTP origin does not redirect to HTTPS",
        affectedUrls: [hr.checkedUrl],
        evidence: `GET ${hr.checkedUrl} returned HTTP ${hr.status} (Location: ${hr.location ?? "none"}) instead of permanently redirecting to HTTPS.`,
        impact: "Split HTTP/HTTPS indexing, duplicate content risk, and insecure transport warnings.",
        fixSummary: "Configure a permanent 301 or 308 redirect from http:// to https://.",
        codeFix: {
          language: "nginx",
          filenameHint: "nginx.conf",
          snippet: "server {\n  listen 80;\n  return 301 https://$host$request_uri;\n}",
        },
      });
    } else if (hr.redirectsToHttps && !hr.isPermanent && hr.status !== null) {
      issues.push({
        id: "technical-http-temporary-redirect",
        severity: "medium",
        category: "Technical",
        title: `HTTP to HTTPS uses temporary HTTP ${hr.status} instead of permanent 301/308`,
        affectedUrls: [hr.checkedUrl],
        evidence: `HEAD ${hr.checkedUrl} returned HTTP ${hr.status} -> ${hr.location ?? "https://"}`,
        impact: "Temporary redirects delay canonical HTTPS consolidation and link-equity transfer.",
        fixSummary: "Change the HTTP->HTTPS redirect status from temporary (302/307) to permanent (301/308).",
        codeFix: {
          language: "nginx",
          filenameHint: "proxy / nginx config",
          snippet: "return 308 https://$host$request_uri;",
        },
      });
    }
  }

  if (
    origin.startsWith("https://") &&
    manifests.originHeaders.status === 200 &&
    !manifests.originHeaders.strictTransportSecurity
  ) {
    issues.push({
      id: "technical-missing-hsts",
      severity: "low",
      category: "Technical",
      title: "Missing Strict-Transport-Security (HSTS) header",
      affectedUrls: [`${origin}/`],
      evidence: `HTTPS origin responded 200 without Strict-Transport-Security header.`,
      impact: "Clients may still connect over plain HTTP on first navigation.",
      fixSummary: "Add Strict-Transport-Security: max-age=31536000; includeSubDomains.",
      codeFix: null,
    });
  }

  // noindex on core pages (worse of raw or rendered)
  const noindexPages = okPages.filter((p) => {
    const rawR = rawReady(p) ? (p.rawHtml?.robotsMeta ?? "").toLowerCase() : "";
    const domR = (p.robotsMeta ?? "").toLowerCase();
    return rawR.includes("noindex") || domR.includes("noindex") || rawR.includes("none") || domR.includes("none");
  });
  if (noindexPages.length > 0) {
    issues.push({
      id: "technical-core-noindex",
      severity: "critical",
      category: "Technical",
      title: "Core page has noindex directive",
      affectedUrls: noindexPages.map((p) => p.finalUrl || p.url),
      evidence: `meta robots contains noindex/none on ${noindexPages.length} crawled 200 page(s).`,
      impact: "Search engines drop these pages from search results completely.",
      fixSummary: "Remove noindex from pages intended for organic discovery.",
      codeFix: null,
    });
  }

  if (!manifests.sitemapXml.exists || manifests.sitemapXml.discoveredUrlsCount === 0) {
    issues.push({
      id: "technical-sitemap-missing-or-empty",
      severity: "medium",
      category: "Technical",
      title: "XML sitemap missing or empty",
      affectedUrls: [`${origin}/sitemap.xml`],
      evidence: `exists=${manifests.sitemapXml.exists}, status=${manifests.sitemapXml.status ?? "none"}, urls=${manifests.sitemapXml.discoveredUrlsCount}`,
      impact: "Search engines rely solely on link discovery and may miss deep URLs.",
      fixSummary: "Publish a valid /sitemap.xml containing canonical 200-status URLs.",
      codeFix: null,
    });
  }

  if (findings.sitemapUrlsNon200.length > 0) {
    issues.push({
      id: "technical-sitemap-non200",
      severity: "medium",
      category: "Technical",
      title: "XML sitemap lists non-200 URLs",
      affectedUrls: findings.sitemapUrlsNon200.map((s) => s.url),
      evidence: findings.sitemapUrlsNon200.slice(0, 5).map((s) => `${s.url} -> ${s.status}`).join("; "),
      impact: "Wastes crawl budget and undermines trust in sitemap signals.",
      fixSummary: "Remove redirecting or broken URLs from sitemap.xml.",
      codeFix: null,
    });
  }

  if (findings.canonicalMismatches.length > 0) {
    issues.push({
      id: "technical-canonical-mismatches",
      severity: "high",
      category: "Technical",
      title: "Canonical tag targets invalid, cross-host, or non-200 URL",
      affectedUrls: findings.canonicalMismatches.map((c) => c.url),
      evidence: findings.canonicalMismatches.slice(0, 5).map((c) => `${c.url}: ${c.problem}`).join("; "),
      impact: "Search engines ignore broken canonicals and may index duplicate or wrong URLs.",
      fixSummary: "Point <link rel=\"canonical\"> to the exact self-referencing 200 HTTPS URL.",
      codeFix: null,
    });
  }

  const missingCanonicalRawOrDom = okPages.filter((p) => {
    const rawMissing = rawReady(p) && !p.rawHtml?.canonical;
    const domMissing = !p.canonical;
    return rawMissing || domMissing;
  });
  if (missingCanonicalRawOrDom.length > 0) {
    const rawOnlyMissing = missingCanonicalRawOrDom.some(
      (p) => rawReady(p) && !p.rawHtml?.canonical && Boolean(p.canonical)
    );
    issues.push({
      id: "technical-missing-canonical",
      severity: "medium",
      category: "Technical",
      title: rawOnlyMissing
        ? "Canonical tag missing in raw HTML on crawled pages"
        : "Missing <link rel=\"canonical\"> on crawled pages",
      affectedUrls: missingCanonicalRawOrDom.map((p) => p.finalUrl || p.url),
      evidence: `${missingCanonicalRawOrDom.length} of ${okPages.length} pages lack a server-rendered canonical link.`,
      impact: "Increases duplicate URL indexing risk across query params and trailing slashes.",
      fixSummary: "Render a self-referencing <link rel=\"canonical\" href=\"...\" /> in the server HTML <head>.",
      codeFix: {
        language: "html",
        filenameHint: "head template",
        snippet: `<link rel="canonical" href="${okPages[0]?.finalUrl || origin}/" />`,
      },
    });
  }

  if (findings.brokenInternalLinks.length > 0) {
    issues.push({
      id: "technical-broken-internal-links",
      severity: "high",
      category: "Technical",
      title: "Broken internal links (4xx/5xx or unreachable)",
      affectedUrls: Array.from(new Set(findings.brokenInternalLinks.map((b) => b.href))),
      evidence: findings.brokenInternalLinks
        .slice(0, 5)
        .map((b) => `${b.onUrl} -> ${b.href} (${b.status})`)
        .join("; "),
      impact: "Breaks user navigation and wastes crawler link equity.",
      fixSummary: "Update or remove links pointing to broken internal paths.",
      codeFix: null,
    });
  }

  if (findings.redirectChains.length > 0) {
    issues.push({
      id: "technical-redirect-chains",
      severity: "medium",
      category: "Technical",
      title: "Internal URLs trigger redirects during crawl",
      affectedUrls: findings.redirectChains.map((r) => r.url),
      evidence: findings.redirectChains
        .slice(0, 5)
        .map((r) => `${r.url} (${r.hops} hop(s), final ${r.finalStatus})`)
        .join("; "),
      impact: "Adds crawl latency and dilutes link signals.",
      fixSummary: "Link directly to final canonical URLs and flatten multi-hop redirects.",
      codeFix: null,
    });
  }

  if (findings.missingViewport.length > 0) {
    issues.push({
      id: "technical-missing-viewport",
      severity: "medium",
      category: "Technical",
      title: "Missing <meta name=\"viewport\"> in raw HTML or DOM",
      affectedUrls: findings.missingViewport,
      evidence: `${findings.missingViewport.length} page(s) lack a viewport meta tag in raw HTML or rendered DOM.`,
      impact: "Hurts mobile usability and mobile-first indexing.",
      fixSummary: "Include <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" /> in server HTML.",
      codeFix: null,
    });
  }

  // ── ON-PAGE ISSUES (WORSE OF RAW HTML AND RENDERED DOM) ─────────────────────
  const missingRawTitlePages = okPages.filter((p) => {
    const rawMissing = rawReady(p) && !(p.rawHtml?.title ?? "").trim();
    const domMissing = !(p.title ?? "").trim();
    return rawMissing || domMissing;
  });
  if (missingRawTitlePages.length > 0) {
    issues.push({
      id: "onpage-missing-title",
      severity: "high",
      category: "On-Page",
      title: "Missing <title> in raw HTML or rendered DOM",
      affectedUrls: missingRawTitlePages.map((p) => p.finalUrl || p.url),
      evidence: `${missingRawTitlePages.length} page(s) have an empty or missing <title>.`,
      impact: "Search engines cannot display a proper SERP headline.",
      fixSummary: "Set a unique 30–60 character <title> directly in the server HTML <head>.",
      codeFix: null,
    });
  }

  const bareOrShortTitlePages = okPages.filter((p) => {
    const rLen = rawReady(p) ? (p.rawHtml?.title ?? "").trim().length : 999;
    const dLen = (p.title ?? "").trim().length;
    const minLen = Math.min(rLen, dLen);
    return minLen > 0 && minLen < 30;
  });
  if (bareOrShortTitlePages.length > 0) {
    const sample = bareOrShortTitlePages[0];
    const sampleTitle =
      rawReady(sample) && (sample.rawHtml?.title ?? "").trim().length < (sample.title ?? "").trim().length
        ? sample.rawHtml?.title
        : sample.title;
    issues.push({
      id: "onpage-bare-or-short-titles",
      severity: "high",
      category: "On-Page",
      title: "Bare or under-30-character <title> tags in raw HTML / DOM",
      affectedUrls: bareOrShortTitlePages.map((p) => p.finalUrl || p.url),
      evidence: `${bareOrShortTitlePages.length} page(s) have short/bare titles (e.g. "${sampleTitle}" — ${(sampleTitle ?? "").length} chars).`,
      impact: "Non-JS crawlers and search engines see generic brand-only titles without target keywords.",
      fixSummary: "Render unique, descriptive 30–60 character titles server-side on every route.",
      codeFix: null,
    });
  }

  const longTitlePages = okPages.filter((p) => {
    const rLen = rawReady(p) ? (p.rawHtml?.title ?? "").trim().length : 0;
    const dLen = (p.title ?? "").trim().length;
    return Math.max(rLen, dLen) > 65;
  });
  if (longTitlePages.length > 0) {
    issues.push({
      id: "onpage-long-titles",
      severity: "low",
      category: "On-Page",
      title: "Page <title> exceeds 65 characters",
      affectedUrls: longTitlePages.map((p) => p.finalUrl || p.url),
      evidence: `${longTitlePages.length} page(s) exceed 65 characters and risk SERP truncation.`,
      impact: "Truncated titles lose clarity and click-through rate in search results.",
      fixSummary: "Keep <title> tags concise (30–60 characters).",
      codeFix: null,
    });
  }

  if (findings.duplicateTitles.length > 0) {
    const top = findings.duplicateTitles[0];
    issues.push({
      id: "onpage-duplicate-titles",
      severity: "high",
      category: "On-Page",
      title: `Duplicate <title> across ${top.urls.length} crawled pages ("${top.title}")`,
      affectedUrls: top.urls,
      evidence: `${findings.duplicateTitles.length} duplicate title group(s) found (worse of raw HTML & rendered DOM).`,
      impact: "Causes keyword cannibalization and weak differentiation in SERPs.",
      fixSummary: "Render route-specific unique titles server-side for every indexable URL.",
      codeFix: null,
    });
  }

  const missingDescPages = okPages.filter((p) => {
    const rawMissing = rawReady(p) && !(p.rawHtml?.description ?? "").trim();
    const domMissing = !(p.description ?? "").trim();
    return rawMissing || domMissing;
  });
  if (missingDescPages.length > 0) {
    const rawMissingOnly = missingDescPages.some(
      (p) => rawReady(p) && !(p.rawHtml?.description ?? "").trim() && Boolean((p.description ?? "").trim())
    );
    issues.push({
      id: "onpage-missing-meta-description",
      severity: "medium",
      category: "On-Page",
      title: rawMissingOnly
        ? "Meta description missing in raw HTML (only injected client-side)"
        : "Missing <meta name=\"description\"> on crawled pages",
      affectedUrls: missingDescPages.map((p) => p.finalUrl || p.url),
      evidence: `${missingDescPages.length} of ${okPages.length} crawled page(s) lack a meta description in raw HTML or rendered DOM.`,
      impact: "Non-JS bots and initial search crawlers fall back to arbitrary page snippets.",
      fixSummary: "Output a unique 110–160 character <meta name=\"description\"> in server HTML.",
      codeFix: null,
    });
  }

  const missingOgImagePages = okPages.filter((p) => {
    const rawMissing = rawReady(p) && !(p.rawHtml?.ogTags?.["og:image"] ?? "").trim();
    const domMissing = !(p.ogTags?.["og:image"] ?? "").trim();
    return rawMissing || domMissing;
  });
  if (missingOgImagePages.length > 0) {
    issues.push({
      id: "onpage-missing-og-image",
      severity: "medium",
      category: "On-Page",
      title: "Missing og:image Open Graph tag in raw HTML / DOM",
      affectedUrls: missingOgImagePages.map((p) => p.finalUrl || p.url),
      evidence: `${missingOgImagePages.length} page(s) lack og:image in raw HTML (social crawlers do not execute JS).`,
      impact: "Social media shares on Facebook, LinkedIn, and X fall back to random buttons or broken previews.",
      fixSummary: "Serve <meta property=\"og:image\" content=\"https://.../og-image.png\" /> in raw server HTML.",
      codeFix: {
        language: "html",
        filenameHint: "server HTML <head>",
        snippet: `<meta property="og:image" content="${origin}/og-image.png" />`,
      },
    });
  }

  const missingH1Pages = okPages.filter((p) => {
    const rawMissing = rawReady(p) && p.rawHtml!.h1Count === 0;
    const domMissing = p.headings.filter((h) => h.level === 1).length === 0;
    return rawMissing || domMissing;
  });
  if (missingH1Pages.length > 0) {
    const clientInjected = missingH1Pages.some(
      (p) =>
        rawReady(p) &&
        p.rawHtml!.h1Count === 0 &&
        p.headings.some((h) => h.level === 1)
    );
    issues.push({
      id: "onpage-missing-h1",
      severity: "high",
      category: "On-Page",
      title: clientInjected
        ? "<h1> heading missing in raw HTML (injected only after JS hydration)"
        : "Missing <h1> heading on crawled pages",
      affectedUrls: missingH1Pages.map((p) => p.finalUrl || p.url),
      evidence: `${missingH1Pages.length} of ${okPages.length} page(s) have 0 <h1> elements in raw HTML or rendered DOM.`,
      impact: "Non-JS crawlers and extractors see no primary topic heading on initial HTML load.",
      fixSummary: "Server-render one clear <h1> heading per page in the initial HTML response.",
      codeFix: null,
    });
  }

  const multipleH1Pages = okPages.filter(
    (p) => p.headings.filter((h) => h.level === 1).length > 1 || (rawReady(p) && p.rawHtml!.h1Count > 1)
  );
  if (multipleH1Pages.length > 0) {
    issues.push({
      id: "onpage-multiple-h1",
      severity: "low",
      category: "On-Page",
      title: "Multiple <h1> headings on page",
      affectedUrls: multipleH1Pages.map((p) => p.finalUrl || p.url),
      evidence: `${multipleH1Pages.length} page(s) contain more than one <h1> element.`,
      impact: "Dilutes primary heading hierarchy.",
      fixSummary: "Reserve <h1> for the single main page headline and use <h2>–<h3> for subsections.",
      codeFix: null,
    });
  }

  if (findings.missingLang.length > 0) {
    issues.push({
      id: "onpage-missing-lang",
      severity: "medium",
      category: "On-Page",
      title: "Missing lang attribute on <html> in raw HTML or DOM",
      affectedUrls: findings.missingLang,
      evidence: `${findings.missingLang.length} page(s) lack <html lang="..."> in raw HTML or rendered DOM.`,
      impact: "Search engines and screen readers lack explicit language targeting.",
      fixSummary: "Set <html lang=\"en\"> in the root server template.",
      codeFix: null,
    });
  }

  if (findings.missingAltImages.length > 0) {
    issues.push({
      id: "onpage-missing-image-alt",
      severity: "medium",
      category: "On-Page",
      title: "Images missing alt attributes",
      affectedUrls: findings.missingAltImages.map((m) => m.url),
      evidence: findings.missingAltImages
        .slice(0, 5)
        .map((m) => `${m.url}: ${m.count} img(s)`)
        .join("; "),
      impact: "Reduces image search visibility and accessibility compliance.",
      fixSummary: "Add descriptive alt text to content images (or alt=\"\" for purely decorative icons).",
      codeFix: null,
    });
  }

  // Surface consolidated raw-vs-rendered mismatch finding when JS changes key SEO tags
  if (findings.rawVsRenderedMismatches.length > 0) {
    const affected = Array.from(new Set(findings.rawVsRenderedMismatches.map((m) => m.url)));
    const sampleMsgs = Array.from(
      new Set(findings.rawVsRenderedMismatches.map((m) => `${m.field}: ${m.message}`))
    ).slice(0, 6);
    issues.push({
      id: "onpage-raw-vs-rendered-mismatch",
      severity: "high",
      category: "On-Page",
      title: "Client-side rendering alters SEO metadata between raw HTML and rendered DOM",
      affectedUrls: affected,
      evidence: `${findings.rawVsRenderedMismatches.length} mismatch(es) across ${affected.length} page(s): ${sampleMsgs.join(" | ")}`,
      impact: "Social scrapers (Facebook, X, LinkedIn), fast non-JS crawlers, and many AI bots only see raw HTML.",
      fixSummary: "Enable SSR / prerendering or inject title, description, canonical, og:image, H1, and JSON-LD server-side.",
      codeFix: null,
    });
  }

  // ── CONTENT & E-E-A-T ISSUES ────────────────────────────────────────────────
  if (findings.thinPages.length > 0) {
    const csrHidden = findings.thinPages.some((tp) => {
      const page = okPages.find((p) => (p.finalUrl || p.url) === tp.url);
      return page && page.wordCount >= THIN_WORD_THRESHOLD && (page.rawHtml?.wordCount ?? 0) < 50;
    });
    issues.push({
      id: "content-thin-pages",
      severity: csrHidden ? "high" : "medium",
      category: "Content & E-E-A-T",
      title: csrHidden
        ? "Raw HTML delivers thin/empty body content before JS hydration"
        : `Thin content (< ${THIN_WORD_THRESHOLD} words) on non-utility pages`,
      affectedUrls: findings.thinPages.map((t) => t.url),
      evidence: findings.thinPages
        .slice(0, 6)
        .map((t) => `${t.url} (${t.wordCount} raw/effective words)`)
        .join("; "),
      impact: "Non-JS crawlers and AI retrievers may see little or no indexable copy.",
      fixSummary: csrHidden
        ? "Server-side render primary page copy so raw HTML contains full semantic content."
        : "Expand core pages with concrete details, specs, examples, and FAQs.",
      codeFix: null,
    });
  }

  if (findings.orphanPages.length > 0) {
    issues.push({
      id: "content-orphan-pages",
      severity: "medium",
      category: "Content & E-E-A-T",
      title: "Orphan pages with 0 inbound internal links",
      affectedUrls: findings.orphanPages,
      evidence: `${findings.orphanPages.length} crawled page(s) received zero internal links from other crawled pages.`,
      impact: "Orphaned URLs receive minimal internal authority and are harder for users and bots to reach.",
      fixSummary: "Link to important pages from main navigation or contextual hubs.",
      codeFix: null,
    });
  }

  if (findings.genericAnchors.length > 0) {
    issues.push({
      id: "content-generic-anchors",
      severity: "low",
      category: "Content & E-E-A-T",
      title: "Generic anchor text ('click here', 'learn more', etc.)",
      affectedUrls: Array.from(new Set(findings.genericAnchors.map((g) => g.onUrl))),
      evidence: findings.genericAnchors
        .slice(0, 5)
        .map((g) => `${g.onUrl}: "${g.anchorText}" x${g.count}`)
        .join("; "),
      impact: "Generic anchors give weak topical context to search engines and screen readers.",
      fixSummary: "Replace generic link text with descriptive phrases naming the destination topic.",
      codeFix: null,
    });
  }

  // ── SCHEMA & GEO ISSUES (WORSE OF RAW HTML AND RENDERED DOM) ────────────────
  const missingJsonLdPages = okPages.filter((p) => {
    const rawMissing = rawReady(p) && p.rawHtml!.jsonLdCount === 0;
    const domMissing = (p.jsonLdBlocks?.length ?? 0) === 0;
    return rawMissing || domMissing;
  });
  if (missingJsonLdPages.length > 0) {
    const clientOnlyJsonLd = missingJsonLdPages.some(
      (p) => rawReady(p) && p.rawHtml!.jsonLdCount === 0 && (p.jsonLdBlocks?.length ?? 0) > 0
    );
    issues.push({
      id: "geo-missing-jsonld",
      severity: "high",
      category: "Schema & GEO",
      title: clientOnlyJsonLd
        ? "JSON-LD structured data missing from raw HTML (injected only client-side)"
        : "No Schema.org JSON-LD structured data on crawled pages",
      affectedUrls: missingJsonLdPages.map((p) => p.finalUrl || p.url),
      evidence: `${missingJsonLdPages.length} of ${okPages.length} 200 page(s) have 0 JSON-LD blocks in raw HTML or rendered DOM.`,
      impact: "Rich results eligibility and machine entity disambiguation for AI answer engines are weakened.",
      fixSummary: "Embed valid Organization / WebSite / WebPage JSON-LD directly in server-rendered HTML.",
      codeFix: null,
    });
  }

  const invalidJsonLdPages = okPages.filter((p) => {
    const rawErrs = rawReady(p) ? p.rawHtml!.jsonLdErrors.length > 0 : false;
    const domErrs = (p.jsonLdBlocks ?? []).some((b) => "rawParseError" in b);
    return rawErrs || domErrs;
  });
  if (invalidJsonLdPages.length > 0) {
    issues.push({
      id: "geo-invalid-jsonld",
      severity: "high",
      category: "Schema & GEO",
      title: "Invalid JSON-LD syntax on crawled pages",
      affectedUrls: invalidJsonLdPages.map((p) => p.finalUrl || p.url),
      evidence: invalidJsonLdPages
        .map((p) => `${p.finalUrl || p.url}: ${(p.rawHtml?.jsonLdErrors ?? []).join(", ") || "parse error"}`)
        .join("; "),
      impact: "Malformed JSON-LD blocks are ignored by search engines and AI parsers.",
      fixSummary: "Fix JSON syntax errors and validate with Schema.org / Rich Results Test.",
      codeFix: null,
    });
  }

  if (!manifests.llmsTxt.exists || manifests.llmsTxt.lineCount < 5 || !manifests.llmsTxt.hasMarkdownLinks) {
    issues.push({
      id: "geo-llms-txt-missing-or-sparse",
      severity: "medium",
      category: "Schema & GEO",
      title: manifests.llmsTxt.exists
        ? "/llms.txt exists but is sparse or missing markdown links"
        : "No /llms.txt manifest for AI answer engines",
      affectedUrls: [`${origin}/llms.txt`],
      evidence: `GET ${origin}/llms.txt -> status=${manifests.llmsTxt.status ?? "error"}, lines=${manifests.llmsTxt.lineCount}, markdownLinks=${manifests.llmsTxt.hasMarkdownLinks}; crawled ${pages.length} page(s).`,
      impact: "AI agents lack a curated, token-efficient map of the site's authoritative pages.",
      fixSummary: "Publish a spec-compliant /llms.txt with Content-Type: text/plain linking only to real live pages.",
      codeFix: null,
    });
  }

  const blockedCitationBots = findings.robotsBlocksCorePages.filter((r) =>
    AI_CITATION_BOTS.has(r.bot.toLowerCase())
  );
  if (blockedCitationBots.length > 0) {
    issues.push({
      id: "geo-ai-citation-bots-blocked",
      severity: "high",
      category: "Schema & GEO",
      title: "AI search/citation bots blocked sitewide in robots.txt",
      affectedUrls: [`${origin}/robots.txt`],
      evidence: blockedCitationBots.map((b) => `${b.bot}: ${b.rule}`).join("; "),
      impact: "ChatGPT Search, Claude Search, and Perplexity cannot crawl or cite the site.",
      fixSummary: "Allow OAI-SearchBot, Claude-SearchBot, and PerplexityBot in robots.txt if AI citations are desired.",
      codeFix: null,
    });
  }

  const scoreCat = (category: IssueCategory): number => {
    const penalty = issues
      .filter((i) => i.category === category)
      .reduce((sum, i) => sum + (SEVERITY_PENALTY[i.severity] ?? 5), 0);
    return Math.max(0, Math.min(100, 100 - penalty));
  };

  const categoryScores = {
    technical: scoreCat("Technical"),
    onPage: scoreCat("On-Page"),
    contentAndEEAT: scoreCat("Content & E-E-A-T"),
    schemaAndGEO: scoreCat("Schema & GEO"),
  };

  const overallScore = Math.round(
    categoryScores.technical * 0.3 +
      categoryScores.onPage * 0.25 +
      categoryScores.contentAndEEAT * 0.2 +
      categoryScores.schemaAndGEO * 0.25
  );

  return { overallScore, categoryScores, issues };
}
