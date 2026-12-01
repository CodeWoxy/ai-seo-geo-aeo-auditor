"use client";

/**
 * src/components/SettingsModal.tsx
 * LLM provider configuration, live connection test, saved presets, and crawl defaults.
 */

import React, { useEffect, useState } from "react";
import { clsx } from "clsx";
import {
  CheckCircle2,
  Loader2,
  Save,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import {
  apiFetch,
  type DefaultEnvProviderInfo,
  type LocalProviderSettings,
  type ProviderPublic,
  type TestConnectionResponse,
} from "@/lib/api";

type SettingsModalProps = {
  open: boolean;
  settings: LocalProviderSettings;
  defaultEnvProvider: DefaultEnvProviderInfo | null;
  onClose: () => void;
  onApply: (next: LocalProviderSettings) => void;
};

export function SettingsModal({
  open,
  settings,
  defaultEnvProvider,
  onClose,
  onApply,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<LocalProviderSettings>(settings);
  const [presets, setPresets] = useState<ProviderPublic[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResponse | null>(
    null
  );
  const [savingPreset, setSavingPreset] = useState(false);
  const [deletingCredentials, setDeletingCredentials] = useState(false);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(settings);
    setTestResult(null);
    setNoticeMsg(null);
    setErrorMsg(null);

    let cancelled = false;
    setLoadingPresets(true);
    apiFetch<{
      providers: ProviderPublic[];
      defaultEnvProvider?: DefaultEnvProviderInfo;
    }>("/api/providers")
      .then((res) => {
        if (!cancelled) setPresets(res.providers);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingPresets(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSelectPreset = (presetId: string) => {
    setTestResult(null);
    setErrorMsg(null);
    if (!presetId) {
      setDraft((prev) => ({
        ...prev,
        providerId: undefined,
        presetName: undefined,
        apiKeyPreview: undefined,
      }));
      return;
    }
    const found = presets.find((p) => p.id === presetId);
    if (!found) return;
    setDraft((prev) => ({
      ...prev,
      providerId: found.id,
      presetName: found.name,
      baseUrl: found.baseUrl,
      modelId: found.modelId,
      reasoningEffort: found.reasoningEffort,
      maxPages: found.defaultMaxPages,
      apiKey: "",
      apiKeyPreview: found.apiKeyPreview,
    }));
  };

  const handleTest = async () => {
    setErrorMsg(null);
    setTestResult(null);
    if (!draft.baseUrl.trim() || !draft.modelId.trim() || !draft.apiKey.trim()) {
      setErrorMsg(
        "Enter Base URL, Model ID, and API Key to test the connection."
      );
      return;
    }

    setTesting(true);
    try {
      const res = await apiFetch<TestConnectionResponse>("/api/settings/test", {
        method: "POST",
        body: JSON.stringify({
          baseUrl: draft.baseUrl.trim(),
          apiKey: draft.apiKey.trim(),
          modelId: draft.modelId.trim(),
          reasoningEffort: draft.reasoningEffort,
        }),
      });
      setTestResult(res);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to test connection."
      );
    } finally {
      setTesting(false);
    }
  };

  const handleSavePreset = async () => {
    setErrorMsg(null);
    const name =
      (draft.presetName ?? "").trim() || draft.modelId.trim() || "Custom Provider";
    if (!draft.baseUrl.trim() || !draft.modelId.trim()) {
      setErrorMsg("Base URL and Model ID are required to save a preset.");
      return;
    }
    if (!draft.providerId && !draft.apiKey.trim()) {
      setErrorMsg("API Key is required when creating a new preset.");
      return;
    }

    setSavingPreset(true);
    try {
      const res = await apiFetch<{ provider: ProviderPublic }>("/api/providers", {
        method: "POST",
        body: JSON.stringify({
          ...(draft.providerId ? { id: draft.providerId } : {}),
          name,
          baseUrl: draft.baseUrl.trim(),
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
          modelId: draft.modelId.trim(),
          reasoningEffort: draft.reasoningEffort,
          defaultMaxPages: draft.maxPages,
          isDefault: true,
        }),
      });

      const saved = res.provider;
      setPresets((prev) => {
        const idx = prev.findIndex((p) => p.id === saved.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = saved;
          return copy;
        }
        return [saved, ...prev];
      });
      setDraft((prev) => ({
        ...prev,
        providerId: saved.id,
        presetName: saved.name,
        apiKeyPreview: saved.apiKeyPreview,
        apiKey: "",
      }));
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save preset."
      );
    } finally {
      setSavingPreset(false);
    }
  };

  const handleApply = () => {
    onApply(draft);
    onClose();
  };

  const hasAnyCredentials = Boolean(
    draft.providerId ||
      draft.baseUrl.trim() ||
      draft.apiKey.trim() ||
      draft.modelId.trim() ||
      draft.apiKeyPreview
  );

  const handleDeleteCredentials = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setTestResult(null);
    setDeletingCredentials(true);
    try {
      if (draft.providerId) {
        await apiFetch(`/api/providers/${draft.providerId}`, {
          method: "DELETE",
        });
        setPresets((prev) => prev.filter((p) => p.id !== draft.providerId));
      }
      const cleared: LocalProviderSettings = {
        ...draft,
        providerId: undefined,
        presetName: undefined,
        baseUrl: "",
        apiKey: "",
        apiKeyPreview: undefined,
        modelId: "",
      };
      setDraft(cleared);
      onApply(cleared);
      setNoticeMsg("Credentials deleted.");
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to delete credentials."
      );
    } finally {
      setDeletingCredentials(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Provider & Crawl Settings"
    >
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Audit &amp; AI Provider Settings
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Connect any OpenAI-compatible API, or leave blank for deterministic-only rules.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close settings"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 px-6 py-5">
          {defaultEnvProvider?.configured && (
            <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
              <span className="font-semibold">Server default active:</span>{" "}
              Audits automatically use{" "}
              <code className="font-mono font-semibold">
                {defaultEnvProvider.modelId}
              </code>{" "}
              unless you select or enter a custom provider below.
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-rose-500 hover:text-rose-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {noticeMsg && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-800">
              <span>{noticeMsg}</span>
              <button
                type="button"
                onClick={() => setNoticeMsg(null)}
                className="text-emerald-600 hover:text-emerald-800"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Saved Presets */}
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Saved Provider Presets
            </label>
            <select
              value={draft.providerId ?? ""}
              onChange={(e) => handleSelectPreset(e.target.value)}
              disabled={loadingPresets}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            >
              <option value="">Browser-local / Custom configuration</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.modelId}) · {p.apiKeyPreview}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                Base URL
              </label>
              <input
                type="url"
                placeholder="https://api.openai.com/v1"
                value={draft.baseUrl}
                onChange={(e) =>
                  setDraft({ ...draft, baseUrl: e.target.value })
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Model ID
              </label>
              <input
                type="text"
                placeholder="gpt-4o-mini"
                value={draft.modelId}
                onChange={(e) =>
                  setDraft({ ...draft, modelId: e.target.value })
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Reasoning Effort
              </label>
              <select
                value={draft.reasoningEffort}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    reasoningEffort: e.target.value as
                      | "low"
                      | "medium"
                      | "high",
                  })
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700">
                  API Key
                </label>
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                  <ShieldCheck className="h-3 w-3 text-emerald-600" />
                  AES-256-GCM encrypted when saved
                </span>
              </div>
              <input
                type="password"
                autoComplete="off"
                placeholder={
                  draft.apiKeyPreview
                    ? `Saved (${draft.apiKeyPreview}) — leave blank to keep`
                    : "sk-..."
                }
                value={draft.apiKey}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                Preset Label (optional)
              </label>
              <input
                type="text"
                placeholder="e.g. OpenAI GPT-4o Mini"
                value={draft.presetName ?? ""}
                onChange={(e) =>
                  setDraft({ ...draft, presetName: e.target.value })
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5 text-amber-500" />
              )}
              Test connection
            </button>

            <button
              type="button"
              onClick={handleSavePreset}
              disabled={savingPreset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              {savingPreset ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5 text-blue-600" />
              )}
              {draft.providerId ? "Update preset" : "Save preset"}
            </button>

            {hasAnyCredentials && (
              <button
                type="button"
                onClick={handleDeleteCredentials}
                disabled={deletingCredentials}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
              >
                {deletingCredentials ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                Delete credentials
              </button>
            )}

            {testResult && (
              <span
                className={clsx(
                  "inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium",
                  testResult.ok
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border-rose-200 bg-rose-50 text-rose-700"
                )}
              >
                {testResult.ok ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    200 OK · {testResult.latencyMs} ms
                  </>
                ) : (
                  <>
                    <XCircle className="h-3.5 w-3.5" />
                    {testResult.error}
                  </>
                )}
              </span>
            )}
          </div>

          <div className="border-t border-slate-200 pt-4">
            <h3 className="text-xs font-semibold text-slate-800">
              Crawler Behavior
            </h3>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Max Pages (1–25)
                </label>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={draft.maxPages}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      maxPages: Math.min(
                        25,
                        Math.max(1, parseInt(e.target.value, 10) || 1)
                      ),
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Max Depth (1–5)
                </label>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={draft.maxDepth}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      maxDepth: Math.min(
                        5,
                        Math.max(1, parseInt(e.target.value, 10) || 1)
                      ),
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600">
                  User-Agent
                </label>
                <select
                  value={draft.userAgentType}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      userAgentType: e.target.value as
                        | "desktop"
                        | "mobile_bot"
                        | "ai_bot",
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                >
                  <option value="desktop">Desktop Browser</option>
                  <option value="mobile_bot">Mobile Bot</option>
                  <option value="ai_bot">AI Bot (GPTBot)</option>
                </select>
              </div>
            </div>

            <label className="mt-3 flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={draft.respectRobotsTxt}
                onChange={(e) =>
                  setDraft({ ...draft, respectRobotsTxt: e.target.checked })
                }
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Respect <code className="font-mono">robots.txt</code> disallow rules
            </label>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Per-Agent Timeout (30–300s)
                </label>
                <input
                  type="number"
                  min={30}
                  max={300}
                  value={draft.agentTimeoutSec}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      agentTimeoutSec: Math.min(
                        300,
                        Math.max(30, parseInt(e.target.value, 10) || 180)
                      ),
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Synthesizer Timeout (30–240s)
                </label>
                <input
                  type="number"
                  min={30}
                  max={240}
                  value={draft.synthesizerTimeoutSec}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      synthesizerTimeoutSec: Math.min(
                        240,
                        Math.max(30, parseInt(e.target.value, 10) || 120)
                      ),
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApply}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
          >
            Save settings
          </button>
        </div>
      </div>
    </div>
  );
}
