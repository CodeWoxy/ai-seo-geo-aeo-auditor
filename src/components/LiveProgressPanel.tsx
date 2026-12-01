"use client";

/**
 * src/components/LiveProgressPanel.tsx
 * Pipeline stage progress stepper + dark midnight telemetry stream console.
 */

import React, { useEffect, useRef } from "react";
import { clsx } from "clsx";
import { Check, Circle, Loader2, Terminal, WifiOff } from "lucide-react";
import { Card } from "./ui";

export type ProgressLogEntry = {
  id: string;
  ts: string;
  kind: "stage" | "page_crawled" | "agent_update" | "error";
  text: string;
};

type LiveProgressPanelProps = {
  status: "connecting" | "queued" | "crawling" | "analyzing";
  progressPct: number;
  currentStage: string | null;
  reconnecting: boolean;
  logs: ProgressLogEntry[];
};

const STAGES = [
  { key: "probes", label: "Domain probes", threshold: 2 },
  { key: "crawl", label: "Headless crawl", threshold: 5 },
  { key: "rules", label: "Rule engine", threshold: 60 },
  { key: "agents", label: "Specialist agents", threshold: 65 },
  { key: "synthesis", label: "Scoring & synthesis", threshold: 95 },
] as const;

export function LiveProgressPanel({
  status,
  progressPct,
  currentStage,
  reconnecting,
  logs,
}: LiveProgressPanelProps) {
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs.length]);

  let activeIdx = 0;
  for (let i = 0; i < STAGES.length; i++) {
    if (progressPct >= STAGES[i].threshold) activeIdx = i;
  }

  return (
    <Card className="overflow-hidden">
      <div className="border-b border-slate-200/80 bg-white px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            </span>
            <div>
              <div className="text-sm font-semibold text-slate-900">
                {currentStage ??
                  (status === "connecting"
                    ? "Opening telemetry stream…"
                    : status === "queued"
                      ? "Queued — waiting for worker slot…"
                      : "Running audit…")}
              </div>
              <div className="text-xs text-slate-500">
                Streaming live events from headless Chromium and audit agents
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {reconnecting && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                <WifiOff className="h-3 w-3" />
                Reconnecting…
              </span>
            )}
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold tabular-nums text-slate-800">
              {progressPct}%
            </span>
          </div>
        </div>

        {/* Monotonic progress bar */}
        <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-blue-600 transition-all duration-300 motion-reduce:transition-none"
            style={{ width: `${Math.min(100, Math.max(2, progressPct))}%` }}
          />
        </div>

        {/* 5-step pipeline stepper */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {STAGES.map((stage, idx) => {
            const done = progressPct >= (STAGES[idx + 1]?.threshold ?? 100);
            const active = !done && idx === activeIdx;
            return (
              <div
                key={stage.key}
                className={clsx(
                  "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                  done
                    ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-800"
                    : active
                      ? "border-blue-200 bg-blue-50/70 text-blue-800"
                      : "border-slate-200/70 bg-slate-50/60 text-slate-400"
                )}
              >
                {done ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                ) : active ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600 motion-reduce:animate-none" />
                ) : (
                  <Circle className="h-3 w-3 shrink-0" />
                )}
                <span className="truncate">{stage.label}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Terminal Console */}
      <div className="bg-[#0B1120] text-slate-200">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-2 text-[11px] font-medium text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-slate-400" />
            Live event stream
          </span>
          <span className="font-mono text-slate-500">{logs.length} events</span>
        </div>
        <div className="dark-scroll max-h-60 overflow-y-auto px-4 py-3 font-mono text-xs leading-relaxed">
          {logs.length === 0 ? (
            <div className="text-slate-500">Waiting for first telemetry event…</div>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} className="flex gap-3 py-0.5">
                <span className="shrink-0 text-slate-500">{entry.ts}</span>
                <span
                  className={clsx(
                    "break-all",
                    entry.kind === "error"
                      ? "text-rose-400"
                      : entry.kind === "agent_update"
                        ? "text-blue-300"
                        : entry.kind === "page_crawled"
                          ? "text-emerald-300"
                          : "text-slate-300"
                  )}
                >
                  {entry.text}
                </span>
              </div>
            ))
          )}
          <div ref={logEndRef} />
        </div>
      </div>
    </Card>
  );
}
