/**
 * src/crawler/deterministicRules.ts
 * Zero-token deterministic rule checks over CrawlResult.
 * Emits exact machine facts (duplicates, canonicals, broken links, orphans, thin pages, etc.)
 * Plan 06 §deterministicRules.ts
 */

import { checkUrlBatchStatus } from "@/tools/checkUrlBatchStatus";
import { normalizeCrawlUrl, type CrawlResult } from "./crawlEngine";

// ─── Types ─────────────────────────────────────────────────────────────────────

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
  aiBotRules: Record<string, "allowed" | "blocked" | "unknown">;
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

  // 1. Duplicate titles & descriptions (exact match after trim + casefold, cap 20 groups)
  const titleGroups = new Map<string, { display: string; urls: string[] }>();
  const descGroups = new Map<string, string[]>();

  for (const p of pages) {
    const pageUrl = p.finalUrl || p.url;
    if (p.title) {
      const key = p.title.trim().toLowerCase();
      if (key) {
        const entry = titleGroups.get(key) ?? { display: p.title.trim(), urls: [] };
        entry.urls.push(pageUrl);
        titleGroups.set(key, entry);
      }
    }
    if (p.description) {
      const key = p.description.trim().toLowerCase();
      if (key) {
        const list = descGroups.get(key) ?? [];
        list.push(pageUrl);
        descGroups.set(key, list);
      }
    }
  }

  const duplicateTitles = Array.from(titleGroups.values())
    .filter((g) => g.urls.length > 1)
    .slice(0, MAX_DUPLICATE_GROUPS)
    .map((g) => ({ title: g.display, urls: g.urls }));

  const duplicateDescriptions = Array.from(descGroups.values())
    .filter((urls) => urls.length > 1)
    .slice(0, MAX_DUPLICATE_GROUPS)
    .map((urls) => ({ urls }));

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

  // 8. Thin pages (wordCount < 250 on non-utility paths, excluding error pages)
  const thinPages = pages
    .filter(
      (p) =>
        !p.error &&
        p.status === 200 &&
        p.wordCount < THIN_WORD_THRESHOLD &&
        !isUtilityPath(p.finalUrl || p.url)
    )
    .map((p) => ({ url: p.finalUrl || p.url, wordCount: p.wordCount }));

  // 9. Missing alt images
  const missingAltImages = pages
    .filter((p) => p.imageStats.missingAltCount > 0)
    .map((p) => ({
      url: p.finalUrl || p.url,
      count: p.imageStats.missingAltCount,
      sample: p.imageStats.sampleSelectors.slice(0, 5),
    }));

  // 10. Missing lang & viewport
  const missingLang = pages
    .filter((p) => !p.error && !p.lang)
    .map((p) => p.finalUrl || p.url);

  const missingViewport = pages
    .filter((p) => !p.error && !p.viewport)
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

  // 12. Robots blocks core pages & AI bot rules
  const aiBotRules = { ...manifests.robotsTxt.botRules };
  const robotsBlocksCorePages: { bot: string; rule: string }[] = [];
  for (const [bot, verdict] of Object.entries(aiBotRules)) {
    if (verdict === "blocked") {
      robotsBlocksCorePages.push({ bot, rule: "Disallow: /" });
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
    aiBotRules,
  };
}
