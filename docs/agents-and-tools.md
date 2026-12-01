# Agents, Skills & Deterministic Tools

## 1. Deterministic Tools (`src/tools/`)

Every tool validates its arguments with Zod, checks every outbound URL with `guardUrl()` (returning `{ error }` per invalid URL instead of throwing), and caps output sizes so tool responses fit cleanly in LLM context.

`src/tools/registry.ts` exposes OpenAI-compatible function schemas (`openAiToolDefs(allowed)`) and dispatches validated calls (`dispatchTool`) with a **30 s per-call timeout**.

| Tool Name | Module | Exposed to Agents 1–3? | Purpose |
| --- | --- | --- | --- |
| `check_domain_manifests` | `src/tools/checkDomainManifests.ts` | No (Pipeline Phase A) | Probes root headers (`server`, `x-robots-tag`, HSTS, CSP, `cache-control`, TTFB), HTTP→HTTPS redirect behavior (`httpRedirect`), `robots.txt` via shared RFC 9309 `parseRobotsTxt` (bot rules + path restrictions for `Googlebot`, `OAI-SearchBot`, `GPTBot`, `ClaudeBot`, `Claude-SearchBot`, `PerplexityBot`, `Google-Extended`, `*`), `sitemap.xml` (supports `<sitemapindex>`, up to 10 child sitemaps, 1,000 URL count cap, 10 samples), `llms.txt`, and `llms-full.txt`. |
| `inspect_rendered_page` | `src/tools/inspectRenderedPage.ts` | No (Pipeline Phase B) | Renders a URL in Playwright (`desktop`, `mobile_bot`, or `ai_bot` UA) while concurrently running plain HTTP GET `inspectRawHtml` (`src/tools/inspectRawHtml.ts`). Aborts `image`/`media`/`font` in Playwright, tracks main-frame redirects, and stores both rendered DOM telemetry and raw HTML snapshot (`title`, `description`, `canonical`, `robotsMeta`, `ogTags`, `twitterTags`, `h1`, JSON-LD, `lang`, `viewport`, `wordCount`). |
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
- **Raw HTML vs Rendered DOM Mismatches & Worse-of-Both Checks:** Compares `rawHtml` vs rendered DOM per page across `title`, `description`, `canonical`, `robotsMeta`, `ogTags`/`og:image`, `twitterTags`, `h1`, `jsonLd`, `lang`, and `viewport`, driving crawler-facing findings from the worse of raw/rendered.
- **Accessibility & Markup:** Missing `alt` attributes, missing `<html lang>`, missing `<meta name="viewport">`, generic anchors (`"click here"`, `"read more"`, etc.), and shared RFC 9309 `robots.txt` blocks (`evaluateRobotsPath`) for AI/search bots.

`computeDeterministicBaseline(crawl, findings)` converts deterministic findings into canonical `IssueDraft[]` and base category scores. `buildTelemetryContext(crawl, findings, crawlOptions, origin)` (`src/crawler/telemetry.ts`) packages `crawledUrls`, manifests, `rawHtml`, capped per-page telemetry, and findings into JSON under **58,000 characters** (5-step progressive compaction).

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
  - `makeClient()` creates an `OpenAI` SDK client (`timeout` capped up to `150_000 ms`, `maxRetries: 0` so agent deadlines are strictly enforced).
  - `callChatCompletion()` attaches `reasoning_effort` when configured (plus an optional `AbortSignal`) and retries once without it if the provider returns a `400` mentioning `unrecognized`/`unknown`/`unsupported`/`reasoning_effort`.
  - `testConnection()` sends a `"ping"` prompt expecting `{"status":"ok"}` and classifies `401`/`403` (`auth`), `404` (`notFound`), `429` (`rateLimit`), network failures (`network`), or invalid JSON (`badJson`).

- **`src/llm/structuredJson.ts`:**
  - `generateJson()` requests `response_format: { type: "json_object" }` at `temperature: 0.2`, enforces a hard `deadlineMs` (`AbortController`, throwing `AgentTimeoutError` on expiration), retries a stalled/timed-out LLM call at most once with a `1.5 s` backoff when sufficient budget remains, runs a bounded tool loop (`maxRounds: 3`, `maxCalls: 6`), strips Markdown fences and extracts the outermost balanced `{ ... }` block (`extractJsonString`), validates with Zod, and executes up to **1 targeted repair attempt** on validation failure before throwing `JsonValidationError`.

- **`src/llm/orchestrator.ts`:**
  - Runs Agents 1–3 (`technical`, `onpage_eeat`, `schema_geo`) in parallel via `Promise.allSettled` (`180 s` default deadline) and passes surviving outputs + `deterministicBaselineScores` to Agent 4 (`remediation_synthesizer`, `120 s` default deadline, no tools).
  - Anchors final category scores to `computeDeterministicBaseline` (capping novel LLM adjustments to `±5` points per category; unavailable/timed-out agents make `0` change), reconciles page counts, sanitizes `generatedAssets` (`sanitizeGeneratedAssets` strips uncrawled unverified URLs and marks uncrawled-but-linked URLs), records `executionMeta`, and fails fast on synthesizer timeout into `"deterministic synthesis — LLM synthesis timed out"`.
