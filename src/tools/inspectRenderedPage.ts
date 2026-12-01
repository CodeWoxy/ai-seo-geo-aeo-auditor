/**
 * inspect_rendered_page — headless Playwright page inspection
 * Returns structured telemetry: meta, headings, images, links, JSON-LD, etc.
 * Plan 04 §inspect_rendered_page
 */

import { z } from "zod";
import type { Browser, BrowserContext, Page } from "playwright";
import { guardUrl } from "@/security/urlGuard";
import { inspectRawHtml, type RawHtmlSnapshot } from "./inspectRawHtml";

// ─── Zod schema ────────────────────────────────────────────────────────────────

export const InspectRenderedPageArgsSchema = z.object({
  url: z.string().min(1, "url is required"),
  userAgentType: z
    .enum(["desktop", "mobile_bot", "ai_bot"])
    .optional()
    .default("desktop"),
});

export type InspectRenderedPageArgs = z.infer<typeof InspectRenderedPageArgsSchema>;

// ─── UA / viewport profiles ───────────────────────────────────────────────────

const UA_PROFILES: Record<string, { userAgent: string; viewport: { width: number; height: number } }> = {
  desktop: {
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
  },
  mobile_bot: {
    userAgent:
      "Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/90.0.4430.212 Mobile Safari/537.36",
    viewport: { width: 390, height: 844 },
  },
  ai_bot: {
    userAgent:
      "GPTBot/1.0 (+https://openai.com/gptbot)",
    viewport: { width: 1280, height: 800 },
  },
};

// ─── Output types ──────────────────────────────────────────────────────────────

export interface RedirectHop {
  from: string;
  to: string;
  status: number;
}

export interface HeadingEntry {
  level: number;
  text: string;
}

export interface ImageStats {
  totalImages: number;
  missingAltCount: number;
  emptyAltCount: number;
  missingDimensionsCount: number;
  sampleSelectors: string[];
}

export interface LinkStats {
  internalLinks: number;
  externalLinks: number;
  brokenOrSuspiciousHrefs: number;
  genericAnchorCount: number;
  internalLinkUrls: string[];
  externalLinkUrls: string[];
  genericAnchors: { anchorText: string; target: string }[];
}

export type JsonLdBlock =
  | Record<string, unknown>
  | { rawParseError: string; raw: string };

export interface InspectRenderedPageResult {
  url: string;
  finalUrl: string;
  status: number | null;
  loadTimeMs: number;
  redirectChain: RedirectHop[];
  title: string | null;
  description: string | null;
  canonical: string | null;
  robotsMeta: string | null;
  viewport: string | null;
  lang: string | null;
  charset: string | null;
  hreflangAlternates: { hreflang: string; href: string }[];
  ogTags: Record<string, string>;
  twitterTags: Record<string, string>;
  headings: HeadingEntry[];
  hierarchySkips: string[];
  wordCount: number;
  textToHtmlRatio: number;
  mainTextExcerpt: string;
  imageStats: ImageStats;
  linkStats: LinkStats;
  jsonLdBlocks: JsonLdBlock[];
  rawHtml?: RawHtmlSnapshot;
  error?: string;
}

// ─── Constants ─────────────────────────────────────────────────────────────────

const NAV_TIMEOUT = 20_000;
const TOOL_TIMEOUT = 30_000;
const EXCERPT_MAX = 1_500;
const SAMPLE_SELECTORS_MAX = 10;
const GENERIC_ANCHORS = new Set([
  "click here", "here", "read more", "learn more", "more", "click",
  "details", "this", "link", "see more", "go", "view", "visit",
]);

// ─── Page evaluation (runs in browser context) ─────────────────────────────────

type PageMetrics = {
  title: string | null;
  description: string | null;
  canonical: string | null;
  robotsMeta: string | null;
  viewport: string | null;
  lang: string | null;
  charset: string | null;
  hreflangAlternates: { hreflang: string; href: string }[];
  ogTags: Record<string, string>;
  twitterTags: Record<string, string>;
  headings: HeadingEntry[];
  hierarchySkips: string[];
  wordCount: number;
  textToHtmlRatio: number;
  mainTextExcerpt: string;
  imageStats: ImageStats;
  linkStats: LinkStats;
  jsonLdBlocks: JsonLdBlock[];
  origin: string;
};

async function evaluatePage(page: Page, pageOrigin: string): Promise<PageMetrics> {
  return page.evaluate((origin: string) => {
    // ── Meta ──────────────────────────────────────────────────────────────────
    const title = document.title || null;
    const descEl = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    const description = descEl?.content ?? null;

    const canonicalEl = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    const canonical = canonicalEl?.href ?? null;

    const robotsEl = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    const robotsMeta = robotsEl?.content ?? null;

    const viewportEl = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    const viewport = viewportEl?.content ?? null;

    const lang = document.documentElement.lang || null;
    const charsetEl = document.querySelector<HTMLMetaElement>("meta[charset]");
    const charset = charsetEl?.getAttribute("charset") ?? null;

    // ── Hreflang ──────────────────────────────────────────────────────────────
    const hreflangAlternates: { hreflang: string; href: string }[] = [];
    document.querySelectorAll<HTMLLinkElement>('link[rel="alternate"][hreflang]').forEach((el) => {
      const hreflang = el.hreflang;
      const href = el.href;
      if (hreflang && href) hreflangAlternates.push({ hreflang, href });
    });

    // ── OG / Twitter tags ─────────────────────────────────────────────────────
    const ogTags: Record<string, string> = {};
    const twitterTags: Record<string, string> = {};
    document.querySelectorAll<HTMLMetaElement>("meta[property^='og:']").forEach((el) => {
      const prop = el.getAttribute("property")?.toLowerCase();
      if (prop) ogTags[prop] = el.content;
    });
    document
      .querySelectorAll<HTMLMetaElement>("meta[name^='twitter:'], meta[property^='twitter:']")
      .forEach((el) => {
        const name = (el.getAttribute("name") ?? el.getAttribute("property"))?.toLowerCase();
        if (name && !(name in twitterTags)) twitterTags[name] = el.content;
      });

    // ── Headings ──────────────────────────────────────────────────────────────
    const headings: HeadingEntry[] = [];
    document.querySelectorAll<HTMLHeadingElement>("h1, h2, h3, h4, h5, h6").forEach((el) => {
      headings.push({ level: parseInt(el.tagName[1]), text: el.innerText.trim().slice(0, 200) });
    });

    // Detect hierarchy skips (h1→h3+, h2→h4+, etc.)
    const hierarchySkips: string[] = [];
    for (let i = 1; i < headings.length; i++) {
      const prev = headings[i - 1];
      const curr = headings[i];
      if (curr.level > prev.level + 1) {
        hierarchySkips.push(`h${prev.level}→h${curr.level}`);
      }
    }

    // ── Word count / text ratio ───────────────────────────────────────────────
    const bodyText = document.body?.innerText ?? "";
    const wordCount = bodyText.trim().split(/\s+/).filter(Boolean).length;
    const htmlLength = document.documentElement.outerHTML.length;
    const textToHtmlRatio = htmlLength > 0 ? Math.round((bodyText.length / htmlLength) * 1000) / 1000 : 0;
    const mainTextExcerpt = bodyText.slice(0, 1500);

    // ── Images ────────────────────────────────────────────────────────────────
    const images = Array.from(document.querySelectorAll<HTMLImageElement>("img"));
    const totalImages = images.length;
    let missingAltCount = 0;
    let emptyAltCount = 0;
    let missingDimensionsCount = 0;
    const sampleSelectors: string[] = [];

    images.forEach((img) => {
      if (!img.hasAttribute("alt")) missingAltCount++;
      else if (img.alt.trim() === "") emptyAltCount++;
      if (!img.hasAttribute("width") || !img.hasAttribute("height")) missingDimensionsCount++;
      if (sampleSelectors.length < 10) {
        const src = img.getAttribute("src");
        if (src) sampleSelectors.push(`img[src="${src.slice(0, 60)}"]`);
      }
    });

    // ── Links ────────────────────────────────────────────────────────────────
    const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"));
    let internalLinks = 0;
    let externalLinks = 0;
    let brokenOrSuspiciousHrefs = 0;
    let genericAnchorCount = 0;
    const internalLinkSet = new Set<string>();
    const externalLinkSet = new Set<string>();
    const genericAnchors: { anchorText: string; target: string }[] = [];

    const genericSet = new Set([
      "click here", "here", "read more", "learn more", "more", "click",
      "details", "this", "link", "see more", "go", "view", "visit",
    ]);

    anchors.forEach((a) => {
      const href = a.getAttribute("href") ?? "";
      const text = a.innerText.trim().toLowerCase();

      if (href.startsWith("javascript:") || href === "#" || href === "" || href.startsWith("mailto:") || href.startsWith("tel:")) {
        brokenOrSuspiciousHrefs++;
        return;
      }

      let resolvedHref: string | null = null;
      try {
        const resolved = new URL(href, origin);
        if (resolved.protocol === "http:" || resolved.protocol === "https:") {
          resolved.hash = "";
          resolvedHref = resolved.href;
          if (resolved.origin === origin) {
            internalLinks++;
            internalLinkSet.add(resolvedHref);
          } else {
            externalLinks++;
            externalLinkSet.add(resolvedHref);
          }
        } else {
          brokenOrSuspiciousHrefs++;
        }
      } catch {
        brokenOrSuspiciousHrefs++;
      }

      if (genericSet.has(text)) {
        genericAnchorCount++;
        if (resolvedHref && genericAnchors.length < 50) {
          genericAnchors.push({ anchorText: text, target: resolvedHref });
        }
      }
    });

    // ── JSON-LD ───────────────────────────────────────────────────────────────
    const jsonLdBlocks: Array<Record<string, unknown> | { rawParseError: string; raw: string }> = [];
    document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]').forEach((el) => {
      try {
        const parsed = JSON.parse(el.textContent ?? "");
        jsonLdBlocks.push(parsed as Record<string, unknown>);
      } catch (err) {
        jsonLdBlocks.push({
          rawParseError: err instanceof Error ? err.message : "parse error",
          raw: (el.textContent ?? "").slice(0, 300),
        });
      }
    });

    return {
      title,
      description,
      canonical,
      robotsMeta,
      viewport,
      lang,
      charset,
      hreflangAlternates,
      ogTags,
      twitterTags,
      headings,
      hierarchySkips,
      wordCount,
      textToHtmlRatio,
      mainTextExcerpt,
      imageStats: { totalImages, missingAltCount, emptyAltCount, missingDimensionsCount, sampleSelectors },
      linkStats: {
        internalLinks,
        externalLinks,
        brokenOrSuspiciousHrefs,
        genericAnchorCount,
        internalLinkUrls: Array.from(internalLinkSet),
        externalLinkUrls: Array.from(externalLinkSet),
        genericAnchors,
      },
      jsonLdBlocks,
      origin,
    };
  }, pageOrigin);
}

// ─── Main tool function ────────────────────────────────────────────────────────

export async function inspectRenderedPage(
  args: InspectRenderedPageArgs,
  browser: Browser | null
): Promise<InspectRenderedPageResult> {
  const { url, userAgentType = "desktop" } = args;
  const start = Date.now();

  // SSRF guard
  let guardedUrl: Awaited<ReturnType<typeof guardUrl>>;
  try {
    guardedUrl = await guardUrl(url);
  } catch (err: unknown) {
    return {
      url,
      finalUrl: url,
      status: null,
      loadTimeMs: 0,
      redirectChain: [],
      title: null,
      description: null,
      canonical: null,
      robotsMeta: null,
      viewport: null,
      lang: null,
      charset: null,
      hreflangAlternates: [],
      ogTags: {},
      twitterTags: {},
      headings: [],
      hierarchySkips: [],
      wordCount: 0,
      textToHtmlRatio: 0,
      mainTextExcerpt: "",
      imageStats: { totalImages: 0, missingAltCount: 0, emptyAltCount: 0, missingDimensionsCount: 0, sampleSelectors: [] },
      linkStats: { internalLinks: 0, externalLinks: 0, brokenOrSuspiciousHrefs: 0, genericAnchorCount: 0, internalLinkUrls: [], externalLinkUrls: [], genericAnchors: [] },
      jsonLdBlocks: [],
      error: err instanceof Error ? err.message : "URL rejected",
    };
  }

  if (!browser) {
    return {
      url,
      finalUrl: guardedUrl.normalized,
      status: null,
      loadTimeMs: 0,
      redirectChain: [],
      title: null,
      description: null,
      canonical: null,
      robotsMeta: null,
      viewport: null,
      lang: null,
      charset: null,
      hreflangAlternates: [],
      ogTags: {},
      twitterTags: {},
      headings: [],
      hierarchySkips: [],
      wordCount: 0,
      textToHtmlRatio: 0,
      mainTextExcerpt: "",
      imageStats: { totalImages: 0, missingAltCount: 0, emptyAltCount: 0, missingDimensionsCount: 0, sampleSelectors: [] },
      linkStats: { internalLinks: 0, externalLinks: 0, brokenOrSuspiciousHrefs: 0, genericAnchorCount: 0, internalLinkUrls: [], externalLinkUrls: [], genericAnchors: [] },
      jsonLdBlocks: [],
      error: "No browser instance available",
    };
  }

  const profile = UA_PROFILES[userAgentType] ?? UA_PROFILES.desktop;

  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    context = await browser.newContext({
      userAgent: profile.userAgent,
      viewport: profile.viewport,
    });

    page = await context.newPage();

    // Block images, media, fonts — keep scripts/styles/XHR for SPA hydration
    await page.route("**/*", (route) => {
      const type = route.request().resourceType();
      if (type === "image" || type === "media" || type === "font") {
        route.abort();
      } else {
        route.continue();
      }
    });

    const redirectChain: RedirectHop[] = [];
    let finalStatus: number | null = null;

    page.on("response", (response) => {
      if (
        !response.request().isNavigationRequest() ||
        response.request().frame() !== page?.mainFrame()
      ) {
        return;
      }
      const status = response.status();
      if (status >= 300 && status < 400) {
        redirectChain.push({
          from: response.url(),
          to: response.headers()["location"] ?? "",
          status,
        });
      } else {
        finalStatus = status;
      }
    });

    // Fetch raw HTML (no JS) concurrently with Chromium navigation
    const rawHtmlPromise = inspectRawHtml(guardedUrl.normalized, profile.userAgent);

    // Navigate with networkidle fallback
    let navError: string | undefined;
    try {
      await page.goto(guardedUrl.normalized, {
        waitUntil: "networkidle",
        timeout: NAV_TIMEOUT,
      });
    } catch {
      try {
        await page.goto(guardedUrl.normalized, {
          waitUntil: "domcontentloaded",
          timeout: NAV_TIMEOUT,
        });
      } catch (err2: unknown) {
        navError = err2 instanceof Error ? err2.message : "navigation failed";
      }
    }

    const rawHtml = await rawHtmlPromise;
    const finalUrl = page.url();
    const loadTimeMs = Date.now() - start;

    // Determine page origin for link classification
    let pageOrigin = guardedUrl.normalized;
    try {
      pageOrigin = new URL(finalUrl).origin;
    } catch { /* keep guardedUrl.normalized */ }

    if (navError) {
      return {
        url,
        finalUrl,
        status: finalStatus,
        loadTimeMs,
        redirectChain,
        title: null,
        description: null,
        canonical: null,
        robotsMeta: null,
        viewport: null,
        lang: null,
        charset: null,
        hreflangAlternates: [],
        ogTags: {},
        twitterTags: {},
        headings: [],
        hierarchySkips: [],
        wordCount: 0,
        textToHtmlRatio: 0,
        mainTextExcerpt: "",
        imageStats: { totalImages: 0, missingAltCount: 0, emptyAltCount: 0, missingDimensionsCount: 0, sampleSelectors: [] },
        linkStats: { internalLinks: 0, externalLinks: 0, brokenOrSuspiciousHrefs: 0, genericAnchorCount: 0, internalLinkUrls: [], externalLinkUrls: [], genericAnchors: [] },
        jsonLdBlocks: [],
        rawHtml,
        error: navError,
      };
    }

    const metrics = await evaluatePage(page, pageOrigin);

    return {
      url,
      finalUrl,
      status: finalStatus,
      loadTimeMs,
      redirectChain,
      ...metrics,
      rawHtml,
    };
  } catch (err: unknown) {
    return {
      url,
      finalUrl: guardedUrl.normalized,
      status: null,
      loadTimeMs: Date.now() - start,
      redirectChain: [],
      title: null,
      description: null,
      canonical: null,
      robotsMeta: null,
      viewport: null,
      lang: null,
      charset: null,
      hreflangAlternates: [],
      ogTags: {},
      twitterTags: {},
      headings: [],
      hierarchySkips: [],
      wordCount: 0,
      textToHtmlRatio: 0,
      mainTextExcerpt: "",
      imageStats: { totalImages: 0, missingAltCount: 0, emptyAltCount: 0, missingDimensionsCount: 0, sampleSelectors: [] },
      linkStats: { internalLinks: 0, externalLinks: 0, brokenOrSuspiciousHrefs: 0, genericAnchorCount: 0, internalLinkUrls: [], externalLinkUrls: [], genericAnchors: [] },
      jsonLdBlocks: [],
      error: err instanceof Error ? err.message : "unknown error",
    };
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
  }
}

// ─── JSON Schema ───────────────────────────────────────────────────────────────

export const INSPECT_RENDERED_PAGE_SCHEMA = {
  type: "object",
  properties: {
    url: { type: "string", description: "Absolute URL to render and inspect" },
    userAgentType: {
      type: "string",
      enum: ["desktop", "mobile_bot", "ai_bot"],
      description: "User agent profile to use (default: desktop)",
    },
  },
  required: ["url"],
  additionalProperties: false,
} as const;


