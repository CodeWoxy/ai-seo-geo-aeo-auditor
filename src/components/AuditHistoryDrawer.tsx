"use client";

/**
 * src/components/AuditHistoryDrawer.tsx
 * Slide-over drawer listing past audits with domain filter, load, and delete.
 */

import React, { useEffect, useState } from "react";
import { clsx } from "clsx";
import { Loader2, Trash2, X } from "lucide-react";
import { apiFetch, type AuditListItem } from "@/lib/api";
import { Badge, scoreColorClass } from "./ui";

type AuditHistoryDrawerProps = {
  open: boolean;
  activeDomain: string | null;
  activeAuditId: string | null;
  onClose: () => void;
  onSelectAudit: (id: string) => void;
};

export function AuditHistoryDrawer({
  open,
  activeDomain,
  activeAuditId,
  onClose,
  onSelectAudit,
}: AuditHistoryDrawerProps) {
  const [audits, setAudits] = useState<AuditListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [filterDomainOnly, setFilterDomainOnly] = useState(false);

  const fetchList = async (domainOnly: boolean) => {
    setLoading(true);
    try {
      const qs =
        domainOnly && activeDomain
          ? `?domain=${encodeURIComponent(activeDomain)}&limit=30`
          : "?limit=30";
      const res = await apiFetch<{ audits: AuditListItem[] }>(
        `/api/audits${qs}`
      );
      setAudits(res.audits);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void fetchList(filterDomainOnly);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, filterDomainOnly, activeDomain]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await apiFetch(`/api/audits/${id}`, { method: "DELETE" });
      setAudits((prev) => prev.filter((a) => a.id !== id));
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Audit History"
    >
      <div className="flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Audit History
            </h2>
            {activeDomain && (
              <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={filterDomainOnly}
                  onChange={(e) => setFilterDomainOnly(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                Filter to <span className="font-mono">{activeDomain}</span>
              </label>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close history"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : audits.length === 0 ? (
            <p className="py-12 text-center text-sm text-slate-500">
              No past audits recorded yet.
            </p>
          ) : (
            <div className="space-y-2">
              {audits.map((a) => (
                <div
                  key={a.id}
                  onClick={() => {
                    onSelectAudit(a.id);
                    onClose();
                  }}
                  className={clsx(
                    "group flex cursor-pointer items-center justify-between gap-3 rounded-xl border p-3.5 transition hover:bg-slate-50",
                    a.id === activeAuditId
                      ? "border-blue-500 bg-blue-50/40"
                      : "border-slate-200/80"
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-xs font-semibold text-slate-900">
                      {a.domain}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>{new Date(a.createdAt).toLocaleString()}</span>
                      <span>· {a.pagesCrawled} pages</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {a.status === "completed" ? (
                      <span
                        className={clsx(
                          "font-mono text-base font-bold tabular-nums",
                          scoreColorClass(a.overallScore)
                        )}
                      >
                        {a.overallScore ?? "—"}
                      </span>
                    ) : (
                      <Badge className="border-slate-200 bg-slate-100 text-slate-600">
                        {a.status}
                      </Badge>
                    )}

                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, a.id)}
                      className="rounded p-1 text-slate-400 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100"
                      aria-label="Delete audit"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
