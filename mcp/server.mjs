#!/usr/bin/env node
/**
 * mcp/server.mjs
 * Public Model Context Protocol (MCP) stdio server for the AI SEO & GEO/AEO Auditor.
 * Zero external dependencies — communicates with the running Next.js server over HTTP.
 *
 * Environment:
 *   SEO_AUDITOR_URL  Base URL of the running auditor (default: https://seo.codewoxy.com)
 */

import readline from "node:readline";

const BASE_URL = (
  process.env.SEO_AUDITOR_URL || "https://seo.codewoxy.com"
).replace(/\/+$/, "");

const SERVER_INFO = {
  name: "ai-seo-auditor-mcp",
  version: "1.0.1",
};

const PROTOCOL_VERSION = "2024-11-05";

// ─── Tool Definitions ──────────────────────────────────────────────────────────

const TOOLS = [
  {
    name: "auditor_health",
    description:
      "Check whether the AI SEO & GEO/AEO Auditor server is healthy, SQLite is ready, and whether an audit job is currently running.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "run_seo_audit",
    description:
      "Launch a Technical SEO, On-Page, E-E-A-T, Schema.org, and GEO/AEO audit for a public http(s) URL. Uses the server's default environment LLM or deterministic-only rules unless providerId is supplied.",
    inputSchema: {
      type: "object",
      properties: {
        targetUrl: {
          type: "string",
          description: "Public target URL starting with http:// or https://",
        },
        maxPages: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          description: "Maximum pages to crawl (1–25, default 10)",
        },
        maxDepth: {
          type: "integer",
          minimum: 1,
          maximum: 5,
          description: "Maximum click depth (1–5, default 3)",
        },
        userAgentType: {
          type: "string",
          enum: ["desktop", "mobile_bot", "ai_bot"],
          description: "Crawler User-Agent profile (default: desktop)",
        },
        respectRobotsTxt: {
          type: "boolean",
          description: "Whether to abort if robots.txt disallows crawling (default: true)",
        },
        providerId: {
          type: "string",
          description: "Optional saved provider preset UUID",
        },
        waitForCompletion: {
          type: "boolean",
          description:
            "If true (default), waits up to 180s for the audit to finish and returns the full report.",
        },
      },
      required: ["targetUrl"],
      additionalProperties: false,
    },
  },
  {
    name: "get_audit_report",
    description:
      "Retrieve the full status, scores, issues, generated assets (llms.txt, robots.txt, JSON-LD), and previous-run delta for an audit ID.",
    inputSchema: {
      type: "object",
      properties: {
        auditId: { type: "string", description: "Audit UUID" },
        includePages: {
          type: "boolean",
          description: "Include per-page crawl telemetry array (default: false)",
        },
      },
      required: ["auditId"],
      additionalProperties: false,
    },
  },
  {
    name: "list_audits",
    description:
      "List recent SEO/GEO audits, optionally filtered by domain hostname.",
    inputSchema: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          description: "Optional hostname filter (e.g. example.com)",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Max results to return (1–50, default 10)",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "export_audit_report",
    description:
      "Download a completed audit report in markdown, json, or html format.",
    inputSchema: {
      type: "object",
      properties: {
        auditId: { type: "string", description: "Completed audit UUID" },
        format: {
          type: "string",
          enum: ["markdown", "json", "html"],
          description: "Export format (default: markdown)",
        },
      },
      required: ["auditId"],
      additionalProperties: false,
    },
  },
  {
    name: "cancel_audit",
    description: "Cancel a queued or currently running audit.",
    inputSchema: {
      type: "object",
      properties: {
        auditId: { type: "string", description: "Audit UUID to cancel" },
      },
      required: ["auditId"],
      additionalProperties: false,
    },
  },
];

// ─── HTTP Helpers ──────────────────────────────────────────────────────────────

async function requestJson(path, init) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const errMsg =
      (data && (data.error || data.message)) || `HTTP ${res.status}`;
    throw new Error(`${res.status}: ${errMsg}`);
  }
  return data;
}

function summarizeAuditDetail(payload, includePages = false) {
  const { audit, previous } = payload;
  return {
    id: audit.id,
    targetUrl: audit.targetUrl,
    domain: audit.domain,
    status: audit.status,
    progressPct: audit.progressPct,
    currentStage: audit.currentStage,
    overallScore: audit.overallScore,
    categoryScores: audit.categoryScores,
    pagesRequested: audit.pagesRequested,
    pagesCrawled: audit.pagesCrawled,
    modelUsed: audit.modelUsed,
    totalTokens: audit.totalTokens,
    durationMs: audit.durationMs,
    errorMessage: audit.errorMessage,
    createdAt: audit.createdAt,
    completedAt: audit.completedAt,
    previous,
    report: audit.report,
    ...(includePages ? { pages: audit.crawlTelemetry?.pages ?? [] } : {}),
  };
}

// ─── Tool Implementations ──────────────────────────────────────────────────────

async function callTool(name, args = {}) {
  switch (name) {
    case "auditor_health": {
      const health = await requestJson("/api/health");
      const providers = await requestJson("/api/providers");
      return {
        serverUrl: BASE_URL,
        ...health,
        defaultEnvProvider: providers.defaultEnvProvider ?? null,
        savedPresetsCount: Array.isArray(providers.providers)
          ? providers.providers.length
          : 0,
      };
    }

    case "run_seo_audit": {
      if (!args.targetUrl || typeof args.targetUrl !== "string") {
        throw new Error("targetUrl is required");
      }

      const body = {
        targetUrl: args.targetUrl,
        ...(args.providerId ? { providerId: args.providerId } : {}),
        crawlOptions: {
          ...(args.maxPages !== undefined ? { maxPages: args.maxPages } : {}),
          ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
          ...(args.userAgentType
            ? { userAgentType: args.userAgentType }
            : {}),
          ...(args.respectRobotsTxt !== undefined
            ? { respectRobotsTxt: args.respectRobotsTxt }
            : {}),
        },
      };

      const created = await requestJson("/api/audits", {
        method: "POST",
        body: JSON.stringify(body),
      });

      const waitForCompletion = args.waitForCompletion !== false;
      if (!waitForCompletion) {
        return created;
      }

      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2_000));
        const detail = await requestJson(`/api/audits/${created.auditId}`);
        const status = detail?.audit?.status;
        if (
          status === "completed" ||
          status === "failed" ||
          status === "cancelled"
        ) {
          return summarizeAuditDetail(detail, false);
        }
      }

      return {
        auditId: created.auditId,
        status: "running",
        message:
          "Audit is still running after 180s; call get_audit_report with this auditId to check completion.",
      };
    }

    case "get_audit_report": {
      if (!args.auditId) throw new Error("auditId is required");
      const detail = await requestJson(
        `/api/audits/${encodeURIComponent(args.auditId)}`
      );
      return summarizeAuditDetail(detail, Boolean(args.includePages));
    }

    case "list_audits": {
      const params = new URLSearchParams();
      if (args.domain) params.set("domain", String(args.domain));
      params.set("limit", String(args.limit ?? 10));
      return requestJson(`/api/audits?${params.toString()}`);
    }

    case "export_audit_report": {
      if (!args.auditId) throw new Error("auditId is required");
      const format = args.format || "markdown";
      const res = await fetch(
        `${BASE_URL}/api/audits/${encodeURIComponent(args.auditId)}/export?format=${encodeURIComponent(format)}`
      );
      const body = await res.text();
      if (!res.ok) {
        throw new Error(`${res.status}: ${body}`);
      }
      return body;
    }

    case "cancel_audit": {
      if (!args.auditId) throw new Error("auditId is required");
      return requestJson(
        `/api/audits/${encodeURIComponent(args.auditId)}/cancel`,
        { method: "POST" }
      );
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ─── JSON-RPC 2.0 Stdio Transport ──────────────────────────────────────────────

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req) {
  const { id, method, params } = req;

  // Notifications have no id and expect no response
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === "initialize") {
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }

    if (method === "ping") {
      writeMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: { tools: TOOLS },
      });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      try {
        const result = await callTool(toolName, toolArgs);
        const text =
          typeof result === "string" ? result : JSON.stringify(result, null, 2);
        writeMessage({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text }],
          },
        });
      } catch (err) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: err instanceof Error ? err.message : String(err),
              },
            ],
          },
        });
      }
      return;
    }

    writeMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    writeMessage({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : "Internal error",
      },
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    void handleRequest(parsed);
  } catch {
    // Ignore malformed lines
  }
});
