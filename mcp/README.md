# @codewoxy/seo-auditor-mcp

Zero-dependency Model Context Protocol (MCP) stdio server for the [AI SEO & GEO/AEO Auditor](https://seo.codewoxy.com/) ([GitHub](https://github.com/CodeWoxy/ai-seo-geo-aeo-auditor)).

## Usage via `npx`

By default, the MCP server targets the hosted instance at `https://seo.codewoxy.com`. Set `SEO_AUDITOR_URL` to point at a self-hosted or local (`http://127.0.0.1:3000`) server instead.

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

## Available Tools

- `auditor_health` — check server readiness and default LLM availability
- `run_seo_audit` — launch a Technical SEO, On-Page, E-E-A-T, Schema.org, and GEO/AEO audit
- `get_audit_report` — fetch audit status, scores, issues, and generated `llms.txt` / JSON-LD assets
- `list_audits` — list recent audits optionally filtered by domain
- `export_audit_report` — export completed reports in `markdown`, `json`, or `html`
- `cancel_audit` — cancel a queued or running audit

## Companion Agent Skill

Install the companion skill for Antigravity, Claude Code, Cursor, or Codex:

```bash
npx skills add CodeWoxy/ai-seo-geo-aeo-auditor
```
