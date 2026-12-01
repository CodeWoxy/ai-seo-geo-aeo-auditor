# Agents, Skills & Deterministic Tools

## 1. Deterministic Tools (`src/tools/`)

Every tool validates its arguments with Zod, checks every outbound URL with `guardUrl()` (returning `{ error }` per invalid URL instead of throwing), and caps output sizes so tool responses fit cleanly in LLM context.

`src/tools/registry.ts` exposes OpenAI-compatible function schemas (`openAiToolDefs(allowed)`) and dispatches validated calls (`dispatchTool`) with a **30 s per-call timeout**.

| Tool Name | Module | Exposed to Agents 1–3? | Purpose |
| --- | --- | --- | --- |
| `check_domain_manifests` | `src/tools/checkDomainManifests.ts` | No (Pipeline Phase A) | Probes root headers (`server`, `x-robots-tag`, HSTS, CSP, `cache-control`, TTFB), `robots.txt` (bot rules for `Googlebot`, `OAI-SearchBot`, `GPTBot`, `ClaudeBot`, `Claude-SearchBot`, `PerplexityBot`, `Google-Extended`, `*`), `sitemap.xml` (supports `<sitemapindex>`, up to 10 child sitemaps, 1,000 URL count cap, 10 samples), `llms.txt`, and `llms-full.txt`. |
| `inspect_rendered_page` | `src/tools/inspectRenderedPage.ts` | No (Pipeline Phase B) | Renders a URL in Playwright (`desktop`, `mobile_bot`, or `ai_bot` UA), aborts `image`/`media`/`font`, waits for `networkidle` (20 s timeout, `domcontentloaded` fallback), tracks redirects, and extracts meta/OG/Twitter/hreflang tags, headings + hierarchy skips, word count, `textToHtmlRatio`, 1,500-char excerpt, image stats, link lists + generic anchors, and raw JSON-LD blocks. |
| `validate_structured_data` | `src/tools/validateStructuredData.ts` | Yes | Validates JSON-LD syntax, `schema.org` `@context`, `@type` detection, missing recommended fields (`Organization`, `WebSite`, `BreadcrumbList`, `Article`, `BlogPosting`, `Product`, `Offer`, `FAQPage`, `LocalBusiness`), SSRF safety of embedded URLs, and DOM contradictions (`headline` vs `<title>`/`<h1>`, `Organization.name` vs title). Reuses `crawl.pageCache` when available. |
| `check_url_batch_status` | `src/tools/checkUrlBatchStatus.ts` | Yes | Checks HTTP status for 1–50 URLs (concurrency 10, 10 s timeout/URL, `HEAD` with `GET` fallback on `405`/error, manual tracking of up to 5 redirect hops). |
| `measure_core_vitals` | `src/tools/measureCoreVitals.ts` | Yes | Launches a fresh Playwright context (`mobile` or `desktop`) **without** blocking images, injects `PerformanceObserver` for buffered `largest-contentful-paint` and `layout-shift`, collects navigation TTFB / DCL / Load + resource KB/script counts, and flags `isLikelyBlankSpaShell` (`bodyWordCount < 50 && scriptElementCount > 5`). Values are labeled as estimated probes. |

---

## 2. Deterministic Rule Engine & Telemetry (`src/crawler/`)

`computeDeterministicFindings(crawl)` (`src/crawler/deterministicRules.ts`) computes exact site-wide facts with zero LLM tokens:

- **Duplicate Titles & Descriptions:** Casefolded/trimmed exact match (up to 20 groups).
- **Canonical Mismatches:** Malformed canonicals, cross-host canonicals, and batch HTTP verification (up to 50 uncached URLs via `checkUrlBatchStatus`) for non-200 targets.
- **Broken Internal Links:** Internal links returning `>= 400` or network errors, deduplicated by `(onUrl, href)`.
- **Redirect Chains & Sitemap Non-200s:** Redirecting crawled URLs and non-200 sitemap sample URLs.
- **Orphan Pages & Thin Content:** Non-root crawled pages with `inboundInternalLinks === 0` (`clickDepth > 0`); 200-status pages with `< 250` words excluding utility paths (`/login`, `/wp-admin`, `/cart`, `/privacy`, `/terms`, `/tag`, etc.).
- **Accessibility & Markup:** Missing `alt` attributes, missing `<html lang>`, missing `<meta name="viewport">`, generic anchors (`"click here"`, `"read more"`, etc.), and `robots.txt` blocks for AI/search bots.

`buildTelemetryContext(crawl, findings, crawlOptions, origin)` (`src/crawler/telemetry.ts`) packages manifests, capped per-page telemetry (max 30 links per list with `"…and N more"`), and findings into JSON under **60,000 characters**. If over budget, it drops raw `jsonLdBlocks` first and then progressively shrinks `mainTextExcerpt` (`600 → 250 → 0`).

---

## 3. Skills System (`src/skills/` & `skills/`)

Rulebooks live in `skills/` as Markdown files with YAML frontmatter (`name`, `agent`, `version`, `description`, `tools`):

| Skill File | Agent ID | Output Contract |
| --- | --- | --- |
| `skills/01-technical-crawlability.md` | `technical` | `AgentVerdict` (`zAgentVerdict`) |
| `skills/02-onpage-content-eeat.md` | `onpage_eeat` | `AgentVerdict` (`zAgentVerdict`) |
| `skills/03-schema-geo-aeo.md` | `schema_geo` | `SchemaGeoVerdict` (`zSchemaGeoVerdict`) |
| `skills/04-remediation-synthesizer.md` | `remediation_synthesizer` | `FinalReport` (`zFinalReport`) |

- `src/skills/skillLoader.ts` loads only top-level `^\d{2}-.*\.md$` files (ignoring `skills/references/`) and caches them with `mtimeMs`-based invalidation.
- `buildAgentSystemPrompt()` appends runtime reminders (tool budget, JSON-only output rule, ISO date).
- `buildAgentUserPrompt()` enforces the `< 60,000`-char `telemetryJson` cap.
- `src/skills/contracts.ts` defines TypeScript types and Zod schemas that coerce `score` to `0..100` and default omitted `codeFix` fields to `null`.

---

## 4. LLM Client & Orchestrator (`src/llm/`)

- **`src/llm/client.ts`:**
  - `normalizeBaseUrl()` trims whitespace, enforces `http://`/`https://`, and strips trailing slashes.
  - `makeClient()` creates an `OpenAI` SDK client (`timeout: 120_000`, `maxRetries: 1`).
  - `callChatCompletion()` attaches `reasoning_effort` when configured and retries once without it if the provider returns a `400` mentioning `unrecognized`/`unknown`/`unsupported`/`reasoning_effort`.
  - `testConnection()` sends a `"ping"` prompt expecting `{"status":"ok"}` and classifies `401`/`403` (`auth`), `404` (`notFound`), `429` (`rateLimit`), network failures (`network`), or invalid JSON (`badJson`).

- **`src/llm/structuredJson.ts`:**
  - `generateJson()` requests `response_format: { type: "json_object" }` at `temperature: 0.2`, runs a bounded tool loop (`maxRounds: 3`, `maxCalls: 6`), strips Markdown fences and extracts the outermost balanced `{ ... }` block (`extractJsonString`), validates with Zod, and executes up to **1 targeted repair attempt** on validation failure before throwing `JsonValidationError`.

- **`src/llm/orchestrator.ts`:**
  - Runs Agents 1–3 (`technical`, `onpage_eeat`, `schema_geo`) in parallel via `Promise.allSettled`. If one specialist fails, it records a warning and continues.
  - Passes surviving outputs and warnings to Agent 4 (`remediation_synthesizer`, no tools).
  - If Agent 4 fails validation (or if no LLM was configured), `buildFallbackReport()` deterministically scores categories, applies the `0.30 / 0.25 / 0.20 / 0.25` weights, preserves `generatedAssets` from Agent 3 if present, and returns a valid `FinalReport`.
