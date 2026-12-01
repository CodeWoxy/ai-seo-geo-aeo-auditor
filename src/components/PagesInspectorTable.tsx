"use client";

/**
 * src/components/PagesInspectorTable.tsx
 * High-density sortable page telemetry grid with expandable per-page diagnostics.
 */

import React, { useMemo, useState } from "react";
import { ArrowUpDown, ChevronDown, ChevronRight, Search } from "lucide-react";
import type { CrawledPageTelemetry } from "@/lib/api";
import { Badge, Card } from "./ui";

type PagesInspectorTableProps = {
  pages: CrawledPageTelemetry[];
};

type SortField =
  | "url"
  | "status"
  | "loadTimeMs"
  | "wordCount"
  | "inboundInternalLinks"
  | "clickDepth"
  | "missingAlt";

export function PagesInspectorTable({ pages }: PagesInspectorTableProps) {
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField>("clickDepth");
  const [sortAsc, setSortAsc] = useState(true);
  const [expandedUrl, setExpandedUrl] = useState<string | null>(null);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(field === "url" || field === "clickDepth");
    }
  };

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? pages.filter(
          (p) =>
            p.url.toLowerCase().includes(q) ||
            (p.title ?? "").toLowerCase().includes(q)
        )
      : pages;

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "url":
          cmp = (a.finalUrl || a.url).localeCompare(b.finalUrl || b.url);
          break;
        case "status":
          cmp = (a.status ?? 0) - (b.status ?? 0);
          break;
        case "loadTimeMs":
          cmp = a.loadTimeMs - b.loadTimeMs;
          break;
        case "wordCount":
          cmp = a.wordCount - b.wordCount;
          break;
        case "inboundInternalLinks":
          cmp = a.inboundInternalLinks - b.inboundInternalLinks;
          break;
        case "clickDepth":
          cmp = a.clickDepth - b.clickDepth;
          break;
        case "missingAlt":
          cmp =
            (a.imageStats?.missingAltCount ?? 0) -
            (b.imageStats?.missingAltCount ?? 0);
          break;
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [pages, search, sortField, sortAsc]);

  const SortHeader = ({
    field,
    label,
  }: {
    field: SortField;
    label: string;
  }) => (
    <th className="px-3 py-3 text-left text-xs font-semibold text-slate-600">
      <button
        type="button"
        onClick={() => toggleSort(field)}
        className="inline-flex items-center gap-1 hover:text-slate-900"
      >
        {label}
        <ArrowUpDown className="h-3 w-3 text-slate-400" />
      </button>
    </th>
  );

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 px-4 py-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter pages by URL or title…"
            className="w-full rounded-lg border border-slate-200 bg-slate-50/60 py-1.5 pl-9 pr-3 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
          />
        </div>
        <span className="text-xs text-slate-500">
          {rows.length} of {pages.length} crawled pages
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="border-b border-slate-200/80 bg-slate-50/80">
            <tr>
              <th className="w-8 px-2" />
              <SortHeader field="url" label="URL" />
              <SortHeader field="status" label="Status" />
              <SortHeader field="loadTimeMs" label="Load" />
              <SortHeader field="wordCount" label="Words" />
              <SortHeader field="inboundInternalLinks" label="Inbound" />
              <SortHeader field="clickDepth" label="Depth" />
              <SortHeader field="missingAlt" label="Missing Alt" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((p) => {
              const key = p.finalUrl || p.url;
              const expanded = expandedUrl === key;
              return (
                <React.Fragment key={key}>
                  <tr
                    onClick={() => setExpandedUrl(expanded ? null : key)}
                    className="cursor-pointer transition-colors hover:bg-slate-50/80"
                  >
                    <td className="px-2 py-3 text-slate-400">
                      {expanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </td>
                    <td className="max-w-xs truncate px-3 py-3 font-mono text-xs text-slate-800">
                      {key}
                    </td>
                    <td className="px-3 py-3">
                      <Badge
                        className={
                          p.status && p.status < 300
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700 font-mono"
                            : p.status && p.status < 400
                              ? "border-amber-200 bg-amber-50 text-amber-700 font-mono"
                              : "border-rose-200 bg-rose-50 text-rose-700 font-mono"
                        }
                      >
                        {p.status ?? "ERR"}
                      </Badge>
                    </td>
                    <td className="px-3 py-3 font-mono text-xs tabular-nums text-slate-600">
                      {p.loadTimeMs} ms
                    </td>
                    <td className="px-3 py-3 font-mono text-xs tabular-nums text-slate-600">
                      {p.wordCount}
                    </td>
                    <td className="px-3 py-3 font-mono text-xs tabular-nums text-slate-600">
                      {p.inboundInternalLinks}
                    </td>
                    <td className="px-3 py-3 font-mono text-xs tabular-nums text-slate-600">
                      {p.clickDepth}
                    </td>
                    <td className="px-3 py-3 font-mono text-xs tabular-nums text-slate-600">
                      {p.imageStats?.missingAltCount ?? 0}
                    </td>
                  </tr>

                  {expanded && (() => {
                    const raw = p.rawHtml;
                    const domH1s = (p.headings ?? []).filter((h) => h.level === 1);
                    const domLdCount = p.jsonLdBlocks?.length ?? 0;
                    const domLdInvalid = (p.jsonLdBlocks ?? []).some(
                      (b) => typeof b === "object" && b !== null && "rawParseError" in b
                    );
                    const rawOgImg = raw?.ogTags?.["og:image"] ?? "";
                    const domOgImg = p.ogTags?.["og:image"] ?? "";
                    const rawOgCount = Object.keys(raw?.ogTags ?? {}).length;
                    const domOgCount = Object.keys(p.ogTags ?? {}).length;
                    const rawTwCount = Object.keys(raw?.twitterTags ?? {}).length;
                    const domTwCount = Object.keys(p.twitterTags ?? {}).length;

                    const normText = (v: string | null | undefined) =>
                      (v ?? "").replace(/\s+/g, " ").trim().toLowerCase();
                    const normUrl = (v: string | null | undefined) => {
                      const s = (v ?? "").trim();
                      if (!s) return "";
                      try {
                        return new URL(s, p.finalUrl || p.url).href.replace(/\/+$/, "");
                      } catch {
                        return s.replace(/\/+$/, "");
                      }
                    };

                    const compareRows: Array<{
                      label: string;
                      rawVal: string;
                      renderedVal: string;
                      mismatch: boolean;
                    }> = [
                      {
                        label: "Title",
                        rawVal: raw?.title ?? "—",
                        renderedVal: p.title ?? "—",
                        mismatch: Boolean(raw && !raw.error && normText(raw.title) !== normText(p.title)),
                      },
                      {
                        label: "Meta description",
                        rawVal: raw?.description ?? "—",
                        renderedVal: p.description ?? "—",
                        mismatch: Boolean(raw && !raw.error && normText(raw.description) !== normText(p.description)),
                      },
                      {
                        label: "Canonical",
                        rawVal: raw?.canonical ?? "—",
                        renderedVal: p.canonical ?? "—",
                        mismatch: Boolean(raw && !raw.error && normUrl(raw.canonical) !== normUrl(p.canonical)),
                      },
                      {
                        label: "Robots meta",
                        rawVal: raw?.robotsMeta ?? "—",
                        renderedVal: p.robotsMeta ?? "—",
                        mismatch: Boolean(raw && !raw.error && normText(raw.robotsMeta) !== normText(p.robotsMeta)),
                      },
                      {
                        label: "Open Graph / og:image",
                        rawVal: raw ? `${rawOgCount} tag(s) · og:image: ${rawOgImg || "missing"}` : "—",
                        renderedVal: `${domOgCount} tag(s) · og:image: ${domOgImg || "missing"}`,
                        mismatch: Boolean(raw && !raw.error && ((!rawOgImg && Boolean(domOgImg)) || (rawOgCount === 0 && domOgCount > 0))),
                      },
                      {
                        label: "Twitter tags",
                        rawVal: raw ? `${rawTwCount} tag(s)` : "—",
                        renderedVal: `${domTwCount} tag(s)`,
                        mismatch: Boolean(raw && !raw.error && rawTwCount === 0 && domTwCount > 0),
                      },
                      {
                        label: "H1 count + text",
                        rawVal: raw ? `${raw.h1Count} · ${raw.h1Texts[0] || "—"}` : "—",
                        renderedVal: `${domH1s.length} · ${domH1s[0]?.text || "—"}`,
                        mismatch: Boolean(
                          raw &&
                            !raw.error &&
                            (raw.h1Count !== domH1s.length ||
                              normText(raw.h1Texts[0]) !== normText(domH1s[0]?.text))
                        ),
                      },
                      {
                        label: "JSON-LD",
                        rawVal: raw
                          ? `${raw.jsonLdCount} block(s) (${raw.jsonLdErrors.length === 0 ? "valid" : `${raw.jsonLdErrors.length} invalid`})`
                          : "—",
                        renderedVal: `${domLdCount} block(s) (${!domLdInvalid ? "valid" : "invalid"})`,
                        mismatch: Boolean(raw && !raw.error && raw.jsonLdCount !== domLdCount),
                      },
                      {
                        label: "Lang",
                        rawVal: raw?.lang ?? "missing",
                        renderedVal: p.lang ?? "missing",
                        mismatch: Boolean(raw && !raw.error && normText(raw.lang) !== normText(p.lang)),
                      },
                      {
                        label: "Viewport",
                        rawVal: raw?.viewport ? "present" : "missing",
                        renderedVal: p.viewport ? "present" : "missing",
                        mismatch: Boolean(raw && !raw.error && Boolean(raw.viewport) !== Boolean(p.viewport)),
                      },
                    ];

                    return (
                      <tr className="bg-slate-50/70">
                        <td colSpan={8} className="px-6 py-4 text-xs">
                          <div className="space-y-4">
                            <div>
                              <div className="mb-2 flex items-center justify-between">
                                <span className="font-semibold text-slate-800">
                                  Raw HTML vs Rendered DOM
                                </span>
                                {raw?.error && (
                                  <span className="text-amber-700">
                                    Raw fetch note: {raw.error}
                                  </span>
                                )}
                              </div>
                              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                                <table className="w-full border-collapse text-xs">
                                  <thead className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-semibold text-slate-600">
                                    <tr>
                                      <th className="w-40 px-3 py-2">Field</th>
                                      <th className="px-3 py-2">Raw HTML (No JS)</th>
                                      <th className="px-3 py-2">Rendered DOM (Chromium)</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {compareRows.map((row) => (
                                      <tr
                                        key={row.label}
                                        className={row.mismatch ? "bg-amber-50/60" : undefined}
                                      >
                                        <td className="px-3 py-2 font-medium text-slate-700">
                                          {row.label}
                                          {row.mismatch && (
                                            <span className="ml-1.5 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold text-amber-800">
                                              mismatch
                                            </span>
                                          )}
                                        </td>
                                        <td className="max-w-xs break-words px-3 py-2 font-mono text-[11px] text-slate-700">
                                          {row.rawVal}
                                        </td>
                                        <td className="max-w-xs break-words px-3 py-2 font-mono text-[11px] text-slate-700">
                                          {row.renderedVal}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                              <div>
                                <span className="font-semibold text-slate-700">
                                  Headings ({p.headings?.length ?? 0}):{" "}
                                </span>
                                <span className="text-slate-600">
                                  {(p.headings ?? [])
                                    .slice(0, 6)
                                    .map((h) => `H${h.level}: ${h.text}`)
                                    .join(" | ") || "—"}
                                </span>
                              </div>
                              <div>
                                <span className="font-semibold text-slate-700">
                                  Links &amp; Words:{" "}
                                </span>
                                <span className="text-slate-600">
                                  {p.linkStats?.internalLinks ?? 0} internal ·{" "}
                                  {p.linkStats?.externalLinks ?? 0} external ·{" "}
                                  {p.linkStats?.genericAnchorCount ?? 0} generic anchors · Raw words:{" "}
                                  {raw?.wordCount ?? "—"} / Rendered words: {p.wordCount}
                                </span>
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })()}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
