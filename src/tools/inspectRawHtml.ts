/**
 * src/tools/inspectRawHtml.ts
 * Plain HTTP GET (no JS execution) raw-HTML fetcher and deterministic parser.
 * Captures the exact server-sent HTML metadata so crawlers and social scrapers
 * (which do not run JS) are audited alongside the Chromium-rendered DOM.
 */

import { guardUrl } from "@/security/urlGuard";

export interface RawRedirectHop {
  from: string;
  to: string;
  status: number;
}

export interface RawHtmlSnapshot {
  status: number | null;
  finalUrl: string;
  redirectChain: RawRedirectHop[];
  title: string | null;
  description: string | null;
  canonical: string | null;
  robotsMeta: string | null;
  viewport: string | null;
  lang: string | null;
  ogTags: Record<string, string>;
  twitterTags: Record<string, string>;
  h1Count: number;
  h1Texts: string[];
  jsonLdCount: number;
  jsonLdValidCount: number;
  jsonLdErrors: string[];
  wordCount: number;
  error?: string;
}

const RAW_FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB cap

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const code = parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
    }
    if (lower.startsWith("#")) {
      const code = parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[lower] ?? full;
  });
}

function collapseText(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseAttributes(tagAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(tagAttrs)) !== null) {
    const key = m[1].toLowerCase();
    const rawVal = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[key] = decodeHtmlEntities(rawVal).trim();
  }
  return attrs;
}

export function parseRawHtmlString(html: string, baseUrl: string): Omit<
  RawHtmlSnapshot,
  "status" | "finalUrl" | "redirectChain" | "error"
> {
  // Strip HTML comments before scanning tags
  const noComments = html.replace(/<!--[\s\S]*?-->/g, "");

  // <html lang="...">
  let lang: string | null = null;
  const htmlTagMatch = noComments.match(/<html\b([^>]*)>/i);
  if (htmlTagMatch) {
    const attrs = parseAttributes(htmlTagMatch[1]);
    if (attrs.lang) lang = attrs.lang;
  }

  // <title>...</title> (take first non-empty outside svg)
  const noSvg = noComments.replace(/<svg\b[\s\S]*?<\/svg>/gi, "");
  let title: string | null = null;
  const titleMatch = noSvg.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const cleaned = decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim();
    title = cleaned || null;
  }

  // <meta ...>
  let description: string | null = null;
  let robotsMeta: string | null = null;
  let viewport: string | null = null;
  const ogTags: Record<string, string> = {};
  const twitterTags: Record<string, string> = {};

  const metaRegex = /<meta\b([^>]*?)\/?>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRegex.exec(noComments)) !== null) {
    const attrs = parseAttributes(metaMatch[1]);
    const name = (attrs.name ?? "").toLowerCase();
    const prop = (attrs.property ?? "").toLowerCase();
    const content = attrs.content;
    if (content === undefined) continue;

    if (name === "description" && description === null) {
      description = content;
    } else if (name === "robots" && robotsMeta === null) {
      robotsMeta = content;
    } else if (name === "viewport" && viewport === null) {
      viewport = content;
    }

    if (prop.startsWith("og:")) {
      ogTags[prop] = content;
    }
    if (name.startsWith("twitter:")) {
      twitterTags[name] = content;
    } else if (prop.startsWith("twitter:") && !twitterTags[prop]) {
      twitterTags[prop] = content;
    }
  }

  // <link rel="canonical" href="...">
  let canonical: string | null = null;
  const linkRegex = /<link\b([^>]*?)\/?>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(noComments)) !== null) {
    const attrs = parseAttributes(linkMatch[1]);
    const relTokens = (attrs.rel ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (relTokens.includes("canonical") && attrs.href) {
      try {
        canonical = new URL(attrs.href, baseUrl).href;
      } catch {
        canonical = attrs.href;
      }
      break;
    }
  }

  // JSON-LD scripts
  let jsonLdCount = 0;
  let jsonLdValidCount = 0;
  const jsonLdErrors: string[] = [];
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let scriptMatch: RegExpExecArray | null;
  while ((scriptMatch = scriptRegex.exec(noComments)) !== null) {
    const attrs = parseAttributes(scriptMatch[1]);
    if ((attrs.type ?? "").toLowerCase() !== "application/ld+json") continue;
    jsonLdCount++;
    const rawBody = scriptMatch[2].trim();
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (parsed && typeof parsed === "object") {
        jsonLdValidCount++;
      } else {
        jsonLdErrors.push(`Block #${jsonLdCount}: JSON-LD root is not an object`);
      }
    } catch (err: unknown) {
      jsonLdErrors.push(
        `Block #${jsonLdCount}: ${err instanceof Error ? err.message : "invalid JSON"}`
      );
    }
  }

  // Strip non-rendered script/style/noscript/template/svg before extracting H1s and body words
  const strippedForContent = noComments
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<template\b[\s\S]*?<\/template>/gi, " ")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ");

  const h1Texts: string[] = [];
  const h1Regex = /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi;
  let h1Match: RegExpExecArray | null;
  while ((h1Match = h1Regex.exec(strippedForContent)) !== null) {
    const text = collapseText(h1Match[1]).slice(0, 200);
    h1Texts.push(text);
  }

  const bodyMatch = strippedForContent.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const contentSlice = bodyMatch
    ? bodyMatch[1]
    : strippedForContent.replace(/<head\b[\s\S]*?<\/head>/gi, " ");
  const visibleText = collapseText(contentSlice);
  const wordCount = visibleText ? visibleText.split(/\s+/).filter(Boolean).length : 0;

  return {
    title,
    description,
    canonical,
    robotsMeta,
    viewport,
    lang,
    ogTags,
    twitterTags,
    h1Count: h1Texts.length,
    h1Texts,
    jsonLdCount,
    jsonLdValidCount,
    jsonLdErrors,
    wordCount,
  };
}

export async function inspectRawHtml(
  url: string,
  userAgent: string
): Promise<RawHtmlSnapshot> {
  const emptySnapshot = (
    finalUrl: string,
    status: number | null,
    redirectChain: RawRedirectHop[],
    error?: string
  ): RawHtmlSnapshot => ({
    status,
    finalUrl,
    redirectChain,
    title: null,
    description: null,
    canonical: null,
    robotsMeta: null,
    viewport: null,
    lang: null,
    ogTags: {},
    twitterTags: {},
    h1Count: 0,
    h1Texts: [],
    jsonLdCount: 0,
    jsonLdValidCount: 0,
    jsonLdErrors: [],
    wordCount: 0,
    ...(error ? { error } : {}),
  });

  let currentUrl = url;
  try {
    const guarded = await guardUrl(url);
    currentUrl = guarded.normalized;
  } catch (err: unknown) {
    return emptySnapshot(
      url,
      null,
      [],
      err instanceof Error ? err.message : "URL rejected"
    );
  }

  const redirectChain: RawRedirectHop[] = [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), RAW_FETCH_TIMEOUT_MS);

  try {
    let finalRes: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: ctrl.signal,
        headers: {
          "User-Agent": userAgent,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) {
          finalRes = res;
          break;
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).href;
        } catch {
          finalRes = res;
          break;
        }
        await guardUrl(nextUrl);
        redirectChain.push({ from: currentUrl, to: nextUrl, status: res.status });
        currentUrl = nextUrl;
        continue;
      }

      finalRes = res;
      break;
    }

    if (!finalRes) {
      return emptySnapshot(currentUrl, null, redirectChain, "Too many redirects");
    }

    const contentType = (finalRes.headers.get("content-type") ?? "").toLowerCase();
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      return emptySnapshot(
        currentUrl,
        finalRes.status,
        redirectChain,
        `Non-HTML content-type: ${contentType}`
      );
    }

    const rawText = (await finalRes.text()).slice(0, MAX_HTML_BYTES);
    const parsed = parseRawHtmlString(rawText, currentUrl);

    return {
      status: finalRes.status,
      finalUrl: currentUrl,
      redirectChain,
      ...parsed,
    };
  } catch (err: unknown) {
    return emptySnapshot(
      currentUrl,
      null,
      redirectChain,
      err instanceof Error ? err.message : "Raw HTML fetch failed"
    );
  } finally {
    clearTimeout(timer);
  }
}
