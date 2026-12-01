# HTTP API Reference

All routes live under `src/app/api/`, run on the Node.js runtime (`export const runtime = "nodejs"`), and disable response caching (`export const dynamic = "force-dynamic"`).

## Error Shape

Every non-2xx JSON response uses a uniform structure (`src/lib/apiResponse.ts`):

```json
{
  "error": "Human-readable message",
  "code": "bad_request | not_found | unsafe_url | provider_error | internal"
}
```

---

## Health

### `GET /api/health`

Checks SQLite readiness (`SELECT 1`) and queue activity.

**Response `200`** (or `503` if DB check fails):

```json
{
  "ok": true,
  "db": "ok",
  "queueActive": false
}
```

---

## Provider Settings

### `POST /api/settings/test`

Tests an OpenAI-compatible endpoint live before saving or running an audit. Validates `baseUrl` through `guardUrl()` first.

**Request Body:**

```json
{
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": "sk-...",
  "modelId": "gpt-4o-mini",
  "reasoningEffort": "medium"
}
```

**Responses:**
- `200` (connection succeeded): `{ "ok": true, "latencyMs": 412, "replyPreview": "{\"status\":\"ok\"}" }`
- `200` (provider-side failure): `{ "ok": false, "error": "401 — Authentication failed. Check your API key.", "kind": "auth" }`
  - `kind` values: `"auth" | "notFound" | "rateLimit" | "network" | "badJson" | "unknown"`
- `400 { "code": "unsafe_url" }` if `baseUrl` fails SSRF checks.
- `400 { "code": "bad_request" }` on malformed JSON or missing required fields.

### `GET /api/providers`

Lists saved provider presets plus non-secret status for the server's environment default model (`defaultEnvProvider`). Encrypted/plaintext API keys are never returned—only `hasApiKey` and `apiKeyPreview`.

**Response `200`:**

```json
{
  "providers": [
    {
      "id": "uuid",
      "name": "OpenAI GPT-4o Mini",
      "baseUrl": "https://api.openai.com/v1",
      "modelId": "gpt-4o-mini",
      "reasoningEffort": "medium",
      "defaultMaxPages": 10,
      "isDefault": true,
      "hasApiKey": true,
      "apiKeyPreview": "abc…xyz1",
      "createdAt": "2026-12-01T00:00:00.000Z",
      "updatedAt": "2026-12-01T00:00:00.000Z"
    }
  ],
  "defaultEnvProvider": {
    "configured": true,
    "modelId": "nvidia/llama-3.1-nemotron-70b-instruct",
    "reasoningEffort": "medium"
  }
}
```

### `POST /api/providers`

Creates or updates a provider preset. Encrypts `apiKey` with AES-256-GCM before persisting.

**Request Body:**

```json
{
  "id": "optional-uuid-for-update",
  "name": "My Provider",
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": "sk-...",
  "modelId": "gpt-4o-mini",
  "reasoningEffort": "medium",
  "defaultMaxPages": 10,
  "isDefault": true
}
```

- `apiKey` is **required** when creating (`id` omitted) and **optional** when updating (`id` provided; omitting preserves the stored encrypted key).
- `defaultMaxPages` is clamped to `1..25`.
- Setting `isDefault: true` clears `isDefault` on all other presets atomically inside a SQLite transaction.

**Response:** `201 { "provider": { ... } }` (same public shape as `GET /api/providers`).

### `DELETE /api/providers/:id`

Deletes a saved provider preset (including its encrypted API key) from SQLite.

- `204` (empty body) on success; `404 { "code": "not_found" }` if missing.

---

## Audits

### `POST /api/audits`

Validates `targetUrl` via `guardUrl()` before any database write or enqueue, creates a `queued` audit record, and schedules it on the serialized worker.

**Request Body:**

```json
{
  "targetUrl": "https://example.com",
  "providerConfig": {
    "baseUrl": "https://api.openai.com/v1",
    "apiKey": "sk-...",
    "modelId": "gpt-4o-mini",
    "reasoningEffort": "medium"
  },
  "providerId": "uuid-alternative-to-providerConfig",
  "crawlOptions": {
    "maxPages": 10,
    "maxDepth": 3,
    "userAgentType": "desktop",
    "respectRobotsTxt": true
  },
  "timeouts": {
    "agentTimeoutSec": 180,
    "synthesizerTimeoutSec": 120
  }
}
```

- Supply **at most one** of `providerConfig` or `providerId`. If neither is supplied, the server uses `DEFAULT_LLM_*` env configuration if set, or otherwise runs in **deterministic-only** mode.
- `crawlOptions.maxPages` is clamped to `1..25` (default `10`); `maxDepth` is clamped to `1..5` (default `3`); `userAgentType` is `"desktop" | "mobile_bot" | "ai_bot"` (default `"desktop"`); `respectRobotsTxt` defaults to `true`.
- `timeouts.agentTimeoutSec` is clamped to `30..300` (default `180`); `timeouts.synthesizerTimeoutSec` is clamped to `30..240` (default `120`).

**Responses:**
- `202 { "auditId": "...", "streamUrl": "/api/audits/{auditId}/stream" }`
- `400 { "code": "unsafe_url" }` if `targetUrl` or `providerConfig.baseUrl` fails `guardUrl()`.
- `404 { "code": "not_found" }` if `providerId` does not exist.

### `GET /api/audits?domain=&limit=`

Lists recent audits newest-first (without heavy `crawlTelemetry` or `report` blobs).

- `domain`: optional exact hostname filter.
- `limit`: `1..50` (default `20`).

**Response `200`:** `{ "audits": [ ... ] }`

### `GET /api/audits/:id`

Returns the full parsed audit payload plus the most recent earlier completed audit for the same domain (`previous`) so the UI can display score deltas. When the audit is in progress (`queued`, `crawling`, or `analyzing`), also returns `recentEvents` (up to last 200 persisted events) and `latestEventId` for seamless reload resume without resetting to `0%`. Completed reports include `report.executionMeta` (`modelUsed`, `synthesisMode`, `synthesisReason`, `totalTokens`, `durationMs`, and per-agent `agentStatuses`).

**Response `200`:**

```json
{
  "audit": {
    "id": "...",
    "targetUrl": "https://example.com/",
    "domain": "example.com",
    "status": "completed",
    "progressPct": 100,
    "currentStage": "Completed",
    "overallScore": 78,
    "categoryScores": { "technical": 80, "onPage": 75, "contentAndEEAT": 70, "schemaAndGEO": 85 },
    "pagesRequested": 10,
    "pagesCrawled": 10,
    "modelUsed": "gpt-4o-mini",
    "totalTokens": 12450,
    "durationMs": 18400,
    "crawlTelemetry": { ... },
    "report": {
      "executionMeta": {
        "modelUsed": "gpt-4o-mini",
        "synthesisMode": "llm",
        "synthesisReason": null,
        "totalTokens": 12450,
        "durationMs": 18400,
        "agentStatuses": { ... }
      }
    },
    "errorMessage": null,
    "createdAt": "...",
    "completedAt": "..."
  },
  "previous": {
    "id": "...",
    "overallScore": 72,
    "categoryScores": { ... },
    "createdAt": "..."
  },
  "recentEvents": [],
  "latestEventId": 0
}
```

### `DELETE /api/audits/:id`

Cancels the audit first if `queued`, `crawling`, or `analyzing`, then deletes the audit row (cascading to `audit_events`).

- `204` (empty body) on success; `404` if not found.

### `POST /api/audits/:id/cancel`

Signals cancellation for a queued or running audit. Already finished audits (`completed`, `failed`, `cancelled`) are a no-op returning their current status.

- `202 { "ok": true, "status": "cancelled" }` (or current status); `404` if not found.

---

## SSE Live Stream

### `GET /api/audits/:id/stream`

Server-Sent Events endpoint (`Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`).

- Returns `404` JSON before opening the stream if `id` does not exist.
- Honors `Last-Event-ID` header or `?lastEventId=` query parameter by replaying missed events from `audit_events`, deduplicating by event `id` during handover to live subscription.
- Emits `: ping\n\n` heartbeats every `15 s`.
- Closes the stream automatically after delivering a terminal `complete` or `error` event (or immediately on reconnect if the audit has already finished).

**Event Types:**

| `event:` | Payload Example |
| --- | --- |
| `stage` | `{ "status": "crawling", "progressPct": 10, "currentStage": "Launching browser & probing manifests" }` |
| `page_crawled` | `{ "url": "https://example.com/pricing", "status": 200, "loadTimeMs": 640, "progressPct": 24 }` |
| `agent_update` | `{ "agent": "technical", "message": "Agent technical: calling measure_core_vitals" }` |
| `complete` | `{ "auditId": "...", "overallScore": 78, "categoryScores": { ... }, "pagesCrawled": 10, "durationMs": 18400 }` |
| `error` | `{ "reason": "cancelled" \| "failed", "message": "..." }` |

---

## Report Export & Machine Manifests

### `GET /api/audits/:id/export?format=markdown|json|html`

Downloads the completed audit report (`Content-Disposition: attachment; filename="audit-{domain}-{yyyymmdd-hhmm}.{md|json|html}"`).

- `409 { "error": "Audit not completed", "code": "bad_request" }` if `status !== "completed"`.
- `400` if `format` is not one of `markdown`, `json`, or `html`.
- `404` if audit does not exist.

### `GET /llms.txt`, `GET /sitemap.xml`, `GET /robots.txt`

- `GET /llms.txt`: Serves a plain-text (`Content-Type: text/plain; charset=utf-8`) llmstxt.org v2.1 manifest describing the hosted/self-hosted auditor instance (e.g., `https://seo.codewoxy.com/llms.txt`).
- `GET /sitemap.xml` & `GET /robots.txt`: Generated from `src/app/sitemap.ts` and `src/app/robots.ts` using `NEXT_PUBLIC_SITE_URL`.
