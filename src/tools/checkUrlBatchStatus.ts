/**
 * check_url_batch_status — batch HEAD/GET probe for up to 50 URLs
 * Plan 04 §check_url_batch_status
 */

import { z } from "zod";
import { guardUrl } from "@/security/urlGuard";

// ─── Zod schema ────────────────────────────────────────────────────────────────

export const CheckUrlBatchStatusArgsSchema = z.object({
  urls: z
    .array(z.string())
    .min(1)
    .max(50, "Maximum 50 URLs per batch"),
});

export type CheckUrlBatchStatusArgs = z.infer<typeof CheckUrlBatchStatusArgsSchema>;

// ─── Output types ──────────────────────────────────────────────────────────────

export interface UrlStatusResult {
  url: string;
  finalUrl: string;
  status: number | null;
  redirectHops: number;
  responseTimeMs: number;
  error?: string;
}

export interface CheckUrlBatchStatusResult {
  results: UrlStatusResult[];
}

// ─── Constants ─────────────────────────────────────────────────────────────────

const TIMEOUT_MS = 10_000;
const CONCURRENCY = 10;
const MAX_REDIRECTS = 5;

// ─── Per-URL probe ─────────────────────────────────────────────────────────────

async function probeUrl(url: string): Promise<UrlStatusResult> {
  const start = Date.now();

  // SSRF guard
  try {
    await guardUrl(url);
  } catch (err: unknown) {
    return {
      url,
      finalUrl: url,
      status: null,
      redirectHops: 0,
      responseTimeMs: Date.now() - start,
      error: err instanceof Error ? err.message : "URL rejected",
    };
  }

  // Manual redirect tracking (fetch with redirect: "manual")
  let currentUrl = url;
  let redirectHops = 0;
  let finalStatus: number | null = null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);

  try {
    // Try HEAD first
    let method = "HEAD";
    while (redirectHops <= MAX_REDIRECTS) {
      let res: Response;
      try {
        res = await fetch(currentUrl, {
          method,
          redirect: "manual",
          signal: ctrl.signal,
        });
      } catch (err: unknown) {
        // On 405 or connection error, retry with GET once
        if (method === "HEAD") {
          method = "GET";
          try {
            res = await fetch(currentUrl, {
              method: "GET",
              redirect: "manual",
              signal: ctrl.signal,
            });
          } catch (err2: unknown) {
            return {
              url,
              finalUrl: currentUrl,
              status: null,
              redirectHops,
              responseTimeMs: Date.now() - start,
              error: err2 instanceof Error ? err2.message : "fetch failed",
            };
          }
        } else {
          return {
            url,
            finalUrl: currentUrl,
            status: null,
            redirectHops,
            responseTimeMs: Date.now() - start,
            error: err instanceof Error ? err.message : "fetch failed",
          };
        }
      }

      finalStatus = res.status;

      // Redirect?
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) break;

        // Resolve relative redirects
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).href;
        } catch {
          break;
        }

        // Guard next URL before following
        try {
          await guardUrl(nextUrl);
        } catch {
          break;
        }

        currentUrl = nextUrl;
        redirectHops++;
        method = "HEAD"; // reset to HEAD for next hop
      } else if (finalStatus === 405 && method === "HEAD") {
        method = "GET";
      } else {
        break;
      }
    }

    return {
      url,
      finalUrl: currentUrl,
      status: finalStatus,
      redirectHops,
      responseTimeMs: Date.now() - start,
    };
  } catch (err: unknown) {
    return {
      url,
      finalUrl: currentUrl,
      status: null,
      redirectHops,
      responseTimeMs: Date.now() - start,
      error: err instanceof Error ? err.message : "unknown error",
    };
  } finally {
    clearTimeout(timer);
  }
}

// ─── Main tool function ────────────────────────────────────────────────────────

export async function checkUrlBatchStatus(
  args: CheckUrlBatchStatusArgs
): Promise<CheckUrlBatchStatusResult> {
  const { urls } = args;

  // Process in batches of CONCURRENCY
  const results: UrlStatusResult[] = [];

  for (let i = 0; i < urls.length; i += CONCURRENCY) {
    const batch = urls.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(batch.map(probeUrl));
    results.push(...batchResults);
  }

  return { results };
}

// ─── JSON Schema ───────────────────────────────────────────────────────────────

export const CHECK_URL_BATCH_STATUS_SCHEMA = {
  type: "object",
  properties: {
    urls: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 50,
      description: "List of URLs to probe (1–50)",
    },
  },
  required: ["urls"],
  additionalProperties: false,
} as const;
