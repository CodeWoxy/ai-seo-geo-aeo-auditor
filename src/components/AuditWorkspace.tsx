"use client";

/**
 * src/components/AuditWorkspace.tsx
 * Main workspace orchestrator: supports both `/` (home/runner) and `/{id}` (live & completed audit detail).
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import {
  AlertCircle,
  Bot,
  FileCode2,
  FileSearch,
  Globe,
  History,
  ListChecks,
  Network,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import {
  apiFetch,
  DEFAULT_PROVIDER_SETTINGS,
  loadLocalProviderSettings,
  saveActiveAuditId,
  saveLocalProviderSettings,
  type AuditDetail,
  type AuditListItem,
  type DefaultEnvProviderInfo,
  type LocalProviderSettings,
  type PreviousAudit,
  type ProviderPublic,
} from "@/lib/api";
import { AuditHistoryDrawer } from "@/components/AuditHistoryDrawer";
import { AuditRunnerBar } from "@/components/AuditRunnerBar";
import { BrandLogo } from "@/components/BrandLogo";
import { GeneratedAssetsTab } from "@/components/GeneratedAssetsTab";
import { IssuesExplorer } from "@/components/IssuesExplorer";
import {
  INITIAL_AGENT_MAP,
  LiveProgressPanel,
  type LiveAgentKey,
  type LiveAgentMap,
  type ProgressLogEntry,
} from "@/components/LiveProgressPanel";
import { PagesInspectorTable } from "@/components/PagesInspectorTable";
import { ScoreOverview } from "@/components/ScoreOverview";
import { SettingsModal } from "@/components/SettingsModal";
import { Badge, Card, scoreColorClass } from "@/components/ui";

type RunnerPhase =
  | "idle"
  | "connecting"
  | "queued"
  | "crawling"
  | "analyzing"
  | "completed"
  | "failed"
  | "cancelled";

type ReportTab = "issues" | "pages" | "assets";

const MAX_LOG_LINES = 200;

function nowTimeStr(): string {
  return new Date().toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

const AUDIT_PILLARS = [
  {
    icon: Network,
    title: "Technical & Crawlability",
    weight: "30%",
    detail:
      "robots.txt, XML sitemaps, redirect chains, canonicals, HTTP headers, and estimated Core Web Vitals.",
  },
  {
    icon: FileSearch,
    title: "On-Page Markup",
    weight: "25%",
    detail:
      "Duplicate titles and meta descriptions, heading hierarchy skips, viewport, lang, and image alt coverage.",
  },
  {
    icon: Sparkles,
    title: "Content & E-E-A-T",
    weight: "20%",
    detail:
      "Thin-page detection, internal anchor quality, orphan discovery, and trust/authority signals.",
  },
  {
    icon: Bot,
    title: "Schema & GEO / AEO",
    weight: "25%",
    detail:
      "JSON-LD validation, AI crawler rules (GPTBot, ClaudeBot, PerplexityBot), and llms.txt generation.",
  },
] as const;

type StoredEvent = {
  id: number;
  eventType: string;
  payload: unknown;
  createdAt: string;
};

const AGENT_KEYS = new Set<LiveAgentKey>([
  "technical",
  "onpage_eeat",
  "schema_geo",
  "remediation_synthesizer",
]);

function applyAgentPayload(
  prev: LiveAgentMap,
  payload: {
    agent?: string;
    status?: string;
    deadlineMs?: number;
    elapsedMs?: number;
    issueCount?: number;
  },
  eventTsMs: number
): LiveAgentMap {
  if (!payload.agent || !AGENT_KEYS.has(payload.agent as LiveAgentKey)) {
    return prev;
  }
  const key = payload.agent as LiveAgentKey;
  const cur = prev[key];
  const nextStatus =
    (payload.status as LiveAgentMap[LiveAgentKey]["status"] | undefined) ??
    (cur.status === "pending" ? "running" : cur.status);
  return {
    ...prev,
    [key]: {
      ...cur,
      status: nextStatus,
      startedAtMs: cur.startedAtMs ?? eventTsMs,
      ...(typeof payload.deadlineMs === "number"
        ? { deadlineMs: payload.deadlineMs }
        : {}),
      ...(typeof payload.elapsedMs === "number"
        ? { elapsedMs: payload.elapsedMs }
        : {}),
      ...(typeof payload.issueCount === "number"
        ? { issueCount: payload.issueCount }
        : {}),
    },
  };
}

function hydrateFromStoredEvents(events: StoredEvent[]): {
  logs: ProgressLogEntry[];
  agents: LiveAgentMap;
} {
  const logs: ProgressLogEntry[] = [];
  let agents: LiveAgentMap = { ...INITIAL_AGENT_MAP };

  for (const evt of events) {
    const tsMs = Date.parse(evt.createdAt) || Date.now();
    const ts = new Date(tsMs).toLocaleTimeString([], {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const p = (evt.payload ?? {}) as Record<string, unknown>;

    if (evt.eventType === "stage" && typeof p.currentStage === "string") {
      logs.push({ id: `hist-${evt.id}`, ts, kind: "stage", text: p.currentStage });
    } else if (evt.eventType === "page_crawled" && typeof p.url === "string") {
      logs.push({
        id: `hist-${evt.id}`,
        ts,
        kind: "page_crawled",
        text: `[${String(p.status ?? "ERR")}] ${p.url} (${String(p.loadTimeMs ?? 0)} ms)`,
      });
    } else if (evt.eventType === "agent_update") {
      agents = applyAgentPayload(
        agents,
        p as Parameters<typeof applyAgentPayload>[1],
        tsMs
      );
      if (typeof p.message === "string") {
        logs.push({
          id: `hist-${evt.id}`,
          ts,
          kind: "agent_update",
          text: p.message,
        });
      }
    } else if (evt.eventType === "error" && typeof p.message === "string") {
      logs.push({ id: `hist-${evt.id}`, ts, kind: "error", text: p.message });
    }
  }

  return {
    logs: logs.length > MAX_LOG_LINES ? logs.slice(logs.length - MAX_LOG_LINES) : logs,
    agents,
  };
}

export function AuditWorkspace({
  initialAuditId,
  initialDefaultEnvProvider = null,
}: {
  initialAuditId?: string;
  initialDefaultEnvProvider?: DefaultEnvProviderInfo | null;
}) {
  const router = useRouter();

  const [settings, setSettings] = useState<LocalProviderSettings>(
    DEFAULT_PROVIDER_SETTINGS
  );
  const [settingsReady, setSettingsReady] = useState(false);
  const [defaultEnvProvider, setDefaultEnvProvider] =
    useState<DefaultEnvProviderInfo | null>(initialDefaultEnvProvider);
  const [targetUrl, setTargetUrl] = useState("");
  const [maxPages, setMaxPages] = useState(10);
  const [maxDepth, setMaxDepth] = useState(3);

  const [phase, setPhase] = useState<RunnerPhase>(
    initialAuditId ? "connecting" : "idle"
  );
  const [activeAuditId, setActiveAuditId] = useState<string | null>(
    initialAuditId ?? null
  );
  const [progressPct, setProgressPct] = useState(0);
  const [currentStage, setCurrentStage] = useState<string | null>(
    initialAuditId ? "Loading audit…" : null
  );
  const [reconnecting, setReconnecting] = useState(false);
  const [logs, setLogs] = useState<ProgressLogEntry[]>([]);
  const [agents, setAgents] = useState<LiveAgentMap>(INITIAL_AGENT_MAP);

  const [audit, setAudit] = useState<AuditDetail | null>(null);
  const [previous, setPrevious] = useState<PreviousAudit>(null);
  const [recentAudits, setRecentAudits] = useState<AuditListItem[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ReportTab>("issues");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const esRef = useRef<EventSource | null>(null);

  const closeStream = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setReconnecting(false);
  }, []);

  const appendLog = useCallback(
    (kind: ProgressLogEntry["kind"], text: string) => {
      setLogs((prev) => {
        const next = [
          ...prev,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            ts: nowTimeStr(),
            kind,
            text,
          },
        ];
        return next.length > MAX_LOG_LINES
          ? next.slice(next.length - MAX_LOG_LINES)
          : next;
      });
    },
    []
  );

  const loadRecentAudits = useCallback(async () => {
    try {
      const res = await apiFetch<{ audits: AuditListItem[] }>(
        "/api/audits?limit=10"
      );
      setRecentAudits(res.audits);
    } catch {
      // non-blocking
    }
  }, []);

  const fetchCompletedAudit = useCallback(
    async (id: string) => {
      try {
        const res = await apiFetch<{
          audit: AuditDetail;
          previous: PreviousAudit;
        }>(`/api/audits/${id}`);
        setAudit(res.audit);
        setPrevious(res.previous);
        setTargetUrl(res.audit.targetUrl);
        setProgressPct(res.audit.progressPct);
        setCurrentStage(res.audit.currentStage);
        setPhase(res.audit.status);
        if (
          res.audit.status === "failed" ||
          res.audit.status === "cancelled"
        ) {
          if (res.audit.errorMessage) setErrorBanner(res.audit.errorMessage);
        }
        void loadRecentAudits();
      } catch (err: unknown) {
        setPhase("idle");
        setErrorBanner(
          err instanceof Error ? err.message : "Failed to load audit report."
        );
      }
    },
    [loadRecentAudits]
  );

  const attachStream = useCallback(
    (id: string, streamUrl: string) => {
      closeStream();
      saveActiveAuditId(id);
      setActiveAuditId(id);

      const es = new EventSource(streamUrl);
      esRef.current = es;

      es.onopen = () => {
        setReconnecting(false);
      };

      es.addEventListener("stage", (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data) as {
            status?: RunnerPhase;
            progressPct?: number;
            currentStage?: string;
          };
          if (data.status) setPhase(data.status);
          if (typeof data.progressPct === "number") {
            const pct = data.progressPct;
            setProgressPct((prev) => Math.max(prev, pct));
          }
          if (data.currentStage) {
            setCurrentStage(data.currentStage);
            appendLog("stage", data.currentStage);
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener("page_crawled", (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data) as {
            url: string;
            status: number | null;
            loadTimeMs: number;
            progressPct?: number;
          };
          if (typeof data.progressPct === "number") {
            const pct = data.progressPct;
            setProgressPct((prev) => Math.max(prev, pct));
          }
          appendLog(
            "page_crawled",
            `[${data.status ?? "ERR"}] ${data.url} (${data.loadTimeMs} ms)`
          );
        } catch {
          // ignore
        }
      });

      es.addEventListener("agent_update", (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data) as {
            agent?: string;
            status?: string;
            deadlineMs?: number;
            elapsedMs?: number;
            issueCount?: number;
            message?: string;
          };
          setAgents((prev) => applyAgentPayload(prev, data, Date.now()));
          if (data.message) {
            appendLog("agent_update", data.message);
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener("complete", () => {
        closeStream();
        saveActiveAuditId(null);
        void fetchCompletedAudit(id);
      });

      es.addEventListener("error", (e: MessageEvent) => {
        if (typeof e.data === "string" && e.data.length > 0) {
          try {
            const data = JSON.parse(e.data) as {
              reason?: string;
              message?: string;
            };
            appendLog("error", data.message ?? "Audit stopped.");
            setErrorBanner(data.message ?? "Audit failed.");
            setPhase(data.reason === "cancelled" ? "cancelled" : "failed");
          } catch {
            setPhase("failed");
          }
          closeStream();
          saveActiveAuditId(null);
          void fetchCompletedAudit(id);
        } else {
          if (es.readyState === EventSource.CONNECTING) {
            setReconnecting(true);
          }
        }
      });
    },
    [appendLog, closeStream, fetchCompletedAudit]
  );

  // Load settings & env provider info once on mount; clear stale saved providerId if removed
  useEffect(() => {
    const loaded = loadLocalProviderSettings();
    setSettings(loaded);
    setMaxPages(loaded.maxPages);
    setMaxDepth(loaded.maxDepth);

    apiFetch<{
      providers?: ProviderPublic[];
      defaultEnvProvider?: DefaultEnvProviderInfo;
    }>("/api/providers")
      .then((res) => {
        if (res.defaultEnvProvider) {
          setDefaultEnvProvider(res.defaultEnvProvider);
        }
        if (loaded.providerId && Array.isArray(res.providers)) {
          const matched = res.providers.find((p) => p.id === loaded.providerId);
          if (!matched) {
            const cleaned: LocalProviderSettings = {
              ...loaded,
              providerId: undefined,
              presetName: undefined,
              apiKeyPreview: undefined,
              baseUrl: "",
              apiKey: "",
              modelId: "",
            };
            setSettings(cleaned);
            saveLocalProviderSettings(cleaned);
          } else if (matched.modelId !== loaded.modelId) {
            const synced: LocalProviderSettings = {
              ...loaded,
              modelId: matched.modelId,
              baseUrl: matched.baseUrl,
              presetName: matched.name,
            };
            setSettings(synced);
            saveLocalProviderSettings(synced);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        setSettingsReady(true);
      });
  }, []);

  // Load route-specific audit (for /{id}) or home recent audits (for /)
  useEffect(() => {
    closeStream();
    setErrorBanner(null);
    setLogs([]);
    setAgents(INITIAL_AGENT_MAP);
    void loadRecentAudits();

    if (!initialAuditId) {
      setAudit(null);
      setPrevious(null);
      setActiveAuditId(null);
      setPhase("idle");
      setProgressPct(0);
      setCurrentStage(null);
      return () => {
        closeStream();
      };
    }

    let cancelled = false;
    setAudit(null);
    setPrevious(null);
    setActiveAuditId(initialAuditId);
    setPhase("connecting");
    setCurrentStage("Loading audit…");

    apiFetch<{
      audit: AuditDetail;
      previous: PreviousAudit;
      recentEvents?: StoredEvent[];
      latestEventId?: number;
    }>(`/api/audits/${initialAuditId}`)
      .then((res) => {
        if (cancelled) return;
        const st = res.audit.status;
        setTargetUrl(res.audit.targetUrl);
        setProgressPct(res.audit.progressPct);
        setCurrentStage(res.audit.currentStage);

        if (st === "queued" || st === "crawling" || st === "analyzing") {
          if (Array.isArray(res.recentEvents) && res.recentEvents.length > 0) {
            const hydrated = hydrateFromStoredEvents(res.recentEvents);
            setLogs(hydrated.logs);
            setAgents(hydrated.agents);
          }
          setPhase(st);
          const cursor = res.latestEventId ?? 0;
          attachStream(
            initialAuditId,
            `/api/audits/${initialAuditId}/stream?lastEventId=${cursor}`
          );
        } else {
          saveActiveAuditId(null);
          setAudit(res.audit);
          setPrevious(res.previous);
          setPhase(st);
          if ((st === "failed" || st === "cancelled") && res.audit.errorMessage) {
            setErrorBanner(res.audit.errorMessage);
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        saveActiveAuditId(null);
        setPhase("idle");
        setErrorBanner(
          err instanceof Error ? err.message : "Audit not found."
        );
      });

    return () => {
      cancelled = true;
      closeStream();
    };
  }, [initialAuditId, attachStream, closeStream, loadRecentAudits]);

  const isRunning =
    phase === "connecting" ||
    phase === "queued" ||
    phase === "crawling" ||
    phase === "analyzing";

  const hasCustomLlm = Boolean(
    settings.providerId ||
      (settings.baseUrl.trim() &&
        settings.apiKey.trim() &&
        settings.modelId.trim())
  );
  const hasLlm = hasCustomLlm || Boolean(defaultEnvProvider?.configured);
  const headerModelLabel = !settingsReady
    ? "Loading…"
    : hasCustomLlm
      ? settings.modelId || "AI Configured"
      : defaultEnvProvider?.configured
        ? `Default: ${defaultEnvProvider.modelId}`
        : "Rules only";

  const handleApplySettings = (next: LocalProviderSettings) => {
    setSettings(next);
    setMaxPages(next.maxPages);
    setMaxDepth(next.maxDepth);
    saveLocalProviderSettings(next);
  };

  const handleStart = async () => {
    setErrorBanner(null);
    setAudit(null);
    setPrevious(null);
    setLogs([]);
    setAgents(INITIAL_AGENT_MAP);
    setProgressPct(0);
    setCurrentStage("Starting audit…");
    setPhase("connecting");
    setActiveTab("issues");

    let providerPayload: Record<string, unknown> = {};
    if (settings.providerId) {
      providerPayload = { providerId: settings.providerId };
    } else if (
      settings.baseUrl.trim() &&
      settings.apiKey.trim() &&
      settings.modelId.trim()
    ) {
      providerPayload = {
        providerConfig: {
          baseUrl: settings.baseUrl.trim(),
          apiKey: settings.apiKey.trim(),
          modelId: settings.modelId.trim(),
          reasoningEffort: settings.reasoningEffort,
        },
      };
    }

    try {
      const res = await apiFetch<{ auditId: string; streamUrl: string }>(
        "/api/audits",
        {
          method: "POST",
          body: JSON.stringify({
            targetUrl: targetUrl.trim(),
            ...providerPayload,
            crawlOptions: {
              maxPages,
              maxDepth,
              userAgentType: settings.userAgentType,
              respectRobotsTxt: settings.respectRobotsTxt,
            },
            timeouts: {
              agentTimeoutSec: settings.agentTimeoutSec,
              synthesizerTimeoutSec: settings.synthesizerTimeoutSec,
            },
          }),
        }
      );

      saveActiveAuditId(res.auditId);
      router.push(`/${res.auditId}`);
    } catch (err: unknown) {
      setPhase("idle");
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to start audit."
      );
    }
  };

  const handleCancel = async () => {
    if (!activeAuditId) return;
    try {
      await apiFetch(`/api/audits/${activeAuditId}/cancel`, {
        method: "POST",
      });
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to cancel audit."
      );
    }
  };

  const handleSelectHistoryAudit = (id: string) => {
    closeStream();
    saveActiveAuditId(null);
    setErrorBanner(null);
    router.push(`/${id}`);
  };

  const handleResetHome = () => {
    closeStream();
    saveActiveAuditId(null);
    setErrorBanner(null);
    if (initialAuditId) {
      router.push("/");
    } else {
      setAudit(null);
      setPrevious(null);
      setPhase("idle");
      void loadRecentAudits();
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      {/* Top Application Bar */}
      <header className="no-print sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <button
            type="button"
            onClick={handleResetHome}
            className="text-left focus:outline-none"
          >
            <BrandLogo />
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <span
                className={clsx(
                  "h-1.5 w-1.5 rounded-full",
                  hasLlm ? "bg-emerald-500" : "bg-slate-400"
                )}
              />
              <Settings className="h-3.5 w-3.5 text-slate-500" />
              <span className="hidden max-w-[160px] truncate sm:inline">
                {headerModelLabel}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <History className="h-3.5 w-3.5 text-slate-500" />
              <span>History</span>
            </button>
          </div>
        </div>
      </header>

      {/* Command Hero Band */}
      <section className="no-print border-b border-slate-200/80 bg-white bg-grid-pattern">
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Audit any site for search &amp; AI answer engines
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Headless Chromium rendering, zero-token technical rules, and
              specialist agents producing copy-ready fixes,{" "}
              <code className="font-mono text-xs text-slate-800">llms.txt</code>
              , and Schema.org JSON-LD.
            </p>
          </div>

          <div className="mt-6">
            <AuditRunnerBar
              targetUrl={targetUrl}
              onTargetUrlChange={setTargetUrl}
              maxPages={maxPages}
              onMaxPagesChange={setMaxPages}
              maxDepth={maxDepth}
              onMaxDepthChange={setMaxDepth}
              isRunning={isRunning}
              onStart={handleStart}
              onCancel={handleCancel}
              onOpenSettings={() => setSettingsOpen(true)}
              settings={settings}
              settingsReady={settingsReady}
              defaultEnvProvider={defaultEnvProvider}
              completedAudit={audit}
            />
          </div>
        </div>
      </section>

      {/* Workspace Body */}
      <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 pb-24 pt-8 sm:px-6">
        {/* Error Banner */}
        {errorBanner && (
          <div className="no-print flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span className="leading-relaxed">{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="rounded p-0.5 text-rose-500 hover:bg-rose-100 hover:text-rose-700"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Live Progress (wait for initialAuditId fetch before rendering stepper so reloads jump directly to stored progressPct) */}
        {isRunning && !(initialAuditId && phase === "connecting") && (
          <LiveProgressPanel
            status={phase}
            progressPct={progressPct}
            currentStage={currentStage}
            reconnecting={reconnecting}
            logs={logs}
            agents={agents}
          />
        )}
        {initialAuditId && phase === "connecting" && (
          <Card className="p-6 text-sm text-slate-600">
            Resuming audit telemetry…
          </Card>
        )}

        {/* Completed Report Workspace */}
        {audit && audit.status === "completed" && (
          <div className="space-y-6">
            <ScoreOverview audit={audit} previous={previous} />

            {/* Report Navigation */}
            <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 pb-3">
              <nav className="flex gap-1.5" aria-label="Report sections">
                <button
                  type="button"
                  onClick={() => setActiveTab("issues")}
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition",
                    activeTab === "issues"
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-200/60 hover:text-slate-900"
                  )}
                >
                  <ListChecks className="h-4 w-4" />
                  <span>Issues</span>
                  <span
                    className={clsx(
                      "rounded-md px-1.5 py-0.5 font-mono text-xs",
                      activeTab === "issues"
                        ? "bg-slate-800 text-slate-200"
                        : "bg-slate-200/80 text-slate-700"
                    )}
                  >
                    {audit.report?.issues.length ?? 0}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab("pages")}
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition",
                    activeTab === "pages"
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-200/60 hover:text-slate-900"
                  )}
                >
                  <Globe className="h-4 w-4" />
                  <span>Pages</span>
                  <span
                    className={clsx(
                      "rounded-md px-1.5 py-0.5 font-mono text-xs",
                      activeTab === "pages"
                        ? "bg-slate-800 text-slate-200"
                        : "bg-slate-200/80 text-slate-700"
                    )}
                  >
                    {audit.crawlTelemetry?.pages?.length ?? 0}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab("assets")}
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition",
                    activeTab === "assets"
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-200/60 hover:text-slate-900"
                  )}
                >
                  <FileCode2 className="h-4 w-4" />
                  <span>Generated Assets</span>
                </button>
              </nav>
            </div>

            {activeTab === "issues" && (
              <IssuesExplorer issues={audit.report?.issues ?? []} />
            )}

            {activeTab === "pages" && (
              <PagesInspectorTable pages={audit.crawlTelemetry?.pages ?? []} />
            )}

            {activeTab === "assets" && (
              <GeneratedAssetsTab assets={audit.report?.generatedAssets} />
            )}
          </div>
        )}

        {/* Idle State: Diagnostic Pillars + Recent Audits */}
        {!isRunning && !audit && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {AUDIT_PILLARS.map((pillar) => {
                const Icon = pillar.icon;
                return (
                  <Card key={pillar.title} className="p-4">
                    <div className="flex items-center justify-between">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-blue-600">
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="font-mono text-xs font-semibold text-slate-400">
                        {pillar.weight}
                      </span>
                    </div>
                    <h2 className="mt-3 text-sm font-semibold text-slate-900">
                      {pillar.title}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      {pillar.detail}
                    </p>
                  </Card>
                );
              })}
            </div>

            {recentAudits.length > 0 && (
              <Card className="overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-3.5">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Recent audits
                  </h2>
                  <button
                    type="button"
                    onClick={() => setHistoryOpen(true)}
                    className="text-xs font-medium text-blue-600 hover:text-blue-700"
                  >
                    View all
                  </button>
                </div>
                <div className="divide-y divide-slate-100">
                  {recentAudits.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectHistoryAudit(item.id)}
                      className="flex w-full items-center justify-between gap-4 px-5 py-3 text-left transition hover:bg-slate-50/90"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-xs font-medium text-slate-900">
                          {item.targetUrl}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {new Date(item.createdAt).toLocaleString()} ·{" "}
                          {item.pagesCrawled} pages
                          {item.modelUsed ? ` · ${item.modelUsed}` : ""}
                        </div>
                      </div>
                      {item.status === "completed" ? (
                        <span
                          className={clsx(
                            "font-mono text-base font-bold tabular-nums",
                            scoreColorClass(item.overallScore)
                          )}
                        >
                          {item.overallScore ?? "—"}
                        </span>
                      ) : (
                        <Badge className="border-slate-200 bg-slate-100 text-slate-600">
                          {item.status}
                        </Badge>
                      )}
                    </button>
                  ))}
                </div>
              </Card>
            )}
          </div>
        )}
      </main>

      {/* Fixed Footer */}
      <footer className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-slate-200/90 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-4 py-2.5 text-xs text-slate-600 sm:flex-row sm:px-6">
          <p className="font-medium text-slate-600">
            Created by{" "}
            <a
              href="https://codewoxy.com"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-slate-900 underline decoration-slate-300 underline-offset-2 transition hover:text-blue-600 hover:decoration-blue-500"
            >
              CodeWoxy
            </a>{" "}
            | Powered by{" "}
            <span className="font-semibold text-slate-900">Nvidia</span>
          </p>
          <a
            href="https://www.buymeacoffee.com/aminahmad2d"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex transition hover:opacity-90"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="https://img.buymeacoffee.com/button-api/?text=Buy me a coffee&emoji=&slug=aminahmad2d&button_colour=40DCA5&font_colour=ffffff&font_family=Comic&outline_colour=000000&coffee_colour=FFDD00"
              alt="Buy me a coffee"
              className="h-8 w-auto"
            />
          </a>
        </div>
      </footer>

      {/* Modals & Drawers */}
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        defaultEnvProvider={defaultEnvProvider}
        onClose={() => setSettingsOpen(false)}
        onApply={handleApplySettings}
      />

      <AuditHistoryDrawer
        open={historyOpen}
        activeDomain={audit?.domain ?? null}
        activeAuditId={audit?.id ?? activeAuditId}
        onClose={() => setHistoryOpen(false)}
        onSelectAudit={handleSelectHistoryAudit}
      />
    </div>
  );
}
