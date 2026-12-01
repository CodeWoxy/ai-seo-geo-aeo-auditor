# Architecture & Execution Flow

## System Overview

The application runs as a single Next.js 15 Node.js server (`runtime = "nodejs"` on all API routes) backed by an embedded SQLite database (`better-sqlite3` in WAL mode) and a single shared Playwright Chromium browser managed by an in-process serialized queue.

```
┌─────────────────────────── Browser (React 19, Next 15) ───────────────────────────┐
│ src/app/page.tsx                                                                  │
│  ├─ AuditRunnerBar       ├─ LiveProgressPanel (EventSource + Last-Event-ID)       │
│  ├─ SettingsModal        ├─ ScoreOverview (ring + 4 category cards + delta)       │
│  ├─ AuditHistoryDrawer   ├─ IssuesExplorer │ PagesInspectorTable │ GeneratedAssets│
└───────────────┬───────────────────────────────────────────────────┬───────────────┘
                │ REST (src/lib/api.ts)                             │ SSE (/stream)
┌───────────────▼───────────── Next.js Node Server ─────────────────▼───────────────┐
│ src/app/api/** ──► src/queue/auditWorker.ts (1 job at a time)                     │
│                       │                                                           │
│                       ├─ Phase A: checkDomainManifests                            │
│                       ├─ Phase B: runCrawl (BFS, ≤3 concurrent, 90s budget)       │
│                       ├─ Phase C: computeDeterministicFindings + buildTelemetry   │
│                       └─ Phase D: runAgents (Agents 1–3 parallel → Agent 4)       │
│                                                                                   │
│ src/db/index.ts (SQLite + Drizzle)   src/queue/eventBus.ts   src/security/*       │
└───────────────────────────────────────────────────────────────────────────────────┘
```

---

## End-to-End Audit Lifecycle

1. **Configuration (optional):** The user configures an OpenAI-compatible provider in `SettingsModal` (`localStorage` key `seoAuditor.provider`) or saves a server-side preset via `POST /api/providers` (encrypted in `provider_configs`). Audits can also run without a provider in deterministic-only mode.
2. **Launch:** `POST /api/audits` validates the request with Zod, verifies `targetUrl` (and inline `providerConfig.baseUrl`) with `guardUrl()`, inserts an `audits` row (`status = "queued"`), calls `enqueueAudit()`, and returns `202 { auditId, streamUrl }`.
3. **Live Stream & Reload Resume:** The browser opens `EventSource("/api/audits/:id/stream?lastEventId=...")` and stores `auditId` in `localStorage` (`seoAuditor.activeAudit`). On reload during an active audit, `GET /api/audits/:id` returns `recentEvents` and `latestEventId` so the UI immediately jumps to the stored `progressPct`, stage, and live agent statuses instead of replaying from `0%`.
4. **Worker Execution (`src/queue/auditWorker.ts`):**
   - **Phase A — Domain Probes (`0–5%`):** Calls `checkDomainManifests(origin)` for root headers, HTTP→HTTPS redirect behavior (`httpRedirect`), `robots.txt` (parsed via shared RFC 9309 `src/security/robotsParser.ts`), `sitemap.xml`, `llms.txt`, and `llms-full.txt`. If `respectRobotsTxt` is enabled and the start URL path is disallowed for the audit UA, the crawl aborts fast with `CrawlBlockedError`; path-specific disallows (e.g. `Disallow: /admin/`) skip only disallowed paths.
   - **Phase B — Bounded BFS Crawl (`5–60%`):** Seeds the queue with `targetUrl` plus the shallowest allowed same-host URLs from `sitemap.xml`. Crawls up to `maxPages` (1–25) and `maxDepth` (1–5) with concurrency `3`, `20 s` per-page navigation timeout, concurrent plain HTTP GET raw-HTML inspection (`inspectRawHtml.ts`), and a `90 s` overall crawl budget. Results are cached in `pageCache` by `finalUrl`.
   - **Phase C — Deterministic Rules & Telemetry (`60–65%`):** Runs `computeDeterministicFindings(crawl)` (comparing Raw HTML vs Rendered DOM across 10 crawler-facing fields and driving checks from the worse of raw/rendered) and `buildTelemetryContext(...)`, enforcing the `< 60,000`-char prompt budget with 5-step progressive compaction before handing context to LLM agents.
   - **Phase D — Multi-Agent Analysis (`65–100%`):**
     - Runs `computeDeterministicBaseline(crawl, findings)` as the authoritative score base.
     - If an LLM config (or `DEFAULT_LLM_*`) is present, Agents 1–3 (`technical`, `onpage_eeat`, `schema_geo`) run in parallel via `Promise.allSettled` under hard per-agent deadlines (default `180 s`, bounded tool loop max 3 rounds / 6 calls). Agent 4 (`remediation_synthesizer`, default `120 s` deadline) consolidates findings, failing fast on timeout into `"deterministic synthesis — LLM synthesis timed out"`.
     - Novel LLM findings adjust baseline category scores by at most `±5` points per category (unavailable/timed-out agents make `0` score change), ensuring reproducible `±5`-point stability. Every report records `executionMeta` (`modelUsed`, `agentStatuses`, `totalTokens`, `durationMs`, `synthesisMode`).
     - Generated `llms.txt` and `recommendedJsonLd` assets are sanitized against crawled URLs (`sanitizeGeneratedAssets`).
5. **Completion & History Delta:** Final scores, telemetry, report JSON, token counts, and duration are saved via `finalizeAudit()`. `GET /api/audits/:id` also returns `previous` (the most recent earlier completed audit for the same `domain`) to render score deltas.

---

## Database Schema (`src/db/schema.ts` & `src/db/index.ts`)

SQLite is opened with `journal_mode = WAL` and `foreign_keys = ON` at `DATABASE_PATH` (default `./data/seo-auditor.db`). Tables are bootstrapped idempotently on first import via `ensureSchema()`.

| Table | Purpose | Key Columns |
| --- | --- | --- |
| `provider_configs` | Saved LLM presets | `id`, `name`, `base_url`, `api_key_encrypted`, `model_id`, `reasoning_effort`, `default_max_pages`, `is_default` |
| `audits` | Audit jobs & persisted outputs | `id`, `target_url`, `domain`, `status`, `progress_pct`, `current_stage`, `pages_requested`, `pages_crawled`, `overall_score`, `category_scores_json`, `crawl_telemetry_json`, `report_json`, `model_used`, `total_tokens`, `duration_ms`, `error_message`, `created_at`, `completed_at` |
| `audit_events` | Monotonic SSE event log | `id` (auto-increment cursor), `audit_id` (FK cascade delete), `event_type`, `payload_json`, `created_at` |

---

## Worker Queue & SSE Event Bus

- **Serialized Queue (`src/queue/auditWorker.ts`):** Runs exactly one audit job at a time to keep Chromium RSS bounded on small VPS hosts. A single Playwright Chromium instance is launched lazily and reused across audits.
- **Cancellation (`requestCancel`):** Cancelling a `queued` job removes it immediately and marks it `cancelled`. Cancelling an active job adds its `auditId` to `cancelRequested`, which the crawler and LLM tool loop check between steps (`AuditAbortedError`).
- **Event Persistence & Fan-out (`src/queue/eventBus.ts`):** Every event is written to `audit_events` first via `insertEvent()` and then broadcast to in-process subscribers via `publish()`. On SSE reconnect (`Last-Event-ID` header or `?lastEventId=`), `historySince()` replays missed events from SQLite and deduplicates by `id` during handover.

---

## Scoring Model

Category weights are fixed across both Agent 4 (`skills/04-remediation-synthesizer.md`) and `buildFallbackReport()` (`src/llm/orchestrator.ts`):

| Category | Weight |
| --- | --- |
| Technical | `0.30` (30%) |
| On-Page | `0.25` (25%) |
| Content & E-E-A-T | `0.20` (20%) |
| Schema & GEO | `0.25` (25%) |

`overallScore = Math.round(technical * 0.30 + onPage * 0.25 + contentAndEEAT * 0.20 + schemaAndGEO * 0.25)`

Score bands used in the UI and exporters:
- **75–100**: Good (green)
- **50–74**: Fair (amber)
- **0–49**: Poor (red)

---

## Directory Layout

```text
src/
├── app/
│   ├── [id]/page.tsx        # Dynamic audit workspace route
│   ├── api/                 # Node.js route handlers (health, providers, settings/test, audits/*)
│   ├── llms.txt/route.ts    # Plain-text llmstxt.org v2.1 manifest (text/plain)
│   ├── globals.css          # Tailwind base + print media utility
│   ├── layout.tsx           # Root HTML shell, OG/Twitter/JSON-LD metadata
│   ├── page.tsx             # Home workspace (passes server defaultEnvProvider)
│   ├── robots.ts            # Dynamic /robots.txt generator
│   └── sitemap.ts           # Dynamic /sitemap.xml generator
├── middleware.ts            # 308 permanent HTTPS redirect for x-forwarded-proto: http
├── components/              # Runner bar, progress panel, score overview, issues/pages/assets/history UI
├── crawler/                 # BFS crawlEngine, deterministicRules, telemetry builder
├── db/                      # Drizzle schema & SQLite helpers
├── exporters/               # Markdown, JSON, and print-ready HTML exporters
├── lib/                     # Client apiFetch + localStorage helpers, server apiResponse helpers
├── llm/                     # OpenAI-compatible client, timeout/repair loop, multi-agent orchestrator
├── queue/                   # Serialized auditWorker + in-process SSE eventBus
├── security/                # SSRF urlGuard, RFC 9309 robotsParser, AES-256-GCM crypto
├── skills/                  # Skill markdown loader + Zod output contracts
└── tools/                   # Deterministic tools (incl. inspectRawHtml) + OpenAI tool registry
skills/
├── 01-technical-crawlability.md
├── 02-onpage-content-eeat.md
├── 03-schema-geo-aeo.md
├── 04-remediation-synthesizer.md
└── references/              # Normative reference docs (ignored by skillLoader)
scripts/                     # Verification scripts (verify-security, verify-db, verify-qa, verify-regressions)
```
