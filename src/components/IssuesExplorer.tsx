"use client";

/**
 * src/components/IssuesExplorer.tsx
 * Filterable diagnostics explorer with severity/category pills, collapsible URLs,
 * evidence wells, and syntax-styled dark remediation blocks.
 */

import React, { useMemo, useState } from "react";
import { clsx } from "clsx";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import type { IssueDraft, Severity } from "@/lib/api";
import type { IssueCategory } from "@/skills/contracts";
import {
  Badge,
  Card,
  CopyButton,
  SEVERITY_ORDER,
  SEVERITY_STYLES,
  SeverityBadge,
} from "./ui";

type IssuesExplorerProps = {
  issues: IssueDraft[];
};

const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];
const CATEGORIES: IssueCategory[] = [
  "Technical",
  "On-Page",
  "Content & E-E-A-T",
  "Schema & GEO",
];

export function IssuesExplorer({ issues }: IssuesExplorerProps) {
  const [selectedSeverities, setSelectedSeverities] = useState<Set<Severity>>(
    new Set()
  );
  const [selectedCategories, setSelectedCategories] = useState<
    Set<IssueCategory>
  >(new Set());
  const [search, setSearch] = useState("");
  const [expandedUrls, setExpandedUrls] = useState<Set<string>>(new Set());

  const sevCounts = useMemo(() => {
    const counts: Record<Severity, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
    };
    for (const i of issues) counts[i.severity]++;
    return counts;
  }, [issues]);

  const catCounts = useMemo(() => {
    const counts: Record<IssueCategory, number> = {
      Technical: 0,
      "On-Page": 0,
      "Content & E-E-A-T": 0,
      "Schema & GEO": 0,
    };
    for (const i of issues) counts[i.category]++;
    return counts;
  }, [issues]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...issues]
      .filter((issue) => {
        if (
          selectedSeverities.size > 0 &&
          !selectedSeverities.has(issue.severity)
        ) {
          return false;
        }
        if (
          selectedCategories.size > 0 &&
          !selectedCategories.has(issue.category)
        ) {
          return false;
        }
        if (q) {
          const hay =
            `${issue.title} ${issue.evidence} ${issue.fixSummary} ${issue.affectedUrls.join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const sDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
        if (sDiff !== 0) return sDiff;
        return b.affectedUrls.length - a.affectedUrls.length;
      });
  }, [issues, selectedSeverities, selectedCategories, search]);

  const toggleSeverity = (s: Severity) => {
    setSelectedSeverities((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });
  };

  const toggleCategory = (c: IssueCategory) => {
    setSelectedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  };

  const toggleUrlList = (id: string) => {
    setExpandedUrls((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <Card className="p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative max-w-md flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search issues, URLs, or evidence…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50/60 py-1.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          <div className="text-xs text-slate-500">
            Showing{" "}
            <span className="font-semibold text-slate-800">
              {filtered.length}
            </span>{" "}
            of {issues.length} findings
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
          <span className="mr-1 text-xs font-medium text-slate-500">
            Severity
          </span>
          {SEVERITIES.map((s) => {
            const active = selectedSeverities.has(s);
            return (
              <button
                key={s}
                type="button"
                onClick={() => toggleSeverity(s)}
                className={clsx(
                  "rounded-lg border px-2.5 py-1 text-xs font-medium transition",
                  active
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                )}
              >
                {SEVERITY_STYLES[s].label} ({sevCounts[s]})
              </button>
            );
          })}

          <span className="ml-3 mr-1 text-xs font-medium text-slate-500">
            Pillar
          </span>
          {CATEGORIES.map((c) => {
            const active = selectedCategories.has(c);
            return (
              <button
                key={c}
                type="button"
                onClick={() => toggleCategory(c)}
                className={clsx(
                  "rounded-lg border px-2.5 py-1 text-xs font-medium transition",
                  active
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                )}
              >
                {c} ({catCounts[c]})
              </button>
            );
          })}
        </div>
      </Card>

      {/* Findings List */}
      {filtered.length === 0 ? (
        <Card className="p-10 text-center text-sm text-slate-500">
          {issues.length === 0
            ? "No issues were flagged for this audit."
            : "No findings match the current filter selection."}
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map((issue) => {
            const isExpanded = expandedUrls.has(issue.id);
            const urls = issue.affectedUrls ?? [];
            return (
              <Card
                key={issue.id}
                className={clsx(
                  "border-l-4 p-5",
                  SEVERITY_STYLES[issue.severity].border
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <SeverityBadge severity={issue.severity} />
                      <Badge className="border-slate-200 bg-slate-100/80 text-slate-700">
                        {issue.category}
                      </Badge>
                      <span className="font-mono text-[11px] text-slate-400">
                        {issue.id}
                      </span>
                    </div>
                    <h3 className="text-base font-semibold tracking-tight text-slate-900">
                      {issue.title}
                    </h3>
                  </div>

                  {urls.length > 0 && (
                    <button
                      type="button"
                      onClick={() => toggleUrlList(issue.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                      {urls.length} affected URL{urls.length === 1 ? "" : "s"}
                    </button>
                  )}
                </div>

                {/* Collapsible Affected URLs */}
                {isExpanded && urls.length > 0 && (
                  <div className="mt-3 rounded-lg border border-slate-200/80 bg-slate-50 p-2.5">
                    <ul className="space-y-1.5">
                      {urls.map((u, idx) => (
                        <li
                          key={idx}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="truncate font-mono text-slate-700">
                            {u}
                          </span>
                          <CopyButton text={u} label="Copy URL" />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Evidence */}
                <div className="mt-3.5">
                  <div className="text-xs font-medium text-slate-500">
                    Evidence
                  </div>
                  <pre className="mt-1 whitespace-pre-wrap break-words rounded-lg border border-slate-200/80 bg-[#F4F6F9] px-3 py-2.5 font-mono text-xs text-slate-800">
                    {issue.evidence}
                  </pre>
                </div>

                {/* Impact & Remediation */}
                <div className="mt-3.5 grid grid-cols-1 gap-3 text-xs leading-relaxed md:grid-cols-2">
                  <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-3">
                    <span className="font-semibold text-slate-800">Impact: </span>
                    <span className="text-slate-600">{issue.impact}</span>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-3">
                    <span className="font-semibold text-slate-800">
                      Remediation:{" "}
                    </span>
                    <span className="text-slate-600">{issue.fixSummary}</span>
                  </div>
                </div>

                {/* Code Fix */}
                {issue.codeFix && (
                  <div className="mt-3.5 overflow-hidden rounded-xl border border-slate-800 bg-[#0B1120]">
                    <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-3.5 py-2">
                      <div className="flex items-center gap-2 text-xs text-slate-300">
                        <span className="font-mono">
                          {issue.codeFix.filenameHint}
                        </span>
                        <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-400">
                          {issue.codeFix.language}
                        </span>
                      </div>
                      <CopyButton
                        text={issue.codeFix.snippet}
                        label="Copy fix"
                        variant="dark"
                      />
                    </div>
                    <pre className="dark-scroll overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-slate-100">
                      <code>{issue.codeFix.snippet}</code>
                    </pre>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
