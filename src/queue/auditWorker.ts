/**
 * src/queue/auditWorker.ts
 * Serialized in-process audit queue (1 job at a time), shared Playwright browser
 * lifecycle, monotonic progress persistence, secret redaction, and cancellation.
 * Plan 08 §auditWorker.ts
 */

import { chromium, type Browser } from "playwright";
import {
  finalizeAudit,
  insertEvent,
  updateAuditProgress,
} from "@/db";
import type { AuditStatus } from "@/db/schema";
import { runCrawl, type CrawlOptions } from "@/crawler/crawlEngine";
import {
  computeDeterministicBaseline,
  computeDeterministicFindings,
} from "@/crawler/deterministicRules";
import { buildTelemetryContext } from "@/crawler/telemetry";
import type { LlmConfig } from "@/llm/client";
import {
  AuditAbortedError,
  buildFallbackReport,
  runAgents,
} from "@/llm/orchestrator";
import { publish } from "./eventBus";

// ─── Types ─────────────────────────────────────────────────────────────────────

export type WorkerCrawlOptions = Pick<
  CrawlOptions,
  "maxPages" | "maxDepth" | "userAgentType" | "respectRobotsTxt"
>;

export type AuditJob = {
  auditId: string;
  targetUrl: string;
  crawlOptions: WorkerCrawlOptions;
  llm: LlmConfig | null;
  modelUsed: string | null;
  timeouts?: {
    agentTimeoutMs?: number;
    synthesizerTimeoutMs?: number;
  };
};

// ─── Secret Redaction ──────────────────────────────────────────────────────────

/**
 * Redacts Bearer tokens, Authorization headers, and API-key-like strings
 * before any error message is persisted or emitted over SSE.
 */
export function redact(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /(authorization|api[-_]?key|x-api-key)\s*[:=]\s*["']?[^\s"',;]+["']?/gi,
      "$1=[REDACTED]"
    )
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]");
}

// ─── Singleton Queue State (HMR-safe) ──────────────────────────────────────────

type WorkerState = {
  queue: AuditJob[];
  active: boolean;
  currentAuditId: string | null;
  cancelRequested: Set<string>;
  browser: Browser | null;
  browserLaunching: Promise<Browser> | null;
};

const globalForWorker = globalThis as unknown as {
  __seoAuditorWorker?: WorkerState;
  __seoAuditorHooksRegistered?: boolean;
};

const state: WorkerState = globalForWorker.__seoAuditorWorker ?? {
  queue: [],
  active: false,
  currentAuditId: null,
  cancelRequested: new Set<string>(),
  browser: null,
  browserLaunching: null,
};

if (process.env.NODE_ENV !== "production") {
  globalForWorker.__seoAuditorWorker = state;
}

// ─── Browser Lifecycle ─────────────────────────────────────────────────────────

async function getSharedBrowser(): Promise<Browser> {
  if (state.browser && state.browser.isConnected()) {
    return state.browser;
  }
  if (state.browserLaunching) {
    return state.browserLaunching;
  }

  state.browserLaunching = chromium
    .launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    })
    .then((b) => {
      state.browser = b;
      state.browserLaunching = null;
      b.on("disconnected", () => {
        if (state.browser === b) state.browser = null;
      });
      return b;
    })
    .catch((err) => {
      state.browserLaunching = null;
      throw err;
    });

  return state.browserLaunching;
}

function registerShutdownHooks() {
  if (globalForWorker.__seoAuditorHooksRegistered) return;
  globalForWorker.__seoAuditorHooksRegistered = true;

  const closeBrowser = () => {
    if (state.browser) {
      state.browser.close().catch(() => {});
      state.browser = null;
    }
  };
  process.once("SIGINT", closeBrowser);
  process.once("SIGTERM", closeBrowser);
  process.once("beforeExit", closeBrowser);
}
registerShutdownHooks();

// ─── Event & Progress Helpers ──────────────────────────────────────────────────

function emit(auditId: string, eventType: string, payload: unknown): void {
  const evt = insertEvent(auditId, eventType, payload);
  publish(auditId, evt);
}

function setStage(
  auditId: string,
  status: AuditStatus,
  progressPct: number,
  currentStage: string,
  pagesCrawled?: number
): void {
  updateAuditProgress(auditId, {
    status,
    progressPct,
    currentStage,
    ...(pagesCrawled !== undefined ? { pagesCrawled } : {}),
  });
  emit(auditId, "stage", { status, progressPct, currentStage });
}

// ─── Job Runner ────────────────────────────────────────────────────────────────

async function runJob(job: AuditJob): Promise<void> {
  const { auditId, targetUrl, crawlOptions, llm, modelUsed, timeouts } = job;
  const startTime = Date.now();
  let pagesCrawled = 0;
  let totalTokens = 0;

  const shouldAbort = () => state.cancelRequested.has(auditId);

  try {
    if (shouldAbort()) {
      throw new AuditAbortedError();
    }

    setStage(auditId, "crawling", 2, "Launching browser & probing manifests");
    const browser = await getSharedBrowser();

    const maxPages = Math.max(1, Math.min(25, crawlOptions.maxPages || 10));

    // Phases A & B: Manifests + Bounded BFS Crawl (0 -> 60%)
    const crawl = await runCrawl(
      targetUrl,
      {
        maxPages,
        maxDepth: crawlOptions.maxDepth ?? 3,
        userAgentType: crawlOptions.userAgentType ?? "desktop",
        respectRobotsTxt: crawlOptions.respectRobotsTxt ?? true,
        shouldAbort,
        onRobotsChecked: (info) => {
          const excerptOneLine = info.rawExcerpt.replace(/\s+/g, " ").trim().slice(0, 140);
          emit(auditId, "stage", {
            status: "crawling",
            progressPct: 3,
            currentStage: `robots.txt checked (${info.bot}: ${info.allowed ? "allowed" : "blocked"}${info.matchedRule ? `, ${info.matchedRule}` : ""})`,
          });
          emit(auditId, "agent_update", {
            agent: "robots",
            message: `robots.txt [${info.bot}=${info.allowed ? "allowed" : "blocked"}] rules=${JSON.stringify(info.botRules)} raw="${excerptOneLine}"`,
          });
        },
        onPageCrawled: (page, index) => {
          pagesCrawled = index + 1;
          const progressPct = Math.min(
            60,
            Math.max(5, Math.round((pagesCrawled / maxPages) * 60))
          );
          let pathname = page.finalUrl || page.url;
          try {
            pathname = new URL(pathname).pathname || "/";
          } catch {
            // keep raw
          }
          const stageMsg = `Crawling (${pagesCrawled}/${maxPages}): ${pathname}`;
          updateAuditProgress(auditId, {
            status: "crawling",
            progressPct,
            currentStage: stageMsg,
            pagesCrawled,
          });
          emit(auditId, "page_crawled", {
            url: page.finalUrl || page.url,
            status: page.status,
            loadTimeMs: page.loadTimeMs,
            progressPct,
          });
        },
      },
      browser
    );

    pagesCrawled = crawl.stats.pagesCrawled;

    if (shouldAbort()) {
      throw new AuditAbortedError();
    }

    // Phase C: Deterministic Rules (60 -> 65%)
    setStage(
      auditId,
      "analyzing",
      62,
      "Running deterministic SEO, raw HTML & GEO checks",
      pagesCrawled
    );
    const findings = await computeDeterministicFindings(crawl);
    const origin = new URL(targetUrl).origin;
    const telemetry = buildTelemetryContext(crawl, findings, crawlOptions, origin);

    if (shouldAbort()) {
      throw new AuditAbortedError();
    }

    // Phase D: Multi-Agent LLM Analysis (65 -> 100%)
    let report;
    if (!llm) {
      setStage(
        auditId,
        "analyzing",
        90,
        "Computing deterministic score (no LLM provider configured)"
      );
      const baseline = computeDeterministicBaseline(crawl, findings);
      report = buildFallbackReport({
        agentOutputs: {},
        baseline,
        crawl,
        executionMeta: {
          modelUsed: null,
          synthesisMode: "deterministic_only",
          synthesisReason: "No LLM provider configured",
          totalTokens: 0,
          durationMs: Date.now() - startTime,
          agentStatuses: {
            technical: { status: "skipped", elapsedMs: 0, issueCount: 0 },
            onpage_eeat: { status: "skipped", elapsedMs: 0, issueCount: 0 },
            schema_geo: { status: "skipped", elapsedMs: 0, issueCount: 0 },
            remediation_synthesizer: { status: "skipped", elapsedMs: 0, issueCount: 0 },
          },
        },
        warnings: [
          "No LLM provider was configured for this audit; deterministic checks completed without AI agent analysis.",
        ],
      });
    } else {
      setStage(auditId, "analyzing", 65, "Running parallel specialist agents");
      let specialistDone = 0;

      const outcome = await runAgents({
        telemetry,
        findings,
        crawl,
        cfg: llm,
        browser,
        agentTimeoutMs: timeouts?.agentTimeoutMs,
        synthesizerTimeoutMs: timeouts?.synthesizerTimeoutMs,
        shouldAbort,
        onEvent: (evt) => {
          if (evt.type === "usage") {
            totalTokens += evt.tokens;
          } else if (evt.type === "agent_started") {
            if (evt.agent === "remediation_synthesizer") {
              setStage(
                auditId,
                "analyzing",
                95,
                `Scoring & synthesis (deadline ${Math.round(evt.deadlineMs / 1000)}s)`
              );
            }
            emit(auditId, "agent_update", {
              agent: evt.agent,
              status: "running",
              deadlineMs: evt.deadlineMs,
              message: `Agent ${evt.agent} started (deadline ${Math.round(evt.deadlineMs / 1000)}s)`,
            });
          } else if (evt.type === "agent_update") {
            emit(auditId, "agent_update", {
              agent: evt.agent,
              status: "running",
              message: redact(evt.message),
            });
          } else if (evt.type === "agent_finished") {
            const elapsedSec = (evt.elapsedMs / 1000).toFixed(1);
            if (evt.agent !== "remediation_synthesizer") {
              specialistDone++;
              const pct = 65 + Math.round((specialistDone / 3) * 28); // 65 -> 93%
              const statusText =
                evt.status === "done"
                  ? `Agent ${evt.agent} done (${elapsedSec}s)`
                  : evt.status === "timed_out"
                    ? `Agent ${evt.agent} timed out (${elapsedSec}s)`
                    : `Agent ${evt.agent} unavailable (${elapsedSec}s)`;
              updateAuditProgress(auditId, {
                progressPct: pct,
                currentStage: statusText,
              });
            }
            emit(auditId, "agent_update", {
              agent: evt.agent,
              status: evt.status,
              elapsedMs: evt.elapsedMs,
              score: evt.score,
              issueCount: evt.issueCount,
              message:
                evt.status === "done"
                  ? `Agent ${evt.agent} done in ${elapsedSec}s (${evt.issueCount} issues)`
                  : evt.status === "timed_out"
                    ? `Agent ${evt.agent} timed out after ${elapsedSec}s — fallback applied`
                    : `Agent ${evt.agent} ${evt.status} after ${elapsedSec}s`,
            });
          }
        },
      });

      report = outcome.report;
      totalTokens = outcome.usage.totalTokens;
    }

    const durationMs = Date.now() - startTime;
    if (report.executionMeta) {
      report.executionMeta.durationMs = durationMs;
      report.executionMeta.modelUsed = modelUsed;
      report.executionMeta.totalTokens = totalTokens;
    }

    updateAuditProgress(auditId, {
      progressPct: 100,
      currentStage: "Completed",
      pagesCrawled,
    });

    finalizeAudit(auditId, {
      status: "completed",
      overallScore: report.overallScore,
      categoryScores: report.categoryScores,
      crawlTelemetry: telemetry,
      report,
      pagesCrawled,
      modelUsed,
      totalTokens,
      durationMs,
    });

    emit(auditId, "complete", {
      auditId,
      overallScore: report.overallScore,
      categoryScores: report.categoryScores,
      pagesCrawled,
      durationMs,
    });
  } catch (err: unknown) {
    const durationMs = Date.now() - startTime;
    if (err instanceof AuditAbortedError || shouldAbort()) {
      finalizeAudit(auditId, {
        status: "cancelled",
        pagesCrawled,
        modelUsed,
        totalTokens,
        durationMs,
        errorMessage: "Audit cancelled by user.",
      });
      emit(auditId, "error", {
        reason: "cancelled",
        message: "Audit cancelled by user.",
      });
    } else {
      const safeMsg = redact(
        err instanceof Error ? err.message : "Audit failed unexpectedly."
      );
      finalizeAudit(auditId, {
        status: "failed",
        pagesCrawled,
        modelUsed,
        totalTokens,
        durationMs,
        errorMessage: safeMsg,
      });
      emit(auditId, "error", {
        reason: "failed",
        message: safeMsg,
      });
    }
  }
}

async function pumpQueue(): Promise<void> {
  if (state.active) return;
  const next = state.queue.shift();
  if (!next) return;

  state.active = true;
  state.currentAuditId = next.auditId;

  try {
    await runJob(next);
  } finally {
    state.cancelRequested.delete(next.auditId);
    state.currentAuditId = null;
    state.active = false;
    // Immediately pick up next queued job
    if (state.queue.length > 0) {
      void pumpQueue();
    }
  }
}

// ─── Public API ────────────────────────────────────────────────────────────────

export function enqueueAudit(job: AuditJob): { position: number } {
  state.queue.push(job);
  const position = state.queue.length + (state.active ? 1 : 0);
  void pumpQueue();
  return { position };
}

export function requestCancel(auditId: string): boolean {
  // Check if still queued (not yet running)
  const idx = state.queue.findIndex((j) => j.auditId === auditId);
  if (idx !== -1) {
    state.queue.splice(idx, 1);
    finalizeAudit(auditId, {
      status: "cancelled",
      errorMessage: "Audit cancelled while queued.",
    });
    emit(auditId, "error", {
      reason: "cancelled",
      message: "Audit cancelled while queued.",
    });
    return true;
  }

  // Check if currently running
  if (state.currentAuditId === auditId) {
    state.cancelRequested.add(auditId);
    return true;
  }

  return false;
}

export function queueStats(): {
  active: boolean;
  queued: number;
  currentAuditId: string | null;
} {
  return {
    active: state.active,
    queued: state.queue.length,
    currentAuditId: state.currentAuditId,
  };
}
