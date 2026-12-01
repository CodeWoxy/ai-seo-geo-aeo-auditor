/**
 * measure_core_vitals — estimated LCP, CLS, TTFB and resource metrics via Playwright
 * NOTE: All numbers are ESTIMATED probes, not lab-grade Lighthouse scores.
 * Plan 04 §measure_core_vitals
 */

import { z } from "zod";
import type { Browser, BrowserContext, Page } from "playwright";
import { guardUrl } from "@/security/urlGuard";

// ─── Zod schema ────────────────────────────────────────────────────────────────

export const MeasureCoreVitalsArgsSchema = z.object({
  url: z.string().min(1, "url is required"),
  device: z.enum(["mobile", "desktop"]),
});

export type MeasureCoreVitalsArgs = z.infer<typeof MeasureCoreVitalsArgsSchema>;

// ─── Device descriptors ───────────────────────────────────────────────────────

const DEVICE_CONFIGS: Record<string, { userAgent: string; viewport: { width: number; height: number }; isMobile: boolean }> = {
  mobile: {
    userAgent:
      "Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/90.0.4430.212 Mobile Safari/537.36",
    viewport: { width: 390, height: 844 },
    isMobile: true,
  },
  desktop: {
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
    isMobile: false,
  },
};

// ─── Output types ──────────────────────────────────────────────────────────────

export interface MeasureCoreVitalsResult {
  /** All numbers below are ESTIMATED values from a single Playwright probe, not CrUX lab data. */
  url: string;
  finalUrl: string;
  device: "mobile" | "desktop";
  estimatedLcpMs: number | null;
  cumulativeLayoutShift: number | null;
  ttfbMs: number | null;
  domContentLoadedMs: number | null;
  loadEventMs: number | null;
  totalTransferKb: number | null;
  scriptCount: number | null;
  scriptTransferKb: number | null;
  isLikelyBlankSpaShell: boolean;
  error?: string;
}

// ─── Browser-side script injected before navigation ────────────────────────────

const VITALS_INJECTION = `
(function() {
  window.__vitals = { lcpMs: null, cls: 0 };
  
  try {
    // LCP observer
    const lcpObserver = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last) window.__vitals.lcpMs = last.startTime;
    });
    lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) {
    // LCP observer not supported
  }
  
  try {
    // CLS observer
    const clsObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        // Cast for TS — layout shift entries have hadRecentInput
        const e = entry;
        if (!e.hadRecentInput) {
          window.__vitals.cls += e.value;
        }
      }
    });
    clsObserver.observe({ type: 'layout-shift', buffered: true });
  } catch (e) {
    // CLS observer not supported
  }
})();
`;

// ─── Main tool function ────────────────────────────────────────────────────────

export async function measureCoreVitals(
  args: MeasureCoreVitalsArgs,
  browser: Browser | null
): Promise<MeasureCoreVitalsResult> {
  const { url, device } = args;
  const start = Date.now();

  // SSRF guard
  let guardedUrl: Awaited<ReturnType<typeof guardUrl>>;
  try {
    guardedUrl = await guardUrl(url);
  } catch (err: unknown) {
    return {
      url,
      finalUrl: url,
      device,
      estimatedLcpMs: null,
      cumulativeLayoutShift: null,
      ttfbMs: null,
      domContentLoadedMs: null,
      loadEventMs: null,
      totalTransferKb: null,
      scriptCount: null,
      scriptTransferKb: null,
      isLikelyBlankSpaShell: false,
      error: err instanceof Error ? err.message : "URL rejected",
    };
  }

  if (!browser) {
    return {
      url,
      finalUrl: guardedUrl.normalized,
      device,
      estimatedLcpMs: null,
      cumulativeLayoutShift: null,
      ttfbMs: null,
      domContentLoadedMs: null,
      loadEventMs: null,
      totalTransferKb: null,
      scriptCount: null,
      scriptTransferKb: null,
      isLikelyBlankSpaShell: false,
      error: "No browser instance available",
    };
  }

  const config = DEVICE_CONFIGS[device];
  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    context = await browser.newContext({
      userAgent: config.userAgent,
      viewport: config.viewport,
      isMobile: config.isMobile,
    });

    page = await context.newPage();

    // Inject vitals observers before navigation
    await page.addInitScript(VITALS_INJECTION);

    // Block heavy media only — do NOT block images (LCP is usually an image)
    await page.route("**/*", (route) => {
      const type = route.request().resourceType();
      if (type === "media" || type === "font") {
        route.abort();
      } else {
        route.continue();
      }
    });

    // Navigate
    try {
      await page.goto(guardedUrl.normalized, {
        waitUntil: "networkidle",
        timeout: 20_000,
      });
    } catch {
      // fallback to domcontentloaded
      try {
        await page.goto(guardedUrl.normalized, {
          waitUntil: "domcontentloaded",
          timeout: 20_000,
        });
        // Wait a bit extra for LCP to register
        await page.waitForTimeout(2_000);
      } catch (err2: unknown) {
        return {
          url,
          finalUrl: page.url() || guardedUrl.normalized,
          device,
          estimatedLcpMs: null,
          cumulativeLayoutShift: null,
          ttfbMs: null,
          domContentLoadedMs: null,
          loadEventMs: null,
          totalTransferKb: null,
          scriptCount: null,
          scriptTransferKb: null,
          isLikelyBlankSpaShell: false,
          error: err2 instanceof Error ? err2.message : "navigation failed",
        };
      }
    }

    const finalUrl = page.url();

    // ── Collect performance metrics ────────────────────────────────────────
    type VitalsData = {
      lcpMs: number | null;
      cls: number;
      ttfbMs: number | null;
      domContentLoadedMs: number | null;
      loadEventMs: number | null;
      totalTransferKb: number;
      scriptCount: number;
      scriptTransferKb: number;
      bodyWordCount: number;
      scriptElementCount: number;
    };

    const metrics = await page.evaluate<VitalsData>(() => {
      const vitals = (window as unknown as { __vitals?: { lcpMs: number | null; cls: number } }).__vitals;
      const lcpMs = vitals?.lcpMs ?? null;
      const cls = vitals?.cls ?? 0;

      // Navigation timing
      const navEntries = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
      const nav = navEntries[0] ?? null;
      const ttfbMs = nav ? Math.round(nav.responseStart - nav.requestStart) : null;
      const domContentLoadedMs = nav ? Math.round(nav.domContentLoadedEventEnd) : null;
      const loadEventMs = nav ? Math.round(nav.loadEventEnd) : null;

      // Resource rollup
      const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
      let totalTransferBytes = 0;
      let scriptTransferBytes = 0;
      let scriptCount = 0;

      for (const r of resources) {
        const transferred = r.transferSize ?? 0;
        totalTransferBytes += transferred;
        if (r.initiatorType === "script") {
          scriptCount++;
          scriptTransferBytes += transferred;
        }
      }

      // Heuristic blank SPA shell
      const bodyText = document.body?.innerText ?? "";
      const bodyWordCount = bodyText.trim().split(/\s+/).filter(Boolean).length;
      const scriptElementCount = document.querySelectorAll("script").length;

      return {
        lcpMs: lcpMs ? Math.round(lcpMs) : null,
        cls: Math.round(cls * 1000) / 1000,
        ttfbMs,
        domContentLoadedMs,
        loadEventMs,
        totalTransferKb: Math.round(totalTransferBytes / 1024),
        scriptCount,
        scriptTransferKb: Math.round(scriptTransferBytes / 1024),
        bodyWordCount,
        scriptElementCount,
      };
    });

    const isLikelyBlankSpaShell =
      metrics.bodyWordCount < 50 && metrics.scriptElementCount > 5;

    return {
      url,
      finalUrl,
      device,
      estimatedLcpMs: metrics.lcpMs,
      cumulativeLayoutShift: metrics.cls,
      ttfbMs: metrics.ttfbMs,
      domContentLoadedMs: metrics.domContentLoadedMs,
      loadEventMs: metrics.loadEventMs,
      totalTransferKb: metrics.totalTransferKb,
      scriptCount: metrics.scriptCount,
      scriptTransferKb: metrics.scriptTransferKb,
      isLikelyBlankSpaShell,
    };
  } catch (err: unknown) {
    return {
      url,
      finalUrl: guardedUrl.normalized,
      device,
      estimatedLcpMs: null,
      cumulativeLayoutShift: null,
      ttfbMs: null,
      domContentLoadedMs: null,
      loadEventMs: null,
      totalTransferKb: null,
      scriptCount: null,
      scriptTransferKb: null,
      isLikelyBlankSpaShell: false,
      error: err instanceof Error ? err.message : "unknown error",
    };
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
  }

}

// ─── JSON Schema ───────────────────────────────────────────────────────────────

export const MEASURE_CORE_VITALS_SCHEMA = {
  type: "object",
  properties: {
    url: { type: "string", description: "Absolute URL to measure" },
    device: {
      type: "string",
      enum: ["mobile", "desktop"],
      description: "Device profile to use",
    },
  },
  required: ["url", "device"],
  additionalProperties: false,
} as const;
