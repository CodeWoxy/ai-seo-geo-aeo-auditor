# AI SEO & GEO/AEO Auditor

A self-hostable Next.js application (**live instance:** [seo.codewoxy.com](https://seo.codewoxy.com/)) that audits public websites for **Technical SEO**, **On-Page & E-E-A-T**, **Schema.org structured data**, and **GEO/AEO (Generative & Answer Engine Optimization)**.

It combines headless Playwright rendering, plain HTTP GET raw-HTML inspection, zero-token deterministic checks, and a multi-agent OpenAI-compatible LLM pipeline with hard per-agent deadlines, reproducible base scoring, live Server-Sent Events (SSE) progress streaming, and portable report exports.

---

## Features

- **Bring Your Own OpenAI-Compatible Model:** Configure any `/chat/completions` endpoint (OpenAI, Z.ai / GLM, OpenRouter, LiteLLM, Ollama, etc.), test connections live from the UI, and store API keys encrypted at rest with **AES-256-GCM**. Also supports **deterministic-only** audits without an LLM key.
- **Headless Crawl + Raw HTML Parity:** Bounded BFS crawl using Playwright Chromium (up to 25 pages, 3 concurrent pages, 90 s crawl budget) paired with concurrent plain HTTP GET inspection—auditing **Raw HTML vs Rendered DOM** side-by-side across `title`, `meta description`, `canonical`, `robots`, `og:image`/OG tags, Twitter cards, `h1`, JSON-LD, `lang`, and `viewport`, plus RFC 9309 `robots.txt` path gating and HTTP→HTTPS redirect checks.
- **Reproducible Deterministic-Base Scoring:** Zero-token rule checks compute the authoritative category baseline (`duplicateTitles`, `canonicalMismatches`, `brokenInternalLinks`, `redirectChains`, `orphanPages`, `thinPages`, `rawVsRenderedMismatches`, AI/search `robots.txt` rules). LLM agents (`technical`, `onpage_eeat`, `schema_geo` in parallel, then `remediation_synthesizer`) run with configurable hard deadlines (`180 s` per agent, `120 s` synthesizer), bounded score adjustments (`±5`), fast deterministic fallback, and a full execution metadata header (`modelUsed`, agent statuses, tokens, duration, synthesis mode).
- **Live SSE Streaming & Reload Resume:** Real-time crawl and agent progress over `EventSource` with SQLite-backed `Last-Event-ID` / `recentEvents` snapshot hydration on reload, 15 s heartbeats, and mid-audit cancellation.
- **Actionable Report Workspace & Exports:** Score ring with historical domain deltas, filterable issues with copyable code fixes, side-by-side Raw HTML vs Rendered DOM page inspector, generated `llms.txt` (verified against crawled URLs) / `robots.txt` / JSON-LD assets, built-in `/llms.txt` (`text/plain`), `/sitemap.xml`, `/robots.txt`, and **Markdown / JSON / print-ready HTML (PDF)** downloads.

---

## Quick Start (Docker Compose)

The recommended way to run in production is via the included [`Dockerfile`](./Dockerfile) and [`docker-compose.yml`](./docker-compose.yml) (based on `mcr.microsoft.com/playwright:v1.49.1-noble`).

```bash
# 1. Create .env from the template and set a strong 32+ char encryption secret
cp .env.example .env
# Example secret generation: openssl rand -base64 48

# 2. Build and start the container
docker compose up -d --build

# 3. Verify health
curl -s http://127.0.0.1:3000/api/health
```

Open `http://localhost:3000` in your browser.

---

## Local Development

### Prerequisites

- Node.js 20+
- Playwright Chromium binaries (`npx playwright install chromium`)

### Run Locally

```bash
npm install
npx playwright install chromium
cp .env.example .env
npm run dev
```

Open `http://127.0.0.1:3000` in your browser.

### Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Next.js dev server (`127.0.0.1:3000`) |
| `npm run build` | Build production bundle |
| `npm run start` | Start production server |
| `npm run typecheck` | Run TypeScript typechecking (`tsc --noEmit`) |
| `npm run db:push` | Push Drizzle schema to SQLite |
| `npm run mcp` | Start the public MCP stdio server (`mcp/server.mjs`) |
| `npx -y tsx scripts/verify-security.ts` | Verify SSRF protection and AES-256-GCM crypto |
| `npx -y tsx scripts/verify-db.ts` | Verify SQLite/Drizzle persistence helpers |
| `npx -y tsx scripts/verify-qa.ts` | Run end-to-end API, tool, mock-LLM, and export QA checks (requires `npm run build` first) |
| `npx -y tsx scripts/verify-regressions.ts` | Verify RFC 9309 `robots.txt`, raw HTML vs DOM parity, `±5` score reproducibility, and asset URL sanitization |

---

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Runtime environment |
| `PORT` | `3000` | Server port |
| `DATABASE_PATH` | `./data/seo-auditor.db` | SQLite file path (`/app/data/seo-auditor.db` in Docker) |
| `ENCRYPTION_SECRET` | Dev fallback (with warning) | **Required in production.** Used for AES-256-GCM encryption of stored provider API keys |
| `NEXT_PUBLIC_SITE_URL` | `http://127.0.0.1:3000` | Public canonical/sitemap origin for the app itself |
| `DEFAULT_LLM_BASE_URL` | *(unset)* | Optional server-wide default OpenAI-compatible base URL when users have not configured a custom provider |
| `DEFAULT_LLM_API_KEY` | *(unset)* | Optional server-side API key for the default model (never sent to browsers) |
| `DEFAULT_LLM_MODEL_ID` | *(unset)* | Optional default model ID (e.g. `nvidia/llama-3.1-nemotron-70b-instruct`) |
| `DEFAULT_LLM_REASONING_EFFORT` | `medium` | Optional reasoning effort (`low` \| `medium` \| `high`) |
| `SKILLS_DIR` | `./skills` | Optional override for agent Markdown rulebooks |

---

## MCP Server & Agent Skill

This repository includes a public **Model Context Protocol (MCP)** stdio server and an agent **Skill** so AI coding assistants can run audits and apply fixes directly:

- **Agent Skill:** [`.agents/skills/seo-auditor/SKILL.md`](./.agents/skills/seo-auditor/SKILL.md)
  ```bash
  # Install into Antigravity, Claude Code, Cursor, Codex, etc.
  npx skills add CodeWoxy/ai-seo-geo-aeo-auditor
  ```
- **MCP Server:** [`mcp/server.mjs`](./mcp/server.mjs) (package manifest [`mcp/package.json`](./mcp/package.json), example config [`mcp/mcp-config.example.json`](./mcp/mcp-config.example.json))
  - Exposes `auditor_health`, `run_seo_audit`, `get_audit_report`, `list_audits`, `export_audit_report`, and `cancel_audit`.
  - Connects to [`https://seo.codewoxy.com`](https://seo.codewoxy.com/) by default (override `SEO_AUDITOR_URL` to `http://127.0.0.1:3000` for a local/self-hosted instance):
    ```json
    {
      "mcpServers": {
        "seo-auditor": {
          "command": "npx",
          "args": ["-y", "@codewoxy/seo-auditor-mcp"],
          "env": {
            "SEO_AUDITOR_URL": "https://seo.codewoxy.com"
          }
        }
      }
    }
    ```

---

## Security Highlights

- **SSRF Guard:** Every outbound target URL, provider base URL, redirect hop, sitemap child URL, and tool URL is checked against private/reserved IPv4 & IPv6 ranges, localhost/internal suffixes, non-HTTP(S) schemes, and embedded credentials.
- **Secret Handling:** Stored API keys are encrypted with AES-256-GCM and never returned in plaintext or ciphertext by API endpoints; runtime logs and error payloads strip bearer tokens and key-like strings.
- **XSS-Safe Exports:** All dynamic fields in HTML reports are HTML-escaped.

---

## Documentation

Full technical documentation is available in [`docs/`](./docs/README.md):

- [Architecture & Execution Flow](./docs/architecture.md)
- [HTTP API Reference](./docs/api-reference.md)
- [Agents, Skills & Deterministic Tools](./docs/agents-and-tools.md)
- [Security & Deployment Guide](./docs/security-and-deployment.md)

---

## License

Released under the [MIT License](./LICENSE).

Created by **Mirza Amin** at [CodeWoxy](https://codewoxy.com).
