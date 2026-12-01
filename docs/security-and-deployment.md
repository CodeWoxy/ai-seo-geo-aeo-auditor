# Security & Deployment Guide

## 1. Security Model (`src/security/`)

### SSRF Protection (`src/security/urlGuard.ts`)

Every outbound URL (audit targets, provider `baseUrl` values, redirect hops, sitemap child URLs, JSON-LD URLs, and tool arguments) passes `guardUrl(input)` before any network call:

- **Allowed schemes:** Only `http:` and `https:`. Schemes such as `ftp:` and `file:` throw `UnsafeUrlError("BAD_SCHEME")`.
- **No embedded credentials:** `user:pass@host` URLs throw `UnsafeUrlError("BAD_CREDENTIALS")`.
- **Host blocklist:** Rejects `localhost`, `*.localhost`, `*.local`, `*.internal`, `metadata`, and empty hostnames (`PRIVATE_HOST`).
- **DNS & IP inspection:** Resolves all A/AAAA records via `dns.promises.lookup(host, { all: true, verbatim: true })` and rejects if any address falls into:
  - IPv4: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10` (CGNAT), `127.0.0.0/8`, `169.254.0.0/16` (link-local / cloud metadata), `172.16.0.0/12`, `192.168.0.0/16`, `192.0.0.0/24`, `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, and `>= 224.0.0.0` (multicast/reserved/broadcast).
  - IPv6: `::`, `::1`, `::ffff:a.b.c.d` (IPv4-mapped), `::a.b.c.d`, `64:ff9b::/96` (NAT64), `fe80::/10`, `fc00::/7` (ULA), and `ff00::/8`.

### At-Rest Encryption (`src/security/crypto.ts`)

Provider API keys stored in SQLite (`provider_configs.api_key_encrypted`) are encrypted using **AES-256-GCM**:

- Key derivation: `crypto.scryptSync(getEncryptionSecret(), "seo-auditor:v1", 32)`
- Format: `iv:authTag:ciphertext` (base64url-encoded, 12-byte random IV, 16-byte auth tag).
- Tampered ciphertexts fail GCM authentication and throw.
- `GET /api/providers` never returns plaintext keys or raw ciphertext—only `hasApiKey` and a masked `apiKeyPreview`.
- **Secret rotation note:** Changing `ENCRYPTION_SECRET` invalidates previously encrypted keys in `provider_configs`; users will be prompted to re-enter keys in Settings.

### Log & Error Redaction (`src/queue/auditWorker.ts`)

`redact(text)` strips `Bearer <token>`, `Authorization:` / `api_key=` / `x-api-key=` values, and `sk-...` tokens before persisting `error_message` or emitting SSE `error` / `agent_update` events.

### HTML Export Escaping (`src/exporters/reportExporter.ts`)

All dynamic report fields (page titles, URLs, evidence strings, issue titles, and `codeFix` snippets) are escaped (`&`, `<`, `>`, `"`, `'`) via `escapeHtml()` in HTML exports so untrusted site or LLM text cannot execute scripts.

---

## 2. Environment Variables

Defined in [`.env.example`](../.env.example):

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `production` | Runtime environment (`development` \| `production`) |
| `PORT` | `3000` | HTTP server port |
| `DATABASE_PATH` | `./data/seo-auditor.db` (Docker: `/app/data/seo-auditor.db`) | SQLite database file path |
| `ENCRYPTION_SECRET` | Dev fallback `"dev-insecure-secret"` with warning | **Required in production.** Long random secret (e.g. `openssl rand -base64 48`) for AES-256-GCM key encryption |
| `NEXT_PUBLIC_SITE_URL` | `http://127.0.0.1:3000` | Canonical base URL for metadata, `robots.txt`, and `sitemap.xml` |
| `DEFAULT_LLM_BASE_URL` | *(unset)* | Optional default OpenAI-compatible base URL when no custom provider is selected |
| `DEFAULT_LLM_API_KEY` | *(unset)* | Optional server-side API key for the default LLM (kept server-only) |
| `DEFAULT_LLM_MODEL_ID` | *(unset)* | Optional default model ID paired with `DEFAULT_LLM_BASE_URL` |
| `DEFAULT_LLM_REASONING_EFFORT` | `medium` | Optional default reasoning effort (`low` \| `medium` \| `high`) |
| `SKILLS_DIR` | `./skills` | Optional override for the Markdown skills directory |

---

## 3. Docker & VPS Deployment

The repository ships [`Dockerfile`](../Dockerfile), [`.dockerignore`](../.dockerignore), and [`docker-compose.yml`](../docker-compose.yml) targeting `mcr.microsoft.com/playwright:v1.49.1-noble` (matching the pinned `playwright@1.49.1` dependency).

### Deploy with Docker Compose

```bash
# 1. Create .env with a strong encryption secret
cp .env.example .env
# Set ENCRYPTION_SECRET=$(openssl rand -base64 48) in .env

# 2. Build and start in the background
docker compose up -d --build

# 3. Verify health
curl -s http://127.0.0.1:3000/api/health
# -> {"ok":true,"db":"ok","queueActive":false}
```

Key container settings in `docker-compose.yml`:
- `shm_size: "1gb"` — prevents Chromium `/dev/shm` crashes during concurrent 3-page crawls.
- `seo_auditor_data:/app/data` — persists SQLite database and WAL files across container rebuilds/restarts.
- `ENCRYPTION_SECRET=${ENCRYPTION_SECRET:?...}` — refuses to start if unset.
- `healthcheck` — polls `http://127.0.0.1:3000/api/health` every 30 s.

### Reverse Proxy (Nginx / Caddy / Coolify) — SSE & Permanent HTTPS Redirect

- **Permanent HTTPS Redirect (`src/middleware.ts`):** When a proxy forwards plain HTTP with `x-forwarded-proto: http` for a public hostname, `src/middleware.ts` responds with `308 Permanent Redirect` to `https://...` (exempting `localhost`, `127.0.0.1`, `.local`, and `/api/health`). Note that if Coolify/Traefik terminates port `80` before forwarding to the container, ensure Traefik's `redirectscheme.permanent=true` option is enabled so edge `http://` redirects return `301`/`308` rather than `307`.

The live audit log uses Server-Sent Events (`GET /api/audits/:id/stream`). Reverse proxies **must disable response buffering** so progress events stream immediately instead of arriving in batches:

**Nginx example:**

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
}
```

- **Caddy:** Streams SSE unbuffered by default with `reverse_proxy 127.0.0.1:3000`.
- **Coolify:** Deploy as a Docker Compose resource, attach a persistent volume at `/app/data`, set `ENCRYPTION_SECRET`, and enable streaming/SSE support in domain proxy settings.

### Backups

SQLite data lives in `/app/data/seo-auditor.db` (plus `-wal` / `-shm`). Back up safely with the container stopped or via SQLite's online backup command:

```bash
sqlite3 /path/to/seo-auditor.db ".backup '/path/to/backup.db'"
```

---

## 4. Verification & QA Scripts

| Script | Command | Coverage |
| --- | --- | --- |
| Security & Crypto | `npx -y tsx scripts/verify-security.ts` | SSRF blocklist (IPv4/IPv6/schemes/credentials), public DNS resolution, AES-256-GCM round-trip, tamper failure, `maskKey` |
| Database | `npx -y tsx scripts/verify-db.ts` | Schema bootstrap, audit CRUD, event log replay, `getPreviousCompletedAudit`, provider clamping & secret hiding |
| End-to-End QA | `npm run build && npx -y tsx scripts/verify-qa.ts` | Live `next start` HTTP server, SSRF matrix across `/api/audits` & `/api/settings/test`, `400`/`404`/`409` contracts, mixed tool batches, deterministic rules, mock LLM error/retry matrix, and HTML XSS escaping |
| Regressions | `npx -y tsx scripts/verify-regressions.ts` | RFC 9309 `robots.txt` rules, raw HTML vs rendered DOM parity & worse-of-both checks, `±5` score reproducibility, and `llms.txt`/JSON-LD URL sanitization |
