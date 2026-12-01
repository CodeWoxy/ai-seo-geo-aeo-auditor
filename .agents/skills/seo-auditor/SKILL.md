---
name: seo-auditor
description: Run and act on full Technical SEO, On-Page & E-E-A-T, Schema.org, and GEO/AEO audits against any public website using the AI SEO & GEO/AEO Auditor MCP server or HTTP API. Use when asked to audit a site's SEO, check AI search readiness (llms.txt, GPTBot/ClaudeBot robots rules, JSON-LD), inspect Core Web Vitals, or generate copy-ready remediation patches.
---

# AI SEO & GEO/AEO Auditor Skill

Use this skill whenever the user wants to audit a public website for search engines and generative answer engines (ChatGPT Search, Claude, Perplexity, Google AI Overviews), or remediate SEO/GEO findings in a codebase.

## Prerequisites

1. Ensure the **AI SEO & GEO/AEO Auditor** web app is reachable (hosted default `https://seo.codewoxy.com`, or self-hosted/local `http://127.0.0.1:3000`, configurable via `SEO_AUDITOR_URL`).
2. Either configure the `seo-auditor` MCP server (`npx -y @codewoxy/seo-auditor-mcp`, or `node mcp/server.mjs` locally) in your agent client, or call its HTTP API directly.

---

## Workflow

### Step 1 — Check Health & Default Model

Call the MCP tool `auditor_health` (or `GET /api/health` + `GET /api/providers`):
- Verify `ok: true` and `db: "ok"`.
- Check `defaultEnvProvider.configured` or `savedPresetsCount`:
  - If `true`, audits run with full multi-agent AI synthesis automatically.
  - If `false`, audits still complete in deterministic rules-only mode.

### Step 2 — Run the Audit

Call `run_seo_audit` with:
- `targetUrl`: Public `https://` or `http://` URL (private/localhost IPs are blocked by the SSRF guard).
- `maxPages`: `5`–`25` (default `10`; use `5` for quick checks, `15`–`25` for full site coverage).
- `maxDepth`: `1`–`5` (default `3`).
- `userAgentType`: `"desktop"` (default), `"mobile_bot"`, or `"ai_bot"`.
- `waitForCompletion`: `true` (waits until `completed` / `failed` / `cancelled`).

If `run_seo_audit` returns `status: "running"` after 180 s, poll `get_audit_report({ auditId })` until `status === "completed"`.

### Step 3 — Interpret Results & Prioritize Fixes

The report anchors scores to a reproducible deterministic baseline across four weighted categories (`0–100`) and includes `report.executionMeta` (`modelUsed`, `synthesisMode`, `agentStatuses`, `totalTokens`, `durationMs`):
- **Technical (`30%`)**: RFC 9309 `robots.txt` access, HTTP→HTTPS permanent redirects, status codes, redirect chains, canonicals, headers, Core Web Vitals estimates
- **On-Page (`25%`)**: **Raw HTML vs Rendered DOM** parity (title, meta description, canonical, robots, `og:image`, Twitter tags, H1, `lang`, viewport), duplicate titles/descriptions, heading skips, image `alt` coverage
- **Content & E-E-A-T (`20%`)**: word counts (raw & rendered), orphan pages, anchor quality, trust signals
- **Schema & GEO (`25%`)**: JSON-LD validity/raw-HTML presence/DOM contradictions, AI bot access (`GPTBot`, `ClaudeBot`, `PerplexityBot`, `OAI-SearchBot`, `Claude-SearchBot`, `Google-Extended`), `llms.txt` readiness

If you need per-page **Raw HTML vs Rendered DOM** values, call `get_audit_report({ auditId, includePages: true })` and compare `pages[].rawHtml` with the rendered page fields.

Prioritize findings in this order:
1. `critical` and `high` severity issues in `report.issues`
2. `report.quickWins`
3. `report.generatedAssets`:
   - `llmsTxtDraft` → save to `/llms.txt` (follows llmstxt.org v2.1)
   - `robotsTxtSnippet` → merge into `/robots.txt`
   - `recommendedJsonLd` → embed in page `<head>` or Next.js `layout.tsx` / `page.tsx`

### Step 4 — Export or Apply Patches

- If the user wants a shareable report, call `export_audit_report({ auditId, format: "markdown" | "json" | "html" })`.
- If working inside the audited website's repository, apply each `issue.codeFix.snippet` to the corresponding source file (checking `affectedUrls` and `codeFix.filenameHint`), then re-run `run_seo_audit` to verify the score delta against `previous.overallScore`.

---

## Direct HTTP Fallback (without MCP)

If MCP tools are unavailable in your environment:

```bash
# 1. Start audit
curl -s -X POST https://seo.codewoxy.com/api/audits \
  -H "Content-Type: application/json" \
  -d '{"targetUrl":"https://example.com","crawlOptions":{"maxPages":10}}'

# 2. Fetch report
curl -s https://seo.codewoxy.com/api/audits/<auditId>

# 3. Export Markdown / JSON / HTML
curl -s "https://seo.codewoxy.com/api/audits/<auditId>/export?format=markdown"
```
