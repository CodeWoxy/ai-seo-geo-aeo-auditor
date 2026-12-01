# AI SEO & GEO/AEO Auditor — Documentation

A self-hostable Next.js web application that audits public websites for **Technical SEO**, **On-Page & E-E-A-T**, **Schema.org**, and **GEO/AEO (Generative & Answer Engine Optimization)**.

It combines headless Playwright rendering, zero-token deterministic rule checks, and a 4-agent OpenAI-compatible LLM pipeline with live Server-Sent Events (SSE) progress streaming and multi-format exports (Markdown, JSON, and print-ready HTML/PDF).

---

## Documentation Index

| Document | Contents |
| --- | --- |
| [Architecture & Execution Flow](./architecture.md) | End-to-end audit pipeline, database schema, serialized queue, SSE streaming, scoring weights, and frontend workspace |
| [API Reference](./api-reference.md) | All REST and SSE endpoints, request/response schemas, error codes, and export headers |
| [Agents, Skills & Tools](./agents-and-tools.md) | The 5 deterministic tools, deterministic rule engine, Markdown skill rulebooks, and multi-agent orchestrator |
| [Security & Deployment](./security-and-deployment.md) | SSRF guard, AES-256-GCM key encryption, secret redaction, Docker Compose deployment, reverse-proxy SSE setup, and QA scripts |

---

## Key Capabilities

- **Browser-Configurable LLM Providers**: Connect any OpenAI-compatible `/chat/completions` endpoint (OpenAI, Z.ai / GLM, OpenRouter, LiteLLM, Ollama, etc.), test live from the UI, and store API keys encrypted at rest with AES-256-GCM. Supports **deterministic-only** runs without an LLM key.
- **Bounded Headless Crawl**: Shared Chromium instance with resource blocking (`image`, `media`, `font` aborted during page crawl), sitemap seeding, 3 concurrent pages, 20 s per-page timeout, 90 s crawl budget, and a 1–25 page cap.
- **Zero-Token Deterministic Rules**: Exact duplicate titles/descriptions, canonical target verification, broken internal links, redirect chains, sitemap non-200 URLs, orphan pages, thin content, missing `alt`/`lang`/`viewport`, generic anchor text, and AI bot `robots.txt` rules.
- **Skill-Driven Multi-Agent Analysis**: Three parallel specialist agents (`technical`, `onpage_eeat`, `schema_geo`) with a bounded tool loop (max 3 rounds / 6 calls), followed by a `remediation_synthesizer` agent and deterministic fallback scoring.
- **Live SSE Streaming & Reconnect**: Reconnectable `EventSource` stream backed by SQLite `audit_events` (`Last-Event-ID` replay) and 15 s heartbeats.
- **Actionable Exports**: Copyable code fixes, generated `llms.txt` (llmstxt.org v2.1), `robots.txt` snippets, JSON-LD blocks, historical score deltas per domain, and deterministic Markdown / JSON / HTML-PDF exports.

---

## Quick Start (Local Development)

### Prerequisites

- Node.js 20+ (tested on Node 22)
- Chromium binaries for Playwright (`npx playwright install chromium`)

### Setup & Run

```bash
# 1. Install dependencies
npm install

# 2. Install Playwright Chromium (required for local crawls)
npx playwright install chromium

# 3. Configure environment
cp .env.example .env
# Edit .env and set a strong ENCRYPTION_SECRET (32+ random characters)

# 4. Start development server (binds to 127.0.0.1:3000)
npm run dev
```

Open `http://127.0.0.1:3000` in your browser.

### Useful Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Next.js dev server on `127.0.0.1:3000` |
| `npm run build` | Build production Next.js bundle |
| `npm run start` | Start production server on port 3000 |
| `npm run typecheck` | Run `tsc --noEmit` |
| `npm run db:push` | Push Drizzle schema to SQLite (`DATABASE_PATH`) |
| `npx -y tsx scripts/verify-security.ts` | Run SSRF guard & AES-256-GCM crypto verification |
| `npx -y tsx scripts/verify-db.ts` | Run SQLite & Drizzle persistence verification |
| `npx -y tsx scripts/verify-qa.ts` | Run full end-to-end API, tool, mock-LLM, and exporter QA suite (after `npm run build`) |

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Framework | Next.js 15 (App Router, `runtime = "nodejs"`) + React 19 + TypeScript |
| Styling | Tailwind CSS 3 + `lucide-react` + `clsx` |
| Database | SQLite via `better-sqlite3` (WAL mode) + Drizzle ORM |
| Browser / Crawler | Playwright (`1.49.1`) Chromium |
| LLM Integration | `openai` SDK (per-audit `baseURL`, `apiKey`, `modelId`, optional `reasoning_effort`) |
| Validation | Zod (`3.24.1`) |
