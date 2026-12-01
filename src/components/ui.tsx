"use client";

/**
 * src/components/ui.tsx
 * Shared UI primitives and semantic score/severity styling.
 */

import React, { useState } from "react";
import { clsx } from "clsx";
import { Check, Copy } from "lucide-react";
import type { Severity } from "@/lib/api";

export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export const SEVERITY_STYLES: Record<
  Severity,
  { badge: string; dot: string; border: string; label: string }
> = {
  critical: {
    badge: "bg-rose-50 text-rose-700 border-rose-200/80",
    dot: "bg-rose-600",
    border: "border-l-rose-600",
    label: "Critical",
  },
  high: {
    badge: "bg-orange-50 text-orange-700 border-orange-200/80",
    dot: "bg-orange-500",
    border: "border-l-orange-500",
    label: "High",
  },
  medium: {
    badge: "bg-amber-50 text-amber-800 border-amber-200/80",
    dot: "bg-amber-500",
    border: "border-l-amber-500",
    label: "Medium",
  },
  low: {
    badge: "bg-blue-50 text-blue-700 border-blue-200/80",
    dot: "bg-blue-500",
    border: "border-l-blue-500",
    label: "Low",
  },
};

export function scoreColorClass(score: number | null | undefined): string {
  if (score === null || score === undefined) return "text-slate-400";
  if (score >= 75) return "text-emerald-600";
  if (score >= 50) return "text-amber-600";
  return "text-rose-600";
}

export function scoreStrokeColor(score: number | null | undefined): string {
  if (score === null || score === undefined) return "#cbd5e1";
  if (score >= 75) return "#059669";
  if (score >= 50) return "#d97706";
  return "#e11d48";
}

export function scoreBandLabel(score: number | null | undefined): string {
  if (score === null || score === undefined) return "Pending";
  if (score >= 75) return "Healthy";
  if (score >= 50) return "Needs work";
  return "At risk";
}

export function Card({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        "rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]",
        className
      )}
    >
      {children}
    </div>
  );
}

export function Badge({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
        className
      )}
    >
      {children}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  const s = SEVERITY_STYLES[severity];
  return (
    <Badge className={s.badge}>
      <span className={clsx("h-1.5 w-1.5 rounded-full", s.dot)} />
      {s.label}
    </Badge>
  );
}

export function CopyButton({
  text,
  label = "Copy",
  variant = "light",
  className,
}: {
  text: string;
  label?: string;
  variant?: "light" | "dark";
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={clsx(
        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition focus:outline-none focus:ring-2 focus:ring-blue-500/40",
        variant === "dark"
          ? "border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700"
          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 active:bg-slate-100",
        className
      )}
    >
      {copied ? (
        <>
          <Check
            className={clsx(
              "h-3.5 w-3.5",
              variant === "dark" ? "text-emerald-400" : "text-emerald-600"
            )}
          />
          <span
            className={
              variant === "dark" ? "text-emerald-300" : "text-emerald-700"
            }
          >
            Copied
          </span>
        </>
      ) : (
        <>
          <Copy
            className={clsx(
              "h-3.5 w-3.5",
              variant === "dark" ? "text-slate-400" : "text-slate-500"
            )}
          />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}
