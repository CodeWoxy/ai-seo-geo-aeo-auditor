/**
 * check_domain_manifests — probes robots.txt, sitemap.xml, llms.txt, llms-full.txt
 * for a given origin, returns structured manifest data.
 * Plan 04 §check_domain_manifests
 */

import { z } from "zod";
import { guardUrl } from "@/security/urlGuard";
import {
  parseRobotsTxt,
  type BotVerdict,
  type RobotsGroup,
} from "@/security/robotsParser";

// ─── Zod schema (input validation) ────────────────────────────────────────────

export const CheckDomainManifestsArgsSchema = z.object({
  origin: z
    .string()
    .min(1, "origin is required")
    .describe("Scheme + host, e.g. https://example.com"),
});

export type CheckDomainManifestsArgs = z.infer<
  typeof CheckDomainManifestsArgsSchema
>;

// ─── Output types ──────────────────────────────────────────────────────────────

export interface OriginHeaders {
  status: number | null;
  ttfbMs: number | null;
  server: string | null;
  xRobotsTag: string | null;
  strictTransportSecurity: string | null;
  contentSecurityPolicy: string | null;
  cacheControl: string | null;
}

export interface HttpRedirectProbe {
  checkedUrl: string;
  status: number | null;
  location: string | null;
  redirectsToHttps: boolean;
  isPermanent: boolean;
  error?: string;
}

export interface RobotsTxtResult {
  exists: boolean;
  status: number | null;
  rawExcerpt: string;
  botRules: Record<string, BotVerdict>;
  disallowedPaths?: Record<string, string[]>;
  groups?: RobotsGroup[];
  declaredSitemaps: string[];
  parseErrors: string[];
}

export interface SitemapXmlResult {
  exists: boolean;
  status: number | null;
  isIndex: boolean;
  discoveredUrlsCount: number;
  sampleUrls: string[];
  parseErrors: string[];
}

export interface LlmsTxtResult {
  exists: boolean;
  status: number | null;
  lineCount: number;
  hasMarkdownLinks: boolean;
  excerpt: string;
}

export interface LlmsFullTxtResult {
  exists: boolean;
  status: number | null;
  byteLength: number;
}

export interface CheckDomainManifestsResult {
  originHeaders: OriginHeaders;
  httpRedirect?: HttpRedirectProbe;
  robotsTxt: RobotsTxtResult;
  sitemapXml: SitemapXmlResult;
  llmsTxt: LlmsTxtResult;
  llmsFullTxt: LlmsFullTxtResult;
  error?: string;
}

// ─── Constants ─────────────────────────────────────────────────────────────────

const TIMEOUT_MS = 10_000;
const EXCERPT_MAX = 1_500;
const LLMS_EXCERPT_MAX = 500;
const SITEMAP_URL_CAP = 1_000;
const SITEMAP_SAMPLE = 10;
const CHILD_SITEMAPS_MAX = 10;

// ─── Helpers ───────────────────────────────────────────────────────────────────

function makeAbortController() {
  return new AbortController();
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = TIMEOUT_MS
): Promise<{ res: Response; ttfbMs: number } | { error: string }> {
  const ctrl = makeAbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const start = Date.now();
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    return { res, ttfbMs: Date.now() - start };
  } catch (err: unknown) {
    return {
      error:
        err instanceof Error ? err.message : "fetch error",
    };
  } finally {
    clearTimeout(timer);
  }
}

// ─── sitemap.xml parser ────────────────────────────────────────────────────────

function extractLocElements(xml: string): string[] {
  const locs: string[] = [];
  const regex = /<loc>\s*(.*?)\s*<\/loc>/gi;
  let match;
  while ((match = regex.exec(xml)) !== null) {
    locs.push(match[1].trim());
  }
  return locs;
}

async function parseSitemap(
  origin: string,
  sitemapUrl: string,
  depth = 0
): Promise<{
  isIndex: boolean;
  discoveredUrlsCount: number;
  sampleUrls: string[];
  parseErrors: string[];
}> {
  const parseErrors: string[] = [];

  let xml = "";
  try {
    const fetched = await fetchWithTimeout(sitemapUrl, {}, TIMEOUT_MS);
    if ("error" in fetched) {
      return { isIndex: false, discoveredUrlsCount: 0, sampleUrls: [], parseErrors: [`fetch error: ${fetched.error}`] };
    }
    if (!fetched.res.ok) {
      return { isIndex: false, discoveredUrlsCount: 0, sampleUrls: [], parseErrors: [`HTTP ${fetched.res.status}`] };
    }
    xml = await fetched.res.text();
  } catch (err: unknown) {
    parseErrors.push(err instanceof Error ? err.message : "unknown error");
    return { isIndex: false, discoveredUrlsCount: 0, sampleUrls: [], parseErrors };
  }

  const isIndex = /<sitemapindex/i.test(xml);

  if (isIndex && depth === 0) {
    // Fetch up to 10 child sitemaps
    const childUrls = extractLocElements(xml).slice(0, CHILD_SITEMAPS_MAX);
    let totalCount = 0;
    const allSamples: string[] = [];
    const childErrors: string[] = [];

    await Promise.all(
      childUrls.map(async (childUrl) => {
        try {
          await guardUrl(childUrl);
        } catch {
          childErrors.push(`Skipped unsafe child: ${childUrl}`);
          return;
        }
        const childResult = await parseSitemap(origin, childUrl, 1);
        totalCount += childResult.discoveredUrlsCount;
        for (const e of childResult.parseErrors) childErrors.push(e);
        for (const u of childResult.sampleUrls) {
          if (allSamples.length < SITEMAP_SAMPLE) allSamples.push(u);
        }
      })
    );

    return {
      isIndex: true,
      discoveredUrlsCount: Math.min(totalCount, SITEMAP_URL_CAP),
      sampleUrls: allSamples.slice(0, SITEMAP_SAMPLE),
      parseErrors: childErrors,
    };
  }

  const locs = extractLocElements(xml);
  const capped = Math.min(locs.length, SITEMAP_URL_CAP);
  return {
    isIndex,
    discoveredUrlsCount: capped,
    sampleUrls: locs.slice(0, SITEMAP_SAMPLE),
    parseErrors,
  };
}

// ─── HTTP->HTTPS Redirect Probe ───────────────────────────────────────────────

async function probeHttpRedirect(baseUrl: string): Promise<HttpRedirectProbe> {
  let httpUrl: string;
  try {
    const u = new URL(baseUrl);
    if (u.port && u.port !== "80" && u.port !== "443") {
      return {
        checkedUrl: baseUrl,
        status: null,
        location: null,
        redirectsToHttps: u.protocol === "https:",
        isPermanent: false,
      };
    }
    httpUrl = `http://${u.hostname}/`;
  } catch {
    return {
      checkedUrl: baseUrl,
      status: null,
      location: null,
      redirectsToHttps: false,
      isPermanent: false,
      error: "Invalid origin URL",
    };
  }

  try {
    await guardUrl(httpUrl);
  } catch (err: unknown) {
    return {
      checkedUrl: httpUrl,
      status: null,
      location: null,
      redirectsToHttps: false,
      isPermanent: false,
      error: err instanceof Error ? err.message : "HTTP probe blocked by guard",
    };
  }

  let fetched = await fetchWithTimeout(httpUrl, {
    method: "HEAD",
    redirect: "manual",
  });
  if (
    "error" in fetched ||
    ("res" in fetched && fetched.res.status === 405)
  ) {
    fetched = await fetchWithTimeout(httpUrl, {
      method: "GET",
      redirect: "manual",
    });
  }

  if ("error" in fetched) {
    return {
      checkedUrl: httpUrl,
      status: null,
      location: null,
      redirectsToHttps: false,
      isPermanent: false,
      error: fetched.error,
    };
  }

  const { res } = fetched;
  const status = res.status;
  const location = res.headers.get("location");
  let redirectsToHttps = false;
  if (status >= 300 && status < 400 && location) {
    try {
      const resolved = new URL(location, httpUrl);
      redirectsToHttps = resolved.protocol === "https:";
    } catch {
      redirectsToHttps = location.toLowerCase().startsWith("https://");
    }
  }
  const isPermanent = redirectsToHttps && (status === 301 || status === 308);

  return {
    checkedUrl: httpUrl,
    status,
    location,
    redirectsToHttps,
    isPermanent,
  };
}

// ─── Main tool function ────────────────────────────────────────────────────────

export async function checkDomainManifests(
  args: CheckDomainManifestsArgs
): Promise<CheckDomainManifestsResult> {
  const { origin } = args;

  // Strip trailing slash for clean path appending
  const base = origin.replace(/\/+$/, "");

  // Guard the origin first
  try {
    await guardUrl(base + "/");
  } catch (err: unknown) {
    return {
      originHeaders: { status: null, ttfbMs: null, server: null, xRobotsTag: null, strictTransportSecurity: null, contentSecurityPolicy: null, cacheControl: null },
      httpRedirect: { checkedUrl: base, status: null, location: null, redirectsToHttps: false, isPermanent: false },
      robotsTxt: { exists: false, status: null, rawExcerpt: "", botRules: {}, disallowedPaths: {}, groups: [], declaredSitemaps: [], parseErrors: [] },
      sitemapXml: { exists: false, status: null, isIndex: false, discoveredUrlsCount: 0, sampleUrls: [], parseErrors: [] },
      llmsTxt: { exists: false, status: null, lineCount: 0, hasMarkdownLinks: false, excerpt: "" },
      llmsFullTxt: { exists: false, status: null, byteLength: 0 },
      error: err instanceof Error ? err.message : "URL rejected by security guard",
    };
  }

  // ── 1. Origin headers & HTTP->HTTPS redirect probe ───────────────────────────
  const [originHeadersResult, httpRedirect] = await Promise.all([
    fetchWithTimeout(`${base}/`, { method: "GET" }),
    probeHttpRedirect(base),
  ]);
  let originHeaders: OriginHeaders;

  if ("error" in originHeadersResult) {
    originHeaders = { status: null, ttfbMs: null, server: null, xRobotsTag: null, strictTransportSecurity: null, contentSecurityPolicy: null, cacheControl: null };
  } else {
    const { res, ttfbMs } = originHeadersResult;
    originHeaders = {
      status: res.status,
      ttfbMs,
      server: res.headers.get("server"),
      xRobotsTag: res.headers.get("x-robots-tag"),
      strictTransportSecurity: res.headers.get("strict-transport-security"),
      contentSecurityPolicy: res.headers.get("content-security-policy"),
      cacheControl: res.headers.get("cache-control"),
    };
  }

  // ── 2. robots.txt ────────────────────────────────────────────────────────────
  const robotsUrl = `${base}/robots.txt`;
  const robotsFetched = await fetchWithTimeout(robotsUrl, { method: "GET" });
  let robotsTxt: RobotsTxtResult;

  if ("error" in robotsFetched) {
    robotsTxt = { exists: false, status: null, rawExcerpt: "", botRules: {}, disallowedPaths: {}, groups: [], declaredSitemaps: [], parseErrors: [robotsFetched.error] };
  } else {
    const { res } = robotsFetched;
    if (!res.ok) {
      robotsTxt = { exists: false, status: res.status, rawExcerpt: "", botRules: {}, disallowedPaths: {}, groups: [], declaredSitemaps: [], parseErrors: [] };
    } else {
      const raw = await res.text();
      const excerpt = raw.slice(0, EXCERPT_MAX);
      const { botRules, disallowedPaths, groups, declaredSitemaps, parseErrors } = parseRobotsTxt(raw);
      robotsTxt = { exists: true, status: res.status, rawExcerpt: excerpt, botRules, disallowedPaths, groups, declaredSitemaps, parseErrors };
      console.info("[robots.txt]", {
        url: robotsUrl,
        botRules,
        disallowedPaths,
        rawExcerpt: excerpt.slice(0, 400),
      });
    }
  }

  // ── 3. sitemap.xml ───────────────────────────────────────────────────────────
  const sitemapUrl = `${base}/sitemap.xml`;
  let sitemapXml: SitemapXmlResult;
  const sitemapHead = await fetchWithTimeout(sitemapUrl, { method: "HEAD" });

  if ("error" in sitemapHead || !("res" in sitemapHead && sitemapHead.res.ok)) {
    const status = "res" in sitemapHead ? sitemapHead.res.status : null;
    sitemapXml = { exists: false, status, isIndex: false, discoveredUrlsCount: 0, sampleUrls: [], parseErrors: [] };
  } else {
    const parsed = await parseSitemap(base, sitemapUrl);
    sitemapXml = { exists: true, status: sitemapHead.res.status, ...parsed };
  }

  // ── 4. llms.txt ──────────────────────────────────────────────────────────────
  const llmsUrl = `${base}/llms.txt`;
  const llmsFetched = await fetchWithTimeout(llmsUrl, { method: "GET" });
  let llmsTxt: LlmsTxtResult;

  if ("error" in llmsFetched) {
    llmsTxt = { exists: false, status: null, lineCount: 0, hasMarkdownLinks: false, excerpt: "" };
  } else {
    const { res } = llmsFetched;
    if (!res.ok) {
      llmsTxt = { exists: false, status: res.status, lineCount: 0, hasMarkdownLinks: false, excerpt: "" };
    } else {
      const text = await res.text();
      llmsTxt = {
        exists: true,
        status: res.status,
        lineCount: text.split(/\r?\n/).length,
        hasMarkdownLinks: /\[[^\]]+\]\([^)]+\)/.test(text),
        excerpt: text.slice(0, LLMS_EXCERPT_MAX),
      };
    }
  }

  // ── 5. llms-full.txt ─────────────────────────────────────────────────────────
  const llmsFullUrl = `${base}/llms-full.txt`;
  const llmsFullFetched = await fetchWithTimeout(llmsFullUrl, { method: "HEAD" });
  let llmsFullTxt: LlmsFullTxtResult;

  if ("error" in llmsFullFetched) {
    llmsFullTxt = { exists: false, status: null, byteLength: 0 };
  } else {
    const { res } = llmsFullFetched;
    if (!res.ok) {
      llmsFullTxt = { exists: false, status: res.status, byteLength: 0 };
    } else {
      const contentLength = res.headers.get("content-length");
      const byteLength = contentLength ? parseInt(contentLength, 10) || 0 : 0;
      llmsFullTxt = { exists: true, status: res.status, byteLength };
    }
  }

  return { originHeaders, httpRedirect, robotsTxt, sitemapXml, llmsTxt, llmsFullTxt };
}

// ─── JSON Schema (OpenAI function-calling format) ──────────────────────────────

export const CHECK_DOMAIN_MANIFESTS_SCHEMA = {
  type: "object",
  properties: {
    origin: {
      type: "string",
      description: "Scheme + host, e.g. https://example.com",
    },
  },
  required: ["origin"],
  additionalProperties: false,
} as const;
