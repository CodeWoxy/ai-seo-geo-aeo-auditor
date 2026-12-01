"use client";

/**
 * src/components/AuditRunnerBar.tsx
 * Precision URL command bar with crawl budget controls, Start/Cancel action,
 * and post-audit metadata + export links.
 */

import React from "react";
import { clsx } from "clsx";
import {
  ArrowRight,
  Clock,
  Cpu,
  Download,
  Globe,
  Layers,
  Loader2,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import type {
  AuditDetail,
  DefaultEnvProviderInfo,
  LocalProviderSettings,
} from "@/lib/api";

type AuditRunnerBarProps = {
  targetUrl: string;
  onTargetUrlChange: (url: string) => void;
  maxPages: number;
  onMaxPagesChange: (n: number) => void;
  maxDepth: number;
  onMaxDepthChange: (n: number) => void;
  isRunning: boolean;
  onStart: () => void;
  onCancel: () => void;
  onOpenSettings: () => void;
  settings: LocalProviderSettings;
  settingsReady?: boolean;
  defaultEnvProvider: DefaultEnvProviderInfo | null;
  completedAudit: AuditDetail | null;
};

function looksLikeHttpUrl(val: string): boolean {
  const t = val.trim();
  if (!t) return true;
  try {
    const u = new URL(t);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function AuditRunnerBar({
  targetUrl,
  onTargetUrlChange,
  maxPages,
  onMaxPagesChange,
  maxDepth,
  onMaxDepthChange,
  isRunning,
  onStart,
  onCancel,
  onOpenSettings,
  settings,
  settingsReady = true,
  defaultEnvProvider,
  completedAudit,
}: AuditRunnerBarProps) {
  const validHint = looksLikeHttpUrl(targetUrl);
  const hasCustomLlm = Boolean(
    settings.providerId ||
      (settings.baseUrl.trim() &&
        settings.apiKey.trim() &&
        settings.modelId.trim())
  );
  const modelLabel = !settingsReady
    ? "Loading…"
    : hasCustomLlm
      ? settings.modelId || "AI enabled"
      : defaultEnvProvider?.configured
        ? `Default: ${defaultEnvProvider.modelId}`
        : "Rules only";

  return (
    <div className="no-print space-y-3">
      <div
        className={clsx(
          "rounded-2xl border bg-white p-2 shadow-[0_6px_24px_-6px_rgba(15,23,42,0.08)] transition-colors",
          !validHint
            ? "border-amber-400 ring-2 ring-amber-400/20"
            : "border-slate-200/90 focus-within:border-blue-500 focus-within:ring-4 focus-within:ring-blue-500/10"
        )}
      >
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          {/* URL input */}
          <div className="relative flex flex-1 items-center">
            <Globe className="pointer-events-none ml-3 h-4 w-4 shrink-0 text-slate-400" />
            <input
              type="url"
              value={targetUrl}
              onChange={(e) => onTargetUrlChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !isRunning && targetUrl.trim() && validHint) {
                  onStart();
                }
              }}
              placeholder="https://example.com"
              disabled={isRunning}
              aria-label="Target website URL"
              className="w-full bg-transparent px-3 py-2.5 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-2 pt-2 lg:border-t-0 lg:px-0 lg:pt-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <label
                className="flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50/80 px-2.5 py-1.5 text-xs font-medium text-slate-600"
                title="Maximum pages to crawl (1–25)"
              >
                <span>Pages</span>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={maxPages}
                  disabled={isRunning}
                  onChange={(e) =>
                    onMaxPagesChange(
                      Math.min(25, Math.max(1, parseInt(e.target.value, 10) || 1))
                    )
                  }
                  className="w-11 rounded border border-slate-200 bg-white px-1 py-0.5 text-center font-mono text-xs font-semibold text-slate-900 focus:border-blue-500 focus:outline-none"
                />
              </label>

              <label
                className="flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50/80 px-2.5 py-1.5 text-xs font-medium text-slate-600"
                title="Maximum link click depth (1–5)"
              >
                <Layers className="h-3.5 w-3.5 text-slate-400" />
                <span>Depth</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={maxDepth}
                  disabled={isRunning}
                  onChange={(e) =>
                    onMaxDepthChange(
                      Math.min(5, Math.max(1, parseInt(e.target.value, 10) || 1))
                    )
                  }
                  className="w-9 rounded border border-slate-200 bg-white px-1 py-0.5 text-center font-mono text-xs font-semibold text-slate-900 focus:border-blue-500 focus:outline-none"
                />
              </label>

              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50/80 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
                title="Configure AI model and crawl behavior"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
                <span className="max-w-[150px] truncate">{modelLabel}</span>
              </button>
            </div>

            {!isRunning ? (
              <button
                type="button"
                onClick={onStart}
                disabled={!targetUrl.trim() || !validHint}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 active:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none"
              >
                <span>Run audit</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-rose-700"
              >
                <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                <Square className="h-3 w-3 fill-current" />
                <span>Stop audit</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {!validHint && (
        <p className="px-2 text-xs font-medium text-amber-700">
          Enter a full public URL starting with <code className="font-mono">https://</code> or{" "}
          <code className="font-mono">http://</code>
        </p>
      )}

      {/* Completed Audit Run Strip */}
      {completedAudit && completedAudit.status === "completed" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white px-4 py-2.5 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
              <Globe className="h-3.5 w-3.5 text-blue-600" />
              {completedAudit.domain}
            </span>
            <span>{completedAudit.pagesCrawled} pages crawled</span>
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              {completedAudit.durationMs
                ? `${(completedAudit.durationMs / 1000).toFixed(1)}s`
                : "—"}
            </span>
            <span className="inline-flex items-center gap-1">
              <Cpu className="h-3.5 w-3.5 text-slate-400" />
              {completedAudit.modelUsed
                ? `${completedAudit.modelUsed} (${completedAudit.totalTokens.toLocaleString()} tokens)`
                : "Deterministic rules only"}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="mr-1 font-medium text-slate-400">Export:</span>
            {(["markdown", "json", "html"] as const).map((fmt) => (
              <a
                key={fmt}
                href={`/api/audits/${completedAudit.id}/export?format=${fmt}`}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-100"
              >
                <Download className="h-3 w-3 text-slate-500" />
                {fmt === "html" ? "HTML / PDF" : fmt.toUpperCase()}
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
