"use client";

/**
 * src/components/ScoreOverview.tsx
 * Asymmetric executive score header: overall gauge + summary + 4 weighted pillar meters + quick wins.
 */

import React from "react";
import { clsx } from "clsx";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Minus,
  Zap,
} from "lucide-react";
import type { AuditDetail, PreviousAudit } from "@/lib/api";
import {
  Card,
  scoreBandLabel,
  scoreColorClass,
  scoreStrokeColor,
} from "./ui";

type ScoreOverviewProps = {
  audit: AuditDetail;
  previous: PreviousAudit;
};

const CATEGORY_META = [
  { key: "technical" as const, label: "Technical", weight: "30%" },
  { key: "onPage" as const, label: "On-Page", weight: "25%" },
  {
    key: "contentAndEEAT" as const,
    label: "Content & E-E-A-T",
    weight: "20%",
  },
  { key: "schemaAndGEO" as const, label: "Schema & GEO", weight: "25%" },
];

function DeltaBadge({
  current,
  prev,
}: {
  current: number | null | undefined;
  prev: number | null | undefined;
}) {
  if (
    current === null ||
    current === undefined ||
    prev === null ||
    prev === undefined
  ) {
    return null;
  }
  const diff = current - prev;
  if (diff === 0) {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-600">
        <Minus className="h-3 w-3" /> 0
      </span>
    );
  }
  if (diff > 0) {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-50 px-1.5 py-0.5 font-mono text-xs font-medium text-emerald-700">
        <ArrowUpRight className="h-3 w-3" /> +{diff}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 rounded-md bg-rose-50 px-1.5 py-0.5 font-mono text-xs font-medium text-rose-700">
      <ArrowDownRight className="h-3 w-3" /> {diff}
    </span>
  );
}

export function ScoreOverview({ audit, previous }: ScoreOverviewProps) {
  if (audit.status !== "completed") return null;

  const overall = audit.overallScore ?? audit.report?.overallScore ?? 0;
  const cats = audit.categoryScores ?? audit.report?.categoryScores;
  const warnings = audit.report?.warnings ?? [];
  const quickWins = audit.report?.quickWins ?? [];
  const execMeta = audit.report?.executionMeta;

  const synthesisLabel =
    execMeta?.synthesisMode === "deterministic_fallback"
      ? execMeta.synthesisReason || "deterministic synthesis — LLM synthesis fallback"
      : execMeta?.synthesisMode === "deterministic_only"
        ? "deterministic synthesis (rules only)"
        : execMeta?.synthesisMode === "llm"
          ? "LLM synthesis"
          : audit.modelUsed
            ? "LLM synthesis"
            : "deterministic synthesis (rules only)";

  const durationSec = (execMeta?.durationMs ?? audit.durationMs)
    ? `${(((execMeta?.durationMs ?? audit.durationMs) || 0) / 1000).toFixed(1)}s`
    : "—";

  const agentEntries = execMeta?.agentStatuses
    ? ([
        { key: "technical", label: "Technical", info: execMeta.agentStatuses.technical },
        { key: "onpage_eeat", label: "On-Page & E-E-A-T", info: execMeta.agentStatuses.onpage_eeat },
        { key: "schema_geo", label: "Schema & GEO", info: execMeta.agentStatuses.schema_geo },
        {
          key: "remediation_synthesizer",
          label: "Synthesizer",
          info: execMeta.agentStatuses.remediation_synthesizer,
        },
      ] as const)
    : null;

  const radius = 46;
  const circumference = 2 * Math.PI * radius;
  const dashOffset =
    circumference - (Math.min(100, Math.max(0, overall)) / 100) * circumference;

  return (
    <div className="space-y-4">
      {/* Report Execution Header (Model, Agent Statuses, Tokens, Duration, Synthesis Mode) */}
      <div className="rounded-xl border border-slate-200/80 bg-white px-4 py-3 text-xs text-slate-600">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              <span className="font-semibold text-slate-700">Model:</span>{" "}
              <code className="font-mono text-slate-900">
                {execMeta?.modelUsed ?? audit.modelUsed ?? "deterministic-only"}
              </code>
            </span>
            <span>
              <span className="font-semibold text-slate-700">Tokens:</span>{" "}
              <span className="font-mono text-slate-900">
                {(execMeta?.totalTokens ?? audit.totalTokens ?? 0).toLocaleString()}
              </span>
            </span>
            <span>
              <span className="font-semibold text-slate-700">Duration:</span>{" "}
              <span className="font-mono text-slate-900">{durationSec}</span>
            </span>
            <span>
              <span className="font-semibold text-slate-700">Synthesis:</span>{" "}
              <span
                className={clsx(
                  "font-medium",
                  execMeta?.synthesisMode === "deterministic_fallback"
                    ? "text-amber-700"
                    : "text-slate-900"
                )}
              >
                {synthesisLabel}
              </span>
            </span>
          </div>
        </div>
        {agentEntries && (
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
            <span className="font-semibold text-slate-500">Agents:</span>
            {agentEntries.map((item) => {
              const st = item.info.status;
              const badgeCls =
                st === "done"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : st === "timed_out"
                    ? "border-rose-200 bg-rose-50 text-rose-700"
                    : st === "fallback" || st === "unavailable"
                      ? "border-amber-200 bg-amber-50 text-amber-800"
                      : "border-slate-200 bg-slate-50 text-slate-600";
              const stLabel =
                st === "timed_out"
                  ? "timed out"
                  : st === "unavailable"
                    ? "agent unavailable"
                    : st;
              return (
                <span
                  key={item.key}
                  className={clsx(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px]",
                    badgeCls
                  )}
                  title={item.info.error}
                >
                  <span>{item.label}:</span>
                  <span className="font-semibold">{stLabel}</span>
                  {item.info.elapsedMs > 0 && (
                    <span className="opacity-75">
                      ({(item.info.elapsedMs / 1000).toFixed(1)}s)
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {warnings.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-900">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            Pipeline notes
          </div>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-amber-800">
            {warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Main Executive Panel */}
      <Card className="overflow-hidden">
        <div className="grid grid-cols-1 divide-y divide-slate-200/80 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Left: Overall Score & Executive Summary */}
          <div className="p-6 lg:col-span-5">
            <div className="flex items-start gap-5">
              <div className="relative flex h-28 w-28 shrink-0 items-center justify-center">
                <svg className="h-28 w-28 -rotate-90" viewBox="0 0 110 110">
                  <circle
                    cx="55"
                    cy="55"
                    r={radius}
                    fill="none"
                    stroke="#eef2f6"
                    strokeWidth="9"
                  />
                  <circle
                    cx="55"
                    cy="55"
                    r={radius}
                    fill="none"
                    stroke={scoreStrokeColor(overall)}
                    strokeWidth="9"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={dashOffset}
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span
                    className={clsx(
                      "text-3xl font-bold tracking-tight tabular-nums",
                      scoreColorClass(overall)
                    )}
                  >
                    {overall}
                  </span>
                  <span className="text-[11px] font-medium text-slate-500">
                    {scoreBandLabel(overall)}
                  </span>
                </div>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-slate-900">
                    Audit Score
                  </h2>
                  <DeltaBadge current={overall} prev={previous?.overallScore} />
                </div>
                {previous && (
                  <p className="mt-0.5 text-xs text-slate-500">
                    Compared to {previous.overallScore ?? "—"} on{" "}
                    {new Date(previous.createdAt).toLocaleDateString()}
                  </p>
                )}
                {audit.report?.executiveSummary && (
                  <p className="mt-2.5 text-xs leading-relaxed text-slate-600">
                    {audit.report.executiveSummary}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Right: 2x2 Category Score Matrix */}
          <div className="grid grid-cols-1 divide-y divide-slate-200/80 sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:col-span-7">
            {CATEGORY_META.map((cat, idx) => {
              const val = cats?.[cat.key] ?? 0;
              const prevVal = previous?.categoryScores?.[cat.key];
              return (
                <div
                  key={cat.key}
                  className={clsx(
                    "flex flex-col justify-between p-5",
                    idx >= 2 && "sm:border-t sm:border-slate-200/80"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-600">
                      {cat.label}
                      <span className="ml-1.5 font-mono text-[11px] text-slate-400">
                        {cat.weight}
                      </span>
                    </span>
                    <DeltaBadge current={val} prev={prevVal} />
                  </div>

                  <div className="mt-3 flex items-baseline justify-between">
                    <span
                      className={clsx(
                        "text-2xl font-bold tracking-tight tabular-nums",
                        scoreColorClass(val)
                      )}
                    >
                      {val}
                      <span className="text-xs font-normal text-slate-400">
                        /100
                      </span>
                    </span>
                    <span className="text-xs font-medium text-slate-500">
                      {scoreBandLabel(val)}
                    </span>
                  </div>

                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, Math.max(0, val))}%`,
                        backgroundColor: scoreStrokeColor(val),
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Card>

      {/* Quick Wins */}
      {quickWins.length > 0 && (
        <Card className="p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
            <Zap className="h-3.5 w-3.5 text-amber-500" />
            High-impact quick wins
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {quickWins.map((qw, idx) => (
              <div
                key={idx}
                className="flex flex-col justify-between rounded-lg border border-slate-200/80 bg-slate-50/70 p-3.5"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900">
                      {qw.title}
                    </span>
                    <span className="shrink-0 rounded-md border border-blue-200/80 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                      {qw.effort}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    {qw.fixSummary}
                  </p>
                </div>
                <p className="mt-2 text-[11px] font-medium text-emerald-700">
                  Expected gain: {qw.expectedGain}
                </p>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
