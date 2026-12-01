/**
 * src/exporters/reportExporter.ts
 * Deterministic report exporters for completed audits: Markdown, JSON, and self-contained print-ready HTML.
 * Plan 11 §reportExporter.ts
 */

import type { AuditDetail } from "@/db";
import type { FinalReport, IssueDraft, Severity } from "@/skills/contracts";
import type { RawHtmlSnapshot } from "@/tools/inspectRawHtml";

export type ExportFormat = "markdown" | "json" | "html";

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const SEVERITY_COLORS: Record<Severity, string> = {
  critical: "#dc2626",
  high: "#ea580c",
  medium: "#d97706",
  low: "#0284c7",
};

// ─── Helpers ───────────────────────────────────────────────────────────────────

function formatFilenameStamp(iso: string | null): string {
  const d = iso ? new Date(iso) : new Date(0);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}${mm}${dd}-${hh}${min}`;
}

function scoreBandLabel(score: number | null | undefined): string {
  if (score === null || score === undefined) return "N/A";
  if (score >= 75) return "Good";
  if (score >= 50) return "Fair";
  return "Poor";
}

function scoreBandColor(score: number | null | undefined): string {
  if (score === null || score === undefined) return "#64748b";
  if (score >= 75) return "#059669";
  if (score >= 50) return "#d97706";
  return "#dc2626";
}

function sortIssues(issues: IssueDraft[]): IssueDraft[] {
  return [...issues].sort((a, b) => {
    const sDiff = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
    if (sDiff !== 0) return sDiff;
    const cDiff = a.category.localeCompare(b.category);
    if (cDiff !== 0) return cDiff;
    return (b.affectedUrls?.length ?? 0) - (a.affectedUrls?.length ?? 0);
  });
}

function escapeMdCell(val: string): string {
  return val.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function escapeHtml(val: unknown): string {
  const s = val === null || val === undefined ? "" : String(val);
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getReport(audit: AuditDetail): FinalReport {
  const raw = (audit.report ?? {}) as Partial<FinalReport>;
  return {
    executiveSummary: raw.executiveSummary ?? "",
    overallScore: audit.overallScore ?? raw.overallScore ?? 0,
    categoryScores: audit.categoryScores ??
      raw.categoryScores ?? {
        technical: 0,
        onPage: 0,
        contentAndEEAT: 0,
        schemaAndGEO: 0,
      },
    issues: Array.isArray(raw.issues) ? raw.issues : [],
    quickWins: Array.isArray(raw.quickWins) ? raw.quickWins : [],
    generatedAssets: raw.generatedAssets ?? {
      llmsTxtDraft: null,
      robotsTxtSnippet: null,
      recommendedJsonLd: null,
    },
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
    ...(raw.executionMeta ? { executionMeta: raw.executionMeta } : {}),
  };
}

type TelemetryPageLike = {
  url?: string;
  finalUrl?: string;
  status?: number | null;
  loadTimeMs?: number;
  wordCount?: number;
  inboundInternalLinks?: number;
  clickDepth?: number;
  title?: string | null;
  description?: string | null;
  canonical?: string | null;
  robotsMeta?: string | null;
  lang?: string | null;
  viewport?: string | null;
  ogTags?: Record<string, string>;
  twitterTags?: Record<string, string>;
  headings?: { level: number; text: string }[];
  jsonLdBlocks?: unknown[];
  rawHtml?: RawHtmlSnapshot;
};

function getPages(audit: AuditDetail): TelemetryPageLike[] {
  const tel = audit.crawlTelemetry as { pages?: TelemetryPageLike[] } | null;
  return Array.isArray(tel?.pages) ? tel.pages : [];
}

function formatExecutionHeaderLines(audit: AuditDetail, report: FinalReport): {
  summaryLine: string;
  agentSummary: string | null;
} {
  const durationSec =
    audit.durationMs !== null ? (audit.durationMs / 1000).toFixed(1) : "—";
  const auditDate = audit.completedAt ?? audit.createdAt;
  const model = report.executionMeta?.modelUsed ?? audit.modelUsed ?? "deterministic-only";
  const tokens = report.executionMeta?.totalTokens ?? audit.totalTokens ?? 0;
  const synth =
    report.executionMeta?.synthesisMode === "deterministic_fallback"
      ? report.executionMeta.synthesisReason || "deterministic synthesis — LLM synthesis fallback"
      : report.executionMeta?.synthesisMode === "deterministic_only"
        ? "deterministic synthesis (rules only)"
        : report.executionMeta?.synthesisMode === "llm"
          ? "LLM synthesis"
          : audit.modelUsed
            ? "LLM synthesis"
            : "deterministic synthesis (rules only)";

  const summaryLine = `Audited ${auditDate} · ${audit.pagesCrawled} pages · model ${model} · tokens ${tokens} · duration ${durationSec}s · synthesis: ${synth}`;

  const statuses = report.executionMeta?.agentStatuses;
  if (!statuses) return { summaryLine, agentSummary: null };
  const agentSummary = Object.entries(statuses)
    .map(([name, info]) => `${name}=${info.status} (${(info.elapsedMs / 1000).toFixed(1)}s, ${info.issueCount} issues)`)
    .join(" · ");
  return { summaryLine, agentSummary };
}

// ─── Markdown Renderer ─────────────────────────────────────────────────────────

function renderMarkdown(audit: AuditDetail): string {
  const report = getReport(audit);
  const issues = sortIssues(report.issues);
  const pages = getPages(audit);
  const overall = audit.overallScore ?? report.overallScore;
  const cats = report.categoryScores;
  const exec = formatExecutionHeaderLines(audit, report);

  const lines: string[] = [
    `# SEO / GEO Audit — ${audit.domain}`,
    "",
    `> ${exec.summaryLine}`,
    ...(exec.agentSummary ? [`> Agents: ${exec.agentSummary}`] : []),
    "",
    `**Overall score: ${overall}/100** — ${scoreBandLabel(overall)}`,
    "",
    "| Technical (30%) | On-Page (25%) | Content & E-E-A-T (20%) | Schema & GEO (25%) |",
    "| --- | --- | --- | --- |",
    `| ${cats.technical} | ${cats.onPage} | ${cats.contentAndEEAT} | ${cats.schemaAndGEO} |`,
  ];

  if (report.executiveSummary) {
    lines.push("", "## Executive summary", report.executiveSummary);
  }

  if (issues.length > 0) {
    lines.push("", `## Issues (${issues.length})`);
    for (const issue of issues) {
      const urls =
        issue.affectedUrls && issue.affectedUrls.length > 0
          ? issue.affectedUrls.join(", ")
          : "site-wide";
      lines.push(
        "",
        `### [${issue.severity.toUpperCase()}] ${issue.title} — ${issue.category}`,
        `- **Affected URLs:** ${escapeMdCell(urls)}`,
        `- **Evidence:** ${issue.evidence}`,
        `- **Impact:** ${issue.impact}`,
        `- **Fix:** ${issue.fixSummary}`
      );
      if (issue.codeFix && issue.codeFix.snippet) {
        lines.push(
          "",
          `\`\`\`${issue.codeFix.language}`,
          issue.codeFix.snippet,
          "```"
        );
      }
    }
  }

  if (report.quickWins.length > 0) {
    lines.push("", "## Quick wins");
    for (const qw of report.quickWins) {
      lines.push(
        `- **${qw.title}** — ${qw.expectedGain} (${qw.effort}): ${qw.fixSummary}`
      );
    }
  }

  const assets = report.generatedAssets;
  const hasAssets =
    Boolean(assets.llmsTxtDraft) ||
    Boolean(assets.robotsTxtSnippet) ||
    Boolean(assets.recommendedJsonLd && assets.recommendedJsonLd.length > 0);

  if (hasAssets) {
    lines.push("", "## Generated assets");
    if (assets.llmsTxtDraft) {
      lines.push("", "### llms.txt draft", "```text", assets.llmsTxtDraft, "```");
    }
    if (assets.robotsTxtSnippet) {
      lines.push(
        "",
        "### robots.txt snippet",
        "```text",
        assets.robotsTxtSnippet,
        "```"
      );
    }
    if (assets.recommendedJsonLd && assets.recommendedJsonLd.length > 0) {
      lines.push("", "### JSON-LD recommendations");
      for (const item of assets.recommendedJsonLd) {
        lines.push(
          "",
          `#### ${item.schemaType} (${item.pageUrl})`,
          "```json",
          item.jsonLd,
          "```"
        );
      }
    }
  }

  if (pages.length > 0) {
    lines.push("", `## Raw HTML vs Rendered DOM (${pages.length} pages)`);
    for (const p of pages) {
      const r = p.rawHtml;
      const pageUrl = p.finalUrl || p.url || "";
      const domH1s = (p.headings ?? []).filter((h) => h.level === 1);
      lines.push(
        "",
        `### ${pageUrl}`,
        "| Field | Raw HTML | Rendered DOM |",
        "| --- | --- | --- |",
        `| Title | ${escapeMdCell(r?.title ?? "—")} | ${escapeMdCell(p.title ?? "—")} |`,
        `| Meta description | ${escapeMdCell(r?.description ?? "—")} | ${escapeMdCell(p.description ?? "—")} |`,
        `| Canonical | ${escapeMdCell(r?.canonical ?? "—")} | ${escapeMdCell(p.canonical ?? "—")} |`,
        `| Robots meta | ${escapeMdCell(r?.robotsMeta ?? "—")} | ${escapeMdCell(p.robotsMeta ?? "—")} |`,
        `| og:image | ${escapeMdCell(r?.ogTags?.["og:image"] ?? "missing")} | ${escapeMdCell(p.ogTags?.["og:image"] ?? "missing")} |`,
        `| Twitter tags | ${Object.keys(r?.twitterTags ?? {}).length} | ${Object.keys(p.twitterTags ?? {}).length} |`,
        `| H1 | ${r ? `${r.h1Count} (${escapeMdCell(r.h1Texts[0] ?? "—")})` : "—"} | ${domH1s.length} (${escapeMdCell(domH1s[0]?.text ?? "—")}) |`,
        `| JSON-LD | ${r ? `${r.jsonLdCount} (${r.jsonLdErrors.length === 0 ? "valid" : "invalid"})` : "—"} | ${p.jsonLdBlocks?.length ?? 0} |`,
        `| Lang / Viewport | ${escapeMdCell(r?.lang ?? "missing")} / ${r?.viewport ? "present" : "missing"} | ${escapeMdCell(p.lang ?? "missing")} / ${p.viewport ? "present" : "missing"} |`
      );
    }
  }

  if (report.warnings.length > 0) {
    lines.push("", "## Warnings");
    for (const w of report.warnings) {
      lines.push(`- ${w}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

// ─── JSON Renderer ─────────────────────────────────────────────────────────────

function renderJson(audit: AuditDetail): string {
  return JSON.stringify(
    {
      domain: audit.domain,
      targetUrl: audit.targetUrl,
      createdAt: audit.createdAt,
      completedAt: audit.completedAt,
      modelUsed: audit.modelUsed,
      pagesCrawled: audit.pagesCrawled,
      overallScore: audit.overallScore,
      categoryScores: audit.categoryScores,
      report: audit.report,
      crawlTelemetry: audit.crawlTelemetry,
    },
    null,
    2
  );
}

// ─── HTML (Print-ready PDF) Renderer ───────────────────────────────────────────

function renderHtml(audit: AuditDetail): string {
  const report = getReport(audit);
  const issues = sortIssues(report.issues);
  const pages = getPages(audit);
  const overall = audit.overallScore ?? report.overallScore;
  const cats = report.categoryScores;
  const durationSec =
    audit.durationMs !== null ? (audit.durationMs / 1000).toFixed(1) : "—";
  const auditDate = audit.completedAt ?? audit.createdAt;
  const model = audit.modelUsed ?? "deterministic-only";
  const assets = report.generatedAssets;

  const issuesHtml =
    issues.length === 0
      ? `<p class="muted">No issues reported.</p>`
      : issues
          .map((issue) => {
            const borderColor = SEVERITY_COLORS[issue.severity] ?? "#64748b";
            const urls =
              issue.affectedUrls && issue.affectedUrls.length > 0
                ? issue.affectedUrls.map((u) => `<code>${escapeHtml(u)}</code>`).join(", ")
                : "site-wide";

            const codeFixHtml =
              issue.codeFix && issue.codeFix.snippet
                ? `<div class="code-box"><div class="code-header"><span>${escapeHtml(issue.codeFix.filenameHint)}</span><span>${escapeHtml(issue.codeFix.language)}</span></div><pre><code>${escapeHtml(issue.codeFix.snippet)}</code></pre></div>`
                : "";

            return `<article class="issue-card" style="border-left-color: ${borderColor};">
  <div class="issue-meta">
    <span class="sev-pill" style="background:${borderColor}">${escapeHtml(issue.severity.toUpperCase())}</span>
    <span class="cat-pill">${escapeHtml(issue.category)}</span>
    <span class="id-text">${escapeHtml(issue.id)}</span>
  </div>
  <h3>${escapeHtml(issue.title)}</h3>
  <p><strong>Affected URLs:</strong> ${urls}</p>
  <p><strong>Evidence:</strong></p>
  <pre class="evidence">${escapeHtml(issue.evidence)}</pre>
  <p><strong>Impact:</strong> ${escapeHtml(issue.impact)}</p>
  <p><strong>Fix:</strong> ${escapeHtml(issue.fixSummary)}</p>
  ${codeFixHtml}
</article>`;
          })
          .join("\n");

  const quickWinsHtml =
    report.quickWins.length === 0
      ? ""
      : `<section>
  <h2>Quick Wins</h2>
  <ul>
    ${report.quickWins
      .map(
        (qw) =>
          `<li><strong>${escapeHtml(qw.title)}</strong> (${escapeHtml(qw.effort)}) — ${escapeHtml(qw.expectedGain)}: ${escapeHtml(qw.fixSummary)}</li>`
      )
      .join("\n")}
  </ul>
</section>`;

  const hasAssets =
    Boolean(assets.llmsTxtDraft) ||
    Boolean(assets.robotsTxtSnippet) ||
    Boolean(assets.recommendedJsonLd && assets.recommendedJsonLd.length > 0);

  const assetsHtml = !hasAssets
    ? ""
    : `<section>
  <h2>Generated Assets</h2>
  ${assets.llmsTxtDraft ? `<h3>llms.txt Draft</h3><pre class="code-pre">${escapeHtml(assets.llmsTxtDraft)}</pre>` : ""}
  ${assets.robotsTxtSnippet ? `<h3>robots.txt Snippet</h3><pre class="code-pre">${escapeHtml(assets.robotsTxtSnippet)}</pre>` : ""}
  ${
    assets.recommendedJsonLd && assets.recommendedJsonLd.length > 0
      ? assets.recommendedJsonLd
          .map(
            (item) =>
              `<h3>JSON-LD: ${escapeHtml(item.schemaType)} (${escapeHtml(item.pageUrl)})</h3><pre class="code-pre">${escapeHtml(item.jsonLd)}</pre>`
          )
          .join("\n")
      : ""
  }
</section>`;

  const pagesHtml =
    pages.length === 0
      ? ""
      : `<section>
  <h2>Crawled Pages (${pages.length})</h2>
  <table class="data-table">
    <thead>
      <tr>
        <th>URL</th>
        <th>Status</th>
        <th>Load (ms)</th>
        <th>Words</th>
        <th>Inbound</th>
        <th>Depth</th>
      </tr>
    </thead>
    <tbody>
      ${pages
        .map(
          (p) => `<tr>
        <td class="mono">${escapeHtml(p.finalUrl || p.url || "")}</td>
        <td>${escapeHtml(p.status ?? "ERR")}</td>
        <td>${escapeHtml(p.loadTimeMs ?? 0)}</td>
        <td>${escapeHtml(p.wordCount ?? 0)}</td>
        <td>${escapeHtml(p.inboundInternalLinks ?? 0)}</td>
        <td>${escapeHtml(p.clickDepth ?? 0)}</td>
      </tr>`
        )
        .join("\n")}
    </tbody>
  </table>
  <h3>Raw HTML vs Rendered DOM</h3>
  ${pages
    .map((p) => {
      const r = p.rawHtml;
      const pageUrl = p.finalUrl || p.url || "";
      const domH1s = (p.headings ?? []).filter((h) => h.level === 1);
      return `<h4>${escapeHtml(pageUrl)}</h4>
      <table class="data-table">
        <thead><tr><th>Field</th><th>Raw HTML</th><th>Rendered DOM</th></tr></thead>
        <tbody>
          <tr><td>Title</td><td>${escapeHtml(r?.title ?? "—")}</td><td>${escapeHtml(p.title ?? "—")}</td></tr>
          <tr><td>Meta description</td><td>${escapeHtml(r?.description ?? "—")}</td><td>${escapeHtml(p.description ?? "—")}</td></tr>
          <tr><td>Canonical</td><td class="mono">${escapeHtml(r?.canonical ?? "—")}</td><td class="mono">${escapeHtml(p.canonical ?? "—")}</td></tr>
          <tr><td>Robots meta</td><td>${escapeHtml(r?.robotsMeta ?? "—")}</td><td>${escapeHtml(p.robotsMeta ?? "—")}</td></tr>
          <tr><td>og:image</td><td class="mono">${escapeHtml(r?.ogTags?.["og:image"] ?? "missing")}</td><td class="mono">${escapeHtml(p.ogTags?.["og:image"] ?? "missing")}</td></tr>
          <tr><td>Twitter tags</td><td>${escapeHtml(Object.keys(r?.twitterTags ?? {}).length)}</td><td>${escapeHtml(Object.keys(p.twitterTags ?? {}).length)}</td></tr>
          <tr><td>H1</td><td>${escapeHtml(r ? `${r.h1Count} (${r.h1Texts[0] ?? "—"})` : "—")}</td><td>${escapeHtml(`${domH1s.length} (${domH1s[0]?.text ?? "—"})`)}</td></tr>
          <tr><td>JSON-LD</td><td>${escapeHtml(r ? `${r.jsonLdCount} (${r.jsonLdErrors.length === 0 ? "valid" : "invalid"})` : "—")}</td><td>${escapeHtml(p.jsonLdBlocks?.length ?? 0)}</td></tr>
          <tr><td>Lang / Viewport</td><td>${escapeHtml(`${r?.lang ?? "missing"} / ${r?.viewport ? "present" : "missing"}`)}</td><td>${escapeHtml(`${p.lang ?? "missing"} / ${p.viewport ? "present" : "missing"}`)}</td></tr>
        </tbody>
      </table>`;
    })
    .join("\n")}
</section>`;

  const warningsHtml =
    report.warnings.length === 0
      ? ""
      : `<footer class="warnings">
  <h2>Warnings</h2>
  <ul>
    ${report.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("\n")}
  </ul>
</footer>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SEO / GEO Audit — ${escapeHtml(audit.domain)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      line-height: 1.5;
      font-size: 14px;
    }
    .container { max-width: 860px; margin: 0 auto; }
    .toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 10px 14px;
      margin-bottom: 20px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
    }
    .print-btn {
      background: #4f46e5;
      color: #fff;
      border: none;
      border-radius: 6px;
      padding: 7px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    h1 { margin: 0 0 6px; font-size: 24px; }
    h2 { margin: 26px 0 10px; font-size: 18px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    h3 { margin: 8px 0 6px; font-size: 15px; }
    .meta-line { color: #475569; font-size: 13px; margin-bottom: 18px; }
    .score-table, .data-table {
      width: 100%;
      border-collapse: collapse;
      margin: 14px 0;
      break-inside: avoid;
    }
    .score-table th, .score-table td, .data-table th, .data-table td {
      border: 1px solid #e2e8f0;
      padding: 8px 10px;
      text-align: left;
    }
    .score-table th, .data-table th { background: #f8fafc; font-size: 12px; color: #475569; }
    .overall-box {
      display: inline-block;
      padding: 8px 14px;
      border-radius: 8px;
      border: 1px solid #e2e8f0;
      font-size: 16px;
      font-weight: 700;
      margin-bottom: 10px;
    }
    .issue-card {
      border: 1px solid #e2e8f0;
      border-left-width: 4px;
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 14px;
      break-inside: avoid;
    }
    .issue-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 6px; }
    .sev-pill { color: #fff; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 4px; }
    .cat-pill { background: #f1f5f9; color: #334155; font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 4px; }
    .id-text { color: #64748b; font-family: monospace; font-size: 11px; }
    .evidence, .code-pre {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 8px 10px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
      margin: 6px 0;
    }
    .code-box {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      overflow: hidden;
      margin-top: 8px;
    }
    .code-header {
      display: flex;
      justify-content: space-between;
      background: #f1f5f9;
      padding: 4px 10px;
      font-size: 11px;
      font-family: monospace;
      color: #475569;
    }
    .code-box pre {
      margin: 0;
      padding: 10px;
      background: #0f172a;
      color: #f8fafc;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; word-break: break-all; }
    .muted { color: #64748b; }
    .warnings { margin-top: 24px; padding: 12px; background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; }
    @media print {
      .no-print { display: none !important; }
      body { padding: 0; }
      @page { margin: 18mm; }
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="toolbar no-print">
      <span>Print-ready SEO / GEO Audit Report</span>
      <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
    </div>

    <header>
      <h1>SEO / GEO Audit — ${escapeHtml(audit.domain)}</h1>
      <div class="meta-line">
        Target: ${escapeHtml(audit.targetUrl)} · ${escapeHtml(formatExecutionHeaderLines(audit, report).summaryLine)}
        ${
          formatExecutionHeaderLines(audit, report).agentSummary
            ? `<br/>Agents: ${escapeHtml(formatExecutionHeaderLines(audit, report).agentSummary!)}`
            : ""
        }
      </div>
      <div class="overall-box" style="color: ${scoreBandColor(overall)};">
        Overall Score: ${escapeHtml(overall)}/100 (${escapeHtml(scoreBandLabel(overall))})
      </div>
      <table class="score-table">
        <thead>
          <tr>
            <th>Technical (30%)</th>
            <th>On-Page (25%)</th>
            <th>Content &amp; E-E-A-T (20%)</th>
            <th>Schema &amp; GEO (25%)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="color:${scoreBandColor(cats.technical)};font-weight:700;">${escapeHtml(cats.technical)}/100</td>
            <td style="color:${scoreBandColor(cats.onPage)};font-weight:700;">${escapeHtml(cats.onPage)}/100</td>
            <td style="color:${scoreBandColor(cats.contentAndEEAT)};font-weight:700;">${escapeHtml(cats.contentAndEEAT)}/100</td>
            <td style="color:${scoreBandColor(cats.schemaAndGEO)};font-weight:700;">${escapeHtml(cats.schemaAndGEO)}/100</td>
          </tr>
        </tbody>
      </table>
    </header>

    ${
      report.executiveSummary
        ? `<section><h2>Executive Summary</h2><p>${escapeHtml(report.executiveSummary)}</p></section>`
        : ""
    }

    <section>
      <h2>Issues (${issues.length})</h2>
      ${issuesHtml}
    </section>

    ${quickWinsHtml}
    ${assetsHtml}
    ${pagesHtml}
    ${warningsHtml}
  </div>
</body>
</html>`;
}

// ─── Public Entrypoint ─────────────────────────────────────────────────────────

export function renderExport(
  format: ExportFormat,
  audit: AuditDetail
): { body: string; contentType: string; filename: string } {
  const stamp = formatFilenameStamp(audit.completedAt ?? audit.createdAt);
  const safeDomain = audit.domain.replace(/[^a-zA-Z0-9.-]/g, "_");

  if (format === "json") {
    return {
      body: renderJson(audit),
      contentType: "application/json; charset=utf-8",
      filename: `audit-${safeDomain}-${stamp}.json`,
    };
  }

  if (format === "markdown") {
    return {
      body: renderMarkdown(audit),
      contentType: "text/markdown; charset=utf-8",
      filename: `audit-${safeDomain}-${stamp}.md`,
    };
  }

  return {
    body: renderHtml(audit),
    contentType: "text/html; charset=utf-8",
    filename: `audit-${safeDomain}-${stamp}.html`,
  };
}
