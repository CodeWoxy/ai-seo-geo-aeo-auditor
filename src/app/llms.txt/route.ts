import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function resolveBaseUrl(req: Request): string {
  const envUrl =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    process.env.SITE_URL?.trim();
  if (envUrl && !envUrl.includes("127.0.0.1")) {
    return envUrl.replace(/\/+$/, "");
  }
  const host = req.headers.get("host")?.trim();
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  if (host) {
    return `${proto}://${host}`;
  }
  return (envUrl || "https://seo.codewoxy.com").replace(/\/+$/, "");
}

export async function GET(req: Request) {
  const baseUrl = resolveBaseUrl(req);

  const body = `# AI SEO & GEO/AEO Auditor (CodeWoxy)
> Self-hostable technical SEO, On-Page, E-E-A-T, Schema.org, and Generative / Answer Engine Optimization (GEO/AEO) auditor powered by headless Chromium telemetry, raw-HTML vs rendered-DOM comparison, deterministic rules, and OpenAI-compatible specialist agents.

Base URL: ${baseUrl}

## Core Pages & Endpoints
- [Audit Workspace](${baseUrl}/): Interactive web UI to run multi-page SEO, GEO, and AEO audits, inspect Raw HTML vs Rendered DOM parity, explore prioritized issues with copy-ready code fixes, and export Markdown/JSON/HTML reports.
- [XML Sitemap](${baseUrl}/sitemap.xml): Canonical URL index for search engines.
- [Robots Policy](${baseUrl}/robots.txt): Crawler and AI-bot access directives.
- [Health Check](${baseUrl}/api/health): JSON readiness and database health endpoint.

## Capabilities
- Bounded headless Chromium crawl (up to 25 pages, depth 1-5) paired with plain HTTP GET raw-HTML inspection.
- RFC 9309 robots.txt verification for Googlebot, OAI-SearchBot, GPTBot, ClaudeBot, Claude-SearchBot, PerplexityBot, and Google-Extended.
- Deterministic scoring engine with side-by-side Raw HTML vs Rendered DOM checks across title, meta description, canonical, robots meta, Open Graph, Twitter cards, H1, JSON-LD, lang, and viewport.
- Per-audit exportable \`llms.txt\`, \`robots.txt\` directives, and Schema.org JSON-LD recommendations.

## Maintainer
- [CodeWoxy](https://codewoxy.com): Created by Mirza Amin at CodeWoxy.
`;

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "X-Robots-Tag": "index, follow",
    },
  });
}
