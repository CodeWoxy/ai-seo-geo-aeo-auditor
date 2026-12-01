/**
 * Regression verification suite covering P0-1..P0-4, P1-5..P1-7, P2-8..P2-9.
 * Run with: npx -y tsx scripts/verify-regressions.ts
 */

import assert from "node:assert";
import {
  evaluateRobotsPath,
  parseRobotsTxt,
  TRACKED_ROBOTS_BOTS,
} from "../src/security/robotsParser";
import { parseRawHtmlString } from "../src/tools/inspectRawHtml";
import {
  computeDeterministicBaseline,
  computeDeterministicFindings,
} from "../src/crawler/deterministicRules";
import type { CrawlResult, CrawledPage } from "../src/crawler/crawlEngine";
import {
  buildFallbackReport,
  sanitizeGeneratedAssets,
} from "../src/llm/orchestrator";

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`PASS: ${msg}`);
  } else {
    failures++;
    console.error(`FAIL: ${msg}`);
  }
}

function makeMockPage(overrides: Partial<CrawledPage> = {}): CrawledPage {
  return {
    url: "https://example.com/",
    finalUrl: "https://example.com/",
    status: 200,
    loadTimeMs: 320,
    redirectChain: [],
    title: "Example Brand — Fast Server-Rendered Documentation & Guides",
    description:
      "Comprehensive server-rendered documentation covering setup, API reference, pricing, and architecture details for Example Brand.",
    canonical: "https://example.com/",
    robotsMeta: null,
    viewport: "width=device-width, initial-scale=1",
    lang: "en",
    charset: "utf-8",
    hreflangAlternates: [],
    ogTags: {
      "og:title": "Example Brand — Docs",
      "og:image": "https://example.com/og.png",
    },
    twitterTags: { "twitter:card": "summary_large_image" },
    headings: [{ level: 1, text: "Example Brand Documentation" }],
    hierarchySkips: [],
    wordCount: 450,
    textToHtmlRatio: 0.25,
    mainTextExcerpt: "Example Brand provides reliable infrastructure...",
    imageStats: {
      totalImages: 1,
      missingAltCount: 0,
      emptyAltCount: 0,
      missingDimensionsCount: 0,
      sampleSelectors: [],
    },
    linkStats: {
      internalLinks: 2,
      externalLinks: 0,
      brokenOrSuspiciousHrefs: 0,
      genericAnchorCount: 0,
      internalLinkUrls: ["https://example.com/docs", "https://example.com/pricing"],
      externalLinkUrls: [],
      genericAnchors: [],
    },
    jsonLdBlocks: [{ "@context": "https://schema.org", "@type": "WebSite", name: "Example Brand" }],
    rawHtml: {
      status: 200,
      finalUrl: "https://example.com/",
      redirectChain: [],
      title: "Example Brand — Fast Server-Rendered Documentation & Guides",
      description:
        "Comprehensive server-rendered documentation covering setup, API reference, pricing, and architecture details for Example Brand.",
      canonical: "https://example.com/",
      robotsMeta: null,
      viewport: "width=device-width, initial-scale=1",
      lang: "en",
      ogTags: {
        "og:title": "Example Brand — Docs",
        "og:image": "https://example.com/og.png",
      },
      twitterTags: { "twitter:card": "summary_large_image" },
      h1Count: 1,
      h1Texts: ["Example Brand Documentation"],
      jsonLdCount: 1,
      jsonLdValidCount: 1,
      jsonLdErrors: [],
      wordCount: 450,
    },
    inboundInternalLinks: 1,
    clickDepth: 0,
    ...overrides,
  };
}

function makeMockCrawl(pages: CrawledPage[], robotsRaw: string): CrawlResult {
  const parsedRobots = parseRobotsTxt(robotsRaw);
  const pageCache = new Map<string, CrawledPage>();
  for (const p of pages) {
    pageCache.set(p.url, p);
    pageCache.set(p.finalUrl, p);
  }
  return {
    pages,
    manifests: {
      originHeaders: {
        status: 200,
        ttfbMs: 120,
        server: "nginx",
        xRobotsTag: null,
        strictTransportSecurity: "max-age=31536000",
        contentSecurityPolicy: null,
        cacheControl: "public, max-age=3600",
      },
      httpRedirect: {
        checkedUrl: "http://example.com/",
        status: 301,
        location: "https://example.com/",
        redirectsToHttps: true,
        isPermanent: true,
      },
      robotsTxt: {
        exists: true,
        status: 200,
        rawExcerpt: robotsRaw,
        botRules: parsedRobots.botRules,
        disallowedPaths: parsedRobots.disallowedPaths,
        groups: parsedRobots.groups,
        declaredSitemaps: parsedRobots.declaredSitemaps,
        parseErrors: parsedRobots.parseErrors,
      },
      sitemapXml: {
        exists: true,
        status: 200,
        isIndex: false,
        discoveredUrlsCount: pages.length,
        sampleUrls: pages.map((p) => p.finalUrl),
        parseErrors: [],
      },
      llmsTxt: {
        exists: true,
        status: 200,
        lineCount: 10,
        hasMarkdownLinks: true,
        excerpt: "# Example",
      },
      llmsFullTxt: { exists: false, status: 404, byteLength: 0 },
    },
    linkGraph: [],
    pageCache,
    stats: {
      pagesCrawled: pages.length,
      durationMs: 1200,
      truncated: false,
      robotsSkippedUrls: [],
      errors: [],
    },
  };
}

async function run() {
  console.log("=== 1. P0-1 RFC 9309 robots.txt tests ===");
  const allowAllRobots = parseRobotsTxt(
    "User-agent: *\nDisallow:\nSitemap: https://codewoxy.com/sitemap.xml\n"
  );
  for (const bot of TRACKED_ROBOTS_BOTS) {
    check(
      allowAllRobots.botRules[bot] === "allowed",
      `Empty Disallow: marks ${bot} as allowed`
    );
  }
  check(
    evaluateRobotsPath(allowAllRobots.groups, "*", "/").allowed === true,
    "Empty Disallow: allows / for *"
  );

  const blockAllRobots = parseRobotsTxt("User-agent: *\nDisallow: /\n");
  check(
    blockAllRobots.botRules["*"] === "blocked" &&
      blockAllRobots.botRules["googlebot"] === "blocked",
    "Literal Disallow: / blocks * and googlebot"
  );
  check(
    evaluateRobotsPath(blockAllRobots.groups, "googlebot", "/about").allowed === false,
    "Literal Disallow: / blocks /about for googlebot"
  );

  const adminOnlyRobots = parseRobotsTxt("User-agent: *\nDisallow: /admin/\n");
  check(
    adminOnlyRobots.botRules["*"] === "allowed",
    "Disallow: /admin/ keeps root / allowed"
  );
  check(
    evaluateRobotsPath(adminOnlyRobots.groups, "*", "/").allowed === true &&
      evaluateRobotsPath(adminOnlyRobots.groups, "*", "/pricing").allowed === true &&
      evaluateRobotsPath(adminOnlyRobots.groups, "*", "/admin/").allowed === false &&
      evaluateRobotsPath(adminOnlyRobots.groups, "*", "/admin/users").allowed === false,
    "Disallow: /admin/ blocks only /admin/ paths"
  );

  const tieAllowRobots = parseRobotsTxt(
    "User-agent: *\nDisallow: /docs/\nAllow: /docs/\n"
  );
  check(
    evaluateRobotsPath(tieAllowRobots.groups, "*", "/docs/intro").allowed === true,
    "RFC 9309 tie-breaker prefers Allow over equal-length Disallow"
  );

  console.log("\n=== 2. P0-2 Raw HTML vs Rendered DOM tests ===");
  const ssrHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Example Brand &amp; Docs</title>
  <meta name="description" content="Complete server-rendered guide for Example Brand." />
  <link rel="canonical" href="https://example.com/" />
  <meta property="og:image" content="https://example.com/og.png" />
  <meta name="twitter:card" content="summary_large_image" />
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Example Brand"}</script>
</head>
<body>
  <h1>Example Brand &amp; Docs</h1>
  <p>${"word ".repeat(300)}</p>
</body>
</html>`;
  const parsedSsr = parseRawHtmlString(ssrHtml, "https://example.com/");
  check(parsedSsr.title === "Example Brand & Docs", "Raw parser decodes HTML entities in title");
  check(parsedSsr.h1Count === 1 && parsedSsr.h1Texts[0] === "Example Brand & Docs", "Raw parser extracts H1");
  check(parsedSsr.jsonLdValidCount === 1, "Raw parser validates JSON-LD");
  check(parsedSsr.ogTags["og:image"] === "https://example.com/og.png", "Raw parser captures og:image");

  const cleanSsrPage = makeMockPage({
    title: "Example Brand & Docs — Complete Reference Guide",
    description: "Complete server-rendered guide for Example Brand covering API and deployment.",
    headings: [{ level: 1, text: "Example Brand & Docs" }],
    rawHtml: {
      ...makeMockPage().rawHtml!,
      title: "Example Brand & Docs — Complete Reference Guide",
      description: "Complete server-rendered guide for Example Brand covering API and deployment.",
      h1Texts: ["Example Brand & Docs"],
    },
  });
  const ssrCrawl = makeMockCrawl([cleanSsrPage], "User-agent: *\nDisallow:\n");
  const ssrFindings = await computeDeterministicFindings(ssrCrawl);
  check(
    ssrFindings.rawVsRenderedMismatches.length === 0 &&
      ssrFindings.robotsBlocksCorePages.length === 0,
    "Plain SSR page has 0 raw-vs-rendered mismatches and 0 false robots findings"
  );

  // CSR / raw-missing simulation (mirrors codewoxy.com behavior)
  const csrPage = makeMockPage({
    url: "https://codewoxy.test/",
    finalUrl: "https://codewoxy.test/",
    title: "CodeWoxy — Full-Stack Web Engineering & Automation",
    description: "Custom software, AI integration, and web engineering by CodeWoxy.",
    headings: [{ level: 1, text: "Build faster with CodeWoxy" }],
    jsonLdBlocks: [{ "@context": "https://schema.org", "@type": "Organization", name: "CodeWoxy" }],
    rawHtml: {
      status: 200,
      finalUrl: "https://codewoxy.test/",
      redirectChain: [],
      title: "CodeWoxy",
      description: null,
      canonical: null,
      robotsMeta: null,
      viewport: "width=device-width, initial-scale=1",
      lang: "en",
      ogTags: {},
      twitterTags: {},
      h1Count: 0,
      h1Texts: [],
      jsonLdCount: 0,
      jsonLdValidCount: 0,
      jsonLdErrors: [],
      wordCount: 12,
    },
  });
  const csrCrawl = makeMockCrawl([csrPage], "User-agent: *\nDisallow:\n");
  csrCrawl.manifests.httpRedirect = {
    checkedUrl: "http://codewoxy.test/",
    status: 200,
    location: null,
    redirectsToHttps: false,
    isPermanent: false,
  };
  const csrFindings = await computeDeterministicFindings(csrCrawl);
  const csrBaseline = computeDeterministicBaseline(csrCrawl, csrFindings);
  const issueIds = new Set(csrBaseline.issues.map((i) => i.id));
  check(issueIds.has("onpage-bare-or-short-titles"), "Flags bare raw title");
  check(issueIds.has("onpage-missing-meta-description"), "Flags missing raw meta description");
  check(issueIds.has("onpage-missing-og-image"), "Flags missing raw og:image");
  check(issueIds.has("onpage-missing-h1"), "Flags missing raw H1");
  check(issueIds.has("geo-missing-jsonld"), "Flags missing raw JSON-LD");
  check(issueIds.has("technical-http-no-https-redirect"), "Flags HTTP with no HTTPS redirect");
  check(issueIds.has("onpage-raw-vs-rendered-mismatch"), "Emits raw-vs-rendered mismatch finding");

  console.log("\n=== 3. P0-4 Reproducibility regression (±5 pts invariant) ===");
  const run1 = buildFallbackReport({
    agentOutputs: {
      technical: { agent: "technical", score: 40, issues: [] },
      onpage_eeat: {
        agent: "onpage_eeat",
        score: 35,
        issues: [
          {
            id: "llm-extra-clarity",
            severity: "medium",
            category: "Content & E-E-A-T",
            title: "Hero value proposition could include concrete proof metrics",
            affectedUrls: ["https://codewoxy.test/"],
            evidence: "Homepage excerpt lacks customer metrics",
            impact: "Lowers trust",
            fixSummary: "Add quantified proof",
            codeFix: null,
          },
        ],
      },
    },
    warnings: [],
    baseline: csrBaseline,
    crawl: csrCrawl,
  });
  // Simulate second run where ALL LLM agents timed out (empty agentOutputs)
  const run2 = buildFallbackReport({
    agentOutputs: {},
    warnings: ["Agent technical timed out", "Agent onpage_eeat timed out"],
    baseline: csrBaseline,
    crawl: csrCrawl,
  });
  const scoreDiff = Math.abs(run1.overallScore - run2.overallScore);
  check(
    scoreDiff <= 5,
    `Reproducibility regression: score diff ${scoreDiff} <= 5 even when all LLM agents time out (run1=${run1.overallScore}, run2=${run2.overallScore})`
  );

  console.log("\n=== 4. P2-9 Generated asset URL sanitization ===");
  const warnList: string[] = [];
  const cleanAssets = sanitizeGeneratedAssets(
    {
      llmsTxtDraft: [
        "# Example",
        "- [Home](https://example.com/): Main landing page",
        "- [Docs](https://example.com/docs): Linked from home, not crawled",
        "- [Fake About](https://example.com/about): Hallucinated page",
      ].join("\n"),
      robotsTxtSnippet: null,
      recommendedJsonLd: [
        { pageUrl: "https://example.com/", schemaType: "WebSite", jsonLd: "{}" },
        { pageUrl: "https://example.com/about", schemaType: "AboutPage", jsonLd: "{}" },
      ],
    },
    ssrCrawl,
    warnList
  );
  check(
    Boolean(cleanAssets.llmsTxtDraft?.includes("https://example.com/")) &&
      Boolean(cleanAssets.llmsTxtDraft?.includes("(linked, not crawled)")) &&
      !cleanAssets.llmsTxtDraft?.includes("https://example.com/about"),
    "llmsTxtDraft keeps crawled URLs, labels linked-not-crawled URLs, and removes hallucinated URLs"
  );
  check(
    cleanAssets.recommendedJsonLd?.length === 1 &&
      cleanAssets.recommendedJsonLd[0].pageUrl === "https://example.com/",
    "recommendedJsonLd removes uncrawled pageUrl entries"
  );

  console.log(`\nSummary: ${failures === 0 ? "ALL PASSED" : `${failures} FAILED`}`);
  if (failures > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
